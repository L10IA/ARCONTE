export type MediatedTerminalStatus = 'running' | 'completed' | 'failed' | 'interrupted' | 'timed-out';

export class MediatedTerminalError extends Error {
  readonly code: 'invalid-input' | 'unsafe-command' | 'not-found' | 'invalid-state';

  constructor(code: MediatedTerminalError['code'], message: string) {
    super(message);
    this.name = 'MediatedTerminalError';
    this.code = code;
  }
}

export interface MediatedTerminalOutputChunk {
  stream: 'stdout' | 'stderr';
  text: string;
  timestamp: string;
}

export interface MediatedTerminalRunRecord {
  runId: string;
  projectId: string;
  projectRoot: string;
  cwd: string;
  command: string;
  args: string[];
  status: MediatedTerminalStatus;
  exitCode: number | null;
  durationMs: number;
  outputExcerpt: string;
  outputSha256: string;
  truncated: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface StartMediatedTerminalRunInput {
  projectId: string;
  projectRoot: string;
  cwd?: string;
  command: string;
  args: string[];
  timeoutMs?: number;
  onOutput?: (chunk: MediatedTerminalOutputChunk) => void;
}

export interface MediatedTerminalRunHandle {
  runId: string;
  completion: Promise<MediatedTerminalRunRecord>;
}

export interface MediatedTerminalActivityFilter {
  projectId?: string;
  status?: MediatedTerminalStatus;
}
