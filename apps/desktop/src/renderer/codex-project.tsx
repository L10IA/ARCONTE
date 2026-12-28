import { composerKey, composerKeys } from './ui/composer-key.ts';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { codexHistoryPageSize, codexLimits, type CodexModelsCatalog, type CodexProjectSnapshot, type CodexRunStatus, type CodexSavedImage } from '../../../../packages/contracts/src/codex-project.ts';
import type { AcpProject } from '../../../../packages/contracts/src/acp-workspace.ts';
import { reconcileSubmittedDraft, stripIpcErrorPrefix, type SubmittedDraft } from './acp-feedback.ts';
import { ModelChoice, ModelLabel, ModelPicker, ModelSymbol } from './ui/model-identity.tsx';
import { ProjectUsage } from './ui/project-usage.tsx';
import { AgentMarkdown } from './acp-markdown.tsx';
import { OriginalMessage } from './ui/code-review.tsx';
import { ProjectMessages } from './project-messages.tsx';
import { ProjectProgress } from './project-activity.tsx';
import { useDispatchIntent } from './ui/use-dispatch-intent.ts';
import { DispatchReceipts, waitingForDispatch } from './ui/dispatch-receipts.tsx';
import { SupervisedHandoff } from './ui/supervised-handoff.tsx';
import { isSafeRasterDataUrl, safeRasterDataUrl } from './ui/safe-raster-data-url.ts';
import { createPreviewAttempts } from './preview-attempts.ts';
import { useKept } from './kept-state.ts';
import { codexDrafts, codexModels } from './project-drafts.ts';

const labels: Record<CodexRunStatus, string> = {
  running: 'En curso', cancelling: 'Cancelando', completed: 'Completada',
  cancelled: 'Cancelada', interrupted: 'Interrumpida', failed: 'No completada',
};
const emptyDraft = { file: '', prompt: '' };
const errorText = (error: unknown) => stripIpcErrorPrefix(error);

