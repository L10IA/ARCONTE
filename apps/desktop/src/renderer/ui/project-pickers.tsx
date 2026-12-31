import { useMemo, useState } from 'react';
import type { ArconteHubProjectInfo } from '../../../../../packages/contracts/src/arconte-hub.ts';
import { groupRegisteredProjects, providerNames, registryName, searchKey, type suggestFolders } from './project-origins.ts';
import './project-pickers.css';

const perPage = 10;

function PageControls({ page, total, change }: { page: number; total: number; change: (next: number) => void }) {
  if (total <= perPage) return null;
  return <div className="project-picker-pages">
    <button className="button" type="button" disabled={!page} onClick={() => change(page - 1)}>Anterior</button>
    <span aria-live="polite">{page * perPage + 1}–{Math.min((page + 1) * perPage, total)} de {total}</span>
    <button className="button" type="button" disabled={(page + 1) * perPage >= total} onClick={() => change(page + 1)}>Siguiente</button>
  </div>;
}

export function ExportProjectPicker({ projects, selected, disabled, onChoose }: {
  projects: ArconteHubProjectInfo[];
  selected: ArconteHubProjectInfo | undefined;
  disabled: boolean;
  onChoose: (project?: ArconteHubProjectInfo) => void;
}) {
  const [query, setQuery] = useState('');
  const [registry, setRegistry] = useState('');
  const [page, setPage] = useState(0);
  const groups = useMemo(() => groupRegisteredProjects(projects), [projects]);
  const term = searchKey(query);
  const filtered = useMemo(() => groups.flat().filter(item =>
    (!registry || item.registry === registry) && (!term || searchKey([item.name, item.root, item.id].join(' ')).includes(term))
  ), [groups, registry, term]);
  const current = Math.min(page, Math.max(0, Math.ceil(filtered.length / perPage) - 1));
  const visible = groupRegisteredProjects(filtered.slice(current * perPage, (current + 1) * perPage));
  function navigate(target: number) {
    setPage(target);
    onChoose();
  }
  return <fieldset className="project-picker" disabled={disabled}>
    <legend>Origen del paquete</legend>
    <p className="acp-note">Esta lista reúne los proyectos registrados en Proyectos y Organización. Las migraciones anteriores también podían registrar carpetas de tus historiales. Aquí solo eliges un proyecto.</p>
    {(projects.length > perPage || query || registry) && <div className="project-picker-search">
      <label className="acp-field">Buscar por nombre, carpeta o ID
        <input type="search" value={query} onChange={event => { setQuery(event.target.value); navigate(0); }}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
      </label>
      <div className="acp-field">
        <label htmlFor="portable-registry">Registro</label>
        <select id="portable-registry" value={registry} onChange={event => { setRegistry(event.target.value); navigate(0); }}>
          <option value="">Todos</option>
          <option value="workspace">Proyectos</option>
          <option value="organization">Organización</option>
        </select>
      </div>
    </div>}
    <p className="acp-note" role="status">{filtered.length} de {projects.length} {projects.length === 1 ? 'proyecto' : 'proyectos'}.
      {groups.length < projects.length && ' Los que comparten carpeta se agrupan y conservan su propio ID.'}</p>
    <div className="acp-field">
      <label htmlFor="portable-project">Proyecto a exportar</label>
      <select id="portable-project" data-testid="portable-project-select" value={selected?.id ?? ''} required
        disabled={!visible.length} onChange={event => onChoose(projects.find(item => item.id === event.target.value))}>
        <option value="">{!projects.length ? 'Sin proyectos registrados' : !visible.length ? 'Sin coincidencias' : 'Elige un proyecto'}</option>
        {visible.map(group => {
          const options = group.map(p => <option key={p.id} value={p.id}>{p.name} · {registryName(p)} · {p.root || 'Sin carpeta'} · {p.id}</option>);
          return group.length > 1 ? <optgroup label={group[0]!.root!} key={group[0]!.id}>{options}</optgroup> : options;
        })}
      </select>
    </div>
    <PageControls page={current} total={filtered.length} change={navigate} />
    {selected && <div className="project-picker-summary" role="status">
      <strong>{selected.name} · {registryName(selected)}</strong>
      <span>{selected.root || 'Sin carpeta asociada'} · ID {selected.id}</span>
      <p>El paquete puede incluir tareas, conversaciones y resultados vinculados a este proyecto. No copia toda la carpeta. Revisa el archivo antes de compartirlo.</p>
    </div>}
  </fieldset>;
}

