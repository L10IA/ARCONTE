import type { AgentQuotaWindow, AgentTokenUsage, ProjectTokenTotals } from './codex-project.ts';
import type { ProjectDispatchReceipt } from './task.ts';

export type { AgentQuotaWindow, AgentTokenUsage, ProjectTokenTotals };

export type CliAgentProvider = 'claude' | 'gemini' | 'opencode' | 'kimi' | 'deepseek';
export type CliAgentStatus = 'running' | 'cancelling' | 'completed' | 'cancelled' | 'interrupted' | 'failed';

export interface CliModelOption {
  id: string;
  name: string;
}

export const cliAgentProviders: CliAgentProvider[] = ['claude', 'gemini', 'opencode', 'kimi', 'deepseek'];

export const cliAgentProviderLabels: Record<CliAgentProvider, string> = {
  claude: 'Claude Code',
  gemini: 'Gemini 4 (Antigravity CLI)',
  opencode: 'OpenCode',
  kimi: 'Kimi (Moonshot)',
  deepseek: 'DeepSeek',
};

export const cliAgentModels: Record<CliAgentProvider, CliModelOption[]> = {
  claude: [
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { id: 'claude-opus-5-6', name: 'Claude Opus 5.6' },
    { id: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' },
    { id: 'claude-fable-5-2', name: 'Claude Fable 5.2 (heredado)' },
  ],
  gemini: [
    { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
    { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
    { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
    { id: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)' },
    { id: 'gemini-helium-high', name: 'Gemini Helium (High)' },
    { id: 'gemini-helium-medium', name: 'Gemini Helium (Medium)' },
    { id: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
    { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
    { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
    { id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon · Gemini 4)' },
  ],
  opencode: [
    { id: 'omniroute/auto/best-coding', name: 'OmniRoute · Best Coding' },
    { id: 'omniroute/claude/claude-sonnet-5-5', name: 'OmniRoute · Claude Sonnet 5.5' },
    { id: 'omniroute/codex/gpt-6.2-astra', name: 'OmniRoute · GPT-6.2 Astra' },
    { id: 'omniroute/codex/gpt-6.2-sol', name: 'OmniRoute · GPT-6.2 Sol' },
    { id: 'omniroute/gemini/gemini-4-neon', name: 'OmniRoute · Gemini 4 Neon' },
    { id: 'omniroute/gemini/gemini-4-hydrogen', name: 'OmniRoute · Gemini 4 Hydrogen' },
    { id: 'omniroute/gemini/gemini-4-carbon', name: 'OmniRoute · Gemini 4 Carbon' },
    { id: 'omniroute/gemini/gemini-4-argon', name: 'OmniRoute · Gemini 4 Argon' },
  ],
  kimi: [
    { id: 'omniroute/cfp/moonshotai/kimi-k2.7-code', name: 'Kimi K2.7 Code (Moonshot)' },
    { id: 'omniroute/cfp/moonshotai/kimi-k2.6', name: 'Kimi K2.6 (Moonshot)' },
  ],
  deepseek: [
    { id: 'omniroute/cfp/deepseek-ai/deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro' },
    { id: 'omniroute/cfp/deepseek-ai/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash' },
    { id: 'opencode/deepseek-v4.1-flash-free', name: 'DeepSeek V4.1 Flash (OpenCode)' },
  ],
};

export interface CliAgentRequest {
  effort?: import('./model-effort.ts').ModelEffort;
  /** Stable UUID for retries of the same Desktop action. */
  dispatchId?: string;
  projectId: string;
  provider: CliAgentProvider;
  model: string;
  file: string;
  prompt: string;
  continueSession?: boolean;
  sessionId?: string | null;
  readOnly?: boolean;
  /** Restrict the request to text even if the project supports image creation. */
  textOnly?: true;
}

/** Metadatos seguros de una imagen generada por ARCONTE durante el turno (nunca base64). */
export interface CliGeneratedImage {
  assetId: string;
  relativePath: string;
  format: 'png' | 'jpeg' | 'webp';
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  model: string;
  routeUsed: 'codex-subscription' | 'user-api';
  usesBilledApi: boolean;
}

export interface CliAgentRun extends CliAgentRequest {
  id: string;
  extensionSha256?: string;
  generatedImages?: CliGeneratedImage[];
  dispatchAccountKey?: string | null;
  profileId?: string;
  harnessRunId?: string;
  harnessCheckpointPending?: boolean;
  operationKey?: string;
  turnIndex?: number;
  repairCycle?: number;
  startedAt: string;
  status: CliAgentStatus;
  sessionId: string | null;
  tokenUsage?: AgentTokenUsage | null;
  quotaWindow?: AgentQuotaWindow | null;
  output: string;
  message: string | null;
}

export interface CliAgentSnapshot {
  dispatches?: ProjectDispatchReceipt[];
  provider: CliAgentProvider;
  available: boolean;
  busy: boolean;
  activeSessionId: string | null;
  hasMore: boolean;
  runs: CliAgentRun[];
  tokenTotals?: ProjectTokenTotals;
}

export const cliAgentLimits = { fileBytes: 64 * 1024, path: 1000, prompt: 16000, output: 48000 } as const;
export const cliAgentHistoryPageSize = 12;

export interface CliAgentApi {
  snapshot(projectId: string, provider: CliAgentProvider, limit?: number): Promise<CliAgentSnapshot>;
  chooseFile(projectId: string): Promise<string | null>;
  run(input: CliAgentRequest): Promise<void>;
  cancel(projectId: string, runId: string): Promise<void>;
}
