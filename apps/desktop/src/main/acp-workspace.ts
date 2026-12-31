import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { diagnosticFailure, protocolMetadata } from '../../../../packages/core/src/diagnostic-metadata.ts';
import { barActivity } from './governance/bar-activity.ts';
import { resolveAgyExecutable } from '../../../../packages/core/src/security-primitives.ts';
import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AcpClient } from '../../../../packages/agents/src/acp-client.ts';
import { AcpWorkspaceService } from '../../../../packages/core/src/acp-workspace-service.ts';
import type { AuthorizeProjectDispatch } from '../../../../packages/core/src/project-dispatch-broker.ts';
import { AcpWorkspaceStore, assertPlainDirectory, readAcpWorkspaceSources } from '../../../../packages/storage/src/acp-workspace-store.ts';
import { listTaskOutputs, resolveTextOutput } from '../../../../packages/storage/src/acp-outputs.ts';
import { desktopChannels } from '../desktop-api.ts';
import { electronSecretCipher } from './governance/api-workers.ts';

interface ProjectLifecycle {
  /** Trabajo en curso o en cola de cualquier servicio de ARCONTE sobre el proyecto. */
  isBusy(projectId: string): Promise<boolean>;
  /** Refleja en Organización que el proyecto se quitó o se volvió a añadir. */
  setArchived(projectId: string, archived: boolean): void;
}

