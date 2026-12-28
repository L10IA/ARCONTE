import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
import type { ForgeAcquisitionService } from '../../../../../packages/core/src/forge-acquisition-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { createForgeAcquisitionHandler } from './forge-acquisition-handler.ts';
import type { AssertSender } from './ipc-input.ts';

const { ipcMain } = electron;

export { createForgeAcquisitionHandler };

export function registerForgeAcquisition(
  assertSender: AssertSender,
  service: Pick<ForgeAcquisitionService, 'getSnapshot' | 'startAcquisition'>,
  ipc: Pick<IpcMain, 'handle'> = ipcMain,
): void {
  const handle = createForgeAcquisitionHandler(service);
  handleDesktopIpc(ipc, desktopChannels.forgeAcquisition, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input);
  });
}
