import { ModelPicker, ModelChoice } from '../ui/model-identity.tsx';
import { useState } from 'react';
import { maxAgents, type LiveAgentView, type LiveNewAgent, type LiveProvider, type LiveSessionView } from '../../../../../packages/contracts/src/live-chat.ts';
import { effortLabel, isModelEffort } from '../../../../../packages/contracts/src/model-effort.ts';
import { ConnectButton } from '../agent-accounts.tsx';
import { ActionIcon } from '../ui/icons.tsx';
import { Signal } from '../ui/signal.tsx';
import { doing, isBusy, isOf, spentIn, standing, tokens } from './live-model.ts';
import { Do, Mark, Menu } from './live-parts.tsx';
import { live, useClient, useLiveTools, type Act } from './use-live.ts';

export const clientNames: Record<LiveProvider, string> = { 'claude-code': 'Claude', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
export type Choice = Pick<LiveNewAgent, 'model' | 'effort'>;

/** Modelo y esfuerzo que ofrece el cliente instalado, con la cuenta que usará. */
export function ModelFields({ provider, value, change, disabled }: { provider: LiveProvider; value: Choice; change: (next: Choice) => void; disabled?: boolean }) {
  const { info, retry } = useClient(provider);
  const models = info?.models ?? [];
  const usual = models.find(model => model.isDefault);
  const efforts = (value.model ? models.find(model => model.id === value.model) : usual)?.efforts ?? [];
  return <div className="lc-fields">
    <label>Modelo<ModelPicker value={value.model} disabled={disabled || !info} onChange={event => change({ model: event.target.value })}>
      <ModelChoice value="" model={usual?.id ?? provider}>{usual ? `${usual.name} · Predeterminado` : 'El que use el cliente'}</ModelChoice>
      {value.model && !models.some(model => model.id === value.model) && <ModelChoice value={value.model}>{value.model}</ModelChoice>}
      {models.map(model => <ModelChoice key={model.id} value={model.id}>{model.name}</ModelChoice>)}
    </ModelPicker></label>
    {efforts.length > 0 && <label>Esfuerzo<select value={value.effort ?? ''} disabled={disabled}
      onChange={event => change({ model: value.model, ...(isModelEffort(event.target.value) && { effort: event.target.value }) })}>
      <option value="">{effortLabel()}</option>
      {efforts.map(level => <option key={level} value={level}>{effortLabel(level)}</option>)}
    </select></label>}
    {!info ? <p role="status">Consultando sus modelos…</p>
      : info.problem ? <p role="alert">{info.problem} {info.needs === 'sign-in' ? <ConnectButton provider={provider} /> : <button type="button" className="lc-quiet" onClick={retry}>Reintentar</button>}</p>
        : info.account && <p>{`Usa la cuenta ${info.account}`}</p>}
  </div>;
}

/** Elegir un cliente instalado y su modelo. */
export function NewAgent({ installed, action, add }: { installed: readonly LiveProvider[]; action: string; add: (agent: LiveNewAgent) => Promise<unknown> | void }) {
  const [provider, setProvider] = useState<LiveProvider | null>(null);
  const [choice, setChoice] = useState<Choice>({ model: '' });
  const [busy, setBusy] = useState(false);
  if (!installed.length) return <p>No encontramos clientes instalados. Instala Claude Code, Codex, Antigravity u OpenCode y vuelve a abrir el chat.</p>;
  if (!provider) {
    return <><h3>Instalados en este equipo</h3>{installed.map(item => <button key={item} type="button" className="lc-option" onClick={() => { setProvider(item); setChoice({ model: '' }); }}>
      <Mark agent={{ provider: item, name: clientNames[item] }} />{clientNames[item]}</button>)}</>;
  }
  return <>
    <h3><Mark agent={{ provider, name: clientNames[provider] }} />{clientNames[provider]}</h3>
    <ModelFields provider={provider} value={choice} change={setChoice} disabled={busy} />
    <div className="lc-row lc-end">
      <button type="button" className="button" disabled={busy} onClick={() => setProvider(null)}>Volver</button>
      <button type="button" className="button primary" disabled={busy} onClick={async () => { setBusy(true); await add({ provider, ...choice }); setBusy(false); }}>{action}</button>
    </div>
  </>;
}

/** Los tokens que dice su cliente. ARCONTE no los estima. */
function Usage({ agent: { usage } }: { agent: LiveAgentView }) {
  return <section className="lc-usage"><h4>Consumo en esta conversación</h4>
    {usage ? <>
      <dl><div><dt>Entrada</dt><dd>{tokens(usage.input)}</dd></div><div><dt>En caché</dt><dd>{tokens(usage.cached)}</dd></div>
        <div><dt>Salida</dt><dd>{tokens(usage.output)}</dd></div><div><dt>Total de tokens</dt><dd>{tokens(spentIn(usage))}</dd></div></dl>
      <p>La entrada ya incluye la caché. El total suma entrada y salida.</p>
    </> : <p>Su cliente no ha dado cifras todavía.</p>}
  </section>;
}

function AgentMenu({ agent, view, close }: { agent: LiveAgentView; view: LiveSessionView; close: () => void }) {
  const { id, act, undo, confirm } = useLiveTools();
  const [choice, setChoice] = useState<Choice>({ model: agent.model, ...(agent.effort && { effort: agent.effort }) });
  const busy = isBusy(agent), pending = agent.pending.length;
  const joined = standing(view.items, agent.id).map(item => item.join.id);
  const moved = choice.model !== agent.model || choice.effort !== agent.effort;
  const count = pending === 1 ? 'un archivo' : `${pending} archivos`;
  return <>
    <h3><Mark agent={{ provider: agent.provider, name: agent.name }} />{agent.name}</h3>
    <ModelFields provider={agent.provider} value={choice} change={setChoice} disabled={busy} />
    {busy ? <p>Podrás cambiar su modelo cuando termine.</p>
      : moved && <Do act={act} className="button primary" run={() => live().configure(id, agent.id, choice.model, choice.effort).then(close)}>Usar este modelo</Do>}
    <Usage agent={agent} />
    <div className="lc-options">
      {pending > 0 && !busy && !agent.pause && <Do act={act} className="lc-option" run={() => live().join(id, agent.id, !!agent.waits).then(close)}><ActionIcon name="check" />{agent.waits ? `Unir de todos modos ${count}` : `Unir ahora ${count}`}</Do>}
      {pending > 0 && !busy && <button type="button" className="lc-option" onClick={() => {
        close();
        confirm({ title: `¿Descartar lo que ${agent.name} no ha unido?`, text: `Se borra de su copia: ${count}. Lo que ya está en tu carpeta no cambia.`, action: 'Descartar', run: () => live().discard(id, agent.id) });
      }}><ActionIcon name="trash" />Descartar lo que no ha unido</button>}
      {joined.length > 0 && <Do act={act} className="lc-option" run={() => undo(joined).then(close)}><ActionIcon name="undo" />Quitar de mi carpeta todo lo suyo</Do>}
      <button type="button" className="lc-option" onClick={() => {
        close();
        confirm({
          title: `¿Quitar a ${agent.name} de la conversación?`, action: 'Quitar',
          // Cerrar su cliente puede llevar segundos: la persona no los espera.
          run: async () => { void act(() => live().removeAgent(id, agent.id)); },
          text: pending ? `Se cierra y se borra su copia, con lo que no ha unido: ${count}. Lo que ya está en tu carpeta no cambia.` : 'Se cierra y se borra su copia. Lo que ya está en tu carpeta no cambia.',
        });
      }}><ActionIcon name="close" />Quitar de la conversación</button>
    </div>
  </>;
}

/** Quién participa y qué hace cada uno. */
export function Roster({ view, asking, installed, act }: { view: LiveSessionView; asking: ReadonlySet<string>; installed: readonly LiveProvider[]; act: Act }) {
  const team = view.agents.filter(agent => agent.status !== 'removed');
  const writing = new Set(view.items.filter(isOf('text')).filter(item => item.open).map(item => item.agent));
  return <div className="lc-roster" role="group" aria-label="Agentes de esta conversación">
    {team.map(agent => {
      const state = doing(agent, asking.has(agent.id) ? 'asking' : writing.has(agent.id) ? 'writing' : undefined);
      const waits = asking.has(agent.id) || agent.pause?.reason === 'clash';
      return <div key={agent.id} className="lc-chip" data-agent={agent.provider} data-attention={asking.has(agent.id) || !!agent.pause || undefined}>
        <Menu className="lc-who" name={`Opciones de ${agent.name}`} title={`${agent.name}: ${state}`} label={<><Mark agent={agent} />{waits ? <Signal state="needs" /> : isBusy(agent) && <Signal state="working" />}<span><b>{agent.name}</b><small>{state}</small></span></>}>
          {close => <AgentMenu agent={agent} view={view} close={close} />}</Menu>
        {isBusy(agent) && <Do act={act} className="lc-quiet" title={`Detener a ${agent.name}`} aria-label={`Detener a ${agent.name}`} run={() => live().stop(view.id, agent.id)}><ActionIcon name="stop" size={14} /></Do>}
      </div>;
    })}
    {team.length < maxAgents && <Menu className="lc-add" name="Añadir agente" aria-label="Añadir agente" title="Añadir agente" label={<><ActionIcon name="plus" />Añadir agente</>}>
      {close => <NewAgent installed={installed} action="Añadir" add={agent => act(async () => { if (await live().addAgent(view.id, agent)) close(); })} />}</Menu>}
  </div>;
}
