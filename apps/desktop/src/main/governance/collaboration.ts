import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { app, ipcMain } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ConfirmHandoffInput,
  PrepareHandoffInput,
  ReconcileHandoffWriteInput,
  ResolveDecisionInput,
} from '../../../../../packages/contracts/src/collaboration.ts';
import {
  CollaborationService,
  decideReviewedTeamReport,
} from '../../../../../packages/core/src/collaboration-service.ts';
import type { WorkQueueService } from '../../../../../packages/core/src/work-queue-service.ts';
import type {
  WorkflowStudioService,
  WorkflowProjectInfo,
} from '../../../../../packages/core/src/workflow-studio-service.ts';
import type { TeamExecutionService } from '../../../../../packages/core/src/team-execution-service.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  readAcpWorkspaceSources,
} from '../../../../../packages/storage/src/acp-workspace-store.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  assertSafeIpcLocalPath,
  checkedIpcRecord,
  maskIpcPath,
  maskSnapshotStatePath,
  rejectIpcProjectRoot,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';
import { resolveDefaultRepoRoot } from './project-sources.ts';
import { mapAgentIdToCliProvider } from './executor-support.ts';

const COLLABORATION_METHODS = new Set([
  'getSnapshot',
  'prepareHandoff',
  'reconcileHandoffWrite',
  'confirmHandoff',
  'resolveDecision',
  'inspectMcpBridges',
]);

export function createCollaborationService(
  dataRoot: string,
  getProjects: () => WorkflowProjectInfo[],
  workflowStudio: WorkflowStudioService,
  workQueue: WorkQueueService,
  teamExecution: TeamExecutionService,
): CollaborationService {
  return new CollaborationService(dataRoot, {
    getProjects,
    workflowStudio,
    getTaskSessionObservedAt: async (projectId, taskId, agentId, sessionId) => {
      if (agentId === 'antigravity') {
        const task = readAcpWorkspaceSources(dataRoot).tasks.find(t =>
          t.projectId === projectId && t.id === taskId && t.sessionId === sessionId);
        if (task) return task.history.find(entry => entry.data?.sessionId === sessionId)?.at ?? task.createdAt;
      }
      const provider = mapAgentIdToCliProvider(agentId);
      const historyDir = join(dataRoot, 'cli-agents');
      if (provider && existsSync(historyDir)) {
        assertPlainDirectory(historyDir);
        const path = join(historyDir, 'project-runs-v1.json');
        assertPlainFile(path);
        if (existsSync(path)) {
          const history = JSON.parse(readFileSync(path, 'utf8'));
          if (history.version !== 1 || !Array.isArray(history.runs)) throw new Error('Historial CLI incompatible.');
          const matching: Array<{ id: string; startedAt: string }> = history.runs.filter((r: {
            projectId: string; provider: string; sessionId?: string;
          }) => r?.projectId === projectId && r.provider === provider && r.sessionId === sessionId);
          // Una continuación más reciente no rejuvenece una sesión ya observada.
          if (matching.some(r => r.id === taskId)) return matching.map(r => r.startedAt).sort()[0] ?? null;
        }
      }
      const { runs } = await teamExecution.getSnapshot(projectId);
      const observations: string[] = [];
      for (const run of runs.filter(r => r.taskId === taskId && r.projectId === projectId)) {
        for (const line of run.workstreams) {
          for (const attempt of line.attempts) {
            if (attempt.agentId === agentId && attempt.sessionId === sessionId && attempt.startedAt) observations.push(attempt.startedAt);
          }
        }
        const review = run.verification;
        if (review.verifierAgentId === agentId && review.verifierSessionId === sessionId && review.checkedAt) {
          observations.push(review.checkedAt);
        }
      }
      return observations.sort()[0] ?? null;
    },
    hasUncertainWrite: async (projectId, taskId) => {
      try {
        const snap = await workQueue.getSnapshot(projectId);
        const hit = snap.items.find(
          item =>
            item.incompleteWork &&
            (item.taskId === taskId || !item.taskId) &&
            (item.status === 'running' || item.status === 'waiting-permission' || item.status === 'failed'),
        );
        return hit
          ? { uncertain: true, detail: hit.waitReason || `Elemento en cola "${hit.title}" con escritura incompleta.` }
          : { uncertain: false, detail: null };
      } catch {
        return { uncertain: true, detail: 'No se pudo consultar la cola de escrituras.' };
      }
    },
    getPendingTeamDecisions: async () => {
      const teamSnap = await teamExecution.getSnapshot();
      const projects = new Map(getProjects().map(p => [p.id, p]));
      return teamSnap.runs
        .filter(run => run.status === 'awaiting-acceptance')
        .map(run => ({
          id: run.id,
          kind: 'team-report' as const,
          projectId: run.projectId,
          projectName: projects.get(run.projectId)?.name ?? run.projectId,
          title: `Informe de equipo: ${run.title}`,
          summary: run.verification.summary,
          reviewedVersionTag: run.verification.checkedAt || run.updatedAt,
          createdAt: run.updatedAt,
          evidenceRefs: run.baseline.sourceHashes.map(s => ({
            label: s.relativePath,
            path: s.relativePath,
            sha256: s.sha256,
          })),
          dependentSteps: [`Aceptación final en tarea ${run.taskId}`],
          allowedActions: ['approve' as const, 'reject' as const],
        }));
    },
    resolveTeamDecision: async ({ itemId, action, decidedBy, note, authority }) => {
      await decideReviewedTeamReport(teamExecution, getProjects(), {
        runId: itemId,
        decision: action === 'approve' ? 'accepted' : 'rejected',
        decidedBy,
        note,
        authority,
      });
    },
    mcpBridgesSrcDir: app.isPackaged
      ? join(process.resourcesPath, 'mcp-bridges', 'src')
      : join(resolveDefaultRepoRoot(), 'packages', 'mcp-bridges', 'src'),
  });
}

