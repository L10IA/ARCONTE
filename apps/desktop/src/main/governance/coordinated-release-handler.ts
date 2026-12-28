import { basename } from 'node:path';
import type { CreateCoordinatedDeliverySetInput, EvaluateExtendedCoherenceInput } from '../../../../../packages/contracts/src/coordinated-release.ts';
import type { CoordinatedReleaseService } from '../../../../../packages/core/src/coordinated-release-service.ts';
import { asRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

const methods = new Set(['getSnapshot', 'createCoordinatedDeliverySet', 'verifyCoordinatedCompatibility', 'evaluateExtendedCoherence']);
function projectRoot(value: Record<string, unknown>, resolveProjectRoot: (id: string) => string | null): string {
  if (typeof value.projectId !== 'string' || !value.projectId.trim()) throw new Error('Se requiere projectId válido.');
  const root = resolveProjectRoot(value.projectId.trim());
  if (!root) throw new Error('Proyecto desconocido.');
  return root;
}
export function createCoordinatedReleaseHandler(service: CoordinatedReleaseService, resolveProjectRoot: (projectId: string) => string | null): (method: unknown, input: unknown) => Promise<unknown> {
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) throw new Error(`Operación desconocida: ${String(method)}`);
      if (method === 'getSnapshot' && input !== undefined) throw new Error('Parametros invalidos.');
      rejectUnsafeIpcInput(input, ['projectRoot', 'rootDir', 'filePath', 'repoPath']);
      switch (method) {
        case 'getSnapshot': {
          const snap = await service.getSnapshot();
          return typeof snap === 'object' && snap !== null ? { ...snap, statePath: basename(snap.statePath) } : snap;
        }
        case 'createCoordinatedDeliverySet': {
          const value = asRecord(input);
          if (!Array.isArray(value.repos)) throw new Error('Se requiere repos válido.');
          const repos = value.repos.map(raw => {
            const repo = asRecord(raw);
            const repoPath = projectRoot(repo, resolveProjectRoot);
            const { projectId: _projectId, ...rest } = repo;
            return { ...rest, repoPath };
          });
          return await service.createCoordinatedDeliverySet({ ...value, repos } as unknown as CreateCoordinatedDeliverySetInput);
        }
        case 'verifyCoordinatedCompatibility': {
          const id = typeof input === 'string' ? input : asRecord(input).releaseId;
          if (typeof id !== 'string' || !id.trim()) throw new Error('Se requiere releaseId válido.');
          return await service.verifyCoordinatedCompatibility(id.trim());
        }
        case 'evaluateExtendedCoherence': {
          const value = asRecord(input);
          const rootDir = projectRoot(value, resolveProjectRoot);
          const { projectId: _projectId, ...rest } = value;
          return await service.evaluateExtendedCoherence({ ...rest, rootDir } as unknown as EvaluateExtendedCoherenceInput);
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de entrega coordinada.');
    }
  };
}
