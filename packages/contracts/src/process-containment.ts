export type ProcessContainmentErrorCode =
  | 'invalid-input'
  | 'path-rejected'
  | 'boundary-violation'
  | 'execution-failed'
  | 'invalid-state';

export class ProcessContainmentError extends Error {
  readonly code: ProcessContainmentErrorCode;

  constructor(code: ProcessContainmentErrorCode, message: string) {
    super(message);
    this.name = 'ProcessContainmentError';
    this.code = code;
  }
}

export type ContainmentNetworkPolicy =
  | 'deny-all'
  | 'loopback-only'
  | 'allowlist';

export interface NetworkPolicyEvaluation {
  allowed: boolean;
  reason: string;
  normalizedHost?: string;
}

export interface RunContainedProcessInput {
  projectId: string;
  workspaceRoot: string;
  executable: string;
  args?: string[];
  networkPolicy: ContainmentNetworkPolicy;
  allowedHosts?: string[];
  declaredNetworkTargets?: string[];
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface ContainedProcessReceipt {
  runId: string;
  projectId: string;
  workspaceRoot: string;
  executable: string;
  args: string[];
  networkPolicy: ContainmentNetworkPolicy;
  status: 'completed' | 'failed' | 'timed-out';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  sandboxEnvDir: string;
  evidenceSha256: string;
  startedAt: string;
  finishedAt: string;
}

export interface ContainmentProbeResult {
  probeId: string;
  projectId: string;
  workspaceRoot: string;
  backend: 'windows-isolated-env-and-process-tree';
  credentialBoundaryPassed: boolean;
  fileBoundaryPassed: boolean;
  processTreeBoundaryPassed: boolean;
  networkBoundaryPassed: boolean;
  allPassed: boolean;
  details: string[];
  declaredLimits: string[];
  createdAt: string;
}