export function registerCollaboration(assertSender: AssertSender, collaboration: CollaborationService): void {
  handleDesktopIpc(ipcMain, desktopChannels.collaboration, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !COLLABORATION_METHODS.has(method)) {
        throw new Error(`Operación de colaboración v1 desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input, method === 'resolveDecision' ? ['authority'] : []);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await collaboration.getSnapshot());
        case 'prepareHandoff': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'collaboration:unsafe-project-root');
          return maskSnapshotStatePath(await collaboration.prepareHandoff(payload as unknown as PrepareHandoffInput));
        }
        case 'reconcileHandoffWrite': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'collaboration:unsafe-project-root');
          return maskSnapshotStatePath(
            await collaboration.reconcileHandoffWrite(payload as unknown as ReconcileHandoffWriteInput),
          );
        }
        case 'confirmHandoff': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'collaboration:unsafe-project-root');
          return maskSnapshotStatePath(
            await collaboration.confirmHandoff(payload as unknown as ConfirmHandoffInput),
          );
        }
        case 'resolveDecision': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'collaboration:unsafe-project-root');
          return maskSnapshotStatePath(
            await collaboration.resolveDecision({ ...(payload as unknown as ResolveDecisionInput), authority: 'local-authored' }),
          );
        }
        case 'inspectMcpBridges': {
          let rootArg: string | undefined;
          if (input !== undefined && input !== null) {
            if (typeof input === 'string') {
              if (input !== '') rootArg = assertSafeIpcLocalPath(input, 'projectRoot');
            } else {
              const rec = checkedIpcRecord(input, ['projectRoot']);
              if (rec.projectRoot !== undefined && rec.projectRoot !== null && rec.projectRoot !== '') {
                rootArg = assertSafeIpcLocalPath(rec.projectRoot, 'projectRoot');
              }
            }
          }
          const report = await collaboration.inspectMcpBridges(rootArg);
          return {
            ...report,
            servers: report.servers.map(server => ({ ...server, scriptPath: maskIpcPath(server.scriptPath) })),
          };
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de colaboración.');
    }
  });
}
