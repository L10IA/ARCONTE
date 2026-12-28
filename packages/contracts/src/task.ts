export interface AcceptanceCriterion { id: string; description: string; required: boolean }

export interface TaskSpec {
  objective?: string;
  acceptanceCriteria?: AcceptanceCriterion[];
  dependencies?: string[];
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  assignee?: string;
  acceptancePolicy?: 'required-criteria' | 'human-review';
  completed?: boolean;
  completedAt?: string | null;
}

export interface UpdateTaskInput {
  title?: string;
  completed?: boolean;
  objective?: string;
}

export interface CreateTaskInput extends TaskSpec {
  title: string;
  workspaceId: string;
}

export interface Task extends CreateTaskInput {
  schemaVersion: 1;
  id: string;
  createdAt: string;
}

export const runStatuses = [
  'queued', 'running', 'waiting-input', 'waiting-approval', 'waiting-quota',
  'verifying', 'succeeded', 'failed', 'interrupted', 'cancelled',
] as const;

export type RunStatus = typeof runStatuses[number];

export interface ProjectDispatchReceipt {
  runId: string;
  taskId: string;
  status: RunStatus;
  createdAt: string;
  unconfirmed: boolean;
}

export interface Run {
  schemaVersion: 1;
  id: string;
  taskId: string;
  profileId: string;
  nativeSessionId: string | null;
  status: RunStatus;
  revision: number;
  checkpoint?: RunCheckpoint;
  controls?: RunControls;
}

export interface RunControls {
  dispatchRequestSha256?: string;
  workspaceId: string;
  contextBundleId: string;
  maxTurns: number;
  maxRepairCycles: number;
}

export interface RunOperation {
  key: string;
  payloadSha256: string;
  turnIndex: number;
  repairCycle: number;
}

export function isRunOperationKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && value.trim().length > 0;
}

export interface RunCheckpoint {
  attempt: number;
  turnIndex: number;
  lastCursor: string | null;
  pendingApprovalId: string | null;
  waitReason: string | null;
  contextBundleId: string;
}

export const evidenceStatuses = ['passed', 'failed', 'blocked', 'skipped', 'flaky', 'inconclusive'] as const;
export interface Evidence {
  runId: string;
  executor: string;
  caseId: string;
  status: typeof evidenceStatuses[number];
  examinedVersion: string;
  sourceSha256: string;
  sourceRelativePath?: string;
  stale: boolean;
}

export interface WorkScope {
  workspaceId?: string;
}
