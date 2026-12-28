import type { PolicyAgentId } from './policy-broker.ts';
import { canTakeTeamRole, teamRoleForScope, teamRoles, type TeamRole } from './agent-capabilities.ts';
import { isApiWorkerMemberId } from './api-workers.ts';
import type { MemberRef, ResolvedTeamPlan, SeatBudget, TeamMemberId } from './api-workers.ts';
export type { TeamMemberId } from './api-workers.ts';

/** Huella sellada de un obrero por API: destino y llave vigentes al autorizar. Sin la llave. */
export interface TeamWorkerSeal { connectionId: string; host: string; accountKey: string }

/** `estimated` indica que el proveedor no informó el consumo y ARCONTE lo estimó (4 caracteres por token). */
export interface TeamTokenUsage { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; estimated?: boolean }

/** Puesto sellado fuera de los frentes: supervisión, segunda opinión u orquestador por API. */
export interface TeamRunSeat {
  /** `review:<puesto>`, `second-opinion` u `orchestrator`. Es también el rol de su permiso. */
  role: string;
  seatId: string;
  label: string;
  /** Supervisión: 1 es el nivel inmediato superior a los frentes. 0 para segunda opinión y orquestador. */
  level: number;
  agentId: TeamMemberId;
  model: string;
  worker?: TeamWorkerSeal | null;
  budget: SeatBudget;
}

export type TeamReviewDecision = 'accepted' | 'corrected' | 'returned' | 'escalated' | 'invalid' | 'failed' | 'skipped';

/** Revisión de un entregable de frente por un supervisor (sección 5.6). */
export interface TeamAttemptReview {
  reviewerRole: string;
  reviewerAgentId: TeamMemberId;
  reviewerModel: string;
  partialOutput?: string | null;
  effectiveModel?: string | null;
  sessionId?: string | null;
  decision: TeamReviewDecision;
  /** Devoluciones al frente hechas antes de esta revisión. */
  round: number;
  note: string;
  at: string;
  tokenUsage?: TeamTokenUsage | null;
}

/** Segunda opinión no vinculante sobre los informes: nunca cambia veredictos ni estado. */
export interface TeamSecondOpinion {
  status: 'completed' | 'failed' | 'skipped';
  agentId: TeamMemberId;
  model: string;
  effectiveModel?: string | null;
  sessionId?: string | null;
  output: string | null;
  error: string | null;
  at: string;
  callsUsed: number;
  tokenUsage?: TeamTokenUsage | null;
}

/** Resultado del reparto propuesto por un orquestador por API (sección 4.4). */
export interface TeamOrchestratorPlanRecord {
  status: 'applied' | 'rejected' | 'failed';
  /** Identifica esta planificación aunque el resultado de un intento anterior siga en disco. */
  operationId?: string;
  /** Respuestas ya recibidas antes de una pausa por cuota. Nunca se aplican automáticamente. */
  quotaPause?: { unconfirmed: boolean; responses: string[] };
  at: string;
  /** Llamadas de esta planificación (1 + correcciones). */
  attempts: number;
  /** Llamadas acumuladas del orquestador en la ejecución. */
  callsUsed: number;
  note: string;
  tokenUsage?: TeamTokenUsage | null;
}

export interface TeamAgentAvailability {
  agentId: PolicyAgentId;
  installed: boolean;
  supportsReadOnly: boolean;
  /** Funciones admitidas por el ejecutor consultado en Main. Una propuesta guardada no autoriza el envío. */
  roles?: readonly TeamRole[];
  defaultModel: string;
  quotaState: 'available' | 'exhausted' | 'unknown';
  detail: string;
}

function supportsRole(entry: TeamAgentAvailability, role: TeamRole): boolean {
  return entry.supportsReadOnly === true && teamRoles.includes(role) &&
    (entry.roles === undefined ? canTakeTeamRole(entry.agentId, role)
      : Array.isArray(entry.roles) && entry.roles.includes(role));
}

export function teamAgentReady(entry: TeamAgentAvailability | undefined, role: TeamRole = 'researcher'): boolean {
  return !!entry && entry.installed === true && supportsRole(entry, role)
    && (entry.quotaState === 'available' || entry.quotaState === 'unknown');
}