function renderGeneratedImages(
  images: CodexSavedImage[] | undefined,
  projectId: string,
  previews: Record<string, string>,
) {
  if (!images?.length) return null;
  return (
    <div className="codex-generated-images" data-testid="codex-generated-images" style={{ display: 'grid', gap: 10, marginTop: 10 }}>
      {images.map(img => {
        const previewKey = img.visualAssetId ? `${projectId}:${img.visualAssetId}:${img.sha256}` : '';
        const previewUrl = previewKey ? safeRasterDataUrl(previews[previewKey]) : null;
        return (
          <figure key={`${img.id}-${img.sha256}`} className="acp-entry" style={{ margin: 0 }}>
            {previewUrl && (
              <img
                src={previewUrl}
                alt={img.revisedPrompt || `Imagen generada en ${img.relativePath}`}
                style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 6, display: 'block', marginBottom: 8 }}
              />
            )}
            <figcaption className="acp-note">
              <strong>{img.relativePath}</strong> · {img.format.toUpperCase()} ({img.width}×{img.height}) · SHA-256{' '}
              <span className="forge-meta-mono">{img.sha256.slice(0, 12)}</span>
              {img.revisedPrompt ? ` · ${img.revisedPrompt}` : ''}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

export function CodexProject({ project, active }: { project: AcpProject; active: boolean }) {
  const api = window.arconte.codex;
  const sendIntent = useDispatchIntent();
  const [loaded, setLoaded] = useState<{ id: string; value: CodexProjectSnapshot } | null>(null);
  const [drafts, setDrafts] = useKept(codexDrafts);
  const [submittedRuns, setSubmittedRuns] = useState<Record<string, SubmittedDraft<typeof emptyDraft>>>({});
  const [draftNotices, setDraftNotices] = useState<Record<string, string>>({});
  const [selectedModels, setSelectedModels] = useKept(codexModels);
  const [catalog, setCatalog] = useState<CodexModelsCatalog | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState('');
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  const [previewAttempts] = useState(() => createPreviewAttempts());
  const locked = useRef(false);
  const sequence = useRef(0);
  const modelsSequence = useRef(0);
  const id = project.id;
  const limit = limits[id] ?? codexHistoryPageSize;
  const viewedProject = useRef(id);
  viewedProject.current = id;
  const data = loaded?.id === id ? loaded.value : null;
  const draft = drafts[id] ?? emptyDraft;
  const draftNotice = draftNotices[id] ?? '';
  const selectedModel = selectedModels[id] ?? '';
  const current = data?.runs[0];
  const running = current?.status === 'running' || current?.status === 'cancelling';
  const rerouted = !!current?.requestedModel && !!current.model && current.requestedModel !== current.model;
  const refresh = useCallback(async () => {
    if (viewedProject.current !== id) return;
    const request = ++sequence.current;
    try {
      const value = await api.snapshot(id, limit);
      if (request === sequence.current && viewedProject.current === id) { setLoaded({ id, value }); setLoadFailed(false); }
    } catch (cause) {
      if (request === sequence.current && viewedProject.current === id) { setError(errorText(cause)); setLoadFailed(true); }
    }
  }, [api, id, limit]);

  const refreshModels = useCallback(async () => {
    if (!api.listModels) return;
    const request = ++modelsSequence.current;
    setModelsLoading(true);
    setModelsError('');
    try {
      const value = await api.listModels();
      if (request === modelsSequence.current) setCatalog(value);
    } catch (cause) {
      if (request === modelsSequence.current) setModelsError(errorText(cause));
    } finally {
      if (request === modelsSequence.current) setModelsLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!active) return;
    setError('');
    void refresh();
    return () => { sequence.current++; };
  }, [active, refresh]);
  useEffect(() => {
    if (!active || !data?.available) return;
    void refreshModels();
    return () => { modelsSequence.current++; };
  }, [active, data?.available, refreshModels]);
  useEffect(() => {
    if (!active || !data || !data.busy && !waitingForDispatch(data)) return;
    const timer = setTimeout(() => { void refresh(); }, 700);
    return () => clearTimeout(timer);
  }, [active, data, refresh]);
  useEffect(() => {
    const tracked = submittedRuns[id];
    if (!data || !tracked) return;
    const outcome = reconcileSubmittedDraft(data.runs, tracked, draft);
    if (outcome.status === 'pending') {
      if (outcome.runId && tracked.runId !== outcome.runId) {
        setSubmittedRuns(prev => prev[id] === tracked ? { ...prev, [id]: { ...tracked, runId: outcome.runId } } : prev);
      }
      return;
    }
    setSubmittedRuns(prev => {
      if (prev[id] !== tracked) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (outcome.clearDraft) {
      setDrafts(prev => prev[id] === tracked.draft ? { ...prev, [id]: emptyDraft } : prev);
    } else if (outcome.notice) {
      setDraftNotices(prev => ({ ...prev, [id]: outcome.notice! }));
    }
  }, [data, draft, id, submittedRuns]);

  useEffect(() => {
    if (!active || !data?.runs.length) return;
    const thumbApi = window.arconte?.visualStudio?.getAssetThumbnail;
    if (!thumbApi) return;
    for (const run of data.runs) {
      for (const img of run.generatedImages ?? []) {
        if (!img.visualAssetId) continue;
        const key = `${id}:${img.visualAssetId}:${img.sha256}`;
        if (imagePreviews[key] || !previewAttempts.shouldRequest(key)) continue;
        previewAttempts.start(key);
        void thumbApi({ projectId: id, assetId: img.visualAssetId, maxDimension: 480 })
          .then(res => {
            if (!isSafeRasterDataUrl(res.dataUrl)) {
              previewAttempts.fail(key);
              return;
            }
            previewAttempts.succeed(key);
            if (viewedProject.current !== id) return;
            setImagePreviews(prev => (prev[key] ? prev : { ...prev, [key]: res.dataUrl }));
          })
          // Si falla la miniatura, el metadato y la ruta siguen visibles; tras el tope no se vuelve a pedir.
          .catch(() => { previewAttempts.fail(key); });
      }
    }
  }, [active, data, id, imagePreviews, previewAttempts]);

  function edit(change: Partial<typeof emptyDraft>) {
    setDraftNotices(prev => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setDrafts(current => ({ ...current, [id]: { ...(current[id] ?? emptyDraft), ...change } }));
  }

  async function act(operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError('');
    try { await operation(); await refresh(); }
    catch (cause) { if (viewedProject.current === id) setError(errorText(cause)); }
    finally { locked.current = false; setPending(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!data?.available || data.busy || !draft.prompt.trim()) return;
    const submitted = draft;
    const previousRunId = current?.id ?? null;
    const chosenModel = selectedModel.trim();
    setDraftNotices(prev => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    void act(async () => {
      await sendIntent({ projectId: id, ...submitted, ...(chosenModel ? { model: chosenModel } : {}) }, api.run);
      setSubmittedRuns(prev => ({ ...prev, [id]: { draft: submitted, previousRunId } }));
    });
  }

  return <section className="acp-panel codex-project" aria-labelledby="codex-project-heading">
    <div className="acp-section-heading">
      <span className="agent-name"><ModelSymbol model={{ id: selectedModel || 'codex', name: 'Codex' }} /><h2 tabIndex={-1} id="codex-project-heading">Codex</h2></span>
      <span className="acp-badge">Consultas de texto en solo lectura</span>
    </div>
    <p className="acp-note">Cada envío abre una consulta de solo lectura con tu cuenta de Codex. Para crear y guardar imágenes, abre Estudio Visual.</p>
    <p className="acp-project-path">{project.root}</p>
    {!data && !loadFailed && <p role="status">Cargando tareas de Codex…</p>}
    <DispatchReceipts snapshot={data} />
    {data && !data.available && <p className="acp-warning">Abre Codex Desktop e instala su CLI para ejecutar tareas.</p>}
    {error && <div className="acp-error" role="alert">
      <p>{error}</p>
      {loadFailed && <button className="button" type="button" onClick={() => { setError(''); void refresh(); }}>Volver a comprobar</button>}
    </div>}
    {draftNotice && <p className="acp-feedback" role="status">{draftNotice}</p>}
    {current && <section className="codex-history" aria-labelledby="codex-result-heading">
      <div className="acp-section-heading">
        <h3 id="codex-result-heading">Última tarea de Codex</h3>
        <span className="acp-badge" role="status">{running && !current.model && current.status === 'running' ? 'Conectando…' : labels[current.status]}</span>
      </div>
      <ProjectUsage totals={data?.tokenTotals} />
      <ProjectMessages key={id}>
      {data?.runs.slice(1).reverse().map(run => <details key={run.id}>
        <summary>{run.file || 'Consulta directa'} · {labels[run.status]} · {new Date(run.startedAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</summary>
        <p className="codex-text">{run.prompt}</p>
        {(run.model || run.requestedModel) && <p className="acp-note">
          <ModelLabel id={run.model || run.requestedModel || 'codex'}>{run.requestedModel && run.model && run.requestedModel !== run.model
            ? `${run.model} (solicitado: ${run.requestedModel})`
            : (run.model ?? `solicitado: ${run.requestedModel}`)}</ModelLabel>
        </p>}
        {run.message && <p className="acp-note">{run.message}</p>}
        {run.output && <pre className="codex-text">{run.output}</pre>}
        {renderGeneratedImages(run.generatedImages, id, imagePreviews)}
      </details>)}
      {data?.hasMore && <button type="button" className="button" onClick={() => setLimits(current => ({
        ...current, [id]: limit + codexHistoryPageSize,
      }))}>Ver tareas anteriores</button>}
      <div className="acp-entry acp-entry-user">
        <div className="acp-entry-heading"><strong>Tú</strong></div>
        <p className="codex-text">{current.prompt}</p>
      </div>
      <p className="acp-note"><ModelLabel id={current.model || current.requestedModel || 'codex'}>{[
        'Codex', current.file || 'Consulta directa',
        current.model ?? (current.requestedModel ? `solicitado: ${current.requestedModel}` : null),
      ].filter(Boolean).join(' · ')}</ModelLabel></p>
      {rerouted && <p className="acp-warning">{`Se solicitó el modelo ${current.requestedModel}, pero Codex ejecutó esta tarea con ${current.model}.`}</p>}
      {current.message && <p className="acp-note" role={current.status === 'failed' ? 'alert' : undefined}>{current.message}</p>}
      {current.output && <div className="acp-message" role="region" aria-label="Resultado de Codex">
        <AgentMarkdown text={current.output} outputs={[]} disabled open={() => {}} hideSource />
      </div>}
      {current.output && <OriginalMessage text={current.output} />}
      {renderGeneratedImages(current.generatedImages, id, imagePreviews)}

        {!running && !draft.prompt.trim() && !draft.file.trim() && <button type="button" className="button" onClick={() => {
          edit({ file: current.file, prompt: current.prompt });
          document.getElementById('codex-prompt')?.focus();
        }}>Usar como borrador</button>}
      </ProjectMessages>
    </section>}
    <form onSubmit={submit} className="codex-form">
      <div className="acp-field">
        <label htmlFor="codex-prompt">Instrucción para Codex</label>
        <textarea id="codex-prompt" value={draft.prompt} onChange={event => edit({ prompt: event.target.value })}
          required readOnly={pending} rows={3} placeholder="¿Qué quieres que revise Codex?" maxLength={codexLimits.prompt} aria-describedby="codex-prompt-help"
          aria-keyshortcuts="Control+Enter Shift+Enter" onKeyDown={event => composerKey(event, !pending && !!data?.available && !data.busy && !!draft.prompt.trim())} />
        <p id="codex-prompt-help" className="acp-note">{composerKeys}. Si cancelas, conservas tu borrador.</p>
      </div>
      <div className="acp-config-grid">
      {data?.available && <div className="acp-field">
        <label htmlFor="codex-model">Modelo de Codex</label>
        <div className="acp-folder-field">
          <ModelPicker id="codex-model" value={selectedModel} disabled={pending || modelsLoading}
            onChange={event => setSelectedModels(currentModels => ({ ...currentModels, [id]: event.target.value }))}
            aria-describedby="codex-model-help">
            <ModelChoice value="" model={catalog?.effectiveDefaultModel || 'codex'}>{catalog?.effectiveDefaultModel ? `Predeterminado de Codex (${catalog.effectiveDefaultModel})` : 'Predeterminado de Codex'}</ModelChoice>
            {catalog?.models.map(item => {
              const value = item.model || item.id;
              const label = item.displayName && item.displayName !== value
                ? `${item.displayName} (${value})${item.isDefault ? ' · predeterminado' : ''}`
                : `${value}${item.isDefault ? ' · predeterminado' : ''}`;
              return <ModelChoice key={item.id || value} value={value}>{label}</ModelChoice>;
            })}
            {selectedModel && catalog && !catalog.models.some(item => (item.model || item.id) === selectedModel) && (
              <ModelChoice value={selectedModel}>{selectedModel}</ModelChoice>
            )}
          </ModelPicker>
          <button type="button" className="button" disabled={pending || modelsLoading}
            onClick={() => void refreshModels()}>Actualizar modelos</button>
        </div>
        <p id="codex-model-help" className="acp-note">
          {modelsLoading ? 'Buscando modelos…' : selectedModel
            ? 'Puedes recordar el permiso para la sesión o el proyecto.'
            : 'Con el modelo predeterminado, autorizas cada envío.'}
          {catalog?.cliVersion && <span> · Codex CLI {catalog.cliVersion}</span>}
        </p>
        {(modelsError || catalog?.catalogError) && <p className="acp-warning">{modelsError || catalog?.catalogError}</p>}
      </div>}
      <div className="acp-field">
        <label htmlFor="codex-file">Archivo del proyecto</label>
        <div className="acp-folder-field">
          <input id="codex-file" value={draft.file} placeholder="Archivo opcional" onChange={event => edit({ file: event.target.value })}
            readOnly={pending} maxLength={codexLimits.path} autoComplete="off" spellCheck={false} aria-describedby="codex-file-help" />
          <button type="button" className="button" disabled={pending}
            onClick={() => void act(async () => {
              const file = await api.chooseFile(id);
              if (file) edit({ file });
            })}>Elegir archivo</button>
        </div>
        <p id="codex-file-help" className="acp-note">Ruta relativa · Texto UTF-8 de hasta 64 KB.</p>
      </div>
      </div>
      <ProjectProgress agent="Codex" current={current} pending={pending} />
      <div className="acp-actions">
        <button type="submit" className="button primary" aria-keyshortcuts="Enter"
          disabled={pending || !data?.available || data.busy || !draft.prompt.trim()}>Ejecutar con Codex</button>
        {running && <button className="button" type="button" disabled={pending || current.status === 'cancelling'}
          onClick={() => void act(() => api.cancel(id, current.id))}>Cancelar tarea</button>}
      </div>
      {data?.busy && !running && <p className="acp-note">Codex está ejecutando una tarea en otro proyecto.</p>}
    </form>
    <SupervisedHandoff client="Codex" root={project.root} prompt={draft.prompt} file={draft.file} model={selectedModel} />
  </section>;
}
