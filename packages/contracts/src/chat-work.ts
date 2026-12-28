import type { WorkAgent, WorkJob } from './chat-mentions.ts';
import type { CacheBreakdown } from './codex-project.ts';
export type { WorkAgent, WorkJob } from './chat-mentions.ts';
export type WorkMode = 'individual' | 'mentions' | 'auto';
/** Context bytes before the transport envelope. Provider input includes cache. */
export interface ChatEfficiency extends CacheBreakdown {
  beforeBytes: number;
  afterBytes: number;
  memories: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cachedTokens: number | null;
}
export interface ChatWorkRequest {
  projectId: string;
  mode: WorkMode;
  agent: WorkAgent;
  prompt: string;
  files: string[];
  models?: Partial<Record<WorkAgent, string>>;
  efforts?: Partial<Record<WorkAgent, import('./model-effort.ts').ModelEffort>>;
}
export interface ChatWorkAction {
  id: string;
  kind: 'write' | 'check' | 'test' | 'json';
  path: string;
  status: 'pending' | 'reviewing' | 'running' | 'done' | 'rejected' | 'failed' | 'cancelled';
  result?: string;
}
export interface ChatWorkItem extends WorkJob {
  effort?: import('./model-effort.ts').ModelEffort;
  efficiency?: ChatEfficiency;
  id: string;
  model: string;
  status: 'planned' | 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
  summary?: string;
  actions: ChatWorkAction[];
}
export interface ChatWorkSnapshot extends ChatWorkRequest {
  /** Automatic planning call only. Items report the usage of their own calls. */
  efficiency?: ChatEfficiency;
  id: string;
  status: 'planning' | 'ready' | 'running' | 'review' | 'done' | 'failed' | 'cancelled' | 'cancelling';
  jobs: ChatWorkItem[];
  updatedAt: string;
  error?: string;
}
export interface ChatWorkApi {
  snapshot(projectId: string): Promise<ChatWorkSnapshot | null>;
  prepare(input: ChatWorkRequest): Promise<ChatWorkSnapshot>;
  launch(projectId: string, id: string, jobs: WorkJob[]): Promise<ChatWorkSnapshot>;
  decide(projectId: string, id: string, actionId: string, allow: boolean): Promise<ChatWorkSnapshot>;
  cancel(projectId: string, id: string): Promise<ChatWorkSnapshot>;
}
