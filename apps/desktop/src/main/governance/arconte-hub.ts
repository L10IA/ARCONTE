import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { diagnosticFailure } from '../../../../../packages/core/src/diagnostic-metadata.ts';
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ArconteHubQueryInput,
  ArconteHubTaskInput,
  ArconteHubWorkflowInput,
  PreviewTextTransferInput,
  ReceiveFileTransferInput,
  ReceiveTextTransferInput,
} from '../../../../../packages/contracts/src/arconte-hub.ts';
import { ArconteHubError, arconteHubAllowedFileExtensions } from '../../../../../packages/contracts/src/arconte-hub.ts';
import { ArconteHubService } from '../../../../../packages/core/src/arconte-hub-service.ts';
import { ARCONTE_HUB_ENDPOINT_FILE, ArconteHubTransport } from '../../../../../packages/core/src/arconte-hub-transport.ts';
import { resolveSystemBarDataDir } from '../../../../../packages/core/src/system-bar-paths.ts';
import { forgetOnDestroyed, PickedPathRegistry } from '../../../../../packages/core/src/picked-path-registry.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import type { WorkflowProjectInfo } from '../../../../../packages/core/src/workflow-studio-service.ts';
import { assertPlainFile, readAcpWorkspaceSources } from '../../../../../packages/storage/src/acp-workspace-store.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  maskSnapshotStatePath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const ARCONTE_HUB_METHODS = new Set([
  'getSnapshot',
  'setConnectorEnabled',
  'previewTextTransfer',
  'cancelTransfer',
  'receiveTextTransfer',
  'receiveFileTransfer',
  'queryFromHub',
  'pickSourceFile',
]);

const UNPICKED_SOURCE_MESSAGE =
  'Elige el archivo con «Elegir archivo». El puente local solo recibe archivos elegidos en el diálogo del sistema.';

async function pickSourceFile(event: IpcMainInvokeEvent): Promise<string | null> {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = {
    title: 'Elegir archivo para el puente local',
    properties: ['openFile'],
    filters: [{ name: 'Archivos admitidos', extensions: arconteHubAllowedFileExtensions.map(ext => ext.slice(1)) }],
  };
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function readStoredRunsAsTasks(filePath: string): ArconteHubTaskInput[] {
  try {
    if (!existsSync(filePath)) return [];
    assertPlainFile(filePath);
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
      runs?: Array<{
        id?: unknown;
        projectId?: unknown;
        prompt?: unknown;
        status?: unknown;
        startedAt?: unknown;
      }>;
    };
    if (!parsed || !Array.isArray(parsed.runs)) return [];
    const items: ArconteHubTaskInput[] = [];
    for (const run of parsed.runs) {
      if (
        !run ||
        typeof run.id !== 'string' ||
        typeof run.projectId !== 'string' ||
        typeof run.status !== 'string'
      ) {
        continue;
      }
      const prompt = typeof run.prompt === 'string' ? run.prompt.trim() : '';
      const title = prompt ? prompt.split(/\r?\n/)[0]!.slice(0, 140) : run.id;
      items.push({
        id: run.id,
        projectId: run.projectId,
        title,
        status: run.status,
        createdAt: typeof run.startedAt === 'string' ? run.startedAt : null,
        updatedAt: typeof run.startedAt === 'string' ? run.startedAt : null,
      });
    }
    return items;
  } catch {
    return [];
  }
}

function resolveArconteHubTasks(dataRoot: string): ArconteHubTaskInput[] {
  const items: ArconteHubTaskInput[] = [];
  try {
    const acpSources = readAcpWorkspaceSources(dataRoot);
    for (const task of acpSources.tasks) {
      items.push({
        id: task.id,
        projectId: task.projectId,
        title: task.title,
        state: task.state,
        waitReason: task.state === 'waiting-permission' ? 'permission' : null,
        createdAt: task.createdAt,
        updatedAt: task.history.at(-1)?.at ?? task.createdAt,
      });
    }
  } catch {
    /* Preserve CLI/Codex run status if ACP workspace state is unreadable. */
  }
  items.push(...readStoredRunsAsTasks(join(dataRoot, 'cli-agents', 'project-runs-v1.json')));
  items.push(...readStoredRunsAsTasks(join(dataRoot, 'codex', 'project-runs-v1.json')));
  return items;
}

