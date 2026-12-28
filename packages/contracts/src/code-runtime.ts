export type DetectedRuntimeId = 'node' | 'python' | 'powershell';

export type CodeRuntimeErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'invalid-state'
  | 'path-rejected'
  | 'stale-file'
  | 'runtime-unavailable'
  | 'execution-failed';

export class CodeRuntimeError extends Error {
  readonly code: CodeRuntimeErrorCode;

  constructor(code: CodeRuntimeErrorCode, message: string) {
    super(message);
    this.name = 'CodeRuntimeError';
    this.code = code;
  }
}

export interface DetectedRuntimeInfo {
  runtime: DetectedRuntimeId;
  available: boolean;
  executablePath?: string;
  version?: string;
  reason?: string;
}

export interface CodeEditReceipt {
  editId: string;
  projectId: string;
  relativePath: string;
  beforeSha256: string | null;
  afterSha256: string;
  bytesWritten: number;
  backupName: string | null;
  reason: string;
  revertedAt: string | null;
  createdAt: string;
}

export interface EditCodeFileInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
  content: string;
  expectedSha256?: string | null;
  reason?: string;
}

export interface RevertCodeEditInput {
  editId: string;
  projectRoot: string;
}

export interface CodeFileEffect {
  relativePath: string;
  change: 'created' | 'modified' | 'deleted';
  beforeSha256: string | null;
  afterSha256: string | null;
}

export type CodeExecutionStatus = 'completed' | 'failed' | 'timed-out';

export interface CodeExecutionRecord {
  runId: string;
  projectId: string;
  relativePath: string;
  runtime: DetectedRuntimeId;
  executablePath: string;
  args: string[];
  status: CodeExecutionStatus;
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  fileEffects: CodeFileEffect[];
  scriptSha256: string;
  evidenceSha256: string;
  startedAt: string;
  finishedAt: string;
}

export interface ExecuteCodeFileInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
  runtime?: DetectedRuntimeId;
  args?: string[];
  timeoutMs?: number;
  captureEffects?: boolean;
}
