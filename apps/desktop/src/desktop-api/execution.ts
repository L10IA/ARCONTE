import type { TeamExecutionApi } from '../../../../packages/contracts/src/team-execution.ts';
import type { VisualStudioApi } from '../../../../packages/contracts/src/visual-studio.ts';
import type { WorkQueueApi } from '../../../../packages/contracts/src/work-queue.ts';
import type { WorkflowStudioApi } from '../../../../packages/contracts/src/workflow-studio.ts';

export interface ExecutionApi {
  teamExecution: TeamExecutionApi;
  visualStudio: VisualStudioApi;
  workQueue: WorkQueueApi;
  workflowStudio: WorkflowStudioApi;
}

export const executionChannels = {
  teamExecution: 'arconte:team-execution',
  visualStudio: 'arconte:visual-studio',
  workQueue: 'arconte:work-queue',
  workflowStudio: 'arconte:workflow-studio',
} as const;
