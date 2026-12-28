import { useEffect, useRef, useState } from 'react';
import type { LiveJoin, LiveLeftOut, LiveSessionView } from '../../../../../packages/contracts/src/live-chat.ts';
import { ActionIcon } from '../ui/icons.tsx';
import { checked, isBusy, isOf, listed, type ItemOf } from './live-model.ts';
import { Counts, Do, FileChange, Mark } from './live-parts.tsx';
import { live, useLiveTools } from './use-live.ts';

const reasons: Record<LiveLeftOut['reason'], string> = {
  sensitive: 'puede contener datos privados o arrancar programas', large: 'pesa demasiado', link: 'es un enlace', repository: 'es otro repositorio', unreadable: 'no se pudo leer',
};
const hour = new Intl.DateTimeFormat('es-MX', { hour: 'numeric', minute: '2-digit' });

function Joined({ item: { join, files, check }, agent, focused }: { item: ItemOf<'join'>; agent?: LiveSessionView['agents'][number]; focused: number }) {
  const { id, act, undo } = useLiveTools();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focused) return;
    ref.current?.scrollIntoView({ block: 'nearest' });
    ref.current?.focus({ preventScroll: true });
  }, [focused]);
  const { undoneBy } = join, hidden = files - join.files.length;
  return <section ref={ref} className="lc-change" tabIndex={-1} data-undone={!!undoneBy || undefined}>
    <h4>{agent && <Mark agent={agent} />}<span>{agent?.name}<small>{undoneBy ? 'Retirado de tu carpeta' : [hour.format(new Date(join.at)), check && checked[check]].filter(Boolean).join(', ')}</small></span>
      <Do act={act} className="lc-quiet" run={() => undo([undoneBy ?? join.id])}>{undoneBy ? 'Volver a poner' : 'Deshacer'}</Do></h4>
    {join.files.map(file => <FileChange key={file.path} file={file} load={path => live().joinPatch(id, join.id, path)} />)}
    {hidden > 0 && <p>{hidden === 1 ? 'Y un archivo más.' : `Y ${hidden} archivos más.`}</p>}
  </section>;
}

/** La orden que da el visto bueno a cada unión. La aprueba la persona, no los agentes. */
function Check({ command }: { command: string | null }) {
  const { id, act } = useLiveTools();
  const [draft, setDraft] = useState<string>();
  if (draft === undefined) {
    return <div className="lc-check"><p>{command ? <>Antes de unir se ejecuta <code>{command}</code></> : 'El trabajo se une sin comprobarse.'}</p>
      <button type="button" className="lc-quiet" onClick={() => setDraft(command ?? '')}>Cambiar</button></div>;
  }
  return <form className="lc-check" onSubmit={event => {
    event.preventDefault();
    void act(async () => { if (await live().setCheck(id, draft.trim() || null)) setDraft(undefined); });
  }}>
    <label>Orden que comprueba cada unión<input value={draft} maxLength={400} autoFocus placeholder="Vacío para no comprobar" onChange={event => setDraft(event.target.value)} /></label>
    <div className="lc-row"><button type="submit" className="button">Guardar</button><button type="button" className="button" onClick={() => setDraft(undefined)}>Cancelar</button></div>
  </form>;
}

export interface Focus { join: string; n: number }

/** Lo que hay en la carpeta gracias a los agentes y lo que todavía está solo en sus copias. */
export function Changes({ view, focus, close }: { view: LiveSessionView; focus?: Focus; close: () => void }) {
  const { id, act, confirm } = useLiveTools();
  const joins = view.items.filter(isOf('join')).filter(({ join }) => join.kind === 'join').reverse();
  const apart = view.agents.filter(agent => agent.pending.length);
  return <aside className="lc-changes" aria-labelledby="lc-changes-title">
    <header><h2 id="lc-changes-title">Cambios</h2>
      <button type="button" className="lc-quiet" aria-label="Cerrar los cambios" title="Cerrar los cambios" onClick={close}><ActionIcon name="close" size={16} /></button></header>
    {apart.length > 0 && <>
      <h3>Aún en sus copias</h3>
      {apart.map(agent => <section key={agent.id} className="lc-change">
        <h4><Mark agent={agent} /><span>{agent.name}<small>{isBusy(agent) ? 'Se unirán cuando termine' : agent.waits ? `Esperan la parte de ${listed(agent.waits)}` : 'Sin unir'}</small></span><Counts files={agent.pending} /></h4>
        {agent.pending.map(file => <FileChange key={file.path} file={file} load={path => live().pendingPatch(id, agent.id, path)} />)}
        {!isBusy(agent) && !agent.pause && <div className="lc-row">
          <Do act={act} run={() => live().join(id, agent.id, !!agent.waits)}>{agent.waits ? 'Unir de todos modos' : 'Unir ahora'}</Do>
          <button type="button" className="button" onClick={() => confirm({
            title: `¿Descartar lo que ${agent.name} no ha unido?`, text: 'Se borra de su copia. Lo que ya está en tu carpeta no cambia.', action: 'Descartar', run: () => live().discard(id, agent.id),
          })}>Descartar</button>
        </div>}
      </section>)}
    </>}
    <h3>En tu carpeta</h3>
    {joins.length ? joins.map(item => <Joined key={item.join.id} item={item} agent={view.agents.find(agent => agent.id === item.agent)} focused={focus?.join === item.join.id ? focus.n : 0} />)
      : <p>Lo que termine cada agente se une aquí solo. Podrás ver cada línea y deshacerlo.</p>}
    <Check command={view.check} />
    {view.leftOut.length > 0 && <details className="lc-left"><summary>{view.leftOut.length === 1 ? 'Un archivo que los agentes no ven' : `${view.leftOut.length} archivos que los agentes no ven`}</summary>
      <ul>{view.leftOut.map(({ path, reason }) => <li key={path}><bdi>{path}</bdi> <small>{reasons[reason]}</small></li>)}</ul></details>}
  </aside>;
}

/** Deshacer algo que tiene trabajo encima: quitar los dos o dejarlo como está. */
export function undoQuestion(files: readonly string[], later: readonly LiveJoin[], name: (agent: string) => string) {
  const shown = listed(files.slice(0, 3)) + (files.length > 3 ? ` y ${files.length - 3} más` : '');
  return later.length
    ? `Sobre ${shown} hay trabajo posterior de ${listed([...new Set(later.map(join => name(join.author)))])}. Para quitar esto hay que quitar también lo que se unió encima.`
    : `Has cambiado ${shown} después de unirlo. Para no borrar lo tuyo, deshazlo a mano en esas líneas.`;
}
