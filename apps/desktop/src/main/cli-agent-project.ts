import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { projectActivityHost } from './governance/bar-activity.ts';
import { executablePathDirectories, isLocalAbsolutePath, resolveAgyExecutable, validateNativeExecutable } from '../../../../packages/core/src/security-primitives.ts';
import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { join, relative } from 'node:path';
import type { CliAgentProvider } from '../../../../packages/contracts/src/cli-agent-project.ts';
import { openVisualImageBroker } from '../../../../packages/agents/src/visual-image-broker.ts';
import { CliAgentService, type CliAgentServiceOptions } from '../../../../packages/core/src/cli-agent-service.ts';
import type { VisualStudioService } from '../../../../packages/core/src/visual-studio-service.ts';
import type { AuthorizeProjectDispatch } from '../../../../packages/core/src/project-dispatch-broker.ts';
import type { DurableProjectDispatch } from '../../../../packages/core/src/durable-project-dispatch.ts';
import { resolveTextOutput } from '../../../../packages/storage/src/acp-outputs.ts';
import { desktopChannels } from '../desktop-api.ts';
import { resolveMcpRelay } from './mcp-relay.ts';

function firstRegularFile(candidates: string[]): string | null {
  for (const candidate of candidates) {
    const validated = validateNativeExecutable(candidate);
    if (validated) return validated;
  }
  return null;
}

export function resolveCliExecutable(provider: CliAgentProvider): string | null {
  const pathDirs = executablePathDirectories(process.env.PATH ?? '');
  const home = app.getPath('home');
  const appData = process.env.APPDATA ?? app.getPath('appData');
  const localAppData = process.env.LOCALAPPDATA ?? '';
  if (provider === 'claude') {
    return firstRegularFile([
      join(home, '.local', 'bin', 'claude.exe'),
      ...(isLocalAbsolutePath(localAppData) ? [join(localAppData, 'Programs', 'Claude', 'claude.exe')] : []),
      ...pathDirs.map(dir => join(dir, 'claude.exe')),
    ]);
  }
  if (provider === 'gemini') return resolveAgyExecutable({ appDataFallback: app.getPath('appData') });
  // OpenCode serves opencode, Kimi (Moonshot) and DeepSeek via native binary only (never .cmd/.bat).
  return firstRegularFile([
    ...(isLocalAbsolutePath(appData) ? [join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe')] : []),
    ...pathDirs.flatMap(dir => [
      join(dir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
      join(dir, 'opencode.exe'),
    ]),
  ]);
}

/** Construye el puente de imágenes por turno solo si el host tiene Estudio Visual y el relevo MCP instalado. */
function createVisualImageBridge(visualStudio: Pick<VisualStudioService, 'generateImageAuto'> | undefined): CliAgentServiceOptions['visualImageBridge'] {
  if (!visualStudio) return undefined;
  if (!resolveMcpRelay()) {
    console.warn('[mcp] Falta ArconteMcp.exe: Claude Code no podrá pedir imágenes a ARCONTE.');
    return undefined;
  }
  return async ({ projectId, signal }) => {
    const command = resolveMcpRelay();
    if (!command) throw new Error('No se encontró el relevo MCP de ARCONTE.');
    const broker = await openVisualImageBroker({
      projectId,
      signal,
      generate: async (request, workSignal) => {
        workSignal.throwIfAborted();
        // La señal llega hasta el proveedor: cancelar el turno o cerrar ARCONTE detiene la generación
        // en curso y la que espera turno, sin escribir nada después.
        const result = await visualStudio.generateImageAuto({
          projectId: request.projectId,
          prompt: request.prompt,
          // El agente solo crea imágenes nuevas: nunca sobrescribe archivos existentes del proyecto.
          createOnly: true,
          ...(request.relativePath !== undefined ? { relativePath: request.relativePath } : {}),
          ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
          ...(request.size !== undefined ? { size: request.size } : {}),
        }, { signal: workSignal });
        return {
          assetId: result.asset.id,
          relativePath: result.relativePath,
          format: result.version.format,
          width: result.version.width,
          height: result.version.height,
          sizeBytes: result.version.sizeBytes,
          sha256: result.version.sha256,
          model: result.model,
          routeUsed: result.routeUsed,
          usesBilledApi: result.usesBilledApi,
        };
      },
    });
    return {
      launch: {
        name: 'arconte_images_' + randomUUID().replaceAll('-', '').slice(0, 12),
        command,
        args: [],
        env: broker.env,
        check: () => broker.check(),
      },
      generatedImages: () => broker.generatedImages(),
      close: () => broker.close(),
    };
  };
}

export function registerCliAgentProjects(dataRoot: string, assertSender: (event: IpcMainInvokeEvent) => void,
  getWindow: () => BrowserWindow | null, authorizeDispatch: AuthorizeProjectDispatch, durable: DurableProjectDispatch,
  visualStudio?: Pick<VisualStudioService, 'generateImageAuto'>) {
  let service: CliAgentService | undefined;
  function current(): CliAgentService {
    if (!service) {
      const visualImageBridge = createVisualImageBridge(visualStudio);
      service = new CliAgentService({ dataRoot, executableFor: resolveCliExecutable, authorizeDispatch,
        ...projectActivityHost(dataRoot, getWindow, input => durable.runClaude(current(), input)),
        ...(visualImageBridge ? { visualImageBridge } : {}) });
    }
    return service;
  }
  handleDesktopIpc(ipcMain, desktopChannels.cliAgent, assertSender, async (event, method: unknown, first: unknown, second: unknown, third: unknown) => {
    switch (method) {
      case 'snapshot': {
        const client = current();
        if (typeof first !== 'string') throw new Error('Selecciona un proyecto.');
        if (second === 'claude') durable.reconcileClaude(client, first);
        const snapshot = client.snapshot(first, second, third);
        return second === 'claude' ? {
          ...snapshot, dispatches: durable.receipts(first, 'desktop:claude', typeof third === 'number' ? third : undefined),
        } : snapshot;
      }
      case 'run': return first && typeof first === 'object' && 'provider' in first && first.provider === 'claude'
        ? durable.runClaude(current(), first) : current().run(first);
      case 'cancel': return current().cancel(first, second);
      case 'chooseFile': {
        const window = getWindow();
        if (!window) return null;
        const root = current().projectRoot(first);
        const result = await dialog.showOpenDialog(window, {
          title: 'Elige un archivo del proyecto',
          defaultPath: root,
          properties: ['openFile'],
          filters: [{ name: 'Texto UTF-8', extensions: ['txt', 'md', 'csv', 'json'] }],
        });
        const path = result.filePaths[0];
        if (result.canceled || !path) return null;
        try {
          const selected = resolveTextOutput(root, relative(root, path));
          return relative(root, selected).split('\\').join('/');
        } catch {
          throw new Error('Elige un archivo de texto dentro de la carpeta del proyecto.');
        }
      }
      default: throw new Error('Operación de agente CLI desconocida.');
    }
  });
  return {
    get hasActiveWork() { return service?.hasActiveWork ?? false; },
    activeQuotaProviders: () => service?.activeQuotaProviders() ?? [],
    collectQuotaWork: () => service?.collectQuotaWork() ?? [],
    stopQuotaWork: () => service?.stopQuotaWork() ?? Promise.resolve([]),
    reconcile() { durable.reconcileClaude(current()); },
    async close() { await service?.close(); },
  };
}
