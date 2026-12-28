import type {
  AdvanceShutdownInput,
  ArmShutdownInput,
  CancelShutdownInput,
  SendVerifiedAlertInput,
} from '../../../../../packages/contracts/src/power.ts';
import {
  DEFAULT_SHUTDOWN_COUNTDOWN_SECONDS,
  PowerE9Error,
  type ArmDrainShutdownInput,
  type CancelDrainShutdownInput,
} from '../../../../../packages/contracts/src/power-e9.ts';
import type { PowerAndAlertsService } from '../../../../../packages/core/src/power-service.ts';
import type { ShutdownConfirmationRequest } from '../desktop-shutdown-collectors.ts';
import {
  checkedIpcRecord,
  maskSnapshotStatePath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const onInvalidInput = (msg: string) => new PowerE9Error('invalid-input', msg);

function checkedRecord(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  return checkedIpcRecord(value, allowed, { onError: onInvalidInput });
}

const LEGACY_POWER_METHODS = new Set([
  'getSnapshot',
  'armShutdown',
  'advanceShutdown',
  'cancelShutdown',
  'sendVerifiedAlert',
]);

const DRAIN_POWER_METHODS = new Set([
  'getDrainSnapshot',
  'armDrainShutdown',
  'refreshDrainShutdown',
  'cancelDrainShutdown',
]);

function normalizeCancelReason(input: unknown): CancelShutdownInput | CancelDrainShutdownInput | undefined {
  if (typeof input === 'string') return { reason: input };
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return checkedRecord(input, ['reason']) as CancelDrainShutdownInput;
  }
  return undefined;
}

/**
 * Construye el despachador IPC de energía separando el drenaje real (E9-4, siempre activo
 * con initiator forzado a 'user' en servidor) de los simuladores de laboratorio heredados.
 *
 * `confirmArm` pregunta con un diálogo nativo: la ventana web puede pedir el apagado, pero no concederlo.
 */
export function createPowerIpcHandler(
  power: PowerAndAlertsService,
  options: {
    assertLegacyAllowed: () => void;
    confirmArm: (request: ShutdownConfirmationRequest) => Promise<boolean>;
  },
): (method: unknown, input: unknown) => Promise<unknown> {
  let confirming = false;

  async function requireArmConfirmation(record: Record<string, unknown>): Promise<void> {
    if (confirming) {
      throw new PowerE9Error('invalid-transition', 'Ya hay una confirmación de apagado abierta.');
    }
    confirming = true;
    try {
      const accepted = await options.confirmArm({
        mode: record.mode === 'forced' ? 'forced' : 'normal',
        countdownSeconds: typeof record.countdownSeconds === 'number' ? record.countdownSeconds : DEFAULT_SHUTDOWN_COUNTDOWN_SECONDS,
      });
      if (accepted !== true) {
        throw new PowerE9Error('power-control-denied', 'No confirmaste el apagado, así que no se armó.');
      }
    } finally {
      confirming = false;
    }
  }

  return async (method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string') {
        throw new Error(`Operación de energía y avisos desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input, [], { onError: onInvalidInput });
      if (DRAIN_POWER_METHODS.has(method)) {
        switch (method) {
          case 'getDrainSnapshot':
            return maskSnapshotStatePath(await power.getDrainSnapshot());
          case 'armDrainShutdown': {
            const record = checkedRecord(input, ['initiator', 'mode', 'reason', 'policy', 'countdownSeconds', 'acknowledgeForced']);
            if (record.mode === 'forced' && record.acknowledgeForced !== true) {
              throw new PowerE9Error('invalid-input', 'El modo forzado requiere confirmación explícita.');
            }
            // Antes del diálogo, que es modal: con una cuenta regresiva en marcha taparía «Cancelar».
            power.assertNoDrainShutdownInProgress();
            await requireArmConfirmation(record);
            const safeInput = {
              ...record,
              initiator: 'user',
            } as unknown as ArmDrainShutdownInput;
            return maskSnapshotStatePath(await power.armDrainShutdown(safeInput));
          }
          case 'refreshDrainShutdown':
            return maskSnapshotStatePath(await power.refreshDrainShutdown());
          case 'cancelDrainShutdown':
            return maskSnapshotStatePath(await power.cancelDrainShutdown(normalizeCancelReason(input)));
        }
      }
      if (!LEGACY_POWER_METHODS.has(method)) {
        throw new Error(`Operación de energía y avisos desconocida: ${String(method)}`);
      }
      options.assertLegacyAllowed();
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await power.getSnapshot());
        case 'armShutdown':
          return await power.armShutdown(checkedRecord(input, ['mode', 'reason', 'countdownSeconds', 'activeWorkCount']) as unknown as ArmShutdownInput);
        case 'advanceShutdown':
          return await power.advanceShutdown(checkedRecord(input, ['activeWorkCount', 'blockedReason']) as unknown as AdvanceShutdownInput);
        case 'cancelShutdown':
          return await power.cancelShutdown(normalizeCancelReason(input));
        case 'sendVerifiedAlert':
          return await power.sendVerifiedAlert(checkedRecord(input, ['channel', 'projectId', 'title', 'message', 'provenance']) as unknown as SendVerifiedAlertInput);
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de energía y avisos.');
    }
  };
}
