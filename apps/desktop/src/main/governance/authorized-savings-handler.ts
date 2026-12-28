import { AuthorizedSavingsError } from '../../../../../packages/contracts/src/authorized-savings.ts';
import {
  savingsTechniqueIds,
  type AuthorizedSavingsApi,
  type GrantSavingsAuthorizationInput,
  type RecordSavingsComparisonInput,
  type RevokeSavingsAuthorizationInput,
  type SavingsRunMeasurement,
  type SavingsTechniqueId,
} from '../../../../../packages/contracts/src/authorized-savings.ts';

import {
  asRecord,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const methods = new Set([
  'listTechniques',
  'getSnapshot',
  'isAuthorized',
  'grantAuthorization',
  'revokeAuthorization',
  'recordComparison',
  'getProjectSummary',
]);
const EXTRA_FORBIDDEN = ['projectRoot', 'rootDir', 'filePath'] as const;
const techniqueSet = new Set<string>(savingsTechniqueIds);
const outcomeSet = new Set(['passed', 'degraded', 'failed']);
const maskedStatePath = 'authorized-savings-v1.json';

function invalid(message = 'Parámetros inválidos.'): never {
  throw new AuthorizedSavingsError('invalid-input', message);
}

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

function techniqueId(value: unknown): SavingsTechniqueId {
  if (typeof value !== 'string' || !techniqueSet.has(value)) invalid('Técnica de ahorro desconocida.');
  return value as SavingsTechniqueId;
}

function nonNegInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(`${field} debe ser entero >= 0.`);
  return value;
}

function validateMeasurementInput(raw: unknown, label: string): SavingsRunMeasurement {
  const obj = record(raw);
  fields(obj, ['runId', 'inputTokens', 'outputTokens', 'cachedTokens', 'durationMs', 'functionalOutcome', 'evidenceRef']);
  const runId = id(obj.runId);
  const inputTokens = nonNegInt(obj.inputTokens, `${label}.inputTokens`);
  const outputTokens = nonNegInt(obj.outputTokens, `${label}.outputTokens`);
  const durationMs = nonNegInt(obj.durationMs, `${label}.durationMs`);
  if (typeof obj.functionalOutcome !== 'string' || !outcomeSet.has(obj.functionalOutcome)) invalid(`${label}.functionalOutcome inválido.`);
  if (obj.cachedTokens !== undefined) nonNegInt(obj.cachedTokens, `${label}.cachedTokens`);
  if (obj.evidenceRef !== undefined && obj.evidenceRef !== null && typeof obj.evidenceRef !== 'string') invalid(`${label}.evidenceRef inválido.`);
  return {
    runId,
    inputTokens,
    outputTokens,
    durationMs,
    functionalOutcome: obj.functionalOutcome as SavingsRunMeasurement['functionalOutcome'],
    ...(obj.cachedTokens !== undefined ? { cachedTokens: obj.cachedTokens as number } : {}),
    ...(obj.evidenceRef !== undefined ? { evidenceRef: obj.evidenceRef as string | null } : {}),
  };
}

function safeError(error: unknown): Error {
  return sanitizeIpcError(error, 'No se pudo completar la operación de ahorro autorizado.', {
    preserveErrorClasses: [AuthorizedSavingsError],
  });
}

