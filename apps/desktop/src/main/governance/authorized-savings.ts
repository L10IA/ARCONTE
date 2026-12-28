import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
import type { AuthorizedSavingsApi } from '../../../../../packages/contracts/src/authorized-savings.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { createAuthorizedSavingsHandler } from './authorized-savings-handler.ts';
import type { AssertSender } from './ipc-input.ts';

const { ipcMain } = electron;

export { createAuthorizedSavingsHandler };

export function registerAuthorizedSavings(
  assertSender: AssertSender,
  service: AuthorizedSavingsApi,
  getKnownProjectIds: () => string[],
  ipc: Pick<typeof ipcMain, 'handle'> = ipcMain,
): void {
  const handle = createAuthorizedSavingsHandler(service, getKnownProjectIds);
  handleDesktopIpc(ipc, desktopChannels.authorizedSavings, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input);
  });
}
