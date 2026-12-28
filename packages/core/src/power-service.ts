import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  alertChannels,
  powerAdapters,
  PowerServiceError,
  type AdvanceShutdownInput,
  type AlertChannel,
  type ArmShutdownInput,
  type CancelShutdownInput,
  type PowerAdapterId,
  type PowerAndAlertsApi,
  type PowerAndAlertsSnapshot,
  type PowerAuditEntry,
  type SendVerifiedAlertInput,
  type SendVerifiedAlertResult,
  type ShutdownIntent,
  type ShutdownState,
  type VerifiedAlertReceipt,
} from '../../contracts/src/power.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import type {
  AdmissionKind,
  ArmDrainShutdownInput,
  AuthenticatedQueueEvent,
  CancelDrainShutdownInput,
  EnqueueEventInput,
  ShutdownDrainSnapshot,
} from '../../contracts/src/power-e9.ts';
import type { AuthenticatedEventQueue } from './authenticated-event-queue.ts';
import type { ShutdownCoordinator } from './shutdown-coordinator.ts';

const STATE_FORMAT = 'arconte-power-and-alerts' as const;
const VALID_ADAPTERS = new Set<string>(powerAdapters);
const VALID_ALERT_CHANNELS = new Set<string>(alertChannels);
const ADVANCEABLE_STATES = new Set<ShutdownState>(['armed', 'draining', 'finalizing', 'countdown']);
const CANCELLABLE_STATES = new Set<ShutdownState>(['armed', 'draining', 'finalizing', 'countdown', 'blocked']);
const MAX_AUDIT_ENTRIES = 200;
const MAX_ALERTS_STORED = 200;

interface PersistedPowerState {
  format: typeof STATE_FORMAT;
  version: 1;
  adapter: PowerAdapterId;
  intent: ShutdownIntent | null;
  activeWorkCount: number;
  countdownSeconds: number | null;
  reason: string | null;
  blockedReason: string | null;
  cancelReason: string | null;
  simulatedCommand: string | null;
  updatedAt: string;
  alerts: VerifiedAlertReceipt[];
  auditLog: PowerAuditEntry[];
}

