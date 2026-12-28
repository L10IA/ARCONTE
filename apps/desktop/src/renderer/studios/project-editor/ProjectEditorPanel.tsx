import { useEffect, useRef, useState } from 'react';
import {
  projectEditorFormats,
  type ProjectEditorDiffResult,
  type ProjectEditorDocument,
  type ProjectEditorFormat,
  type ProjectEditorSearchResult,
  type ProjectEditorValidationResult,
  type ProjectEditorVersionEntry,
} from '../../../../../../packages/contracts/src/project-editor.ts';
import { readEditorDraft, saveEditorDraft } from './editor-drafts.ts';
import './project-editor-panel.css';

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
}

export function ProjectEditorPanel({ active, projectId, projectName }: { active: boolean; projectId: string; projectName: string }) {
  const api = window.arconte.projectEditor;
  const pathField = useRef<HTMLInputElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const editorField = useRef<HTMLTextAreaElement>(null);
  const confirmationBox = useRef<HTMLDivElement>(null);
  // El panel se desmonta al cambiar de pestaña o de vista: el documento abierto y el texto sin
  // guardar se recuperan del borrador de este proyecto.
  const [restored] = useState(() => readEditorDraft(projectId));
  const [path, setPath] = useState(restored?.path ?? '');
  const [format, setFormat] = useState<ProjectEditorFormat | 'auto'>(restored?.format ?? 'auto');
  const [document, setDocument] = useState<ProjectEditorDocument | null>(restored?.document ?? null);
  const [content, setContent] = useState(restored?.content ?? '');
  const [summary, setSummary] = useState(restored?.summary ?? '');
  const [validation, setValidation] = useState<ProjectEditorValidationResult | null>(null);
  const [diff, setDiff] = useState<ProjectEditorDiffResult | null>(null);
  const [history, setHistory] = useState<ProjectEditorVersionEntry[]>([]);
  const [query, setQuery] = useState('');
  const [pathPrefix, setPathPrefix] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [results, setResults] = useState<ProjectEditorSearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [confirmation, setConfirmation] = useState<{ kind: 'open'; path: string; format: ProjectEditorFormat | 'auto' } | { kind: 'restore'; version: ProjectEditorVersionEntry } | null>(null);
  const dirty = document !== null && content !== document.content;
  const hasDraft = dirty || !!summary.trim();

  useEffect(() => {
    if (confirmation) confirmationBox.current?.focus();
  }, [confirmation]);

  useEffect(() => {
    saveEditorDraft(projectId, { path, format, document, content, summary });
  }, [projectId, path, format, document, content, summary]);

  useEffect(() => {
    if (!active || !document) return;
    if (content === document.content) { setValidation(document.validation); return; }
    let current = true;
    setValidation(null);
    const timer = window.setTimeout(() => {
      void api.validateContent({ format: document.format, content }).then(result => {
        if (current) setValidation(result);
      }).catch(err => { if (current) setError(errorMessage(err)); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [active, api, document, content]);

  const reportError = (err: unknown) => {
    const message = errorMessage(err);
    const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
    setConflict(code === 'conflict' || /conflict|cambi[oó]|modificad|lease|concurrente/i.test(message));
    setError(message);
  };
  const start = () => { setConfirmation(null); setBusy(true); setError(''); setNotice(''); setConflict(false); };
  const loadHistory = async (relativePath: string) => {
    const entries = await api.listHistory({ projectId, relativePath });
    setHistory(entries);
  };
  const applyDocument = (next: ProjectEditorDocument) => {
    setDocument(next); setPath(next.relativePath); setContent(next.content); setSummary('');
    setValidation(next.validation); setDiff(null);
  };
  const open = async (relativePath: string, selectedFormat: ProjectEditorFormat | 'auto' = format) => {
    if (busy || !relativePath.trim()) return;
    start();
    try {
      const next = await api.openDocument({ projectId, relativePath: relativePath.trim(), ...(selectedFormat === 'auto' ? {} : { format: selectedFormat }) });
      applyDocument(next); setFormat(selectedFormat); setHistory([]);
      try { await loadHistory(next.relativePath); } catch (err) { reportError(err); }
    } catch (err) { reportError(err); } finally { setBusy(false); }
  };
  const search = async () => {
    if (busy || !query.trim()) return;
    start();
    try { setResults(await api.searchProject({ projectId, query, caseSensitive, regex, ...(pathPrefix.trim() ? { pathPrefix: pathPrefix.trim() } : {}) })); }
    catch (err) { reportError(err); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!document) return;
    start();
    try {
      const result = await api.saveDocument({ projectId, relativePath: document.relativePath, content, expectedBaseSha256: document.sha256, format: document.format, ...(summary.trim() ? { summary: summary.trim() } : {}) });
      applyDocument(result.document); setNotice('Documento guardado.');
      try { await loadHistory(result.document.relativePath); } catch (err) { reportError(err); }
    } catch (err) { reportError(err); } finally { setBusy(false); }
  };
  const previewDiff = async () => {
    if (!document) return;
    start();
    try { setDiff(await api.diffContent({ before: document.content, after: content, relativePath: document.relativePath })); }
    catch (err) { reportError(err); } finally { setBusy(false); }
  };
  const restore = async (version: ProjectEditorVersionEntry) => {
    if (!document) return;
    start();
    try {
      const result = await api.restoreVersion({ projectId, relativePath: document.relativePath, versionId: version.versionId, expectedCurrentSha256: document.sha256 });
      applyDocument(result.document); setNotice('Versión restaurada.');
      try { await loadHistory(result.document.relativePath); } catch (err) { reportError(err); }
    } catch (err) { reportError(err); } finally { setBusy(false); }
  };

  const requestOpen = (relativePath: string, selectedFormat: ProjectEditorFormat | 'auto' = format) => {
    if (busy || !relativePath.trim()) return;
    if (hasDraft) setConfirmation({ kind: 'open', path: relativePath, format: selectedFormat });
    else void open(relativePath, selectedFormat);
  };

  return <section className="project-editor" data-testid="project-editor-panel" aria-label={`Editor de proyecto: ${projectName}`}>
    <h3>Editor de proyecto · {projectName}</h3>
    <div className="project-editor-guide" role="group" aria-label="Accesos del editor">
      <button type="button" onClick={() => pathField.current?.focus()}>
        <strong>Abrir por ruta</strong>
        <span id="editor-path-guide">Escribe la ruta desde la carpeta del proyecto. Auto reconoce el formato por la extensión.</span>
      </button>
      <button type="button" onClick={() => searchField.current?.focus()}>
        <strong>Encontrar por contenido</strong>
        <span id="editor-search-guide">Busca una palabra del archivo y abre una coincidencia para editarla.</span>
      </button>
      {document && <button type="button" onClick={() => editorField.current?.focus()}>
        <strong>{dirty ? 'Volver al borrador' : 'Ir al archivo abierto'}</strong>
        <span>{document.relativePath}</span>
      </button>}
    </div>
    <form className="project-editor-row" data-testid="project-editor-open-form" onSubmit={event => { event.preventDefault(); requestOpen(path); }}>
      <label>Ruta relativa<input ref={pathField} aria-describedby="editor-path-guide" data-testid="project-editor-path" readOnly={busy}
        value={path} onChange={event => { setPath(event.target.value); setConfirmation(null); }} placeholder="documentos/archivo.md" /></label>
      <label>Formato<select value={format} disabled={busy} onChange={event => { setFormat(event.target.value as ProjectEditorFormat | 'auto'); setConfirmation(null); }}><option value="auto">Auto</option>{projectEditorFormats.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
      <button className="button" data-testid="project-editor-open" disabled={busy || !path.trim()}>Abrir</button>
    </form>
    <section className="project-editor-section" aria-label="Buscar en el proyecto">
      <h4>Buscar en el proyecto</h4>
      <form className="project-editor-row" onSubmit={event => { event.preventDefault(); void search(); }}>
        <label>Buscar<input ref={searchField} aria-describedby="editor-search-guide" data-testid="project-editor-search-input" readOnly={busy}
          value={query} onChange={event => { setQuery(event.target.value); setResults(null); }} /></label>
        <label>Prefijo de ruta<input aria-describedby="editor-prefix-guide" value={pathPrefix} readOnly={busy} onChange={event => { setPathPrefix(event.target.value); setResults(null); }} /></label>
        <label className="project-editor-check"><input type="checkbox" checked={caseSensitive} disabled={busy} onChange={event => { setCaseSensitive(event.target.checked); setResults(null); }} /> Distinguir mayúsculas</label>
        <label className="project-editor-check"><input type="checkbox" checked={regex} disabled={busy} onChange={event => { setRegex(event.target.checked); setResults(null); }} /> Expresión regular</label>
        <button className="button" disabled={busy || !query.trim()}>Buscar</button>
      </form>
      <p className="acp-note" id="editor-prefix-guide">Para buscar en una sola carpeta, indica su ruta en el prefijo. Por ejemplo, docs. Déjalo vacío para buscar en todo el proyecto.</p>
      {results && <div aria-live="polite"><p>{results.matches.length} resultados · {results.scannedFiles} archivos revisados{results.truncated ? ' · resultados truncados' : ''}</p><ul className="project-editor-results">{results.matches.map((match, index) => <li key={`${match.relativePath}:${match.line}:${match.column}:${index}`}><button type="button" className="button" disabled={busy} onClick={() => requestOpen(match.relativePath, 'auto')}>{match.relativePath}:{match.line}:{match.column} — {match.lineText}</button></li>)}</ul></div>}
    </section>
    {confirmation && <div ref={confirmationBox} tabIndex={-1} className="project-editor-alert warning" role="region" aria-describedby="editor-confirm-description" aria-label="Confirmar acción" data-testid="project-editor-confirmation">
      <strong>{confirmation.kind === 'open' ? confirmation.path : document?.relativePath}</strong>
      <p id="editor-confirm-description">{confirmation.kind === 'open' ? 'Hay cambios sin guardar. ¿Abrir el documento y descartarlos?' : `¿Restaurar la versión del ${confirmation.version.savedAt}? Los cambios sin guardar se descartarán.`}</p>
      <div className="project-editor-row"><button type="button" className="button" disabled={busy} onClick={() => { const action = confirmation; setConfirmation(null); if (action.kind === 'open') void open(action.path, action.format); else void restore(action.version); }}>Confirmar</button><button type="button" className="button" onClick={() => setConfirmation(null)}>Cancelar</button></div>
    </div>}
    {error && <p role="alert" className={conflict ? 'project-editor-alert conflict' : 'project-editor-alert error'}>{conflict && <strong>Conflicto: el archivo pudo cambiar en disco o existe un lease activo. Revisa el estado y vuelve a abrirlo antes de intentar de nuevo. </strong>}{error}</p>}
    <p role="status" className="project-editor-notice">{busy ? 'Procesando… El contenido y el resumen están en modo de lectura.' : notice}</p>
    {document && <>
      <div className="project-editor-section"><h4>{document.relativePath} <small>({document.format}{dirty ? ' · cambios sin guardar' : ''})</small></h4>
        <label className="project-editor-field">Contenido<textarea ref={editorField} data-testid="project-editor-textarea"
          readOnly={busy} spellCheck={false} value={content} onChange={event => {
            setContent(event.target.value); setValidation(null); setDiff(null); setNotice(''); setConfirmation(null);
          }} /></label>
        <div aria-live="polite" className="project-editor-validation">{validation ? <><p>{validation.valid ? 'Validación correcta' : 'El contenido tiene errores de validación'}</p>{validation.issues.map((issue, index) => <p key={index} className={`project-editor-alert ${issue.severity}`}>{issue.severity === 'error' ? 'Error' : 'Advertencia'} · línea {issue.line}{issue.column !== undefined ? `, columna ${issue.column}` : ''}: {issue.message}</p>)}</> : <p>Validando contenido…</p>}</div>
        <p className="acp-note" id="editor-save-guide" data-testid="project-editor-target">
          <strong>Archivo de destino</strong> · <bdi>{document.relativePath}</bdi><br />
          {path.trim() !== document.relativePath
            ? 'Cambiar la ruta de apertura no cambia el destino. Guardar modifica el archivo abierto.'
            : !dirty ? 'Edita el contenido para activar el guardado. El resumen es opcional y aparecerá en el historial.'
            : validation?.valid ? 'Puedes revisar las diferencias antes de guardar los cambios en disco.'
            : 'Solo podrás guardar cuando el contenido pase la validación.'}
        </p>
        <div className="project-editor-row">
          <label>Resumen del cambio<input data-testid="project-editor-summary" value={summary} readOnly={busy} aria-describedby="editor-save-guide"
            onChange={event => { setSummary(event.target.value); setNotice(''); setConfirmation(null); }} /></label>
          <button type="button" className="button primary" data-testid="project-editor-save" aria-describedby="editor-save-guide"
            disabled={busy || !dirty || !validation?.valid} onClick={() => void save()}>Guardar</button>
          <button type="button" className="button" disabled={busy} onClick={() => void previewDiff()}>Vista previa de cambios</button>
        </div>
      </div>
      {diff && <section className="project-editor-section" data-testid="project-editor-diff" aria-label="Vista previa de cambios"><h4>Cambios</h4><p>+{diff.addedLines} / −{diff.removedLines} / {diff.unchangedLines} sin cambios</p>{diff.hunks.length ? <div className="project-editor-diff">{diff.hunks.map((hunk, index) => <div key={index}><div className="project-editor-hunk">@@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</div>{hunk.lines.map((line, lineIndex) => <div className={`project-editor-diff-line ${line.type}`} key={lineIndex}><span>{line.lineNumberBefore ?? ''}</span><span>{line.lineNumberAfter ?? ''}</span><code>{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}{line.content}</code></div>)}</div>)}</div> : <pre className="project-editor-diff">{diff.unifiedDiff || 'Sin cambios.'}</pre>}</section>}
      <section className="project-editor-section" data-testid="project-editor-history" aria-label="Historial de versiones"><div className="project-editor-row"><h4>Historial de versiones</h4><button type="button" className="button" disabled={busy} onClick={() => { start(); void loadHistory(document.relativePath).catch(reportError).finally(() => setBusy(false)); }}>Actualizar historial</button></div>{history.length === 0 ? <p>No hay versiones disponibles.</p> : <ul className="project-editor-history">{history.map(version => <li key={version.versionId}><div><strong>{version.summary || 'Sin resumen'}</strong><br /><small>{version.savedAt} · {version.author} · +{version.addedLines} / −{version.removedLines}</small></div><button type="button" className="button" disabled={busy} onClick={() => setConfirmation({ kind: 'restore', version })}>Restaurar</button></li>)}</ul>}</section>
    </>}
  </section>;
}
