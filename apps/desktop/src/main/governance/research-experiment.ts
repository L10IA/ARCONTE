import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
import type { ResearchExperimentApi } from '../../../../../packages/contracts/src/research-experiment.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createResearchExperimentHandler } from './research-experiment-handler.ts';

const { ipcMain } = electron;
export { createResearchExperimentHandler };
export function registerResearchExperiment(assertSender: AssertSender, service: ResearchExperimentApi, getKnownProjectIds: () => string[], ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const handle = createResearchExperimentHandler(service, getKnownProjectIds);
  handleDesktopIpc(ipc, desktopChannels.researchExperiment, assertSender, async (event, method: unknown, input: unknown) => { return handle(method, input); });
}