export function registerAcpWorkspace(dataRoot: string, assertSender: (event: IpcMainInvokeEvent) => void, getWindow: () => BrowserWindow | null, authorize: AuthorizeProjectDispatch, lifecycle: ProjectLifecycle) {
  let service: AcpWorkspaceService | undefined;
  function executable(): string {
    const path = resolveAgyExecutable({ appDataFallback: app.getPath('appData') });
    if (!path) throw new Error('No se encontró Antigravity CLI. Instálalo e inicia sesión antes de conectar el proyecto.');
    return path;
  }
  function current(): AcpWorkspaceService {
    service ??= new AcpWorkspaceService(new AcpWorkspaceStore(dataRoot, { cipher: electronSecretCipher }), executable, options => {
      let trace: string | undefined;
      const traceDirectory = !app.isPackaged && process.env.ARCONTE_ACP_TRACE_DIR;
      if (traceDirectory) {
        if (!isAbsolute(traceDirectory)) throw new Error('La carpeta de evidencia debe ser absoluta.');
        if (!existsSync(traceDirectory)) mkdirSync(traceDirectory, { recursive: true });
        assertPlainDirectory(traceDirectory);
        trace = join(traceDirectory, `acp-${randomUUID()}.jsonl`);
      }
      return new AcpClient({ ...options, clientVersion: app.getVersion(),
        onProtocol: trace ? (direction, message) => appendFileSync(trace!, JSON.stringify(protocolMetadata(direction, message)) + '\n', { encoding: 'utf8', flag: 'a', mode: 0o600 }) : undefined,
      });
    }, authorize, undefined, notice => barActivity.project(notice));
    return service;
  }
  const string = (value: unknown, limit = 1000): string => {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('Los datos de entrada del proyecto no son válidos o superan el límite permitido.');
    return value;
  };
  function archiveInOrganization(projectId: string, archived: boolean, message: string): void {
    try { lifecycle.setArchived(projectId, archived); }
    catch (error) { console.error('Organization project sync:', diagnosticFailure(error)); throw new Error(message); }
  }
  handleDesktopIpc(ipcMain, desktopChannels.acp, assertSender, async (event, method: unknown, ...args: unknown[]) => {
    switch (method) {
      case 'snapshot': {
        if (!args.length) return current().snapshot();
        if (args.length !== 1 || args[0] !== 'directory') throw Error('Consulta de proyectos no válida.');
        // El arranque de Chat no debe abrir el servicio ni recuperar, interrumpir o migrar tareas.
        try {
          const { projects, tasks } = readAcpWorkspaceSources(dataRoot, { cipher: electronSecretCipher });
          return {
            projects: projects.map(({ id, name, root }) => ({ id, name, root })),
            tasks: tasks.map(({ id, projectId, title, createdAt }) => ({ id, projectId, title, createdAt })),
          };
        } catch {
          throw Error('No se pudo leer la lista de proyectos. Puedes empezar un chat sin carpeta.');
        }
      }
      case 'chooseFolder': {
        const window = getWindow(); if (!window) return null;
        const result = await dialog.showOpenDialog(window, { title: 'Carpeta del proyecto', properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      }
      case 'createProject': {
        const name = string(args[0], 100); const root = string(args[1]);
        const restored = current().wasRemoved(root);
        const project = current().createProject(name, root);
        if (restored) archiveInOrganization(project.id, false, 'El proyecto volvió a Proyectos, pero sigue archivado en Organización. Restáuralo desde ahí.');
        return project;
      }
      case 'removeProject': {
        const projectId = string(args[0]);
        if (await lifecycle.isBusy(projectId)) throw new Error('Este proyecto tiene trabajo en curso o en cola. Espera a que termine o cancélalo antes de quitarlo.');
        await current().removeProject(projectId);
        barActivity.forgetProject(projectId);
        archiveInOrganization(projectId, true, 'El proyecto se quitó de Proyectos, pero sigue en Organización. Puedes archivarlo desde ahí.');
        return;
      }
      case 'records': return current().records();
      case 'restoreProject': {
        const projectId = string(args[0]);
        current().restoreProject(projectId);
        archiveInOrganization(projectId, false, 'El proyecto volvió a Proyectos, pero sigue archivado en Organización. Restáuralo desde ahí.');
        return;
      }
      case 'renameProject': return current().renameProject(string(args[0]), string(args[1], 100));
      case 'connect': return current().connect(string(args[0]));
      case 'configure': return current().configure(string(args[0]), string(args[1]), string(args[2]));
      case 'createTask': return current().createTask(string(args[0]), string(args[1], 180));
      case 'send': return current().send(string(args[0]), string(args[1], 50000), args[2] === undefined ? undefined : string(args[2], 36));
      case 'respondToForm': return current().respondToForm(string(args[0]), string(args[1]), string(args[2], 48), args[3], args[4] === undefined ? undefined : string(args[4], 36));
      case 'cancel': return current().cancel(string(args[0]));
      case 'recover': return current().recover(string(args[0]));
      case 'respondPermission': return current().respondPermission(string(args[0]), args[1] === null ? null : string(args[1]));
      case 'listOutputs': {
        const snapshot = current().snapshot();
        const task = snapshot.tasks.find(task => task.id === string(args[0]));
        const project = snapshot.projects.find(project => project.id === task?.projectId);
        if (!task || !project) throw new Error('No encontramos esa conversación en el proyecto. Actualiza la vista e inténtalo de nuevo.');
        return listTaskOutputs(project.root, task);
      }
      case 'openOutput': {
        const project = current().snapshot().projects.find(project => project.id === string(args[0]));
        if (!project) throw new Error('No encontramos ese proyecto en tu espacio de trabajo. Elige un proyecto válido.');
        const requested = string(args[1]);
        const output = resolveTextOutput(project.root, requested);
        const error = await shell.openPath(output); if (error) throw new Error(error);
        return;
      }
      default: throw new Error('No se reconoce esa operación del proyecto.');
    }
  });
  return { get hasActiveWork() { return service?.hasActiveWork ?? false; },
    get asking() { return service?.asking ?? false; },
    activeQuotaProviders: () => service?.hasActiveWork ? ['antigravity' as const] : [],
    collectQuotaWork: () => service?.collectQuotaWork() ?? [],
    stopQuotaWork: () => service?.stopQuotaWork() ?? Promise.resolve([]),
    async close() { await service?.dispose(); } };
}
