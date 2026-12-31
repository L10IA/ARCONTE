import { memo, useState } from 'react';
import type { LiveAction, LiveAgentView, LiveItem, LiveKept } from '../../../../../packages/contracts/src/live-chat.ts';
import { AgentMarkdown } from '../acp-markdown.tsx';
import { useKept } from '../kept-state.ts';
import { ActionIcon } from '../ui/icons.tsx';
import { Signal } from '../ui/signal.tsx';
import { agentDraft, liveDrafts } from './live-drafts.ts';
import { blocks, checked, designStep, doing, drawn, isOf, listed, spentIn, summary, type ItemOf, type Lane, type Round } from './live-model.ts';
import { CopyText, Counts, Do, Elapsed, Mark, Spent } from './live-parts.tsx';
import { live, useFollow, useLiveTools } from './use-live.ts';

const verbs: Record<Exclude<LiveAction, 'design'>, [now: string, done: string]> = {
  read: ['Lee', 'Leyó'], edit: ['Cambia', 'Cambió'], command: ['Ejecuta', 'Ejecutó'], search: ['Busca', 'Buscó'], web: ['Consulta', 'Consultó'], skill: ['Lee la skill', 'Leyó la skill'], tool: ['Usa', 'Usó'],
};
const answers: Record<ItemOf<'permission'>['state'], string> = {
  waiting: 'Espera tu permiso', once: 'Lo permitiste una vez', session: 'Lo permitiste en esta conversación', always: 'Lo permitiste siempre en este proyecto', denied: 'No lo permitiste', withdrawn: 'Ya no hizo falta tu permiso',
};
const noOutputs: [] = [];
const nothing = () => {};

/** Mientras trabaja se ven los últimos pasos. Al terminar queda una línea que se puede abrir. */
function Steps({ steps, live, asking }: { steps: ItemOf<'activity'>[]; live: boolean; asking: boolean }) {
  const [open, setOpen] = useState(false);
  const visible = live ? 4 : 1, hidden = steps.length - visible, folded = hidden > 0;
  const shown = open || !folded ? steps : live ? steps.slice(-visible) : [];
  const failed = steps.filter(step => step.state === 'failed').length;
  return <div className="lc-steps">
    {folded && <button type="button" className="lc-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
      {live ? open ? 'Ver solo los últimos pasos' : hidden === 1 ? 'Ver el paso anterior' : `Ver ${hidden} pasos anteriores` : summary(steps)}
      {!live && failed > 0 && <em>{failed === 1 ? 'un paso falló' : `${failed} pasos fallaron`}</em>}
    </button>}
    {shown.length > 0 && <ul>{shown.map(step => <li key={step.id} data-state={step.state}>
      {step.state === 'running' ? <Signal state={asking ? 'needs' : 'working'} /> : <ActionIcon name={step.state === 'failed' ? 'warning' : 'check'} size={13} />}
      <span>{step.action === 'design' ? designStep(step.title, step.state !== 'running')
        : <>{verbs[step.action][step.state === 'running' ? 0 : 1]} <code title={step.title}>{step.title}</code></>}{step.state === 'failed' && <em>falló</em>}</span>
    </li>)}</ul>}
  </div>;
}

