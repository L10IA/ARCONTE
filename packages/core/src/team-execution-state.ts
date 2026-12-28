import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TeamExecutionRun, TeamExecutionSnapshot } from '../../contracts/src/team-execution.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  maxProjectStateBytes,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import { assertNoSymlinkSegments, readBoundedFileByFd } from './security-primitives.ts';
import {
  revokeBundle,
  stagingBundleDirectories,
  sweepBundles,
} from './team-execution-permissions.ts';
import {
  currentAttempt,
  decisionSummary,
  parseTeamVerdicts,
  pendingVerdict,
  updateResearchStatus,
} from './team-execution-verdicts.ts';

export const MAX_RUNS = 60;

export interface PersistedTeamState {
  version: 1;
  updatedAt: string;
  runs: TeamExecutionRun[];
}

export interface TeamStateContext {
  dataRoot: string;
  statePath: string;
  now: () => Date;
  recovered: boolean;
  pendingBundleRemovals: Set<string>;
}

export function loadState(ctx: TeamStateContext): PersistedTeamState {
  assertPlainDirectory(ctx.dataRoot);
  const dir = join(ctx.dataRoot, 'team-execution');
  assertNoSymlinkSegments(ctx.statePath, { allowMissingSuffix: true });
  if (existsSync(dir)) assertPlainDirectory(dir);
  assertPlainFile(ctx.statePath);

  if (!existsSync(ctx.statePath)) {
    const empty: PersistedTeamState = {
      version: 1,
      updatedAt: ctx.now().toISOString(),
      runs: [],
    };
    mkdirSync(dir, { recursive: true });
    writeProjectState(ctx.statePath, empty);
    sweepBundles(ctx.dataRoot, dir, empty.runs, ctx.recovered, ctx.pendingBundleRemovals);
    ctx.recovered = true;
    return empty;
  }

  const stored = readBoundedFileByFd(ctx.statePath, maxProjectStateBytes, { projectRoot: ctx.dataRoot });
  const parsed = JSON.parse(stored.toString('utf8')) as Partial<PersistedTeamState>;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.runs)) {
    throw new Error('El estado de ejecución en equipo v1 guardado es incompatible.');
  }
  let changed = false;
  sweepBundles(ctx.dataRoot, dir, parsed.runs, ctx.recovered, ctx.pendingBundleRemovals);
  for (const run of parsed.runs) {
    const decided = run.status === 'accepted' || run.status === 'rejected';
    if (run.verification.rawResponse === undefined) {
      const report = run.verification;
      report.rawResponse = report.status === 'completed' ? report.summary : null;
      if (!decided && report.status === 'completed' && run.planConfirmedAt) {
        const original = parseTeamVerdicts(report.rawResponse ?? '');
        report.criteriaVerdicts = run.acceptanceCriteria.map(criterion => {
          const rows = original.filter(row => row?.criterion === criterion);
          const negative = rows.length === 1 && rows[0]?.status === 'unmet' ? rows[0] : null;
          const old = report.criteriaVerdicts?.find(row => row.criterion === criterion);
          const unmet = negative ?? (old?.status === 'unmet' ? old : null);
          return unmet
            ? {
                criterion,
                status: 'unmet',
                evidence: '',
                versionRef: null,
                note: 'Incumplimiento señalado en la revisión anterior. ' + (typeof unmet.note === 'string' ? unmet.note : ''),
              }
            : pendingVerdict(criterion, 'Pendiente de validar con las reglas actuales de cita.');
        });
        report.summary = decisionSummary(report);
        report.pendingPoints = report.criteriaVerdicts.filter(c => c.status === 'pending').map(c => c.criterion);
        if (run.status === 'awaiting-acceptance') run.status = 'awaiting-verification';
      }
      run.baseline.gitUnknownReason ??= null;
      changed = true;
    }
    if (run.planConfirmedAt === undefined) {
      run.planConfirmedAt = null;
      run.approvedPermissions = [];
      run.permissionBundleId = null;
      run.baseline.gitIdentityBefore = run.baseline.gitIdentityAfter = run.baseline.gitCommitAfter = null;
      run.baseline.gitUnchanged = null;
      if (decided) {
        run.verification.criteriaVerdicts ??= [];
        run.verification.verifierRequestedModel ??= run.verifierModel;
      } else {
        run.verification.verifierRequestedModel = run.verifierModel;
        run.verification.verifierModel = null;
        run.verification.criteriaVerdicts = run.acceptanceCriteria.map(c =>
          pendingVerdict(c, 'Registro anterior sin evidencia versionada.'));
        if (run.verification.status === 'completed') run.verification.summary = decisionSummary(run.verification);
      }
      if (run.status === 'awaiting-acceptance') {
        run.status = 'partial-failed';
        run.verification.summary = 'El informe anterior carece de un reparto confirmado y de veredictos versionados.';
      }
      changed = true;
    }
    if (!ctx.recovered) {
      for (const ws of run.workstreams) {
        const att = currentAttempt(ws);
        if (att?.status === 'running') {
          att.status = 'uncertain';
          att.error = 'La aplicación se cerró antes de registrar la finalización. Reconciliar antes de reintentar.';
          changed = true;
        }
      }
      if (run.status === 'verifying') {
        run.verification.status = 'uncertain';
        run.status = 'awaiting-verification';
        changed = true;
      } else if (run.status === 'running' || run.status === 'cancelling') {
        if (run.cancellationState === 'requested') {
          run.status = 'cancelling';
          if (run.verification.status === 'running') run.verification.status = 'uncertain';
          if (run.verification.status !== 'uncertain' && !run.workstreams.some(ws => currentAttempt(ws)?.status === 'uncertain')) {
            run.status = 'cancelled';
            run.cancellationState = 'confirmed';
          }
        } else updateResearchStatus(run);
        changed = true;
      }
    }
    if (run.permissionBundleId && ['accepted', 'rejected', 'cancelled', 'cancelling'].includes(run.status)) {
      revokeBundle(ctx.dataRoot, run, ctx.pendingBundleRemovals);
      changed = true;
    }
  }
  if (changed) writeProjectState(ctx.statePath, parsed);
  ctx.recovered = true;
  return {
    version: 1,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : ctx.now().toISOString(),
    runs: parsed.runs,
  };
}

export function saveState(ctx: TeamStateContext, state: PersistedTeamState): TeamExecutionSnapshot {
  state.updatedAt = ctx.now().toISOString();
  if (state.runs.length > MAX_RUNS) {
    const removable = state.runs.findLastIndex(run => ['accepted', 'rejected', 'cancelled'].includes(run.status));
    if (removable < 0) throw new Error('[team:too-many-runs] Cierra un equipo antes de crear otro.');
    state.runs.splice(removable, 1);
  }
  const dir = join(ctx.dataRoot, 'team-execution');
  mkdirSync(dir, { recursive: true });
  assertPlainDirectory(dir);
  writeProjectState(ctx.statePath, state);
  for (const run of state.runs) {
    if (run.permissionBundleId) stagingBundleDirectories.delete(join(dir, run.permissionBundleId));
  }
  return structuredClone({
    statePath: ctx.statePath,
    updatedAt: state.updatedAt,
    runs: state.runs,
  });
}

export function filterSnapshot(snap: TeamExecutionSnapshot, projectId?: string): TeamExecutionSnapshot {
  if (!projectId?.trim()) return snap;
  return {
    ...snap,
    runs: snap.runs.filter(r => r.projectId === projectId.trim()),
  };
}
