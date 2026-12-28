export type WorkInventorySource =
  | 'task'
  | 'work-queue'
  | 'agent-run'
  | 'external-session'
  /** Guardados y escrituras pendientes (§18.2 y §18.4: bloquean la transición final). */
  | 'write'
  /** Transferencias en curso (§18.2 y §18.4: bloquean la transición final). */
  | 'transfer'
  | 'custom';

export type WorkObservability = 'certain' | 'uncertain';

/** Resultado de un trabajo ya terminado. Solo `passed` es satisfactorio para la política estricta. */
export const workOutcomes = ['passed', 'failed', 'cancelled', 'flaky', 'inconclusive'] as const;
export type WorkOutcome = typeof workOutcomes[number];

/**
 * Elemento del inventario.
 *
 * Sin `outcome` es trabajo en curso o en espera: retiene el apagado si `blocking` es `true`. Una
 * conversación abierta pero inactiva o un servicio de apoyo (un dev server) se informan con
 * `blocking: false`: se muestran en el alcance y nunca retienen el apagado (§18.2).
 *
 * Con `outcome` es un resultado ya terminado que la fuente informa para que las políticas decidan:
 * - Mientras `reportSaved` no sea `true` (falta guardar el informe, o quedan acciones, reintentos o
 *   decisiones) sigue contando como pendiente y retiene el apagado con cualquier política.
 * - Con el informe guardado, la política inicial lo da por terminado aunque haya fallado. La política
 *   estricta bloquea si era requerido (`required` distinto de `false`) y no fue `passed`.
 */
export interface WorkInventoryItem {
  id: string;
  source: WorkInventorySource;
  title: string;
  state: string;
  blocking: boolean;
  outcome?: WorkOutcome;
  /** Con `outcome`: el resultado era requerido. Por omisión, `true`. */
  required?: boolean;
  /** Con `outcome`: informe guardado y sin acciones, reintentos ni decisiones pendientes. Por omisión, `false`. */
  reportSaved?: boolean;
}

export interface WorkInventorySnapshot {
  collectedAt: string;
  observability: WorkObservability;
  activeWorkCount: number;
  unidentifiedWorkDetected: boolean;
  uncertaintyReasons: string[];
  items: WorkInventoryItem[];
}

export interface WorkInventoryCollector {
  readonly id: string;
  /**
   * `true` si esta fuente informa también los resultados ya terminados (elementos con `outcome`).
   * La política estricta solo puede armarse cuando alguna fuente lo declara: sin resultados que
   * mirar, «solo si los resultados requeridos fueron satisfactorios» no se podría comprobar.
   */
  readonly reportsOutcomes?: boolean;
  collect(): Promise<{
    items: WorkInventoryItem[];
    uncertainReason?: string | null;
    unidentifiedCount?: number;
  }>;
}

export type ShutdownAdapterId = 'windows-shutdown' | 'mock-shutdown';

export type ShutdownDrainMode = 'normal' | 'forced';

export interface ShutdownExecutionRequest {
  intentId: string;
  armSessionId: string;
  mode: ShutdownDrainMode;
  delaySeconds: number;
  reason: string;
  requestedAt: string;
}

export interface ShutdownExecutionReceipt {
  adapterId: ShutdownAdapterId;
  executed: boolean;
  exitCode: number | null;
  command: string;
  executedAt: string;
  detail: string;
}

export interface ShutdownAdapter {
  readonly id: ShutdownAdapterId;
  executeShutdown(request: ShutdownExecutionRequest): Promise<ShutdownExecutionReceipt>;
}

export type ShutdownDrainState =
  | 'disabled'
  | 'armed'
  | 'draining'
  | 'finalizing'
  | 'countdown'
  | 'executing'
  | 'executed'
  | 'cancelled'
  | 'blocked'
  | 'failed';

export interface HistoricalShutdownRecord {
  intentId: string;
  armSessionId: string;
  mode: ShutdownDrainMode;
  previousState: ShutdownDrainState;
  reason: string;
  restoredAs: 'restored-as-history';
  recordedAt: string;
}

