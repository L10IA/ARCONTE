import { ResearchExperimentError } from '../../../../../packages/contracts/src/research-experiment.ts';
import type { CreateExperimentInput, RecordExperimentResultInput, RecordTransformationInput, RegisterDatasetInput, ResearchExperimentApi } from '../../../../../packages/contracts/src/research-experiment.ts';
import {
  asRecord,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const methods = new Set(['getSnapshot', 'getExperiment', 'createExperiment', 'registerDataset', 'recordTransformation', 'recordResult', 'verifyDatasetsIntegrity', 'compareExperiments', 'exportNotebookMarkdown']);
const EXTRA_FORBIDDEN = ['projectRoot', 'rootDir', 'filePath'] as const;
const experimentStatusSet = new Set(['draft', 'running', 'completed', 'archived']);
const experimentVerdictSet = new Set(['pending', 'supported', 'refuted', 'inconclusive']);
const statePath = 'research-experiments-v1.json';

function invalid(message = 'Parámetros inválidos.'): never { throw new ResearchExperimentError('invalid-input', message); }
function record(value: unknown): Record<string, unknown> {
  return asRecord(value, invalid);
}
function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid();
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return invalid('Identificador inválido.');
  return value.trim();
}
function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') invalid(`${field} debe ser texto.`);
  return value;
}
function optionalNullableString(value: unknown, field: string): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') invalid(`${field} debe ser texto o nulo.`);
  return value;
}
function optionalSeed(value: unknown): string | number | null | undefined {
  if (value === undefined || value === null || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return invalid('seed inválida.');
}
function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) invalid(`${field} debe ser una lista de textos.`);
  return value as string[];
}
function optionalParameters(value: unknown): void {
  if (value === undefined) return;
  const obj = record(value);
  for (const val of Object.values(obj)) {
    if (val !== null && typeof val !== 'string' && typeof val !== 'boolean' && (typeof val !== 'number' || !Number.isFinite(val))) {
      invalid('parameters contiene valores inválidos.');
    }
  }
}
function experimentId(value: unknown): string {
  if (typeof value === 'string') return id(value);
  const obj = record(value);
  fields(obj, ['experimentId']);
  return id(obj.experimentId);
}
function safeError(error: unknown): Error {
  return sanitizeIpcError(error, 'No se pudo completar la operación de experimentos.', {
    preserveErrorClasses: [ResearchExperimentError],
  });
}
function validateCreateInput(value: Record<string, unknown>): CreateExperimentInput {
  fields(value, ['projectId', 'title', 'hypothesis', 'method', 'seed', 'parameters', 'environment', 'status']);
  const projectId = id(value.projectId);
  id(value.title); id(value.hypothesis); id(value.method);
  optionalSeed(value.seed);
  optionalParameters(value.parameters);
  if (value.status !== undefined && (typeof value.status !== 'string' || !experimentStatusSet.has(value.status))) invalid('status inválido.');
  const env = record(value.environment);
  fields(env, ['runtime', 'os', 'dependencies', 'hardwareNotes']);
  id(env.runtime);
  optionalString(env.os, 'environment.os');
  optionalString(env.hardwareNotes, 'environment.hardwareNotes');
  const deps = record(env.dependencies);
  for (const val of Object.values(deps)) if (typeof val !== 'string') invalid('environment.dependencies inválido.');
  return { ...value, projectId } as unknown as CreateExperimentInput;
}
function validateMutationInput(method: 'registerDataset' | 'recordTransformation' | 'recordResult', value: Record<string, unknown>, experiment: string): unknown {
  if (method === 'registerDataset') {
    fields(value, ['experimentId', 'label', 'version', 'sha256', 'relativePath', 'artifactId', 'byteSize']);
    id(value.label); id(value.version);
    optionalString(value.sha256, 'sha256');
    optionalString(value.relativePath, 'relativePath');
    optionalNullableString(value.artifactId, 'artifactId');
    if (value.byteSize !== undefined && (typeof value.byteSize !== 'number' || !Number.isSafeInteger(value.byteSize) || value.byteSize < 0)) invalid('byteSize inválido.');
    return { ...value, experimentId: experiment } as unknown as RegisterDatasetInput;
  }
  if (method === 'recordTransformation') {
    fields(value, ['experimentId', 'name', 'description', 'inputSha256s', 'outputSha256', 'parameters', 'seed', 'scriptRef']);
    id(value.name); id(value.description); id(value.outputSha256);
    stringArray(value.inputSha256s, 'inputSha256s');
    optionalParameters(value.parameters);
    optionalSeed(value.seed);
    optionalNullableString(value.scriptRef, 'scriptRef');
    return { ...value, experimentId: experiment } as unknown as RecordTransformationInput;
  }
  fields(value, ['experimentId', 'verdict', 'metrics', 'outputArtifactSha256s', 'notes', 'markCompleted']);
  if (typeof value.verdict !== 'string' || !experimentVerdictSet.has(value.verdict)) invalid('verdict inválido.');
  const metrics = record(value.metrics);
  for (const val of Object.values(metrics)) if (typeof val !== 'number' || !Number.isFinite(val)) invalid('metrics inválido.');
  if (value.outputArtifactSha256s !== undefined) stringArray(value.outputArtifactSha256s, 'outputArtifactSha256s');
  optionalString(value.notes, 'notes');
  if (value.markCompleted !== undefined && typeof value.markCompleted !== 'boolean') invalid('markCompleted debe ser booleano.');
  return { ...value, experimentId: experiment } as unknown as RecordExperimentResultInput;
}
export function createResearchExperimentHandler(service: ResearchExperimentApi, getKnownProjectIds: () => string[]): (method: unknown, input?: unknown) => Promise<unknown> {
  let queue: Promise<unknown> = Promise.resolve();
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) invalid('Operación desconocida.');
      rejectUnsafeIpcInput(input, EXTRA_FORBIDDEN, {
        onError: msg => new ResearchExperimentError('invalid-input', msg),
      });
      let validatedSnapshotProjectId: string | undefined;
      let validatedCreate: CreateExperimentInput | undefined;
      if (method === 'getSnapshot' && input !== undefined && input !== null) {
        if (typeof input === 'string') {
          validatedSnapshotProjectId = id(input);
        } else {
          const obj = record(input);
          fields(obj, ['projectId']);
          if (obj.projectId !== undefined) validatedSnapshotProjectId = id(obj.projectId);
        }
      } else if (method === 'createExperiment') {
        validatedCreate = validateCreateInput(record(input));
      } else if (method === 'getExperiment' || method === 'verifyDatasetsIntegrity' || method === 'exportNotebookMarkdown') {
        experimentId(input);
      } else if (method === 'registerDataset' || method === 'recordTransformation' || method === 'recordResult') {
        const value = record(input);
        validateMutationInput(method, value, id(value.experimentId));
      } else if (method === 'compareExperiments') {
        const value = record(input);
        fields(value, ['experimentIdA', 'experimentIdB']);
        id(value.experimentIdA); id(value.experimentIdB);
      }
      const run = async (): Promise<unknown> => {
        const known = new Set(getKnownProjectIds());
        const authorize = async (experiment: string) => {
          const found = await service.getExperiment(experiment);
          if (!known.has(found.projectId)) throw new ResearchExperimentError('not-found', 'Experimento no encontrado.');
          return found;
        };
        switch (method) {
          case 'getSnapshot': {
            if (validatedSnapshotProjectId && !known.has(validatedSnapshotProjectId)) return { schemaVersion: 1, statePath, updatedAt: new Date().toISOString(), totalCount: 0, experiments: [] };
            const snapshot = await service.getSnapshot(validatedSnapshotProjectId);
            const experiments = snapshot.experiments.filter(item => known.has(item.projectId));
            return { ...snapshot, statePath, experiments, totalCount: experiments.length };
          }
          case 'createExperiment': {
            if (!known.has(validatedCreate!.projectId)) throw new ResearchExperimentError('invalid-input', 'Proyecto no autorizado o desconocido.');
            return service.createExperiment(validatedCreate!);
          }
          case 'getExperiment': return authorize(experimentId(input));
          case 'verifyDatasetsIntegrity': {
            const experiment = experimentId(input); await authorize(experiment);
            return service.verifyDatasetsIntegrity(experiment);
          }
          case 'exportNotebookMarkdown': {
            const experiment = experimentId(input); await authorize(experiment);
            return service.exportNotebookMarkdown(experiment);
          }
          case 'registerDataset':
          case 'recordTransformation':
          case 'recordResult': {
            const value = record(input); const experiment = id(value.experimentId); await authorize(experiment);
            const normalized = validateMutationInput(method, value, experiment);
            if (method === 'registerDataset') return service.registerDataset(normalized as RegisterDatasetInput);
            if (method === 'recordTransformation') return service.recordTransformation(normalized as RecordTransformationInput);
            return service.recordResult(normalized as RecordExperimentResultInput);
          }
          case 'compareExperiments': {
            const value = record(input); const a = id(value.experimentIdA); const b = id(value.experimentIdB);
            await authorize(a); await authorize(b);
            return service.compareExperiments(a, b);
          }
        }
      };
      const current = queue.catch(() => undefined).then(run);
      queue = current;
      return await current;
    } catch (error) { throw safeError(error); }
  };
}
