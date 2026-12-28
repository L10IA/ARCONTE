import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ArconteHubProjectInfo } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import {
  artifactKinds, type ArtifactKind, type ArtifactRecord, type DesktopArtifactRegistryApi,
} from '../../../../../../packages/contracts/src/artifact.ts';
import { useLiveAnnounce } from '../../ui/use-live-announce.ts';
import { deleteReviewed, formatBytes, inventoryPage, kindLabels, listInventory, orderLabels, type Order, type Scope } from './artifact-inventory.ts';

interface Props {
  api?: DesktopArtifactRegistryApi;
  active: boolean;
  projectId: string;
  fixedProjectId?: string;
  projects: ArconteHubProjectInfo[];
}
type Source = Pick<Props, 'projects' | 'projectId'> & { api: DesktopArtifactRegistryApi };
type Confirmation = { action: 'delete'; row: ArtifactRecord } | { action: 'prune' };

function projectLabel(id: string | null, projects: ArconteHubProjectInfo[]) {
  if (id === null) return 'Sin proyecto';
  const item = projects.find(project => project.id === id);
  if (!item) return 'Proyecto fuera de la lista · ' + id;
  return projects.some(project => project.id !== id && project.name === item.name)
    ? item.name + ' · ' + id : item.name;
}

function Review({ pending, projects, dismiss, confirm }: {
  pending: Confirmation; projects: ArconteHubProjectInfo[]; dismiss: () => void; confirm: () => void;
}) {
  const title = useId();
  const detail = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const row = pending.action === 'delete' ? pending.row : null;
  return <dialog ref={ref} aria-labelledby={title} aria-describedby={detail}
    style={{ maxWidth: 'min(32rem, 92vw)', color: 'var(--text)', background: 'var(--surface)',
      border: '1px solid var(--control)', borderRadius: 'var(--radius-dialog)', overflowWrap: 'anywhere' }}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <h3 id={title}>{row ? '¿Eliminar este registro?' : '¿Limpiar las copias sin registro de todos los proyectos?'}</h3>
    <div id={detail} className="acp-entry">
      {row ? <>
        <strong>{row.originalName}</strong>
        <p>{projectLabel(row.projectId, projects)} · {formatBytes(row.byteSize)}</p>
        <p>SHA-256 · <code>{row.sha256}</code></p>
        <p>Se eliminará la copia guardada si ningún otro registro la usa. El archivo original se conserva.</p>
      </> : <p>La limpieza es global. Se borrarán las copias que ningún registro utiliza, incluidas las que no tienen proyecto.
        No afecta a los originales. Esta acción no se puede deshacer.</p>}
    </div>
    <div className="acp-actions">
      <button type="button" className="button" onClick={dismiss}>Cancelar</button>
      <button type="button" className="button primary" onClick={confirm}>{row ? 'Eliminar registro' : 'Confirmar limpieza global'}</button>
    </div>
  </dialog>;
}

