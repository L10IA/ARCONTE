import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AcpProject } from '../../../../packages/contracts/src/acp-workspace.ts';
import { ActionIcon } from './ui/icons.tsx';
import { readStoredValue, writeStoredValue } from './ui/safe-storage.ts';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

type Group = { id: string; name: string; members: Set<string> };
const normal = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-MX');
const favoriteKey = 'arconte.projectFavorites.v1';
const recentKey = 'arconte.projectRecents.v1';
function readIds(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(readStoredValue(key) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

// Only remember opaque project IDs. An inaccessible preference store never blocks opening a project.
export function ProjectDirectory({ projects, current, active, select, children }: {
  projects: AcpProject[]; current?: AcpProject; active: boolean;
  select: (id: string) => void; children: ReactNode;
}) {
  const announce = useLiveAnnounce();
  const [favorites, setFavorites] = useState(() => readIds(favoriteKey));
  const [recent, setRecent] = useState(() => readIds(recentKey));
  const [temporary, setTemporary] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [groups, setGroups] = useState<Group[]>();
  const [group, setGroup] = useState('');
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selectedId = current?.id;
  useEffect(() => {
    if (!active || !selectedId) return;
    setRecent(previous => previous[0] === selectedId ? previous :
      [selectedId, ...previous.filter(id => id !== selectedId)].slice(0, 12));
  }, [active, selectedId]);
  useEffect(() => { if (recent.length) writeStoredValue(recentKey, JSON.stringify(recent)); }, [recent]);
  useEffect(() => {
    if (open && active) input.current?.focus();
  }, [open, active]);
  useEffect(() => {
    if (!active || !open || filter !== 'groups') return;
    let disposed = false;
    setGroups(undefined); setFailed(false);
    // Read only on demand. Never infer membership from a project label or a similar folder.
    void window.arconte.organization.snapshot().then(({ entities, relations }) => {
      if (disposed) return;
      const known = new Map<string, string>();
      const grouped = new Map<string, Group>();
      for (const e of entities) {
        if (e.archivedAt) continue;
        if (e.kind === 'organization') grouped.set(e.id, { id: e.id, name: e.name, members: new Set() });
        if (e.kind === 'project' && e.source?.provider === 'acp-v1') known.set(e.id, e.source.nativeId);
      }
      for (const { parentId, childId } of relations) {
        const native = known.get(childId);
        if (native) grouped.get(parentId)?.members.add(native);
      }
      setGroups([...grouped.values()]);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; };
  }, [active, open, filter]);

  const selectedGroup = groups?.find(g => g.id === group);
  const byId = new Map(projects.map(p => [p.id, p]));
  const rows = filter === 'recent' ? recent.flatMap(id => byId.get(id) ?? []) : projects;
  const needle = normal(search.trim());
  const results = rows.filter(p =>
    (filter !== 'favorites' || favorites.includes(p.id)) &&
    (filter !== 'groups' || selectedGroup?.members.has(p.id)) &&
    (!needle || normal(p.name).includes(needle) || normal(p.root).includes(needle)));
  const pinned = !!selectedId && favorites.includes(selectedId);

  return <section className="project-directory" aria-label="Elegir proyecto">
    {children}
    {projects.length > 0 && <>
      <div className="pd-buttons">
        <button ref={trigger} type="button" aria-expanded={open} className="pd-link" aria-controls="pd-locator"
          onClick={() => setOpen(!open)}><ActionIcon name="search" />{open ? 'Cerrar buscador' : 'Buscar proyectos'}</button>
        {selectedId && <button className="pd-link" type="button" aria-pressed={pinned} aria-label="Proyecto favorito"
          onClick={() => {
            const ids = pinned ? favorites.filter(id => id !== selectedId) : [selectedId, ...favorites];
            setFavorites(ids); setTemporary(!writeStoredValue(favoriteKey, JSON.stringify(ids)));
          }}><span aria-hidden="true">{pinned ? '★' : '☆'}</span> Favorito</button>}
      </div>
      {temporary && <p className="acp-note">Este cambio solo dura mientras la vista siga abierta.</p>}
      <div id="pd-locator" hidden={!open} onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault(); setOpen(false); trigger.current?.focus();
        }
      }}>
        <label className="acp-field">Buscar por nombre o carpeta
          <input type="search" ref={input} value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <label className="acp-field">Mostrar proyectos
          <select value={filter} onChange={event => { setFilter(event.target.value); setGroup(''); }}>
            <option value="all">Todos</option><option value="recent">Recientes</option>
            <option value="favorites">Favoritos</option><option value="groups">Por organización</option>
          </select>
        </label>
        {filter === 'groups' && (failed ? <p role="alert">No se pudieron leer los grupos. Vuelve a elegir «Por organización».</p>
          : groups === undefined ? <p role="status">Consultando grupos…</p>
          : !groups.length ? <p className="acp-note">Crea tu primer grupo en Organización.</p>
          : <label className="acp-field">Organización del proyecto
            <select value={selectedGroup?.id ?? ''} onChange={event => setGroup(event.target.value)}>
              <option value="">Elige una organización</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}{groups.some(other => other.id !== g.id && other.name === g.name) ? ' · ' + g.id.slice(-8) : ''}</option>)}
            </select>
          </label>)}
        {(filter !== 'groups' || (selectedGroup && !failed)) && <>
          <p className="acp-note" aria-live={announce ? 'polite' : 'off'}>{results.length ? `${results.length} de ${projects.length}` :
            needle ? 'Prueba otro nombre o carpeta.' : filter === 'favorites' ? 'Marca un proyecto como favorito para verlo aquí.' : 'No hay proyectos con carpeta en esta selección.'}</p>
          <ul>{results.map(item => <li key={item.id}>
            <button type="button" className="pd-result" aria-current={item.id === selectedId ? 'true' : undefined}
              onClick={() => { setOpen(false); setSearch(''); select(item.id); }}>
              <strong>{item.name}</strong><span>{item.root}</span>
            </button>
          </li>)}</ul>
        </>}
        {(filter !== 'all' || search) && <button type="button" className="pd-link" onClick={() => {
          setGroup(''); setFilter('all'); setSearch(''); input.current?.focus();
        }}>Limpiar filtros</button>}
      </div>
    </>}
  </section>;
}
