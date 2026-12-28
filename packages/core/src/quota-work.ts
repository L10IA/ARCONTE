import { findOutboundPrivateData } from './outbound-privacy.ts';
import { redactSensitiveText } from './privacy-redaction.ts';

/** Identity and durable progress only. Prompts, output, environment and credentials stay in their owning store. */
export type QuotaProvider = 'codex' | 'claude-code' | 'antigravity' | 'other';

export function quotaProvider(provider: unknown): QuotaProvider {
  if (provider === 'claude' || provider === 'claude-code') return 'claude-code';
  if (provider === 'antigravity' || provider === 'gemini') return 'antigravity';
  return provider === 'codex' ? 'codex' : 'other';
}

export interface QuotaWorkItem {
  provider?: QuotaProvider;
  owner?: string;
  source: string;
  id: string;
  state: string;
  outcome: 'pending' | 'saved' | 'unconfirmed';
  taskId?: string;
  projectId?: string;
  sessionId?: string;
  model?: string;
  cursor?: string;
  detail?: string;
}

export interface QuotaWorkParticipant {
  activeQuotaProviders?(): QuotaProvider[];
  collectQuotaWork(): QuotaWorkItem[] | Promise<QuotaWorkItem[]>;
  stopQuotaWork(): Promise<QuotaWorkItem[]>;
}

export const quotaPauseReason = 'Punto de control solicitado por cuota global baja.';
/** Identity is local to the main process. An ordinary abort or an error string cannot authorize evidence capture. */
export const quotaCheckpointPause = new Error(quotaPauseReason);

export function safeQuotaEvidence(text: string): string {
  const redacted = redactSensitiveText(text);
  return findOutboundPrivateData([{ source: 'respuesta', text: redacted }]).length ? '' : redacted;
}

export function safeQuotaReference(value: string | null | undefined): string | null {
  return value && safeQuotaEvidence(value) === value ? value : null;
}

/** Tracks an operation from admission through its final writes, including time spent waiting for a service lock. */
export class QuotaOperationTracker implements QuotaWorkParticipant {
  private readonly work = new Map<string, { item: QuotaWorkItem; controller: AbortController; done: Promise<boolean> }>();

  run<T>(item: QuotaWorkItem, operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.work.has(item.id)) throw new Error('Ya existe esa operación.');
    const controller = new AbortController();
    const settled = Promise.withResolvers<boolean>();
    this.work.set(item.id, { item, controller, done: settled.promise });
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    return (async () => {
      let finished = false;
      try {
        combined.throwIfAborted();
        const result = await operation(combined);
        finished = true;
        return result;
      } finally {
        this.work.delete(item.id);
        settled.resolve(finished);
      }
    })();
  }

  activeQuotaProviders(): QuotaProvider[] {
    return [...new Set([...this.work.values()].flatMap(({ item }) => item.provider ? [item.provider] : []))];
  }

  collectQuotaWork(): QuotaWorkItem[] { return [...this.work.values()].map(({ item }) => ({ ...item })); }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    const jobs = [...this.work.values()];
    for (const job of jobs) job.controller.abort(quotaCheckpointPause);
    return Promise.all(jobs.map(({ item, done }) => stopWorkItem(item, async () => {
      const finished = await done;
      return finished && item.outcome !== 'unconfirmed' ? { ...item, state: 'settled', outcome: 'saved' }
        : { ...item, state: 'interrupted', outcome: 'unconfirmed', detail: 'Ejecución local finalizada. Comprueba el resultado externo antes de repetirla.' };
    })));
  }
}

export function workItem(source: string, id: string, state: string, properties: Partial<Omit<QuotaWorkItem, 'source' | 'id' | 'state'>> = {}): QuotaWorkItem {
  return { source, id, state, outcome: 'pending', ...properties };
}

/** Wait for the owning operation to flush. A timeout is an unconfirmed stop, never permission to replay it. */
export async function waitForQuotaWork<T>(promise: Promise<T>, timeoutMs = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('El ejecutor aún no confirmó la parada.')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export async function stopWorkItem(item: QuotaWorkItem, stopAndFlush: () => Promise<QuotaWorkItem>): Promise<QuotaWorkItem> {
  try { return await stopAndFlush(); }
  catch { return { ...item, outcome: 'unconfirmed', detail: 'El ejecutor no confirmó la parada o el guardado. Comprueba su estado antes de reanudar.' }; }
}
