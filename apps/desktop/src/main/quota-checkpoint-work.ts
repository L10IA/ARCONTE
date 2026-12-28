import type { TaskService } from '../../../../packages/core/src/task-service.ts';
import type { WorkQueueService } from '../../../../packages/core/src/work-queue-service.ts';
import { readPersistedQuotaProviders } from './global-quota-source.ts';
import { waitForQuotaWork, workItem, type QuotaWorkItem, type QuotaWorkParticipant } from '../../../../packages/core/src/quota-work.ts';

export type { QuotaWorkItem } from '../../../../packages/core/src/quota-work.ts';

interface QuotaWorkSources {
  tasks: Pick<TaskService, 'listPendingWork' | 'listActiveQuotaActors'>;
  acp?: QuotaWorkParticipant;
  cliAgent?: QuotaWorkParticipant;
  codex?: QuotaWorkParticipant;
  durable?: QuotaWorkParticipant;
  chatWork?: QuotaWorkParticipant;
  chatInbox?: QuotaWorkParticipant;
  liveChat?: QuotaWorkParticipant;
  forge?: QuotaWorkParticipant;
  governance?: {
    workQueue: Pick<WorkQueueService, 'getSnapshot' | 'listActiveQuotaActors'>;
    teamExecution: QuotaWorkParticipant;
    workflowStudio: { quotaWork: QuotaWorkParticipant };
    visualStudio: { quotaWork: QuotaWorkParticipant };
    sideChat: { quotaWork: QuotaWorkParticipant };
    lienzoBlender: { quotaWork: QuotaWorkParticipant };
    lienzo11: { quotaWork: QuotaWorkParticipant };
  };
}

/** The caller owns the admission barrier. Sources are resolved lazily because Desktop registers the broker before its providers. */
export function createQuotaCheckpointWork(sources: () => QuotaWorkSources) {
  function participants(current: QuotaWorkSources): [string, QuotaWorkParticipant | undefined][] {
    const g = current.governance;
    return [['acp', current.acp], ['codex', current.codex], ['cli', current.cliAgent], ['durable', current.durable],
      ['chat-work', current.chatWork], ['chat-inbox', current.chatInbox], ['live-chat', current.liveChat], ['forge', current.forge], ['team', g?.teamExecution], ['egm', g?.workflowStudio.quotaWork],
      ['visual', g?.visualStudio.quotaWork], ['side-chat', g?.sideChat.quotaWork], ['lienzo-blender', g?.lienzoBlender.quotaWork],
      ['lienzo-11', g?.lienzo11.quotaWork]];
  }

  async function attempt(source: string, read: () => Promise<QuotaWorkItem[]> | QuotaWorkItem[], inventoryOnly = true): Promise<QuotaWorkItem[]> {
    try {
      const task = Promise.resolve(read());
      // The checkpoint coordinator owns the stop deadline and must retain the actual operation until it finishes.
      return inventoryOnly ? await waitForQuotaWork(task, 18_000) : await task;
    }
    catch { return [workItem(source, 'inventory', 'unavailable', { outcome: 'unconfirmed',
      detail: 'El servicio no confirmó su inventario o la parada. Comprueba su estado antes de continuar.' })]; }
  }

  async function stores(current: QuotaWorkSources, stopped?: QuotaWorkItem[]): Promise<QuotaWorkItem[]> {
    // Only the harness dispatcher owns the run lease. A project panel or another source may use a colliding id.
    const durable = new Map((stopped ?? []).filter(item => item.source === 'durable').map(item => [item.id, item]));
    const missingOwner = stopped === undefined ? 'pending' : 'unconfirmed';
    const [runs, queue] = await Promise.all([
      attempt('tasks', () => current.tasks.listPendingWork({}).map(run => {
        const running = ['running', 'verifying'].includes(run.status);
        const receipt = durable.get(run.id);
        const owned = receipt && receipt.taskId === run.taskId && receipt.owner === run.profileId &&
          receipt.projectId === run.controls?.workspaceId;
        return workItem('tasks', run.id, run.status, { taskId: run.taskId, sessionId: run.nativeSessionId ?? undefined,
          cursor: run.checkpoint?.lastCursor ?? undefined, outcome: running ? (owned ? receipt.outcome : missingOwner) : 'saved' });
      })),
      attempt('queue', async () => {
        const queue = await current.governance?.workQueue.getSnapshot();
        return (queue?.items ?? []).filter(item => !['completed', 'failed', 'cancelled'].includes(item.status)).map(item => {
          const lease = item.leaseOwner;
          const receipt = lease && durable.get(lease.runId);
          const owned = receipt && item.projectId === lease?.workspaceId && receipt.projectId === lease.workspaceId &&
            receipt.owner === lease.agentId && (!item.taskId || receipt.taskId === item.taskId);
          return workItem('queue', item.id, item.status, { projectId: item.projectId, taskId: item.taskId ?? undefined,
            outcome: item.status === 'running' ? (owned ? receipt.outcome : missingOwner) : 'saved' });
        });
      }),
    ]);
    return [...runs, ...queue];
  }

  return {
    activeQuotaProviders() {
      const current = sources();
      return [...new Set([
        ...readPersistedQuotaProviders(current.tasks, current.governance?.workQueue),
        ...participants(current).flatMap(([, participant]) => participant?.activeQuotaProviders?.() ?? []),
      ])];
    },
    async collect(): Promise<QuotaWorkItem[]> {
      const current = sources();
      const rows = await Promise.all(participants(current).map(([id, part]) => attempt(id, () => part?.collectQuotaWork() ?? [])));
      return [...rows.flat(), ...await stores(current)];
    },
    async stop(): Promise<QuotaWorkItem[]> {
      const current = sources();
      const stopped = (await Promise.all(participants(current).map(([id, part]) => attempt(id, () => part?.stopQuotaWork() ?? [], false)))).flat();
      return [...stopped, ...await stores(current, stopped)];
    },
  };
}
