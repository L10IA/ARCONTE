import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
const { ipcMain } = electron;
import type { SideChatService } from '../../../../../packages/core/src/side-chat-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createSideChatHandler } from './side-chat-handler.ts';

export { createSideChatHandler };

export function registerSideChat(
  assertSender: AssertSender,
  sideChat: SideChatService,
  ipc: Pick<IpcMain, 'handle'> = ipcMain,
): void {
  const handle = createSideChatHandler(sideChat);
  handleDesktopIpc(ipc, desktopChannels.sideChat, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input);
  });
}