/** Solo los destinos del siguiente paso. Los obreros por API se validan por su propio sello. */
export type TeamTarget = TeamMemberId | null | Pick<TeamPermissionScope, 'agentId' | 'role'>;
export function teamAvailabilityIssue(availability: TeamAgentAvailability[], members: TeamTarget[]): string | null {
  for (const member of members) {
    if (member === null) continue;
    const id = typeof member === 'string' ? member : member.agentId;
    if (isApiWorkerMemberId(id)) continue;
    const role = typeof member === 'string' ? 'researcher' : teamRoleForScope(member.role);
    if (!role) return 'El plan contiene una función que Equipos no reconoce.';
    const entry = availability.find(item => item.agentId === id);
    if (teamAgentReady(entry, role)) continue;
    const name = ({ antigravity: 'Antigravity', 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode' } as Record<string, string>)[id] ?? 'Este agente';
    if (entry && !supportsRole(entry, role)) {
      const task = role === 'verifier' ? 'verificar los informes' : role === 'reviewer' ? 'revisar un informe' : 'investigar las fuentes';
      return name + ' no dispone de un modo de solo lectura compatible con Equipos para ' + task + '.';
    }
    if (!entry?.installed) return 'Equipos no encuentra el cliente de ' + name + '.';
    return 'La cuota de ' + name + ' está agotada.';
  }
  return null;
}

export interface TeamBaselineSourceHash {
  relativePath: string;
  sha256: string;
}

export interface TeamBaselineSnapshot {
  projectRootIdentity?: string;
  projectId: string;
  projectRoot: string;
  capturedAt: string;
  gitCommit: string | null;
  gitStatusBefore: string[] | null;
  gitIdentityBefore: string | null;
  gitIdentityAfter: string | null;
  gitCommitAfter: string | null;
  gitStatusAfter: string[] | null;
  gitUnchanged: boolean | null;
  gitUnknownReason: string | null;
  sourceHashes: TeamBaselineSourceHash[];
}

export interface TeamCoordinatorEvent {
  at: string;
  coordinator: TeamMemberId;
  reason: string;
  member?: MemberRef;
}

export interface TeamWorkstreamAttempt {
  attemptId: string;
  attemptNumber: number;
  agentId: TeamMemberId;
  requestedModel: string;
  effectiveModel: string | null;
  sessionId: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'cancelled' | 'uncertain';
  startedAt: string | null;
  finishedAt: string | null;
  output: string | null;
  evidenceRefs: string[];
  error: string | null;
  reconciledAt: string | null;
  reconciliationNote: string | null;
  tokenUsage?: TeamTokenUsage | null;
  /** Llamadas al obrero por API en este intento (1 + devoluciones del supervisor). */
  calls?: number;
  reviews?: TeamAttemptReview[];
  /** Informe original del frente cuando un supervisor lo corrigió. */
  workerOutput?: string | null;
}

export interface TeamWorkstream {
  id: string;
  slot: number;
  title: string;
  question: string;
  agentId: TeamMemberId;
  model: string;
  sourceFiles: string[];
  limits: string;
  expectedOutput: string;
  attempts: TeamWorkstreamAttempt[];
  activeAttemptId: string | null;
  /** Solo en frentes por API: destino y huella sellados. */
  worker?: TeamWorkerSeal | null;
  /** Puesto de la plantilla y su presupuesto sellado (solo en plantillas personalizadas). */
  seatId?: string;
  budget?: SeatBudget;
}

export interface TeamCriterionVerdict {
  criterion: string;
  status: 'verified' | 'unmet' | 'pending';
  versionRef: string | null;
  evidence: string;
  note: string;
}

export interface TeamVerificationReport {
  status: 'not-started' | 'running' | 'uncertain' | 'cancelled' | 'pending-independent-agent' | 'completed' | 'failed';
  verifierAgentId: PolicyAgentId | null;
  verifierModel: string | null;
  verifierRequestedModel: string | null;
  verifierSessionId: string | null;
  reconciliationNote?: string | null;
  checkedAt: string | null;
  sourceDriftDetected: boolean;
  driftedFiles: string[];
  summary: string;
  rawResponse: string | null;
  criteriaVerdicts: TeamCriterionVerdict[];
  pendingPoints: string[];
  error: string | null;
  secondOpinion?: TeamSecondOpinion | null;
}

export type TeamRunStatus =
  | 'awaiting-plan-confirmation'
  | 'running'
  | 'verifying'
  | 'cancelling'
  | 'cancelled'
  | 'awaiting-verification'
  | 'awaiting-acceptance'
  | 'accepted'
  | 'rejected'
  | 'partial-failed';

export type TeamCancellationState = 'none' | 'requested' | 'confirmed';

export interface TeamExecutionRun {
  id: string;
  projectId: string;
  taskId: string;
  planConfirmedAt: string | null;
  permissionBundleId: string | null;
  approvedPermissions: TeamPermissionScope[];
  approvedVerifierModel?: string | null;
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  baseline: TeamBaselineSnapshot;
  availability: TeamAgentAvailability[];
  /** Etiqueta compatible: agentId de un agente CLI o `api:<conexión>`. */
  coordinator: TeamMemberId;
  orchestrator?: MemberRef;
  templateId?: string;
  hierarchySnapshot?: ResolvedTeamPlan | null;
  /** Supervisores sellados, del nivel inmediato superior a los frentes hacia arriba. */
  supervisors?: TeamRunSeat[];
  secondOpinion?: TeamRunSeat | null;
  /** Solo cuando el orquestador es un obrero por API. */
  orchestratorSeat?: TeamRunSeat | null;
  orchestratorPlan?: TeamOrchestratorPlanRecord | null;
  /** Tope de tokens de obreros por API para toda la ejecución. */
  runTokenCap?: number | null;
  antigravityAvailable: boolean;
  coordinatorHistory: TeamCoordinatorEvent[];
  status: TeamRunStatus;
  cancellationState: TeamCancellationState;
  /** De 2 a 8 frentes independientes. */
  workstreams: [TeamWorkstream, TeamWorkstream, ...TeamWorkstream[]];
  verifierAgentId: PolicyAgentId | null;
  verifierModel: string | null;
  verification: TeamVerificationReport;
  userDecision: {
    status: 'pending' | 'accepted' | 'rejected';
    decidedBy: string | null;
    decidedAt: string | null;
    note: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface TeamWorkstreamOverride {
  id: string;
  title?: string;
  question?: string;
  agentId?: TeamMemberId;
  model?: string;
  sourceFiles?: string[];
  limits?: string;
  expectedOutput?: string;
}

export interface ProposeTeamRunInput {
  projectId: string;
  taskId: string;
  title?: string;
  objective: string;
  acceptanceCriteria?: string[];
  sourceFiles?: string[];
  /** «Equipo base» solo coordina y verifica con Antigravity si es true. En plantillas propias, false lo excluye. */
  antigravityAvailable?: boolean;
  authority?: string;
  /** Plantilla de equipo; sin ella se usa la predeterminada del usuario («Equipo base» de fábrica). */
  templateId?: string;
}

export interface TeamPermissionScope {
  role: string;
  agentId: TeamMemberId;
  sourceFiles: string[];
  /** Solo obreros por API: host y huella sellados. */
  destination?: string;
  accountKey?: string;
}

const seatScope = (role: string, agentId: TeamMemberId, sourceFiles: string[], worker?: TeamWorkerSeal | null): TeamPermissionScope => worker
  ? { role, agentId, sourceFiles: [...sourceFiles], destination: worker.host, accountKey: worker.accountKey }
  : { role, agentId, sourceFiles: [...sourceFiles] };

/**
 * CLI en solo lectura y red del proveedor, con las fuentes de cada destinatario.
 * Orden: frentes, supervisores, segunda opinión y verificador. Supervisores y segunda opinión ven todas las fuentes del reparto.
 */
export function teamPermissionScopes(run: Pick<TeamExecutionRun, 'workstreams' | 'verifierAgentId'> & Partial<Pick<TeamExecutionRun, 'supervisors' | 'secondOpinion'>>): TeamPermissionScope[] {
  const scopes: TeamPermissionScope[] = run.workstreams.map(ws => seatScope(ws.id, ws.agentId, ws.sourceFiles, ws.worker));
  const all = [...new Set(run.workstreams.flatMap(ws => ws.sourceFiles))];
  for (const seat of [...(run.supervisors ?? []), ...(run.secondOpinion ? [run.secondOpinion] : [])]) {
    scopes.push(seatScope(seat.role, seat.agentId, all, seat.worker));
  }
  if (run.verifierAgentId) scopes.push({
    role: 'verifier', agentId: run.verifierAgentId,
    sourceFiles: [...new Set(run.workstreams.flatMap(ws => ws.sourceFiles))],
  });
  return scopes;
}

/** Autorización que pide un orquestador por API antes de recibir el objetivo y las fuentes seleccionadas. */
export function orchestratorPlanScope(run: Pick<TeamExecutionRun, 'orchestratorSeat' | 'baseline'>): TeamPermissionScope | null {
  const seat = run.orchestratorSeat;
  if (!seat?.worker) return null;
  return seatScope(seat.role, seat.agentId, run.baseline.sourceHashes.map(s => s.relativePath), seat.worker);
}

export function needsTeamReviewApproval(run: TeamExecutionRun): boolean {
  const scope = run.approvedPermissions.find(s => s.role === 'verifier');
  const secondStale = Boolean(run.secondOpinion?.worker) && JSON.stringify(run.approvedPermissions.find(s => s.role === 'second-opinion')) !==
    JSON.stringify(teamPermissionScopes(run).find(s => s.role === 'second-opinion'));
  return !run.permissionBundleId || !scope || scope.agentId !== run.verifierAgentId || secondStale ||
    run.workstreams.some(ws => ws.sourceFiles.some(file => !scope.sourceFiles.includes(file)));
}

export interface ConfirmTeamRunInput {
  runId: string;
  workstreams?: TeamWorkstreamOverride[];
  approvedPermissions: TeamPermissionScope[];
  verifierAgentId?: PolicyAgentId | null;
  verifierModel?: string | null;
  authority?: string;
}

export interface CancelTeamRunInput {
  runId: string;
  reconciliationNote?: string;
  authority?: string;
}

export interface ReconcileRetryWorkstreamInput {
  approvedPermissions?: TeamPermissionScope[];
  runId: string;
  workstreamId: string;
  previousAttemptId: string;
  reconciliationNote?: string;
  agentId?: TeamMemberId;
  model?: string;
  authority?: string;
}

export interface SetCoordinatorAvailabilityInput {
  runId: string;
  antigravityAvailable: boolean;
  reason?: string;
  authority?: string;
}

export interface RunTeamVerificationInput {
  approvedPermissions?: TeamPermissionScope[];
  runId: string;
  reconciliationNote?: string;
  authority?: string;
}

export interface PlanWithOrchestratorInput {
  runId: string;
  /** Exactamente `[orchestratorPlanScope(run)]`. */
  approvedPermissions: TeamPermissionScope[];
  authority?: string;
}

export interface AcceptTeamReportInput {
  runId: string;
  decision: 'accepted' | 'rejected';
  decidedBy?: string;
  note?: string;
  authority?: string;
}

export interface TeamExecutionSnapshot {
  statePath: string;
  updatedAt: string;
  runs: TeamExecutionRun[];
}

export interface TeamExecutionApi {
  getSnapshot(projectId?: string): Promise<TeamExecutionSnapshot>;
  proposeTeamRun(input: ProposeTeamRunInput): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  confirmAndLaunchTeamRun(input: ConfirmTeamRunInput): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  /** El orquestador por API propone el reparto de los frentes; el usuario lo revisa y confirma después. */
  planWithOrchestrator(input: PlanWithOrchestratorInput): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  cancelTeamRun(input: CancelTeamRunInput): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  reconcileAndRetryWorkstream(
    input: ReconcileRetryWorkstreamInput,
  ): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  setCoordinatorAvailability(
    input: SetCoordinatorAvailabilityInput,
  ): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  runTeamVerification(
    input: RunTeamVerificationInput,
  ): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
  acceptTeamReport(input: AcceptTeamReportInput): Promise<{ snapshot: TeamExecutionSnapshot; run: TeamExecutionRun }>;
}

type TeamMutation = Exclude<keyof TeamExecutionApi, 'getSnapshot'>;
type TeamInput<M extends TeamMutation> = Parameters<TeamExecutionApi[M]>[0];

const teamInputFields = {
  proposeTeamRun: ['projectId', 'taskId', 'title', 'objective', 'acceptanceCriteria', 'sourceFiles', 'antigravityAvailable', 'templateId'],
  confirmAndLaunchTeamRun: ['runId', 'workstreams', 'approvedPermissions', 'verifierAgentId', 'verifierModel'],
  planWithOrchestrator: ['runId', 'approvedPermissions'],
  cancelTeamRun: ['runId', 'reconciliationNote'],
  reconcileAndRetryWorkstream: ['runId', 'workstreamId', 'previousAttemptId', 'reconciliationNote', 'agentId', 'model', 'approvedPermissions'],
  setCoordinatorAvailability: ['runId', 'antigravityAvailable', 'reason'],
  runTeamVerification: ['runId', 'approvedPermissions', 'reconciliationNote'],
  acceptTeamReport: ['runId', 'decision', 'decidedBy', 'note'],
} satisfies { [M in TeamMutation]: readonly Exclude<keyof TeamInput<M>, 'authority'>[] };

export function parseTeamInput<M extends TeamMutation>(method: M, input: unknown): TeamInput<M> {
  function invalid(key: string, message: string): never {
    throw new Error('[team:invalid-input] ' + key + ': ' + message);
  }
  function record(value: unknown, key: string, fields: readonly string[]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(key, 'se esperaba un objeto.');
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) invalid(key, 'se esperaba un objeto plano.');
    for (const name of Reflect.ownKeys(value)) {
      if (typeof name !== 'string' || !fields.includes(name)) invalid(key + '.' + String(name), 'campo desconocido.');
    }
    return value as Record<string, unknown>;
  }
  function field(obj: Record<string, unknown>, key: string, limit: number, required = false, nullable = false) {
    const value = obj[key];
    if (value === undefined && !required || value === null && nullable) return;
    if (typeof value !== 'string' || value.length > limit || required && !value.trim()) {
      invalid(key, 'se esperaba texto de hasta ' + limit + ' caracteres' + (required ? ', sin dejarlo vacío.' : '.'));
    }
  }
  function list(value: unknown, key: string, max: number): unknown[] {
    if (!Array.isArray(value) || value.length > max) invalid(key, 'se esperaba una lista de hasta ' + max + ' elementos.');
    return value;
  }
  function texts(obj: Record<string, unknown>, key: string, count: number, length: number, required = false) {
    if (obj[key] === undefined && !required) return;
    for (const value of list(obj[key], key, count)) field({ [key]: value }, key, length, true);
  }
  const data = record(input, method, teamInputFields[method]);
  if (method === 'proposeTeamRun') {
    field(data, 'projectId', 256, true);
    field(data, 'taskId', 256, true);
    field(data, 'objective', 2000, true);
    field(data, 'title', 160);
    texts(data, 'sourceFiles', 8, 4096);
    texts(data, 'acceptanceCriteria', 12, 1000);
    field(data, 'templateId', 64);
  } else field(data, 'runId', 256, true);
  field(data, 'reconciliationNote', 400);
  field(data, 'reason', 400);
  field(data, 'note', 500);
  field(data, 'decidedBy', 120);
  if (data.antigravityAvailable !== undefined || method === 'setCoordinatorAvailability') {
    if (typeof data.antigravityAvailable !== 'boolean') invalid('antigravityAvailable', 'se esperaba verdadero o falso.');
  }
  if (method === 'acceptTeamReport' && data.decision !== 'accepted' && data.decision !== 'rejected') {
    invalid('decision', 'elige accepted o rejected.');
  }
  if (method === 'confirmAndLaunchTeamRun') {
    field(data, 'verifierAgentId', 64, false, true);
    field(data, 'verifierModel', 128, false, true);
    if (data.workstreams !== undefined) {
      for (const item of list(data.workstreams, 'workstreams', 8)) {
        const ws = record(item, 'workstreams', ['id', 'title', 'question', 'agentId', 'model', 'sourceFiles', 'limits', 'expectedOutput']);
        field(ws, 'id', 256, true);
        field(ws, 'title', 160);
        field(ws, 'question', 1000);
        field(ws, 'limits', 400);
        field(ws, 'expectedOutput', 400);
        field(ws, 'agentId', 64);
        field(ws, 'model', 128);
        texts(ws, 'sourceFiles', 8, 4096);
      }
    }
  }
  if (method === 'reconcileAndRetryWorkstream') {
    field(data, 'workstreamId', 256, true);
    field(data, 'previousAttemptId', 256, true);
    field(data, 'agentId', 64);
    field(data, 'model', 128);
  }
  // 8 frentes, 8 supervisores (2 niveles de 4), segunda opinión y verificador.
  if (method === 'confirmAndLaunchTeamRun' || method === 'planWithOrchestrator' || data.approvedPermissions !== undefined) {
    for (const item of list(data.approvedPermissions, 'approvedPermissions', 18)) {
      const scope = record(item, 'approvedPermissions', ['role', 'agentId', 'sourceFiles', 'destination', 'accountKey']);
      field(scope, 'role', 256, true);
      field(scope, 'agentId', 64, true);
      texts(scope, 'sourceFiles', 8, 4096, true);
      field(scope, 'destination', 300);
      field(scope, 'accountKey', 64);
    }
  }
  return data as unknown as TeamInput<M>;
}
