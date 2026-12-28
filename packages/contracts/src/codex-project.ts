import type { ProjectDispatchReceipt } from './task.ts';

/** Optional parts of the cached input. Omitted means unreported, not zero. */
export interface CacheBreakdown {
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface AgentTokenUsage extends CacheBreakdown {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  totalTokens: number | null;
  usageKey: string | null;
}

export interface AgentQuotaWindow {
  windowLabel: string;
  usedPercent: number | null;
  remainingPercent: number | null;
  resetsAt: string | null;
  observedAt: string;
}

export interface ProjectTokenTotals {
  projectId: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  countedRuns: number;
  reportedTotalRuns?: number;
  deduplicatedRuns: number;
  latestQuotaWindow: AgentQuotaWindow | null;
}

export type CodexSandboxMode = 'read-only' | 'workspace-write';

export interface CodexModelOption {
  efforts?: import('./model-effort.ts').ModelEffort[];
  id: string;
  model: string;
  displayName?: string;
  isDefault: boolean;
}

export interface CodexModelsCatalog {
  models: CodexModelOption[];
  effectiveDefaultModel: string | null;
  cliVersion: string | null;
  catalogError?: string | null;
}

export interface CodexProjectRequest {
  effort?: import('./model-effort.ts').ModelEffort;
  /** Stable UUID for retries of the same Desktop action. */
  dispatchId?: string;
  projectId: string;
  /** Optional project-relative UTF-8 file path; empty string runs a direct prompt. */
  file: string;
  prompt: string;
  model?: string;
  ephemeral?: boolean;
  resumeThreadId?: string | null;
  sandboxMode?: CodexSandboxMode;
}

export type CodexRunStatus = 'running' | 'cancelling' | 'completed' | 'cancelled' | 'interrupted' | 'failed';

export interface CodexSavedImage {
  id: string;
  relativePath: string;
  sha256: string;
  format: 'png' | 'jpeg' | 'webp';
  width: number;
  height: number;
  sizeBytes: number;
  revisedPrompt: string | null;
  generationId: string | null;
  visualAssetId?: string | null;
}

export interface CodexProjectRun extends Omit<CodexProjectRequest, 'model'> {
  id: string;
  extensionSha256?: string;
  dispatchAccountKey?: string | null;
  profileId?: string;
  harnessRunId?: string;
  harnessCheckpointPending?: boolean;
  operationKey?: string;
  turnIndex?: number;
  repairCycle?: number;
  startedAt: string;
  status: CodexRunStatus;
  requestedModel?: string | null;
  model: string | null;
  serverVersion: string | null;
  threadId?: string | null;
  turnId?: string | null;
  tokenUsage?: AgentTokenUsage | null;
  quotaWindow?: AgentQuotaWindow | null;
  generatedImages?: CodexSavedImage[];
  output: string;
  message: string | null;
}

export interface CodexProjectSnapshot {
  dispatches?: ProjectDispatchReceipt[];
  available: boolean;
  busy: boolean;
  hasMore: boolean;
  runs: CodexProjectRun[];
  tokenTotals?: ProjectTokenTotals;
}

export const codexLimits = { fileBytes: 64 * 1024, path: 1000, prompt: 4000, output: 32000 } as const;
export const codexHistoryPageSize = 12;

export interface CodexProjectApi {
  snapshot(projectId: string, limit: number): Promise<CodexProjectSnapshot>;
  listModels(): Promise<CodexModelsCatalog>;
  chooseFile(projectId: string): Promise<string | null>;
  run(input: CodexProjectRequest): Promise<void>;
  cancel(projectId: string, runId: string): Promise<void>;
}
