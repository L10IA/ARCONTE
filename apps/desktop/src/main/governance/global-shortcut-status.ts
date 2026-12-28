import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import type { GlobalShortcutStatus } from '../../../../../packages/contracts/src/diagnostics-portable.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';

export function registerGlobalShortcutStatus(
  assertSender: AssertSender,
  resolveShortcutStatus: () => GlobalShortcutStatus | Promise<GlobalShortcutStatus>,
): void {
  handleDesktopIpc(ipcMain, desktopChannels.globalShortcutStatus, assertSender, async () => {
    return await resolveShortcutStatus();
  });
}
