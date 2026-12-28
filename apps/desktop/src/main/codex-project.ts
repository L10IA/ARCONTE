import { reviewChatWork } from './governance/chat-work-review.ts';
import { projectActivityHost } from './governance/bar-activity.ts';
import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { relative } from 'node:path';
import { resolveCodexExecutable } from '../../../../packages/agents/src/codex-app-server.ts';
import { CodexProjectService } from '../../../../packages/core/src/codex-project-service.ts';
import type { AuthorizeProjectDispatch } from '../../../../packages/core/src/project-dispatch-broker.ts';
import type { DurableProjectDispatch } from '../../../../packages/core/src/durable-project-dispatch.ts';
import type { VisualStudioService } from '../../../../packages/core/src/visual-studio-service.ts';
import { resolveTextOutput } from '../../../../packages/storage/src/acp-outputs.ts';
import { desktopChannels } from '../desktop-api.ts';

export function registerCodexProjects(
  dataRoot: string,
  assertSender: (event: IpcMainInvokeEvent) => void,
  getWindow: () => BrowserWindow | null,
  authorizeDispatch: AuthorizeProjectDispatch,
  durable: DurableProjectDispatch,
  visualStudio?: Pick<VisualStudioService, 'registerImageVersion'>,
  pairing?: import('../../../../packages/core/src/codex-pairing.ts').CodexPairing,
) {
  let service: CodexProjectService | undefined;
  function current(): CodexProjectService {
    service ??= new CodexProjectService({
      dataRoot, clientVersion: app.getVersion(), pairing,
      ...projectActivityHost(dataRoot, getWindow, input => durable.runCodex(current(), input)),
      async confirmSelection(root,model,account,content,signal) {
        const win=getWindow();
        return !!win && reviewChatWork(win,{kind:'send',project:'Instrucciones adicionales de Codex',root,model,account,
          content,agent:'codex',contextNote:'Se añadirán a tu consulta de proyecto. Se conservan los permisos de archivos.'},signal);
      },
      executable: resolveCodexExecutable({ appDataFallback: app.getPath('appData') }),
      authorizeDispatch,
      ...(visualStudio ? { visualStudio } : {}),
    });
    return service;
  }
  handleDesktopIpc(ipcMain, desktopChannels.codex, assertSender, async (event, method: unknown, first: unknown, second: unknown) => {
    switch (method) {
      case 'snapshot': {
        const client = current();
        if (typeof first !== 'string') throw new Error('Selecciona un proyecto.');
        durable.reconcileCodex(client, first);
        const snapshot = client.snapshot(first, second);
        return { ...snapshot, dispatches: durable.receipts(first, 'desktop:codex', typeof second === 'number' ? second : undefined) };
      }
      case 'listModels': return current().listModels();
      case 'run': return durable.runCodex(current(), first);
      case 'cancel': return current().cancel(first, second);
      case 'chooseFile': {
        const window = getWindow();
        if (!window) return null;
        const root = current().projectRoot(first);
        const result = await dialog.showOpenDialog(window, {
          title: 'Elige un archivo del proyecto', defaultPath: root, properties: ['openFile'],
          filters: [{ name: 'Texto UTF-8', extensions: ['txt', 'md', 'csv', 'json'] }],
        });
        const path = result.filePaths[0];
        if (result.canceled || !path) return null;
        try {
          const selected = resolveTextOutput(root, relative(root, path));
          return relative(root, selected).split('\\').join('/');
        } catch { throw new Error('Elige un archivo de texto dentro de la carpeta del proyecto.'); }
      }
      default: throw new Error('Operación de Codex desconocida.');
    }
  });
  return {
    get hasActiveWork() { return service?.hasActiveWork ?? false; },
    activeQuotaProviders: () => service?.hasActiveWork ? ['codex' as const] : [],
    collectQuotaWork: () => service?.collectQuotaWork() ?? [],
    stopQuotaWork: () => service?.stopQuotaWork() ?? Promise.resolve([]),
    reconcile() { durable.reconcileCodex(current()); },
    async close() { await service?.close(); },
  };
}
