import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import type { DesktopRestoreGate } from '../../../../../packages/core/src/continuity-backup-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  maskSnapshotStatePath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const CONTINUITY_METHODS = new Set([
  'getSnapshot',
  'createBackup',
  'verifyBackup',
  'restoreBackup',
]);

export function registerContinuity(assertSender: AssertSender, restore: DesktopRestoreGate): void {
  const continuity = restore.service;
  handleDesktopIpc(ipcMain, desktopChannels.continuity, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !CONTINUITY_METHODS.has(method)) {
        throw new Error(`Operación de continuidad desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath({ ...await continuity.getSnapshot(), lastRestore: continuity.lastRestoreReceipt() });
        case 'createBackup':
          return maskSnapshotStatePath(
            await continuity.createBackup(
              input && typeof input === 'object' && !Array.isArray(input)
                ? (input as { label?: string })
                : undefined,
            ),
          );
        case 'verifyBackup': {
          const backupId =
            input && typeof input === 'object' && !Array.isArray(input)
              ? String((input as { backupId?: unknown }).backupId ?? '')
              : String(input ?? '');
          return await continuity.verifyBackup(backupId);
        }
        case 'restoreBackup': {
          const backupId =
            input && typeof input === 'object' && !Array.isArray(input)
              ? String((input as { backupId?: unknown }).backupId ?? '')
              : String(input ?? '');
          return await restore.schedule(backupId);
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de continuidad.');
    }
  });
}
