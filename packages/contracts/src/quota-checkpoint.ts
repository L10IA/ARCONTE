export const quotaProviders = ['codex', 'claude-code', 'antigravity', 'other'] as const;
export type QuotaProvider = (typeof quotaProviders)[number];

export interface QuotaCoverage {
  complete: boolean;
  providers: QuotaProvider[];
}

export type QuotaCheckpointPhase = 'idle' | 'saving' | 'paused' | 'partial';

export interface QuotaCheckpointSnapshot {
  coverage: QuotaCoverage;
  phase: QuotaCheckpointPhase;
  detail: string;
  backupId: string | null;
  /** Verified upper bound on remaining usage across all declared accounts. */
  remainingPercent: number | null;
}

export interface QuotaCheckpointApi {
  getSnapshot(): Promise<QuotaCheckpointSnapshot>;
  setCoverage(input: QuotaCoverage): Promise<QuotaCheckpointSnapshot>;
  resume(): Promise<QuotaCheckpointSnapshot>;
  retry(): Promise<QuotaCheckpointSnapshot>;
}
