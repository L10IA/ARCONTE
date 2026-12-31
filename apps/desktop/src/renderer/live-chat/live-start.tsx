import { useEffect, useState } from 'react';
import { maxAgents, type LiveNewAgent, type LiveSessionView, type LiveSetup, type LiveSummary } from '../../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from '../acp-feedback.ts';
import { useKept } from '../kept-state.ts';
import { composerKeys } from '../ui/composer-key.ts';
import { finishFirstSteps } from '../first-steps.tsx';
import { ActionIcon } from '../ui/icons.tsx';
import { Signal } from '../ui/signal.tsx';
import { Prompt } from './live-composer.tsx';
import { forgetDrafts, liveDrafts, liveTeams, newDraft } from './live-drafts.ts';
import { listed, mentioned, toolCommand, type LiveTool } from './live-model.ts';
import { Mark, Menu } from './live-parts.tsx';
import { clientNames, ModelFields, NewAgent } from './live-team.tsx';
import { live, useAct, useClients, type Question } from './use-live.ts';

const date = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const gigabyte = 1024 ** 3;

/** Las conversaciones de un proyecto, de la más reciente a la más antigua. */
export function useConversations(projectId: string) {
  const [list, setList] = useState<LiveSummary[]>();
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    live().list(projectId).then(next => { if (alive) { setList(next); setProblem(''); } },
      cause => { if (alive) setProblem(stripIpcErrorPrefix(cause, 'No se pudieron leer las conversaciones.')); });
    return () => { alive = false; };
  }, [projectId, attempt]);
  return { list, problem, reload: () => setAttempt(n => n + 1) };
}

export function Conversations({ list, current, open, remove }: {
  list: readonly LiveSummary[]; current?: string; open: (id: string) => void; remove: (question: Question, id: string) => void;
}) {
  return <ul className="lc-list">{list.map(({ id, title, agents, updatedAt, working, damaged }) => {
    const name = damaged ? 'No se pudo leer esta conversación' : title || 'Sin mensajes todavía';
    return <li key={id}>
      <button type="button" className="lc-option" aria-current={id === current || undefined} disabled={damaged} onClick={() => open(id)}>
        <span><b>{name}</b><small>{[listed(agents), updatedAt && date.format(new Date(updatedAt))].filter(Boolean).join(', ')}</small></span>
        {working && <small className="lc-running"><Signal state="working" />Trabajando</small>}
      </button>
      <button type="button" className="lc-quiet" aria-label={`Borrar «${name}»`} title="Borrar" onClick={() => remove({
        title: '¿Borrar esta conversación?', text: (working ? 'Sus agentes se detienen. ' : '')
          + 'Se borran los mensajes, las copias de los agentes y lo que no se haya unido. Lo que ya está en tu carpeta no cambia, pero dejará de poder deshacerse desde aquí.',
        action: 'Borrar', run: () => live().remove(id).then(() => forgetDrafts(id)),
      }, id)}><ActionIcon name="trash" size={15} /></button>
    </li>;
  })}</ul>;
}

/** Varios agentes del mismo cliente se distinguen por un número, como en la conversación. */
const named = (team: readonly LiveNewAgent[]) => team.map(({ provider, model }, i) => {
  const n = team.slice(0, i + 1).filter(agent => agent.provider === provider).length;
  return { id: String(i), provider, model, name: clientNames[provider] + (n > 1 ? ' ' + n : '') };
});

