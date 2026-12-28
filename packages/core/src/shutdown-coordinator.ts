import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  DEFAULT_SHUTDOWN_COUNTDOWN_SECONDS,
  DEFAULT_SHUTDOWN_DRAIN_POLICY,
  DEFAULT_SHUTDOWN_VETO_GRACE_SECONDS,
  MAX_SHUTDOWN_COUNTDOWN_SECONDS,
  MAX_SHUTDOWN_VETO_GRACE_SECONDS,
  MIN_SHUTDOWN_COUNTDOWN_SECONDS,
  PowerE9Error,
  admissionKinds,
  shutdownDrainPolicies,
  workOutcomes,
  type AdmissionKind,
  type AdmissionRequest,
  type ArmDrainShutdownInput,
  type CancelDrainShutdownInput,
  type HistoricalShutdownRecord,
  type ShutdownAdapter,
  type ShutdownAdmissionPhase,
  type ShutdownAdmissionTicket,
  type ShutdownDrainIntent,
  type ShutdownDrainPolicy,
  type ShutdownDrainSnapshot,
  type ShutdownDrainState,
  type ShutdownExecutionReceipt,
  type WorkInventoryCollector,
  type WorkInventoryItem,
  type WorkInventorySnapshot,
  type WorkInventorySource,
} from '../../contracts/src/power-e9.ts';
import type { Run, WorkScope } from '../../contracts/src/task.ts';
import type { WorkQueueItem } from '../../contracts/src/work-queue.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';

// ---------------------------------------------------------------------------
// E9-1 · Inventario real de trabajo pendiente
// ---------------------------------------------------------------------------

const INVENTORY_SOURCES = new Set<WorkInventorySource>([
  'task', 'work-queue', 'agent-run', 'external-session', 'write', 'transfer', 'custom',
]);
const WORK_OUTCOMES = new Set<string>(workOutcomes);
const DEFAULT_COLLECTOR_TIMEOUT_MS = 5_000;

export interface WorkInventoryProvider {
  collect(): Promise<WorkInventorySnapshot>;
  /** `true` si alguna fuente informa resultados terminados. Sin este método se entiende que no. */
  reportsOutcomes?(): boolean;
}

function isValidInventoryItem(value: unknown): value is WorkInventoryItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    item.id.trim().length > 0 &&
    typeof item.source === 'string' &&
    INVENTORY_SOURCES.has(item.source as WorkInventorySource) &&
    typeof item.title === 'string' &&
    typeof item.state === 'string' &&
    typeof item.blocking === 'boolean' &&
    (item.outcome === undefined || (typeof item.outcome === 'string' && WORK_OUTCOMES.has(item.outcome))) &&
    (item.required === undefined || typeof item.required === 'boolean') &&
    (item.reportSaved === undefined || typeof item.reportSaved === 'boolean')
  );
}

/** Trabajo ya terminado que la fuente informa para las políticas (§18.2). */
function isFinished(item: WorkInventoryItem): boolean {
  return item.outcome !== undefined;
}

/**
 * ¿Retiene el apagado? El trabajo en curso o en espera, si es bloqueante. Un resultado terminado,
 * mientras su informe no esté guardado o le queden acciones, reintentos o decisiones (§18.2).
 */
function holdsDrain(item: WorkInventoryItem): boolean {
  // `blocking: true` retiene siempre, también si la fuente adjunta el resultado de un intento anterior
  // (un reintento en curso que conserva `outcome`).
  return item.blocking || (isFinished(item) && item.reportSaved !== true);
}

