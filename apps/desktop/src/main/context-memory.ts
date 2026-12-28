import { desktopCheckpointAdmission, handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { diagnosticFailure } from '../../../../packages/core/src/diagnostic-metadata.ts';
import { extname } from 'node:path';
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  ContextMemoryError,
  contextMemoryProviders,
  type ContextMemoryProject,
  type ContextMemoryProvider,
  type ContextMemorySearchQuery,
  type ReassignContextConversation,
} from '../../../../packages/contracts/src/context-memory.ts';
import { ContextMemoryService } from '../../../../packages/core/src/context-memory-service.ts';
import { PeriodicMemory } from '../../../../packages/core/src/context-memory-periodic.ts';
import { desktopChannels } from '../desktop-api.ts';
import { electronSecretCipher } from './governance/api-workers.ts';
import {
  assertSafeIpcLocalPath,
  checkedIpcRecord,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './governance/ipc-input.ts';

const METHODS = new Set([
  'getSnapshot',
  'importIncremental',
  'importFromPicker',
  'periodicStatus',
  'addPeriodicFiles',
  'stopPeriodic',
  'search',
  'reassignConversation',
  'getResumeSummary',
  'listProjectDecisions',
]);

const onInvalidInput = (msg: string) => new ContextMemoryError('invalid-input', msg);

function envRootOverride(name: string): string | null | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  if (value.trim().toLowerCase() === 'none') return null;
  return app.isPackaged ? undefined : value;
}

function validateContextMemoryProjects(rawProjects: unknown): ContextMemoryProject[] | undefined {
  if (rawProjects === undefined) return undefined;
  if (!Array.isArray(rawProjects)) {
    throw new ContextMemoryError('invalid-input', 'projects debe ser una lista.');
  }
  return rawProjects.map(item => {
    const rec = checkedIpcRecord(item, ['id', 'name', 'root'], { onError: onInvalidInput });
    if (typeof rec.id !== 'string' || !rec.id.trim() || /[\x00-\x1f\x7f]/.test(rec.id)) {
      throw new ContextMemoryError('invalid-input', 'project.id debe ser texto válido.');
    }
    if (typeof rec.name !== 'string' || !rec.name.trim() || /[\x00-\x1f\x7f]/.test(rec.name)) {
      throw new ContextMemoryError('invalid-input', 'project.name debe ser texto válido.');
    }
    const root = assertSafeIpcLocalPath(rec.root, 'project.root', onInvalidInput);
    return { id: rec.id.trim(), name: rec.name.trim(), root };
  });
}

