import { createHash, randomUUID } from 'node:crypto';
import { basename, isAbsolute, relative, win32 } from 'node:path';
import {
  qaOutcomes,
  type EvaluateQaAcceptanceGateInput,
  type ExecuteQaPlanInput,
  type OpenQaRepairCycleInput,
  type QaAcceptanceGateCriterionStatus,
  type QaAcceptanceGateResult,
  type QaCaseExecutionResult,
  type QaCheckExecutionContext,
  type QaCheckExecutor,
  type QaCriterion,
  type QaEvidenceRecord,
  type QaExecutionCaseInput,
  type QaFactorySnapshot,
  type QaOutcome,
  type QaPlan,
  type QaRepairAttempt,
  type QaRepairCycle,
  type QaRepairTask,
  type QaRunRecord,
  type DeliverableCoherenceReport,
  type QaDisagreement,
  type RecordQaRepairAttemptInput,
  type RunQaRepairCycleApplyResult,
  type RunQaRepairCycleInput,
  type RunQaRepairCycleResult,
} from '../../contracts/src/qa.ts';
import {
  fingerprintQaTarget,
  normalizeQaWatchedFiles,
  prepareQaNodeCheck,
  qaTimeout,
  runQaCheck,
  validateQaRoot,
  type QaNodeCheck,
  type QaProcessResult,
  type QaTargetFingerprint,
} from './qa-runner.ts';

export const MAX_REPAIR_CYCLES = 2 as const;

