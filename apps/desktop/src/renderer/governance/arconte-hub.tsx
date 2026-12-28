import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  ArconteHubFileMode,
  ArconteHubPendingPreview,
  ArconteHubProjectInfo,
  ArconteHubQueryResult,
  ArconteHubSnapshot,
  ArconteHubTextKind,
} from '../../../../../packages/contracts/src/arconte-hub.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { errorText, usePanelFeedback } from './panel-feedback.ts';

// Conservar el mismo identificador ante un error permite reintentar sin duplicar el envío.
function nextBridgeRequestId(prefix: 'nota' | 'archivo'): string {
  return `puente-${prefix}-${crypto.randomUUID()}`;
}

function destination(current: string | null, projects: ArconteHubProjectInfo[]) {
  // Solo preseleccionar en la primera lectura. No redirigir un borrador si su proyecto desaparece.
  if (current !== null) return projects.some(p => p.id === current) ? current : '';
  return projects.length === 1 ? projects[0]!.id : '';
}

function ProjectOptions({ projects }: { projects: ArconteHubProjectInfo[] }) {
  return <>
    <option value="">{projects.length ? 'Selecciona un proyecto' : 'Sin proyectos registrados'}</option>
    {projects.map(p => <option key={p.id} value={p.id}>
      {p.name}{projects.some(other => other.id !== p.id && other.name === p.name) ? ` · ${p.root || p.id}` : ''}
    </option>)}
  </>;
}