export function registerContextMemory(
  dataRoot: string,
  assertSender: (event: IpcMainInvokeEvent) => void,
  getExtraProjects?: () => ContextMemoryProject[],
): { service: ContextMemoryService; close(): void } {
  let service: ContextMemoryService | undefined;
  let pickerGeneration = 0;

  const ensureService = (): ContextMemoryService => {
    service ??= new ContextMemoryService(dataRoot, {
      claudeRoot: envRootOverride('ARCONTE_CLAUDE_MEMORY_ROOT'),
      codexRoot: envRootOverride('ARCONTE_CODEX_MEMORY_ROOT'),
      antigravityRoot: envRootOverride('ARCONTE_ANTIGRAVITY_MEMORY_ROOT'),
      geminiRoot: envRootOverride('ARCONTE_GEMINI_MEMORY_ROOT'),
      openCodeRoot: envRootOverride('ARCONTE_OPENCODE_MEMORY_ROOT'),
      cipher: electronSecretCipher,
      ...(getExtraProjects ? { getProjects: getExtraProjects } : {}),
    });
    return service;
  };

  const periodic = new PeriodicMemory(
    { importIncremental: input => ensureService().importIncremental(input) },
    operation => desktopCheckpointAdmission.run(desktopChannels.contextMemory, 'importIncremental', operation),
  );
  handleDesktopIpc(ipcMain, desktopChannels.contextMemory, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !METHODS.has(method)) {
        throw new ContextMemoryError('invalid-input', `Operación de memoria desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input, [], { onError: onInvalidInput });
      if (method === 'periodicStatus' || method === 'stopPeriodic') {
        if (input !== undefined) throw onInvalidInput('Esta operación no recibe rutas ni opciones.');
        if (method === 'periodicStatus') return periodic.status();
        pickerGeneration++;
        return periodic.stop();
      }
      const instance = ensureService();
      switch (method) {
        case 'getSnapshot':
          return instance.getSnapshot();
        case 'importIncremental': {
          // Older clients sent these location hints. Only the main-process picker can authorize
          // files, so preserve the existing no-op behavior for those fields.
          const params = input == null ? {} : checkedIpcRecord(input, ['projects', 'discoverProjects', 'reclassifyOnly',
            'claudeRoot', 'codexRoot', 'antigravityRoot', 'sources'], { onError: onInvalidInput });
          const projects = validateContextMemoryProjects(params.projects);
          if (params.discoverProjects !== undefined && typeof params.discoverProjects !== 'boolean' ||
              params.reclassifyOnly !== undefined && typeof params.reclassifyOnly !== 'boolean') throw onInvalidInput('Opciones de importación no válidas.');
          return instance.importIncremental({ projects, ...(params.discoverProjects === true && { discoverProjects: true }),
            ...(params.reclassifyOnly === true && { reclassifyOnly: true }) });
        }
        case 'addPeriodicFiles':
        case 'importFromPicker': {
          const provider = contextMemoryProviders.find(item => item === input);
          if (!provider) throw onInvalidInput('Elige un cliente compatible.');
          const repeated = method === 'addPeriodicFiles';
          const generation = repeated ? ++pickerGeneration : undefined;
          const extensions: Record<ContextMemoryProvider, string[]> = {
            'claude-code': ['jsonl'], codex: ['jsonl'], antigravity: ['jsonl'], gemini: ['json', 'jsonl'], opencode: ['db', 'sqlite', 'sqlite3'],
          };
          const { BrowserWindow, dialog } = await import('electron');
          const owner = BrowserWindow.fromWebContents(event.sender);
          const options: import('electron').OpenDialogOptions = {
            title: repeated ? provider + ' · Actualizar cada minuto hasta salir de ARCONTE' : 'Selecciona los archivos de historial',
            ...(repeated && { buttonLabel: 'Activar para estos archivos' }),
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: 'Historial compatible', extensions: extensions[provider] }],
          };
          const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
          if (chosen.canceled || !chosen.filePaths.length) return null;
          const sources = chosen.filePaths.map(path => ({ provider, filePath: assertSafeIpcLocalPath(path, 'historial', onInvalidInput) }));
          if (repeated) {
            if (generation !== pickerGeneration || event.sender.isDestroyed()) return null;
            assertSender(event);
            if (!sources.every(item => extensions[provider].includes(extname(item.filePath).slice(1).toLowerCase()))) {
              throw onInvalidInput('El formato del archivo no corresponde al cliente elegido.');
            }
            return await desktopCheckpointAdmission.run(desktopChannels.contextMemory, method, () => periodic.add(sources));
          }
          return instance.importIncremental({ sources, manualSourcesOnly: true, discoverProjects: true });
        }
        case 'search':
          return await instance.searchWithEvidence(input as ContextMemorySearchQuery);
        case 'reassignConversation':
          return instance.reassignConversation(input as ReassignContextConversation);
        case 'listProjectDecisions': {
          const record = checkedIpcRecord(input, ['projectId', 'verify'], { onError: onInvalidInput });
          if (typeof record.projectId !== 'string' || !record.projectId.trim() || record.projectId.length > 32000 || /[\x00-\x1f\x7f]/.test(record.projectId)) {
            throw onInvalidInput('projectId debe ser texto válido.');
          }
          if (record.verify !== undefined && typeof record.verify !== 'boolean') {
            throw onInvalidInput('verify debe ser booleano.');
          }
          return await instance.listProjectDecisions(
            record.projectId.trim(),
            record.verify === undefined ? undefined : { verify: record.verify },
          );
        }
        case 'getResumeSummary': {
          const projectId =
            input && typeof input === 'object' && !Array.isArray(input)
              ? String((input as { projectId?: unknown }).projectId ?? '')
              : String(input ?? '');
          const offset = input && typeof input === 'object' && 'offset' in input ? input.offset : undefined;
          if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)) {
            throw new ContextMemoryError('invalid-input', 'La posición del resumen no es válida.');
          }
          return await instance.getVerifiedResumeSummary(projectId, offset);
        }
      }
    } catch (error) {
      if (error instanceof ContextMemoryError) {
        const sanitized = sanitizeIpcError(
          error,
          '[context-memory:unavailable] No se pudo consultar o actualizar la memoria de contexto.',
        );
        Object.defineProperty(sanitized, 'message', {
          value: `[context-memory:${error.code}] ${sanitized.message}`,
          configurable: true,
          writable: true,
        });
        throw sanitized;
      }
      console.error('ContextMemory operation:', diagnosticFailure(error));
      throw sanitizeIpcError(
        null,
        '[context-memory:unavailable] No se pudo consultar o actualizar la memoria de contexto.',
      );
    }
  });

  return {
    get service() {
      return ensureService();
    },
    close() {
      pickerGeneration++;
      periodic.stop();
      service = undefined;
    },
  };
}
