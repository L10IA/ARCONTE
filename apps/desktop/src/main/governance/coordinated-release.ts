import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
const { ipcMain } = electron;
import type { CoordinatedReleaseService } from '../../../../../packages/core/src/coordinated-release-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createCoordinatedReleaseHandler } from './coordinated-release-handler.ts';
export { createCoordinatedReleaseHandler };
export function registerCoordinatedRelease(assertSender: AssertSender, service: CoordinatedReleaseService, resolveProjectRoot: (projectId: string) => string | null, ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const handle = createCoordinatedReleaseHandler(service, resolveProjectRoot);
  handleDesktopIpc(ipc, desktopChannels.coordinatedRelease, assertSender, async (event, method: unknown, input: unknown) => { return handle(method, input); });
}
