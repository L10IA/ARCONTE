import type { AgentQuotaWindow, AgentTokenUsage, ProjectTokenTotals } from '../../contracts/src/codex-project.ts';

const requiredText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= max && value.isWellFormed();
const nonNegSafeIntOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
const percentOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100);

const allowedTokenKeys = new Set(['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'totalTokens', 'usageKey']);
const allowedQuotaKeys = new Set(['windowLabel', 'usedPercent', 'remainingPercent', 'resetsAt', 'observedAt']);

/** Legacy records have just the aggregate. One reported part does not imply a zero for the other. */
export function validCacheBreakdown(cached: unknown, read: unknown, created: unknown): boolean {
  if (read === undefined && created === undefined) return true;
  if (!nonNegSafeIntOrNull(cached) || cached === null) return false;
  const valid = (n: unknown): n is number => nonNegSafeIntOrNull(n) && n !== null && n <= cached;
  if (read === undefined) return valid(created);
  if (created === undefined) return valid(read);
  return valid(read) && valid(created) && read + created === cached;
}

export function validTokenUsage(value: unknown): value is AgentTokenUsage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const u = value as Record<string, unknown>;
  if (Object.keys(u).some(k => !allowedTokenKeys.has(k))) return false;
  return (
    nonNegSafeIntOrNull(u.inputTokens) &&
    nonNegSafeIntOrNull(u.outputTokens) &&
    nonNegSafeIntOrNull(u.cachedInputTokens) &&
    validCacheBreakdown(u.cachedInputTokens, u.cacheReadTokens, u.cacheCreationTokens) &&
    nonNegSafeIntOrNull(u.totalTokens) &&
    (u.usageKey === null || requiredText(u.usageKey, 256))
  );
}

export function validQuotaWindow(value: unknown): value is AgentQuotaWindow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const q = value as Record<string, unknown>;
  if (Object.keys(q).some(k => !allowedQuotaKeys.has(k))) return false;
  return (
    requiredText(q.windowLabel, 128) &&
    percentOrNull(q.usedPercent) &&
    percentOrNull(q.remainingPercent) &&
    (q.resetsAt === null || requiredText(q.resetsAt, 64)) &&
    requiredText(q.observedAt, 64) &&
    Number.isFinite(Date.parse(q.observedAt))
  );
}

export function sanitizeTokenUsage(raw: unknown, fallbackUsageKey: string): AgentTokenUsage | null {
  const src = recordOrNull(raw);
  if (!src) return null;
  const toInt = (v: unknown): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const inputTokens = toInt(src.inputTokens);
  const outputTokens = toInt(src.outputTokens);
  const cachedInputTokens = toInt(src.cachedInputTokens);
  const split = validCacheBreakdown(cachedInputTokens, src.cacheReadTokens, src.cacheCreationTokens);
  const read = split ? toInt(src.cacheReadTokens) : null;
  const created = split ? toInt(src.cacheCreationTokens) : null;
  const explicitTotal = toInt(src.totalTokens);
  const cacheExtra = read !== null || created !== null ? cachedInputTokens ?? 0 : 0;
  const totalTokens = explicitTotal ?? (inputTokens !== null && outputTokens !== null ? toInt(inputTokens + outputTokens + cacheExtra) : null);
  if (inputTokens === null && outputTokens === null && cachedInputTokens === null && totalTokens === null) {
    return null;
  }
  const candidateKey = typeof src.usageKey === 'string' && src.usageKey.trim()
    ? src.usageKey.trim().slice(0, 256).toWellFormed()
    : fallbackUsageKey.slice(0, 256).toWellFormed();
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    ...(read !== null ? { cacheReadTokens: read } : {}),
    ...(created !== null ? { cacheCreationTokens: created } : {}),
    totalTokens,
    usageKey: candidateKey || null,
  };
}

function recordOrNull(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

export function sanitizeQuotaWindow(raw: unknown): AgentQuotaWindow | null {
  const src = recordOrNull(raw);
  if (!src) return null;
  if (typeof src.windowLabel !== 'string' || !src.windowLabel.trim()) return null;
  const label = /^(?:primary|secondary|weekly|daily|hourly|five_hour|seven_day|\d{1,5}[mhd])$/i.test(src.windowLabel)
    ? src.windowLabel : 'primary';
  const toPct = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? Number(v.toFixed(2)) : null;
  const usedPercent = toPct(src.usedPercent);
  const remainingPercent = toPct(src.remainingPercent);
  const resetsAt = typeof src.resetsAt === 'string' && Number.isFinite(Date.parse(src.resetsAt))
    ? new Date(src.resetsAt).toISOString()
    : null;
  const observedAt = typeof src.observedAt === 'string' && Number.isFinite(Date.parse(src.observedAt))
    ? new Date(src.observedAt).toISOString()
    : new Date().toISOString();
  return {
    windowLabel: label,
    usedPercent,
    remainingPercent,
    resetsAt,
    observedAt,
  };
}

interface UsageRun {
  id: string;
  projectId: string;
  provider?: string;
  threadId?: string | null;
  turnId?: string | null;
  sessionId?: string | null;
  tokenUsage?: AgentTokenUsage | null;
  quotaWindow?: AgentQuotaWindow | null;
}

export function usageIdentity(run: UsageRun): string {
  return JSON.stringify([run.projectId, run.provider ?? 'codex', run.threadId ?? run.sessionId ?? null,
    run.turnId ?? run.tokenUsage?.usageKey ?? run.id]);
}

export function summarizeProjectUsage(projectId: string, matching: readonly UsageRun[]): ProjectTokenTotals {
  const seenUsageKeys = new Set<string>();
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let totalTokens = 0;
  let countedRuns = 0;
  let reportedTotalRuns = 0;
  let deduplicatedRuns = 0;
  let latestQuotaWindow: AgentQuotaWindow | null = null;

  for (const run of matching) {
    if (run.quotaWindow && (!latestQuotaWindow || Date.parse(run.quotaWindow.observedAt) > Date.parse(latestQuotaWindow.observedAt))) {
      latestQuotaWindow = run.quotaWindow;
    }
    const usage = run.tokenUsage;
    if (!usage) continue;
    const key = usageIdentity(run);
    if (seenUsageKeys.has(key)) {
      deduplicatedRuns += 1;
      continue;
    }
    seenUsageKeys.add(key);
    countedRuns += 1;
    inputTokens += usage.inputTokens ?? 0;
    outputTokens += usage.outputTokens ?? 0;
    cachedInputTokens += usage.cachedInputTokens ?? 0;
    if (usage.totalTokens !== null) {
      totalTokens += usage.totalTokens;
      reportedTotalRuns++;
    }
  }

  return {
    projectId,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalTokens,
    countedRuns,
    reportedTotalRuns,
    deduplicatedRuns,
    latestQuotaWindow,
  };
}
