export type NativeParityErrorCode =
  | 'invalid-input'
  | 'path-rejected'
  | 'drift-detected'
  | 'invalid-state'
  | 'not-found';

export class NativeParityError extends Error {
  readonly code: NativeParityErrorCode;

  constructor(code: NativeParityErrorCode, message: string) {
    super(message);
    this.name = 'NativeParityError';
    this.code = code;
  }
}

export type ParityRunnerMode = 'synthetic-double' | 'live-account';

export type ParityVerdict =
  | 'equivalent'
  | 'arconte-better'
  | 'native-better'
  | 'divergent'
  | 'both-failed';

export interface ParityCheckOutcome {
  checkId: string;
  passed: boolean;
  detail: string;
}

export interface ParityRunnerOutcome {
  exitCode: number;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  summary: string;
}

export type ParityRunnerFn = (
  workspaceRoot: string,
  context: {
    accountId: string;
    modelId: string;
    taskPrompt: string;
  },
) => Promise<ParityRunnerOutcome>;

export type ParityCheckSpec = {
  checkId: string;
  verify: (
    workspaceRoot: string,
  ) =>
    | Promise<{ passed: boolean; detail: string }>
    | { passed: boolean; detail: string };
};

export interface RunParityComparisonInput {
  projectId: string;
  accountId: string;
  modelId: string;
  taskPrompt: string;
  baseWorkspaceRoot: string;
  executionMode: ParityRunnerMode;
  checks: ParityCheckSpec[];
  arconteRunner: ParityRunnerFn;
  nativeRunner: ParityRunnerFn;
}

export interface ParitySideReport {
  runner: 'arconte' | 'native';
  outcome: ParityRunnerOutcome;
  changedFiles: string[];
  checks: ParityCheckOutcome[];
  allChecksPassed: boolean;
  workspaceSha256After: string;
  /**
   * `false` si la instantánea posterior no pudo cubrir todo el espacio de trabajo (demasiados archivos,
   * alguno demasiado grande o una carpeta ilegible): `changedFiles` y el resumen son entonces parciales.
   */
  snapshotComplete: boolean;
}

export interface ParityTokenComparison {
  arconteTotalTokens: number | null;
  nativeTotalTokens: number | null;
  deltaTokens: number | null;
}

export interface NativeParityComparisonRecord {
  comparisonId: string;
  projectId: string;
  accountId: string;
  modelId: string;
  taskPrompt: string;
  executionMode: ParityRunnerMode;
  baseTreeSha256: string;
  verdict: ParityVerdict;
  fileOverlapRatio: number;
  onlyInArconte: string[];
  onlyInNative: string[];
  tokenComparison: ParityTokenComparison;
  arconte: Omit<ParitySideReport, 'runner'>;
  native: Omit<ParitySideReport, 'runner'>;
  evidenceSha256: string;
  createdAt: string;
}