export interface PowerAndAlertsServiceOptions {
  adapter?: PowerAdapterId;
  now?: () => Date;
  /**
   * E9-2: coordinador de apagado con drenaje real. Opcional: sin él, el servicio conserva el
   * comportamiento heredado (máquina simulada `simulated-safe`) y la admisión siempre está abierta.
   */
  drainCoordinator?: ShutdownCoordinator;
  /**
   * E9-6: cola de eventos autenticada opcional para encolar eventos reales en estado `accessible`.
   */
  eventQueue?: AuthenticatedEventQueue;
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function requireNonEmptyText(value: unknown, maxLength: number, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new PowerServiceError('invalid-input', `El campo ${fieldName} es obligatorio.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new PowerServiceError(
      'invalid-input',
      `El campo ${fieldName} debe tener entre 1 y ${maxLength} caracteres.`,
    );
  }
  return trimmed;
}

function requireNonNegativeInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new PowerServiceError('invalid-input', `El campo ${fieldName} debe ser un entero mayor o igual a 0.`);
  }
  return value;
}

export class PowerAndAlertsService implements PowerAndAlertsApi {
  readonly dataRoot: string;
  readonly governanceDir: string;
  readonly statePath: string;
  readonly adapter: PowerAdapterId;
  private readonly options: PowerAndAlertsServiceOptions;

  constructor(dataRoot: string, options: PowerAndAlertsServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new PowerServiceError('invalid-input', 'PowerAndAlertsService requiere una ruta dataRoot absoluta.');
    }
    const requestedAdapter = options.adapter ?? 'simulated-safe';
    if (!VALID_ADAPTERS.has(requestedAdapter)) {
      throw new PowerServiceError(
        'unsafe-adapter',
        `Adaptador de energía no permitido (${String(requestedAdapter)}). Solo se autoriza 'simulated-safe' (sin shutdown.exe real).`,
      );
    }
    this.dataRoot = resolve(dataRoot);
    this.governanceDir = join(this.dataRoot, 'governance');
    this.statePath = join(this.governanceDir, 'power-and-alerts-v1.json');
    this.adapter = requestedAdapter;
    this.options = options;
  }

  private nowIso(): string {
    return (this.options.now ? this.options.now() : new Date()).toISOString();
  }

  private defaultState(): PersistedPowerState {
    return {
      format: STATE_FORMAT,
      version: 1,
      adapter: this.adapter,
      intent: null,
      activeWorkCount: 0,
      countdownSeconds: null,
      reason: null,
      blockedReason: null,
      cancelReason: null,
      simulatedCommand: null,
      updatedAt: this.nowIso(),
      alerts: [],
      auditLog: [],
    };
  }

  private loadState(): PersistedPowerState {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.governanceDir)) {
      return this.defaultState();
    }
    assertPlainDirectory(this.governanceDir);
    if (!existsSync(this.statePath)) {
      return this.defaultState();
    }
    assertPlainFile(this.statePath);

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
    } catch (error) {
      throw new PowerServiceError(
        'incompatible-store',
        `Estado de energía y avisos ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new PowerServiceError('incompatible-store', 'Estado de energía y avisos incompatible.');
    }
    const candidate = parsed as Partial<PersistedPowerState>;
    if (
      candidate.format !== STATE_FORMAT ||
      candidate.version !== 1 ||
      !Array.isArray(candidate.alerts) ||
      !Array.isArray(candidate.auditLog)
    ) {
      throw new PowerServiceError('incompatible-store', 'Formato de estado de energía y avisos incompatible.');
    }

    if (
      candidate.intent !== undefined &&
      candidate.intent !== null &&
      (typeof candidate.intent !== 'object' ||
        Array.isArray(candidate.intent) ||
        candidate.intent.schemaVersion !== 1 ||
        typeof candidate.intent.id !== 'string' ||
        typeof candidate.intent.state !== 'string')
    ) {
      throw new PowerServiceError('incompatible-store', 'ShutdownIntent guardado incompatible.');
    }

    return {
      format: STATE_FORMAT,
      version: 1,
      adapter: this.adapter,
      intent: candidate.intent ?? null,
      activeWorkCount: typeof candidate.activeWorkCount === 'number' ? candidate.activeWorkCount : 0,
      countdownSeconds: typeof candidate.countdownSeconds === 'number' ? candidate.countdownSeconds : null,
      reason: typeof candidate.reason === 'string' ? candidate.reason : null,
      blockedReason: typeof candidate.blockedReason === 'string' ? candidate.blockedReason : null,
      cancelReason: typeof candidate.cancelReason === 'string' ? candidate.cancelReason : null,
      simulatedCommand: typeof candidate.simulatedCommand === 'string' ? candidate.simulatedCommand : null,
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : this.nowIso(),
      alerts: candidate.alerts,
      auditLog: candidate.auditLog,
    };
  }

  private appendAudit(state: PersistedPowerState, action: string, detail: string): void {
    state.auditLog.push({
      id: `pwraud-${Date.now()}-${randomBytes(3).toString('hex')}`,
      at: this.nowIso(),
      action,
      detail,
    });
    if (state.auditLog.length > MAX_AUDIT_ENTRIES) {
      state.auditLog = state.auditLog.slice(state.auditLog.length - MAX_AUDIT_ENTRIES);
    }
  }

  private toSnapshot(state: PersistedPowerState): PowerAndAlertsSnapshot {
    return {
      schemaVersion: 1,
      statePath: this.statePath,
      adapter: this.adapter,
      realExecutionBlocked: true,
      state: state.intent?.state ?? 'disabled',
      intent: state.intent ? { ...state.intent } : null,
      activeWorkCount: state.activeWorkCount,
      countdownSeconds: state.countdownSeconds,
      reason: state.reason,
      blockedReason: state.blockedReason,
      cancelReason: state.cancelReason,
      simulatedCommand: state.simulatedCommand,
      updatedAt: state.updatedAt,
      alerts: [...state.alerts],
      auditLog: [...state.auditLog],
    };
  }

