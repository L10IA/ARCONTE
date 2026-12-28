import type { CodexProjectRun } from '../../contracts/src/codex-project.ts';
import type { CliAgentRun } from '../../contracts/src/cli-agent-project.ts';
import { isRunOperationKey } from '../../contracts/src/task.ts';
import type { CodexAppServerOptions } from '../../agents/src/codex-app-server.ts';
import { createHash } from 'node:crypto';

/** Main-only, live and deliberately narrower than a saved provider run. */
export type ProjectTurnNotice = Pick<CodexProjectRun, 'id'|'projectId'|'model'|'status'|'output'> & {
  provider: 'codex' | CliAgentRun['provider'] | 'antigravity';
  projectName?: string;
  reply?: import('./project-text-reply.ts').ProjectTextReply;
};
export type ProjectTurnObserver = (notice: ProjectTurnNotice) => void;

export function notifyProjectTurn(observer: ProjectTurnObserver | undefined, run: ProjectTurnNotice | CodexProjectRun | CliAgentRun,
  saved = true, reply?: import('./project-text-reply.ts').ProjectTextReply) {
  if (!observer) return;
  const { id, projectId, model } = run;
  try {
    observer({ id, projectId, model, provider: 'provider' in run ? run.provider : 'codex',
      ...('projectName' in run && { projectName: run.projectName }),
      ...(saved && reply && { reply }),
      status: saved ? run.status : 'interrupted',
      output: saved && run.status === 'completed' ? run.output : '' });
  } catch { /* An optional observer cannot affect a turn or its checkpoint. */ }
}

/** Trusted main-process handoff. Renderer payloads never supply this argument. */
export interface ProjectProviderTurn {
  runId: string;
  profileId: string;
  operationKey: string;
  turnIndex: number;
  repairCycle: number;
  signal: AbortSignal;
  onApprovalRequest?: CodexAppServerOptions['onApprovalRequest'];
  onAuthorizing?(): void;
  onAuthorized?(): void;
  assertCurrent(): void;
  onIdentity(nativeSessionId: string, nativeTurnId: string | null): void;
  onFinished(run: Readonly<CodexProjectRun | CliAgentRun>): void;
  onSettled?(): void;
}

/** Resolved by the provider service after validating the input and reading the exact attached bytes. */
export interface PrepareProviderTurn {
  profileId: string;
  prepare(root: string, file: string, content: string, nativeSessionId: string | null): ProjectProviderTurn;
}

export function sameDispatchProfile(row: ProviderRow & { dispatchAccountKey?: string | null },
  profileId: string | undefined, desktopProfileId: string): boolean {
  return row.profileId === profileId || (row.profileId === undefined && !!row.dispatchAccountKey && profileId === desktopProfileId);
}

/** Persist the observed native outcome first. A failed fenced callback leaves a durable reconciliation marker. */
export function saveProviderOutcome<T extends CodexProjectRun | CliAgentRun>(run: T, turn: ProjectProviderTurn | undefined, save: (row: T) => boolean): void {
  try {
    if (turn) {
      if (!save({ ...run, harnessCheckpointPending: true })) return;
      try { turn.onFinished(run); }
      catch { return; }
    }
    save(run);
  } finally { turn?.onSettled?.(); }
}

type ProviderRow = Pick<CodexProjectRun, 'id' | 'harnessRunId' | 'profileId' | 'operationKey' | 'turnIndex' | 'repairCycle' | 'harnessCheckpointPending'>;

function entryId(runId: string, operationKey: string) {
  return createHash('sha256').update(JSON.stringify([runId, operationKey])).digest('hex');
}

export function validProviderEntry(row: Partial<ProviderRow>): boolean {
  if (row.harnessRunId === undefined) return row.operationKey === undefined && row.turnIndex === undefined &&
    row.repairCycle === undefined && row.profileId === undefined && row.harnessCheckpointPending === undefined;
  return typeof row.harnessRunId === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(row.harnessRunId) &&
    typeof row.profileId === 'string' && !!row.profileId.trim() && row.profileId.length <= 512 &&
    isRunOperationKey(row.operationKey) &&
    Number.isSafeInteger(row.turnIndex) && row.turnIndex! >= 0 && Number.isSafeInteger(row.repairCycle) && row.repairCycle! >= 0 &&
    (row.harnessCheckpointPending === undefined || typeof row.harnessCheckpointPending === 'boolean') &&
    row.id === entryId(row.harnessRunId, row.operationKey);
}

export function reservedEntry(turn: ProjectProviderTurn | undefined, history: readonly ProviderRow[]) {
  if (!turn) return null;
  turn.signal.throwIfAborted();
  turn.assertCurrent();
  const entry = { id: entryId(turn.runId, turn.operationKey), harnessRunId: turn.runId, profileId: turn.profileId,
    operationKey: turn.operationKey, turnIndex: turn.turnIndex, repairCycle: turn.repairCycle };
  if (!validProviderEntry(entry) || history.some(row => row.harnessRunId === turn.runId &&
      (row.operationKey === turn.operationKey || (row.turnIndex === turn.turnIndex && row.repairCycle === turn.repairCycle)))) {
    throw new Error('La ejecución del arnés ya existe o tiene un identificador inválido. Reconcilia antes de reintentar.');
  }
  // This is a local history row key, never a new harness run ID.
  return entry;
}
