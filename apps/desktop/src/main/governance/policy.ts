import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
import type {
  CreateWorkflowInput,
  GrantPermissionInput,
  PolicyEvaluateInput,
  RecordImplementationInput,
  RecordQuotaInput,
  RevokePermissionInput,
  SetWorkflowWaitInput,
  SimulatePolicyChangeInput,
  VerifyReviewWorkflowInput,
} from '../../../../../packages/contracts/src/policy-broker.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  maskSnapshotStatePath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const { ipcMain } = electron;

const POLICY_METHODS = new Set([
  'getSnapshot',
  'grantPermission',
  'revokePermission',
  'evaluateAccess',
  'simulatePolicyChange',
  'createWorkflow',
  'recordImplementation',
  'verifyAndReviewWorkflow',
  'setWorkflowWaitState',
  'recordQuotaObservation',
]);

export function registerPolicy(assertSender: AssertSender, policy: PolicyBrokerService, ipc: Pick<IpcMain, 'handle'> = ipcMain): void {
  handleDesktopIpc(ipc, desktopChannels.policy, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !POLICY_METHODS.has(method)) {
        throw new Error(`Operación de permisos desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await policy.getSnapshot());
        case 'grantPermission':
          return maskSnapshotStatePath(await policy.grantPermission(asRecord(input) as unknown as GrantPermissionInput));
        case 'revokePermission':
          return maskSnapshotStatePath(await policy.revokePermission(asRecord(input) as unknown as RevokePermissionInput));
        case 'evaluateAccess':
          return await policy.evaluateAccess(asRecord(input) as unknown as PolicyEvaluateInput);
        case 'simulatePolicyChange':
          return await policy.simulatePolicyChange(asRecord(input) as unknown as SimulatePolicyChangeInput);
        case 'createWorkflow':
          return maskSnapshotStatePath(await policy.createWorkflow(asRecord(input) as unknown as CreateWorkflowInput));
        case 'recordImplementation':
          return maskSnapshotStatePath(await policy.recordImplementation(asRecord(input) as unknown as RecordImplementationInput));
        case 'verifyAndReviewWorkflow':
          return maskSnapshotStatePath(await policy.verifyAndReviewWorkflow(asRecord(input) as unknown as VerifyReviewWorkflowInput));
        case 'setWorkflowWaitState':
          return maskSnapshotStatePath(await policy.setWorkflowWaitState(asRecord(input) as unknown as SetWorkflowWaitInput));
        case 'recordQuotaObservation':
          return maskSnapshotStatePath(await policy.recordQuotaObservation(asRecord(input) as unknown as RecordQuotaInput));
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de permisos.');
    }
  });
}
