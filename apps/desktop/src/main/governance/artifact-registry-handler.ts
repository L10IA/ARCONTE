import { isAbsolute, resolve, win32 } from 'node:path';
import type { ArtifactQueryFilter, StoreArtifactFromFileInput } from '../../../../../packages/contracts/src/artifact.ts';
import type { ArtifactRegistryService } from '../../../../../packages/core/src/artifact-registry-service.ts';
import { assertCanonicalProjectPath, assertNoSymlinkSegments, isPathWithinRoot, isSensitiveProjectPath } from '../../../../../packages/core/src/security-primitives.ts';
import {
  asRecord,
  maskIpcPath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const methods = new Set(['getSnapshot', 'countByProject', 'listArtifacts', 'getArtifact', 'storeProjectFile', 'verifyArtifact', 'deleteArtifact', 'pruneOrphanBlobs']);

export function createArtifactRegistryHandler(service: ArtifactRegistryService, resolveProjectRoot: (projectId: string) => string | null): (method: unknown, input: unknown) => Promise<unknown> {
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) throw new Error(`Operación desconocida: ${String(method)}`);
      rejectUnsafeIpcInput(input, ['projectRoot', 'rootDir', 'filePath']);
      switch (method) {
        case 'getSnapshot': {
          const snap = await service.getSnapshot();
          return snap && typeof snap === 'object' && typeof snap.registryPath === 'string'
            ? { ...snap, registryPath: maskIpcPath(snap.registryPath) }
            : snap;
        }
        case 'countByProject': {
          const { projectId } = asRecord(input);
          if (typeof projectId !== 'string' || !projectId || projectId.trim() !== projectId) throw new Error('Se requiere un proyecto válido.');
          return await service.countByProject(projectId);
        }
        case 'listArtifacts': {
          const filter = input === undefined ? undefined : asRecord(input);
          if (filter && 'projectId' in filter && filter.projectId !== null &&
              (typeof filter.projectId !== 'string' || !filter.projectId || filter.projectId.trim() !== filter.projectId)) {
            throw new Error('Elige un proyecto válido o la vista sin proyecto.');
          }
          if (filter && filter.sha256 !== undefined && typeof filter.sha256 !== 'string') throw new Error('sha256 debe ser texto.');
          return await service.listArtifacts(filter as ArtifactQueryFilter | undefined);
        }
        case 'getArtifact': case 'verifyArtifact': case 'deleteArtifact': {
          const id = typeof input === 'string' ? input : asRecord(input).id;
          if (typeof id !== 'string' || !id.trim()) throw new Error('Se requiere id válido.');
          if (method === 'getArtifact') return await service.getArtifact(id.trim());
          if (method === 'verifyArtifact') return await service.verifyArtifact(id.trim());
          return await service.deleteArtifact(id.trim());
        }
        case 'pruneOrphanBlobs':
          return await service.pruneOrphanBlobs();
        case 'storeProjectFile': {
          const value = asRecord(input);
          const { projectId, relativePath: rawRelativePath, ...rest } = value;
          const relativePath = typeof rawRelativePath === 'string' ? rawRelativePath.trim() : rawRelativePath;
          if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Se requiere projectId válido.');
          if (typeof relativePath !== 'string' || !relativePath.trim() || isAbsolute(relativePath) || win32.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath) || /[\x00-\x1f\x7f]/.test(relativePath) || relativePath.split(/[\\/]/).includes('..')) throw new Error('Se requiere relativePath seguro.');
          // Antes de tocar el disco: una ruta reservada inexistente no se delata con ENOENT ni con la ruta física.
          if (isSensitiveProjectPath(relativePath)) throw new Error('Ruta reservada del proyecto.');
          const root = resolveProjectRoot(projectId.trim());
          if (!root) throw new Error('Proyecto desconocido.');
          const candidate = resolve(root, relativePath);
          if (!isPathWithinRoot(root, candidate, { allowRoot: false })) throw new Error('Ruta fuera del proyecto.');
          try { assertNoSymlinkSegments(root); assertNoSymlinkSegments(candidate); } catch (error) {
            // Mensaje fijo: el error del sistema incluiría la ruta absoluta del equipo.
            const code = (error as NodeJS.ErrnoException | null)?.code;
            throw new Error(code === 'ENOENT' ? 'El archivo no existe en el proyecto.' : 'La ruta no es un archivo local seguro del proyecto.');
          }
          try { assertCanonicalProjectPath(root, candidate); } catch { throw new Error('La ruta usa un alias del sistema de archivos.'); }
          return await service.storeFromFile({ ...rest, filePath: candidate, projectId: projectId.trim() } as unknown as StoreArtifactFromFileInput);
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de artefactos.');
    }
  };
}
