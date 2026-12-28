import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
import type { PowerAndAlertsService } from '../../../../../packages/core/src/power-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { ShutdownConfirmationRequest } from '../desktop-shutdown-collectors.ts';
import type { AssertSender } from './ipc-input.ts';
import { assertLabSimulatorEnabled, PACKAGED_POWER_SIMULATOR_ERROR } from './lab-mode.ts';
import { createPowerIpcHandler } from './power-handler.ts';

const { app: electronApp, ipcMain } = electron;
const app: { isPackaged: boolean } = electronApp ?? { isPackaged: true };

export { createPowerIpcHandler };

export function registerPower(
  assertSender: AssertSender,
  power: PowerAndAlertsService,
  ipc: Pick<IpcMain, 'handle'> = ipcMain,
  confirmArm: (request: ShutdownConfirmationRequest) => Promise<boolean> = async () => false,
): void {
  const handle = createPowerIpcHandler(power, {
    assertLegacyAllowed: () => assertLabSimulatorEnabled(app.isPackaged, PACKAGED_POWER_SIMULATOR_ERROR),
    confirmArm,
  });
  handleDesktopIpc(ipc, desktopChannels.power, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input);
  });
}
