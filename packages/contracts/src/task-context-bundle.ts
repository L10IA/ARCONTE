export type ContextBundleLevel = 'summary' | 'decisions' | 'evidence';

export type ContextBundleItemKind = 'decision' | 'citation' | 'file-snippet' | 'handoff' | 'note';

export class TaskContextBundleError extends Error {
  readonly code: 'invalid-input' | 'size-limit-exceeded' | 'not-found';

  constructor(code: TaskContextBundleError['code'], message: string) {
    super(message);
    this.name = 'TaskContextBundleError';
    this.code = code;
  }
}

export interface TaskContextBundleItemInput {
  kind: ContextBundleItemKind;
  sourceRef: string;
  sourceContent: string;
}

export interface TaskContextBundleItemRecord {
  id: string;
  kind: ContextBundleItemKind;
  sourceRef: string;
  sourceSha256: string;
  dispatchedContent: string;
  dispatchedSha256: string;
  wasRedacted: boolean;
  redactionCount: number;
}

export interface TaskContextBundleRecord {
  bundleId: string;
  projectId: string;
  taskId: string;
  executionId: string;
  targetAgent: string;
  level: ContextBundleLevel;
  items: TaskContextBundleItemRecord[];
  bundleSha256: string;
  totalBytes: number;
  totalRedactions: number;
  createdAt: string;
}

export interface BuildTaskContextBundleInput {
  projectId: string;
  taskId: string;
  executionId: string;
  targetAgent: string;
  level: ContextBundleLevel;
  items: TaskContextBundleItemInput[];
}

export interface TaskContextBundleFilter {
  projectId?: string;
  taskId?: string;
  executionId?: string;
  targetAgent?: string;
  level?: ContextBundleLevel;
}

export interface TaskContextBundleIntegrityResult {
  bundleId: string;
  valid: boolean;
  reason: string | null;
}
