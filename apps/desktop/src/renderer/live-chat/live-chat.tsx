import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LiveProvider, LiveSessionView, LiveSetup } from '../../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from '../acp-feedback.ts';
import { LocalDialog } from '../chat-requests.tsx';
import { useKept } from '../kept-state.ts';
import { ActionIcon } from '../ui/icons.tsx';
import { Changes, undoQuestion, type Focus } from './live-changes.tsx';
import { Composer } from './live-composer.tsx';
import { Dock } from './live-dock.tsx';
import { liveLayout, liveOpen, writeLive, type LiveLayout } from './live-drafts.ts';
import { RoundView } from './live-lane.tsx';
import { isOf, news, onTop, rounds, standing, type LiveTool, type News } from './live-model.ts';
import { Confirm, Counts, Do, Menu } from './live-parts.tsx';
import { Conversations, Start, useConversations } from './live-start.tsx';
import { Roster } from './live-team.tsx';
import { live, LiveContext, useAct, useConversation, useFollow, useRemainingHeight, type LiveTools, type Question } from './use-live.ts';
import './live-chat.css';

/** Rondas que se pintan de entrada. Las anteriores se piden. */
const shownRounds = 12;

interface UndoClash { files: string[]; joins: string[]; later: ReturnType<typeof onTop> }

/** Cuando se muestra junto al diseño, dentro de LIENZO, o puede llevar hasta él. */
type Beside = Pick<LiveTools, 'inStudio' | 'showDesign'> & { /** Avisa de si algo espera a la persona. */ waits?: (waiting: boolean) => void;
  /** Abre LIENZO o FORJA con lo que se escribió tras su comando. */ onTool?: (tool: LiveTool, text: string) => void };

/** Dice en voz alta lo nuevo, una vez. Lo que ya estaba al abrir la conversación, o al volver a ella, no se repite. */
function Aloud({ view, active }: { view: LiveSessionView; active: boolean }) {
  const last = news(view), heard = useRef(last);
  const [said, say] = useState<News>();
  useEffect(() => {
    const before = heard.current;
    if (last && (!before || last.id > before.id || last.id === before.id && last.text !== before.text)) {
      heard.current = last;
      if (active) return say(last);
    }
    if (!active) say(undefined);
  }, [last?.id, last?.text, active]);
  return <p className="visually-hidden" role="status">{said && <span key={said.id + said.text}>{said.text}</span>}</p>;
}

function Conversation({ id, project, installed, active, toolbar, leave, openOther, inStudio, showDesign, waits, onTool }: Beside & {
  id: string; project: { id: string; name: string }; installed: readonly LiveProvider[]; active: boolean; toolbar: HTMLElement | null;
  leave: () => void; openOther: (id: string) => void;
}) {
  const { view, problem: lost, retry } = useConversation(id);
  const { act, problem, forget } = useAct();
  const [question, setQuestion] = useState<Question>();
  const [clash, setClash] = useState<UndoClash>();
  const [panel, setPanel] = useState(false);
  const [focus, setFocus] = useState<Focus>();
  const [layouts, setLayouts] = useKept(liveLayout);
  const [older, setOlder] = useState(0);
  const layout = inStudio ? 'thread' : layouts.last ?? 'columns';
  const foot = useRef<HTMLDivElement>(null);
  const items = view?.items;
  const undo = useCallback(async (joins: string[]) => {
    const result = await live().undo(id, joins);
    if (result.kind === 'nothing') throw new Error('Ese trabajo ya no está en tu carpeta: no hay nada que deshacer.');
    if (result.kind === 'clash') setClash({ files: result.files, joins, later: onTop(items ?? [], result.joinId, result.files).filter(join => !joins.includes(join.id)) });
  }, [id, items]);
  const show = useCallback((join: string) => { setPanel(true); setFocus(last => ({ join, n: (last?.n ?? 0) + 1 })); }, []);
  const tools = useMemo<LiveTools>(() => ({ id, act, undo, show, confirm: setQuestion, inStudio, showDesign }), [id, act, undo, show, inStudio, showDesign]);
  const list = useMemo(() => view ? rounds(view) : [], [view]);
  const latest = useMemo(() => new Map(list.flatMap(round => round.lanes.map(lane => [lane.agent, round.id] as const))), [list]);
  const asking = useMemo(() => new Set(items?.filter(isOf('permission')).filter(item => item.state === 'waiting').map(item => item.agent)), [items]);
  const { ref, away, onScroll, follow } = useFollow<HTMLDivElement>(view, layout);
  const waiting = asking.size > 0 || !!view?.agents.some(agent => agent.pause);
  useEffect(() => { waits?.(waiting); return () => waits?.(false); }, [waiting, waits]);
  if (!view) {
    return <div className="lc-start">{lost ? <><p role="alert" className="acp-warning">{lost}</p>
      <div className="lc-row"><button type="button" className="button" onClick={retry}>Reintentar</button><button type="button" className="button" onClick={leave}>Volver al inicio</button></div></>
      : <p role="status">Abriendo la conversación…</p>}</div>;
  }
  const first = Math.max(0, list.length - shownRounds - older);
  const joined = standing(view.items).flatMap(item => item.join.files);
  const name = (agent: string) => view.agents.find(entry => entry.id === agent)?.name ?? agent;
  return <LiveContext value={tools}>
    {active && toolbar && createPortal(<>
      <Menu className="button lc-title" name="Conversaciones" label={<><span>{view.title || 'Conversación nueva'}</span><i aria-hidden="true">▾</i></>}>
        {close => <OtherConversations project={project} current={id} leave={() => { close(); leave(); }} open={other => { close(); openOther(other); }} remove={next => { close(); setQuestion(next); }} />}</Menu>
      {!inStudio && <div className="lc-segment" role="group" aria-label="Cómo se ven las respuestas">{([['columns', 'Columnas'], ['thread', 'Hilo']] as [LiveLayout, string][]).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={layout === key} onClick={() => setLayouts({ last: key })}>{label}</button>)}</div>}
      <button type="button" className="button" aria-expanded={panel} onClick={() => setPanel(!panel)}>Cambios {joined.length > 0 && <Counts files={joined} />}</button>
    </>, toolbar)}
    <Roster view={view} asking={asking} installed={installed} act={act} />
    <div className="lc-body" data-panel={panel || undefined}>
      <div className="lc-talk" data-layout={layout}>
        <div className="lc-thread" ref={ref} onScroll={onScroll}>
          {first > 0 && <button type="button" className="lc-quiet lc-older" onClick={() => setOlder(n => n + shownRounds)}>Ver lo anterior</button>}
          {list.slice(first).map(round => <RoundView key={round.id} round={round} agents={view.agents} asking={asking} latest={latest} />)}
        </div>
        <div className="lc-foot" ref={foot}>
          {away && <button type="button" className="button lc-last" onClick={follow}>Ir a lo último</button>}
          {lost && <p role="alert" className="acp-warning">{lost} <button type="button" className="lc-quiet" onClick={retry}>Reintentar</button></p>}
          {problem && <p role="alert" className="acp-warning">{problem} <button type="button" className="lc-quiet" onClick={forget}>Cerrar</button></p>}
          <Dock view={view} answered={() => foot.current?.querySelector('textarea')?.focus()} />
          <Composer view={view} sent={follow} onTool={onTool} />
        </div>
      </div>
      {panel && <Changes view={view} {...(focus && { focus })} close={() => setPanel(false)} />}
    </div>
    <Aloud view={view} active={active} />
    {question && <Confirm question={question} act={act} close={() => setQuestion(undefined)} />}
    {clash && <LocalDialog title="Hay cambios encima" close={() => setClash(undefined)}>
      <p>{undoQuestion(clash.files, clash.later, name)}</p>
      <div className="lc-row lc-end"><button type="button" className="button" data-initial-focus onClick={() => setClash(undefined)}>Dejarlo como está</button>
        {clash.later.length > 0 && <Do act={act} className="button lc-danger" run={() => {
          setClash(undefined);
          return undo([...clash.joins, ...clash.later.map(join => join.id)]);
        }}>Quitar también lo posterior</Do>}</div>
    </LocalDialog>}
  </LiveContext>;
}

