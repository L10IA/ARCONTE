import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { organizationContainment, organizationKinds, type OrganizationEntity, type OrganizationKind,
  type OrganizationLocation, type OrganizationSnapshot, type OrganizationRelation } from '../../../../packages/contracts/src/organization.ts';
import { ContextMemoryPanel } from './context-memory-panel.tsx';
import { ActionIcon, type ActionIconName } from './ui/icons.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import './organization-workspace.css';

const labels: Record<OrganizationKind, string> = { organization: 'Organización', product: 'Producto', project: 'Proyecto', repository: 'Repositorio', workspace: 'Espacio de trabajo' };
const plural: Record<OrganizationKind, string> = { organization: 'Organizaciones', product: 'Productos', project: 'Proyectos', repository: 'Repositorios', workspace: 'Espacios de trabajo' };
const date = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });
type Draft = { entity: OrganizationEntity | null; kind: OrganizationKind; name: string; locationKind: '' | OrganizationLocation['kind']; location: string; linkTo?: string };

const guide: Record<OrganizationKind, { icon: ActionIconName; action: string; hint: string; example: string }> = {
  project: { icon: 'folder', action: 'Crear proyecto', hint: 'Define una entrega y anota sus tareas. Puedes empezar sin carpeta ni organización.', example: 'Rediseño de la tienda' },
  organization: { icon: 'team', action: 'Crear organización', hint: 'Reúne los proyectos de un cliente, empresa o equipo.', example: 'Estudio Norte' },
  product: { icon: 'panel', action: 'Crear producto', hint: 'Agrupa las entregas de una misma aplicación o servicio.', example: 'Tienda en línea' },
  repository: { icon: 'link', action: 'Crear repositorio', hint: 'Registra dónde está el código de uno o varios proyectos.', example: 'Código de la tienda' },
  workspace: { icon: 'list', action: 'Crear espacio de trabajo', hint: 'Identifica una copia de trabajo o una carpeta concreta.', example: 'Pruebas de la tienda' },
};
const normalize = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-MX');
function canInclude(parentKind: OrganizationKind, childKind: OrganizationKind) {
  return organizationContainment.some(([parent, child]) => parent === parentKind && child === childKind);
}
function relationBetween(selected: OrganizationEntity, other: OrganizationEntity) {
  if (canInclude(selected.kind, other.kind)) return { parentId: selected.id, childId: other.id };
  if (canInclude(other.kind, selected.kind)) return { parentId: other.id, childId: selected.id };
  return null;
}

function messageFor(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = text.match(/\[organization:([^\]]+)\]/)?.[1];
  const messages: Record<string, string> = {
    'invalid-input': 'Revisa el nombre y la ubicación. Usa una carpeta con ruta absoluta o una dirección HTTPS de repositorio, sin credenciales.',
    'not-found': 'Este elemento ya no está disponible. Actualiza la lista para continuar.',
    'stale-revision': 'El elemento cambió desde que lo abriste. Actualiza la lista y revisa la versión actual antes de guardar. Tu borrador sigue aquí.',
    archived: 'Restaura los elementos archivados antes de editarlos o añadir una relación.',
    'already-related': 'Estos elementos ya están relacionados.',
    'not-related': 'La relación ya no existe. Actualiza la lista.',
    'incompatible-kinds': 'Las organizaciones y los productos reúnen proyectos. Un proyecto puede incluir repositorios y espacios de trabajo. Un repositorio puede incluir espacios.',
    'incompatible-store': 'La organización guardada no es compatible con esta versión. Sus datos se conservan; usa una versión compatible.',
    'source-unavailable': 'No se pudieron leer las tareas o los proyectos de origen. La organización no se ha actualizado. Conserva los archivos y vuelve a intentarlo cuando el origen esté disponible; mientras tanto, la edición queda bloqueada.',
    'invalid-task-title': 'Escribe un título de 1 a 180 caracteres sin caracteres de control.',
  };
  return messages[code ?? ''] ?? 'No se pudo leer o guardar la organización. Conservamos el formulario. Actualiza la lista o vuelve a intentarlo.';
}

export interface OrganizationProjectTarget { acpProjectId?: string; name: string; root?: string; taskId?: string }

// Tanto la navegación como la activación diferida pueden llegar primero.
// Si la persona ya está trabajando dentro, ninguna debe apartarle el foco.
export function focusOrganizationIfOutside() {
  const title = document.getElementById('organization-title');
  if (title && !title.closest('.organization-workspace')?.contains(document.activeElement)) title.focus();
}

