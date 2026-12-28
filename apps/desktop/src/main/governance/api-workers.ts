import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain, safeStorage } from 'electron';
import { ApiConnectionService, type SecretCipher } from '../../../../../packages/core/src/api-connection-service.ts';
import { TeamTemplateService } from '../../../../../packages/core/src/team-template-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  checkedIpcRecord,
  maskSnapshotStatePath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

/** safeStorage (DPAPI en Windows). La llave nunca cruza hacia el renderer. */
export const electronSecretCipher: SecretCipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: plain => safeStorage.encryptString(plain),
  decrypt: blob => safeStorage.decryptString(blob),
};

export function createApiWorkerServices(dataRoot: string) {
  return {
    apiConnections: new ApiConnectionService(dataRoot, { cipher: electronSecretCipher }),
    teamTemplates: new TeamTemplateService(dataRoot),
  };
}

const CONNECTION_METHODS = new Set(['getSnapshot', 'create', 'update', 'setKey', 'forgetKey', 'remove', 'test', 'discoverModels', 'setEnabledModels']);
const TEMPLATE_METHODS = new Set(['getSnapshot', 'save', 'remove', 'setDefault', 'duplicate']);

function onlyKeys(input: unknown, keys: readonly string[]) {
  return checkedIpcRecord(input, keys, {
    onError: () => new Error('[api-workers:invalid-input] Campos no admitidos.'),
  });
}

export function registerApiWorkers(
  assertSender: AssertSender,
  apiConnections: ApiConnectionService,
  teamTemplates: TeamTemplateService,
): void {
  handleDesktopIpc(ipcMain, desktopChannels.apiConnections, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !CONNECTION_METHODS.has(method)) throw new Error(`Operación de conexiones desconocida: ${String(method)}`);
      rejectUnsafeIpcInput(input);
      if (method === 'getSnapshot') return maskSnapshotStatePath(await apiConnections.getSnapshot());
      switch (method) {
        case 'create': return await apiConnections.create(onlyKeys(input, ['label', 'preset', 'baseUrl']) as never);
        case 'update': return await apiConnections.update(onlyKeys(input, ['id', 'label', 'baseUrl']) as never);
        case 'setKey': return await apiConnections.setKey(onlyKeys(input, ['id', 'apiKey', 'sessionOnly']) as never);
        case 'forgetKey': return await apiConnections.forgetKey(onlyKeys(input, ['id']) as never);
        case 'remove': return await apiConnections.remove(onlyKeys(input, ['id']) as never);
        case 'test': return await apiConnections.test(onlyKeys(input, ['id']) as never);
        case 'discoverModels': return await apiConnections.discoverModels(onlyKeys(input, ['id']) as never);
        case 'setEnabledModels': return await apiConnections.setEnabledModels(onlyKeys(input, ['id', 'models']) as never);
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de conexiones API.');
    }
  });
  handleDesktopIpc(ipcMain, desktopChannels.teamTemplates, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !TEMPLATE_METHODS.has(method)) throw new Error(`Operación de plantillas desconocida: ${String(method)}`);
      rejectUnsafeIpcInput(input);
      if (method === 'getSnapshot') return maskSnapshotStatePath(await teamTemplates.getSnapshot());
      switch (method) {
        case 'save': {
          const data = onlyKeys(input, ['template']);
          rejectUnsafeIpcInput(data.template);
          return await teamTemplates.save(data as never);
        }
        case 'remove': return await teamTemplates.remove(onlyKeys(input, ['id']) as never);
        case 'setDefault': return await teamTemplates.setDefault(onlyKeys(input, ['id']) as never);
        case 'duplicate': return await teamTemplates.duplicate(onlyKeys(input, ['id']) as never);
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de plantillas de equipo.');
    }
  });
}
