import { useEffect, useRef, useState } from 'react';
import type { QuotaProvider } from '../../../../../packages/contracts/src/quota-checkpoint.ts';
import type { WorkSignal } from '../../../../../packages/contracts/src/work-signal.ts';
import type { MarkSignal } from './icons.tsx';

/** Cuadro ámbar suelto. No dice nada solo: siempre va junto a un texto que explica el estado. */
export function Signal({ state }: { state: MarkSignal }) {
  return <span className="signal" data-state={state} aria-hidden="true" />;
}

const quiet: WorkSignal = { state: 'idle', agents: [] };

/** El trabajo de toda la aplicación. Al acabar pasa un instante por `done` para que el cuadro se asiente. */
export function useWorkSignal(): { state: MarkSignal; agents: readonly QuotaProvider[] } {
  const [signal, setSignal] = useState(quiet);
  const [settling, setSettling] = useState(false);
  const before = useRef(quiet.state);
  useEffect(() => {
    const api = window.arconte.workSignal;
    if (!api) return;
    let heard = false, alive = true;
    const off = api.onChange(next => { heard = true; setSignal(next); });
    api.get().then(next => { if (alive && !heard) setSignal(next); }, () => {});
    return () => { alive = false; off(); };
  }, []);
  useEffect(() => {
    const ended = before.current !== 'idle' && signal.state === 'idle';
    before.current = signal.state;
    setSettling(ended);
    if (!ended) return;
    const timer = setTimeout(() => setSettling(false), 600);
    return () => clearTimeout(timer);
  }, [signal.state]);
  return { state: settling ? 'done' : signal.state, agents: signal.agents };
}

const names: Record<QuotaProvider, string> = { codex: 'Codex', 'claude-code': 'Claude', antigravity: 'Antigravity', other: 'Otro modelo' };

/** Al lado del logotipo, quién trabaja o que alguien te espera. En reposo no ocupa sitio. */
export function BrandSignal({ state, agents }: { state: MarkSignal; agents: readonly QuotaProvider[] }) {
  const active = state === 'working' || state === 'needs';
  const who = agents.map(agent => names[agent]).join(', ');
  return <span className="brand-signal" translate="yes" data-state={state} data-testid="work-signal" role="status"
    aria-live={document.documentElement.dataset.announce === 'false' ? 'off' : 'polite'} title={active && who ? who : undefined}>
    {state === 'needs' ? 'Te necesita' : state === 'working' ? 'Trabajando' : ''}
    {active && who && <span className="visually-hidden">{who}</span>}
  </span>;
}