export function OrganizationWorkspace({ active, onOpenProject }: {
  active: boolean;
  onOpenProject?: (target: OrganizationProjectTarget) => void;
}) {
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<OrganizationSnapshot | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [filter, setFilter] = useState<OrganizationKind | ''>('');
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [relatedId, setRelatedId] = useState('');
  const [taskDrafts, setTaskDrafts] = useState<Record<string, string>>({});
  const [pending, setBusy] = useState(false);
  // La vista se muestra antes de activar la consulta. No habilitar el catálogo
  // anterior entre el primer pintado y la lectura de la nueva revisión.
  const busy = !active || pending;
  const [error, setError] = useState('');
  const [invalidField, setInvalidField] = useState<'name' | 'location' | null>(null);
  const [notice, setNotice] = useState('');
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [conflict, setConflict] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const locationInput = useRef<HTMLInputElement>(null);
  const taskTitleInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const relatedInput = useRef<HTMLSelectElement>(null);
  const starter = useRef<HTMLHeadingElement>(null);
  const memory = useRef<HTMLDivElement>(null);
  const actionInFlight = useRef(false);
  const pendingFocus = useRef<(() => void) | null>(null);
  const selected = snapshot?.entities.find(entity => entity.id === selectedId);
  const taskTitle = taskDrafts[selectedId] ?? '';
  const entities = snapshot?.entities ?? [];
  const draftCurrent = draft?.entity ? entities.find(entity => entity.id === draft.entity!.id) : undefined;
  const draftStale = !!draft?.entity && !!draftCurrent && draft.entity.revision !== draftCurrent.revision;
  const search = normalize(query.trim());
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const counts = new Map<string, number>();
  const nameKey = (entity: OrganizationEntity) => entity.kind + '/' + normalize(entity.name);
  const locationKey = (entity: OrganizationEntity) => nameKey(entity) + '\0' + normalize(entity.location?.value ?? '');
  for (const entity of entities) {
    for (const key of [nameKey(entity), locationKey(entity)]) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  function distinguish(entity: OrganizationEntity) {
    if (counts.get(nameKey(entity)) === 1) return '';
    const location = entity.location?.value;
    if (location && counts.get(locationKey(entity)) === 1) return location;
    return (location ? location + ' · ' : '') + 'Ficha ' + entity.id.slice(-8);
  }
  function displayName(entity: OrganizationEntity) {
    const extra = distinguish(entity);
    return extra ? entity.name + ' · ' + extra : entity.name;
  }
  const visible = entities.filter(entity => (showArchived || !entity.archivedAt) && (!filter || entity.kind === filter) &&
    (normalize(entity.name).includes(search) || (entity.location && normalize(entity.location.value).includes(search))));
  const relationships = (snapshot?.relations ?? []).filter(link => link.parentId === selectedId || link.childId === selectedId);
  const linked = new Set(relationships.map(link => link.childId === selectedId ? link.parentId : link.childId));
  const compatible = selected ? organizationKinds.filter(kind => canInclude(selected.kind, kind) || canInclude(kind, selected.kind)) : [];
  const candidates = entities.filter(entity => !entity.archivedAt && compatible.includes(entity.kind) && !linked.has(entity.id));
  const related = candidates.find(entity => entity.id === relatedId);
  const proposed = selected && related ? relationBetween(selected, related) : null;
  const allowCreate = !!snapshot && !busy && !sourceUnavailable && !draft;
  const archivedCount = entities.filter(entity => entity.archivedAt).length;
  const contexts = new Set(selected ? [selected.id] : []);
  // Multiple parents are allowed. A visited set also makes display safe for malformed cycles.
  for (let changed = true; changed;) {
    changed = false;
    for (const relation of snapshot?.relations ?? []) if (contexts.has(relation.parentId) && !contexts.has(relation.childId)) {
      contexts.add(relation.childId); changed = true;
    }
  }
  const taskReferences = (snapshot?.taskReferences ?? []).filter(task => contexts.has(task.contextId));

  async function refresh() {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true); setError('');
    try { setSnapshot(await window.arconte.organization.snapshot()); setSourceUnavailable(false); }
    catch (cause) { setError(messageFor(cause)); setSourceUnavailable(String(cause).includes('[organization:source-unavailable]')); }
    finally { actionInFlight.current = false; setBusy(false); }
  }
  useLayoutEffect(() => {
    if (!active) return;
    void refresh();
    focusOrganizationIfOutside();
  }, [active]);

  // Tras una operación, el foco espera a que React pinte el resultado y habilite los controles.
  useLayoutEffect(() => {
    if (!active) pendingFocus.current = null;
    if (busy || !pendingFocus.current) return;
    const focus = pendingFocus.current;
    pendingFocus.current = null;
    focus();
  });

  async function mutate(operation: () => Promise<OrganizationSnapshot>, message: string, complete?: (next: OrganizationSnapshot) => void,
    focus = () => detailHeading.current?.focus()) {
    if (actionInFlight.current || sourceUnavailable) return;
    actionInFlight.current = true;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await operation(); setSnapshot(next); setNotice(message); setConflict(false); complete?.(next);
      pendingFocus.current = focus;
    } catch (cause) { setError(messageFor(cause)); setSourceUnavailable(String(cause).includes('[organization:source-unavailable]')); setConflict(String(cause).includes('[organization:stale-revision]')); }
    finally { actionInFlight.current = false; setBusy(false); }
  }
  function selectEntity(id: string, clearFilters = false) {
    if (clearFilters) { setFilter(''); setQuery(''); setShowArchived(!!byId.get(id)?.archivedAt); }
    setSelectedId(id); setRelatedId(''); setInvalidField(null);
    if (!sourceUnavailable) setError('');
    setNotice('');
    requestAnimationFrame(() => (id ? detailHeading : starter).current?.focus());
  }
  function begin(entity: OrganizationEntity | null, kind: OrganizationKind = filter || 'project', linkTo?: string) {
    setError(''); setInvalidField(null); setNotice(''); setConflict(false);
    setDraft({ entity, kind: entity?.kind ?? kind, name: entity?.name ?? '', locationKind: entity?.location?.kind ?? '', location: entity?.location?.value ?? '', linkTo });
    requestAnimationFrame(() => nameInput.current?.focus());
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!draft || busy) return;
    if (!draft.name.trim()) { setInvalidField('name'); setError('Escribe un nombre para guardar el elemento.'); nameInput.current?.focus(); return; }
    const location = (draft.kind === 'repository' || draft.kind === 'workspace') && draft.locationKind
      ? { kind: draft.locationKind, value: draft.location } : null;
    if (location && !location.value.trim()) { setInvalidField('location'); setError('Escribe la ubicación o selecciona «Sin ubicación».'); locationInput.current?.focus(); return; }
    setInvalidField(null);
    const previousIds = new Set(entities.map(entity => entity.id));
    await mutate(() => draft.entity
      ? window.arconte.organization.update({ id: draft.entity.id, expectedRevision: draft.entity.revision, name: draft.name,
        ...((draft.kind === 'repository' || draft.kind === 'workspace') ? { location } : {}) })
      : window.arconte.organization.create({ kind: draft.kind, name: draft.name, location }),
    draft.entity ? 'Cambios guardados.' : 'Elemento creado.', next => {
      // Creating a record never silently links it. Ask again with both names in view.
      const matches = next.entities.filter(entity => !previousIds.has(entity.id) && !entity.source && entity.kind === draft.kind && entity.name === draft.name.trim());
      const id = draft.entity?.id ?? (matches.length === 1 ? matches[0]?.id : undefined);
      const linkTo = next.entities.find(entity => entity.id === draft.linkTo && !entity.archivedAt);
      if (id && linkTo) {
        setSelectedId(linkTo.id); setRelatedId(id);
        setNotice('Elemento creado. Revisa la relación y pulsa «Relacionar elemento» para confirmarla.');
      } else {
        setSelectedId(id || ''); setRelatedId('');
        if (draft.linkTo) setNotice('Elemento creado sin vincular. Elige los dos elementos para relacionarlos.');
      }
      setDraft(null); setFilter(''); setQuery('');
    }, () => (draft.linkTo && relatedInput.current?.value ? relatedInput.current : detailHeading.current ?? starter.current)?.focus());
  }
  function relationInput(link: Pick<OrganizationRelation, 'parentId' | 'childId'>) {
    const parent = entities.find(entity => entity.id === link.parentId);
    const child = entities.find(entity => entity.id === link.childId);
    if (!parent || !child) throw new Error('Missing relation endpoint');
    return { ...link, parentRevision: parent.revision, childRevision: child.revision };
  }
  function createProjectTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selected?.kind !== 'project' || selected.archivedAt || !taskTitle.trim()) return;
    const { id: projectId, revision: expectedRevision, name } = selected;
    void mutate(
      () => window.arconte.organization.createProjectTask({ projectId, expectedRevision, title: taskTitle }),
      'Tarea guardada en «' + name + '».',
      () => setTaskDrafts(current => ({ ...current, [projectId]: '' })),
      () => taskTitleInput.current?.focus(),
    );
  }

  return <section className="organization-workspace" aria-labelledby="organization-title" aria-busy={busy}>
    <header className="page-heading">
      <h1 id="organization-title" tabIndex={-1} ref={heading}>Organización</h1>
      <p>Ordena los proyectos por cliente o producto y consulta sus tareas en un solo lugar.</p>
    </header>
    <div className="org-toolbar">
      <button type="button" className="button primary" disabled={!allowCreate} onClick={() => begin(null)}><ActionIcon name="plus" />Nuevo elemento</button>
      <button type="button" className="button" disabled={busy} onClick={() => void refresh()}><ActionIcon name="retry" />Actualizar lista</button>
      <button type="button" className="button org-memory-link" disabled={!snapshot} onClick={() => memory.current?.focus()}><ActionIcon name="history" />Memoria e importación</button>
    </div>
    {error && <p id="org-error" role="alert" className="form-error">{error}</p>}
    {sourceUnavailable && snapshot && <p className="meta">Se muestra la última lectura correcta. Actualiza la lista para comprobar los cambios del origen.</p>}
    <p role="status" aria-live={announce ? 'polite' : 'off'} className={notice ? 'org-notice' : 'visually-hidden'}>{notice || (busy ? 'Actualizando organización…' : '')}</p>
    {!snapshot && !busy && !error && <p>Abre la organización para consultar sus elementos.</p>}
    {snapshot && <>
      <div className={entities.length ? 'org-layout' : 'org-layout is-empty'}>
        {entities.length > 0 &&
        <section className="org-list" aria-label="Elementos de organización">
          <div className="org-list-header"><h2>Tu lista</h2>
            <span className="meta" aria-live={announce ? 'polite' : 'off'}>{visible.length} de {entities.length}</span>
          </div>
          <div className="org-filters">
            <label>Buscar elementos<input ref={searchInput} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Nombre o ubicación" /></label>
            <label>Tipo de elemento<select value={filter} onChange={event => setFilter(event.target.value as OrganizationKind | '')}><option value="">Todos los tipos</option>{organizationKinds.map(kind => <option key={kind} value={kind}>{plural[kind]}</option>)}</select></label>
            <div className="org-check"><label className="org-check"><input type="checkbox" aria-describedby="org-archive-count" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />Mostrar archivados</label><span className="meta" id="org-archive-count">({archivedCount})</span></div>
          </div>
          <div className="org-list-tools">
            {(query || filter || showArchived) && <button type="button" className="org-link" onClick={() => { setQuery(''); setFilter(''); setShowArchived(false); searchInput.current?.focus(); }}>Limpiar filtros</button>}
            <button type="button" className="org-link" onClick={() => (nameInput.current ?? detailHeading.current ?? starter.current)?.focus()}>
              {draft ? 'Volver al formulario' : selected ? 'Ir al detalle' : 'Ver cómo empezar'}
            </button>
          </div>
          {visible.length ? <ul>{visible.map(entity => <li key={entity.id}>
            <button type="button" className="org-item" disabled={busy || !!draft} aria-pressed={selectedId === entity.id} onClick={() => selectEntity(entity.id)}>
              <span className="org-kind"><ActionIcon name={guide[entity.kind].icon} />{labels[entity.kind]}{entity.archivedAt ? ' · Archivado' : ''}</span>
              <strong>{entity.name}</strong>
              {distinguish(entity) && <span className="org-origin">{distinguish(entity)}</span>}
              {entity.source && <span className="org-origin">{entity.source.provider === 'acp-v1' ? 'Proyecto con agente' : 'Tareas locales'}</span>}
            </button>
          </li>)}</ul> : <p className="empty">{query || filter ? 'Sin resultados. Prueba otro nombre o quita los filtros.' : 'Activa «Mostrar archivados» para ver los elementos que guardaste.'}</p>}
          <details className="org-origin-help"><summary>¿De dónde sale la lista?</summary>
            <p>Incluye lo que creaste aquí, los proyectos con agente y los espacios de tus tareas locales. Puedes agruparlos sin mover sus archivos.</p>
          </details>
        </section>}
        <div className="org-content">
          {draft ? <form className="org-form" onSubmit={event => void save(event)} aria-labelledby="org-form-title">
            <h2 id="org-form-title">{draft.entity ? 'Editar elemento' : 'Nuevo elemento'}</h2>
            <label htmlFor="org-kind">Tipo</label><select id="org-kind" disabled={busy || !!draft.entity || !!draft.linkTo} aria-describedby="org-kind-help" value={draft.kind} onChange={event => { setDraft({ ...draft, kind: event.target.value as OrganizationKind, locationKind: '', location: '' }); if (invalidField) setError(''); setInvalidField(null); }}>{organizationKinds.map(kind => <option key={kind} value={kind}>{labels[kind]}</option>)}</select>
            <p className="meta" id="org-kind-help">{guide[draft.kind].hint} Por ejemplo, «{guide[draft.kind].example}».
              {draft.linkTo && <> Después de guardar podrás confirmar el vínculo con «{byId.get(draft.linkTo)?.name}».</>}</p>
            <label htmlFor="org-name">Nombre del elemento</label><input id="org-name" ref={nameInput} value={draft.name} placeholder={guide[draft.kind].example} readOnly={busy} maxLength={180} autoComplete="off" aria-invalid={invalidField === 'name'} aria-describedby={invalidField === 'name' && error ? 'org-error org-kind-help' : 'org-kind-help'} onChange={event => { setDraft({ ...draft, name: event.target.value }); if (invalidField === 'name') { setInvalidField(null); setError(''); } }} />
            {(draft.kind === 'repository' || draft.kind === 'workspace') && <>
              <label htmlFor="org-location-kind">Ubicación</label><select id="org-location-kind" disabled={busy} value={draft.locationKind} onChange={event => { setDraft({ ...draft, locationKind: event.target.value as Draft['locationKind'] }); if (invalidField === 'location') { setInvalidField(null); setError(''); } }}><option value="">Sin ubicación</option><option value="local-path">Carpeta local</option>{draft.kind === 'repository' && <option value="remote-url">Repositorio remoto (HTTPS)</option>}</select>
              {draft.locationKind && <><label htmlFor="org-location">{draft.locationKind === 'local-path' ? 'Ruta de la carpeta' : 'Dirección del repositorio'}</label><input id="org-location" ref={locationInput} value={draft.location} readOnly={busy} maxLength={32000} spellCheck={false} aria-invalid={invalidField === 'location'} aria-describedby={invalidField === 'location' && error ? 'org-error org-location-hint' : 'org-location-hint'} onChange={event => { setDraft({ ...draft, location: event.target.value }); if (invalidField === 'location') { setInvalidField(null); setError(''); } }} /></>}
              <p id="org-location-hint" className="meta">Guardar una ubicación no crea carpetas, clona repositorios ni mueve archivos.</p>
            </>}
            {draft.entity?.source && <p className="meta">Los cambios se guardan en Organización. El nombre y la carpeta de origen permanecen intactos.</p>}
            {(conflict || draftStale) && <section className="org-conflict" aria-labelledby="org-conflict-title">
              <h3 id="org-conflict-title">Revisar cambios concurrentes</h3>
              {!draftStale ? <button type="button" className="button" disabled={busy} onClick={() => void refresh()}>Consultar versión actual</button> : <>
                <dl><dt>Nombre guardado actualmente</dt><dd>{draftCurrent!.name}</dd><dt>Nombre de tu borrador</dt><dd>{draft.name}</dd>
                  <dt>Ubicación guardada actualmente</dt><dd>{draftCurrent!.location?.value || 'Sin ubicación'}</dd><dt>Ubicación de tu borrador</dt><dd>{draft.locationKind ? draft.location : 'Sin ubicación'}</dd></dl>
                {draftCurrent!.archivedAt ? <p>El elemento está archivado. Cancela la edición y restáuralo para continuar.</p> : <>
                  <p>Esta acción conserva tu borrador y toma la versión mostrada como base. Después podrás revisarlo y guardar.</p>
                  <button className="button" type="button" disabled={busy || sourceUnavailable} onClick={() => {
                    setDraft({ ...draft, entity: draftCurrent! }); setConflict(false); setInvalidField(null); setError(''); setNotice('Base actualizada. Revisa tu borrador y pulsa Guardar elemento para aplicarlo.');
                  }}>Conservar borrador sobre versión actual</button>
                </>}
              </>}
            </section>}
            <div className="org-actions"><button className="button primary" type="submit" disabled={busy || sourceUnavailable || conflict || draftStale}>Guardar elemento</button><button className="button" type="button" disabled={busy} onClick={() => { setDraft(null); setConflict(false); setInvalidField(null); if (!sourceUnavailable) setError(''); setNotice(''); requestAnimationFrame(() => (detailHeading.current ?? starter.current)?.focus()); }}>Cancelar edición</button></div>
          </form> : selected ? <>
            <section className="org-detail" aria-labelledby="org-detail-title">
              <div className="org-list-header">
                <p className="org-kind"><ActionIcon name={guide[selected.kind].icon} />{labels[selected.kind]}{selected.archivedAt ? ' · Archivado' : ''}</p>
                <button type="button" className="org-link" disabled={busy} onClick={() => selectEntity('')}>Volver al resumen</button>
              </div>
              <h2 id="org-detail-title" ref={detailHeading} tabIndex={-1}>{selected.name}</h2>
              {(selected.location || distinguish(selected)) && <p className="org-path">{distinguish(selected) || selected.location?.value}</p>}
              {!selected.source && selected.kind === 'project' && <p className="meta">Aquí puedes anotar tareas locales. Para trabajar con un agente, elige la carpeta en Proyectos con agente.</p>}
              {selected.source && <p className="meta">Vinculado a {selected.source.provider === 'acp-v1' ? 'Proyectos con agente' : 'Tareas locales'}. Las correcciones aquí no cambian el origen.</p>}
              {!visible.includes(selected) && <p className="meta">Esta ficha está fuera de los filtros de la lista.</p>}
              <div className="org-list-tools">
                <button className="org-link" type="button" onClick={() => searchInput.current?.focus()}>Buscar otro elemento</button>
                <button className="org-link" type="button" onClick={() => (taskTitleInput.current ?? document.getElementById('org-tasks-title'))?.focus()}>Ver tareas ({taskReferences.length})</button>
              </div>
              <div className="org-actions">
                {onOpenProject && (selected.kind === 'project' || selected.source?.provider === 'acp-v1') && (
                  <button className="button primary" type="button" disabled={busy} onClick={() => onOpenProject({
                    acpProjectId: selected.source?.provider === 'acp-v1' ? selected.source.nativeId : undefined,
                    name: selected.name,
                    root: selected.location?.kind === 'local-path' ? selected.location.value : undefined,
                  })}><ActionIcon name="open" />Abrir en Proyectos con agente</button>
                )}
                <button type="button" className="button" disabled={busy || sourceUnavailable || !!selected.archivedAt} onClick={() => begin(selected)}><ActionIcon name="rename" />Editar elemento</button>
                <button type="button" className="button" disabled={busy || sourceUnavailable} onClick={() => void mutate(() => window.arconte.organization.setArchived({ id: selected.id, expectedRevision: selected.revision, archived: !selected.archivedAt }), selected.archivedAt ? 'Elemento restaurado.' : 'Elemento archivado. Se conservan sus relaciones y tareas.')}>{selected.archivedAt ? 'Restaurar elemento' : 'Archivar elemento'}</button>
              </div>
              <p className="meta">Archivar oculta el elemento de la lista principal. No borra archivos, relaciones ni tareas.</p>
            </section>
            <section className="org-detail" aria-labelledby="org-relations-title">
              <h3 id="org-relations-title">Relaciones</h3>
              {!selected.archivedAt && <p className="meta">{{
                organization: 'Añade los proyectos de este cliente o equipo para ver sus tareas juntas.',
                product: 'Añade los proyectos que forman este producto. Un proyecto puede aparecer en varios grupos.',
                project: 'Agrupa este proyecto en una organización o producto, o vincula su código y carpetas.',
                repository: 'Indica qué proyectos usan este código y en qué espacios se trabaja.',
                workspace: 'Vincula este espacio con el proyecto o repositorio al que pertenece.',
              }[selected.kind]}</p>}
              {relationships.length ? <ul className="org-relations">{relationships.map(link => {
                const outgoing = link.parentId === selected.id;
                const other = byId.get(outgoing ? link.childId : link.parentId);
                if (!other) return null;
                return <li key={`${link.parentId}:${link.childId}`}><div><span className="meta">{outgoing ? 'Incluye' : 'Forma parte de'} · {labels[other.kind]}</span>
                  <button type="button" disabled={busy} className="org-link" onClick={() => selectEntity(other.id, true)}>
                    <strong>{other.name}{other.archivedAt ? ' · Archivado' : ''}</strong>{distinguish(other) && <> · {distinguish(other)}</>}
                  </button></div>
                  <button type="button" className="button" disabled={busy || sourceUnavailable} aria-label={`Quitar relación con ${displayName(other)}`} onClick={() => void mutate(() => window.arconte.organization.unrelate(relationInput(link)), 'Relación retirada. Ambos elementos se conservan.')}>Quitar relación</button></li>;
              })}</ul> : selected.archivedAt && <p className="empty">Sin relaciones guardadas.</p>}
              {!selected.archivedAt && <>
                {candidates.length > 0 && <form className="org-relate-form" onSubmit={event => {
                  event.preventDefault();
                  if (proposed) void mutate(() => window.arconte.organization.relate(relationInput(proposed)), 'Relación guardada.', () => setRelatedId(''));
                }}>
                  <label htmlFor="org-related">Añadir elemento relacionado</label>
                  <select id="org-related" ref={relatedInput} value={related?.id ?? ''} disabled={busy || sourceUnavailable} onChange={event => setRelatedId(event.target.value)} aria-describedby={proposed ? 'org-preview' : undefined}>
                    <option value="">Selecciona un elemento existente</option>
                    {compatible.map(kind => {
                      const group = candidates.filter(entity => entity.kind === kind);
                      return group.length > 0 && <optgroup key={kind} label={plural[kind]}>
                        {group.map(entity => <option key={entity.id} value={entity.id}>{labels[entity.kind]} · {displayName(entity)}</option>)}
                      </optgroup>;
                    })}
                  </select>
                  {proposed && <p className="org-preview" id="org-preview" aria-live={announce ? 'polite' : 'off'}>
                    «{displayName(byId.get(proposed.parentId)!)}» incluirá «{displayName(byId.get(proposed.childId)!)}». Se conservarán los vínculos anteriores.
                    {byId.get(proposed.parentId)?.kind === 'organization' && <> Las extensiones activas para esta organización podrán aplicarse al proyecto.</>}
                  </p>}
                  <button type="submit" className="button" disabled={busy || sourceUnavailable || !proposed} aria-describedby={proposed ? 'org-preview' : undefined}><ActionIcon name="link" />Relacionar elemento</button>
                </form>}
                <div className="org-create-links">
                  {compatible.map(kind => <button type="button" className="org-link" key={kind} disabled={!allowCreate} onClick={() => begin(null, kind, selected.id)}><ActionIcon name="plus" />{guide[kind].action}</button>)}
                </div>
              </>}
            </section>
            <section className="org-detail" aria-labelledby="org-tasks-title">
              <h3 id="org-tasks-title" tabIndex={-1}>Tareas del contexto</h3>
              <p className="meta">{selected.kind === 'project' ? 'Tus tareas locales y las conversaciones del proyecto aparecen aquí. Crear una tarea no envía nada a un agente.' : 'Aquí se reúnen las tareas propias y las de los elementos que incluye esta ficha.'}</p>
              {selected.kind === 'project' && !selected.archivedAt && <form className="org-new-task" onSubmit={createProjectTask}>
                <label htmlFor="org-task-title">Título de la tarea</label>
                <input id="org-task-title" ref={taskTitleInput} value={taskTitle} required maxLength={180} autoComplete="off"
                  readOnly={busy || sourceUnavailable} aria-describedby="org-task-context"
                  onChange={event => { const value = event.target.value; setTaskDrafts(current => ({ ...current, [selected.id]: value })); }} />
                <p className="meta" id="org-task-context">La tarea se guardará en «{selected.name}».</p>
                <button className="button primary" type="submit" disabled={busy || sourceUnavailable || !taskTitle.trim()}><ActionIcon name="plus" />Crear tarea</button>
              </form>}
              {selected.kind === 'project' && selected.archivedAt && <p className="meta">Restaura el proyecto para crear tareas aquí.</p>}
              {taskReferences.length ? <ul className="org-tasks">{taskReferences.map(task => {
                const contextEntity = byId.get(task.contextId);
                const targetProject = contextEntity ?? selected;
                return <li key={task.id}>
                  <strong>{task.title}</strong>
                  <span>{contextEntity?.name} · {task.source.provider === 'tasks-v1' ? 'Tarea local' : 'Tarea con agente'}</span>
                  <span>{task.available ? 'Disponible en el origen' : 'Origen no disponible; referencia conservada'} · <time dateTime={task.createdAt}>{date.format(new Date(task.createdAt))}</time></span>
                  {onOpenProject && task.source.provider === 'acp-v1' && targetProject && (
                    <div className="org-actions">
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        aria-label={`Abrir ${task.title} en Proyectos con agente`}
                        onClick={() => onOpenProject({
                          acpProjectId: targetProject.source?.provider === 'acp-v1' ? targetProject.source.nativeId : undefined,
                          name: targetProject.name,
                          root: targetProject.location?.kind === 'local-path' ? targetProject.location.value : undefined,
                          taskId: task.source.nativeId,
                        })}
                      ><ActionIcon name="open" />Abrir en Proyectos con agente</button>
                    </div>
                  )}
                </li>;
              })}</ul>
                : <p className="empty">{selected.kind === 'project' ? 'Este proyecto todavía no tiene tareas.' : 'No hay tareas vinculadas a este contexto.'}</p>}
            </section>
          </> : <section className="org-detail org-start" aria-labelledby="org-start-title">
            <div className="org-start-intro">
              <h2 id="org-start-title" tabIndex={-1} ref={starter}>¿Qué quieres organizar?</h2>
              <p>{entities.length ? 'Elige una ficha de tu lista para ver sus tareas o crea una nueva.' : 'Empieza por el proyecto. Puedes agruparlo más adelante.'}</p>
            </div>
            {(['project', 'organization', 'product'] as const).map(kind => <button type="button" className="org-choice" key={kind}
              aria-labelledby={'org-choice-' + kind} aria-describedby={'org-example-' + kind} disabled={!allowCreate} onClick={() => begin(null, kind)}>
              <ActionIcon name={guide[kind].icon} size={22} />
              <span><strong id={'org-choice-' + kind}>{guide[kind].action}</strong>
                <span id={'org-example-' + kind}>{guide[kind].hint} Por ejemplo, «{guide[kind].example}».</span></span>
              <span aria-hidden="true">→</span>
            </button>)}
            <details className="org-examples">
              <summary>Ver un ejemplo con los cinco tipos</summary>
              <p>El cliente <strong>Estudio Norte</strong> y el producto <strong>Tienda en línea</strong> pueden compartir el proyecto <strong>Rediseño de la tienda</strong>. Solo necesitas crearlo una vez.</p>
              <p>Desde el proyecto puedes vincular el <strong>repositorio</strong> que guarda el código y el <strong>espacio de trabajo</strong> donde pruebas los cambios.</p>
              <div className="org-create-links">{(['repository', 'workspace'] as const).map(kind => <button type="button" className="org-link" key={kind} disabled={!allowCreate} onClick={() => begin(null, kind)}><ActionIcon name="plus" />{guide[kind].action}</button>)}</div>
            </details>
          </section>}
        </div>
      </div>
      <div className="org-memory-heading" ref={memory} tabIndex={-1} role="group" aria-label="Memoria e importación">
        <div><h2>Memoria e importación</h2><p className="meta">Consulta historiales o incorpora habilidades y complementos desde este equipo.</p></div>
        <button type="button" className="org-link" onClick={() => heading.current?.focus()}>Volver a Organización</button>
      </div>
      <ContextMemoryPanel
        active={active}
        selectedProjectId={
          selected?.kind === 'project'
            ? selected.source?.provider === 'acp-v1'
              ? selected.source.nativeId
              : selected.id
            : null
        }
        projects={entities
          .filter(
            (e): e is OrganizationEntity & { location: { kind: 'local-path'; value: string } } =>
              e.kind === 'project' && !e.archivedAt && e.location?.kind === 'local-path',
          )
          .map(e => ({
            id: e.source?.provider === 'acp-v1' ? e.source.nativeId : e.id,
            name: e.name,
            root: e.location.value,
          }))}
      />
    </>}
  </section>;
}