export function createAuthorizedSavingsHandler(
  service: AuthorizedSavingsApi,
  getKnownProjectIds: () => string[],
): (method: unknown, input?: unknown) => Promise<unknown> {
  let queue: Promise<unknown> = Promise.resolve();
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) invalid('Operación desconocida.');
      rejectUnsafeIpcInput(input, EXTRA_FORBIDDEN, {
        onError: msg => new AuthorizedSavingsError('invalid-input', msg),
      });

      let snapshotProjectId: string | undefined;
      let queryPair: { projectId: string; techniqueId: SavingsTechniqueId } | undefined;
      let grantInput: GrantSavingsAuthorizationInput | undefined;
      let revokeInput: RevokeSavingsAuthorizationInput | undefined;
      let comparisonInput: RecordSavingsComparisonInput | undefined;
      let summaryProjectId: string | undefined;

      if (method === 'listTechniques') {
        if (input !== undefined && input !== null) invalid();
      } else if (method === 'getSnapshot') {
        if (input !== undefined && input !== null) {
          if (typeof input === 'string') {
            snapshotProjectId = id(input);
          } else {
            const obj = record(input);
            fields(obj, ['projectId']);
            if (obj.projectId !== undefined) snapshotProjectId = id(obj.projectId);
          }
        }
      } else if (method === 'isAuthorized') {
        const obj = record(input);
        fields(obj, ['projectId', 'techniqueId']);
        queryPair = { projectId: id(obj.projectId), techniqueId: techniqueId(obj.techniqueId) };
      } else if (method === 'grantAuthorization') {
        const obj = record(input);
        fields(obj, ['projectId', 'techniqueId', 'grantedBy', 'maxContextTrimRatio']);
        const projectId = id(obj.projectId);
        const tid = techniqueId(obj.techniqueId);
        if (obj.grantedBy !== undefined && typeof obj.grantedBy !== 'string') invalid('grantedBy debe ser texto.');
        if (
          obj.maxContextTrimRatio !== undefined &&
          (typeof obj.maxContextTrimRatio !== 'number' || !Number.isFinite(obj.maxContextTrimRatio) || obj.maxContextTrimRatio <= 0 || obj.maxContextTrimRatio > 0.9)
        ) {
          invalid('maxContextTrimRatio inválido.');
        }
        grantInput = {
          projectId,
          techniqueId: tid,
          ...(obj.grantedBy !== undefined ? { grantedBy: obj.grantedBy } : {}),
          ...(obj.maxContextTrimRatio !== undefined ? { maxContextTrimRatio: obj.maxContextTrimRatio } : {}),
        };
      } else if (method === 'revokeAuthorization') {
        const obj = record(input);
        fields(obj, ['projectId', 'techniqueId', 'reason']);
        const projectId = id(obj.projectId);
        const tid = techniqueId(obj.techniqueId);
        if (obj.reason !== undefined && typeof obj.reason !== 'string') invalid('reason debe ser texto.');
        revokeInput = {
          projectId,
          techniqueId: tid,
          ...(obj.reason !== undefined ? { reason: obj.reason } : {}),
        };
      } else if (method === 'recordComparison') {
        const obj = record(input);
        fields(obj, ['projectId', 'techniqueId', 'evaluationSuiteId', 'baseline', 'optimized', 'notes']);
        const projectId = id(obj.projectId);
        const tid = techniqueId(obj.techniqueId);
        const evaluationSuiteId = id(obj.evaluationSuiteId);
        if (obj.notes !== undefined && typeof obj.notes !== 'string') invalid('notes debe ser texto.');
        comparisonInput = {
          projectId,
          techniqueId: tid,
          evaluationSuiteId,
          baseline: validateMeasurementInput(obj.baseline, 'baseline'),
          optimized: validateMeasurementInput(obj.optimized, 'optimized'),
          ...(obj.notes !== undefined ? { notes: obj.notes } : {}),
        };
      } else if (method === 'getProjectSummary') {
        if (typeof input === 'string') {
          summaryProjectId = id(input);
        } else {
          const obj = record(input);
          fields(obj, ['projectId']);
          summaryProjectId = id(obj.projectId);
        }
      }

      const run = async (): Promise<unknown> => {
        const known = new Set(getKnownProjectIds());
        const assertKnownProject = (projectId: string) => {
          if (!known.has(projectId)) throw new AuthorizedSavingsError('invalid-input', 'Proyecto no autorizado o desconocido.');
        };

        switch (method) {
          case 'listTechniques':
            return service.listTechniques();
          case 'getSnapshot': {
            if (snapshotProjectId && !known.has(snapshotProjectId)) {
              const techniques = await service.listTechniques();
              return {
                schemaVersion: 1,
                statePath: maskedStatePath,
                updatedAt: new Date().toISOString(),
                techniques,
                authorizations: [],
                comparisons: [],
              };
            }
            const snapshot = await service.getSnapshot(snapshotProjectId);
            return {
              ...snapshot,
              statePath: maskedStatePath,
              authorizations: snapshot.authorizations.filter(item => known.has(item.projectId)),
              comparisons: snapshot.comparisons.filter(item => known.has(item.projectId)),
            };
          }
          case 'isAuthorized':
            assertKnownProject(queryPair!.projectId);
            return service.isAuthorized(queryPair!.projectId, queryPair!.techniqueId);
          case 'grantAuthorization':
            assertKnownProject(grantInput!.projectId);
            return service.grantAuthorization(grantInput!);
          case 'revokeAuthorization':
            assertKnownProject(revokeInput!.projectId);
            return service.revokeAuthorization(revokeInput!);
          case 'recordComparison':
            assertKnownProject(comparisonInput!.projectId);
            return service.recordComparison(comparisonInput!);
          case 'getProjectSummary':
            assertKnownProject(summaryProjectId!);
            return service.getProjectSummary(summaryProjectId!);
        }
      };

      const current = queue.catch(() => undefined).then(run);
      queue = current;
      return await current;
    } catch (error) {
      throw safeError(error);
    }
  };
}
