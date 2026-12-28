import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
import type { ForgeObservationInputs, ForgeSuggestionsApi } from '../../../../../packages/contracts/src/forge-suggestions.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createForgeSuggestionsHandler } from './forge-suggestions-handler.ts';
const { ipcMain } = electron;
export { createForgeSuggestionsHandler };
export { createGovernanceForgeSuggestionsCollector } from './forge-suggestions-collector.ts';
export function registerForgeSuggestions(assertSender: AssertSender, service: ForgeSuggestionsApi, getKnownProjectIds: () => string[], collectInputs: (ids: string[]) => Promise<ForgeObservationInputs>, ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const handle = createForgeSuggestionsHandler(service, getKnownProjectIds, collectInputs);
  handleDesktopIpc(ipc, desktopChannels.forgeSuggestions, assertSender, async (event, method: unknown, input: unknown) => { return handle(method, input); });
}