/**
 * Política de drenaje (§18.2). Se elige al armar; por omisión, `standard`.
 * - `standard`, la inicial: «cuando todo haya terminado de trabajar». Un resultado fallido, cancelado,
 *   inestable o no concluyente cuenta como terminado si su informe está guardado y no quedan acciones.
 *   No convierte un fallo en aceptación del entregable.
 * - `strict`: «solo si los resultados requeridos fueron satisfactorios». Espera lo mismo y, cuando ya
 *   no queda nada pendiente, bloquea si algún resultado requerido no fue `passed`.
 * En ambas, el trabajo no identificado o la observabilidad incierta bloquean el apagado, normal o forzado.
 * El modo forzado no cambia qué se espera ni depende de la política: solo hace que Windows cierre las
 * aplicaciones restantes (`/f`).
 */
export const shutdownDrainPolicies = ['strict', 'standard'] as const;
export type ShutdownDrainPolicy = typeof shutdownDrainPolicies[number];
export const DEFAULT_SHUTDOWN_DRAIN_POLICY: ShutdownDrainPolicy = 'standard';

export const DEFAULT_SHUTDOWN_COUNTDOWN_SECONDS = 60;
/** Mínimo en producción: la cuenta regresiva debe ser visible y cancelable (§18.3). */
export const MIN_SHUTDOWN_COUNTDOWN_SECONDS = 10;
export const MAX_SHUTDOWN_COUNTDOWN_SECONDS = 3600;
/**
 * Plazo tras pedir el apagado. Si ARCONTE sigue en marcha al vencer, el equipo no se apagó (en modo
 * normal una aplicación puede vetarlo): el coordinador pasa a `failed` y reabre la admisión.
 */
export const DEFAULT_SHUTDOWN_VETO_GRACE_SECONDS = 120;
export const MAX_SHUTDOWN_VETO_GRACE_SECONDS = 3600;

/**
 * Quién pide armar. Solo `user` puede: un agente informa del estado pero no arma (§18.1), y el control
 * de energía no es accesible para plugins (§18.4). Es una declaración de quien llama, no una prueba:
 * la capa que expone el coordinador (IPC, host de módulos) debe fijar este valor según el origen real
 * de la petición y no aceptar el que venga en el mensaje.
 */
export const shutdownInitiators = ['user', 'agent', 'plugin'] as const;
export type ShutdownInitiator = typeof shutdownInitiators[number];

/**
 * Admisión de trabajo durante el apagado (§18.2 y §18.3).
 * - `open`: no hay apagado en curso; se admite todo.
 * - `draining` (estados `armed` y `draining`): los trabajos en curso pueden lanzar descendientes y el
 *   usuario puede iniciar trabajo, que se incorpora al alcance; lo programado queda suspendido.
 * - `closed` (desde `finalizing`): no se admite nada.
 */
export const shutdownAdmissionPhases = ['open', 'draining', 'closed'] as const;
export type ShutdownAdmissionPhase = typeof shutdownAdmissionPhases[number];

export const admissionKinds = ['user', 'scheduled', 'descendant'] as const;
export type AdmissionKind = typeof admissionKinds[number];

export interface AdmissionRequest {
  kind: AdmissionKind;
  /** Texto para el mensaje de rechazo, por ejemplo «una sesión hija». */
  what?: string;
  /** Con `descendant`: identificador del trabajo que lo origina. */
  parentId?: string;
}

/**
 * Reserva de admisión. Mientras no se libere cuenta como trabajo pendiente, así un trabajo recién
 * admitido que su servicio aún no registró no queda fuera del inventario. Hay que liberarla cuando
 * el trabajo ya es visible para su fuente de inventario o se abandonó. Si caduca sin liberarse con
 * un apagado en curso, el coordinador no puede afirmar que ese trabajo no exista: bloquea el apagado
 * e indica por qué (§18.2).
 */
export interface ShutdownAdmissionTicket {
  readonly id: string;
  readonly kind: AdmissionKind;
  release(): void;
}

export interface ShutdownDrainIntent {
  schemaVersion: 1;
  id: string;
  armSessionId: string;
  initiator: 'user';
  mode: ShutdownDrainMode;
  policy: ShutdownDrainPolicy;
  /** Texto visible que identifica el modo forzado. `null` solo en modo normal. */
  forcedWarning: string | null;
  reason: string;
  state: ShutdownDrainState;
  countdownTotalSeconds: number;
  countdownRemainingSeconds: number;
  countdownEndsAt: string | null;
  armedAt: string;
  updatedAt: string;
}

