import { createHash, randomUUID } from 'node:crypto';
import { diagnosticFailure } from './diagnostic-metadata.ts';
import { isAbsolute, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import {
  BASE_TEAM_TEMPLATE_ID,
  isApiWorkerMemberId,
  type TeamMemberId,
  type TeamTemplate,
} from '../../contracts/src/api-workers.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import { needsTeamReviewApproval, orchestratorPlanScope, type TeamTarget, teamAgentReady, teamAvailabilityIssue, teamPermissionScopes } from '../../contracts/src/team-execution.ts';
import type {
  AcceptTeamReportInput,
  CancelTeamRunInput,
  ConfirmTeamRunInput,
  PlanWithOrchestratorInput,
  ProposeTeamRunInput,
  ReconcileRetryWorkstreamInput,
  RunTeamVerificationInput,
  SetCoordinatorAvailabilityInput,
  TeamAgentAvailability,
  TeamBaselineSourceHash,
  TeamExecutionApi,
  TeamExecutionRun,
  TeamExecutionSnapshot,
  TeamRunSeat,
  TeamSecondOpinion,
  TeamWorkstream,
  TeamWorkstreamAttempt,
} from '../../contracts/src/team-execution.ts';
import { assertLocalProjectPath } from '../../storage/src/acp-workspace-store.ts';
import { isAllowedEgmModelForAgent } from './egm-factory-pack.ts';
import { PolicyBrokerService } from './policy-broker-service.ts';
import {
  quotaProvider,
  safeQuotaEvidence,
  safeQuotaReference,
  stopWorkItem,
  quotaCheckpointPause as teamQuotaPause,
  workItem,
  type QuotaProvider,
  type QuotaWorkItem,
} from './quota-work.ts';
import {
  MAX_SOURCE_FILES,
  cleanOrphanGitDirectories,
  gitFailureReason,
  readGitBaseline,
  readSafeSourceFile,
  recordGitAfter,
} from './team-execution-git.ts';
import {
  TEAM_CANDIDATES,
  evaluatePolicyForWorkstream,
  extraSeats,
  removeBundle,
  resealSeats,
  revokeBundle,
  sealWorker,
  stagePermissions,
  staleSeatScopes,
  type TeamApiWorkers,
} from './team-execution-permissions.ts';
import {
  VALID_TEAM_AGENTS,
  applyConfirmWorkstreamOverrides,
  applyOrchestratorPlanOutcome,
  buildAvailability,
  buildProposedTeamRun,
  cliAgentOf,
  runOrchestratorPlanLoop,
} from './team-execution-planner.ts';
import {
  filterSnapshot,
  loadState as loadTeamState,
  saveState as saveTeamState,
  type PersistedTeamState,
  type TeamStateContext,
} from './team-execution-state.ts';
import {
  currentAttempt,
  decisionSummary,
  defaultModelFor,
  parseTeamVerdicts,
  pendingVerdict,
  teamVerificationPrompt,
  updateResearchStatus,
  validatedVerdicts,
} from './team-execution-verdicts.ts';
import {
  WORKER_LIMITS,
  absorbFailedCall,
  reviewFront,
  runSecondOpinion,
  runSingleAttempt,
  settleTally,
  teamDispatchGuard,
  type TeamExecutor,
  type TeamExecutorInput,
  type TeamExecutorResult,
  type TeamWorkerRuntime,
} from './team-execution-workers.ts';
import {
  ConnectionGate,
  MIN_CALL_TOKENS,
  capReachedMessage,
  frontCallsUsed,
  workerTokensUsed,
} from './team-hierarchy.ts';
import { sealWorkflowRoot } from './workflow-project-root.ts';
import type { WorkflowProjectInfo } from './workflow-studio-service.ts';

export type { TeamApiWorkers, TeamExecutor, TeamExecutorInput, TeamExecutorResult };
export { gitFailureReason, parseTeamVerdicts, readGitBaseline, readSafeSourceFile };

export interface TeamTemplateSource { resolve(id?: string | null): TeamTemplate }

// La revisión y la segunda opinión reciben la unión de las fuentes de los frentes.
// Los cambios de contenido en disco se evalúan aparte como deriva de la evidencia.
function reviewFiles(run: TeamExecutionRun, expected = run): string[] {
  const files = new Set(run.workstreams.flatMap(ws => ws.sourceFiles));
  const hashes = run.baseline.sourceHashes;
  const original = new Map(expected.baseline.sourceHashes.map(s => [s.relativePath, s.sha256]));
  if (run.projectId !== expected.projectId || run.baseline.projectRoot !== expected.baseline.projectRoot ||
      run.baseline.projectRootIdentity !== expected.baseline.projectRootIdentity ||
      run.permissionBundleId !== expected.permissionBundleId ||
      hashes.length !== files.size || original.size !== files.size ||
      new Set(hashes.map(s => s.relativePath)).size !== files.size ||
      hashes.some(s => !files.has(s.relativePath) || original.get(s.relativePath) !== s.sha256)) {
    throw new Error('[team:review-sources] Las fuentes de la revisión no coinciden con el reparto confirmado. Revisa el plan.');
  }
  return [...files];
}

export interface TeamExecutionServiceOptions {
  policyBroker?: PolicyBrokerService;
  getProjects: () => readonly WorkflowProjectInfo[];
  getTasks: () => readonly { id: string; projectId: string }[];
  inspectAvailability?: () => Promise<TeamAgentAvailability[]> | TeamAgentAvailability[];
  teamExecutor?: TeamExecutor;
  apiWorkers?: TeamApiWorkers;
  templates?: TeamTemplateSource;
  gitTimeoutMs?: number;
  now?: () => Date;
}

interface QuotaTeamJob { controller: AbortController; done: Promise<void>; providers: QuotaProvider[]; operationId?: string }

export class TeamExecutionService implements TeamExecutionApi {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: TeamExecutionServiceOptions;
  private readonly now: () => Date;
  private stateLock: Promise<void> | undefined;
  get hasActiveWork(): boolean { return this.stateLock !== undefined || this.jobs.size > 0; }
  private readonly jobs = new Map<string, Map<string, QuotaTeamJob>>();
  private readonly stateCtx: TeamStateContext;
  /** Cupo de llamadas simultáneas por conexión de obreros. */
  private readonly gate = new ConnectionGate();
  /** Tokens de obreros gastados por trabajos que aún no guardan su resultado, por ejecución. */
  private readonly inflightTokens = new Map<string, number>();
  /** Llamadas de supervisores en curso por ejecución y rol, para que el presupuesto valga entre frentes paralelos. */
  private readonly inflightSeatCalls = new Map<string, number>();
  private readonly planning = new Set<string>();

  constructor(dataRoot: string, options: TeamExecutionServiceOptions) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('TeamExecutionService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'team-execution', 'team-runs-v1.json');
    this.stateCtx = {
      dataRoot: this.dataRoot,
      statePath: this.statePath,
      now: this.now,
      recovered: false,
      pendingBundleRemovals: new Set<string>(),
    };
    cleanOrphanGitDirectories(dataRoot);
  }

  activeQuotaProviders() {
    return [...new Set([...this.jobs.values()].flatMap(group => [...group.values()].flatMap(job => job.providers)))];
  }

  collectQuotaWork(): QuotaWorkItem[] {
    const runs = this.loadState().runs;
    return [...this.jobs].flatMap(([runId, group]) => [...group.keys()].map(key => {
      const run = runs.find(value => value.id === runId);
      const attempt = run?.workstreams.flatMap(front => front.attempts).find(value => value.attemptId === key);
      const verification = key === 'verifier' ? run?.verification : undefined;
      const planner = key === 'orchestrator' ? run?.orchestratorSeat : undefined;
      return workItem('team', runId + '/' + key, planner ? 'planning' : verification?.status ?? attempt?.status ?? 'running', {
        projectId: run?.projectId, taskId: run?.taskId, sessionId: verification?.verifierSessionId ?? attempt?.sessionId ?? undefined,
        model: planner?.model ?? verification?.verifierRequestedModel ?? attempt?.requestedModel ?? undefined, cursor: key,
      });
    }));
  }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    const jobs = await this.withStateLock(() => this.collectQuotaWork().map(item => {
      const runId = item.id.slice(0, item.id.lastIndexOf('/'));
      const job = this.jobs.get(runId)!.get(item.cursor!)!;
      job.controller.abort(teamQuotaPause);
      return { runId, item, job };
    }));
    return Promise.all(jobs.map(({ runId, item, job }) => stopWorkItem(item, async () => {
      await job.done;
      const run = this.loadState().runs.find(value => value.id === runId);
      if (!run) throw new Error('No se pudo leer la ejecución de equipo.');
      if (item.cursor === 'orchestrator') {
        const plan = run.orchestratorPlan;
        if (!plan || !job.operationId || plan.operationId !== job.operationId) throw new Error('Falta el resultado de esta planificación.');
        return { ...item, state: plan.quotaPause ? 'interrupted' : plan.status,
          outcome: plan.quotaPause?.unconfirmed ? 'unconfirmed' : 'saved' };
      }
      if (item.cursor === 'verifier') {
        const report = run.verification;
        const settled = !!report.checkedAt && ['completed', 'cancelled', 'failed'].includes(report.status);
        const opinion = !run.secondOpinion || ['completed', 'skipped'].includes(report.secondOpinion?.status ?? '');
        return { ...item, state: report.status, model: report.verifierModel ?? item.model,
          sessionId: report.verifierSessionId ?? undefined, outcome: settled && opinion ? 'saved' : 'unconfirmed' };
      }
      const attempt = run.workstreams.flatMap(front => front.attempts).find(value => value.attemptId === item.cursor);
      return { ...item, state: attempt?.status ?? 'unknown', sessionId: attempt?.sessionId ?? item.sessionId,
        outcome: !attempt || ['uncertain', 'running'].includes(attempt.status) ? 'unconfirmed' : 'saved' };
    })));
  }

  private workerRuntime(): TeamWorkerRuntime {
    const execute = this.options.teamExecutor;
    return {
      dataRoot: this.dataRoot,
      apiWorkers: this.options.apiWorkers,
      teamExecutor: execute && (async input => {
        // La inspección del plan no basta para un reintento o una revisión posterior.
        const available = await buildAvailability(true, this.options);
        const entry = available.find(item => item.agentId === input.agentId);
        if (input.readOnly !== true || !teamAgentReady(entry, input.role)) {
          throw new Error('[team:unavailable] El agente ya no puede realizar esta tarea con los permisos aprobados.');
        }
        input.signal.throwIfAborted();
        input.verifySource?.();
        return execute(input);
      }),
      gate: this.gate,
      inflightTokens: this.inflightTokens,
      inflightSeatCalls: this.inflightSeatCalls,
      now: this.now,
      loadRuns: () => this.loadState().runs,
    };
  }

  private async withStateLock<T>(work: () => Promise<T> | T): Promise<T> {
    const prev = this.stateLock;
    let release!: () => void;
    const lock = new Promise<void>(resolveLock => {
      release = resolveLock;
    });
    this.stateLock = lock;
    await prev;
    try {
      return await work();
    } finally {
      release();
      if (this.stateLock === lock) this.stateLock = undefined;
    }
  }

  private assertNotUntrusted(authority?: string): void {
    if (authority === 'imported-untrusted') {
      throw new Error(
        '[team:untrusted-authority] El historial importado (imported-untrusted) no autoriza lanzamientos en equipo.',
      );
    }
  }

  private resolveProjectRoot(projectId: string): string | null {
    const found = this.options.getProjects().find(p => p.id === projectId && p.root);
    if (!found?.root) return null;
    assertLocalProjectPath(found.root);
    return resolve(found.root);
  }

  private assertTask(projectId: string, taskId: string) {
    if (!taskId || !this.options.getTasks().some(t => t.id === taskId && t.projectId === projectId)) {
      throw new Error('[team:invalid-task] Selecciona una tarea existente del proyecto.');
    }
  }

  private assertCurrentProject(run: TeamExecutionRun) {
    this.assertTask(run.projectId, run.taskId);
    if (this.resolveProjectRoot(run.projectId) !== run.baseline.projectRoot) {
      throw new Error('[team:project-changed] Cambió la carpeta del proyecto.');
    }
    const origin = sealWorkflowRoot(run.baseline.projectRoot, run.baseline.projectRootIdentity);
    run.baseline.projectRootIdentity ??= origin.identity;
  }

  private loadState(): PersistedTeamState {
    return loadTeamState(this.stateCtx);
  }

  private saveState(state: PersistedTeamState): TeamExecutionSnapshot {
    return saveTeamState(this.stateCtx, state);
  }

  /** Guarda el sello vigente de los frentes por API, sin otros cambios, para que el usuario pueda autorizarlo. */
  private persistWorkerSeals(runId: string) {
    const state = this.loadState();
    const live = state.runs.find(r => r.id === runId);
    if (!live || live.status !== 'awaiting-plan-confirmation') return;
    for (const ws of live.workstreams) {
      if (!isApiWorkerMemberId(ws.agentId)) continue;
      try { ws.worker = sealWorker(this.options.apiWorkers, ws.agentId, ws.model); } catch { ws.worker = null; }
    }
    resealSeats(this.options.apiWorkers, live, 'lenient');
    this.saveState(state);
  }

  private persistFrontChoice(runId: string, wsId: string, choice: { agentId: TeamMemberId; model: string; worker: TeamWorkstream['worker'] } | null, seats?: TeamRunSeat[]) {
    const state = this.loadState();
    const live = state.runs.find(r => r.id === runId);
    if (!live) return;
    const target = live.workstreams.find(w => w.id === wsId);
    if (choice && target) {
      target.agentId = choice.agentId;
      target.model = choice.model;
      if (choice.worker) { target.worker = choice.worker; target.limits = WORKER_LIMITS; } else delete target.worker;
    }
    // Sellos renovados de supervisores y segunda opinión, para que el usuario autorice el reparto vigente.
    for (const seat of seats ?? []) {
      const saved = extraSeats(live).find(s => s.role === seat.role);
      if (saved) saved.worker = seat.worker ?? null;
    }
    this.saveState(state);
  }

  private saveClosingState(state: PersistedTeamState, run: TeamExecutionRun) {
    const snapshot = this.saveState(state);
    if (!run.permissionBundleId) return snapshot;
    revokeBundle(this.dataRoot, run, this.stateCtx.pendingBundleRemovals);
    return this.saveState(state);
  }

  async getSnapshot(projectId?: string): Promise<TeamExecutionSnapshot> {
    const snap = this.loadState();
    const view = filterSnapshot(
      structuredClone({ statePath: this.statePath, updatedAt: snap.updatedAt, runs: snap.runs }),
      projectId,
    );
    const pending = view.runs.filter(run => !['accepted', 'rejected'].includes(run.status));
    if (this.options.inspectAvailability && pending.length) {
      // Refrescar la vista sin cambiar el reparto, la autorización ni la propuesta guardada.
      const available = await buildAvailability(true, this.options);
      for (const run of pending) run.availability = available;
    }
    return view;
  }

  /** Una propuesta guardada no acredita la capacidad actual del cliente. Nunca sustituir un destino ya revisado. */
  private async requireAvailable(members: TeamTarget[]) {
    // Las rutas que nunca admiten lectura se rechazan con su error específico al validar los permisos.
    const clients = members.filter(member => {
      const id = member && typeof member === 'object' ? member.agentId : member;
      return id && !isApiWorkerMemberId(id) && TEAM_CANDIDATES.has(id);
    });
    if (!clients.length) return;
    const availability = await buildAvailability(true, this.options);
    const reason = teamAvailabilityIssue(availability, clients);
    if (reason) throw new Error('[team:unavailable] ' + reason + ' Prepara otro plan y revisa el reparto antes de autorizarlo.');
    return availability;
  }

  async proposeTeamRun(
    input: ProposeTeamRunInput,
  ): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }> {
    this.assertNotUntrusted(input.authority);
    const projectId = input.projectId?.trim();
    const taskId = input.taskId?.trim();
    const objective = input.objective?.trim();
    if (!projectId) throw new Error('[team:invalid-project] Selecciona el proyecto de la tarea.');
    this.assertTask(projectId, taskId);
    if (!objective || objective.length > 2000) {
      throw new Error('[team:invalid-objective] Describe el objetivo (1–2000 caracteres).');
    }

    const projectRoot = this.resolveProjectRoot(projectId);
    if (!projectRoot) {
      throw new Error(`[team:missing-project-root] El proyecto "${projectId}" no tiene carpeta local válida.`);
    }

    const origin = sealWorkflowRoot(projectRoot);
    const rawSources = (input.sourceFiles ?? []).map(s => s.trim()).filter(Boolean);
    if (rawSources.length > MAX_SOURCE_FILES) {
      throw new Error(`[team:too-many-files] Máximo ${MAX_SOURCE_FILES} archivos fuente por equipo.`);
    }
    const sourceHashes: TeamBaselineSourceHash[] = [];
    const normalizedSources: string[] = [];
    for (const rel of rawSources) {
      const read = await readSafeSourceFile(projectRoot, rel);
      if (!normalizedSources.includes(read.relativePath)) {
        normalizedSources.push(read.relativePath);
        sourceHashes.push({ relativePath: read.relativePath, sha256: read.sha256 });
      }
    }

    const git = await readGitBaseline(projectRoot, this.dataRoot, this.options.gitTimeoutMs);
    const preferAntigravity = input.antigravityAvailable !== false;
    const availability = await buildAvailability(preferAntigravity, this.options);
    // «Equipo base» coordina y verifica con Claude Code. Antigravity solo entra si se pide de forma expresa.
    const agyOk = input.antigravityAvailable === true && teamAgentReady(availability.find(entry => entry.agentId === 'antigravity'), 'verifier');
    const acceptanceCriteria = (input.acceptanceCriteria ?? [])
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    if (acceptanceCriteria.length === 0) {
      acceptanceCriteria.push('Responder la pregunta asignada citando rutas y hechos verificables.');
    }

    const nowIso = this.now().toISOString();
    const run = buildProposedTeamRun({
      input,
      projectId,
      taskId,
      objective,
      projectRoot,
      projectRootIdentity: origin.identity,
      verifyOrigin: origin.verify,
      normalizedSources,
      sourceHashes,
      git,
      agyOk,
      availability,
      acceptanceCriteria,
      nowIso,
      templates: this.options.templates,
      apiWorkers: this.options.apiWorkers,
    });

    return this.withStateLock(() => {
      const state = this.loadState();
      state.runs.unshift(run);
      const snapshot = this.saveState(state);
      return { snapshot, run: structuredClone(run) };
    });
  }

  private registerJob(runId: string, key: string, providers: QuotaProvider[], work: (signal: AbortSignal) => Promise<void>) {
    const group = this.jobs.get(runId) ?? new Map<string, QuotaTeamJob>();
    this.jobs.set(runId, group);
    const controller = new AbortController();
    // Devolver la confirmación persistida antes de iniciar la lectura de las fuentes del trabajo.
    const done = setImmediate().then(() => work(controller.signal)).finally(() => {
      group.delete(key);
      if (!group.size) this.jobs.delete(runId);
    });
    group.set(key, { controller, done, providers });
    // Los errores del proveedor se guardan en el intento. Un fallo del almacén debe quedar visible en el log.
    void done.catch(error => console.error('F6: no se pudo persistir el trabajo en curso.', diagnosticFailure(error)));
  }

  private scheduleAttempt(run: TeamExecutionRun, ws: TeamWorkstream, attempt: TeamWorkstreamAttempt) {
    const providers = [quotaProvider(ws.agentId), ...(run.supervisors ?? []).map(seat => quotaProvider(seat.agentId))];
    this.registerJob(run.id, attempt.attemptId, providers, async signal => {
      const result = structuredClone(attempt);
      const tally = { tokens: 0 };
      const runtime = this.workerRuntime();
      try {
        await runSingleAttempt(runtime, run, ws, result, signal, tally);
        if (result.status === 'completed' && run.supervisors?.length) {
          try {
            await reviewFront(runtime, run, ws, result, signal, tally);
          } catch (error) {
            absorbFailedCall(result, error); // Un rehacer del frente que salió y falló.
            result.status = signal.reason === teamQuotaPause && error !== teamQuotaPause ? 'uncertain' : signal.aborted ? 'cancelled' : 'failed';
            result.error = error instanceof Error ? error.message : String(error);
          }
          result.finishedAt = this.now().toISOString();
        }
        await this.withStateLock(async () => {
          const state = this.loadState();
          const live = state.runs.find(r => r.id === run.id);
          const target = live?.workstreams.find(w => w.id === ws.id);
          const active = target && currentAttempt(target);
          if (!live || live.cancellationState !== 'none' || active?.attemptId !== result.attemptId || active.status !== 'running') {
            // El resultado se descarta, pero sus llamadas ya salieron y consumieron presupuesto: se anotan
            // en el intento guardado, sin tocar su estado, para que maxCalls y runTokenCap las cuenten al reintentar.
            const stored = target?.attempts.find(a => a.attemptId === result.attemptId);
            const spentCalls = result.calls ?? 0;
            const spentUsage = result.tokenUsage ?? null;
            const spentReviews = (result.reviews ?? []).filter(r => r.tokenUsage != null);
            const moreCalls = spentCalls > (stored?.calls ?? 0);
            const moreReviews = spentReviews.length > (stored?.reviews?.length ?? 0);
            if (stored && (moreCalls || spentUsage || moreReviews)) {
              if (moreCalls) stored.calls = spentCalls;
              if (spentUsage) stored.tokenUsage = spentUsage;
              if (moreReviews) stored.reviews = spentReviews;
              this.saveState(state);
            }
            return;
          }
          Object.assign(active, result);
          updateResearchStatus(live);
          if (live.status !== 'running') await recordGitAfter(live, this.dataRoot, this.options.gitTimeoutMs);
          live.updatedAt = this.now().toISOString();
          this.saveState(state);
        });
      } finally {
        settleTally(runtime, run.id, tally);
      }
    });
  }

  /** Presupuesto del frente por API (sección 7): llamadas del puesto y tope de tokens de la ejecución. */
  private frontBudgetError(run: TeamExecutionRun, ws: TeamWorkstream): string | null {
    if (!isApiWorkerMemberId(ws.agentId)) return null;
    if (ws.budget && frontCallsUsed(ws) >= ws.budget.maxCalls) {
      return `[team:budget-exhausted] El frente «${ws.title}» agotó sus ${ws.budget.maxCalls} llamadas de la ejecución. Reintenta con un agente CLI o cancela.`;
    }
    const used = workerTokensUsed(run) + (this.inflightTokens.get(run.id) ?? 0);
    if (run.runTokenCap != null && run.runTokenCap - used < MIN_CALL_TOKENS) return capReachedMessage(run.runTokenCap, used);
    return null;
  }

  private async reserveAttempt(run: TeamExecutionRun, ws: TeamWorkstream, authority?: string) {
    const error = await evaluatePolicyForWorkstream(
      this.dataRoot,
      this.options.apiWorkers,
      run,
      ws.id,
      ws.agentId,
      ws.sourceFiles,
      authority,
      ws.model,
    ) ?? this.frontBudgetError(run, ws);
    const now = this.now().toISOString();
    const attempt: TeamWorkstreamAttempt = {
      attemptId: 'att-' + randomUUID(), attemptNumber: ws.attempts.length + 1,
      agentId: ws.agentId, requestedModel: ws.model, effectiveModel: null, sessionId: null,
      status: error ? 'blocked' : 'running', startedAt: now, finishedAt: error ? now : null,
      output: null, evidenceRefs: [], error, reconciledAt: null, reconciliationNote: null,
      ...(isApiWorkerMemberId(ws.agentId) ? { calls: 0 } : {}),
    };
    ws.attempts.push(attempt);
    ws.activeAttemptId = attempt.attemptId;
    return attempt;
  }

  async confirmAndLaunchTeamRun(input: ConfirmTeamRunInput) {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId?.trim());
      if (!run) throw new Error('[team:run-not-found] Ejecución no encontrada.');
      if (run.status !== 'awaiting-plan-confirmation') throw new Error('[team:invalid-state] El plan ya no espera confirmación.');
      this.assertCurrentProject(run);

      applyConfirmWorkstreamOverrides(run, input.workstreams);

      // El sello de cada obrero se renueva aquí: si cambió la llave desde la propuesta, la autorización ya no coincide.
      for (const ws of run.workstreams) {
        if (isApiWorkerMemberId(ws.agentId)) ws.worker = sealWorker(this.options.apiWorkers, ws.agentId, ws.model);
        else delete ws.worker;
      }
      resealSeats(this.options.apiWorkers, run, 'strict');
      if (input.verifierAgentId !== undefined) {
        if (isApiWorkerMemberId(input.verifierAgentId)) throw new Error('[team:invalid-agent] Un obrero por API no puede verificar.');
        run.verifierAgentId = input.verifierAgentId;
        run.verifierModel = input.verifierAgentId && defaultModelFor(input.verifierAgentId);
      }
      if (input.verifierModel !== undefined) run.verifierModel = input.verifierModel?.trim() || null;
      await this.requireAvailable(teamPermissionScopes(run));
      const verifier = run.verifierAgentId;
      if (!verifier || (verifier === 'antigravity' && !run.antigravityAvailable) ||
          run.workstreams.some(ws => ws.agentId === verifier)) {
        throw new Error('[team:verifier-required] Asigna un verificador independiente disponible antes de lanzar el equipo.');
      }
      if (!TEAM_CANDIDATES.has(verifier)) throw new Error('[team:invalid-agent] Verificador sin modo de solo lectura.');
      if (!run.verifierModel || !isAllowedEgmModelForAgent(verifier, run.verifierModel)) {
        throw new Error('[team:invalid-model] El modelo del verificador no pertenece al catálogo del proveedor.');
      }
      run.verification.verifierAgentId = verifier;
      run.verification.verifierRequestedModel = run.verifierModel;

      const nowIso = this.now().toISOString();
      const paths = [...new Set(run.workstreams.flatMap(ws => ws.sourceFiles))];
      if (paths.length > MAX_SOURCE_FILES) throw new Error('[team:too-many-files] Demasiadas fuentes en el reparto final.');
      run.baseline.sourceHashes = await Promise.all(paths.map(async path => {
        const { relativePath, sha256 } = await readSafeSourceFile(run.baseline.projectRoot, path);
        return { relativePath, sha256 };
      }));
      const git = await readGitBaseline(run.baseline.projectRoot, this.dataRoot, this.options.gitTimeoutMs);
      Object.assign(run.baseline, { capturedAt: nowIso, gitCommit: git.gitCommit, gitStatusBefore: git.gitStatus,
        gitIdentityBefore: git.identity, gitUnknownReason: git.reason, gitUnchanged: null });
      run.planConfirmedAt = run.updatedAt = nowIso;
      let snapshot: TeamExecutionSnapshot;
      try {
        // El lote es privado. Solo publicar su ID junto con los intentos lo vuelve utilizable.
        await stagePermissions(this.dataRoot, run, input.approvedPermissions);
        for (const ws of run.workstreams) {
          const attempt = await this.reserveAttempt(run, ws, input.authority);
          if (run.permissionBundleId && attempt.error) throw new Error(attempt.error);
        }
        updateResearchStatus(run);
        snapshot = this.saveState(state);
      } catch (error) {
        revokeBundle(this.dataRoot, run, this.stateCtx.pendingBundleRemovals);
        if (/\[team:plan-changed\]/.test(String((error as Error)?.message))) this.persistWorkerSeals(run.id);
        throw error;
      }
      for (const ws of run.workstreams) {
        const att = currentAttempt(ws)!;
        if (att.status === 'running') this.scheduleAttempt(run, ws, att);
      }
      return { snapshot, run: structuredClone(run) };
    });
  }

  /**
   * Orquestador por API (sección 4.4): recibe el objetivo, los criterios y las fuentes seleccionadas, y devuelve
   * el reparto en JSON con esquema. ARCONTE lo valida y pide hasta 2 correcciones. Un plan válido solo cambia
   * encargos y fuentes de los frentes; el usuario lo revisa y autoriza al confirmar, como cualquier reparto.
   */
  async planWithOrchestrator(input: PlanWithOrchestratorInput) {
    this.assertNotUntrusted(input.authority);
    const runId = input.runId?.trim();
    const prepared = await this.withStateLock(async () => {
      if (this.planning.has(runId)) throw new Error('[team:invalid-state] El orquestador ya está planificando esta ejecución.');
      const state = this.loadState();
      const run = state.runs.find(r => r.id === runId);
      if (!run) throw new Error('[team:run-not-found] Ejecución no encontrada.');
      if (run.status !== 'awaiting-plan-confirmation') throw new Error('[team:invalid-state] El plan ya no espera confirmación.');
      const seat = run.orchestratorSeat;
      if (!seat || !isApiWorkerMemberId(seat.agentId)) {
        throw new Error('[team:invalid-state] El orquestador de esta ejecución no es un obrero por API; el reparto ya lo propuso ARCONTE.');
      }
      this.assertCurrentProject(run);
      await this.requireAvailable(teamPermissionScopes(run));
      seat.worker = sealWorker(this.options.apiWorkers, seat.agentId, seat.model);
      const scope = orchestratorPlanScope(run);
      if (JSON.stringify(input.approvedPermissions) !== JSON.stringify([scope])) {
        this.saveState(state);
        throw new Error('[team:plan-changed] La autorización del orquestador no coincide con su destino o sus fuentes vigentes.');
      }
      const callsUsed = run.orchestratorPlan?.callsUsed ?? 0;
      if (callsUsed >= seat.budget.maxCalls) {
        throw new Error(`[team:budget-exhausted] El orquestador agotó sus ${seat.budget.maxCalls} llamadas de la ejecución.`);
      }
      const docs = await Promise.all(run.baseline.sourceHashes.map(async source => {
        const file = await readSafeSourceFile(run.baseline.projectRoot, source.relativePath);
        if (file.sha256 !== source.sha256) throw new Error(`[team:source-changed] Cambió la fuente "${source.relativePath}" desde la propuesta.`);
        return file;
      }));
      run.updatedAt = this.now().toISOString();
      this.saveState(state);
      this.planning.add(runId);
      // Se registra como trabajo activo: cancelar la ejecución lo aborta y el cierre de la app lo espera.
      const controller = new AbortController();
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      const group = this.jobs.get(runId) ?? new Map<string, QuotaTeamJob>();
      this.jobs.set(runId, group);
      const operationId = randomUUID();
      group.set('orchestrator', { controller, done, providers: [quotaProvider(seat.agentId)], operationId });
      const release = () => {
        group.delete('orchestrator');
        if (!group.size && this.jobs.get(runId) === group) this.jobs.delete(runId);
        finish();
      };
      return { run: structuredClone(run), seat: structuredClone(seat), docs, callsUsed, stamp: run.updatedAt, operationId, signal: controller.signal, release };
    });
    const { run, seat, docs, callsUsed, stamp, signal, release } = prepared;
    const tally = { tokens: 0 };
    const runtime = this.workerRuntime();
    try {
      const loop = await runOrchestratorPlanLoop(runtime, run, seat, docs, callsUsed, signal, tally);
      const outcome = await this.withStateLock(() => {
        const state = this.loadState();
        const live = state.runs.find(r => r.id === runId);
        if (!live) throw new Error('[team:run-not-found] Ejecución no encontrada.');
        const quotaPaused = signal.reason === teamQuotaPause;
        if ((signal.aborted && !quotaPaused) || live.status !== 'awaiting-plan-confirmation') {
          throw new Error('[team:invalid-state] La ejecución se canceló o cambió mientras planificaba el orquestador.');
        }
        applyOrchestratorPlanOutcome({
          live,
          stamp,
          at: this.now().toISOString(),
          operationId: prepared.operationId,
          quotaPaused,
          callsUsed,
          loop,
        });
        return { snapshot: this.saveState(state), run: structuredClone(live) };
      });
      if (loop.failure) throw loop.failure;
      return outcome;
    } finally {
      this.planning.delete(runId);
      settleTally(runtime, run.id, tally);
      release();
    }
  }

  async cancelTeamRun(input: CancelTeamRunInput) {
    this.assertNotUntrusted(input.authority);
    const runId = input.runId?.trim();
    const waits = await this.withStateLock(() => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === runId);
      if (!run) throw new Error('[team:run-not-found] Ejecución no encontrada.');
      if (run.status === 'cancelling' && !this.jobs.has(run.id)) {
        const note = input.reconciliationNote?.trim();
        if (!note) throw new Error('[team:reconciliation-required] Documenta la comprobación antes de confirmar la cancelación.');
        const now = this.now().toISOString();
        for (const ws of run.workstreams) {
          const attempt = currentAttempt(ws);
          if (attempt?.status === 'uncertain') {
            attempt.status = 'cancelled';
            attempt.finishedAt = attempt.reconciledAt = now;
            attempt.reconciliationNote = note.slice(0, 400);
          }
        }
        if (run.verification.status === 'uncertain') {
          run.verification.reconciliationNote = note.slice(0, 400);
          run.verification.status = 'cancelled';
        }
      } else if (!['awaiting-plan-confirmation', 'running', 'verifying', 'partial-failed', 'awaiting-verification'].includes(run.status)) {
        throw new Error('[team:invalid-state] La ejecución ya está cerrada.');
      }
      run.status = 'cancelling';
      run.cancellationState = 'requested';
      run.updatedAt = this.now().toISOString();
      this.saveClosingState(state, run);
      const jobs = [...(this.jobs.get(run.id)?.values() ?? [])];
      for (const job of jobs) job.controller.abort();
      return jobs.map(job => job.done);
    });
    await Promise.allSettled(waits);
    return this.withStateLock(() => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === runId)!;
      if (run.status === 'cancelling') {
        run.updatedAt = this.now().toISOString();
        for (const ws of run.workstreams) {
          const att = currentAttempt(ws);
          if (att?.status === 'running') {
            att.status = 'cancelled';
            att.finishedAt = run.updatedAt;
            att.error = 'Cancelado por el usuario.';
          }
        }
        if (run.verification.status === 'running') run.verification.status = 'cancelled';
        if (!run.workstreams.some(ws => currentAttempt(ws)?.status === 'uncertain') && run.verification.status !== 'uncertain') {
          run.status = 'cancelled';
          run.cancellationState = 'confirmed';
        }
      }
      return { snapshot: this.saveState(state), run: structuredClone(run) };
    });
  }

  async reconcileAndRetryWorkstream(input: ReconcileRetryWorkstreamInput) {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId?.trim());
      if (!run) throw new Error('[team:run-not-found] Ejecución no encontrada.');
      if (!run.planConfirmedAt || !['running', 'partial-failed', 'cancelled'].includes(run.status)) {
        throw new Error('[team:invalid-state] El plan debe haberse confirmado y admitir reintentos.');
      }
      this.assertCurrentProject(run);
      const ws = run.workstreams.find(w => w.id === input.workstreamId);
      if (!ws) throw new Error('[team:workstream-not-found] Encargo no encontrado.');
      const prev = currentAttempt(ws);
      if (!prev || prev.attemptId !== input.previousAttemptId || this.jobs.get(run.id)?.has(prev.attemptId) ||
          !['failed', 'cancelled', 'blocked', 'uncertain'].includes(prev.status)) {
        throw new Error('[team:stale-attempt] El intento indicado ya no admite reintento.');
      }
      if (prev.status === 'uncertain') {
        const note = input.reconciliationNote?.trim();
        if (!note) throw new Error('[team:reconciliation-required] Comprueba el intento anterior y documenta el resultado.');
        prev.reconciledAt = this.now().toISOString();
        prev.reconciliationNote = note.slice(0, 400);
      }
      const agent = input.agentId ?? ws.agentId;
      await this.requireAvailable([{ agentId: agent, role: ws.id }, ...(run.supervisors ?? []),
        run.verifierAgentId && { agentId: run.verifierAgentId, role: 'verifier' }]);
      const cli = cliAgentOf(agent);
      const model = input.model?.trim() || (input.agentId && cli ? defaultModelFor(cli) : ws.model);
      if (cli ? !VALID_TEAM_AGENTS.has(cli) || (TEAM_CANDIDATES.has(cli) && !isAllowedEgmModelForAgent(cli, model))
        : !isApiWorkerMemberId(agent)) {
        throw new Error('[team:invalid-model] Proveedor o modelo inválidos.');
      }
      // Otro destino, llave u obrero exige una autorización nueva. El lote anterior se conserva hasta guardar.
      let workerChanged = false;
      if (isApiWorkerMemberId(agent)) {
        const worker = sealWorker(this.options.apiWorkers, agent, model);
        workerChanged = !ws.worker || ws.worker.host !== worker.host || ws.worker.accountKey !== worker.accountKey || ws.agentId !== agent;
        ws.worker = worker;
      } else if (ws.worker) {
        delete ws.worker;
        workerChanged = true;
      }
      ws.agentId = agent;
      ws.model = model;
      const oldBundle = run.permissionBundleId;
      // También si el alcance aprobado para este frente por API ya no coincide con su sello vigente.
      const sealedScope = run.approvedPermissions.find(s => s.role === ws.id);
      const currentScope = teamPermissionScopes(run).find(s => s.role === ws.id);
      const scopeStale = isApiWorkerMemberId(agent) && JSON.stringify(sealedScope) !== JSON.stringify(currentScope);
      // Un supervisor o la segunda opinión por API con otra llave u otro host también piden autorizar de nuevo.
      resealSeats(this.options.apiWorkers, run, 'lenient');
      const seatsStale = staleSeatScopes(run);
      const reauthorize = !oldBundle || workerChanged || scopeStale || seatsStale;
      let attempt: TeamWorkstreamAttempt;
      let snapshot: TeamExecutionSnapshot;
      try {
        if (reauthorize) {
          if (!input.approvedPermissions) throw new Error('[team:permission-denied] Vuelve a autorizar el reparto para reintentar.');
          await stagePermissions(this.dataRoot, run, input.approvedPermissions);
        }
        attempt = await this.reserveAttempt(run, ws, input.authority);
        run.cancellationState = 'none';
        run.updatedAt = this.now().toISOString();
        updateResearchStatus(run);
        snapshot = this.saveState(state);
      } catch (error) {
        if (run.permissionBundleId && run.permissionBundleId !== oldBundle) {
          revokeBundle(this.dataRoot, run, this.stateCtx.pendingBundleRemovals);
        }
        // Sin autorización vigente, se guarda el frente elegido con su sello actual para que el usuario autorice ese reparto.
        if ((workerChanged || seatsStale) && /\[team:(?:permission-denied|plan-changed)\]/.test(String((error as Error)?.message))) {
          this.persistFrontChoice(run.id, ws.id, workerChanged ? { agentId: agent, model, worker: ws.worker ?? null } : null,
            seatsStale ? extraSeats(run) : undefined);
        }
        throw error;
      }
      if (reauthorize && oldBundle && oldBundle !== run.permissionBundleId) {
        removeBundle(this.dataRoot, oldBundle, this.stateCtx.pendingBundleRemovals);
      }
      if (attempt.status === 'running') this.scheduleAttempt(run, ws, attempt);
      return { snapshot, run: structuredClone(run) };
    });
  }

  async setCoordinatorAvailability(
    input: SetCoordinatorAvailabilityInput,
  ): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }> {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId?.trim());
      if (!run) throw new Error(`[team:run-not-found] Ejecución no encontrada: ${String(input.runId)}`);

      const nowIso = this.now().toISOString();
      if (run.verification.status === 'uncertain' || ['verifying', 'cancelling', 'cancelled', 'awaiting-acceptance', 'accepted', 'rejected'].includes(run.status)) {
        throw new Error('[team:invalid-state] No se puede cambiar el verificador durante la revisión o tras el cierre.');
      }
      if (run.templateId && run.templateId !== BASE_TEAM_TEMPLATE_ID) {
        throw new Error('[team:invalid-state] El relevo de prueba solo aplica a «Equipo base»; las plantillas resuelven el relevo al proponer.');
      }
      const nextCoordinator: 'antigravity' | 'claude-code' = input.antigravityAvailable
        ? 'antigravity'
        : 'claude-code';

      await this.requireAvailable([{ agentId: nextCoordinator, role: 'verifier' }]);
      run.antigravityAvailable = input.antigravityAvailable;
      if (run.coordinator !== nextCoordinator) {
        run.coordinator = nextCoordinator;
        run.orchestrator = { kind: 'cli-agent', agentId: nextCoordinator, model: defaultModelFor(nextCoordinator) };
        run.coordinatorHistory.push({
          at: nowIso,
          coordinator: nextCoordinator,
          reason:
            input.reason?.trim() ||
            (input.antigravityAvailable
              ? 'Antigravity recuperó disponibilidad y retoma coordinación conservando las sesiones previas.'
              : 'Antigravity perdió disponibilidad; Claude Code toma el relevo como coordinador único.'),
        });
      }

      const authors = new Set<TeamMemberId>();
      for (const ws of run.workstreams) {
        const active = ws.attempts.find(a => a.attemptId === ws.activeAttemptId) ?? ws.attempts.at(-1);
        authors.add(active?.agentId ?? ws.agentId);
      }

      const sealed = cliAgentOf(run.approvedPermissions.find(scope => scope.role === 'verifier')?.agentId);
      if (sealed) run.approvedVerifierModel ??= run.verifierModel;
      const preferred = sealed === 'antigravity' && !input.antigravityAvailable ? 'claude-code' : sealed ?? nextCoordinator;
      const verifier = authors.has(preferred) ? null : preferred;
      const model = verifier ? (verifier === sealed && run.approvedVerifierModel || defaultModelFor(verifier)) : null;
      run.verifierAgentId = run.verification.verifierAgentId = verifier;
      run.verifierModel = model;
      run.verification.verifierRequestedModel = model;
      if (!verifier) {
        run.verification.verifierModel = null;
        run.verification.status = 'pending-independent-agent';
        run.verification.summary = 'Verificación pendiente de un agente independiente disponible.';
      } else if (run.verification.status === 'pending-independent-agent') {
        run.verification.status = 'not-started';
        run.verification.summary = 'Verificador independiente disponible.';
      }

      run.updatedAt = nowIso;
      const snapshot = this.saveState(state);
      return { snapshot, run: structuredClone(run) };
    });
  }

  async runTeamVerification(input: RunTeamVerificationInput) {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId?.trim());
      if (!run) throw new Error('[team:run-not-found] Ejecución no encontrada.');
      if (!run.planConfirmedAt || run.status !== 'awaiting-verification' || run.cancellationState !== 'none' ||
          this.jobs.get(run.id)?.has('verifier')) {
        throw new Error('[team:invalid-state] La revisión requiere un plan lanzado y los informes de todos los frentes terminados.');
      }
      this.assertCurrentProject(run);
      const attempts = run.workstreams.map(currentAttempt);
      if (attempts.length < 2 || new Set(attempts.map(a => a?.attemptId)).size !== attempts.length ||
          attempts.some(a => a?.status !== 'completed' || !a.output?.trim())) {
        throw new Error('[team:incomplete-reports] Faltan informes terminados de los dos intentos vigentes.');
      }
      if (run.verification.status === 'uncertain' && !input.reconciliationNote?.trim()) {
        throw new Error('[team:reconciliation-required] Documenta la comprobación del verificador interrumpido.');
      }
      const verifier = run.verifierAgentId;
      const model = run.verifierModel;
      run.updatedAt = this.now().toISOString();
      run.verification = {
        status: 'pending-independent-agent', verifierAgentId: verifier, verifierSessionId: null,
        verifierModel: null, verifierRequestedModel: model, checkedAt: null, sourceDriftDetected: false,
        driftedFiles: [], summary: 'Pendiente de verificador independiente.', rawResponse: null, error: null,
        criteriaVerdicts: run.acceptanceCriteria.map(c => pendingVerdict(c, 'Sin revisión independiente.')),
        pendingPoints: [],
        reconciliationNote: input.reconciliationNote?.trim().slice(0, 400) || null,
        // Se conserva la anterior para acumular sus llamadas; se reemplaza al terminar esta revisión.
        ...(run.secondOpinion ? { secondOpinion: run.verification.secondOpinion ?? null } : {}),
      };
      if (!verifier || !model || attempts.some(a => a?.agentId === verifier)) {
        return { snapshot: this.saveState(state), run: structuredClone(run) };
      }
      const files = reviewFiles(run);
      if (!TEAM_CANDIDATES.has(verifier) || !isAllowedEgmModelForAgent(verifier, model)) {
        throw new Error('[team:invalid-model] Verificador o modelo fuera del catálogo.');
      }
      const available = await this.requireAvailable([{ agentId: verifier, role: 'verifier' }]);
      const skipOpinion = run.secondOpinion && available
        ? teamAvailabilityIssue(available, [run.secondOpinion])
        : null;
      // Si cambió la llave o el host de la segunda opinión, su alcance se vuelve a autorizar con el del verificador.
      resealSeats(this.options.apiWorkers, run, 'lenient');
      const seatsStale = staleSeatScopes(run);
      const renew = needsTeamReviewApproval(run) || seatsStale;
      const oldBundle = run.permissionBundleId;
      let snapshot: TeamExecutionSnapshot;
      try {
        if (renew) {
          if (!input.approvedPermissions) throw new Error('[team:permission-denied] Autoriza el alcance actualizado del verificador.');
          await stagePermissions(this.dataRoot, run, input.approvedPermissions);
        }
        const error = await evaluatePolicyForWorkstream(
          this.dataRoot,
          this.options.apiWorkers,
          run,
          'verifier',
          verifier,
          files,
          input.authority,
        );
        if (error) throw new Error(error);
        run.status = 'verifying';
        run.verification.status = 'running';
        run.verification.summary = 'Revisión independiente en curso.';
        snapshot = this.saveState(state);
      } catch (error) {
        if (run.permissionBundleId !== oldBundle) revokeBundle(this.dataRoot, run, this.stateCtx.pendingBundleRemovals);
        if (seatsStale && /\[team:(?:permission-denied|plan-changed)\]/.test(String((error as Error)?.message))) {
          this.persistFrontChoice(run.id, '', null, extraSeats(run));
        }
        throw error;
      }
      const providers = [quotaProvider(verifier), ...(run.secondOpinion && !skipOpinion ? [quotaProvider(run.secondOpinion.agentId)] : [])];
      this.registerJob(run.id, 'verifier', providers, signal => this.verifyReports(run, verifier, model, signal, skipOpinion));
      if (renew && oldBundle) removeBundle(this.dataRoot, oldBundle, this.stateCtx.pendingBundleRemovals);
      return { snapshot, run: structuredClone(run) };
    });
  }

  private async verifyReports(run: TeamExecutionRun, verifier: PolicyAgentId, model: string, signal: AbortSignal, skipOpinion: string | null) {
    const drifted = new Set<string>();
    const versions = new Map<string, string>();
    const context = [`Tarea ${run.taskId} · Equipo ${run.id}`, '## Criterios', ...run.acceptanceCriteria];
    let result: TeamExecutorResult;
    let submitted = false;
    const tally = { tokens: 0 };
    const runtime = this.workerRuntime();
    let second: Promise<TeamSecondOpinion | null> = Promise.resolve(null);
    try {
      signal.throwIfAborted();
      const origin = sealWorkflowRoot(run.baseline.projectRoot, run.baseline.projectRootIdentity);
      const verifyReview = () => {
        origin.verify();
        const live = runtime.loadRuns().find(row => row.id === run.id);
        if (live?.cancellationState !== 'none') throw new Error('[team:permission-denied] La revisión ya no está autorizada.');
        reviewFiles(live, run);
      };
      const verifySource = teamDispatchGuard(runtime, run, 'verifier', verifier, verifyReview, signal);
      for (const ws of run.workstreams) {
        const att = currentAttempt(ws)!;
        const report = att.output!;
        const ref = `${att.attemptId}@${createHash('sha256').update(report).digest('hex')}`;
        const reviewed = att.reviews?.length ? ' · revisión: ' + att.reviews.map(r => r.reviewerRole + '=' + r.decision).join(', ') : '';
        context.push(`## Informe ${ws.title} · ${att.agentId} · sesión ${att.sessionId ?? 'desconocida'} · ${ref}${reviewed}\n${report}`);
      }
      for (const source of run.baseline.sourceHashes) {
        const file = await readSafeSourceFile(run.baseline.projectRoot, source.relativePath);
        if (file.sha256 !== source.sha256) drifted.add(file.relativePath);
        const ref = `${file.relativePath}@${file.sha256}`;
        context.push(`## Fuente ${ref}\n${file.content}`);
        versions.set(ref, file.content);
      }
      if (!runtime.teamExecutor) throw new Error('No hay ejecutor de verificación configurado.');
      signal.throwIfAborted();
      verifySource();
      // La segunda opinión corre en paralelo y nunca hace fallar la verificación.
      if (run.secondOpinion) second = runSecondOpinion(runtime, run, context.join('\n\n'), signal, tally, verifyReview, skipOpinion).catch(() => null);
      submitted = true;
      result = await runtime.teamExecutor({
        projectId: run.projectId, projectRoot: run.baseline.projectRoot, runId: run.id,
        verifySource,
        role: 'verifier', workstreamId: null, agentId: verifier, model, readOnly: true, signal,
        prompt: teamVerificationPrompt(run.acceptanceCriteria, versions),
        contextMarkdown: context.join('\n\n'),
      });
    } catch (error) {
      result = { status: 'failed', output: '', effectiveModel: null, sessionId: null, error: String(error) };
    }
    let checkedAt: string | null = null;
    try {
      checkedAt = await this.persistVerification(run, result, drifted, versions, signal, submitted);
    } finally {
      try {
        const secondOpinion = await second;
        if (secondOpinion && checkedAt) await this.persistSecondOpinion(run, checkedAt, secondOpinion, signal);
      } finally {
        settleTally(runtime, run.id, tally);
      }
    }
  }

  private async persistSecondOpinion(run: TeamExecutionRun, checkedAt: string, opinion: TeamSecondOpinion, signal: AbortSignal) {
    await this.withStateLock(() => {
      const state = this.loadState();
      const live = state.runs.find(r => r.id === run.id);
      if ((signal.aborted && signal.reason !== teamQuotaPause) || !live || live.cancellationState !== 'none' || live.verification.checkedAt !== checkedAt) return;
      try {
        reviewFiles(live, run);
        live.verification.secondOpinion = opinion;
      } catch {
        // El usuario puede cerrar el informe principal mientras sigue en curso la segunda opinión.
        live.verification.secondOpinion = {
          status: 'skipped', output: null, at: opinion.at, agentId: opinion.agentId, model: opinion.model,
          callsUsed: opinion.callsUsed, tokenUsage: opinion.tokenUsage,
          error: 'La respuesta llegó después del cierre o de un cambio en las fuentes autorizadas.',
        };
      }
      live.updatedAt = this.now().toISOString();
      this.saveState(state);
    });
  }

  private async persistVerification(run: TeamExecutionRun, result: TeamExecutorResult,
    drifted: Set<string>, versions: Map<string, string>, signal: AbortSignal, submitted: boolean): Promise<string | null> {
    return this.withStateLock(async () => {
      const state = this.loadState();
      const live = state.runs.find(r => r.id === run.id);
      const quotaPaused = signal.reason === teamQuotaPause;
      if ((signal.aborted && !quotaPaused) || live?.status !== 'verifying' || live.cancellationState !== 'none') return null;
      let validReview = true;
      try {
        reviewFiles(live, run);
        sealWorkflowRoot(run.baseline.projectRoot, run.baseline.projectRootIdentity);
        await recordGitAfter(live, this.dataRoot, this.options.gitTimeoutMs);
        for (const source of run.baseline.sourceHashes) {
          try {
            if ((await readSafeSourceFile(run.baseline.projectRoot, source.relativePath)).sha256 !== source.sha256) {
              drifted.add(source.relativePath);
            }
          } catch {
            drifted.add(source.relativePath);
          }
        }
      } catch (error) {
        validReview = false;
        result = { status: 'failed', output: '', effectiveModel: null, sessionId: null, error: String(error) };
      }
      const completed = result.status === 'completed' && Boolean(result.output.trim());
      const report = live.verification;
      report.status = completed ? 'completed' : quotaPaused ? (submitted ? 'uncertain' : 'cancelled') : 'failed';
      report.verifierModel = quotaPaused ? safeQuotaReference(result.effectiveModel) : result.effectiveModel?.trim() || null;
      report.verifierSessionId = quotaPaused ? safeQuotaReference(result.sessionId) : result.sessionId?.trim() || null;
      report.sourceDriftDetected = drifted.size > 0;
      report.driftedFiles = [...drifted];
      report.error = completed ? null : quotaPaused ? 'La cuota interrumpió la verificación. ' +
        (submitted ? 'Comprueba con el verificador el estado de la solicitud.' : 'El verificador aún no había recibido la solicitud.')
        : result.error || 'Verificación incompleta.';
      report.rawResponse = (quotaPaused ? safeQuotaEvidence(result.output) : result.output) || null;
      report.criteriaVerdicts = validatedVerdicts(live, completed ? result.criteriaVerdicts : [], versions, drifted.size > 0);
      report.summary = completed ? decisionSummary(report) : report.error!;
      report.pendingPoints = [
        ...(result.pendingPoints ?? []), ...[...drifted].map(f => `Fuente cambiada: ${f}. Requiere recomprobación.`),
        ...report.criteriaVerdicts.filter(c => c.status === 'pending').map(c => c.criterion),
      ];
      report.checkedAt = live.updatedAt = this.now().toISOString();
      live.status = completed ? 'awaiting-acceptance' : 'awaiting-verification';
      this.saveState(state);
      return validReview ? report.checkedAt : null;
    });
  }

  async acceptTeamReport(
    input: AcceptTeamReportInput,
  ): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }> {
    this.assertNotUntrusted(input.authority);
    if (input.decision !== 'accepted' && input.decision !== 'rejected') {
      throw new Error('[team:invalid-decision] Decide "accepted" o "rejected".');
    }

    return this.withStateLock(() => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId?.trim());
      if (!run) throw new Error(`[team:run-not-found] Ejecución no encontrada: ${String(input.runId)}`);
      if (run.status !== 'awaiting-acceptance') {
        throw new Error(`[team:invalid-state] Solo puede aceptarse un informe en awaiting-acceptance (actual: ${run.status}).`);
      }

      const nowIso = this.now().toISOString();
      this.assertCurrentProject(run);
      run.userDecision = {
        status: input.decision,
        decidedBy: input.decidedBy?.trim().slice(0, 120) || 'usuario',
        decidedAt: nowIso,
        note: input.note?.trim().slice(0, 500) || null,
      };
      run.status = input.decision;
      run.updatedAt = nowIso;
      const snapshot = this.saveClosingState(state, run);
      return { snapshot, run: structuredClone(run) };
    });
  }
}