function OtherConversations({ project, current, leave, open, remove }: {
  project: { id: string; name: string }; current: string; leave: () => void; open: (id: string) => void; remove: (question: Question) => void;
}) {
  const { list, problem } = useConversations(project.id);
  return <>
    <button type="button" className="lc-option" onClick={leave}><ActionIcon name="plus" />Nueva conversación</button>
    {problem ? <p role="alert">{problem}</p> : !list ? <p role="status">Leyendo las conversaciones…</p>
      : <Conversations list={list} current={current} open={open} remove={(question, id) => remove({ ...question, run: () => question.run().then(() => { if (id === current) leave(); }) })} />}
  </>;
}

/** El chat en vivo de un proyecto: la conversación abierta o la pantalla para empezar otra. */
export function LiveWorkspace({ project, active, toolbar, transfer, clearTransfer, inStudio, showDesign, waits, talkOnly, onTool }: Beside & {
  talkOnly?: (text: string) => void;
  project: { id: string; name: string }; active: boolean; toolbar: HTMLElement | null; /** Texto que llega de otro modo del chat. */ transfer?: string; clearTransfer?: () => void;
}) {
  const [open, setOpen] = useKept(liveOpen);
  const [setup, setSetup] = useState<LiveSetup>();
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [question, setQuestion] = useState<Question>();
  const { act, problem: failed } = useAct();
  const { list, reload } = useConversations(project.id);
  // En LIENZO ocupa lo mismo que el estudio.
  const { ref, top } = useRemainingHeight(active && !inStudio);
  const id = open[project.id] ?? '';
  const go = (next: string) => { setOpen(all => ({ ...all, [project.id]: next })); if (!next) { reload(); setAttempt(n => n + 1); } };
  useEffect(() => {
    let alive = true;
    live().setup(project.id).then(next => { if (alive) { setSetup(next); setProblem(''); } },
      cause => { if (alive) setProblem(stripIpcErrorPrefix(cause, 'No se pudo preparar el chat en vivo.')); });
    return () => { alive = false; };
  }, [project.id, attempt]);
  useEffect(() => {
    if (!transfer) return;
    writeLive(project.id, transfer);
    clearTransfer?.();
  }, [transfer]);
  return <div ref={ref} className="lc-space" style={inStudio ? undefined : { height: `calc(100dvh - ${top}px)` }}>
    {id ? <Conversation key={id} id={id} project={project} installed={setup?.installed ?? []} active={active} toolbar={toolbar} leave={() => go('')} openOther={go} inStudio={inStudio} onTool={onTool} showDesign={showDesign} waits={waits} />
      : problem ? <div className="lc-start"><p role="alert" className="acp-warning">{problem} <button type="button" className="button" onClick={() => setAttempt(n => n + 1)}>Reintentar</button></p></div>
        : setup && <Start key={project.id} project={project} setup={setup} conversations={list ?? []} remove={setQuestion} opened={go} inStudio={inStudio} talkOnly={talkOnly} onTool={onTool} />}
    {failed && !id && <p role="alert" className="acp-warning">{failed}</p>}
    {question && <Confirm question={{ ...question, run: () => question.run().then(reload) }} act={act} close={() => setQuestion(undefined)} />}
  </div>;
}
