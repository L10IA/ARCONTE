import type { PolicyAgentId } from './policy-broker.ts';

export interface LeaseOwner {
  workspaceId: string;
  runId: string;
  agentId: string;
}

export interface LeaseRequest extends LeaseOwner {
  projectRoot: string;
  ttlMs: number;
  nativeSessionId?: string;
  heavy?: boolean;
  baseSha256?: string;
  baseVersion?: string;
}

export interface LeaseProof extends LeaseOwner {
  fencingToken: number;
}

export function toLeaseProof({ workspaceId, runId, agentId, fencingToken }: LeaseProof): LeaseProof {
  return { workspaceId, runId, agentId, fencingToken };
}

export interface WorkspaceLease extends LeaseProof {
  projectRoot: string;
  expiresAt: number;
  nativeSessionId: string | null;
  heavy: boolean;
  baseSha256: string | null;
  baseVersion: string | null;
  stale: boolean;
}

export const workQueuePriorities = ['urgent', 'high', 'normal', 'low'] as const;
export type WorkQueuePriority = typeof workQueuePriorities[number];

export const workQueueStatuses = [
  'queued',
  'ready',
  'running',
  'waiting-permission',
  'waiting-input',
  'waiting-quota',
  'completed',
  'failed',
  'cancelled',
] as const;
export type WorkQueueStatus = typeof workQueueStatuses[number];

export const workQueueWaitingStatuses = [
  'waiting-permission',
  'waiting-input',
  'waiting-quota',
] as const;

export const restorePointLimits = {
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
} as const;

export interface WorkQueueItem {
  leaseOwner?: LeaseOwner;
  id: string;
  projectId: string;
  taskId: string | null;
  title: string;
  priority: WorkQueuePriority;
  dependsOn: string[];
  worktreeKey: string;
  assignedAgent: PolicyAgentId;
  status: WorkQueueStatus;
  incompleteWork: boolean;
  waitReason: string | null;
  resultNote: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RestorePointFileEntry {
  relativePath: string;
  existed: boolean;
  sha256: string | null;
  sizeBytes: number;
  blobRelativePath: string | null;
}

export interface TaskRestorePointManifest {
  restorePointId: string;
  schemaVersion: 1;
  queueItemId: string;
  projectId: string;
  projectRoot: string;
  label: string;
  createdAt: string;
  totalBytes: number;
  files: RestorePointFileEntry[];
  manifestSha256: string;
}

export interface EnqueueWorkItemInput {
  id?: string;
  projectId: string;
  taskId?: string | null;
  title: string;
  priority?: WorkQueuePriority;
  dependsOn?: string[];
  worktreeKey: string;
  assignedAgent: PolicyAgentId;
}

export interface ClaimNextReadyInput {
  worktreeKey?: string;
  agentId?: PolicyAgentId;
  lease?: Omit<LeaseRequest, 'projectRoot' | 'agentId' | 'workspaceId'>;
}

export interface ClaimNextReadyResult {
  lease?: WorkspaceLease;
  snapshot: WorkQueueSnapshot;
  claimed: WorkQueueItem | null;
  blockedByRunningWorktree: boolean;
  reason: string;
}

export interface UpdateWorkItemStatusInput {
  lease?: LeaseProof;
  queueItemId: string;
  status: WorkQueueStatus;
  waitReason?: string;
  resultNote?: string;
}

export interface CreateTaskRestorePointInput {
  lease?: LeaseProof;
  queueItemId: string;
  projectRoot?: string;
  relativePaths: string[];
  label?: string;
}

export interface RestoreTaskPointInput {
  lease?: LeaseProof;
  restorePointId: string;
  projectRoot?: string;
}

export interface RestoreTaskPointResult {
  restorePointId: string;
  preRestorePointId: string;
  restoredAt: string;
  restoredFiles: number;
  detail: string;
}

export interface WorkQueueSnapshot {
  statePath: string;
  restorePointsRoot: string;
  updatedAt: string;
  incompleteWork: boolean;
  incompleteCount: number;
  items: WorkQueueItem[];
  waitingItems: WorkQueueItem[];
  restorePoints: TaskRestorePointManifest[];
}

export interface WorkQueueApi {
  getSnapshot(projectId?: string): Promise<WorkQueueSnapshot>;
  enqueueTask(input: EnqueueWorkItemInput): Promise<{ snapshot: WorkQueueSnapshot; item: WorkQueueItem }>;
  claimNextReady(input?: ClaimNextReadyInput): Promise<ClaimNextReadyResult>;
  updateTaskStatus(
    input: UpdateWorkItemStatusInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; item: WorkQueueItem }>;
  createTaskRestorePoint(
    input: CreateTaskRestorePointInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; restorePoint: TaskRestorePointManifest }>;
  restoreTaskPoint(
    input: RestoreTaskPointInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; result: RestoreTaskPointResult }>;
}