export function createArconteHubService(
  dataRoot: string,
  getProjects: () => WorkflowProjectInfo[],
  policy: PolicyBrokerService,
): ArconteHubService {
  return new ArconteHubService(dataRoot, {
    getProjects,
    getTasks: () => resolveArconteHubTasks(dataRoot),
    getWorkflows: async (): Promise<ArconteHubWorkflowInput[]> => {
      if (!existsSync(policy.statePath)) return [];
      const snap = await policy.getSnapshot();
      return snap.workflows.map(wf => ({
        id: wf.id,
        projectId: wf.projectId,
        title: wf.title,
        stage: wf.stage,
        waitReason: wf.waitReason,
        reviewVerdict: wf.reviewVerdict,
        createdAt: wf.createdAt,
        updatedAt: wf.updatedAt,
      }));
    },
  });
}

/**
 * E8-4: transporte local con Arconte Hub. Escucha solo mientras el conector está activado y
 * publica su puerto y llave en `<dataRoot>/local-bridge/endpoint-v1.json`.
 */
export function createArconteHubTransport(dataRoot: string, arconteHub: ArconteHubService): ArconteHubTransport {
  const barRoot = resolveSystemBarDataDir({ dataRoot, dataDirOverride: process.env.ARCONTE_DATA_DIR });
  const transport = new ArconteHubTransport({
    service: arconteHub,
    endpointPath: join(dataRoot, 'local-bridge', ARCONTE_HUB_ENDPOINT_FILE),
    fileSourceRoots: barRoot ? [barRoot] : [],
  });
  app.once('will-quit', () => transport.stopSync());
  void arconteHub
    .getSnapshot()
    .then(snapshot => transport.sync(snapshot.enabled))
    .catch(error => console.error('[arconte-hub] No se pudo abrir el transporte local:', diagnosticFailure(error)));
  return transport;
}

export function registerArconteHub(
  assertSender: AssertSender,
  arconteHub: ArconteHubService,
  transport?: ArconteHubTransport,
): void {
  const pickedSources = new PickedPathRegistry(16);
  const trackedSenders = new WeakSet<object>();
  handleDesktopIpc(ipcMain, desktopChannels.arconteHub, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !ARCONTE_HUB_METHODS.has(method)) {
        throw new Error(`Operación de puente local desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await arconteHub.getSnapshot());
        case 'setConnectorEnabled': {
          const enabled =
            typeof input === 'boolean' ? input : asRecord(input).enabled;
          const snapshot = await arconteHub.setConnectorEnabled(enabled as boolean);
          // Revocar cierra el transporte y borra el archivo de encuentro antes de responder.
          await transport?.sync(snapshot.enabled);
          return maskSnapshotStatePath(snapshot);
        }
        case 'previewTextTransfer':
          return await arconteHub.previewTextTransfer(asRecord(input) as unknown as PreviewTextTransferInput);
        case 'cancelTransfer': {
          const requestId =
            input && typeof input === 'object' && !Array.isArray(input)
              ? String((input as { requestId?: unknown }).requestId ?? '')
              : String(input ?? '');
          return maskSnapshotStatePath(await arconteHub.cancelTransfer(requestId));
        }
        case 'receiveTextTransfer':
          return maskSnapshotStatePath(await arconteHub.receiveTextTransfer(asRecord(input) as unknown as ReceiveTextTransferInput));
        case 'receiveFileTransfer': {
          const payload = asRecord(input);
          const sourcePath = payload.sourcePath;
          if (!pickedSources.consumeIfPresent(event.sender, sourcePath)) {
            throw new ArconteHubError('unsafe-source', UNPICKED_SOURCE_MESSAGE);
          }
          return maskSnapshotStatePath(await arconteHub.receiveFileTransfer(payload as unknown as ReceiveFileTransferInput));
        }
        case 'pickSourceFile': {
          const picked = await pickSourceFile(event);
          if (picked) {
            pickedSources.remember(event.sender, [picked]);
            forgetOnDestroyed(pickedSources, event.sender, trackedSenders);
          }
          return picked;
        }
        case 'queryFromHub':
          return await arconteHub.queryFromHub(
            input && typeof input === 'object' && !Array.isArray(input)
              ? (input as ArconteHubQueryInput)
              : undefined,
          );
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de puente local.');
    }
  });
}
