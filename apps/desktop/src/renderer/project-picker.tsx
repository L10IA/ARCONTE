import { useState } from 'react';
import { Menu } from './live-chat/live-parts.tsx';
import { pinnedProjects, projectSections, recentProjects, togglePinned, type Choosable } from './project-choices.ts';
import { ActionIcon } from './ui/icons.tsx';
import './project-picker.css';

/** El único sitio donde se elige con qué carpeta se trabaja: buscar, fijar, añadir y ordenar. */
export function ProjectPicker({ projects, value, name, missing, disabled, busy, choose, create, manage }: {
  projects: readonly Choosable[]; value: string; name?: string; missing?: boolean; disabled?: boolean;
  /** Hay un envío en curso: añadir otro proyecto lo dejaría a medias. */
  busy?: boolean;
  choose: (id: string) => void; create: () => void; manage: () => void;
}) {
  return <Menu className="button project-picker" name="Elegir proyecto" disabled={disabled} data-testid="chat-project" data-project={value}
    label={<><ActionIcon name="folder" /><span>{missing ? 'Proyecto no disponible' : name ?? 'Sin proyecto'}</span><i aria-hidden="true">▾</i></>}>
    {close => <Choices projects={projects} value={value} busy={busy} choose={id => { close(); choose(id); }} create={() => { close(); create(); }} manage={() => { close(); manage(); }} />}
  </Menu>;
}

function Choices({ projects, value, busy, choose, create, manage }: Pick<Parameters<typeof ProjectPicker>[0], 'projects' | 'value' | 'busy' | 'choose' | 'create' | 'manage'>) {
  const [query, setQuery] = useState('');
  const pinned = pinnedProjects.use(), recent = recentProjects.use();
  const sections = projectSections(projects, query, pinned, recent), first = query.trim() ? sections[0]?.list[0] : undefined;
  return <div className="project-choices">
    {projects.length > 5 && <input type="search" autoFocus placeholder="Buscar por nombre o carpeta" aria-label="Buscar por nombre o carpeta" value={query} onChange={event => setQuery(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && first) { event.preventDefault(); choose(first.id); } }} />}
    <div className="project-choices-list">
      {!query && <button type="button" className="lc-option" data-choice="" aria-current={!value || undefined} onClick={() => choose('')}>
        <span><b>Sin proyecto</b><small>Solo conversar, sin acceso a tus archivos</small></span></button>}
      {sections.map(({ title, list }) => <section key={title} aria-label={title}>
        <h3>{title}</h3>
        {list.map(({ id, name, root }) => <div key={id} className="project-choice">
          <button type="button" className="lc-option" data-choice={id} aria-current={id === value || undefined} onClick={() => choose(id)} title={root}>
            <span><b>{name}</b><small><bdi>{root}</bdi></small></span></button>
          <button type="button" className="lc-quiet" aria-pressed={pinned.includes(id)} aria-label={`Fijar «${name}» arriba`} title={pinned.includes(id) ? 'Dejar de fijar' : 'Fijar arriba'}
            onClick={() => togglePinned(id)}><span aria-hidden="true">{pinned.includes(id) ? '★' : '☆'}</span></button>
        </div>)}
        {!list.length && <p>Ningún proyecto coincide. Prueba con otra parte del nombre o de la ruta.</p>}
      </section>)}
    </div>
    <div className="lc-options">
      <button type="button" className="lc-option" data-testid="chat-create-project" disabled={busy} title={busy ? 'Espera a que termine la respuesta' : undefined} onClick={create}><ActionIcon name="plus" />Añadir un proyecto</button>
      {projects.length > 0 && <button type="button" className="lc-option" data-testid="manage-projects" onClick={manage}><ActionIcon name="settings" />Ordenar proyectos</button>}
    </div>
  </div>;
}
