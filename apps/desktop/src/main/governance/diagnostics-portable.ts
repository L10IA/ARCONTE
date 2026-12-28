import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
import type { DiagnosticsPortableService } from '../../../../../packages/core/src/diagnostics-portable-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createDiagnosticsPortableHandler } from './diagnostics-portable-handler.ts';

const { ipcMain } = electron;

export { createDiagnosticsPortableHandler };

export function registerDiagnosticsPortable(
  assertSender: AssertSender,
  diagnosticsPortable: DiagnosticsPortableService,
  ipc: Pick<IpcMain, 'handle'> = ipcMain,
): void {
  const handle = createDiagnosticsPortableHandler(diagnosticsPortable);
  handleDesktopIpc(ipc, desktopChannels.diagnosticsPortable, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input);
  });
}
