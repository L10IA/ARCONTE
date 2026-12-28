import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
const { ipcMain } = electron;
import type { ArtifactRegistryService } from '../../../../../packages/core/src/artifact-registry-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createArtifactRegistryHandler } from './artifact-registry-handler.ts';
export { createArtifactRegistryHandler };
export function registerArtifactRegistry(assertSender: AssertSender, service: ArtifactRegistryService, resolveProjectRoot: (projectId: string) => string | null, ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const handle = createArtifactRegistryHandler(service, resolveProjectRoot);
  handleDesktopIpc(ipc, desktopChannels.artifactRegistry, assertSender, async (event, method: unknown, input: unknown) => { return handle(method, input); });
}
