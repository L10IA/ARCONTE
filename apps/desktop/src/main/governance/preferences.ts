import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain, shell } from 'electron';
import type { OpenDataRootResult, UpdateUserPreferencesInput } from '../../../../../packages/contracts/src/preferences.ts';
import type { PreferencesService } from '../../../../../packages/core/src/preferences-service.ts';
import { assertNoSymlinkSegments, isLocalAbsolutePath } from '../../../../../packages/core/src/security-primitives.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const PREFERENCES_METHODS = new Set(['get', 'update', 'openDataRoot', 'restart']);

export function registerPreferences(
  assertSender: AssertSender,
  preferences: PreferencesService,
  dataRoot: string,
  restart: () => boolean = () => false,
): void {
  handleDesktopIpc(ipcMain, desktopChannels.preferences, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !PREFERENCES_METHODS.has(method)) {
        throw new Error(`Operación de preferencias desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'get':
          return await preferences.get();
        case 'update':
          return await preferences.update(asRecord(input) as unknown as UpdateUserPreferencesInput);
        case 'restart':
          return restart();
        case 'openDataRoot': {
          if (!isLocalAbsolutePath(dataRoot)) {
            throw new Error('La carpeta de datos locales no es una ruta absoluta válida.');
          }
          assertNoSymlinkSegments(dataRoot);
          const err = await shell.openPath(dataRoot);
          const result: OpenDataRootResult = err
            ? { opened: false, path: dataRoot, detail: err }
            : { opened: true, path: dataRoot };
          return result;
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de preferencias.');
    }
  });
}
