import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import type {
  AnalyzeFileImpactInput,
  ApproveStepGateInput,
  ChooseComparisonBranchInput,
  CompleteWorkflowStepInput,
  CreateImplementationFromEgmInput,
  CreateWorkflowTemplateInput,
  DecideEgmRunInput,
  InstantiateWorkflowRunInput,
  RunEgmWorkflowInput,
  RunParallelComparisonInput,
  SaveEgmConfigInput,
  StartWorkflowStepInput,
} from '../../../../../packages/contracts/src/workflow-studio.ts';
import type { WorkflowStudioService } from '../../../../../packages/core/src/workflow-studio-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  maskSnapshotStatePath,
  rejectIpcProjectRoot,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const WORKFLOW_STUDIO_METHODS = new Set([
  'getSnapshot',
  'createTemplate',
  'instantiateWorkflow',
  'startStep',
  'completeStep',
  'approveStepGate',
  'runParallelComparison',
  'chooseComparisonBranch',
  'analyzeFileImpact',
  'saveEgmConfig',
  'runEgmWorkflow',
  'decideEgmRun',
  'createImplementationFromEgm',
]);

export function registerWorkflowStudio(
  assertSender: AssertSender,
  workflowStudio: WorkflowStudioService,
): void {
  handleDesktopIpc(ipcMain, desktopChannels.workflowStudio, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !WORKFLOW_STUDIO_METHODS.has(method)) {
        throw new Error(`Operación de flujos E7 desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await workflowStudio.getSnapshot());
        case 'createTemplate':
          return maskSnapshotStatePath(
            await workflowStudio.createTemplate(asRecord(input) as unknown as CreateWorkflowTemplateInput),
          );
        case 'instantiateWorkflow':
          return maskSnapshotStatePath(
            await workflowStudio.instantiateWorkflow(asRecord(input) as unknown as InstantiateWorkflowRunInput),
          );
        case 'startStep':
          return maskSnapshotStatePath(
            await workflowStudio.startStep(asRecord(input) as unknown as StartWorkflowStepInput),
          );
        case 'completeStep':
          return maskSnapshotStatePath(
            await workflowStudio.completeStep(asRecord(input) as unknown as CompleteWorkflowStepInput),
          );
        case 'approveStepGate':
          return maskSnapshotStatePath(
            await workflowStudio.approveStepGate(asRecord(input) as unknown as ApproveStepGateInput),
          );
        case 'runParallelComparison':
          return maskSnapshotStatePath(
            await workflowStudio.runParallelComparison(asRecord(input) as unknown as RunParallelComparisonInput),
          );
        case 'chooseComparisonBranch':
          return maskSnapshotStatePath(
            await workflowStudio.chooseComparisonBranch(asRecord(input) as unknown as ChooseComparisonBranchInput),
          );
        case 'analyzeFileImpact': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'workflow-studio:unsafe-project-root');
          return maskSnapshotStatePath(
            await workflowStudio.analyzeFileImpact(payload as unknown as AnalyzeFileImpactInput),
          );
        }
        case 'saveEgmConfig': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'workflow-studio:unsafe-project-root');
          return maskSnapshotStatePath(
            await workflowStudio.saveEgmConfig(payload as unknown as SaveEgmConfigInput),
          );
        }
        case 'runEgmWorkflow': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'workflow-studio:unsafe-project-root');
          return maskSnapshotStatePath(
            await workflowStudio.runEgmWorkflow(payload as unknown as RunEgmWorkflowInput),
          );
        }
        case 'decideEgmRun':
          return maskSnapshotStatePath(
            await workflowStudio.decideEgmRun(asRecord(input) as unknown as DecideEgmRunInput),
          );
        case 'createImplementationFromEgm':
          return maskSnapshotStatePath(
            await workflowStudio.createImplementationFromEgm(
              asRecord(input) as unknown as CreateImplementationFromEgmInput,
            ),
          );
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de flujos E7.');
    }
  });
}