/** Resultado requerido, con informe guardado, que no fue satisfactorio: lo bloquea la política estricta. */
function isUnsatisfactoryRequired(item: WorkInventoryItem): boolean {
  return isFinished(item) && !item.blocking && item.reportSaved === true && item.required !== false && item.outcome !== 'passed';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Agregador inyectable de inventario. Consulta cada fuente registrada y falla cerrado:
 * una fuente que lanza, excede el tiempo, devuelve datos malformados o declara incertidumbre
 * deja la observabilidad en `uncertain`; los elementos sin identidad válida cuentan como
 * trabajo no identificado. Sin fuentes registradas, la observabilidad también es incierta.
 */
export class CompositeWorkInventory implements WorkInventoryProvider {
  private readonly collectors = new Map<string, WorkInventoryCollector>();
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(collectors: WorkInventoryCollector[] = [], options: { timeoutMs?: number; now?: () => Date } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    for (const collector of collectors) this.register(collector);
  }

  register(collector: WorkInventoryCollector): () => void {
    if (!collector || typeof collector.id !== 'string' || !collector.id.trim() || typeof collector.collect !== 'function') {
      throw new PowerE9Error('invalid-input', 'Fuente de inventario inválida: requiere id y collect().');
    }
    if (this.collectors.has(collector.id)) {
      throw new PowerE9Error('invalid-input', `Fuente de inventario duplicada: ${collector.id}.`);
    }
    this.collectors.set(collector.id, collector);
    return () => {
      if (this.collectors.get(collector.id) === collector) this.collectors.delete(collector.id);
    };
  }

  listCollectorIds(): string[] {
    return [...this.collectors.keys()];
  }

  reportsOutcomes(): boolean {
    return [...this.collectors.values()].some((collector) => collector.reportsOutcomes === true);
  }

  async collect(): Promise<WorkInventorySnapshot> {
    const uncertaintyReasons: string[] = [];
    const items: WorkInventoryItem[] = [];
    const seen = new Set<string>();
    let unidentified = 0;

    if (this.collectors.size === 0) {
      uncertaintyReasons.push('No hay fuentes de inventario registradas; no se puede afirmar que no haya trabajo.');
    }

    const results = await Promise.all(
      [...this.collectors.values()].map(async (collector) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`sin respuesta en ${this.timeoutMs} ms`)),
              this.timeoutMs,
            );
          });
          const value = await Promise.race([Promise.resolve().then(() => collector.collect()), timeout]);
          return { collector, value, error: null as unknown };
        } catch (error) {
          return { collector, value: null, error };
        } finally {
          if (timer) clearTimeout(timer);
        }
      }),
    );

    for (const { collector, value, error } of results) {
      if (error !== null || !value) {
        uncertaintyReasons.push(`La fuente '${collector.id}' no pudo inventariarse: ${errorText(error ?? 'sin datos')}.`);
        continue;
      }
      if (!Array.isArray(value.items)) {
        uncertaintyReasons.push(`La fuente '${collector.id}' devolvió un inventario malformado.`);
        continue;
      }
      if (typeof value.uncertainReason === 'string' && value.uncertainReason.trim()) {
        uncertaintyReasons.push(`La fuente '${collector.id}' declara observabilidad incierta: ${value.uncertainReason.trim()}`);
      }
      if (value.unidentifiedCount !== undefined) {
        if (!Number.isInteger(value.unidentifiedCount) || value.unidentifiedCount < 0) {
          uncertaintyReasons.push(`La fuente '${collector.id}' reportó un conteo de trabajo no identificado inválido.`);
        } else {
          unidentified += value.unidentifiedCount;
        }
      }
      for (const raw of value.items) {
        if (!isValidInventoryItem(raw)) {
          unidentified += 1;
          continue;
        }
        const key = `${raw.source}:${raw.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          id: raw.id,
          source: raw.source,
          title: raw.title,
          state: raw.state,
          blocking: raw.blocking,
          ...(raw.outcome !== undefined ? { outcome: raw.outcome } : {}),
          ...(raw.required !== undefined ? { required: raw.required } : {}),
          ...(raw.reportSaved !== undefined ? { reportSaved: raw.reportSaved } : {}),
        });
      }
    }

    return {
      collectedAt: this.now().toISOString(),
      observability: uncertaintyReasons.length > 0 ? 'uncertain' : 'certain',
      // Trabajo en curso o en espera; los resultados ya terminados no cuentan como trabajo activo.
      activeWorkCount: items.filter((item) => !isFinished(item)).length,
      unidentifiedWorkDetected: unidentified > 0,
      uncertaintyReasons,
      items,
    };
  }
}

/** Fuente genérica (ejecuciones de agentes, sesiones externas, etc.). */
export function createWorkInventoryCollector(
  id: string,
  collect: WorkInventoryCollector['collect'],
  options: { reportsOutcomes?: boolean } = {},
): WorkInventoryCollector {
  return options.reportsOutcomes === true ? { id, collect, reportsOutcomes: true } : { id, collect };
}

/**
 * Estados terminales de una ejecución, los mismos que `TaskService.listPendingWork` excluye.
 * Cualquier otro estado —en cola, en curso, verificando o esperando entrada, aprobación o cuota,
 * y también uno desconocido— es trabajo pendiente y bloquea el apagado (§18.2).
 */
const RUN_FINAL_STATES = new Set<string>(['succeeded', 'failed', 'interrupted', 'cancelled']);

/**
 * Fuente sobre las ejecuciones pendientes de `TaskService.listPendingWork`. Inventaría siempre todos
 * los espacios de trabajo: seleccionar un proyecto no permite ignorar el trabajo activo de otro (§18.2),
 * así que esta fuente no admite un alcance.
 */
export function createTaskRunsCollector(
  source: { listPendingWork(scope: WorkScope): Run[] },
  id = 'task-runs',
): WorkInventoryCollector {
  return {
    id,
    async collect() {
      const runs = source.listPendingWork({});
      return {
        items: runs
          .filter((run) => !RUN_FINAL_STATES.has(run.status))
          .map((run) => ({
            id: run.id,
            source: 'task' as const,
            title: `Ejecución ${run.id} de la tarea ${run.taskId}`,
            state: run.status,
            blocking: true,
          })),
      };
    },
  };
}

const QUEUE_FINAL_STATES = new Set<string>(['completed', 'failed', 'cancelled']);

/**
 * Fuente sobre la cola de trabajo (`WorkQueueService.getSnapshot`). Todo elemento no terminal
 * —en cola, listo, en curso o esperando permiso, entrada o cuota— bloquea el apagado (§18.2).
 */
export function createWorkQueueCollector(
  source: { getSnapshot(projectId?: string): Promise<{ items: WorkQueueItem[] }> },
  id = 'work-queue',
): WorkInventoryCollector {
  return {
    id,
    async collect() {
      const snapshot = await source.getSnapshot();
      return {
        items: snapshot.items
          .filter((item) => !QUEUE_FINAL_STATES.has(item.status))
          .map((item) => ({
            id: item.id,
            source: 'work-queue' as const,
            title: item.title,
            state: item.status,
            blocking: true,
          })),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// E9-2 · Coordinador de apagado con drenaje
// ---------------------------------------------------------------------------

const STATE_FORMAT = 'arconte-shutdown-drain' as const;
const STATE_VERSION = 1 as const;
const MAX_HISTORY = 50;
const DEFAULT_TICK_MS = 1_000;
const DEFAULT_DRAIN_POLL_MS = 5_000;
const DEFAULT_ADMISSION_TICKET_TTL_MS = 30_000;
const ADMISSION_KINDS = new Set<string>(admissionKinds);

/** Estados con una intención en curso (admisión restringida o cerrada). */
const LIVE_STATES = new Set<ShutdownDrainState>(['armed', 'draining', 'finalizing', 'countdown', 'executing']);
const CANCELLABLE_STATES = new Set<ShutdownDrainState>(['armed', 'draining', 'finalizing', 'countdown']);
const ALL_STATES = new Set<ShutdownDrainState>([
  'disabled', 'armed', 'draining', 'finalizing', 'countdown', 'executing', 'executed', 'cancelled', 'blocked', 'failed',
]);

export interface ShutdownScheduler {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realScheduler: ShutdownScheduler = {
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    // El coordinador no debe mantener vivo el proceso por sí solo.
    if (typeof handle === 'object' && handle && 'unref' in handle) (handle as { unref(): void }).unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ShutdownCoordinatorOptions {
  adapter: ShutdownAdapter;
  inventory: WorkInventoryProvider;
  /** Política predeterminada cuando `arm()` no elige una. Por omisión, `standard` (§18.2). */
  policy?: ShutdownDrainPolicy;
  defaultCountdownSeconds?: number;
  /**
   * Solo para pruebas: admite cuentas regresivas menores que `MIN_SHUTDOWN_COUNTDOWN_SECONDS`, incluido 0.
   * Se rechaza junto con el adaptador real de Windows.
   */
  allowShortCountdownForTests?: boolean;
  /** Plazo, en segundos, para dar por no ocurrido un apagado ya pedido. Ver `DEFAULT_SHUTDOWN_VETO_GRACE_SECONDS`. */
  vetoGraceSeconds?: number;
  /** Vigencia de una reserva de admisión sin liberar. */
  admissionTicketTtlMs?: number;
  tickMs?: number;
  drainPollMs?: number;
  scheduler?: ShutdownScheduler;
  now?: () => Date;
}

interface PersistedDrainState {
  format: typeof STATE_FORMAT;
  version: typeof STATE_VERSION;
  adapterId: string;
  policy: ShutdownDrainPolicy;
  admission: ShutdownAdmissionPhase;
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

type Decision = { kind: 'block'; reason: string } | { kind: 'wait'; pending: number } | { kind: 'proceed' };

function requireReason(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 500) {
    throw new PowerE9Error('invalid-input', 'El motivo del apagado es obligatorio (1 a 500 caracteres).');
  }
  return value.trim();
}

function requireCountdown(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_SHUTDOWN_COUNTDOWN_SECONDS) {
    throw new PowerE9Error(
      'invalid-input',
      `La cuenta regresiva debe ser un entero entre ${min} y ${MAX_SHUTDOWN_COUNTDOWN_SECONDS} segundos.`,
    );
  }
  return value;
}

function requirePolicy(value: unknown): ShutdownDrainPolicy {
  if (typeof value !== 'string' || !(shutdownDrainPolicies as readonly string[]).includes(value)) {
    throw new PowerE9Error('invalid-input', `Política de apagado inválida: ${String(value)}.`);
  }
  return value as ShutdownDrainPolicy;
}

/** Qué se admite en cada fase (§18.2 y §18.3). Ver `ShutdownAdmissionPhase`. */
function admits(phase: ShutdownAdmissionPhase, kind: AdmissionKind): boolean {
  if (phase === 'open') return true;
  if (phase === 'closed') return false;
  return kind !== 'scheduled';
}

const ADMISSION_LABELS: Record<AdmissionKind, string> = {
  user: 'trabajo nuevo',
  scheduled: 'trabajo programado',
  descendant: 'trabajo derivado',
};

function isHistoryRecord(value: unknown): value is HistoricalShutdownRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.intentId === 'string' &&
    typeof record.armSessionId === 'string' &&
    (record.mode === 'normal' || record.mode === 'forced') &&
    typeof record.previousState === 'string' &&
    ALL_STATES.has(record.previousState as ShutdownDrainState) &&
    typeof record.reason === 'string' &&
    record.restoredAs === 'restored-as-history' &&
    typeof record.recordedAt === 'string'
  );
}

/**
 * Coordinador de apagado con drenaje real.
 *
 * Garantías:
 * - Solo `initiator: 'user'` arma. Un agente o un plugin reciben `power-control-denied` (§18.1, §18.4).
 * - `arm()` suspende de forma síncrona la admisión de trabajo programado. Mientras se drena, los
 *   trabajos en curso pueden lanzar descendientes y el usuario puede iniciar trabajo: todo ello se
 *   incorpora al alcance y retiene el apagado.
 * - El paso a `finalizing` cierra toda la admisión en el mismo tick en que se decide, y después se
 *   vuelve a inventariar con la admisión ya cerrada. Una reserva de admisión sin liberar o una admisión
 *   ocurrida mientras se inventariaba impiden cerrar con un inventario viejo.
 * - La cuenta regresiva (60 s por defecto, mínimo 10 s fuera de pruebas) es visible en la instantánea y
 *   cancelable sin carreras: cada intención tiene una generación; toda continuación asíncrona la
 *   comprueba tras cada `await`.
 * - El adaptador recibe como máximo una solicitud por intención (`executionCountForCurrentIntent`).
 * - Si el equipo no se apaga tras pedirlo (veto en modo normal), el coordinador pasa a `failed` al
 *   vencer el plazo y reabre la admisión, sin reintentar.
 * - Al construirse, cualquier intención guardada se archiva como `restored-as-history`; nunca se rearma.
 */
export class ShutdownCoordinator {
  readonly dataRoot: string;
  readonly governanceDir: string;
  readonly statePath: string;
  /** Política predeterminada; cada intención puede elegir la suya al armar. */
  readonly policy: ShutdownDrainPolicy;
  readonly defaultCountdownSeconds: number;
  readonly minCountdownSeconds: number;
  readonly vetoGraceSeconds: number;

  private readonly adapter: ShutdownAdapter;
  private readonly inventory: WorkInventoryProvider;
  private readonly scheduler: ShutdownScheduler;
  private readonly tickMs: number;
  private readonly drainPollMs: number;
  private readonly admissionTicketTtlMs: number;
  private readonly now: () => Date;
  private readonly listeners = new Set<(snapshot: ShutdownDrainSnapshot) => void>();
  private readonly inFlight = new Set<Promise<void>>();
  private readonly tickets = new Map<string, { kind: AdmissionKind; what: string; expiresAtMs: number }>();
  /** Reservas que caducaron sin liberarse con un apagado en curso: trabajo admitido que nunca se pudo observar. */
  private lapsedAdmissions: string[] = [];
  private disposed = false;

  private data: PersistedDrainState;
  private generation = 0;
  private admissionEpoch = 0;
  private countdownTimer: unknown = null;
  private pollTimer: unknown = null;
  private vetoTimer: unknown = null;

  constructor(dataRoot: string, options: ShutdownCoordinatorOptions) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new PowerE9Error('invalid-input', 'ShutdownCoordinator requiere una ruta dataRoot absoluta.');
    }
    if (!options?.adapter || typeof options.adapter.executeShutdown !== 'function') {
      throw new PowerE9Error('invalid-input', 'ShutdownCoordinator requiere un adaptador de apagado.');
    }
    if (!options.inventory || typeof options.inventory.collect !== 'function') {
      throw new PowerE9Error('invalid-input', 'ShutdownCoordinator requiere un proveedor de inventario.');
    }
    const policy = requirePolicy(options.policy ?? DEFAULT_SHUTDOWN_DRAIN_POLICY);
    const allowShort = options.allowShortCountdownForTests === true;
    if (allowShort && options.adapter.id === 'windows-shutdown') {
      throw new PowerE9Error(
        'invalid-input',
        'La cuenta regresiva corta de pruebas no se admite con el adaptador real de Windows.',
      );
    }
    const vetoGrace = options.vetoGraceSeconds ?? DEFAULT_SHUTDOWN_VETO_GRACE_SECONDS;
    if (!Number.isInteger(vetoGrace) || vetoGrace < 1 || vetoGrace > MAX_SHUTDOWN_VETO_GRACE_SECONDS) {
      throw new PowerE9Error(
        'invalid-input',
        `vetoGraceSeconds debe ser un entero entre 1 y ${MAX_SHUTDOWN_VETO_GRACE_SECONDS}.`,
      );
    }
    const ticketTtl = options.admissionTicketTtlMs ?? DEFAULT_ADMISSION_TICKET_TTL_MS;
    if (!Number.isInteger(ticketTtl) || ticketTtl < 1) {
      throw new PowerE9Error('invalid-input', 'admissionTicketTtlMs debe ser un entero positivo.');
    }
    this.dataRoot = resolve(dataRoot);
    this.governanceDir = join(this.dataRoot, 'governance');
    this.statePath = join(this.governanceDir, 'shutdown-drain-v1.json');
    this.policy = policy;
    this.minCountdownSeconds = allowShort ? 0 : MIN_SHUTDOWN_COUNTDOWN_SECONDS;
    this.defaultCountdownSeconds = requireCountdown(
      options.defaultCountdownSeconds ?? DEFAULT_SHUTDOWN_COUNTDOWN_SECONDS,
      this.minCountdownSeconds,
    );
    this.vetoGraceSeconds = vetoGrace;
    this.admissionTicketTtlMs = ticketTtl;
    this.adapter = options.adapter;
    this.inventory = options.inventory;
    this.scheduler = options.scheduler ?? realScheduler;
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS;
    this.drainPollMs = options.drainPollMs ?? DEFAULT_DRAIN_POLL_MS;
    if (!Number.isInteger(this.tickMs) || this.tickMs < 1 || !Number.isInteger(this.drainPollMs) || this.drainPollMs < 1) {
      throw new PowerE9Error('invalid-input', 'tickMs y drainPollMs deben ser enteros positivos.');
    }
    // Con el adaptador real la cuenta regresiva transcurre en tiempo real: un segundo por tick, con
    // el reloj y los temporizadores del sistema. Acelerarla solo es posible con el adaptador simulado.
    if (options.adapter.id === 'windows-shutdown' && (this.tickMs < DEFAULT_TICK_MS || options.scheduler || options.now)) {
      throw new PowerE9Error(
        'invalid-input',
        'Con el adaptador real de Windows no se admiten tickMs menores de 1000 ni scheduler o now inyectados.',
      );
    }
    this.now = options.now ?? (() => new Date());

    this.data = this.rehydrate();
  }

  // ---- admisión -----------------------------------------------------------

  getAdmissionPhase(): ShutdownAdmissionPhase {
    return this.data.admission;
  }

  /** ¿Se admite hoy trabajo de esa clase? La clase es obligatoria: no hay un valor por omisión permisivo. */
  isAdmissionOpen(kind: AdmissionKind): boolean {
    if (!ADMISSION_KINDS.has(kind)) {
      throw new PowerE9Error('invalid-input', 'Clase de admisión inválida: user, scheduled o descendant.');
    }
    return admits(this.data.admission, kind);
  }

  /**
   * Comprobación síncrona: lanza `admission-closed` si esa clase de trabajo no se admite ahora.
   * Úsala solo cuando el trabajo quede visible para su fuente de inventario en el mismo tick; si su
   * registro es asíncrono, usa `admit()`.
   */
  assertAdmission(request: AdmissionRequest): void {
    const { kind, what } = this.normalizeAdmission(request);
    // Un derivado pedido con la admisión ya cerrada prueba que hay un trabajo en curso que el
    // inventario no vio. §18.3: si se pierde observabilidad durante el cierre, se cancela y se
    // bloquea. Tras bloquear, la admisión queda abierta y el derivado entra.
    if (kind === 'descendant' && (this.data.state === 'finalizing' || this.data.state === 'countdown')) {
      this.generation += 1;
      this.block(
        `Un trabajo en curso que el inventario no había detectado pidió lanzar ${what} durante el cierre; ` +
          'no se puede garantizar un apagado seguro.',
      );
    }
    if (!admits(this.data.admission, kind)) {
      throw new PowerE9Error(
        'admission-closed',
        `No se admite ${what}: hay un apagado en curso (${this.data.state}).`,
      );
    }
    // Invalida cualquier inventario que se esté tomando ahora: no puede usarse para cerrar la admisión.
    this.admissionEpoch += 1;
  }

  /**
   * Admite trabajo y devuelve una reserva que retiene el apagado hasta que se libere. Libérala cuando
   * el trabajo ya figure en su fuente de inventario, o si se abandonó. Si caduca sin liberarse con un
   * apagado en curso, el apagado se bloquea.
   */
  admit(request: AdmissionRequest): ShutdownAdmissionTicket {
    const { kind, what } = this.normalizeAdmission(request);
    this.assertAdmission(request);
    const id = randomUUID();
    this.tickets.set(id, { kind, what, expiresAtMs: this.now().getTime() + this.admissionTicketTtlMs });
    let released = false;
    return {
      id,
      kind,
      release: () => {
        if (released) return;
        released = true;
        if (!this.tickets.delete(id)) return;
        this.admissionEpoch += 1;
        // El trabajo ya es visible (o se abandonó): se vuelve a inventariar sin esperar al sondeo.
        if (!this.disposed && (this.data.state === 'armed' || this.data.state === 'draining')) {
          void this.track(this.evaluate(this.generation));
        }
      },
    };
  }

  private normalizeAdmission(request: AdmissionRequest): { kind: AdmissionKind; what: string } {
    if (!request || typeof request !== 'object' || !ADMISSION_KINDS.has(request.kind)) {
      throw new PowerE9Error('invalid-input', 'Solicitud de admisión inválida: requiere kind user, scheduled o descendant.');
    }
    const what = typeof request.what === 'string' && request.what.trim() ? request.what.trim().slice(0, 200) : ADMISSION_LABELS[request.kind];
    return { kind: request.kind, what };
  }

  /**
   * Reservas vigentes. Una reserva que caduca sin liberarse con un apagado en curso es trabajo que
   * ARCONTE admitió y nunca pudo observar: se anota para que `decide()` bloquee con el motivo (§18.2).
   * Sin apagado en curso se descarta sin más.
   */
  private liveTicketCount(): number {
    const nowMs = this.now().getTime();
    for (const [id, ticket] of this.tickets) {
      if (ticket.expiresAtMs > nowMs) continue;
      this.tickets.delete(id);
      if (LIVE_STATES.has(this.data.state)) this.lapsedAdmissions.push(ticket.what);
    }
    return this.tickets.size;
  }

  // ---- lectura ------------------------------------------------------------

  getSnapshot(): ShutdownDrainSnapshot {
    const data = this.data;
    return {
      schemaVersion: 1,
      statePath: this.statePath,
      adapterId: this.adapter.id,
      policy: data.intent?.policy ?? this.policy,
      admission: data.admission,
      admissionOpen: admits(data.admission, 'user'),
      pendingAdmissions: this.liveTicketCount(),
      forcedModeActive: data.intent?.mode === 'forced' && LIVE_STATES.has(data.state),
      state: data.state,
      intent: data.intent ? { ...data.intent } : null,
      inventory: data.inventory
        ? { ...data.inventory, uncertaintyReasons: [...data.inventory.uncertaintyReasons], items: data.inventory.items.map((i) => ({ ...i })) }
        : null,
      blockedReason: data.blockedReason,
      cancelReason: data.cancelReason,
      failureReason: data.failureReason,
      executionReceipt: data.executionReceipt ? { ...data.executionReceipt } : null,
      executionCountForCurrentIntent: data.executionCountForCurrentIntent,
      history: data.history.map((h) => ({ ...h })),
      updatedAt: data.updatedAt,
    };
  }

  subscribe(listener: (snapshot: ShutdownDrainSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Espera a que terminen las continuaciones asíncronas en curso (útil en pruebas y al cerrar). */
  async settle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  // ---- operaciones --------------------------------------------------------

  /** Lanza `invalid-transition` si ya hay un apagado en curso o pedido a Windows. */
  assertNoShutdownInProgress(): void {
    if (LIVE_STATES.has(this.data.state)) {
      throw new PowerE9Error('invalid-transition', `Ya hay un apagado en curso (${this.data.state}).`);
    }
    if (this.data.state === 'executed' && this.vetoTimer !== null) {
      throw new PowerE9Error(
        'invalid-transition',
        'Ya se pidió el apagado del equipo; se está esperando su resultado.',
      );
    }
  }

  async arm(input: ArmDrainShutdownInput): Promise<ShutdownDrainSnapshot> {
    // §18.1 y §18.4: antes de validar nada más. Quien no es el usuario no obtiene ni un error de formato.
    if (!input || typeof input !== 'object' || input.initiator !== 'user') {
      throw new PowerE9Error(
        'power-control-denied',
        'Solo el usuario puede armar el apagado. Un agente o un plugin pueden consultar el estado, no armarlo.',
      );
    }
    if (input.mode !== 'normal' && input.mode !== 'forced') {
      throw new PowerE9Error('invalid-input', `Modo de apagado inválido: ${String(input.mode)}.`);
    }
    if (this.disposed) {
      throw new PowerE9Error('invalid-transition', 'El coordinador de apagado ya se cerró.');
    }
    const reason = requireReason(input.reason);
    const policy = requirePolicy(input.policy ?? this.policy);
    if (policy === 'strict' && this.inventory.reportsOutcomes?.() !== true) {
      throw new PowerE9Error(
        'shutdown-blocked',
        'La política estricta no puede armarse: ninguna fuente de inventario informa los resultados terminados, ' +
          'así que no se podría comprobar que los requeridos fueron satisfactorios.',
      );
    }
    const countdown = requireCountdown(input.countdownSeconds ?? this.defaultCountdownSeconds, this.minCountdownSeconds);
    if (this.data.state === 'blocked' && this.data.admission === 'closed') throw new PowerE9Error('shutdown-blocked', 'Estado corrupto sin aislar; repare el archivo antes de armar.');
    this.assertNoShutdownInProgress();
    let forcedWarning: string | null = null;
    if (input.mode === 'forced') {
      if (input.acknowledgeForced !== true) {
        throw new PowerE9Error(
          'invalid-input',
          'El modo forzado exige reconocimiento explícito (acknowledgeForced: true).',
        );
      }
      forcedWarning =
        'MODO FORZADO: Windows cerrará las aplicaciones restantes (/f) y podría perderse trabajo no guardado fuera de ARCONTE. ' +
        'ARCONTE aplica las mismas comprobaciones que en modo normal: espera al trabajo pendiente y bloquea el apagado si no puede observarlo.';
    }

    // Síncrono, antes de cualquier await: lo programado queda suspendido desde este instante. Los
    // descendientes del trabajo en curso y el trabajo que inicie el usuario siguen entrando y se
    // incorporan al alcance; la admisión se cierra del todo al pasar a `finalizing`.
    // Copia previa: si el armado no llega a persistirse, la memoria vuelve a este estado.
    const previousData = structuredClone(this.data);
    const previousLapsed = this.lapsedAdmissions;
    this.data.admission = 'draining';
    this.lapsedAdmissions = [];
    const generation = ++this.generation;
    this.clearTimers();
    const at = this.nowIso();
    this.data.intent = {
      schemaVersion: 1,
      id: `drain-${Date.now()}-${randomBytes(3).toString('hex')}`,
      armSessionId: randomUUID(),
      initiator: 'user',
      mode: input.mode,
      policy,
      forcedWarning,
      reason,
      state: 'armed',
      countdownTotalSeconds: countdown,
      countdownRemainingSeconds: countdown,
      countdownEndsAt: null,
      armedAt: at,
      updatedAt: at,
    };
    this.data.state = 'armed';
    this.data.inventory = null;
    this.data.blockedReason = null;
    this.data.cancelReason = null;
    this.data.failureReason = null;
    this.data.executionReceipt = null;
    this.data.executionCountForCurrentIntent = 0;
    try {
      this.commit();
    } catch (error) {
      // Un armado que no quedó en disco no debe seguir vivo en memoria ni avanzar después a la
      // cuenta regresiva. `generation` ya avanzó, así que ninguna continuación anterior lo retoma.
      this.data = previousData;
      this.lapsedAdmissions = previousLapsed;
      throw error;
    }

    await this.track(this.evaluate(generation));
    return this.getSnapshot();
  }

  /** Vuelve a inventariar mientras se drena (llamar cuando cambie el trabajo observado). */
  async refresh(): Promise<ShutdownDrainSnapshot> {
    if (!this.disposed && (this.data.state === 'armed' || this.data.state === 'draining')) {
      await this.track(this.evaluate(this.generation));
    }
    return this.getSnapshot();
  }

  async cancel(input?: CancelDrainShutdownInput | string): Promise<ShutdownDrainSnapshot> {
    const raw = typeof input === 'string' ? input : input?.reason;
    const reason = typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 500) : 'Cancelado explícitamente por el usuario.';
    if (!CANCELLABLE_STATES.has(this.data.state)) {
      throw new PowerE9Error(
        'invalid-transition',
        `No hay un apagado cancelable (estado '${this.data.state}').`,
      );
    }
    // Invalida toda continuación pendiente antes de tocar el estado.
    this.generation += 1;
    this.clearTimers();
    this.data.cancelReason = reason;
    this.data.admission = 'open';
    this.setState('cancelled');
    this.commit();
    return this.getSnapshot();
  }

  /**
   * Deja el coordinador inerte sin alterar el estado persistido: retira temporizadores y, desde aquí,
   * ni `refresh()`, ni liberar una reserva, ni un temporizador rezagado hacen avanzar la intención.
   * §18.3: si la aplicación se cierra antes, no queda un apagado futuro armado por accidente.
   */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.clearTimers();
    this.listeners.clear();
  }

  // ---- máquina de estados ------------------------------------------------

  private async evaluate(generation: number): Promise<void> {
    if (this.disposed || generation !== this.generation) return;
    if (this.data.state !== 'armed' && this.data.state !== 'draining') return;
    const epoch = this.admissionEpoch;
    const inventory = await this.collectSafely();
    if (generation !== this.generation) return;
    if (this.data.state !== 'armed' && this.data.state !== 'draining') return;

    this.data.inventory = inventory;
    const decision = this.decide(inventory);
    if (decision.kind === 'block') {
      this.block(decision.reason);
      return;
    }
    if (decision.kind === 'wait') {
      this.setState('draining');
      this.commit();
      this.schedulePoll(generation);
      return;
    }
    if (epoch !== this.admissionEpoch) {
      // Se admitió trabajo mientras se inventariaba: ese inventario no vale para cerrar la admisión.
      this.setState('draining');
      this.commit();
      await this.evaluate(generation);
      return;
    }
    await this.finalize(generation);
  }

  /**
   * §18.3, `finalizing`: cierra toda la admisión en el mismo tick en que se decidió continuar y vuelve
   * a inventariar con la admisión ya cerrada. Desde aquí ARCONTE no acepta trabajo, así que este
   * segundo inventario es firme para lo que entra por ARCONTE; un guardado o una transferencia
   * pendientes, o trabajo que apareció entre medias, devuelven a `draining` (§18.4).
   */
  private async finalize(generation: number): Promise<void> {
    // Un sondeo de drenaje que quedara programado ya no tiene nada que hacer.
    if (this.pollTimer !== null) {
      this.scheduler.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.data.admission = 'closed';
    this.setState('finalizing');
    this.commit();

    const inventory = await this.collectSafely();
    if (generation !== this.generation || this.data.state !== 'finalizing') return;
    this.data.inventory = inventory;
    const decision = this.decide(inventory);
    if (decision.kind === 'block') {
      this.block(decision.reason);
      return;
    }
    if (decision.kind === 'wait') {
      this.backToDraining(generation);
      return;
    }
    this.startCountdown(generation);
  }

  /** Vuelve a `draining` desde `finalizing` o `countdown`: reabre la admisión de descendientes y del usuario. */
  private backToDraining(generation: number): void {
    this.clearTimers();
    const intent = this.data.intent!;
    intent.countdownRemainingSeconds = intent.countdownTotalSeconds;
    intent.countdownEndsAt = null;
    this.data.admission = 'draining';
    this.setState('draining');
    this.commit();
    this.schedulePoll(generation);
  }

  /**
   * §18.2: el inventario decide igual en modo normal y en modo forzado. «Forzado» solo cambia cómo
   * cierra Windows las aplicaciones restantes (`/f`, §18.3); nunca omite trabajo activo conocido,
   * trabajo no identificado ni observabilidad incierta.
   *
   * Las dos políticas esperan lo mismo. La estricta añade, cuando ya no queda nada pendiente, el
   * bloqueo por resultados requeridos que no fueron satisfactorios.
   */
  private decide(inventory: WorkInventorySnapshot): Decision {
    if (inventory.unidentifiedWorkDetected) {
      return {
        kind: 'block',
        reason: 'Se detectó trabajo no identificado; no se puede garantizar un apagado seguro.',
      };
    }
    if (inventory.observability !== 'certain') {
      return {
        kind: 'block',
        reason: `Observabilidad incierta: ${inventory.uncertaintyReasons.join(' ') || 'sin detalle.'}`,
      };
    }
    const liveTickets = this.liveTicketCount();
    if (this.lapsedAdmissions.length > 0) {
      const listed = this.lapsedAdmissions.slice(0, 5).join('; ');
      this.lapsedAdmissions = [];
      return {
        kind: 'block',
        reason:
          `Se admitió trabajo que nunca apareció en el inventario ni se dio por registrado (${listed}); ` +
          'no se puede afirmar que no siga en curso.',
      };
    }
    const pending = inventory.items.filter(holdsDrain).length + liveTickets;
    if (pending > 0) return { kind: 'wait', pending };
    if (this.data.intent?.policy === 'strict') {
      const unsatisfactory = inventory.items.filter(isUnsatisfactoryRequired);
      if (unsatisfactory.length > 0) {
        const listed = unsatisfactory
          .slice(0, 5)
          .map((item) => `${item.title} (${item.outcome})`)
          .join('; ');
        const more = unsatisfactory.length > 5 ? ` y ${unsatisfactory.length - 5} más` : '';
        return {
          kind: 'block',
          reason: `Política estricta: hay resultados requeridos que no fueron satisfactorios: ${listed}${more}.`,
        };
      }
    }
    return { kind: 'proceed' };
  }

  private startCountdown(generation: number): void {
    const intent = this.data.intent!;
    intent.countdownRemainingSeconds = intent.countdownTotalSeconds;
    intent.countdownEndsAt = new Date(this.now().getTime() + intent.countdownTotalSeconds * 1000).toISOString();
    this.setState('countdown');
    this.commit();
    // Un oyente pudo cancelar dentro de commit(): no se programa nada para una intención que ya no es esta.
    if (generation !== this.generation || this.data.state !== 'countdown') return;
    if (intent.countdownTotalSeconds === 0) {
      void this.track(this.finish(generation));
      return;
    }
    this.countdownTimer = this.scheduler.setTimeout(() => this.tick(generation), this.tickMs);
  }

  private tick(generation: number): void {
    this.countdownTimer = null;
    if (generation !== this.generation || this.data.state !== 'countdown') return;
    try {
      const intent = this.data.intent!;
      // Un segundo por tick, sin atajos por el reloj de pared: tras una suspensión o un cambio de hora
      // la cuenta sigue donde iba y continúa visible y cancelable, en lugar de darse por vencida.
      intent.countdownRemainingSeconds = Math.max(0, intent.countdownRemainingSeconds - 1);
      intent.countdownEndsAt = new Date(this.now().getTime() + intent.countdownRemainingSeconds * 1000).toISOString();
      intent.updatedAt = this.nowIso();
      this.commit();
      if (generation !== this.generation || this.data.state !== 'countdown') return;
      if (intent.countdownRemainingSeconds <= 0) {
        void this.track(this.finish(generation));
        return;
      }
      this.countdownTimer = this.scheduler.setTimeout(() => this.tick(generation), this.tickMs);
    } catch (error) {
      this.handleInternalError(error);
    }
  }

  private async finish(generation: number): Promise<void> {
    if (generation !== this.generation || this.data.state !== 'countdown') return;
    // Comprobación final: el trabajo pudo cambiar durante la cuenta regresiva.
    const inventory = await this.collectSafely();
    if (generation !== this.generation || this.data.state !== 'countdown') return;
    this.data.inventory = inventory;
    const decision = this.decide(inventory);
    if (decision.kind === 'block') {
      this.block(decision.reason);
      return;
    }
    if (decision.kind === 'wait') {
      this.backToDraining(generation);
      return;
    }
    await this.execute(generation);
  }

  private async execute(generation: number): Promise<void> {
    if (generation !== this.generation || this.data.state !== 'countdown') return;
    if (this.data.executionCountForCurrentIntent > 0) return; // exactamente una vez por intención
    const intent = this.data.intent!;
    this.data.executionCountForCurrentIntent = 1;
    this.setState('executing');
    try {
      this.commit();
    } catch (error) {
      this.handleInternalError(error);
      return;
    }

    try {
      const receipt = await this.adapter.executeShutdown({
        intentId: intent.id,
        armSessionId: intent.armSessionId,
        mode: intent.mode,
        delaySeconds: 0,
        reason: intent.reason,
        requestedAt: this.nowIso(),
      });
      this.data.executionReceipt = receipt;
      this.setState('executed');
      // «Aceptado» no es «apagado» (§18.3: el modo normal maneja el resultado real). La admisión sigue
      // cerrada mientras el equipo se apaga; si ARCONTE sigue en marcha al vencer el plazo, no ocurrió.
      if (!this.disposed && generation === this.generation) {
        this.vetoTimer = this.scheduler.setTimeout(
          () => this.onShutdownDidNotHappen(generation),
          this.vetoGraceSeconds * 1000,
        );
      }
    } catch (error) {
      // Fallo del adaptador: estado coherente, admisión reabierta, sin reintento automático.
      this.data.failureReason = `El adaptador '${this.adapter.id}' falló: ${errorText(error).slice(0, 500)}`;
      this.data.admission = 'open';
      this.setState('failed');
    }
    try {
      this.commit();
    } catch {
      // Conservar evidencia y estado en memoria sin re-ejecutar el adaptador ni lanzar rechazo sin capturar.
    }
  }

  /**
   * El apagado se pidió y el equipo sigue encendido al vencer el plazo. En modo normal lo habitual es
   * que una aplicación lo vetara. No se reintenta ni se vuelve a pedir: queda `failed`, con la
   * admisión reabierta, y el usuario decide si arma otra vez.
   */
  private onShutdownDidNotHappen(generation: number): void {
    this.vetoTimer = null;
    if (generation !== this.generation || this.data.state !== 'executed') return;
    const forced = this.data.intent?.mode === 'forced';
    this.data.failureReason =
      `Windows aceptó la petición de apagado, pero el equipo no se apagó en ${this.vetoGraceSeconds} s. ` +
      (forced
        ? 'El apagado forzado no se completó. '
        : 'Es probable que una aplicación lo vetara (modo normal). ') +
      'ARCONTE no lo reintenta: revise qué lo impidió y arme de nuevo si aún lo desea.';
    this.data.admission = 'open';
    this.setState('failed');
    try {
      this.commit();
    } catch {
      // Mejor esfuerzo en memoria si el almacenamiento falló.
    }
  }

  private block(reason: string): void {
    this.clearTimers();
    this.data.blockedReason = reason.slice(0, 1000);
    this.data.admission = 'open';
    this.setState('blocked');
    this.commit();
  }

  private schedulePoll(generation: number): void {
    if (this.pollTimer !== null) this.scheduler.clearTimeout(this.pollTimer);
    this.pollTimer = this.scheduler.setTimeout(() => {
      this.pollTimer = null;
      if (generation === this.generation && this.data.state === 'draining') {
        void this.track(this.evaluate(generation));
      }
    }, this.drainPollMs);
  }

  private async collectSafely(): Promise<WorkInventorySnapshot> {
    try {
      const snapshot = await this.inventory.collect();
      if (!snapshot || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.uncertaintyReasons)) {
        throw new Error('inventario malformado');
      }
      return snapshot;
    } catch (error) {
      return {
        collectedAt: this.nowIso(),
        observability: 'uncertain',
        activeWorkCount: 0,
        unidentifiedWorkDetected: false,
        uncertaintyReasons: [`No se pudo obtener el inventario: ${errorText(error)}.`],
        items: [],
      };
    }
  }

  // ---- soporte ------------------------------------------------------------

  private handleInternalError(error: unknown): void {
    this.clearTimers();
    this.data.failureReason = `Error interno de coordinación: ${errorText(error).slice(0, 500)}`;
    this.data.admission = 'open';
    this.setState('failed');
    try {
      this.commit();
    } catch {
      // Mejor esfuerzo en memoria si el almacenamiento falló.
    }
  }

  private track(promise: Promise<void>): Promise<void> {
    const tracked = promise
      .catch((error) => this.handleInternalError(error))
      .finally(() => this.inFlight.delete(tracked));
    this.inFlight.add(tracked);
    return tracked;
  }

  private setState(next: ShutdownDrainState): void {
    this.data.state = next;
    if (this.data.intent) {
      this.data.intent.state = next;
      this.data.intent.updatedAt = this.nowIso();
    }
  }

  private clearTimers(): void {
    if (this.countdownTimer !== null) this.scheduler.clearTimeout(this.countdownTimer);
    if (this.pollTimer !== null) this.scheduler.clearTimeout(this.pollTimer);
    if (this.vetoTimer !== null) this.scheduler.clearTimeout(this.vetoTimer);
    this.countdownTimer = null;
    this.pollTimer = null;
    this.vetoTimer = null;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private defaultData(): PersistedDrainState {
    return {
      format: STATE_FORMAT,
      version: STATE_VERSION,
      adapterId: this.adapter.id,
      policy: this.policy,
      admission: 'open',
      state: 'disabled',
      intent: null,
      inventory: null,
      blockedReason: null,
      cancelReason: null,
      failureReason: null,
      executionReceipt: null,
      executionCountForCurrentIntent: 0,
      history: [],
      updatedAt: this.nowIso(),
    };
  }

  /**
   * Carga el estado guardado. Cualquier intención previa —armada, en cuenta regresiva o ya
   * terminada— se archiva como historial; el coordinador arranca desarmado y con admisión abierta.
   */
  private rehydrate(): PersistedDrainState {
    assertPlainDirectory(this.dataRoot);
    const fresh = this.defaultData();
    if (!existsSync(this.governanceDir) || !existsSync(this.statePath)) return fresh;
    assertPlainDirectory(this.governanceDir);
    assertPlainFile(this.statePath);

    let stored: Partial<PersistedDrainState>;
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.statePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('estado incompatible');
      stored = parsed as Partial<PersistedDrainState>;
      if (stored.format !== STATE_FORMAT || stored.version !== STATE_VERSION || !Array.isArray(stored.history)) throw new Error('formato incompatible');
      if (
        stored.intent !== undefined &&
        stored.intent !== null &&
        (typeof stored.intent !== 'object' ||
          Array.isArray(stored.intent) ||
          typeof stored.intent.id !== 'string' ||
          !stored.intent.id.trim())
      ) {
        throw new Error('intento guardado incompatible');
      }
    } catch (error) {
      try {
        renameSync(this.statePath, `${this.statePath}.corrupt-${randomUUID()}`);
      } catch {
        fresh.state = 'blocked';
        fresh.admission = 'closed';
        fresh.blockedReason = `Estado de apagado corrupto; no se pudo aislar: ${errorText(error)}`;
      }
      return fresh;
    }

    fresh.history = stored.history.filter(isHistoryRecord);
    const intent = stored.intent;
    if (intent && typeof intent === 'object' && typeof intent.id === 'string') {
      const previousState =
        typeof stored.state === 'string' && ALL_STATES.has(stored.state) ? stored.state : 'disabled';
      fresh.history.push({
        intentId: intent.id,
        armSessionId: typeof intent.armSessionId === 'string' ? intent.armSessionId : 'desconocida',
        mode: intent.mode === 'forced' ? 'forced' : 'normal',
        previousState,
        reason: typeof intent.reason === 'string' ? intent.reason : '',
        restoredAs: 'restored-as-history',
        recordedAt: this.nowIso(),
      });
      if (fresh.history.length > MAX_HISTORY) fresh.history = fresh.history.slice(-MAX_HISTORY);
      this.persist(fresh);
    }
    return fresh;
  }

  private persist(data: PersistedDrainState): void {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.governanceDir, { recursive: true });
    assertPlainDirectory(this.governanceDir);
    data.updatedAt = this.nowIso();
    writeProjectState(this.statePath, data);
  }

  private commit(): void {
    this.persist(this.data);
    if (this.listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Un oyente defectuoso no debe alterar la máquina de estados.
      }
    }
  }
}
