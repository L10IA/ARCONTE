import { isAbsolute } from 'node:path';
import { ProjectEditorError, projectEditorMaxBytes, type ProjectEditorApi } from '../../../../../packages/contracts/src/project-editor.ts';
import { isSensitiveProjectPath } from '../../../../../packages/core/src/security-primitives.ts';
import { asRecord, redactIpcPaths, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

const methods = new Set(['openDocument', 'validateContent', 'diffContent', 'saveDocument', 'listHistory', 'restoreVersion', 'searchProject']);
const projectMethods = new Set(['openDocument', 'saveDocument', 'listHistory', 'restoreVersion', 'searchProject']);
const pathMethods = new Set(['openDocument', 'saveDocument', 'listHistory', 'restoreVersion']);
// La lista vive en el núcleo para que editor, chat lateral, entregas y artefactos compartan una sola.
const forbiddenPath = isSensitiveProjectPath;
function safeMessage(message: string, root?: string): string {
  let result = message;
  if (root && isAbsolute(root)) {
    for (const variant of new Set([root, root.replace(/\\/g, '/'), root.replace(/\//g, '\\')])) {
      result = result.split(variant).join('[ruta oculta]');
    }
  }
  return redactIpcPaths(result);
}
function sanitize(error: unknown, root?: string): Error {
  const sanitized = sanitizeIpcError(error, 'No se pudo completar la operación del editor.');
  if (sanitized instanceof ProjectEditorError) {
    const validation = sanitized.validation && {
      ...sanitized.validation,
      issues: sanitized.validation.issues.map(issue => ({ ...issue, message: safeMessage(issue.message, root) })),
    };
    return new ProjectEditorError(sanitized.code, safeMessage(sanitized.message, root), validation);
  }
  return new Error(safeMessage(sanitized.message, root));
}
export function createProjectEditorHandler(service: ProjectEditorApi, resolveProjectRoot: (projectId: string) => string | null, hasActiveWorkspaceLease?: (root: string) => boolean | Promise<boolean>): (method: unknown, input: unknown) => Promise<unknown> {
  const queues = new Map<string, Promise<unknown>>();
  let pendingContent = 0;
  return async (method, input) => {
    let root: string | undefined;
    try {
      if (typeof method !== 'string' || !methods.has(method)) throw new Error('Operación de editor desconocida.');
      rejectUnsafeIpcInput(input, ['projectRoot', 'rootDir', 'filePath']);
      const value = asRecord(input);
      let projectId: string | undefined;
      if (projectMethods.has(method)) {
        if (typeof value.projectId !== 'string' || !value.projectId.trim()) throw new Error('Se requiere projectId válido.');
        projectId = value.projectId.trim();
        root = resolveProjectRoot(projectId) ?? undefined;
        if (typeof root !== 'string' || !root.trim()) throw new Error('Proyecto desconocido o sin carpeta local autorizada.');
      }
      if ((pathMethods.has(method) && forbiddenPath(value.relativePath)) || (method === 'searchProject' && forbiddenPath(value.pathPrefix))) throw new Error('Ruta prohibida.');
      const payload = { ...value, ...(projectId ? { projectId } : {}), ...(['saveDocument', 'restoreVersion'].includes(method) ? { author: 'user' } : {}) };
      const contentOperation = method === 'validateContent' || method === 'diffContent';
      if (contentOperation) {
        for (const key of method === 'validateContent' ? ['content'] : ['before', 'after']) {
          if (typeof value[key] === 'string' && Buffer.byteLength(value[key] as string, 'utf8') > projectEditorMaxBytes) throw new ProjectEditorError('too-large', 'Contenido demasiado grande.');
        }
        if (pendingContent >= 32) throw new Error('Demasiadas operaciones de contenido pendientes.');
        pendingContent++;
      }
      const run = async (): Promise<unknown> => {
        if ((method === 'saveDocument' || method === 'restoreVersion') && await hasActiveWorkspaceLease?.(root!)) throw new Error('El proyecto tiene un lease de agente activo; espera o libera el turno antes de guardar o restaurar.');
        switch (method) {
          case 'openDocument': return service.openDocument(payload as unknown as Parameters<ProjectEditorApi['openDocument']>[0]);
          case 'validateContent': return service.validateContent(payload as unknown as Parameters<ProjectEditorApi['validateContent']>[0]);
          case 'diffContent': return service.diffContent(payload as unknown as Parameters<ProjectEditorApi['diffContent']>[0]);
          case 'saveDocument': return service.saveDocument(payload as unknown as Parameters<ProjectEditorApi['saveDocument']>[0]);
          case 'listHistory': return service.listHistory(payload as unknown as Parameters<ProjectEditorApi['listHistory']>[0]);
          case 'restoreVersion': return service.restoreVersion(payload as unknown as Parameters<ProjectEditorApi['restoreVersion']>[0]);
          case 'searchProject': {
            const result = await service.searchProject(payload as unknown as Parameters<ProjectEditorApi['searchProject']>[0]);
            return { ...result, matches: result.matches.filter(match => !forbiddenPath(match.relativePath)) };
          }
        }
      };
      const key = projectId ? `project:${projectId}` : 'content';
      const previous = queues.get(key) ?? Promise.resolve();
      const current = previous.catch(() => undefined).then(run);
      queues.set(key, current);
      try { return await current; } finally {
        if (queues.get(key) === current) queues.delete(key);
        if (contentOperation) pendingContent--;
      }
    } catch (error) { throw sanitize(error, root); }
  };
}