function Inventory({ api, projectId, projects, scope }: Source & { scope: Scope }) {
  const announce = useLiveAnnounce();
  const pathId = useId();
  const helpId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [records, setRecords] = useState<ArtifactRecord[]>([]);
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState<Order>('newest');
  const [page, setPage] = useState(1);
  const [path, setPath] = useState('');
  const [kind, setKind] = useState<ArtifactKind>('other');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<Confirmation | null>(null);
  const generation = useRef(0);
  const working = useRef(false);
  const blocked = loading || busy;
  const project = scope === 'project';
  const label = project ? projectLabel(projectId, projects) : scope === 'unassigned' ? 'Sin proyecto' : 'Todos los proyectos y sin proyecto';

  // Al salir del alcance se invalidan también las verificaciones que preceden a un borrado.
  useLayoutEffect(() => () => { generation.current++; }, [api]);
  useEffect(() => {
    const ticket = ++generation.current;
    setLoading(true);
    setRecords([]);
    void listInventory(api, scope, projectId).then(rows => {
      if (ticket === generation.current) setRecords(rows);
    }).catch(() => {
      if (ticket === generation.current) setError('No se pudo cargar el registro. Pulsa Actualizar para reintentar.');
    }).finally(() => {
      if (ticket === generation.current) setLoading(false);
    });
  }, [api, projectId, scope, revision]);

  const result = useMemo(() => inventoryPage(records, query, order, page), [records, query, order, page]);
  const refresh = () => { setLoading(true); setRevision(n => n + 1); };
  const run = async (operation: (current: () => boolean) => Promise<string>, reload = false) => {
    if (blocked || working.current) return;
    const ticket = generation.current;
    const current = () => generation.current === ticket;
    working.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const message = await operation(current);
      if (!current()) return;
      setNotice(message);
    } catch (cause) {
      if (current()) setError(cause instanceof Error ? cause.message : 'No se completó la operación. Revisa el registro y vuelve a intentarlo.');
    } finally {
      if (current()) {
        working.current = false;
        setBusy(false);
        if (reload) refresh();
      }
    }
  };
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!project || !projectId || !path.trim()) return;
    void run(async current => {
      const { artifact } = await api.storeProjectFile({ projectId, relativePath: path.trim(), kind });
      window.dispatchEvent(new CustomEvent('arconte:registry-changed', { detail: projectId }));
      if (!current()) return '';
      if (artifact.projectId !== projectId) throw new Error('No se pudo confirmar el proyecto del archivo. Actualiza la lista.');
      setPath(''); setPage(1); setQuery(''); setOrder('newest');
      return 'Archivo registrado en ' + label + ' · ' + artifact.originalName;
    }, true);
  }
  function confirm() {
    if (!pending) return;
    setPending(null);
    if (pending.action === 'prune') {
      if (scope !== 'global') return;
      void run(async () => {
        const summary = await api.pruneOrphanBlobs();
        return 'Limpieza global completada. Copias eliminadas · ' + summary.removedOrphanBlobs.length +
          '. Espacio recuperado · ' + formatBytes(summary.reclaimedBytes) + '.';
      }, true);
    } else {
      const { row } = pending;
      void run(async current => {
        // The registry can be committed before cleanup of the last copy
        // fails. Reconcile both views even when IPC reports a cleanup error.
        const deleted = await deleteReviewed(api, row, current).finally(() => {
          if (row.projectId) window.dispatchEvent(new CustomEvent('arconte:registry-changed', { detail: row.projectId }));
        });
        if (!deleted || !current()) return '';
        search.current?.focus();
        return 'Registro eliminado · ' + row.originalName;
      }, true);
    }
  }

  return <>
    {project && <form className="acp-entry" onSubmit={submit} style={{ display:'grid', gap:12 }}>
      <h3>Registrar un archivo de {label}</h3>
      <p className="acp-note" id={helpId}>Se guarda una copia local. Escribe la ruta desde la carpeta del proyecto, por ejemplo, documentos/informe.pdf.</p>
      <div className="forge-form-grid">
        <div className="acp-field"><label htmlFor={pathId}>Ruta relativa</label>
          <input id={pathId} required disabled={blocked} aria-describedby={helpId} value={path} onChange={e => setPath(e.target.value)} />
        </div>
        <label className="acp-field">Tipo de archivo
          <select disabled={blocked} value={kind} onChange={e => setKind(e.target.value as ArtifactKind)}>
            {artifactKinds.map(k => <option key={k} value={k}>{kindLabels[k]}</option>)}
          </select>
        </label>
      </div>
      <button type="submit" className="button primary" style={{ justifySelf:'start' }} disabled={blocked || !path.trim()}>Registrar archivo</button>
    </form>}
    <div className="acp-entry" data-testid="artifact-inventory">
      <h3 style={{marginBlockEnd:10}}>Archivos · {label}</h3>
      <div className="forge-form-grid">
        <label className="acp-field">Buscar por nombre, tipo o huella SHA-256
          <input type="search" value={query} ref={search} maxLength={200}
            onChange={e => { setQuery(e.target.value); setPage(1); }} />
        </label>
        <label className="acp-field">Ordenar archivos
          <select value={order} onChange={e => { setOrder(e.target.value as Order); setPage(1); }}>
            {Object.entries(orderLabels).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
          </select>
        </label>
      </div>
      <div className="acp-actions">
        <button type="button" className="button" disabled={blocked}
          onClick={() => { setError(''); setNotice(''); refresh(); }}>Actualizar</button>
        {query && <button type="button" className="button" onClick={() => { setQuery(''); setPage(1); search.current?.focus(); }}>Limpiar búsqueda</button>}
      </div>
      {error && <p role="alert" className="status-banner is-error">{error}</p>}
      <p role="status" aria-live={announce ? 'polite' : 'off'} aria-atomic="true" className="acp-note" style={{ marginBlock:'10px' }}>
        {notice && <strong>{notice} </strong>}
        {loading ? 'Cargando archivos…' : !records.length ? !error && 'Aún no hay archivos registrados en esta vista.'
          : !result.count ? 'Sin coincidencias. Prueba con otro nombre, tipo o fragmento de la huella.'
          : result.count === 1 && records.length === 1 ? '1 archivo registrado.'
          : result.count + ' de ' + records.length + ' registros · Página ' + result.page + ' de ' + result.pages}
      </p>
      {!!result.rows.length && !loading && <ul className="forge-audit-list" aria-label="Archivos registrados" style={{ maxHeight: '28rem' }}>
        {result.rows.map(row => <li key={row.id} className="forge-audit-item" style={{ overflowWrap: 'anywhere' }}>
          <div style={{ minWidth: 0 }}>
            <strong>{row.originalName}</strong>
            <p>{kindLabels[row.kind]} · {formatBytes(row.byteSize)} · <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString('es-MX')}</time></p>
            {!project && <p>{projectLabel(row.projectId, projects)}</p>}
            <details><summary>Huella SHA-256 · {row.sha256.slice(0, 12)}…</summary>
              <code>{row.sha256}</code><p>{row.mimeType} · {row.byteSize.toLocaleString('es-MX')} bytes</p>
            </details>
          </div>
          <div className="acp-actions">
            <button type="button" className="button" aria-label={'Verificar integridad de ' + row.originalName +
              ' · ' + projectLabel(row.projectId, projects) + ' · ' + row.sha256.slice(0, 12)}
              disabled={blocked} onClick={() => void run(async () => {
                const test = await api.verifyArtifact(row.id);
                if (test.id !== row.id || test.expectedSha256 !== row.sha256) throw new Error('El registro cambió. Actualiza la lista.');
                return row.originalName + (test.valid ? ' · La copia coincide con la huella registrada.'
                  : test.exists ? ' · La copia no coincide con la huella registrada.' : ' · No se encontró la copia guardada.');
              })}>Verificar integridad</button>
            <button type="button" className="button" disabled={blocked} aria-label={'Eliminar registro de ' + row.originalName +
              ' · ' + projectLabel(row.projectId, projects) + ' · ' + row.sha256.slice(0, 12)}
              onClick={() => setPending({ action: 'delete', row })}>Eliminar</button>
          </div>
        </li>)}
      </ul>}
      {result.pages > 1 && <nav className="acp-actions" aria-label="Páginas del inventario">
        <button type="button" className="button" disabled={result.page === 1} onClick={() => setPage(result.page - 1)}>Anterior</button>
        <span>{result.page} de {result.pages}</span>
        <button type="button" className="button" disabled={result.page === result.pages} onClick={() => setPage(result.page + 1)}>Siguiente</button>
      </nav>}
    </div>
    {scope === 'global' && <details className="acp-entry"><summary>Limpieza global del registro</summary>
      <p className="acp-note">Abarca todos los proyectos de este equipo. Solo elimina copias que ya no tienen registro.</p>
      <button type="button" className="button" disabled={blocked} onClick={() => setPending({ action: 'prune' })}>Revisar limpieza global</button>
    </details>}
    {pending && <Review pending={pending} projects={projects} dismiss={() => setPending(null)} confirm={confirm} />}
  </>;
}

