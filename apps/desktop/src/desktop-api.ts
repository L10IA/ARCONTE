import { agentWorkspaceChannels, type AgentWorkspaceApi } from './desktop-api/agent-workspace.ts';
import { projectRecordsChannels, type ProjectRecordsApi } from './desktop-api/project-records.ts';
import { workbenchChannels, type WorkbenchApi } from './desktop-api/workbench.ts';
import { governanceChannels, type GovernanceApi } from './desktop-api/governance.ts';
import { executionChannels, type ExecutionApi } from './desktop-api/execution.ts';
import { systemBarChannels, desktopShellChannels, type DesktopShellApi } from './desktop-api/desktop-shell.ts';

export type { DesktopSnapshot } from './desktop-api/desktop-shell.ts';

export interface DesktopApi extends
  AgentWorkspaceApi,
  ProjectRecordsApi,
  WorkbenchApi,
  GovernanceApi,
  ExecutionApi,
  DesktopShellApi {}

export const desktopChannels = {
  ...agentWorkspaceChannels,
  ...projectRecordsChannels,
  ...workbenchChannels,
  ...governanceChannels,
  ...systemBarChannels,
  ...executionChannels,
  ...desktopShellChannels,
} as const;
