export const sideChatSchemaVersion = 1 as const;

export interface SideChatSelection {
  projectId: string;
  filePath: string;
  startLine: number;
  endLine: number;
  selectedText: string;
  versionSha256: string;
}

export interface SideChatQueryInput {
  threadId?: string;
  selection: SideChatSelection;
  question: string;
}

export interface SideChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  readOnly: true;
  modifiesFiles: false;
  modifiesPlan: false;
  selectionSnapshot: SideChatSelection;
  provenance: {
    filePath: string;
    startLine: number;
    endLine: number;
    versionSha256: string;
  };
}

export interface SideChatThread {
  schemaVersion: typeof sideChatSchemaVersion;
  id: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
  latestSelection: SideChatSelection;
  stale: boolean;
  staleReason: string | null;
  messages: SideChatMessage[];
  promotedTaskIds: string[];
}

export interface SideChatFreshnessResult {
  threadId: string;
  currentSha256: string | null;
  previousSha256: string;
  stale: boolean;
  reason: string | null;
}

export interface PromoteSideChatToTaskInput {
  threadId: string;
  messageId?: string;
  title: string;
  confirmPromote: true;
}

export interface PromoteSideChatToTaskResult {
  threadId: string;
  taskId: string;
  selection: SideChatSelection;
  promotedAt: string;
}

export interface SideChatSnapshot {
  schemaVersion: typeof sideChatSchemaVersion;
  statePath: string;
  updatedAt: string;
  threads: SideChatThread[];
}

export interface SideChatInspectSelectionInput {
  projectId: string;
  filePath: string;
  startLine?: number;
  endLine?: number;
}

export interface SideChatInspectSelectionResult {
  projectId: string;
  filePath: string;
  lineCount: number;
  startLine: number;
  endLine: number;
  selectedText: string;
  versionSha256: string;
}

export interface SideChatApi {
  getSnapshot(): Promise<SideChatSnapshot>;
  inspectSelection(input: SideChatInspectSelectionInput): Promise<SideChatInspectSelectionResult>;
  querySelection(input: SideChatQueryInput): Promise<{
    thread: SideChatThread;
    userMessage: SideChatMessage;
    assistantMessage: SideChatMessage;
  }>;
  checkSelectionFreshness(threadId: string): Promise<SideChatFreshnessResult>;
  promoteToTask(input: PromoteSideChatToTaskInput): Promise<PromoteSideChatToTaskResult>;
}

export type SideChatErrorCode =
  | 'invalid-input'
  | 'unsafe-path'
  | 'not-found'
  | 'security-violation'
  | 'stale-selection'
  | 'incompatible-store';

export class SideChatError extends Error {
  readonly code: SideChatErrorCode;

  constructor(message: string, code: SideChatErrorCode) {
    super(message);
    this.name = 'SideChatError';
    this.code = code;
    Object.setPrototypeOf(this, SideChatError.prototype);
  }
}