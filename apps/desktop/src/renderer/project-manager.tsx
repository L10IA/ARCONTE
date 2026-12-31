import { useEffect, useMemo, useState } from 'react';
import type { AcpProjectRecord } from '../../../../packages/contracts/src/acp-workspace.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { LocalDialog } from './chat-requests.tsx';
import { pinnedProjects, searchable, togglePinned } from './project-choices.ts';
import './project-manager.css';

const views = { shown: 'En la lista', missing: 'Sin su carpeta', hidden: 'Ocultos' };
type View = keyof typeof views;
const inView = (view: View, { hidden, missing }: AcpProjectRecord) => view === 'hidden' ? hidden : !hidden && (view === 'shown' || missing);

/** Ordenar los proyectos de una vez: buscar, ocultar varios, recuperar, renombrar y fijar. No toca ninguna carpeta. */
export function ProjectManager({ close, changed }: { close: () => void; changed: () => void }) {
  const [list, setList] = useState<AcpProjectRecord[]>();
  const [view, setView] = useState<View>('shown');
  const [query, setQuery] = useState('');
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState<{ id: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const pinned = pinnedProjects.use();
  const load = () => window.arconte.acp.records().then(setList, cause => setProblems([stripIpcErrorPrefix(cause, 'No se pudieron leer los proyectos.')]));
  useEffect(() => { void load(); }, []);
  const needle = searchable(query.trim());
  const rows = useMemo(() => (list ?? []).filter(item => inView(view, item) && searchable(item.name + ' ' + item.root).includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name, 'es')), [list, view, needle]);
  // Solo cuenta lo que se ve: nadie oculta por accidente lo que marcó en otra lista.
  const chosen = rows.filter(({ id }) => marked.has(id));

  /** Uno que no se pueda cambiar no detiene a los demás. */
  async function each(targets: readonly AcpProjectRecord[], work: (item: AcpProjectRecord) => Promise<void>, done: (count: number) => string) {
    setBusy(true);
    setNotice('');
    const failed: string[] = [];
    for (const item of targets) {
      try { await work(item); } catch (cause) { failed.push(`${item.name}: ${stripIpcErrorPrefix(cause)}`); }
    }
    await load();
    setMarked(new Set());
    setProblems(failed);
    if (failed.length < targets.length) setNotice(done(targets.length - failed.length));
    setBusy(false);
    changed();
  }
  const hide = (targets: readonly AcpProjectRecord[]) => each(targets, item => window.arconte.acp.removeProject(item.id),
    count => count === 1 ? 'Se ocultó un proyecto. Su carpeta sigue en tu equipo.' : `Se ocultaron ${count} proyectos. Sus carpetas siguen en tu equipo.`);
  const restore = (targets: readonly AcpProjectRecord[]) => each(targets, item => window.arconte.acp.restoreProject(item.id),
    count => count === 1 ? 'El proyecto volvió a la lista.' : `Volvieron a la lista ${count} proyectos.`);

  return <LocalDialog title="Ordenar proyectos" busy={busy} close={close}>
    <div className="project-manager" data-testid="project-manager">
      <p>Ocultar un proyecto lo quita de las listas. Su carpeta y sus conversaciones se conservan y puedes recuperarlo cuando quieras.</p>
      <div className="project-manager-views" role="group" aria-label="Qué proyectos se ven">{(Object.keys(views) as View[]).map(key =>
        <button key={key} type="button" className="button" aria-pressed={view === key} disabled={busy} onClick={() => { setView(key); setMarked(new Set()); }}>
          {`${views[key]} (${(list ?? []).filter(item => inView(key, item)).length})`}</button>)}</div>
      <input type="search" data-initial-focus aria-label="Buscar por nombre o carpeta" placeholder="Buscar por nombre o carpeta" value={query} onChange={event => setQuery(event.target.value)} />
      {rows.length > 0 && <div className="project-manager-bulk">
        <label><input type="checkbox" disabled={busy} checked={chosen.length === rows.length} onChange={event => setMarked(new Set(event.target.checked ? rows.map(({ id }) => id) : []))} />
          {`Marcar todos (${rows.length})`}</label>
        <button type="button" className="button primary" data-testid="projects-bulk" disabled={busy || !chosen.length} onClick={() => void (view === 'hidden' ? restore(chosen) : hide(chosen))}>
          {view === 'hidden' ? `Recuperar (${chosen.length})` : `Ocultar (${chosen.length})`}</button>
      </div>}
      {notice && <p role="status">{notice}</p>}
      {problems.length > 0 && <div role="alert" className="acp-warning">{problems.map(problem => <p key={problem}>{problem}</p>)}</div>}
      {!list ? !problems.length && <p role="status">Leyendo tus proyectos…</p> : !rows.length ? <p>{needle ? 'Ningún proyecto coincide.' : view === 'missing' ? 'Todas las carpetas siguen en su sitio.' : view === 'hidden' ? 'No has ocultado ningún proyecto.' : 'Todavía no hay proyectos.'}</p>
        : <ul>{rows.map(item => <li key={item.id} data-project={item.id}>
          <input type="checkbox" aria-label={`Marcar «${item.name}»`} disabled={busy} checked={marked.has(item.id)} onChange={event => {
            const next = new Set(marked);
            if (event.target.checked) next.add(item.id); else next.delete(item.id);
            setMarked(next);
          }} />
          {name?.id === item.id ? <form onSubmit={event => {
            event.preventDefault();
            const text = name.text.trim();
            setName(undefined);
            if (text && text !== item.name) void each([item], () => window.arconte.acp.renameProject(item.id, text), () => `Ahora se llama «${text}».`);
          }}><input autoFocus aria-label={`Nombre nuevo de «${item.name}»`} maxLength={100} value={name.text} onChange={event => setName({ id: item.id, text: event.target.value })}
            onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setName(undefined); } }} />
            <button type="submit" className="button">Guardar</button></form>
            : <span className="project-manager-name"><b>{item.name}</b><small title={item.root}>{item.root}</small>
              {item.missing && <small data-tone="warning">La carpeta ya no está ahí</small>}</span>}
          {!item.hidden && name?.id !== item.id && <span className="project-manager-actions">
            <button type="button" className="button" aria-pressed={pinned.includes(item.id)} aria-label={`Fijar «${item.name}» arriba`} title={pinned.includes(item.id) ? 'Dejar de fijar' : 'Fijar arriba'} disabled={busy}
              onClick={() => togglePinned(item.id)}>{pinned.includes(item.id) ? '★' : '☆'}</button>
            <button type="button" className="button" disabled={busy} aria-label={`Renombrar «${item.name}»`} onClick={() => setName({ id: item.id, text: item.name })}>Renombrar</button></span>}
        </li>)}</ul>}
    </div>
  </LocalDialog>;
}
