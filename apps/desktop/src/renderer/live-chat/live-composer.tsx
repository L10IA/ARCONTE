import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { LiveAgentView, LiveSessionView } from '../../../../../packages/contracts/src/live-chat.ts';
import { useKept } from '../kept-state.ts';
import { composerKey, composerKeys } from '../ui/composer-key.ts';
import { ActionIcon } from '../ui/icons.tsx';
import { liveDrafts } from './live-drafts.ts';
import { isBusy, matching, mentioned, opening, readers, type Mention, mentionAt, stillThere, toolCommand, toolCommands, type LiveTool } from './live-model.ts';
import { Do, Mark } from './live-parts.tsx';
import { live, useLiveTools, useSkills } from './use-live.ts';

type Named = Pick<LiveAgentView, 'id' | 'name' | 'provider'>;
interface Option { id: string; /** Lo que se escribe tras el signo. */ word: string; shown: ReactNode }

/** Un cuadro de texto que propone a quién dirigirse al escribir @ y qué skill usar al escribir /. */
export function Prompt({ value, change, team, projectId, ready, label, placeholder, autoFocus, tools }: {
  value: string; change: (text: string) => void; team: readonly Named[]; projectId: string; ready: boolean; label: string; placeholder: string; autoFocus?: boolean; /** Ofrece también LIENZO y FORJA. */ tools?: boolean;
}) {
  const id = useId(), field = useRef<HTMLTextAreaElement>(null);
  const [noted, setMention] = useState<Mention | null>(null), mention = stillThere(noted, value);
  /** La que se marcó con las flechas. */
  const [at, setAt] = useState<number>();
  const naming = mention?.sign === '/', skills = useSkills(projectId, naming);
  const offered = tools && naming && !value.slice(0, mention!.start).trim() ? toolCommands.filter(({ command }) => command.startsWith(mention!.typed)) : [];
  const found: Option[] = !mention ? []
    : naming ? [...offered, ...matching((skills ?? []).filter(({ command }) => !offered.some(tool => tool.command === command)), mention.typed)].map(({ command, about }) => ({ id: command, word: command, shown: <><b>/{command}</b><small>{about}</small></> }))
      : team.filter(agent => agent.name.toLowerCase().startsWith(mention.typed)).map(agent => ({ id: agent.id, word: agent.name, shown: <><Mark agent={agent} />{agent.name}</> }));
  // Con el nombre ya completo, Enter envía.
  const options = found.length === 1 && found[0]!.word.toLowerCase() === mention?.typed ? [] : found;
  // En medio de una frase ninguna está marcada de antemano: Enter envía lo escrito.
  const chosen = options[Math.min(at ?? (naming && !opening(value.slice(0, mention.start)) ? -1 : 0), options.length - 1)];
  const look = () => {
    const { selectionStart, selectionEnd, value } = field.current!;
    const next = selectionStart === selectionEnd ? mentionAt(value, selectionStart) : null;
    setMention(next);
    if (next?.typed !== mention?.typed || next?.sign !== mention?.sign) setAt(undefined);
  };
  function insert({ word }: Option) {
    const { sign, start, typed } = mention!, text = `${sign}${word} `, rest = value.slice(start + 1 + typed.length).replace(/^ /, '');
    change(value.slice(0, start) + text + rest);
    setMention(null);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(start + text.length, start + text.length);
    });
  }
  function key(event: KeyboardEvent<HTMLTextAreaElement>) {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const taken = event.key === 'Tab' ? chosen ?? options[0] : event.key === 'Enter' ? chosen : undefined;
    if (!options.length || event.nativeEvent.isComposing || event.ctrlKey || event.shiftKey || event.altKey || !step && !taken && event.key !== 'Escape') {
      composerKey(event, ready);
      return;
    }
    event.preventDefault();
    if (step) setAt(((chosen ? options.indexOf(chosen) : step > 0 ? -1 : 0) + step + options.length) % options.length);
    else if (taken) insert(taken);
    else setMention(null);
  }
  return <div className="lc-prompt">
    {!!options.length && <ul id={id} role="listbox" aria-label={naming ? offered.length ? 'Herramientas y skills' : 'Skills activas' : 'Agentes'}>{options.map(option =>
      <li key={option.id} id={id + option.id} role="option" aria-selected={option === chosen} onPointerDown={event => { event.preventDefault(); insert(option); }}>{option.shown}</li>)}</ul>}
    {naming && <p className="visually-hidden" role="status">{options.length && !chosen ? 'Hay skills que encajan. Elige una con las flechas o con Tab.' : ''}</p>}
    {naming && (!offered.length || !mention.typed) && skills?.length === 0 && <p role="status">No tienes skills activas para este proyecto. Actívalas en Configuración, en «Skills y plugins».</p>}
    <textarea ref={field} rows={1} value={value} maxLength={200_000} aria-label={label} placeholder={placeholder} autoFocus={autoFocus}
      aria-autocomplete="list" aria-controls={options.length ? id : undefined} aria-activedescendant={chosen && id + chosen.id}
      onChange={event => { change(event.target.value); look(); }} onSelect={look} onBlur={() => setMention(null)} onKeyDown={key} />
  </div>;
}

export function Composer({ view, sent, onTool }: { view: LiveSessionView; sent: () => void; onTool?: (tool: LiveTool, text: string) => void }) {
  const { id, act, inStudio } = useLiveTools();
  const [drafts, setDrafts] = useKept(liveDrafts);
  const [sending, setSending] = useState(false);
  const text = drafts[id] ?? '';
  const team = view.agents.filter(agent => agent.status !== 'removed'), busy = team.filter(isBusy);
  const to = mentioned(text, team), tool = onTool && toolCommand(text);
  const ready = !!text.trim() && (!!team.length || !!tool) && !sending;
  const write = (next: string) => setDrafts(all => ({ ...all, [id]: next }));
  return <form className="lc-composer" onSubmit={async event => {
    event.preventDefault();
    if (!ready) return;
    if (tool) { write(''); onTool!(tool.tool, tool.text); return; }
    setSending(true);
    if (await act(() => live().send(id, text, to, inStudio))) {
      setDrafts(all => all[id] === text ? { ...all, [id]: '' } : all);
      sent();
    }
    setSending(false);
  }}>
    <Prompt value={text} change={write} team={team} projectId={view.projectId} ready={ready} tools={!!onTool} label="Mensaje para el equipo"
      placeholder={inStudio ? 'Pide un cambio en el diseño' : team.length > 1 ? 'Escribe al equipo. Con @ eliges a uno y con / una skill' : 'Escribe un mensaje. Con / eliges una skill'} />
    <div className="lc-row">
      <small>{!team.length ? 'Añade un agente para continuar.' : text.trim() && readers(team, to) || !inStudio && composerKeys}</small>
      {busy.length > 1 && <Do act={act} run={() => Promise.all(busy.map(agent => live().stop(id, agent.id)))}><ActionIcon name="stop" />Detener a todos</Do>}
      <button type="submit" className="button primary" disabled={!ready}><ActionIcon name="send" />Enviar</button>
    </div>
  </form>;
}
