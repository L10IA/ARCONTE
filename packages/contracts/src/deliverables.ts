import type { PolicyAgentId } from './policy-broker.ts';
import type { StructuredTextDiff } from './workflow-studio.ts';

export const deliverableFormats = ['markdown', 'text', 'json', 'csv'] as const;
export type DeliverableFormat = typeof deliverableFormats[number];

export const deliverableMaxBytes = 256 * 1024;

export type DeliverableProvenanceKind =
  | 'user-authored'
  | 'agent-generated'
  | 'hybrid-edited'
  | 'imported-untrusted';

export interface DeliverableProvenance {
  kind: DeliverableProvenanceKind;
  agentId: PolicyAgentId | null;
  model: string | null;
  sourceRunId: string | null;
  sourceNote: string;
  authority: 'local-authored' | 'imported-untrusted';
}

export interface DeliverableVersion {
  version: number;
  createdAt: string;
  author: string;
  summary: string;
  contentSha256: string;
  byteLength: number;
  provenance: DeliverableProvenance;
  snapshotPath: string;
}

export type DeliverableOutcomeStatus = 'pending' | 'met' | 'missed' | 'inconclusive';

export interface DeliverableSourceWatch {
  id: string;
  relativePath: string;
  lastObservedSha256: string;
  lastCheckedAt: string;
  status: 'in-sync' | 'changed' | 'missing';
  previousSha256: string | null;
  driftTaskId: string | null;
  driftTaskTitle: string | null;
  lastNotifiedDriftKey: string | null;
}

export interface DeliverableOutcomeRecord {
  id: string;
  metricName: string;
  unit: string;
  baselineValue: string;
  targetValue: string;
  checkDate: string;
  measuredValue: string | null;
  measuredAt: string | null;
  status: DeliverableOutcomeStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeliverableRecord {
  id: string;
  projectId: string;
  taskId: string | null;
  workflowRunId: string | null;
  title: string;
  relativePath: string;
  format: DeliverableFormat;
  currentVersion: number;
  currentSha256: string;
  versions: DeliverableVersion[];
  watchedSources: DeliverableSourceWatch[];
  outcomes: DeliverableOutcomeRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDeliverableSummary {
  id: string;
  projectId: string;
  title: string;
  currentVersion: number;
  sourceStatus: DeliverableSourceWatch['status'] | null;
}

export interface DeliverablesSnapshot {
  statePath: string;
  updatedAt: string;
  deliverables: DeliverableRecord[];
}

export interface CreateDeliverableInput {
  projectId: string;
  projectRoot?: string;
  taskId?: string | null;
  workflowRunId?: string | null;
  title: string;
  relativePath: string;
  format?: DeliverableFormat;
  content?: string;
  importFromDisk?: boolean;
  summary?: string;
  author?: string;
  provenance: DeliverableProvenance;
}

export interface ReadDeliverableResult {
  deliverable: DeliverableRecord;
  content: string;
  diskMatchesVersion: boolean;
  currentDiskSha256: string | null;
}

export interface SaveDeliverableEditInput {
  deliverableId: string;
  expectedVersion: number;
  expectedDiskSha256?: string;
  mode: 'replace-content' | 'patch-range';
  content?: string;
  startLine?: number;
  endLine?: number;
  replacement?: string;
  summary: string;
  author?: string;
  provenance: DeliverableProvenance;
}

export interface SaveDeliverableEditResult {
  snapshot: DeliverablesSnapshot;
  deliverable: DeliverableRecord;
  diff: StructuredTextDiff;
}

export interface RestoreDeliverableVersionInput {
  deliverableId: string;
  targetVersion: number;
  expectedVersion: number;
  expectedDiskSha256?: string;
  summary?: string;
  author?: string;
}

export interface LinkDeliverableSourceInput {
  deliverableId: string;
  relativePath: string;
  authority?: string;
}

export interface CheckDeliverableSourcesInput {
  deliverableId: string;
  authority?: string;
}

export interface CheckDeliverableSourcesResult {
  snapshot: DeliverablesSnapshot;
  deliverable: DeliverableRecord;
  checkedCount: number;
  changedCount: number;
  missingCount: number;
  createdTasks: Array<{
    id: string;
    title: string;
    relativePath: string;
    previousSha256: string;
    currentSha256: string;
  }>;
}

export interface RecordDeliverableOutcomeInput {
  deliverableId: string;
  outcomeId?: string;
  metricName: string;
  unit?: string;
  baselineValue: string;
  targetValue: string;
  checkDate: string;
  measuredValue?: string | null;
  status?: DeliverableOutcomeStatus;
  notes?: string;
  authority?: string;
}

export interface DeliverablesApi {
  listProjectSummaries(projectId: string): Promise<ProjectDeliverableSummary[]>;
  getSnapshot(projectId?: string): Promise<DeliverablesSnapshot>;
  createDeliverable(input: CreateDeliverableInput): Promise<{ snapshot: DeliverablesSnapshot; deliverable: DeliverableRecord }>;
  readDeliverableContent(deliverableId: string): Promise<ReadDeliverableResult>;
  saveBoundedEdit(input: SaveDeliverableEditInput): Promise<SaveDeliverableEditResult>;
  getVersionContent(deliverableId: string, version: number): Promise<{ version: DeliverableVersion; content: string }>;
  compareVersions(deliverableId: string, fromVersion: number, toVersion: number): Promise<StructuredTextDiff>;
  restoreVersion(input: RestoreDeliverableVersionInput): Promise<SaveDeliverableEditResult>;
  linkWatchedSource(input: LinkDeliverableSourceInput): Promise<{ snapshot: DeliverablesSnapshot; deliverable: DeliverableRecord }>;
  checkWatchedSources(input: CheckDeliverableSourcesInput): Promise<CheckDeliverableSourcesResult>;
  recordOutcome(input: RecordDeliverableOutcomeInput): Promise<{
    snapshot: DeliverablesSnapshot;
    deliverable: DeliverableRecord;
    outcome: DeliverableOutcomeRecord;
  }>;
}