export function Start({ project, setup, conversations, remove, opened, inStudio, talkOnly, onTool }: {
  project: { id: string; name: string }; setup: LiveSetup; conversations: readonly LiveSummary[]; inStudio?: boolean;
  remove: (question: Question) => void; opened: (id: string) => void; /** Conversar sobre la carpeta sin que nadie la cambie. */ talkOnly?: (text: string) => void; onTool?: (tool: LiveTool, text: string) => void;
}) {
  const { act, problem } = useAct();
  const [drafts, setDrafts] = useKept(liveDrafts);
  const [teams, setTeams] = useKept(liveTeams);
  const [check, setCheck] = useState(setup.check ?? '');
  const [starting, setStarting] = useState(false);
  const { installed, freeMemory } = setup, key = newDraft(project.id), text = drafts[key] ?? '';
  const kept = teams[project.id]?.filter(agent => installed.includes(agent.provider));
  // Con un agente basta para empezar. Se propone el último que se usó o, si no, el primero que puede contestar.
  const states = useClients(installed);
  const last = Object.values(teams).at(-1)?.map(agent => agent.provider) ?? [];
  const order = [...last.filter(provider => installed.includes(provider)), ...installed];
  const first = order.find(provider => !states[provider]?.problem) ?? order[0];
  const team = kept?.length ? kept : first ? [{ provider: first, model: '' } satisfies LiveNewAgent] : [];
  const offline = team.filter(({ provider }) => states[provider]?.problem);
  const people = named(team), tool = onTool && toolCommand(text);
  const ready = !!text.trim() && !starting && (!!tool || !!team.length && !offline.length);
  const save = (next: LiveNewAgent[]) => setTeams(all => ({ ...all, [project.id]: next }));

  async function start() {
    if (tool) { setDrafts(all => ({ ...all, [key]: '' })); onTool!(tool.tool, tool.text); return; }
    let view: LiveSessionView | null = null;
    setStarting(true);
    const done = await act(async () => { view = await live().start({ projectId: project.id, agents: team, check: check.trim() || null }); });
    if (done && view) {
      const { id, agents } = view as LiveSessionView;
      save(team);
      finishFirstSteps();
      // El mensaje pasa a la conversación antes de enviarlo: si algo falla, sigue escrito ahí.
      setDrafts(all => ({ ...all, [key]: '', [id]: text }));
      opened(id);
      await live().send(id, text, mentioned(text, agents), inStudio).then(() => setDrafts(all => all[id] === text ? { ...all, [id]: '' } : all), () => {});
    } else setStarting(false);
  }

  return <div className="lc-start">
    <h2>{inStudio ? '¿Qué diseñamos?' : `¿Qué hacemos en ${project.name}?`}</h2>
    <p>{inStudio ? 'El agente cambia el diseño delante de ti y tú puedes seguir editándolo a la vez. Lo que haga se quita desde su mensaje, sin tocar lo tuyo.'
      : 'El agente lee, escribe y ejecuta en su propia copia. Lo que termina llega solo a tu carpeta y lo puedes deshacer. Añade más agentes cuando quieras repartir el trabajo.'}</p>
    <form className="lc-composer" onSubmit={event => { event.preventDefault(); if (ready) void start(); }}>
      <Prompt value={text} change={next => setDrafts(all => ({ ...all, [key]: next }))} team={people} projectId={project.id} ready={ready} autoFocus tools={!!onTool}
        label="Primer mensaje" placeholder={inStudio ? 'Describe la pantalla o el cambio que quieres.' : team.length > 1 ? 'Describe lo que quieres. El primero de la lista lo reparte entre todos.' : 'Pide un cambio, una revisión o una explicación.'} />
      <div className="lc-row"><small>{composerKeys}</small>
        <button type="submit" className="button primary" disabled={!ready}><ActionIcon name="send" />{starting ? 'Esperando tu aprobación…' : 'Empezar'}</button></div>
    </form>
    {offline.length > 0 && <p role="status" className="lc-note" data-tone="warning">{`Para empezar, conecta ${listed(offline.map(({ provider }) => clientNames[provider]))} aquí abajo o elige otro agente.`}</p>}
    {problem && <p role="alert" className="acp-warning">{problem}{talkOnly && <> <button type="button" className="button" onClick={() => talkOnly(text)}>Conversar sin tocar archivos</button></>}</p>}
    <section aria-labelledby="lc-team-title">
      <h3 id="lc-team-title">{team.length > 1 ? 'Equipo' : 'Agente'}</h3>
      {!installed.length && <p>No encontramos clientes instalados. Instala Claude Code, Codex, Antigravity u OpenCode y vuelve a abrir el chat.</p>}
      <ul className="lc-team">{people.map((who, i) => <li key={who.id} data-agent={who.provider}>
        <p><Mark agent={{ provider: who.provider, name: who.name }} /><b>{who.name}</b></p>
        <ModelFields provider={who.provider} value={team[i]!} disabled={starting} change={choice => save(team.map((agent, n) => n === i ? { provider: agent.provider, ...choice } : agent))} />
        <button type="button" className="lc-quiet" aria-label={`Quitar a ${who.name}`} title={`Quitar a ${who.name}`} disabled={starting || team.length === 1}
          onClick={() => save(team.filter((_, n) => n !== i))}><ActionIcon name="close" size={15} /></button>
      </li>)}</ul>
      {installed.length > 0 && team.length < maxAgents && <Menu className="lc-add" name="Añadir agente" disabled={starting} label={<><ActionIcon name="plus" />Añadir agente</>}>
        {close => <NewAgent installed={installed} action="Añadir" add={agent => { save([...team, agent]); close(); }} />}</Menu>}
      {freeMemory < 2 * gigabyte && team.length > 1 && <p className="lc-note" data-tone="warning">{`Quedan ${(freeMemory / gigabyte).toFixed(1)} GB de memoria libre y cada agente abre su propio programa. Si el equipo va lento, empieza con menos.`}</p>}
    </section>
    <details className="lc-more" open={!!setup.check || undefined}><summary>Comprobar los cambios antes de unirlos</summary><label className="lc-check">Orden que comprueba cada unión
      <input value={check} maxLength={400} disabled={starting} placeholder="Vacío para unir sin comprobar" onChange={event => setCheck(event.target.value)} />
      <small>Se ejecuta en la copia del agente antes de unir. Si falla por su cambio, lo corrige antes de que llegue a tu carpeta. Los agentes también podrán ejecutarla sin preguntarte.</small></label></details>
    {conversations.length > 0 && <section aria-labelledby="lc-list-title"><h3 id="lc-list-title">{`Conversaciones de ${project.name}`}</h3>
      <Conversations list={conversations} open={opened} remove={remove} /></section>}
  </div>;
}