export function FolderReview({ folders, busy, onConfirm, onSkip }: {
  folders: ReturnType<typeof suggestFolders>;
  busy: boolean;
  onConfirm: (roots: string[]) => void;
  onSkip: () => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  // Las que la persona eligió a mano ya están decididas. Las sugeridas las marca ella.
  const [chosen, setChosen] = useState(() => new Set(folders.filter(item => item.manual).map(item => item.root)));
  const [review, setReview] = useState(false);
  const term = searchKey(query);
  const filtered = folders.filter(item => review ? chosen.has(item.root) :
    !term || searchKey([item.root, ...[...item.providers].map(p => providerNames[p])].join(' ')).includes(term));
  const current = Math.min(page, Math.max(0, Math.ceil(filtered.length / perPage) - 1));
  const visible = filtered.slice(current * perPage, (current + 1) * perPage);
  const needsReview = !review && chosen.size > visible.filter(item => chosen.has(item.root)).length;
  return <>
    <header>
      <h3 id="migration-title" tabIndex={-1}>Elige las carpetas que quieres guardar</h3>
      <p>Ya importaste el historial. Estas carpetas proceden de tu selección y de conversaciones sin proyecto, incluidas las que importaste antes.</p>
      <p>Marca solo las que quieras registrar como proyectos. También puedes conservar el historial sin registrar carpetas.</p>
    </header>
    <div className="project-picker">
      <label className="acp-field">Buscar carpeta o cliente
        <input type="search" value={query} disabled={busy || review} onChange={event => { setQuery(event.target.value); setPage(0); }} />
      </label>
      <div className="project-picker-pages">
        <span role="status">{filtered.length} de {folders.length} {folders.length === 1 ? 'sugerencia' : 'sugerencias'} · {chosen.size} {chosen.size === 1 ? 'marcada' : 'marcadas'}</span>
        <button className="button" type="button" disabled={busy || (!review && !chosen.size)} aria-pressed={review}
          onClick={() => { setReview(!review); setPage(0); }}>{review ? 'Volver a sugerencias' : 'Ver selección'}</button>
        {!review && visible.length > 1 && <button className="button" type="button" disabled={busy || visible.every(item => chosen.has(item.root))}
          onClick={() => setChosen(new Set([...chosen, ...visible.map(item => item.root)]))}>Marcar las que se ven</button>}
      </div>
      <ul className="project-picker-folders">
        {visible.map(item => <li key={item.root}>
          <label>
            <input type="checkbox" checked={chosen.has(item.root)} disabled={busy}
              onChange={() => {
                const next = new Set(chosen);
                if (next.has(item.root)) next.delete(item.root); else next.add(item.root);
                setChosen(next);
              }} />
            <span>{item.root}
              <small>{item.manual && (item.count ? 'Selección manual · ' : 'Selección manual')}
                {item.count ? [...item.providers].map(provider => providerNames[provider]).join(', ') + ' · ' +
                (item.count === 1 ? '1 conversación' : item.count + ' conversaciones') : !item.manual && 'Ruta sugerida por el índice local'}</small>
            </span>
          </label>
        </li>)}
      </ul>
      {!filtered.length && <p>{review ? 'No hay carpetas marcadas.' : 'Sin coincidencias. Prueba con otra carpeta o cliente.'}</p>}
      <PageControls page={current} total={filtered.length} change={setPage} />
    </div>
    <footer className="onboarding-quick-actions">
      <button className="button" type="button" disabled={busy} onClick={onSkip}>Solo conservar historiales</button>
      <button className="button primary" type="button" disabled={busy || !chosen.size}
        onClick={() => {
          if (needsReview) { setPage(0); setReview(true); }
          else onConfirm([...chosen]);
        }}>{needsReview ? 'Revisar antes de guardar' : 'Guardar selección'} ({chosen.size})</button>
    </footer>
  </>;
}