const OUTCOME_SET = new Set<QaOutcome>(qaOutcomes);
const REPAIRABLE_OUTCOMES = new Set<QaOutcome>(['failed', 'flaky', 'blocked', 'inconclusive']);
const INVALID_COMMAND_CHARS = /[\x00-\x1f\x7f;&|<>$`"'!*?^()%]/;
const FORBIDDEN_SHELLS = new Set([
  'sh', 'bash', 'zsh', 'ksh', 'fish', 'dash',
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe', 'wsl', 'wsl.exe',
]);

export interface QaCaseTarget {
  criterionId: string;
  command: string | null;
  commandArgs: readonly string[];
  watchedFiles: readonly string[];
  targetRevision?: string | null;
  targetVersion: string | null;
  revisionSha256: string | null;
  timeoutMs: number;
  usesInjectedExecutor?: boolean;
}

export interface QaExecutionTarget {
  projectRoot: string | null;
  watchedFiles: string[];
  cases: QaCaseTarget[];
}

export interface PersistedQaFactoryState {
  version: 1;
  updatedAt: string;
  plans: QaPlan[];
  evidence: QaEvidenceRecord[];
  coherenceReports: DeliverableCoherenceReport[];
  disagreements: QaDisagreement[];
  runs: QaRunRecord[];
  repairCycles: QaRepairCycle[];
  repairTasks: QaRepairTask[];
  executionTargets: Record<string, QaExecutionTarget>;
  staleEvidence: Record<string, string>;
}

export interface QaRunnerHost {
  loadState(): PersistedQaFactoryState;
  saveState(state: PersistedQaFactoryState): QaFactorySnapshot;
  toSnapshot(state: PersistedQaFactoryState, projectId?: string): QaFactorySnapshot;
  registeredProjectRoot(projectId: string): string | undefined;
  now(): Date;
  defaultCheckExecutor?: QaCheckExecutor;
  allowedCommands?: readonly string[];
}

interface MeasuredQaTarget extends QaTargetFingerprint {
  targetRevision: string | null;
}

/** Validate an evidence label or run identifier. */
export function validateEvidenceLabels(runId: string, snapshot: string): void {
  if (!runId || runId.length > 160) {
    throw new Error('Toda evidencia QA requiere un runId válido.');
  }
  if (!snapshot || snapshot.length > 2000) {
    throw new Error('Toda evidencia QA requiere un snapshot/resumen de ejecución (1–2000 caracteres).');
  }
}

/** Validate a SHA-256 fingerprint hex string or null. */
export function validateQaFingerprint(value: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^[a-f\d]{64}$/i.test(value)) {
    throw new Error('[qa-factory:invalid-fingerprint] Se requiere SHA-256.');
  }
  return value.toLowerCase();
}

/** Validate a revision or version tag (1–160 printable chars, or null). */
export function validateQaRevisionLabel(value: string | null, label = 'versión'): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(`[qa-factory:invalid-version] Se requiere una ${label} de 1 a 160 caracteres.`);
  }
  return value.trim();
}

/** Validate and normalize a map of artifact SHA-256 hashes. */
export function validateArtifactSha256s(
  input?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  for (const [key, digest] of Object.entries(input)) {
    const cleanKey = key.trim();
    if (!cleanKey || typeof digest !== 'string' || !/^[0-9a-f]{64}$/i.test(digest.trim())) {
      throw new Error(`Hash SHA-256 inválido en artefacto de evidencia QA: ${key}`);
    }
    out[cleanKey] = digest.trim().toLowerCase();
  }
  return out;
}

function buildEffectiveAllowlist(configured?: readonly string[]): string[] {
  const base = ['node', 'node.exe', process.execPath];
  if (!configured?.length) return base;
  for (const item of configured) {
    if (typeof item !== 'string' || !item.trim() || INVALID_COMMAND_CHARS.test(item)) {
      throw new Error('[qa-runner:unsafe-command] Entrada inválida en la lista blanca de comandos.');
    }
    const baseName = basename(item.trim()).toLowerCase();
    const firstTok = item.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (FORBIDDEN_SHELLS.has(baseName) || FORBIDDEN_SHELLS.has(firstTok)) {
      throw new Error('[qa-runner:unsafe-command] No se permiten intérpretes de shell en la lista blanca.');
    }
  }
  return [...new Set([...base, ...configured.map(item => item.trim())])];
}

function isCommandAllowlisted(command: string, allowlist: readonly string[]): boolean {
  const normalized = process.platform === 'win32' ? command.toLowerCase() : command;
  return allowlist.some(allowed =>
    (process.platform === 'win32' ? allowed.toLowerCase() : allowed) === normalized,
  );
}

/** Validate command and arguments against the allowlist; never allow shell interpreters or traversal. */
export function validateAllowlistedCommand(
  command: string | null,
  args: readonly string[],
  configuredAllowlist?: readonly string[],
): void {
  if (!Array.isArray(args) || args.length > 32) {
    throw new Error('[qa-runner:unsafe-argument] Argumentos de comando inválidos.');
  }
  if (!command) {
    if (args.length > 0) {
      throw new Error('[qa-runner:unsafe-command] Se requiere un comando permitido para los argumentos.');
    }
    return;
  }
  if (INVALID_COMMAND_CHARS.test(command)) {
    throw new Error('[qa-runner:unsafe-command] Comando con metacaracteres de shell prohibidos.');
  }
  const cmdTrimmed = command.trim();
  const cmdBase = basename(cmdTrimmed).toLowerCase();
  const firstToken = cmdTrimmed.split(/\s+/)[0]?.toLowerCase() ?? '';
  if (FORBIDDEN_SHELLS.has(cmdBase) || FORBIDDEN_SHELLS.has(firstToken)) {
    throw new Error('[qa-runner:unsafe-command] No se permiten intérpretes de shell.');
  }
  const allowlist = buildEffectiveAllowlist(configuredAllowlist);
  if (!isCommandAllowlisted(cmdTrimmed, allowlist)) {
    throw new Error(`[qa-runner:unsafe-command] Comando fuera de lista blanca: ${cmdTrimmed}`);
  }
  for (const arg of args) {
    if (typeof arg !== 'string' || !arg.trim() || arg.length > 512 || INVALID_COMMAND_CHARS.test(arg)) {
      throw new Error('[qa-runner:unsafe-argument] Argumento con caracteres no permitidos.');
    }
    if (isAbsolute(arg) || win32.isAbsolute(arg)) {
      throw new Error('[qa-runner:unsafe-path] Los argumentos de ruta deben ser relativos al proyecto.');
    }
    const segments = arg.replaceAll('\\', '/').split('/');
    if (segments.some(seg => seg === '..')) {
      throw new Error('[qa-runner:unsafe-path] No se permite traversal ".." en argumentos.');
    }
  }
}

/** Recompute criterion satisfied count and overall status of a QA plan. */
export function updatePlanStatus(plan: QaPlan): void {
  plan.satisfiedCount = plan.criteria.filter(criterion => criterion.satisfied).length;
  const required = plan.criteria.filter(criterion => criterion.mandatory !== false);
  const acceptanceCriteria = required.length ? required : plan.criteria;
  const anyStale = plan.criteria.some(criterion => criterion.stale === true);
  if (acceptanceCriteria.every(criterion => criterion.satisfied) && !anyStale) {
    plan.overallStatus = 'satisfied';
  } else if (acceptanceCriteria.some(criterion => criterion.latestOutcome === 'failed' && !criterion.stale)) {
    plan.overallStatus = 'failing';
  } else if (plan.criteria.some(criterion => criterion.evidenceCount)) {
    plan.overallStatus = 'incomplete';
  } else {
    plan.overallStatus = 'pending';
  }
}

export function appendQaEvidence(
  state: PersistedQaFactoryState,
  plan: QaPlan,
  criterion: QaCriterion,
  evidence: QaEvidenceRecord,
): void {
  state.evidence.unshift(evidence);
  criterion.latestOutcome = evidence.outcome;
  criterion.latestRunId = evidence.runId;
  criterion.evidenceCount += 1;
  criterion.satisfied = evidence.satisfiesCriterion;
  criterion.updatedAt = evidence.recordedAt;
  if (evidence.targetRevision !== undefined) criterion.targetRevision = evidence.targetRevision;
  plan.updatedAt = evidence.recordedAt;
  updatePlanStatus(plan);
}

function findPlan(state: PersistedQaFactoryState, id: string): QaPlan {
  const plan = state.plans.find(item => item.id === id);
  if (!plan) throw new Error(`Plan de QA no encontrado: ${id}`);
  return plan;
}

function assertRunIdAvailable(state: PersistedQaFactoryState, planId: string, runId: string): void {
  const usedInRuns = state.runs.some(run => run.planId === planId && run.runId === runId);
  const usedInEvidence = state.evidence.some(item => item.planId === planId && item.runId === runId);
  if (usedInRuns || usedInEvidence) {
    throw new Error('[qa-factory:duplicate-run] El identificador de corrida ya está registrado en el plan.');
  }
}

function resolveExecutionTarget(
  host: QaRunnerHost,
  plan: QaPlan,
  previous: QaExecutionTarget | undefined,
  input: Pick<
    ExecuteQaPlanInput,
    'projectRoot' | 'watchedFiles' | 'targetVersion' | 'targetRevision' | 'targetFingerprintSha256'
  > & { cases?: readonly QaExecutionCaseInput[]; allowVirtualRoot?: boolean; preserveExecutorMode?: boolean },
): QaExecutionTarget {
  const registered = host.registeredProjectRoot(plan.projectId);
  const authorized = registered ?? previous?.projectRoot ?? input.projectRoot ?? null;
  const supplied = new Map(input.cases?.map(item => [item.criterionId, item]));
  if (
    supplied.size !== (input.cases?.length ?? 0) ||
    [...supplied.keys()].some(id => !plan.criteria.some(criterion => criterion.id === id))
  ) {
    throw new Error('[qa-factory:invalid-case] Caso desconocido o duplicado en el plan.');
  }

  const watchedFiles = normalizeQaWatchedFiles(input.watchedFiles ?? previous?.watchedFiles ?? []);
  const hasCriterionWatched = plan.criteria.some(c => (c.watchedFiles?.length ?? 0) > 0) ||
    (input.cases?.some(c => (c.watchedFiles?.length ?? 0) > 0) ?? false);

  let projectRoot: string | null = null;
  if (authorized !== null) {
    projectRoot = validateQaRoot(authorized);
    if (input.projectRoot !== undefined && relative(projectRoot, validateQaRoot(input.projectRoot)) !== '') {
      throw new Error('[qa-factory:unsafe-root] La carpeta solicitada queda fuera de la raíz autorizada.');
    }
  } else if (!input.allowVirtualRoot || watchedFiles.length > 0 || hasCriterionWatched) {
    throw new Error('[qa-factory:missing-root] Se requiere la raíz autorizada del proyecto.');
  }

  const cases = plan.criteria.map((criterion): QaCaseTarget => {
    const old = previous?.cases.find(item => item.criterionId === criterion.id);
    const next = supplied.get(criterion.id);
    const targetVersion = validateQaRevisionLabel(
      [next?.targetVersion, input.targetVersion, old?.targetVersion, criterion.targetVersion].find(
        value => value !== undefined,
      ) ?? null,
      'versión',
    );
    const targetRevision = validateQaRevisionLabel(
      [next?.targetRevision, input.targetRevision, old?.targetRevision ?? null, criterion.targetRevision].find(
        value => value !== undefined,
      ) ?? null,
      'revisión',
    );
    const revision =
      [
        next?.targetFingerprintSha256,
        input.targetFingerprintSha256,
        old?.revisionSha256,
        criterion.targetFingerprintSha256,
      ].find(value => value !== undefined) ?? null;
    return {
      criterionId: criterion.id,
      command: next?.command ?? old?.command ?? criterion.requiredCommand,
      commandArgs: next?.commandArgs ?? old?.commandArgs ?? criterion.commandArgs ?? [],
      watchedFiles: normalizeQaWatchedFiles(next?.watchedFiles ?? old?.watchedFiles ?? []),
      targetRevision,
      targetVersion,
      revisionSha256: validateQaFingerprint(revision),
      timeoutMs: qaTimeout(next?.timeoutMs ?? (input as ExecuteQaPlanInput).timeoutMs ?? old?.timeoutMs),
      usesInjectedExecutor: input.preserveExecutorMode
        ? Boolean(old?.usesInjectedExecutor)
        : !input.cases || next !== undefined
          ? Boolean(input.allowVirtualRoot)
          : Boolean(old?.usesInjectedExecutor),
    };
  });
  return { projectRoot, watchedFiles, cases };
}

function readMeasuredTarget(
  target: QaExecutionTarget,
  criterion: QaCriterion,
  config: QaCaseTarget,
  check: QaNodeCheck | null,
  allowUnavailable = false,
): MeasuredQaTarget {
  const targetRevision = config.targetRevision ?? null;
  if (target.projectRoot === null) {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          config.targetVersion,
          targetRevision,
          config.revisionSha256,
          config.command,
          config.commandArgs,
        ]),
      )
      .digest('hex');
    return {
      targetVersion: config.targetVersion,
      targetRevision,
      targetFingerprintSha256: fingerprint,
      watchedFileSha256s: {},
      unavailableFiles: [],
    };
  }
  const files = [...new Set([...target.watchedFiles, ...(criterion.watchedFiles ?? []), ...config.watchedFiles])];
  const base = fingerprintQaTarget(
    target.projectRoot,
    files,
    config.targetVersion,
    config.revisionSha256,
    check,
    allowUnavailable,
  );
  const targetFingerprintSha256 =
    targetRevision !== null
      ? createHash('sha256').update(JSON.stringify([base.targetFingerprintSha256, targetRevision])).digest('hex')
      : base.targetFingerprintSha256;
  return { ...base, targetFingerprintSha256, targetRevision };
}

function summarizeTargets(
  cases: readonly Pick<
    QaCaseExecutionResult,
    'criterionId' | 'targetRevision' | 'targetVersion' | 'targetFingerprintSha256' | 'watchedFileSha256s'
  >[],
) {
  const sorted = [...cases].sort((a, b) => a.criterionId.localeCompare(b.criterionId, 'en'));
  const versions = new Set(sorted.map(item => item.targetVersion));
  const revisions = new Set(sorted.map(item => item.targetRevision ?? null));
  return {
    targetVersion: versions.size === 1 ? sorted[0]!.targetVersion : null,
    targetRevision: revisions.size === 1 ? (sorted[0]!.targetRevision ?? null) : null,
    targetFingerprintSha256:
      sorted.length <= 1
        ? sorted[0]?.targetFingerprintSha256 ?? null
        : createHash('sha256')
            .update(JSON.stringify(sorted.map(item => [item.criterionId, item.targetFingerprintSha256])))
            .digest('hex'),
    watchedFileSha256s: Object.fromEntries(sorted.flatMap(item => Object.entries(item.watchedFileSha256s))),
  };
}

function checkDeclaredScopeWithoutTarget(
  state: PersistedQaFactoryState,
  plan: QaPlan,
  nowIso: string,
): boolean {
  let changed = false;
  for (const criterion of plan.criteria) {
    const hasDeclaredScope =
      Boolean(criterion.requiredCommand && criterion.commandArgs?.length) ||
      (criterion.watchedFiles?.length ?? 0) > 0 ||
      (criterion.targetVersion ?? null) !== null ||
      (criterion.targetRevision ?? null) !== null ||
      (criterion.targetFingerprintSha256 ?? null) !== null;
    if (!hasDeclaredScope) continue;
    const history = state.evidence.filter(
      evidence => evidence.planId === plan.id && evidence.criterionId === criterion.id,
    );
    const latest = history[0];
    if (!latest) continue;
    const reason = 'La evidencia anterior carece de una huella verificable del objetivo declarado.';
    for (const evidence of history) {
      if (state.staleEvidence[evidence.id]) continue;
      if (!evidence.targetFingerprintSha256) {
        state.staleEvidence[evidence.id] = reason;
        changed = true;
      }
    }
    const staleReason = state.staleEvidence[latest.id] ?? null;
    const satisfied = latest.satisfiesCriterion && !staleReason;
    if (criterion.satisfied !== satisfied || (criterion.staleReason ?? null) !== staleReason) {
      criterion.stale = Boolean(staleReason);
      criterion.staleReason = staleReason;
      criterion.satisfied = satisfied;
      criterion.updatedAt = nowIso;
      changed = true;
    }
  }
  if (changed) {
    updatePlanStatus(plan);
    plan.updatedAt = nowIso;
  }
  return changed;
}

function detectEvidenceDriftReason(
  evidence: QaEvidenceRecord,
  config: QaCaseTarget,
  current: MeasuredQaTarget | undefined,
  invalidReason: string | null,
): string | null {
  if (invalidReason) return invalidReason;
  if (!current) return null;
  if (evidence.targetFingerprintSha256) {
    if ((evidence.targetRevision ?? null) !== (current.targetRevision ?? null)) {
      return 'Cambió targetRevision.';
    }
    if (evidence.targetVersion !== current.targetVersion) {
      return 'Cambió targetVersion.';
    }
    const before = evidence.watchedFileSha256s ?? {};
    const after = current.watchedFileSha256s;
    const drift = [...new Set([...Object.keys(before), ...Object.keys(after)])].find(
      file => before[file] !== after[file],
    );
    if (drift) return `Cambió el SHA-256 o la disponibilidad del archivo vigilado: ${drift}.`;
    if (current.unavailableFiles.length) return `Archivo vigilado no disponible: ${current.unavailableFiles[0]}.`;
    if (evidence.targetFingerprintSha256 !== current.targetFingerprintSha256) {
      return 'Cambió targetFingerprintSha256.';
    }
    return null;
  }
  const hasTargetSpec =
    config.targetRevision !== null ||
    config.targetVersion !== null ||
    config.revisionSha256 !== null ||
    Object.keys(current.watchedFileSha256s).length > 0 ||
    current.unavailableFiles.length > 0;
  return hasTargetSpec ? 'La evidencia anterior carece de una huella del objetivo actual.' : null;
}

/** Refresh staleness flags across all evidence in a QA plan. */
export function refreshPlanEvidence(
  state: PersistedQaFactoryState,
  plan: QaPlan,
  host: QaRunnerHost,
): boolean {
  const nowIso = host.now().toISOString();
  const target = state.executionTargets[plan.id];
  if (!target) {
    return checkDeclaredScopeWithoutTarget(state, plan, nowIso);
  }

  let changed = false;
  let rootChanged = false;
  if (target.projectRoot !== null) {
    try {
      const authorized = validateQaRoot(host.registeredProjectRoot(plan.projectId) ?? target.projectRoot);
      rootChanged = relative(target.projectRoot, authorized) !== '';
    } catch {
      rootChanged = true;
    }
  } else if (host.registeredProjectRoot(plan.projectId)) {
    rootChanged = true;
  }

  for (const config of target.cases) {
    const criterion = plan.criteria.find(item => item.id === config.criterionId);
    if (!criterion) continue;
    const history = state.evidence.filter(
      evidence => evidence.planId === plan.id && evidence.criterionId === criterion.id,
    );
    const latest = history[0];
    if (!latest) continue;

    let current: MeasuredQaTarget | undefined;
    let invalidReason: string | null = rootChanged ? 'La raíz autorizada cambió o dejó de estar disponible.' : null;
    if (!invalidReason) {
      try {
        const check =
          !config.usesInjectedExecutor && target.projectRoot !== null && config.command && config.commandArgs.length
            ? prepareQaNodeCheck(config.command, config.commandArgs)
            : null;
        current = readMeasuredTarget(target, criterion, config, check, true);
      } catch {
        invalidReason = 'No se pudo verificar la configuración del objetivo de QA.';
      }
    }

    for (const evidence of history) {
      if (state.staleEvidence[evidence.id]) continue;
      const reason = detectEvidenceDriftReason(evidence, config, current, invalidReason);
      if (reason) {
        state.staleEvidence[evidence.id] = reason;
        changed = true;
      }
    }

    const staleReason = state.staleEvidence[latest.id] ?? null;
    const satisfied = latest.satisfiesCriterion && !staleReason;
    if (criterion.satisfied !== satisfied || (criterion.staleReason ?? null) !== staleReason) {
      criterion.stale = Boolean(staleReason);
      criterion.staleReason = staleReason;
      criterion.satisfied = satisfied;
      criterion.updatedAt = nowIso;
      changed = true;
    }
  }

  if (changed) {
    updatePlanStatus(plan);
    plan.updatedAt = nowIso;
  }
  return changed;
}

interface PreparedExecutionCase {
  config: QaCaseTarget;
  criterion: QaCriterion;
  check: QaNodeCheck | null;
  before: MeasuredQaTarget;
  request: QaExecutionCaseInput | undefined;
  command: string | null;
}

function prepareCasesForExecution(
  host: QaRunnerHost,
  plan: QaPlan,
  target: QaExecutionTarget,
  input: ExecuteQaPlanInput,
  executor: QaCheckExecutor | undefined,
): PreparedExecutionCase[] {
  const cases = target.cases.flatMap((config): PreparedExecutionCase[] => {
    const request = input.cases?.find(item => item.criterionId === config.criterionId);
    if (input.cases && !request) return [];
    if (request?.forceOutcome !== undefined && request.forceOutcome !== 'skipped') {
      throw new Error('[qa-factory:invalid-outcome] Solo se permite omitir un caso.');
    }
    const criterion = plan.criteria.find(item => item.id === config.criterionId)!;
    const command = config.command;
    const explicitRunner =
      request?.forceOutcome !== 'skipped' &&
      (request?.command !== undefined || request?.commandArgs !== undefined);

    let check: QaNodeCheck | null = null;
    if (executor) {
      if (request?.forceOutcome !== 'skipped' && command) {
        validateAllowlistedCommand(command, config.commandArgs, host.allowedCommands);
      }
    } else if (config.commandArgs.length || explicitRunner) {
      validateAllowlistedCommand(command, config.commandArgs, host.allowedCommands);
      check = prepareQaNodeCheck(command ?? '', config.commandArgs);
    }

    const before = readMeasuredTarget(target, criterion, config, check);
    return [{ config, criterion, check, before, request, command }];
  });
  if (cases.length === 0) {
    throw new Error('[qa-factory:missing-cases] Se requiere al menos un caso para ejecutar.');
  }
  return cases;
}

async function runSingleCase(
  plan: QaPlan,
  target: QaExecutionTarget,
  item: PreparedExecutionCase,
  runId: string,
  executor: QaCheckExecutor | undefined,
  repairTask?: QaRepairTask,
): Promise<{
  measured: MeasuredQaTarget;
  result: QaProcessResult;
  artifactIds: string[];
  artifactSha256s: Record<string, string>;
}> {
  const { config, criterion, check, before, request, command } = item;
  let measured = before;
  let result: QaProcessResult;
  const caseArtifacts = validateArtifactSha256s(request?.artifactSha256s);
  const caseArtifactIds = Array.isArray(request?.artifactIds)
    ? request.artifactIds.map(id => id.trim()).filter(Boolean)
    : [];

  const skip = request?.forceOutcome === 'skipped' || (!executor && !check);
  if (skip) {
    return {
      measured,
      result: {
        outcome: 'skipped',
        exitCode: null,
        durationMs: 0,
        outputExcerpt: request?.skipReason?.slice(0, 8000) || 'Caso omitido o sin runner configurado.',
      },
      artifactIds: caseArtifactIds,
      artifactSha256s: caseArtifacts,
    };
  }

  let execArtifactSha256s: Record<string, string> = {};
  let execArtifactIds: string[] = [];

  try {
    measured = readMeasuredTarget(target, criterion, config, check);
    if (measured.unavailableFiles.length) {
      throw new Error(`Archivo requerido no disponible: ${measured.unavailableFiles[0]}.`);
    }
    if (executor) {
      const ctx: QaCheckExecutionContext = {
        planId: plan.id,
        projectId: plan.projectId,
        runId,
        criterion: structuredClone(criterion),
        projectRoot: target.projectRoot,
        command,
        commandArgs: [...config.commandArgs],
        targetRevision: measured.targetRevision,
        targetVersion: measured.targetVersion,
        targetFingerprintSha256: measured.targetFingerprintSha256,
        watchedFileSha256s: { ...measured.watchedFileSha256s },
        timeoutMs: config.timeoutMs,
        isRepairAttempt: Boolean(repairTask),
        ...(repairTask ? { repairAttemptNumber: repairTask.attemptNumber } : {}),
      };
      const execOut = await executor(ctx);
      if (!OUTCOME_SET.has(execOut?.outcome)) {
        throw new Error(`[qa-runner:invalid-executor-result] Resultado inválido: ${String(execOut?.outcome)}`);
      }
      execArtifactSha256s = validateArtifactSha256s(execOut.artifactSha256s);
      execArtifactIds = Array.isArray(execOut.artifactIds)
        ? execOut.artifactIds.map(id => id.trim()).filter(Boolean)
        : [];
      result = {
        outcome: execOut.outcome,
        exitCode: execOut.exitCode ?? (execOut.outcome === 'passed' ? 0 : execOut.outcome === 'failed' ? 1 : null),
        durationMs: typeof execOut.durationMs === 'number' && Number.isFinite(execOut.durationMs)
          ? Math.max(0, execOut.durationMs)
          : 0,
        outputExcerpt: execOut.outputExcerpt?.trim().slice(0, 8000) || null,
      };
    } else {
      result = await runQaCheck(target.projectRoot!, check!, config.timeoutMs);
    }
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    if (message.includes('[qa-runner:invalid-executor-result]') || message.includes('Hash SHA-256 inválido')) {
      throw error;
    }
    result = {
      outcome: 'blocked',
      exitCode: null,
      durationMs: 0,
      outputExcerpt: message.slice(0, 8000),
    };
  }

  const mergedArtifacts: Record<string, string> = {
    ...measured.watchedFileSha256s,
    ...caseArtifacts,
    ...execArtifactSha256s,
  };
  const mergedIds = [...new Set([...caseArtifactIds, ...execArtifactIds, ...Object.keys(mergedArtifacts)])];

  return {
    measured,
    result,
    artifactIds: mergedIds,
    artifactSha256s: mergedArtifacts,
  };
}

function interruptRepairTasks(
  state: PersistedQaFactoryState,
  cycle: QaRepairCycle,
  nowIso: string,
): boolean {
  const interrupted = state.repairTasks.filter(task => task.cycleId === cycle.id && task.status === 'verifying');
  if (interrupted.length === 0) return false;
  for (const task of interrupted) task.status = 'interrupted';
  updateRepairStatus(cycle, false, nowIso);
  return true;
}

function updateRepairStatus(cycle: QaRepairCycle, satisfied: boolean, nowIso: string): void {
  cycle.status = satisfied ? 'resolved' : cycle.attemptCount >= MAX_REPAIR_CYCLES ? 'escalated-to-human' : 'open';
  cycle.escalatedReason =
    cycle.status === 'escalated-to-human'
      ? 'Se agotaron las dos verificaciones de reparación del caso.'
      : null;
  cycle.updatedAt = nowIso;
  cycle.closedAt = cycle.status === 'open' ? null : nowIso;
}

function completeRepair(
  state: PersistedQaFactoryState,
  task: QaRepairTask,
  result: QaCaseExecutionResult,
): void {
  const cycle = state.repairCycles.find(item => item.id === task.cycleId)!;
  const stored = state.repairTasks.find(item => item.id === task.id)!;
  stored.status = 'verified';
  stored.verificationEvidenceId = result.evidence.id;
  if (result.targetRevision !== undefined) {
    stored.targetRevision = result.targetRevision ?? null;
  }
  const attempt: QaRepairAttempt = {
    attemptNumber: task.attemptNumber,
    repairTaskId: task.id,
    repairRunId: task.repairRunId,
    outcome: result.outcome,
    summary: task.summary,
    verificationEvidenceId: result.evidence.id,
    targetRevision: result.targetRevision ?? null,
    recordedAt: result.evidence.recordedAt,
  };
  cycle.attempts.push(attempt);
  updateRepairStatus(cycle, result.satisfiesCriterion, result.evidence.recordedAt);
}

/** Execute a QA plan deterministically and persist passing/failing evidence and run records. */
export async function performQaPlanRun(
  host: QaRunnerHost,
  input: ExecuteQaPlanInput,
  repairTasks: readonly QaRepairTask[] = [],
): Promise<{ snapshot: QaFactorySnapshot; run: QaRunRecord; plan: QaPlan }> {
  const executor = input.checkExecutor ?? host.defaultCheckExecutor;
  const initial = host.loadState();
  const plan = findPlan(initial, input.planId);
  const target = resolveExecutionTarget(host, plan, initial.executionTargets[plan.id], {
    ...input,
    allowVirtualRoot: Boolean(executor),
  });
  const startedAt = host.now().toISOString();
  const runId = input.runId?.trim() ?? `qarun-${randomUUID()}`;
  const snapshotText = input.snapshot?.trim() ?? `Ejecución QA del plan ${plan.id}`;
  validateEvidenceLabels(runId, snapshotText);
  assertRunIdAvailable(initial, plan.id, runId);

  const cases = prepareCasesForExecution(host, plan, target, input, executor);
  const results: QaCaseExecutionResult[] = [];
  const taskByCriterion = new Map(repairTasks.map(task => [task.criterionId, task]));

  for (const item of cases) {
    const repairTask = taskByCriterion.get(item.criterion.id);
    const { measured, result, artifactIds, artifactSha256s } = await runSingleCase(
      plan,
      target,
      item,
      runId,
      executor,
      repairTask,
    );
    const facts = {
      ...result,
      command: item.command,
      targetRevision: measured.targetRevision,
      targetVersion: measured.targetVersion,
      targetFingerprintSha256: measured.targetFingerprintSha256,
      watchedFileSha256s: measured.watchedFileSha256s,
      satisfiesCriterion: result.outcome === 'passed',
      stale: false,
      staleReason: null,
    };
    const evidence: QaEvidenceRecord = {
      ...facts,
      id: `qaev-${randomUUID()}`,
      schemaVersion: 1,
      runId,
      planId: plan.id,
      criterionId: item.criterion.id,
      caseId: item.criterion.id,
      snapshot: snapshotText,
      artifactIds,
      artifactSha256s,
      recordedAt: host.now().toISOString(),
      commandArgs: item.config.commandArgs,
      timeoutMs: item.config.timeoutMs,
    };
    results.push({
      ...facts,
      criterionId: item.criterion.id,
      mandatory: item.criterion.mandatory !== false,
      evidence,
    });
  }

  // Merge into latest state in case legacy writers persisted while checks ran.
  const state = host.loadState();
  const updatedPlan = findPlan(state, plan.id);
  assertRunIdAvailable(state, plan.id, runId);
  refreshPlanEvidence(state, updatedPlan, host);
  state.executionTargets[plan.id] = target;

  for (const item of results) {
    const crit = updatedPlan.criteria.find(criterion => criterion.id === item.criterionId)!;
    appendQaEvidence(state, updatedPlan, crit, item.evidence);
  }
  refreshPlanEvidence(state, updatedPlan, host);

  for (const item of results) {
    const reason = state.staleEvidence[item.evidence.id];
    if (reason) {
      const status = { stale: true, staleReason: reason, satisfiesCriterion: false };
      Object.assign(item, status);
      item.evidence = { ...item.evidence, ...status };
    }
  }

  const run: QaRunRecord = {
    id: `qa-${randomUUID()}`,
    schemaVersion: 1,
    planId: plan.id,
    projectId: plan.projectId,
    runId,
    snapshot: snapshotText,
    startedAt,
    finishedAt: host.now().toISOString(),
    cases: results,
    ...summarizeTargets(results),
    overallOutcome:
      updatedPlan.overallStatus === 'satisfied'
        ? 'passed'
        : updatedPlan.overallStatus === 'failing'
          ? 'failed'
          : 'incomplete',
  };
  state.runs.unshift(run);

  for (const task of repairTasks) {
    const match = results.find(res => res.criterionId === task.criterionId);
    if (match) completeRepair(state, task, match);
  }

  return {
    snapshot: host.saveState(state),
    run: structuredClone(run),
    plan: structuredClone(updatedPlan),
  };
}

/** Evaluate whether all mandatory and non-stale QA criteria pass the acceptance gate (C10). */
export function evaluateQaAcceptanceGate(
  host: QaRunnerHost,
  input: EvaluateQaAcceptanceGateInput,
): { snapshot: QaFactorySnapshot; gate: QaAcceptanceGateResult; plan: QaPlan } {
  const state = host.loadState();
  const plan = findPlan(state, input.planId);
  let changed = refreshPlanEvidence(state, plan, host);

  if (
    input.projectRoot !== undefined ||
    input.targetRevision !== undefined ||
    input.targetVersion !== undefined ||
    input.targetFingerprintSha256 !== undefined ||
    input.watchedFiles !== undefined
  ) {
    const existingTarget = state.executionTargets[plan.id];
    const target = resolveExecutionTarget(host, plan, existingTarget, {
      ...input,
      allowVirtualRoot: Boolean(host.defaultCheckExecutor) || existingTarget?.projectRoot === null,
      preserveExecutorMode: true,
    });
    if (target.projectRoot !== null) {
      fingerprintQaTarget(target.projectRoot, target.watchedFiles, null, null, null);
    }
    state.executionTargets[plan.id] = target;
    refreshPlanEvidence(state, plan, host);
    changed = true;
  }

  const target = state.executionTargets[plan.id];
  const current =
    target?.cases.flatMap(config => {
      const criterion = plan.criteria.find(item => item.id === config.criterionId);
      if (!criterion) return [];
      try {
        const check =
          !config.usesInjectedExecutor && target.projectRoot !== null && config.command && config.commandArgs.length
            ? prepareQaNodeCheck(config.command, config.commandArgs)
            : null;
        return [{ criterionId: criterion.id, ...readMeasuredTarget(target, criterion, config, check, true) }];
      } catch {
        return [];
      }
    }) ?? [];

  const hasMandatory = plan.criteria.some(criterion => criterion.mandatory !== false);
  const criteria: QaAcceptanceGateCriterionStatus[] = plan.criteria.map(criterion => {
    const mandatory = criterion.mandatory !== false;
    const isStale = criterion.stale === true;
    const blocks = ((mandatory || !hasMandatory) && !criterion.satisfied) || isStale;
    const caseTarget = target?.cases.find(c => c.criterionId === criterion.id);
    return {
      criterionId: criterion.id,
      mandatory,
      satisfied: criterion.satisfied,
      stale: isStale,
      staleReason: criterion.staleReason ?? null,
      latestOutcome: criterion.latestOutcome,
      latestRunId: criterion.latestRunId,
      targetRevision: caseTarget?.targetRevision ?? criterion.targetRevision ?? null,
      blockedReason: blocks
        ? `${criterion.id}: ${
            criterion.staleReason ??
            (criterion.latestOutcome === null ? 'Sin evidencia de QA.' : `Resultado ${criterion.latestOutcome}.`)
          }`
        : null,
    };
  });

  const blockedReasons = criteria.flatMap(criterion => (criterion.blockedReason ? [criterion.blockedReason] : []));
  const summary = summarizeTargets(current);
  const gate: QaAcceptanceGateResult = {
    planId: plan.id,
    accepted: blockedReasons.length === 0,
    blockedReasons,
    criteria,
    staleEvidenceIds: state.evidence
      .filter(evidence => evidence.planId === plan.id && state.staleEvidence[evidence.id])
      .map(evidence => evidence.id),
    invalidatedCriterionIds: criteria.filter(criterion => criterion.stale).map(criterion => criterion.criterionId),
    checkedAt: host.now().toISOString(),
    targetRevision: summary.targetRevision,
    targetVersion: summary.targetVersion,
    currentFingerprintSha256: summary.targetFingerprintSha256,
  };

  return {
    snapshot: changed ? host.saveState(state) : host.toSnapshot(state),
    gate,
    plan: structuredClone(plan),
  };
}

/** Open or resume a bounded repair cycle for a failed QA criterion. */
export function openQaRepairCycle(
  host: QaRunnerHost,
  input: OpenQaRepairCycleInput,
): { snapshot: QaFactorySnapshot; cycle: QaRepairCycle } {
  const state = host.loadState();
  const plan = findPlan(state, input.planId);
  if (!plan.criteria.some(criterion => criterion.id === input.criterionId)) {
    throw new Error('Criterio de reparación no encontrado.');
  }
  const existing = state.repairCycles.find(
    cycle => cycle.planId === plan.id && cycle.criterionId === input.criterionId,
  );
  if (existing && existing.status !== 'resolved') {
    const changed = interruptRepairTasks(state, existing, host.now().toISOString());
    return {
      snapshot: changed ? host.saveState(state) : host.toSnapshot(state),
      cycle: structuredClone(existing),
    };
  }
  const latest = state.evidence.find(
    item =>
      item.planId === plan.id &&
      item.criterionId === input.criterionId &&
      (!input.failureEvidenceId || item.id === input.failureEvidenceId),
  );
  if (!latest || !REPAIRABLE_OUTCOMES.has(latest.outcome)) {
    throw new Error('[qa-factory:missing-failure] Se requiere evidencia de fallo del caso.');
  }
  const nowIso = host.now().toISOString();
  const cycle: QaRepairCycle = existing ?? {
    id: `qarepair-${randomUUID()}`,
    schemaVersion: 1,
    planId: plan.id,
    criterionId: input.criterionId,
    originalFailureEvidenceId: latest.id,
    originalFailureRunId: latest.runId,
    originalOutcome: latest.outcome,
    maxAutomaticAttempts: MAX_REPAIR_CYCLES,
    attemptCount: 0,
    status: 'open',
    escalatedReason: null,
    attempts: [],
    openedAt: nowIso,
    updatedAt: nowIso,
    closedAt: null,
  };

  if (existing) {
    if (cycle.attemptCount >= MAX_REPAIR_CYCLES) {
      throw new Error('[qa-factory:repair-limit] El caso agotó sus dos verificaciones de reparación.');
    }
    const resolvedEvidenceId = cycle.attempts.at(-1)?.verificationEvidenceId;
    const latestIndex = state.evidence.indexOf(latest);
    if (latestIndex >= state.evidence.findIndex(item => item.id === resolvedEvidenceId)) {
      throw new Error('[qa-factory:repair-resolved] La reparación ya se verificó con evidencia posterior.');
    }
    Object.assign(cycle, { status: 'open', updatedAt: nowIso, closedAt: null });
  } else {
    state.repairCycles.unshift(cycle);
  }

  return { snapshot: host.saveState(state), cycle: structuredClone(cycle) };
}

function resolveCriterionRunnerConfig(
  host: QaRunnerHost,
  state: PersistedQaFactoryState,
  plan: QaPlan,
  criterion: QaCriterion,
  original: QaEvidenceRecord,
  executor: QaCheckExecutor | undefined,
): { command: string | null; commandArgs: readonly string[]; timeoutMs: number | undefined } {
  const config = state.executionTargets[plan.id]?.cases.find(item => item.criterionId === criterion.id);
  const recordedRunner = original.commandArgs?.length ? original : null;
  const command = config ? config.command : recordedRunner?.command ?? criterion.requiredCommand;
  const commandArgs = config?.commandArgs ?? recordedRunner?.commandArgs ?? criterion.commandArgs ?? [];

  if (executor) {
    if (command) validateAllowlistedCommand(command, commandArgs, host.allowedCommands);
  } else {
    if (!command) throw new Error('[qa-factory:missing-runner] La reparación requiere el runner del caso fallido.');
    validateAllowlistedCommand(command, commandArgs, host.allowedCommands);
    prepareQaNodeCheck(command, commandArgs);
  }
  return { command, commandArgs, timeoutMs: config?.timeoutMs ?? original.timeoutMs };
}

/** Record and verify a single repair attempt against an already-opened cycle. */
export async function recordQaRepairAttempt(
  host: QaRunnerHost,
  input: RecordQaRepairAttemptInput,
): Promise<{ snapshot: QaFactorySnapshot; cycle: QaRepairCycle; plan: QaPlan }> {
  const executor = input.checkExecutor ?? host.defaultCheckExecutor;
  const state = host.loadState();
  const cycle = state.repairCycles.find(item => item.id === input.cycleId);
  if (!cycle) throw new Error('Ciclo de reparación no encontrado.');
  if (interruptRepairTasks(state, cycle, host.now().toISOString())) host.saveState(state);
  if (cycle.attemptCount >= MAX_REPAIR_CYCLES) {
    throw new Error('[qa-factory:repair-limit] El caso agotó sus dos verificaciones de reparación.');
  }
  if (cycle.status !== 'open') {
    throw new Error('[qa-factory:repair-closed] El ciclo de reparación ya está cerrado.');
  }

  const plan = findPlan(state, cycle.planId);
  const criterion = plan.criteria.find(item => item.id === cycle.criterionId)!;
  const original = state.evidence.find(item => item.id === cycle.originalFailureEvidenceId)!;
  const runnerCfg = resolveCriterionRunnerConfig(host, state, plan, criterion, original, executor);

  const summary = input.summary?.trim();
  if (!summary || summary.length > 2000) {
    throw new Error('Describe la reparación con un resumen de 1 a 2000 caracteres.');
  }
  const runId = input.repairRunId?.trim() ?? `qaverify-${randomUUID()}`;
  const snapshotText = input.snapshot?.trim() ?? summary;
  const taskId = input.repairTaskId?.trim() ?? `qatask-${randomUUID()}`;
  validateEvidenceLabels(runId, snapshotText);
  assertRunIdAvailable(state, plan.id, runId);
  if (!taskId || taskId.length > 160 || state.repairTasks.some(task => task.id === taskId)) {
    throw new Error('Identificador de tarea de reparación inválido o duplicado.');
  }

  const repairCase: QaExecutionCaseInput = {
    criterionId: criterion.id,
    ...(runnerCfg.command !== null ? { command: runnerCfg.command } : {}),
    commandArgs: runnerCfg.commandArgs,
    ...(runnerCfg.timeoutMs !== undefined ? { timeoutMs: runnerCfg.timeoutMs } : {}),
    ...(input.targetRevision !== undefined ? { targetRevision: input.targetRevision } : {}),
    ...(input.targetVersion !== undefined ? { targetVersion: input.targetVersion } : {}),
    ...(input.targetFingerprintSha256 !== undefined ? { targetFingerprintSha256: input.targetFingerprintSha256 } : {}),
    ...(input.watchedFiles !== undefined ? { watchedFiles: input.watchedFiles } : {}),
  };

  // Validate root & target configuration before consuming a repair attempt.
  resolveExecutionTarget(host, plan, state.executionTargets[plan.id], {
    cases: [repairCase],
    allowVirtualRoot: Boolean(executor),
  });

  const targetRevision =
    input.targetRevision !== undefined ? validateQaRevisionLabel(input.targetRevision, 'revisión') : null;
  const task: QaRepairTask = {
    id: taskId,
    cycleId: cycle.id,
    planId: plan.id,
    criterionId: criterion.id,
    attemptNumber: cycle.attemptCount === 0 ? 1 : 2,
    repairRunId: runId,
    summary,
    status: 'verifying',
    createdAt: host.now().toISOString(),
    verificationEvidenceId: null,
    targetRevision,
  };
  cycle.attemptCount = task.attemptNumber;
  cycle.updatedAt = task.createdAt;
  state.repairTasks.unshift(task);
  // Reserve the attempt before launch so an interrupted run cannot bypass the cap.
  host.saveState(state);

  try {
    const result = await performQaPlanRun(
      host,
      {
        planId: plan.id,
        runId,
        snapshot: snapshotText,
        cases: [repairCase],
        ...(input.checkExecutor ? { checkExecutor: input.checkExecutor } : {}),
      },
      [task],
    );
    return {
      snapshot: result.snapshot,
      plan: result.plan,
      cycle: result.snapshot.repairCycles!.find(item => item.id === cycle.id)!,
    };
  } catch (error) {
    const latest = host.loadState();
    const interrupted = latest.repairCycles.find(item => item.id === cycle.id);
    if (interrupted && interruptRepairTasks(latest, interrupted, host.now().toISOString())) {
      host.saveState(latest);
    }
    throw error;
  }
}

function selectRepairCriterionIds(
  state: PersistedQaFactoryState,
  plan: QaPlan,
  input: RunQaRepairCycleInput,
): string[] {
  if (input.criterionId !== undefined) {
    if (!plan.criteria.some(c => c.id === input.criterionId)) {
      throw new Error('Criterio de reparación no encontrado.');
    }
    return [input.criterionId];
  }
  if (input.criterionIds !== undefined) {
    if (!Array.isArray(input.criterionIds) || input.criterionIds.length === 0) {
      throw new Error('[qa-factory:missing-cases] Se requiere al menos un criterio para reparar.');
    }
    const unique = [...new Set(input.criterionIds)];
    if (unique.length !== input.criterionIds.length || unique.some(id => !plan.criteria.some(c => c.id === id))) {
      throw new Error('[qa-factory:invalid-case] Criterio de reparación desconocido o duplicado.');
    }
    return unique;
  }
  const affected = plan.criteria
    .filter(criterion => {
      if (criterion.latestOutcome && REPAIRABLE_OUTCOMES.has(criterion.latestOutcome)) return true;
      return state.repairCycles.some(
        cycle => cycle.planId === plan.id && cycle.criterionId === criterion.id && cycle.status === 'open',
      );
    })
    .map(criterion => criterion.id);
  if (affected.length === 0) {
    throw new Error('[qa-factory:missing-failure] No hay casos fallidos pendientes de reparación en el plan.');
  }
  return affected;
}

/**
 * E5-3: Link failed check(s) to repair task(s), optionally apply a repair hook,
 * re-execute ONLY affected checks on the new revision, enforce max 2 automatic cycles,
 * and preserve original failure evidence immutably in history.
 */
export async function runQaRepairCycle(
  host: QaRunnerHost,
  input: RunQaRepairCycleInput,
): Promise<RunQaRepairCycleResult> {
  const executor = input.checkExecutor ?? host.defaultCheckExecutor;
  const summary = input.summary?.trim();
  if (!summary || summary.length > 2000) {
    throw new Error('Describe la reparación con un resumen de 1 a 2000 caracteres.');
  }

  const state = host.loadState();
  const plan = findPlan(state, input.planId);
  const targetCriterionIds = selectRepairCriterionIds(state, plan, input);
  const runId = input.repairRunId?.trim() ?? `qaverify-${randomUUID()}`;
  const snapshotText = input.snapshot?.trim() ?? summary;
  validateEvidenceLabels(runId, snapshotText);
  assertRunIdAvailable(state, plan.id, runId);

  const nowIso = host.now().toISOString();
  const defaultTargetRevision =
    input.targetRevision !== undefined ? validateQaRevisionLabel(input.targetRevision, 'revisión') : undefined;
  const defaultTargetVersion =
    input.targetVersion !== undefined ? validateQaRevisionLabel(input.targetVersion, 'versión') : undefined;
  const defaultFingerprint =
    input.targetFingerprintSha256 !== undefined
      ? validateQaFingerprint(input.targetFingerprintSha256)
      : undefined;

  interface PreparedRepairEntry {
    criterion: QaCriterion;
    cycle: QaRepairCycle;
    isNewCycle: boolean;
    originalEvidence: QaEvidenceRecord;
    attemptNumber: 1 | 2;
    taskId: string;
    runnerCfg: { command: string | null; commandArgs: readonly string[]; timeoutMs: number | undefined };
  }

  const entries: PreparedRepairEntry[] = [];
  const usedTaskIds = new Set<string>();

  for (let idx = 0; idx < targetCriterionIds.length; idx++) {
    const criterionId = targetCriterionIds[idx]!;
    const criterion = plan.criteria.find(c => c.id === criterionId)!;
    const existing = state.repairCycles.find(
      cycle => cycle.planId === plan.id && cycle.criterionId === criterionId,
    );

    if (existing && existing.status !== 'resolved') {
      interruptRepairTasks(state, existing, nowIso);
    }

    if (existing && existing.attemptCount >= MAX_REPAIR_CYCLES) {
      throw new Error('[qa-factory:repair-limit] El caso agotó sus dos verificaciones de reparación.');
    }

    const latest = state.evidence.find(
      item =>
        item.planId === plan.id &&
        item.criterionId === criterionId &&
        (!input.failureEvidenceId || item.id === input.failureEvidenceId),
    );
    if (!latest || !REPAIRABLE_OUTCOMES.has(latest.outcome)) {
      throw new Error('[qa-factory:missing-failure] Se requiere evidencia de fallo del caso.');
    }

    if (existing?.status === 'resolved') {
      const resolvedEvidenceId = existing.attempts.at(-1)?.verificationEvidenceId;
      const latestIndex = state.evidence.indexOf(latest);
      if (latestIndex >= state.evidence.findIndex(item => item.id === resolvedEvidenceId)) {
        throw new Error('[qa-factory:repair-resolved] La reparación ya se verificó con evidencia posterior.');
      }
    }

    const cycle: QaRepairCycle = existing ?? {
      id: `qarepair-${randomUUID()}`,
      schemaVersion: 1,
      planId: plan.id,
      criterionId,
      originalFailureEvidenceId: latest.id,
      originalFailureRunId: latest.runId,
      originalOutcome: latest.outcome,
      maxAutomaticAttempts: MAX_REPAIR_CYCLES,
      attemptCount: 0,
      status: 'open',
      escalatedReason: null,
      attempts: [],
      openedAt: nowIso,
      updatedAt: nowIso,
      closedAt: null,
    };

    const originalEvidence = existing
      ? (state.evidence.find(item => item.id === existing.originalFailureEvidenceId) ?? latest)
      : latest;

    const taskId =
      input.repairTaskId?.trim()
        ? (targetCriterionIds.length === 1 ? input.repairTaskId.trim() : `${input.repairTaskId.trim()}-${idx + 1}`)
        : `qatask-${randomUUID()}`;
    if (
      !taskId ||
      taskId.length > 160 ||
      usedTaskIds.has(taskId) ||
      state.repairTasks.some(task => task.id === taskId)
    ) {
      throw new Error('Identificador de tarea de reparación inválido o duplicado.');
    }
    usedTaskIds.add(taskId);

    const runnerCfg = resolveCriterionRunnerConfig(host, state, plan, criterion, originalEvidence, executor);
    entries.push({
      criterion,
      cycle,
      isNewCycle: !existing,
      originalEvidence,
      attemptNumber: cycle.attemptCount === 0 ? 1 : 2,
      taskId,
      runnerCfg,
    });
  }

  // Pre-validate root and execution target for affected cases BEFORE reserving any attempts.
  const preCases: QaExecutionCaseInput[] = entries.map(entry => ({
    criterionId: entry.criterion.id,
    ...(entry.runnerCfg.command !== null ? { command: entry.runnerCfg.command } : {}),
    commandArgs: entry.runnerCfg.commandArgs,
    ...(entry.runnerCfg.timeoutMs !== undefined ? { timeoutMs: entry.runnerCfg.timeoutMs } : {}),
    ...(defaultTargetRevision !== undefined ? { targetRevision: defaultTargetRevision } : {}),
    ...(defaultTargetVersion !== undefined ? { targetVersion: defaultTargetVersion } : {}),
    ...(defaultFingerprint !== undefined ? { targetFingerprintSha256: defaultFingerprint } : {}),
    ...(input.watchedFiles !== undefined ? { watchedFiles: input.watchedFiles } : {}),
  }));
  resolveExecutionTarget(host, plan, state.executionTargets[plan.id], {
    ...(input.projectRoot !== undefined ? { projectRoot: input.projectRoot } : {}),
    cases: preCases,
    allowVirtualRoot: Boolean(executor),
  });

  // Reserve attempts before invoking applyRepair / runner so interruptions cannot bypass the cap.
  const tasks: QaRepairTask[] = [];
  for (const entry of entries) {
    if (entry.isNewCycle) {
      state.repairCycles.unshift(entry.cycle);
    } else {
      Object.assign(entry.cycle, { status: 'open', updatedAt: nowIso, closedAt: null });
    }
    const task: QaRepairTask = {
      id: entry.taskId,
      cycleId: entry.cycle.id,
      planId: plan.id,
      criterionId: entry.criterion.id,
      attemptNumber: entry.attemptNumber,
      repairRunId: runId,
      summary,
      status: 'verifying',
      createdAt: nowIso,
      verificationEvidenceId: null,
      targetRevision: defaultTargetRevision ?? null,
    };
    entry.cycle.attemptCount = entry.attemptNumber;
    entry.cycle.updatedAt = nowIso;
    state.repairTasks.unshift(task);
    tasks.push(task);
  }
  host.saveState(state);

  try {
    const finalCases: QaExecutionCaseInput[] = [];
    for (let idx = 0; idx < entries.length; idx++) {
      const entry = entries[idx]!;
      const task = tasks[idx]!;
      let applyResult: RunQaRepairCycleApplyResult | void = undefined;
      if (input.applyRepair) {
        applyResult = await input.applyRepair({
          cycle: structuredClone(entry.cycle),
          attemptNumber: entry.attemptNumber,
          criterionId: entry.criterion.id,
          originalFailure: structuredClone(entry.originalEvidence),
        });
      }

      const nextSummary = applyResult?.summary?.trim() || summary;
      const nextRev =
        applyResult?.targetRevision !== undefined
          ? validateQaRevisionLabel(applyResult.targetRevision, 'revisión')
          : defaultTargetRevision;
      const nextVer =
        applyResult?.targetVersion !== undefined
          ? validateQaRevisionLabel(applyResult.targetVersion, 'versión')
          : defaultTargetVersion;
      const nextFp =
        applyResult?.targetFingerprintSha256 !== undefined
          ? validateQaFingerprint(applyResult.targetFingerprintSha256)
          : defaultFingerprint;
      const nextWatched = applyResult?.watchedFiles ?? input.watchedFiles;

      if (nextSummary !== task.summary || (nextRev !== undefined && nextRev !== task.targetRevision)) {
        const currentState = host.loadState();
        const storedTask = currentState.repairTasks.find(item => item.id === task.id);
        if (storedTask) {
          storedTask.summary = nextSummary;
          if (nextRev !== undefined) storedTask.targetRevision = nextRev;
          host.saveState(currentState);
        }
        task.summary = nextSummary;
        if (nextRev !== undefined) task.targetRevision = nextRev;
      }

      finalCases.push({
        criterionId: entry.criterion.id,
        ...(entry.runnerCfg.command !== null ? { command: entry.runnerCfg.command } : {}),
        commandArgs: entry.runnerCfg.commandArgs,
        ...(entry.runnerCfg.timeoutMs !== undefined ? { timeoutMs: entry.runnerCfg.timeoutMs } : {}),
        ...(nextRev !== undefined ? { targetRevision: nextRev } : {}),
        ...(nextVer !== undefined ? { targetVersion: nextVer } : {}),
        ...(nextFp !== undefined ? { targetFingerprintSha256: nextFp } : {}),
        ...(nextWatched !== undefined ? { watchedFiles: nextWatched } : {}),
      });
    }

    const result = await performQaPlanRun(
      host,
      {
        planId: plan.id,
        runId,
        snapshot: snapshotText,
        ...(input.projectRoot !== undefined ? { projectRoot: input.projectRoot } : {}),
        cases: finalCases,
        ...(input.checkExecutor ? { checkExecutor: input.checkExecutor } : {}),
      },
      tasks,
    );

    const updatedCycles = entries.map(
      entry => result.snapshot.repairCycles!.find(item => item.id === entry.cycle.id)!,
    );
    const updatedTask = result.snapshot.repairTasks!.find(item => item.id === tasks[0]!.id)!;

    return {
      snapshot: result.snapshot,
      cycle: updatedCycles[0]!,
      cycles: updatedCycles,
      repairTask: updatedTask,
      run: result.run,
      plan: result.plan,
      reExecutedCriterionIds: targetCriterionIds,
    };
  } catch (error) {
    const latest = host.loadState();
    const interruptedNow = host.now().toISOString();
    let changed = false;
    for (const entry of entries) {
      const cycle = latest.repairCycles.find(item => item.id === entry.cycle.id);
      if (cycle) {
        changed = interruptRepairTasks(latest, cycle, interruptedNow) || changed;
      }
    }
    if (changed) host.saveState(latest);
    throw error;
  }
}