function RegistryScope({ fixed, ...source }: Source & { fixed: boolean }) {
  const [scope, setScope] = useState<Scope>('project');
  const known = fixed || source.projects.some(project => project.id === source.projectId);
  return <div className="acp-entry" style={{ overflowWrap: 'anywhere' }}>
    <p className="acp-note">Aquí aparecen los archivos registrados en ARCONTE. No se explora el resto de tus carpetas.</p>
    {!fixed && <label className="acp-field">Mostrar archivos de
      <select value={scope} onChange={e => setScope(e.target.value as Scope)}>
        <option value="project">Proyecto seleccionado</option>
        <option value="unassigned">Sin proyecto</option>
        <option value="global">Todos los proyectos y sin proyecto</option>
      </select>
    </label>}
    {scope === 'project' && !known ? <p className="acp-note">Elige un proyecto disponible para consultar o registrar sus archivos.</p>
      : <Inventory key={scope} {...source} scope={scope} />}
  </div>;
}

export function ArtifactRegistrySection({ api, active, projectId, fixedProjectId, projects }: Props) {
  const [expanded, setExpanded] = useState(false);
  const id = fixedProjectId || projectId;
  return <details className="forge-panel" data-testid="qa-artifact-registry-section"
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Archivos registrados</summary>
    {!api ? <p className="acp-note">El registro de archivos no está disponible.</p>
      : active && expanded && <RegistryScope key={JSON.stringify([fixedProjectId, id])}
        api={api} projects={projects} projectId={id} fixed={!!fixedProjectId} />}
  </details>;
}
