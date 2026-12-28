import type { QuotaProvider } from '../../../../packages/contracts/src/quota-checkpoint.ts';
import type { WorkSignal } from '../../../../packages/contracts/src/work-signal.ts';

interface Sources {
  working(): boolean;
  needs(): boolean;
  agents(): readonly QuotaProvider[];
}

export function readWorkSignal(sources: Sources): WorkSignal {
  const state = sources.needs() ? 'needs' : sources.working() ? 'working' : 'idle';
  return { state, agents: state === 'idle' ? [] : [...new Set(sources.agents())].sort() };
}

/** Los servicios no comparten un aviso común. Mirar sus contadores en memoria no toca el disco, y solo se avisa si algo cambió. */
export function startWorkSignal(sources: Sources, send: (signal: WorkSignal) => boolean, every = 500) {
  let last = JSON.stringify({ state: 'idle', agents: [] });
  const timer = setInterval(() => {
    let next: WorkSignal;
    try { next = readWorkSignal(sources); } catch { return; }
    const key = JSON.stringify(next);
    if (key !== last && send(next)) last = key;
  }, every);
  timer.unref();
  return () => clearInterval(timer);
}
