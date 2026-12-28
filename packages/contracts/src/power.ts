import type {
  ArmDrainShutdownInput,
  CancelDrainShutdownInput,
  ShutdownDrainSnapshot,
} from './power-e9.ts';

export type ShutdownState =
  | 'disabled' | 'armed' | 'draining' | 'finalizing' | 'countdown'
  | 'executing' | 'cancelled' | 'blocked' | 'failed';

export interface ShutdownIntent {
  schemaVersion: 1;
  id: string;
  scope: 'all-observed-work';
  mode: 'normal' | 'forced';
  state: ShutdownState;
  armSessionId: string;
}

export const powerAdapters = ['simulated-safe'] as const;
export type PowerAdapterId = typeof powerAdapters[number];

export const alertChannels = ['local-tray', 'muse-verified'] as const;
export type AlertChannel = typeof alertChannels[number];

export type AlertDeliveryStatus = 'delivered-simulated';

export interface ArmShutdownInput {
  mode: 'normal' | 'forced';
  reason: string;
  countdownSeconds?: number;
  activeWorkCount: number;
}

export interface AdvanceShutdownInput {
  activeWorkCount: number;
  blockedReason?: string;
}

export interface CancelShutdownInput {
  reason?: string;
}

export interface SendVerifiedAlertInput {
  channel: AlertChannel;
  projectId: string;
  title: string;
  message: string;
  provenance: string;
}

export interface VerifiedAlertReceipt {
  id: string;
  channel: AlertChannel;
  projectId: string;
  title: string;
  message: string;
  provenance: string;
  payloadSha256: string;
  timestamp: string;
  status: AlertDeliveryStatus;
  adapter: PowerAdapterId;
  simulated: true;
}

export interface SendVerifiedAlertResult {
  receipt: VerifiedAlertReceipt;
  snapshot: PowerAndAlertsSnapshot;
}

export interface PowerAuditEntry {
  id: string;
  at: string;
  action: string;
  detail: string;
}

export interface PowerAndAlertsSnapshot {
  schemaVersion: 1;
  statePath: string;
  adapter: PowerAdapterId;
  realExecutionBlocked: true;
  state: ShutdownState;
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

export type ArmDrainShutdownUserInput = Omit<ArmDrainShutdownInput, 'initiator'>;

export interface PowerAndAlertsApi {
  getSnapshot(): Promise<PowerAndAlertsSnapshot>;
  armShutdown(input: ArmShutdownInput): Promise<PowerAndAlertsSnapshot>;
  advanceShutdown(input: AdvanceShutdownInput): Promise<PowerAndAlertsSnapshot>;
  cancelShutdown(input?: CancelShutdownInput | string): Promise<PowerAndAlertsSnapshot>;
  sendVerifiedAlert(input: SendVerifiedAlertInput): Promise<SendVerifiedAlertResult>;
  getDrainSnapshot(): Promise<ShutdownDrainSnapshot>;
  armDrainShutdown(input: ArmDrainShutdownUserInput): Promise<ShutdownDrainSnapshot>;
  refreshDrainShutdown(): Promise<ShutdownDrainSnapshot>;
  cancelDrainShutdown(input?: CancelDrainShutdownInput | string): Promise<ShutdownDrainSnapshot>;
}

export type PowerServiceErrorCode =
  | 'invalid-input'
  | 'invalid-transition'
  | 'unsafe-adapter'
  | 'incompatible-store';

export class PowerServiceError extends Error {
  readonly code: PowerServiceErrorCode;
  constructor(code: PowerServiceErrorCode, message: string) {
    super(message);
    this.name = 'PowerServiceError';
    this.code = code;
  }
}