  private saveState(state: PersistedPowerState): PowerAndAlertsSnapshot {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.governanceDir, { recursive: true });
    assertPlainDirectory(this.governanceDir);
    if (state.alerts.length > MAX_ALERTS_STORED) {
      state.alerts = state.alerts.slice(state.alerts.length - MAX_ALERTS_STORED);
    }
    state.updatedAt = this.nowIso();
    writeProjectState(this.statePath, state);
    return this.toSnapshot(state);
  }

  async getSnapshot(): Promise<PowerAndAlertsSnapshot> {
    return this.toSnapshot(this.loadState());
  }

  // ---- E9-2 · drenaje real (delegado al coordinador, si está configurado) ----

  getDrainCoordinator(): ShutdownCoordinator | null {
    return this.options.drainCoordinator ?? null;
  }

  getEventQueue(): AuthenticatedEventQueue | null {
    return this.options.eventQueue ?? null;
  }

  enqueueEvent(input: EnqueueEventInput): AuthenticatedQueueEvent {
    if (!this.options.eventQueue) {
      throw new PowerServiceError('invalid-transition', 'No hay cola de eventos autenticada configurada.');
    }
    return this.options.eventQueue.enqueue(input);
  }

  /** Marca resuelto un bloqueo de la cola: deja de figurar entre las tareas bloqueadas. */
  resolveBlockedEvent(id: string): AuthenticatedQueueEvent {
    if (!this.options.eventQueue) {
      throw new PowerServiceError('invalid-transition', 'No hay cola de eventos autenticada configurada.');
    }
    return this.options.eventQueue.resolveBlocked(id);
  }

  /**
   * ¿Se admite hoy trabajo de esa clase? La clase es obligatoria. Mientras se drena se admiten
   * descendientes y trabajo del usuario, y se suspende lo programado; desde `finalizing` no se
   * admite nada. Para rechazar con el motivo, usa `assertAdmission` o `admit` del coordinador.
   */
  isAdmissionOpen(kind: AdmissionKind): boolean {
    return this.options.drainCoordinator ? this.options.drainCoordinator.isAdmissionOpen(kind) : true;
  }

  async getDrainSnapshot(): Promise<ShutdownDrainSnapshot> {
    return this.requireCoordinator().getSnapshot();
  }

  assertNoDrainShutdownInProgress(): void {
    this.requireCoordinator().assertNoShutdownInProgress();
  }

  async armDrainShutdown(input: ArmDrainShutdownInput): Promise<ShutdownDrainSnapshot> {
    return this.requireCoordinator().arm(input);
  }

  async refreshDrainShutdown(): Promise<ShutdownDrainSnapshot> {
    return this.requireCoordinator().refresh();
  }

  async cancelDrainShutdown(input?: CancelDrainShutdownInput | string): Promise<ShutdownDrainSnapshot> {
    return this.requireCoordinator().cancel(input);
  }

  private requireCoordinator(): ShutdownCoordinator {
    if (!this.options.drainCoordinator) {
      throw new PowerServiceError('invalid-transition', 'No hay coordinador de apagado con drenaje configurado.');
    }
    return this.options.drainCoordinator;
  }

  async armShutdown(input: ArmShutdownInput): Promise<PowerAndAlertsSnapshot> {
    if (input.mode !== 'normal' && input.mode !== 'forced') {
      throw new PowerServiceError('invalid-input', `Modo de apagado inválido: ${String(input.mode)}.`);
    }
    const reason = requireNonEmptyText(input.reason, 500, 'reason');
    const activeWorkCount = requireNonNegativeInt(input.activeWorkCount, 'activeWorkCount');
    const countdownSeconds =
      input.countdownSeconds === undefined ? 30 : requireNonNegativeInt(input.countdownSeconds, 'countdownSeconds');
    if (countdownSeconds > 3600) {
      throw new PowerServiceError('invalid-input', 'countdownSeconds no puede superar 3600 segundos.');
    }

    const state = this.loadState();
    const initialState: ShutdownState = activeWorkCount > 0 ? 'draining' : 'armed';
    const intent: ShutdownIntent = {
      schemaVersion: 1,
      id: `pwr-${Date.now()}-${randomBytes(3).toString('hex')}`,
      scope: 'all-observed-work',
      mode: input.mode,
      state: initialState,
      armSessionId: randomUUID(),
    };

    state.intent = intent;
    state.activeWorkCount = activeWorkCount;
    state.countdownSeconds = countdownSeconds;
    state.reason = reason;
    state.blockedReason = null;
    state.cancelReason = null;
    state.simulatedCommand = null;

    this.appendAudit(
      state,
      'shutdown:arm',
      `Apagado armado en modo '${input.mode}' -> estado '${initialState}' (trabajos activos=${activeWorkCount}, cuenta=${countdownSeconds}s, adaptador=${this.adapter}).`,
    );
    return this.saveState(state);
  }

  async advanceShutdown(input: AdvanceShutdownInput): Promise<PowerAndAlertsSnapshot> {
    const activeWorkCount = requireNonNegativeInt(input.activeWorkCount, 'activeWorkCount');
    const blockedReason =
      typeof input.blockedReason === 'string' && input.blockedReason.trim().length > 0
        ? input.blockedReason.trim().slice(0, 500)
        : null;

    const state = this.loadState();
    if (!state.intent || !ADVANCEABLE_STATES.has(state.intent.state)) {
      const current = state.intent?.state ?? 'disabled';
      throw new PowerServiceError(
        'invalid-transition',
        `No es posible avanzar el apagado desde el estado '${current}'.`,
      );
    }

    const previousState = state.intent.state;
    let nextState: ShutdownState;

    if (blockedReason) {
      nextState = 'blocked';
      state.blockedReason = blockedReason;
    } else if (activeWorkCount > 0) {
      nextState = 'draining';
      state.blockedReason = null;
    } else {
      state.blockedReason = null;
      switch (previousState) {
        case 'armed':
        case 'draining':
          nextState = 'finalizing';
          break;
        case 'finalizing':
          nextState = 'countdown';
          break;
        case 'countdown':
          nextState = 'executing';
          break;
        default:
          throw new PowerServiceError(
            'invalid-transition',
            `Transición de apagado no soportada desde '${previousState}'.`,
          );
      }
    }

    state.activeWorkCount = activeWorkCount;
    state.intent = {
      ...state.intent,
      state: nextState,
    };

    if (nextState === 'executing') {
      const flag = state.intent.mode === 'forced' ? ' /f' : '';
      const delay = state.countdownSeconds ?? 30;
      // Seguridad estricta: jamás se invoca shutdown.exe real; solo se registra la simulación verificable.
      state.simulatedCommand = `shutdown.exe /s${flag} /t ${delay} [SIMULATED-SAFE: NO EXECUTED]`;
    }

    this.appendAudit(
      state,
      'shutdown:advance',
      `Transición ${previousState} -> ${nextState} (activeWorkCount=${activeWorkCount}${blockedReason ? `, blockedReason=${blockedReason}` : ''}).`,
    );
    return this.saveState(state);
  }

  async cancelShutdown(input?: CancelShutdownInput | string): Promise<PowerAndAlertsSnapshot> {
    const rawReason = typeof input === 'string' ? input : input?.reason;
    const cancelReason =
      typeof rawReason === 'string' && rawReason.trim().length > 0
        ? rawReason.trim().slice(0, 500)
        : 'Cancelado explícitamente por el usuario.';

    const state = this.loadState();
    if (!state.intent || !CANCELLABLE_STATES.has(state.intent.state)) {
      const current = state.intent?.state ?? 'disabled';
      throw new PowerServiceError(
        'invalid-transition',
        `No existe una secuencia de apagado cancelable en estado '${current}'.`,
      );
    }

    const previousState = state.intent.state;
    state.intent = {
      ...state.intent,
      state: 'cancelled',
    };
    state.cancelReason = cancelReason;
    this.appendAudit(state, 'shutdown:cancel', `Apagado cancelado desde '${previousState}': ${cancelReason}`);
    return this.saveState(state);
  }

  async sendVerifiedAlert(input: SendVerifiedAlertInput): Promise<SendVerifiedAlertResult> {
    if (!VALID_ALERT_CHANNELS.has(input.channel)) {
      throw new PowerServiceError('invalid-input', `Canal de aviso inválido: ${String(input.channel)}.`);
    }
    const channel: AlertChannel = input.channel;
    const projectId = requireNonEmptyText(input.projectId, 200, 'projectId');
    const title = requireNonEmptyText(input.title, 200, 'title');
    const message = requireNonEmptyText(input.message, 4000, 'message');
    const provenance = requireNonEmptyText(input.provenance, 500, 'provenance');

    const canonicalPayload = JSON.stringify({
      channel,
      projectId,
      title,
      message,
      provenance,
    });
    const payloadSha256 = sha256Text(canonicalPayload);
    const timestamp = this.nowIso();

    const receipt: VerifiedAlertReceipt = {
      id: `alert-${Date.now()}-${randomBytes(3).toString('hex')}`,
      channel,
      projectId,
      title,
      message,
      provenance,
      payloadSha256,
      timestamp,
      status: 'delivered-simulated',
      adapter: this.adapter,
      simulated: true,
    };

    const state = this.loadState();
    state.alerts.push(receipt);
    this.appendAudit(
      state,
      'alert:send',
      `Aviso '${channel}' para proyecto '${projectId}' (${receipt.status}, sha256=${payloadSha256.slice(0, 12)}..., procedencia=${provenance}).`,
    );
    const snapshot = this.saveState(state);
    return { receipt, snapshot };
  }
}
