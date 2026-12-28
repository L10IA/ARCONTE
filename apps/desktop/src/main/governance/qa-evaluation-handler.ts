import { basename } from 'node:path';
import type { RegisterAiEvalRubricInput, RegisterAiEvalDatasetInput, RecordAiEvalRunInput, CompareQualityEfficiencyInput } from '../../../../../packages/contracts/src/qa-evaluation.ts';
import type { QaEvaluationService } from '../../../../../packages/core/src/qa-evaluation-service.ts';
import { asRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';
const methods = new Set(['getSnapshot', 'registerRubric', 'registerDataset', 'recordEvalRun', 'compareVariants']);
export function createQaEvaluationHandler(service: QaEvaluationService): (method: unknown, input: unknown) => Promise<unknown> {
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) throw new Error(`Operación desconocida: ${String(method)}`);
      if (method === 'getSnapshot' && input !== undefined) throw new Error('Parametros invalidos.');
      rejectUnsafeIpcInput(input, ['projectRoot', 'rootDir', 'filePath']);
      switch (method) {
        case 'getSnapshot': {
          const snap = await service.getSnapshot();
          return typeof snap === 'object' && snap !== null ? { ...snap, statePath: basename(snap.statePath) } : snap;
        }
        case 'registerRubric': return await service.registerRubric(asRecord(input) as unknown as RegisterAiEvalRubricInput);
        case 'registerDataset': return await service.registerDataset(asRecord(input) as unknown as RegisterAiEvalDatasetInput);
        case 'recordEvalRun': return await service.recordEvalRun(asRecord(input) as unknown as RecordAiEvalRunInput);
        case 'compareVariants': return await service.compareVariants(asRecord(input) as unknown as CompareQualityEfficiencyInput);
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de evaluación de calidad.');
    }
  };
}
