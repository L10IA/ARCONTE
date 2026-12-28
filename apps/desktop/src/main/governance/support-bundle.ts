import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
import type { SupportBundleService } from '../../../../../packages/core/src/support-bundle-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import {
  attachDesktopGlobalErrorHooks,
  createSupportBundleHandler,
  type GlobalErrorHookTarget,
} from './support-bundle-handler.ts';

const { ipcMain } = electron;

export { attachDesktopGlobalErrorHooks, createSupportBundleHandler, type GlobalErrorHookTarget };

export function registerSupportBundle(
  assertSender: AssertSender,
  supportBundle: SupportBundleService,
  ipc: Pick<IpcMain, 'handle'> = ipcMain,
): void {
  const handle = createSupportBundleHandler(supportBundle);
  handleDesktopIpc(ipc, desktopChannels.supportBundle, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input);
  });
}