/** El encargo de un reparto puede ser largo: se abre si se quiere leer entero. */
function Task({ text }: { text: string }) {
  const [open, setOpen] = useState(false), long = text.length > 200 || text.split('\n').length > 3;
  return <div className="lc-task"><p data-folded={long && !open || undefined}>{text}</p>
    {long && <button type="button" className="lc-fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Ver menos' : 'Ver el encargo completo'}</button>}</div>;
}

function Kept({ kept: { path, reason, beside }, name }: { kept: LiveKept; name: string }) {
  return <p className="lc-note">{reason === 'binary' ? `Se guardaron las dos versiones de ${path}. La de ${name} es ${beside}.`
    : beside ? `${path} quedó como ${beside}, porque en su sitio hay otra cosa.`
      : `${path} se conserva: uno lo había borrado o movido y otro lo cambió.`}</p>;
}

function Joined({ item: { join, files, check }, name }: { item: ItemOf<'join'>; name: string }) {
  const { act, undo, show } = useLiveTools();
  const { undoneBy } = join;
  return <>
    <div className="lc-joined" data-undone={!!undoneBy || undefined}>
      <ActionIcon name={undoneBy ? 'undo' : 'check'} size={15} />
      <p>{undoneBy ? 'Retirado de tu carpeta' : 'Unido a tu carpeta'}
        <small>{files === 1 ? 'un archivo' : `${files} archivos`} <Counts files={join.files} />{check && ', ' + checked[check]}</small></p>
      <button type="button" className="lc-quiet" onClick={() => show(join.id)}>Ver</button>
      <Do act={act} className="lc-quiet" run={() => undo([undoneBy ?? join.id])}>{undoneBy ? 'Volver a poner' : 'Deshacer'}</Do>
    </div>
    {join.kept?.map(kept => <Kept key={kept.path} kept={kept} name={name} />)}
  </>;
}

/** Lo que un agente hizo en LIENZO durante un turno. */
function Drawn({ item }: { item: ItemOf<'design'> }) {
  const { id, act, showDesign } = useLiveTools();
  const { undone, kept, settled } = item;
  return <>
    <div className="lc-joined" data-undone={undone}>
      <ActionIcon name={undone ? 'undo' : 'check'} size={15} />
      <p>{!undone ? 'Hecho en LIENZO' : kept ? 'Retirado en parte de LIENZO' : 'Retirado de LIENZO'}<small>{drawn(item)}</small>
        {settled && <small>Ya no se puede deshacer desde aquí</small>}</p>
      {showDesign && <button type="button" className="lc-quiet" onClick={() => showDesign(Object.keys(item.pages))}>Ver</button>}
      {!settled && <Do act={act} className="lc-quiet" run={() => live().undoDesign(id, item.id)}>{undone ? 'Volver a poner' : 'Deshacer'}</Do>}
    </div>
    {!!kept && <p className="lc-note">Se conservó lo que alguien cambió o usa desde entonces.</p>}
  </>;
}

function Entry({ item, agent: { id, name } }: { item: Exclude<LiveItem, { kind: 'activity' }>; agent: LiveAgentView }) {
  if (item.kind === 'text') return <div className="lc-text" data-open={item.open || undefined}><AgentMarkdown text={item.text} outputs={noOutputs} open={nothing} disabled hideSource /></div>;
  if (item.kind === 'person') {
    return <div className="lc-aside"><b>Tú</b><p>{item.text}</p>
      {item.waiting.includes(id) ? <small>Lo leerá al terminar lo que hace</small> : item.missed?.includes(id) && <small>No llegó a leerlo</small>}</div>;
  }
  if (item.kind === 'permission') return <p className="lc-note lc-asked" title={item.title} data-tone={item.state === 'waiting' ? 'warning' : undefined}>{answers[item.state]}: {item.action === 'design' ? designStep(item.title) : <code>{item.title}</code>}</p>;
  if (item.kind === 'join') return <Joined item={item} name={name} />;
  if (item.kind === 'design') return <Drawn item={item} />;
  if (item.kind === 'notice') return <p className="lc-note" data-tone={item.tone}>{item.text}</p>;
  return null;
}

/** Decirle algo a uno sin que los demás se enteren ni se detengan. */
function Aside({ agent }: { agent: LiveAgentView }) {
  const { id, act, inStudio } = useLiveTools();
  const [drafts, setDrafts] = useKept(liveDrafts);
  const [sending, setSending] = useState(false);
  const key = agentDraft(id, agent.id), text = drafts[key] ?? '', label = `Decirle algo a ${agent.name}`;
  return <form className="lc-tell" onSubmit={async event => {
    event.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    if (await act(() => live().send(id, text, [agent.id], inStudio))) setDrafts(all => all[key] === text ? { ...all, [key]: '' } : all);
    setSending(false);
  }}><input aria-label={label} placeholder={label} value={text} maxLength={8000} onChange={event => setDrafts(all => ({ ...all, [key]: event.target.value }))} /></form>;
}

interface LaneProps {
  lane: Lane;
  agent: LiveAgentView;
  from: string;
  /** Está trabajando en esta ronda. */
  live: boolean;
  asking: boolean;
  /** Es su última respuesta: desde aquí se le puede contestar. */
  latest: boolean;
}

const LaneCard = memo(function LaneCard({ lane, agent, from, live, asking, latest }: LaneProps) {
  const { ref, onScroll } = useFollow<HTMLDivElement>(lane.items);
  const last = lane.items.at(-1);
  const written = lane.items.filter(isOf('text')).map(item => item.text).join('\n\n');
  const idle = live && !asking && !(last?.kind === 'text' && last.open) && !(last?.kind === 'activity' && last.state === 'running');
  const list = blocks(lane.items);
  return <article className="lc-lane" data-agent={agent.provider} data-live={live || undefined} aria-label={agent.name}>
    <header><Mark agent={{ provider: agent.provider, name: agent.name, model: lane.model }} /><b>{agent.name}</b>
      {(live || last) && <Elapsed from={from} {...(!live && { to: last!.at })} />}
      {lane.usage && <Spent usage={lane.usage} />}
      {!live && written && <CopyText text={written} />}</header>
    <div className="lc-said-by" ref={ref} onScroll={onScroll}>
      {lane.task && <Task text={lane.task} />}
      {list.map((block, i) => 'steps' in block ? <Steps key={block.id} steps={block.steps} live={live && i === list.length - 1} asking={asking} /> : <Entry key={block.id} item={block.item as Exclude<LiveItem, { kind: 'activity' }>} agent={agent} />)}
      {idle && <p className="lc-now"><Signal state="working" />{doing(agent)}</p>}
    </div>
    {latest && agent.status !== 'removed' && <Aside agent={agent} />}
  </article>;
}, (a, b) => a.live === b.live && a.asking === b.asking && a.latest === b.latest && a.from === b.from && a.lane.task === b.lane.task && a.lane.model === b.lane.model && spentIn(a.lane.usage) === spentIn(b.lane.usage) &&
  a.agent.name === b.agent.name && (!a.live && a.agent.status === b.agent.status || doing(a.agent) === doing(b.agent)) &&
  a.lane.items.length === b.lane.items.length && a.lane.items.every((item, i) => item === b.lane.items[i]));

function Said({ item, name }: { item: ItemOf<'person'>; name: (id: string) => string }) {
  const { to, waiting, missed = [], text } = item;
  return <div className="lc-said"><p>{text}</p>
    {to.length > 0 && <small>{`Para ${listed(to.map(name))}`}</small>}
    {waiting.length > 0 && <small>{`Sin leer todavía: ${listed(waiting.map(name))}`}</small>}
    {missed.length > 0 && <small>{`No llegó a leerlo: ${listed(missed.map(name))}`}</small>}
  </div>;
}

/** Lo que se quitó de la carpeta, o se volvió a poner. */
function Undone({ item: { join, files } }: { item: ItemOf<'join'> }) {
  const { act, undo, show } = useLiveTools();
  return <div className="lc-joined lc-undone" data-undone={!!join.undoneBy || undefined}>
    <ActionIcon name="undo" size={15} />
    <p>{join.undoneBy ? 'Volviste a poner lo que habías quitado' : 'Quitaste trabajo de tu carpeta'}<small>{files === 1 ? 'un archivo' : `${files} archivos`} <Counts files={join.files} /></small></p>
    <button type="button" className="lc-quiet" onClick={() => show(join.id)}>Ver</button>
    {!join.undoneBy && <Do act={act} className="lc-quiet" run={() => undo([join.id])}>Volver a poner</Do>}
  </div>;
}

export function RoundView({ round, agents, asking, latest }: {
  round: Round; agents: readonly LiveAgentView[]; asking: ReadonlySet<string>; /** Última ronda de cada agente. */ latest: ReadonlyMap<string, number>;
}) {
  const { person, lanes, notes } = round;
  const name = (id: string) => agents.find(agent => agent.id === id)?.name ?? id;
  return <section className="lc-round" aria-label={person ? 'Mensaje y respuestas' : 'Antes del primer mensaje'}>
    {person && <Said item={person} name={name} />}
    {lanes.length > 0 && <div className="lc-lanes" data-count={Math.min(lanes.length, 5)}>{lanes.map(lane => {
      const agent = agents.find(entry => entry.id === lane.agent);
      return agent && <LaneCard key={lane.agent} lane={lane} agent={agent} from={person?.at ?? lane.items[0]?.at ?? ''} latest={latest.get(lane.agent) === round.id}
        live={agent.round === round.id && ['starting', 'working', 'joining', 'checking'].includes(agent.status)} asking={asking.has(lane.agent)} />;
    })}</div>}
    {notes.map(item => item.kind === 'join' ? <Undone key={item.id} item={item} /> : item.kind === 'notice' && <p key={item.id} className="lc-note" data-tone={item.tone}>{item.text}</p>)}
  </section>;
}
