import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AcpHistoryEntry, AcpProject, AcpTask } from '../../../../packages/contracts/src/acp-workspace.ts';
import { ActionIcon } from './ui/icons.tsx';
import { FileIcon } from './ui/workspace-art.tsx';
import './project-records.css';

type Mode = 'search' | 'history';
type Category = 'conversation' | 'file' | 'change' | 'decision' | 'message';
type Result = { id: string; taskId: string; category: Category; title: string; text: string; at: string; file?: string };
const categories: Record<Category, string> = {
  conversation: 'Conversaciones', file: 'Archivos', change: 'Cambios', decision: 'Decisiones', message: 'Mensajes y actividad',
};
const authors: Record<AcpHistoryEntry['kind'], string> = {
  user: 'Tú', assistant: 'Agente', tool: 'Herramienta', permission: 'Permiso', status: 'Estado',
};
const stamp = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-MX');

function entryResult(task: AcpTask, entry: AcpHistoryEntry): Result {
  const category = entry.kind === 'permission' ? 'decision' : entry.kind === 'tool' ? 'change' : 'message';
  return { id: JSON.stringify([task.id, entry.id]), taskId: task.id, category, title: authors[entry.kind] + ' · ' + task.title, text: entry.text, at: entry.at };
}

export function ProjectRecords({ project, tasks, task, mode, close, openConversation, openFile, openInEncuadre }: {
  project: AcpProject; tasks: AcpTask[]; task?: AcpTask; mode: Mode; close: () => void;
  openConversation: (id: string) => void; openFile: (path: string) => void;
  openInEncuadre?: (taskId: string, path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [selectedId, setSelectedId] = useState('');
  const [menu, setMenu] = useState(false);
  const [files, setFiles] = useState<Result[]>([]);
  const [fileStatus, setFileStatus] = useState('');
  const [refresh, setRefresh] = useState(0);
  const searchBox = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const dialogs = useRef<HTMLDialogElement>(null);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const sourcesKey = JSON.stringify(tasks.map(t => [t.id, t.history.length, t.state, t.history.at(-1)?.at]));

  useEffect(() => { searchBox.current?.focus(); }, [mode, project.id]);
  useEffect(() => {
    if (mode !== 'search') return;
    let stopped = false;
    const source = tasksRef.current;
    setFileStatus('Buscando archivos de las conversaciones…');
    setFiles([]);
    void (async () => {
      const result: Result[] = [];
      let errors = 0;
      for (const t of source) {
        if (stopped) return;
        try {
          const outputs = await window.arconte.acp.listOutputs(t.id);
          for (const output of outputs) result.push({ id: JSON.stringify([t.id, 'file', output.relativePath]), taskId: t.id,
            category: 'file', title: output.relativePath, text: t.title, file: output.relativePath, at: t.createdAt });
        } catch { errors++; }
      }
      if (!stopped) {
        setFiles(result);
        setFileStatus(errors ? `No se pudieron comprobar los archivos de ${errors} ${errors === 1 ? 'conversación' : 'conversaciones'}.` : '');
      }
    })();
    return () => { stopped = true; };
  }, [mode, project.id, sourcesKey, refresh]);
  const results = useMemo(() => {
    let all: Result[];
    if (mode === 'history') all = (task?.history ?? []).map(e => entryResult(task!, e));
    else {
      all = [...files];
      for (const t of tasks) {
        all.push({ id: JSON.stringify([t.id]), taskId: t.id, title: t.title, category: 'conversation', text: t.title, at: t.createdAt });
        for (const entry of t.history) all.push(entryResult(t, entry));
      }
    }
    const needle = normalize(query.trim());
    return all.filter(r => (category === 'all' || r.category === category) && (!needle || normalize(r.title + ' ' + r.text).includes(needle)))
      .sort((a, b) => b.at.localeCompare(a.at));
  }, [mode, files, tasks, task, query, category]);
  const selected = results.find(r => r.id === selectedId) ?? results[0];
  const [limit, setLimit] = useState(60);
  useEffect(() => { setLimit(60); setMenu(false); }, [query, category]);
  useEffect(() => {
    if (!menu) return;
    menuBox.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const outside = (e: PointerEvent) => { if (!menuBox.current?.contains(e.target as Node) && e.target !== trigger.current) setMenu(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu]);

  function menuKeys(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    if (event.key === 'Escape') { event.preventDefault(); setMenu(false); trigger.current?.focus(); return; }
    if (event.key === 'Tab') { setMenu(false); return; }
    const active = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const keys: Record<string, number> = { Home: 0, End: buttons.length - 1, ArrowDown: (active + 1) % buttons.length, ArrowUp: (active - 1 + buttons.length) % buttons.length };
    const next = keys[event.key] ?? (event.key.length === 1 ? buttons.findIndex(b => normalize(b.textContent ?? '').startsWith(normalize(event.key))) : -1);
    if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
  }

  const filters: Category[] = mode === 'history' ? ['change', 'decision'] : ['conversation', 'file', 'decision', 'message'];
  const clearFilters = () => { setQuery(''); setCategory('all'); setSelectedId(''); searchBox.current?.focus(); };
  return <section className="project-records" aria-label={mode === 'history' ? 'Historial y decisiones' : 'Buscar en el proyecto'}>
    <header><div><h2>{mode === 'history' ? 'Historial y decisiones' : 'Buscar en el proyecto'}</h2>
      <p>{mode === 'history' ? task?.title ?? 'Elige una conversación para consultar su historial.' : `${project.name} · Conversaciones y archivos con Antigravity (Ctrl+K)`}</p></div>
      <button className="button" type="button" onClick={close}>Volver al proyecto</button></header>
    <div className="project-record-layout"><section className="acp-panel">
      <label>Buscar {mode === 'history' ? 'en el historial' : 'en las conversaciones y sus archivos'}
        <input ref={searchBox} type="search" value={query} aria-describedby="ph-record-hint"
          placeholder={mode === 'history' ? 'Palabra o frase del mensaje' : 'Nombre de archivo, título o frase'}
          onChange={e => setQuery(e.target.value)} /></label>
      <p className="acp-note" id="ph-record-hint">{mode === 'history'
        ? 'Este historial corresponde a la conversación de Antigravity seleccionada. Filtra las decisiones para ver las solicitudes de permiso.'
        : 'Esta búsqueda usa las conversaciones con Antigravity y sus archivos de salida. Elige un resultado para ver los detalles.'}</p>
      <div className="record-filters" role="group" aria-label="Tipo de resultado">
        <button className="button" type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>Todo</button>
        {filters.map(c => <button className="button" type="button" key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>{categories[c]}</button>)}
      </div>
      <p role="status">{results.length} {results.length === 1 ? 'resultado' : 'resultados'}{mode === 'search' && fileStatus ? ' · ' + fileStatus : ''}</p>
      {mode === 'search' && fileStatus && !fileStatus.startsWith('Buscando') && <button className="button" type="button" onClick={() => setRefresh(n => n + 1)}>Reintentar lectura</button>}
      <ul className="project-record-list">{results.slice(0, limit).map(r => <li key={r.id}><button className="project-record-row" type="button"
        aria-current={r.id === selected?.id ? 'true' : undefined} onClick={() => { setSelectedId(r.id); setMenu(false); }}
        onContextMenu={e => { e.preventDefault(); setSelectedId(r.id); setMenu(true); }}
        onKeyDown={e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); setSelectedId(r.id); setMenu(true); } }}>
        {r.file ? <FileIcon path={r.file} /> : <ActionIcon name={r.category === 'decision' ? 'check' : 'chat'} />}
        <span><strong>{r.title}</strong><small>{r.text}</small></span></button></li>)}</ul>
      {(query || category !== 'all') && <button className="pd-link" type="button" onClick={clearFilters}>Limpiar búsqueda y filtros</button>}
      {results.length > limit && <button className="button" type="button" onClick={() => setLimit(n => n + 60)}>Mostrar más resultados</button>}
      {!results.length && <p>{query ? 'Prueba otra búsqueda o elige otro tipo.' : 'No hay registros para esta selección.'}</p>}
    </section>
    {selected && <aside className="acp-panel project-record-detail"><small>{categories[selected.category]}</small><h3>{selected.title}</h3>
      <time dateTime={selected.at}>{stamp.format(new Date(selected.at))}</time><p>{selected.text}</p>
      <div className="acp-actions">
        <button className="button" type="button" ref={trigger} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Acciones del resultado</button>
        {selected.file && openInEncuadre && <button className="button" type="button" onClick={() => openInEncuadre(selected.taskId, selected.file!)}>Abrir en Encuadre</button>}
      </div>
      {menu && <div className="record-menu" role="menu" ref={menuBox} onKeyDown={menuKeys}>
        <button type="button" role="menuitem" onClick={() => { setMenu(false); dialogs.current?.showModal(); }}>Ver detalles</button>
        <button type="button" role="menuitem" onClick={() => openConversation(selected.taskId)}>Abrir conversación</button>
        {selected.file && <button type="button" role="menuitem" onClick={() => { setMenu(false); openFile(selected.file!); }}>Abrir archivo</button>}
        {selected.file && openInEncuadre && <button type="button" role="menuitem" onClick={() => { setMenu(false); openInEncuadre(selected.taskId, selected.file!); }}>Abrir en Encuadre</button>}
      </div>}
      <dialog className="record-dialog" ref={dialogs} aria-label="Detalle del registro" onClose={() => trigger.current?.focus()}>
        <h3>{selected.title}</h3><p>{selected.text}</p><time dateTime={selected.at}>{stamp.format(new Date(selected.at))}</time>
        <form method="dialog"><button className="button" type="submit">Cerrar</button></form>
      </dialog>
    </aside>}</div>
  </section>;
}
