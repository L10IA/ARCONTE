import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import type {
  CheckDeliverableCoherenceInput,
  CreateQaPlanInput,
  OpenDisagreementInput,
  RecordQaEvidenceInput,
  ResolveDisagreementInput,
} from '../../../../../packages/contracts/src/qa.ts';
import type { QaFactoryService } from '../../../../../packages/core/src/qa-factory-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  maskSnapshotStatePath,
  optionalProjectId,
  rejectIpcProjectRoot,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const QA_FACTORY_METHODS = new Set([
  'getSnapshot',
  'createQaPlan',
  'recordQaEvidence',
  'checkDeliverableCoherence',
  'openDisagreement',
  'resolveDisagreementWithEvidence',
]);

export function registerQaFactory(assertSender: AssertSender, qaFactory: QaFactoryService): void {
  handleDesktopIpc(ipcMain, desktopChannels.qaFactory, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !QA_FACTORY_METHODS.has(method)) {
        throw new Error(`Operación de QA Factory desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await qaFactory.getSnapshot(optionalProjectId(input)));
        case 'createQaPlan':
          return maskSnapshotStatePath(await qaFactory.createQaPlan(asRecord(input) as unknown as CreateQaPlanInput));
        case 'recordQaEvidence':
          return maskSnapshotStatePath(
            await qaFactory.recordQaEvidence(asRecord(input) as unknown as RecordQaEvidenceInput),
          );
        case 'checkDeliverableCoherence': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'qa-factory:unsafe-project-root');
          return maskSnapshotStatePath(
            await qaFactory.checkDeliverableCoherence(payload as unknown as CheckDeliverableCoherenceInput),
          );
        }
        case 'openDisagreement':
          return maskSnapshotStatePath(
            await qaFactory.openDisagreement(asRecord(input) as unknown as OpenDisagreementInput),
          );
        case 'resolveDisagreementWithEvidence':
          return maskSnapshotStatePath(
            await qaFactory.resolveDisagreementWithEvidence(asRecord(input) as unknown as ResolveDisagreementInput),
          );
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de QA Factory.');
    }
  });
}
