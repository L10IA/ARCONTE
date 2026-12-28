import type { ChatEfficiency } from '../../contracts/src/chat-work.ts';
import type { AgentTokenUsage } from '../../contracts/src/codex-project.ts';
import type { SavingsTechniqueId } from '../../contracts/src/authorized-savings.ts';
import { AuthorizedSavingsService } from './authorized-savings-service.ts';
import { validCacheBreakdown } from './agent-token-usage.ts';

const mark = '⟦ARCONTE ';
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
const document = /\.(?:md|txt|log|rst|mdx)$/i;

/** Consecutive exact duplicates retain their position and multiplicity. Distant matches
 * have stable source line numbers. Never infer semantic equivalence from similar text. */
function encode(text: string, runs: boolean, ratio: number) {
  if (text.length < 120 || text.includes(mark) || !text.includes('\n') || text.length > 512 * 1024) return text;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(newline);
  if (lines.some(line => /[\r\n]/.test(line))) return text;
  const out: string[] = [];
  const seen = new Map<string, number>();
  let budget = Math.floor(bytes(text) * ratio);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().length < 60) { out.push(line); continue; }
    const first = seen.get(line);
    if (!first) seen.set(line, i + 1);
    let last = i;
    if (runs && !ratio) while (last + 1 < lines.length && lines[last + 1] === line) last++;
    const ref = mark + 'igual a la línea original ' + first + '⟧';
    const diff = bytes(line) - bytes(ref);
    if (first && ratio && diff > 0 && diff <= budget) {
      out.push(ref);
      budget -= diff;
    } else out.push(line);
    if (last > i) {
      const count = last - i;
      const note = mark + 'repetir la línea anterior ' + count + (count === 1 ? ' vez más⟧' : ' veces más⟧');
      if (bytes(note) < count * bytes(line)) {
        out.push(note);
        i = last;
      }
    }
  }
  const result = out.join(newline);
  return bytes(result) < bytes(text) ? result : text;
}

export function compactRepetitions(text: string) {
  return encode(text, true, 0);
}

/** One immutable choice per dispatch. No public IPC exposes a grant or a verification callback. */
export function contextPolicy(service: Pick<AuthorizedSavingsService, 'contextPermissions'> | undefined, projectId: string,
  standalone = false) {
  const active = () => !standalone && service ? service.contextPermissions(projectId) : [];
  const grants = active();
  const find = (id: SavingsTechniqueId) => grants.find(g => g.techniqueId === id);
  const dedup = standalone || !!find('prompt-deduplication');
  const trim = find('context-window-trim');
  const ratio = trim ? trim.maxContextTrimRatio ?? 0.25 : 0;
  const memory = !!find('verified-resume-summary');
  const compact = (text: string) => dedup || ratio ? encode(text, dedup, ratio) : text;
  return {
    dedup, memory, compact, ratio,
    document: (path: string, text: string) => document.test(path) ? compact(text) : text,
    verify() {
      if (grants.length && JSON.stringify(active()) !== JSON.stringify(grants)) {
        throw new Error('Cambió la autorización de memoria o ahorro. Revisa el envío de nuevo.');
      }
    },
  };
}

export function projectContextPolicy(dataRoot: string, projectId: string) {
  return contextPolicy(new AuthorizedSavingsService(dataRoot), projectId);
}

/** Total includes cache for both clients. Claude reports cache in disjoint input buckets. */
export function measureContext(before: string, after: string, memories: number, client: 'codex' | 'claude-code',
  usage?: AgentTokenUsage | null): ChatEfficiency {
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const result: ChatEfficiency = { beforeBytes: bytes(before), afterBytes: bytes(after), memories,
    inputTokens: null, outputTokens: null, totalTokens: null, cachedTokens: null };
  if (!usage) return result;
  const { inputTokens, outputTokens, totalTokens, cachedInputTokens } = usage;
  if (!valid(inputTokens) || !valid(outputTokens) || !valid(totalTokens) || !totalTokens ||
      (cachedInputTokens != null && !valid(cachedInputTokens))) return result;
  const cached = cachedInputTokens ?? 0;
  const input = totalTokens - outputTokens;
  if (input !== inputTokens + (client === 'claude-code' ? cached : 0) || cached > input) return result;
  const measured = { ...result, inputTokens: input, outputTokens, totalTokens, cachedTokens: cachedInputTokens ?? null };
  if (client !== 'claude-code') return measured;
  const { cacheReadTokens, cacheCreationTokens } = usage;
  if (!validCacheBreakdown(cachedInputTokens, cacheReadTokens, cacheCreationTokens)) return result;
  return { ...measured,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
  };
}
