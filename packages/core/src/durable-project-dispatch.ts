import { quotaCheckpointPause, quotaPauseReason, stopWorkItem, workItem, type QuotaWorkItem } from './quota-work.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { CliAgentRequest, CliAgentRun } from '../../contracts/src/cli-agent-project.ts';
import type { CodexProjectRequest, CodexProjectRun } from '../../contracts/src/codex-project.ts';
import type { Run, RunStatus } from '../../contracts/src/task.ts';
import { toLeaseProof, type LeaseProof, type WorkspaceLease } from '../../contracts/src/work-queue.ts';
import type { CliAgentService } from './cli-agent-service.ts';
import type { CodexProjectService } from './codex-project-service.ts';
import { ProjectAgentAdapter, type DesktopDispatchIntent } from './project-agent-adapter.ts';
import type { PrepareProviderTurn, ProjectProviderTurn } from './project-provider-turn.ts';
import type { TaskService } from './task-service.ts';
import type { WorkQueueService } from './work-queue-service.ts';

const leaseTtlMs = 15_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Profile = 'desktop:codex' | 'desktop:claude';
type Outcome = CodexProjectRun | CliAgentRun;
type Request = CodexProjectRequest | CliAgentRequest;

function digest(values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

// Only the first turn belongs to this user action. An explicit new action always gets a fresh run.
const operationKey = (runId: string) => runId + ':0';

/** Main-process dispatcher. Context and native session are resolved by the existing service before reservation. */

export class DurableProjectDispatch {
  private readonly tasks: TaskService;
  private readonly queue: WorkQueueService;
  private readonly starting = new Map<string, { hash: string; launch: Promise<void>; profileId: Profile }>();
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void>; profileId: Profile }>();
  private quotaGeneration = 0;

  activeQuotaProviders() {
    return [...new Set([...this.starting.values(), ...this.active.values()].map(job => job.profileId === 'desktop:codex' ? 'codex' as const : 'claude-code' as const))];
  }

  collectQuotaWork(): QuotaWorkItem[] {
    return [...new Set([...this.starting.keys(), ...this.active.keys()])].map(id => {
      const run = this.tasks.findRun(id);
      return workItem('durable', id, run?.status ?? 'starting', { taskId: run?.taskId,
        owner: run?.profileId, projectId: run?.controls?.workspaceId,
        sessionId: run?.nativeSessionId ?? undefined, cursor: run?.checkpoint?.lastCursor ?? undefined });
    });
  }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    this.quotaGeneration++;
    const items = this.collectQuotaWork();
    return Promise.all(items.map(item => stopWorkItem(item, async () => {
      const job = this.active.get(item.id);
      job?.controller.abort(quotaCheckpointPause);
      await Promise.allSettled([this.starting.get(item.id)?.launch, job?.done]);
      const run = this.tasks.findRun(item.id);
      return { ...item, state: run?.status ?? 'interrupted-before-dispatch',
        cursor: run?.checkpoint?.lastCursor ?? item.cursor, sessionId: run?.nativeSessionId ?? item.sessionId,
        outcome: !run || ['running', 'waiting-approval', 'interrupted'].includes(run.status) ? 'unconfirmed' : 'saved' };
    })));
  }

  get hasActiveWork(): boolean {
    return this.starting.size > 0 || this.active.size > 0;
  }

  constructor(tasks: TaskService, workQueue: WorkQueueService) {
    this.tasks = tasks;
    this.queue = workQueue;
  }

  /** Reopen persisted outcomes even when nobody has visited the project panel yet. */
  recoverOnStartup(profile: Profile, observe: () => void, report: (error: unknown) => void): () => void {
    let timer: ReturnType<typeof setTimeout>;
    const recover = () => {
      try {
        observe();
        if (this.tasks.listPendingWork({}).some(run => run.profileId === profile && run.controls?.dispatchRequestSha256 && !this.active.has(run.id))) {
          timer = setTimeout(recover, leaseTtlMs).unref();
        }
      } catch (error) { report(error); }
    };
    timer = setTimeout(recover, 0).unref();
    return () => clearTimeout(timer);
  }

  receipts(projectId: string, profile: Profile, limit = 50) {
    return this.tasks.projectDispatchReceipts(projectId, profile, Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 200)) : 50);
  }

  runCodex(service: CodexProjectService, input: unknown): Promise<void> {
    return ProjectAgentAdapter.dispatchProject({ provider: 'codex', service }, input, (intent, launch) => this.dispatch(intent, launch));
  }

  runClaude(service: CliAgentService, input: unknown): Promise<void> {
    return ProjectAgentAdapter.dispatchProject({ provider: 'claude', service }, input, (intent, launch) => this.dispatch(intent, launch));
  }

  private async dispatch({ profileId, request, projectRoot, settings }: DesktopDispatchIntent,
    launch: (turn: PrepareProviderTurn) => void | Promise<void>): Promise<void> {
    const id = request.dispatchId === undefined ? randomUUID() : request.dispatchId;
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Identificador de despacho inválido.');
    const runId = 'desktop:' + id.toLowerCase();
    const requestHash = digest([profileId, request.projectId, projectRoot, request.file, request.prompt, request.model, ...settings]);
    const pending = this.starting.get(runId);
    const existing = this.tasks.findRun(runId);
    if (pending || existing) {
      if ((pending?.hash ?? existing?.controls?.dispatchRequestSha256) !== requestHash) {
        throw new Error('El identificador de despacho pertenece a otra instrucción o alcance.');
      }
      // A retry can observe the original attempt. It can never deliver the effect again.
      return pending?.launch;
    }
    const generation = this.quotaGeneration;
    let reservation: ProjectProviderTurn | undefined;
    const launchPromise = Promise.resolve().then(() => launch({ profileId, prepare: (root, file, content, nativeId) => {
      if (generation !== this.quotaGeneration) throw new Error(quotaPauseReason);
      if (root !== projectRoot || reservation) throw new Error('El contexto del despacho cambió.');
      const contextHash = digest([requestHash, file, content, nativeId]);
      reservation = this.reserve(runId, profileId, request, root, nativeId, requestHash, contextHash);
      return reservation;
    } }));
    this.starting.set(runId, { hash: requestHash, launch: launchPromise, profileId });
    try { await launchPromise; }
    catch (error) { reservation?.onSettled?.(); throw error; }
    finally { this.starting.delete(runId); }
  }

  private reserve(runId: string, profileId: Profile, request: Request, root: string, nativeId: string | null,
    requestHash: string, contextHash: string): ProjectProviderTurn {
    let lease = this.queue.acquireLease({ workspaceId: request.projectId, projectRoot: root, runId, agentId: profileId,
      ...(nativeId && { nativeSessionId: nativeId }), ttlMs: leaseTtlMs });
    const key = operationKey(runId);
    try {
      const title = profileId === 'desktop:claude' ? 'Consulta de Claude Code' : 'Consulta de Codex';
      const run = this.tasks.createProjectDispatchRun(title, lease, 'sha256:' + contextHash, requestHash);
      if (this.tasks.prepareRunOperation(runId, { key, payloadSha256: contextHash, turnIndex: 0, repairCycle: 0 }, lease) !== 'dispatch') {
        throw new Error('El despacho ya se reservó. Consulta su resultado.');
      }
      this.checkpoint(run, lease, null, null);
      this.status(runId, 'running', lease);
    } catch (error) { this.queue.releaseLease(lease); throw error; }
    const lost = new AbortController();
    const completion = Promise.withResolvers<void>();
    this.active.set(runId, { controller: lost, done: completion.promise, profileId });
    const heartbeat = setInterval(() => {
      try { lease = this.queue.renewLease(lease, leaseTtlMs); }
      catch { clearInterval(heartbeat); lost.abort(); }
    }, leaseTtlMs / 3);
    heartbeat.unref();
    const signal = lost.signal;
    let deadline: NodeJS.Timeout | undefined;
    return {
      runId, profileId, operationKey: key, turnIndex: 0, repairCycle: 0, signal,
      assertCurrent: () => { signal.throwIfAborted(); this.tasks.assertCurrentLease(runId, lease); },
      onAuthorizing: () => {
        const run = this.tasks.getRun(runId);
        this.checkpoint(run, lease, run.checkpoint?.lastCursor ?? null, 'delegation');
        this.status(runId, 'waiting-approval', lease);
      },
      onAuthorized: () => {
        const run = this.tasks.getRun(runId);
        if (run.status !== 'waiting-approval') return;
        deadline ??= setTimeout(() => lost.abort(), 240_000).unref();
        this.checkpoint(run, lease, run.checkpoint?.lastCursor ?? null, null);
        this.status(runId, 'running', lease);
      },
      onIdentity: (nativeSessionId, turnId) => {
        const run = this.tasks.bindNativeSession(runId, nativeSessionId, lease);
        this.checkpoint(run, lease, turnId, run.checkpoint?.waitReason ?? null);
      },
      onFinished: row => this.finish(this.tasks.getRun(runId), lease, row),
      onSettled: () => {
        clearTimeout(deadline);
        clearInterval(heartbeat);
        this.active.delete(runId);
        completion.resolve();
        try { this.queue.releaseLease(lease); } catch { /* An expired lease cannot release its successor. */ }
      },
    };
  }

  private checkpoint(run: Run, proof: LeaseProof, lastCursor: string | null, waitReason: string | null) {
    this.tasks.saveCheckpoint(run.id, { attempt: 1, turnIndex: 0, lastCursor, pendingApprovalId: null,
      contextBundleId: run.controls!.contextBundleId, waitReason }, proof);
  }

  private status(runId: string, status: RunStatus, proof: LeaseProof) {
    const run = this.tasks.getRun(runId);
    if (run.status === status) return;
    this.tasks.appendEvent({ schemaVersion: 1, payloadVersion: 1, type: 'run.status',
      eventId: `${runId}:${run.revision}:${status}`, correlationId: operationKey(run.id), taskId: run.taskId,
      runId, expectedRevision: run.revision, actor: proof.agentId, timestamp: new Date().toISOString(), status, lease: toLeaseProof(proof) });
  }

  private finish(run: Run, lease: WorkspaceLease, row?: Outcome) {
    if (!run.controls?.dispatchRequestSha256) throw new Error('Faltan los controles del despacho.');
    if (row && (row.harnessRunId !== run.id || row.operationKey !== operationKey(run.id) ||
        row.projectId !== run.controls.workspaceId || row.profileId !== run.profileId || row.turnIndex !== 0 || row.repairCycle !== 0)) {
      throw new Error('El resultado pertenece a otro despacho.');
    }
    if (row?.status === 'running' || row?.status === 'cancelling') return;
    const nativeId = row && ('provider' in row ? row.sessionId : row.threadId);
    if (nativeId) this.tasks.bindNativeSession(run.id, nativeId, lease);
    const status = row?.status === 'completed' ? 'succeeded' : row?.status ?? 'interrupted';
    // A recovered interruption is an unknown external outcome, even if the provider had already received the prompt.
    if (row && status !== 'interrupted') {
      this.tasks.confirmRunOperation(run.id, operationKey(run.id), run.controls.contextBundleId.slice('sha256:'.length), lease);
    }
    this.checkpoint(run, lease, (row && !('provider' in row) && row.turnId) || run.checkpoint?.lastCursor || null,
      status === 'interrupted' ? 'unconfirmed' : null);
    this.status(run.id, status, lease);
  }

  reconcileCodex(service: CodexProjectService, projectId?: string): void {
    this.reconcile('desktop:codex', projectId, (id, key) => service.durableOutcome(id, key),
      () => service.pendingDispatchOutcomes(projectId), row => service.acknowledgeOutcome(row));
  }

  reconcileClaude(service: CliAgentService, projectId?: string): void {
    this.reconcile('desktop:claude', projectId, (id, key) => service.durableOutcome(id, key),
      () => service.pendingDispatchOutcomes(projectId), row => service.acknowledgeOutcome(row));
  }

  private reconcile<T extends Outcome>(profile: Profile, workspaceId: string | undefined,
    lookup: (runId: string, key: string) => T | undefined, pendingOutcomes: () => T[], acknowledge: (row: T) => void) {
    for (const run of this.tasks.listPendingWork({ workspaceId })) {
      if (run.profileId !== profile || !run.controls?.dispatchRequestSha256 || this.active.has(run.id)) continue;
      let lease: WorkspaceLease;
      try {
        lease = this.queue.acquireObservationLease(run.id, leaseTtlMs, run.nativeSessionId);
      } catch (error) {
        if (error instanceof Error && /already leased|already in use|binding pending reconciliation/.test(error.message)) continue;
        throw error;
      }
      try {
        const row = lookup(run.id, operationKey(run.id));
        this.finish(run, lease, row);
      } finally { this.queue.releaseLease(lease); }
    }
    // The task commit may have succeeded before the provider history's acknowledgement made it to disk.
    for (const row of pendingOutcomes()) {
      const run = row.harnessRunId && this.tasks.findRun(row.harnessRunId);
      const status = row.status === 'completed' ? 'succeeded' : row.status;
      if (run && row.operationKey === operationKey(run.id) && run.profileId === profile &&
          run.controls?.workspaceId === row.projectId && run.status === status &&
          ['succeeded', 'interrupted', 'failed', 'cancelled'].includes(status)) acknowledge(row);
    }
  }
}