export interface ShutdownDrainSnapshot {
  schemaVersion: 1;
  statePath: string;
  adapterId: ShutdownAdapterId;
  /** Política de la intención en curso; sin intención, la predeterminada del coordinador. */
  policy: ShutdownDrainPolicy;
  admission: ShutdownAdmissionPhase;
  /** `true` si hoy se admite trabajo iniciado por el usuario (fases `open` y `draining`). */
  admissionOpen: boolean;
  /** Reservas de admisión sin liberar; retienen el apagado. */
  pendingAdmissions: number;
  forcedModeActive: boolean;
  state: ShutdownDrainState;
  intent: ShutdownDrainIntent | null;
  inventory: WorkInventorySnapshot | null;
  blockedReason: string | null;
  cancelReason: string | null;
  failureReason: string | null;
  executionReceipt: ShutdownExecutionReceipt | null;
  executionCountForCurrentIntent: number;
  history: HistoricalShutdownRecord[];
  updatedAt: string;
}

export interface ArmDrainShutdownInput {
  /** Obligatorio. Cualquier valor distinto de `user`, o su ausencia, se rechaza con `power-control-denied`. */
  initiator: ShutdownInitiator;
  mode: ShutdownDrainMode;
  reason: string;
  /** Política de esta intención. Por omisión, la predeterminada del coordinador (`standard`). */
  policy?: ShutdownDrainPolicy;
  countdownSeconds?: number;
  /** Obligatorio en modo forzado: el modo forzado nunca se activa en silencio. */
  acknowledgeForced?: boolean;
}

export interface CancelDrainShutdownInput {
  reason?: string;
}

export const eventQueueStatuses = ['generated', 'accessible', 'consulted', 'notified'] as const;
export type EventQueueStatus = typeof eventQueueStatuses[number];

export const eventQueueScopes = ['read:summary', 'read:blocked', 'read:feed', 'ack:consulted'] as const;
export type EventQueueScope = typeof eventQueueScopes[number];

export interface AuthenticatedQueueEvent {
  id: string;
  cursor: number;
  projectId: string;
  kind: 'summary' | 'blocked' | 'milestone' | 'error' | 'alert';
  title: string;
  message: string;
  blocked: boolean;
  blockingReason: string | null;
  links: string[];
  provenance: string;
  payloadSha256: string;
  status: EventQueueStatus;
  createdAt: string;
  accessibleAt: string;
  consultedAt: string | null;
  notifiedAt: string | null;
  /** Solo en eventos con `blocked: true`: cuándo dejó de estar bloqueada la tarea. `null` mientras siga bloqueada. */
  resolvedAt: string | null;
}

export interface EnqueueEventInput {
  projectId: string;
  kind: AuthenticatedQueueEvent['kind'];
  title: string;
  message: string;
  blocked?: boolean;
  blockingReason?: string | null;
  links?: string[];
  provenance: string;
}

export interface EventQueueSummary {
  totalEvents: number;
  latestCursor: number;
  /** Bloqueos vigentes: eventos con `blocked: true` y sin `resolvedAt`. */
  blockedCount: number;
  /** Bloqueos ya resueltos que la cola todavía conserva. */
  resolvedBlockedCount: number;
  countsByStatus: Record<EventQueueStatus, number>;
  updatedAt: string;
}

export interface EventQueuePage {
  events: AuthenticatedQueueEvent[];
  latestCursor: number;
  nextCursor: number | null;
  hasMore: boolean;
}

export type PowerE9ErrorCode =
  | 'invalid-input'
  | 'invalid-transition'
  | 'admission-closed'
  | 'power-control-denied'
  | 'real-shutdown-blocked'
  | 'shutdown-blocked'
  | 'incompatible-store'
  | 'not-found'
  | 'adapter-failed';

export class PowerE9Error extends Error {
  readonly code: PowerE9ErrorCode;
  constructor(code: PowerE9ErrorCode, message: string) {
    super(message);
    this.name = 'PowerE9Error';
    this.code = code;
  }
}