export function ArconteHubPanel({ active }: { active: boolean }) {
  const api = window.arconte.arconteHub;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<ArconteHubSnapshot | null>(null);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  // Text draft state
  const [projectId, setProjectId] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(() => nextBridgeRequestId('nota'));
  const [textKind, setTextKind] = useState<ArconteHubTextKind>('markdown');
  const [textTitle, setTextTitle] = useState('Nota desde Puente local');
  const [textContent, setTextContent] = useState('');
  const [lastPreview, setLastPreview] = useState<ArconteHubPendingPreview | null>(null);

  // File transfer state
  const [fileProjectId, setFileProjectId] = useState<string | null>(null);
  const [fileRequestId, setFileRequestId] = useState(() => nextBridgeRequestId('archivo'));
  const [fileMode, setFileMode] = useState<ArconteHubFileMode>('reference');
  const [fileSourcePath, setFileSourcePath] = useState('');
  const [fileNote, setFileNote] = useState('');

  // Query state
  const [queryProjectId, setQueryProjectId] = useState('');
  const [queryText, setQueryText] = useState('');
  const [queryResult, setQueryResult] = useState<ArconteHubQueryResult | null>(null);

  const syncSelectedProject = useCallback((next: ArconteHubSnapshot) => {
    setProjectId(current => destination(current, next.knownProjects));
    setFileProjectId(current => destination(current, next.knownProjects));
    setLastPreview(current => current && next.pendingPreviews.some(p =>
      p.requestId === current.requestId && p.projectId === current.projectId && p.sha256 === current.sha256,
    ) ? current : null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      setSnapshot(next);
      syncSelectedProject(next);
    } catch (err) {
      setError(errorText(err));
    }
  }, [api, syncSelectedProject, setError]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    // Al regresar desde la barra, mostrar los borradores recibidos sin sondeo.
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, refresh]);

  const handleToggleConnector = () => {
    const nextEnabled = !(snapshot?.enabled ?? false);
    void runAction(async () => {
      const next = await api.setConnectorEnabled(nextEnabled);
      setSnapshot(next);
      syncSelectedProject(next);
      if (!nextEnabled) {
        setLastPreview(null);
        setQueryResult(null);
      }
    }, nextEnabled ? 'Puente local habilitado. Ya puedes recibir borradores.' : 'Puente local deshabilitado. Se revocó el acceso de la barra.');
  };

  const handlePreviewText = () =>
    void runAction(async () => {
      const preview = await api.previewTextTransfer({
        requestId: requestId.trim(),
        projectId: projectId ?? '',
        kind: textKind,
        ...(textTitle.trim() ? { title: textTitle.trim() } : {}),
        content: textContent,
      });
      setLastPreview(preview);
      const next = await api.getSnapshot();
      setSnapshot(next);
    }, 'Vista previa lista. Aún no se ha guardado el borrador.');

  const handleReceiveText = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await api.receiveTextTransfer({
        requestId: requestId.trim(),
        projectId: projectId ?? '',
        kind: textKind,
        ...(textTitle.trim() ? { title: textTitle.trim() } : {}),
        content: textContent,
      });
      setSnapshot(res.snapshot);
      syncSelectedProject(res.snapshot);
      setLastPreview(null);
      setRequestId(nextBridgeRequestId('nota'));
      setTextContent('');
      setNotice(
        res.deduplicated
          ? `Este borrador ya estaba en «${res.item.projectName}». No se creó otra copia.`
          : `Borrador guardado en «${res.item.projectName}». No se inició ningún agente.`,
      );
    });
  };

  const handleReceiveFile = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      // El permiso del selector nativo se consume una sola vez, incluso si falla la lectura.
      setFileSourcePath('');
      const res = await api.receiveFileTransfer({
        requestId: fileRequestId.trim(),
        projectId: fileProjectId ?? '',
        mode: fileMode,
        sourcePath: fileSourcePath.trim(),
        ...(fileNote.trim() ? { note: fileNote.trim() } : {}),
      }).catch(err => {
        throw new Error(`${errorText(err)} Vuelve a elegir el archivo para reintentar.`);
      });
      setSnapshot(res.snapshot);
      syncSelectedProject(res.snapshot);
      setFileRequestId(nextBridgeRequestId('archivo'));
      if (!res.deduplicated || (res.item.entryType === 'file-transfer' && (res.item.note ?? '') === fileNote.trim())) {
        setFileNote('');
      }
      setNotice(
        res.deduplicated
          ? `Este archivo ya estaba en «${res.item.projectName}». No se creó otra copia.`
          : `${fileMode === 'copy' ? 'Copia verificada' : 'Referencia guardada'} en «${res.item.projectName}».`,
      );
    });
  };

  const handleQuery = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const result = await api.queryFromHub({
        ...(queryProjectId.trim() ? { projectId: queryProjectId.trim() } : {}),
        ...(queryText.trim() ? { query: queryText.trim() } : {}),
      });
      setQueryResult(result);
    }, 'Consulta finalizada.');
  };

  const knownProjects = snapshot?.knownProjects ?? [];
  const enabled = snapshot?.enabled ?? false;

  return (
    <div className="forge-workbench" data-testid="arcontehub-panel">
      <div className="acp-section-heading">
        <h2>Puente local</h2>
        <span className="acp-badge" data-testid="arcontehub-status-badge">
          {snapshot ? (enabled ? 'Habilitado' : 'Deshabilitado') : '…'}
        </span>
      </div>

      <p className="acp-note" data-testid="arcontehub-transport">
        Guarda texto, enlaces o archivos como referencias del proyecto en este equipo. Recibirlos no inicia agentes.
        {enabled
          ? ' Para traer un elemento de la barra, abre Portapapeles → Enviar a ARCONTE… y elige el proyecto.'
          : ' Habilita el puente para recibir elementos de Barra ARCONTE o usar estos formularios.'}
      </p>

      <details className="acp-note">
        <summary>Privacidad, captura y límites</summary>
        <p>En Barra ARCONTE → Ajustes → Portapapeles puedes activar la captura local y pausarla cuando quieras.
          Al deshabilitar el puente se cierra la conexión. La clave cambia cada vez que lo habilitas.</p>
        <p data-testid="arcontehub-authority-badge">
          <strong>Borrador de referencia externa (sin autoridad operativa)</strong> · Protocolo v{snapshot?.protocolVersion ?? '1.0.0'}
        </p>
        {snapshot && (
          <p data-testid="arcontehub-limits">
            Texto de hasta {Math.round(snapshot.limits.maxTextBytes / 1024)} KB y archivos de hasta{' '}
            {Math.round(snapshot.limits.maxFileBytes / (1024 * 1024))} MB · {snapshot.limits.allowedExtensions.join(', ')}
          </p>
        )}
      </details>

      {error && (
        <p className="status-banner is-error" role="alert" data-testid="arcontehub-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="arcontehub-notice">
          {notice}
        </p>
      )}

      <div className="acp-actions">
        <button
          type="button"
          className={`button ${enabled ? '' : 'primary'}`}
          disabled={busy || !snapshot}
          data-testid="arcontehub-toggle-btn"
          onClick={handleToggleConnector}
        >
          {enabled ? 'Deshabilitar Puente local' : 'Habilitar Puente local'}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          data-testid="arcontehub-refresh-btn"
          onClick={() => void refresh()}
        >
          Actualizar estado
        </button>
      </div>

      {snapshot && !knownProjects.length && <p className="acp-note">Guarda una carpeta en Proyectos para elegir dónde recibir los borradores y archivos.</p>}
      <form onSubmit={handleReceiveText} className="acp-entry"
        onChange={() => { setLastPreview(null); setNotice(''); setError(''); }}>
        <h3>Texto, enlaces y Markdown</h3>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="bridge-project">Proyecto de destino del borrador</label>
            <select
              id="bridge-project"
              data-testid="arcontehub-project-select"
              value={projectId ?? ''}
              disabled={busy}
              onChange={e => setProjectId(e.target.value)}
            >
              <ProjectOptions projects={knownProjects} />
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="bridge-text-kind">Tipo de contenido</label>
            <select
              id="bridge-text-kind"
              value={textKind}
              disabled={busy}
              onChange={e => setTextKind(e.target.value as ArconteHubTextKind)}
            >
              <option value="markdown">Markdown</option>
              <option value="text">Texto plano</option>
              <option value="link">Enlace seguro</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="bridge-text-title">Título (opcional)</label>
            <input
              id="bridge-text-title"
              value={textTitle}
              disabled={busy}
              onChange={e => setTextTitle(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-field">
          <label htmlFor="bridge-text-content">Contenido a transferir</label>
          <textarea
            id="bridge-text-content"
            rows={3}
            value={textContent}
            disabled={busy}
            onChange={e => setTextContent(e.target.value)}
            placeholder="Borrador Markdown, nota o enlace https://..."
          />
        </div>
        <details>
          <summary>Identificador de solicitud automático</summary>
          <div className="acp-field">
            <label htmlFor="bridge-request-id">Identificador único de solicitud</label>
            <input
              id="bridge-request-id"
              data-testid="bridge-text-request-id"
              value={requestId}
              disabled={busy}
              onChange={e => setRequestId(e.target.value)}
            />
          </div>
        </details>
        <div className="acp-actions">
          <button
            type="button"
            className="button"
            disabled={busy || !enabled || !projectId || !textContent.trim()}
            data-testid="arcontehub-preview-btn"
            onClick={handlePreviewText}
          >
            Ver borrador
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !enabled || !projectId || !textContent.trim()}
            data-testid="arcontehub-receive-text-btn"
          >
            Guardar borrador
          </button>
        </div>

        {lastPreview && lastPreview.projectId === projectId && (
          <div className="status-banner is-notice" data-testid="arcontehub-last-preview">
            <strong>{lastPreview.title || 'Borrador sin título'} · {lastPreview.projectName}</strong>
            <pre className="acp-preview" tabIndex={0} role="region" aria-label="Vista previa del borrador">{lastPreview.content}</pre>
            <small>En disco: {lastPreview.persistedToDisk ? 'Sí' : 'No (solo memoria)'} · {lastPreview.byteLength} B · SHA-256 {lastPreview.sha256.slice(0, 12)}</small>
          </div>
        )}

        {snapshot && snapshot.pendingPreviews.length > 0 && (
          <ul className="org-tasks" data-testid="arcontehub-pending-list">
            {snapshot.pendingPreviews.map(prev => (
              <li key={prev.requestId}>
                <strong>
                  {prev.title || 'Borrador sin título'} · {prev.kind}
                </strong>
                <span>
                  Proyecto {prev.projectName} · {prev.byteLength} B · Sin guardar
                </span>
                <details><summary>Identificador de la vista previa</summary><code>{prev.requestId}</code></details>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`arcontehub-cancel-${prev.requestId}`}
                  onClick={() =>
                    void runAction(async () => {
                      const res = await api.cancelTransfer(prev.requestId);
                      setSnapshot(res.snapshot);
                      if (lastPreview?.requestId === prev.requestId) setLastPreview(null);
                    }, 'Vista previa cancelada sin escribir en disco.')
                  }
                >
                  Cancelar vista previa
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>

      <form onSubmit={handleReceiveFile} className="acp-entry" onChange={() => { setNotice(''); setError(''); }}>
        <h3>Imágenes y archivos</h3>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="bridge-file-project">Proyecto de destino del archivo</label>
            <select id="bridge-file-project" data-testid="arcontehub-file-project-select" value={fileProjectId ?? ''}
              disabled={busy} onChange={e => setFileProjectId(e.target.value)}>
              <ProjectOptions projects={knownProjects} />
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="bridge-file-mode">Modo</label>
            <select
              id="bridge-file-mode"
              value={fileMode}
              disabled={busy}
              onChange={e => setFileMode(e.target.value as ArconteHubFileMode)}
            >
              <option value="reference">Referencia al original, sin copiarlo</option>
              <option value="copy">Copia verificada al buzón local</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="bridge-file-path">Archivo de origen</label>
            <div className="acp-folder-field">
              <input
                id="bridge-file-path"
                value={fileSourcePath}
                readOnly
                disabled={busy}
                placeholder="Elige un archivo con el botón"
              />
              <button
                type="button"
                className="button"
                disabled={busy || !api.pickSourceFile}
                data-testid="arcontehub-pick-file-btn"
                onClick={() =>
                  void runAction(async () => {
                    const picked = await api.pickSourceFile?.();
                    if (picked) setFileSourcePath(picked);
                  })
                }
              >
                Elegir archivo
              </button>
            </div>
          </div>
          <div className="acp-field">
            <label htmlFor="bridge-file-note">Nota (opcional)</label>
            <input
              id="bridge-file-note"
              value={fileNote}
              disabled={busy}
              onChange={e => setFileNote(e.target.value)}
            />
          </div>
        </div>
        <details>
          <summary>Identificador de solicitud de archivo</summary>
          <div className="acp-field">
            <label htmlFor="bridge-file-request-id">Identificador único de archivo</label>
            <input
              id="bridge-file-request-id"
              data-testid="bridge-file-request-id"
              value={fileRequestId}
              disabled={busy}
              onChange={e => setFileRequestId(e.target.value)}
            />
          </div>
        </details>
        <div className="acp-actions">
          <button
            type="submit"
            className="button"
            disabled={busy || !enabled || !fileProjectId || !fileSourcePath.trim()}
            data-testid="arcontehub-receive-file-btn"
          >
            Recibir archivo
          </button>
        </div>
      </form>

      <form onSubmit={handleQuery} className="acp-entry" onChange={() => { setQueryResult(null); setNotice(''); setError(''); }}>
        <h3>Estado de los proyectos</h3>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="bridge-query-project">Filtrar por proyecto (opcional)</label>
            <select
              id="bridge-query-project"
              value={queryProjectId}
              disabled={busy}
              onChange={e => setQueryProjectId(e.target.value)}
            >
              <option value="">Todos los proyectos</option>
              {knownProjects.map(proj => (
                <option key={proj.id} value={proj.id}>
                  {proj.name} ({proj.id})
                </option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="bridge-query-text">Término de búsqueda (opcional)</label>
            <input
              id="bridge-query-text"
              value={queryText}
              disabled={busy}
              onChange={e => setQueryText(e.target.value)}
              placeholder="Ej. revisión, cuota, captura"
            />
          </div>
        </div>
        <div className="acp-actions">
          <button type="submit" className="button" disabled={busy || !enabled} data-testid="arcontehub-query-btn">
            Consultar estado
          </button>
        </div>

        {queryResult && (
          <div data-testid="arcontehub-query-result">
            <p className="status-banner is-notice">
              Proyectos: {queryResult.projects.length} · Elementos: {queryResult.items.length} · Tareas:{' '}
              {queryResult.tasks.length} · Flujos: {queryResult.workflows.length} · Trabajo inconcluso:{' '}
              <strong>{queryResult.hasIncompleteWork ? 'Sí' : 'No'}</strong>
            </p>
            {(queryResult.tasks.length > 0 || queryResult.workflows.length > 0) && (
              <ul className="org-tasks">
                {[...queryResult.tasks, ...queryResult.workflows].map(item => (
                  <li key={`${item.kind}-${item.id}`}>
                    <strong>
                      [{item.kind === 'task' ? 'Tarea' : 'Flujo'}] {item.title}
                    </strong>
                    <span>
                      Estado: {item.status} ·{' '}
                      {item.incompleteWork ? 'Trabajo inconcluso' : item.completed ? 'Completado' : 'Detenido'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </form>

      {snapshot && snapshot.items.length > 0 && (
        <div className="acp-entry" data-testid="arcontehub-items-list">
          <h3>Elementos recibidos en Puente local ({snapshot.items.length})</h3>
          <ul className="org-tasks">
            {snapshot.items.map(item => (
              <li key={item.id}>
                <strong>
                  {item.entryType === 'text-draft'
                    ? `${item.title ?? item.requestId} (${item.kind})`
                    : `${item.fileName} (${item.mode === 'copy' ? 'copia' : 'referencia'})`}
                </strong>
                <span>
                  {item.projectName} · referencia externa
                </span>
                <details>
                  <summary>Datos de la transferencia</summary>
                  <p>Solicitud <code>{item.requestId}</code> · SHA-256 <code>{item.sha256}</code></p>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
