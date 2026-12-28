import { composerKey, composerKeys } from './ui/composer-key.ts';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { reconcileSubmittedDraft, stripIpcErrorPrefix, type SubmittedDraft } from './acp-feedback.ts';
import { ProjectUsage } from './ui/project-usage.tsx';
import { ProjectMessages } from './project-messages.tsx';
import { ProjectProgress } from './project-activity.tsx';
import { useDispatchIntent } from './ui/use-dispatch-intent.ts';
import { DispatchReceipts, waitingForDispatch } from './ui/dispatch-receipts.tsx';
import { SupervisedHandoff } from './ui/supervised-handoff.tsx';
import type { AcpProject } from '../../../../packages/contracts/src/acp-workspace.ts';
import {
  cliAgentHistoryPageSize,
  cliAgentLimits,
  cliAgentModels,
  cliAgentProviderLabels,
  type CliAgentProvider,
  type CliAgentSnapshot,
  type CliAgentStatus,
  type CliGeneratedImage,
} from '../../../../packages/contracts/src/cli-agent-project.ts';
import { AgentMarkdown } from './acp-markdown.tsx';
import { ModelChoice, ModelLabel, ModelPicker, ModelSymbol } from './ui/model-identity.tsx';
import { isSafeRasterDataUrl, safeRasterDataUrl } from './ui/safe-raster-data-url.ts';
import { createPreviewAttempts } from './preview-attempts.ts';
import { useKept } from './kept-state.ts';
import { cliDrafts, cliModels, cliSessions } from './project-drafts.ts';

const routeLabels: Record<CliGeneratedImage['routeUsed'], string> = {
  'codex-subscription': 'Codex suscripción',
  'user-api': 'API usuario',
};

function renderGeneratedImages(images: CliGeneratedImage[] | undefined, projectId: string, previews: Record<string, string>) {
  if (!images?.length) return null;
  return (
    <div className="codex-generated-images" data-testid="cli-generated-images" style={{ display: 'grid', gap: 10, marginTop: 10 }}>
      {images.map(img => {
        const previewUrl = safeRasterDataUrl(previews[`${projectId}:${img.assetId}:${img.sha256}`]);
        return (
          <figure key={`${img.assetId}-${img.sha256}`} className="acp-entry" style={{ margin: 0 }}>
            {previewUrl && (
              <img src={previewUrl} alt={`Imagen generada en ${img.relativePath}`}
                style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 6, display: 'block', marginBottom: 8 }} />
            )}
            <figcaption className="acp-note">
              <strong>{img.relativePath}</strong> · {img.format.toUpperCase()} ({img.width}×{img.height}) · <ModelLabel id={img.model}>{img.model}</ModelLabel> · {routeLabels[img.routeUsed]}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

const labels: Record<CliAgentStatus, string> = {
  running: 'En curso',
  cancelling: 'Cancelando',
  completed: 'Completada',
  cancelled: 'Cancelada',
  interrupted: 'Interrumpida',
  failed: 'No completada',
};

const emptyDraft = { file: '', prompt: '' };

const errorText = (error: unknown) => stripIpcErrorPrefix(error);

export function CliAgentProject({ project, provider, active }: {
  project: AcpProject;
  provider: CliAgentProvider;
  active: boolean;
}) {
  const api = window.arconte.cliAgent;
  const sendIntent = useDispatchIntent();
  const models = cliAgentModels[provider];
  const providerLabel = cliAgentProviderLabels[provider];
  const supervised = provider === 'gemini';
  const singleTurn = provider === 'opencode' || provider === 'kimi' || provider === 'deepseek';
  const [loaded, setLoaded] = useState<{ key: string; value: CliAgentSnapshot } | null>(null);
  const [selectedModels, setSelectedModels] = useKept(cliModels);
  const [drafts, setDrafts] = useKept(cliDrafts);
  const [submittedRuns, setSubmittedRuns] = useState<Record<string, SubmittedDraft<typeof emptyDraft>>>({});
  const [draftNotices, setDraftNotices] = useState<Record<string, string>>({});
  const [sessionPreference, setSessionPreference] = useKept(cliSessions);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  const [previewAttempts] = useState(() => createPreviewAttempts());
  const locked = useRef(false);
  const sequence = useRef(0);

  const key = `${project.id}:${provider}`;
  const continueSession = sessionPreference[key] ?? true;
  const viewedKey = useRef(key);
  viewedKey.current = key;

  const limit = limits[key] ?? cliAgentHistoryPageSize;
  const data = loaded?.key === key ? loaded.value : null;
  const draft = drafts[key] ?? emptyDraft;
  const draftNotice = draftNotices[key] ?? '';
  const model = models.some(item => item.id === selectedModels[key]) ? selectedModels[key]! : models[0]!.id;
  const current = data?.runs[0];
  const running = current?.status === 'running' || current?.status === 'cancelling';

  const refresh = useCallback(async () => {
    if (viewedKey.current !== key) return;
    const request = ++sequence.current;
    try {
      const value = await api.snapshot(project.id, provider, limit);
      if (request === sequence.current && viewedKey.current === key) {
        setLoaded({ key, value });
        setLoadFailed(false);
      }
    } catch (cause) {
      if (request === sequence.current && viewedKey.current === key) {
        setError(errorText(cause));
        setLoadFailed(true);
      }
    }
  }, [api, key, limit, project.id, provider]);

  useEffect(() => {
    if (!active) return;
    setError('');
    void refresh();
    return () => { sequence.current++; };
  }, [active, refresh]);

  useEffect(() => {
    if (!active || !data || !data.busy && !waitingForDispatch(data)) return;
    const timer = setTimeout(() => { void refresh(); }, 700);
    return () => clearTimeout(timer);
  }, [active, data, refresh]);

  useEffect(() => {
    const tracked = submittedRuns[key];
    if (!data || !tracked) return;
    const outcome = reconcileSubmittedDraft(data.runs, tracked, draft);
    if (outcome.status === 'pending') {
      if (outcome.runId && tracked.runId !== outcome.runId) {
        setSubmittedRuns(prev => prev[key] === tracked ? { ...prev, [key]: { ...tracked, runId: outcome.runId } } : prev);
      }
      return;
    }
    setSubmittedRuns(prev => {
      if (prev[key] !== tracked) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    if (outcome.clearDraft) {
      setDrafts(prev => prev[key] === tracked.draft ? { ...prev, [key]: emptyDraft } : prev);
    } else if (outcome.notice) {
      setDraftNotices(prev => ({ ...prev, [key]: outcome.notice! }));
    }
  }, [data, draft, key, submittedRuns]);

  useEffect(() => {
    if (!active || !data?.runs.length) return;
    const thumbApi = window.arconte?.visualStudio?.getAssetThumbnail;
    if (!thumbApi) return;
    const projectId = project.id;
    for (const run of data.runs) {
      for (const img of run.generatedImages ?? []) {
        const previewKey = `${projectId}:${img.assetId}:${img.sha256}`;
        if (imagePreviews[previewKey] || !previewAttempts.shouldRequest(previewKey)) continue;
        previewAttempts.start(previewKey);
        void thumbApi({ projectId, assetId: img.assetId, maxDimension: 480 })
          .then(res => {
            if (!isSafeRasterDataUrl(res.dataUrl)) {
              previewAttempts.fail(previewKey);
              return;
            }
            previewAttempts.succeed(previewKey);
            setImagePreviews(prev => (prev[previewKey] ? prev : { ...prev, [previewKey]: res.dataUrl }));
          })
          // Si falla la miniatura, la ruta y los metadatos siguen visibles; tras el tope no se vuelve a pedir.
          .catch(() => { previewAttempts.fail(previewKey); });
      }
    }
  }, [active, data, imagePreviews, previewAttempts, project.id]);

  function edit(change: Partial<typeof emptyDraft>) {
    setDraftNotices(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setDrafts(currentDrafts => ({ ...currentDrafts, [key]: { ...(currentDrafts[key] ?? emptyDraft), ...change } }));
  }

  async function act(operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError('');
    try {
      await operation();
      await refresh();
    } catch (cause) {
      if (viewedKey.current === key) setError(errorText(cause));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (supervised || !data?.available || data.busy || !draft.prompt.trim()) return;
    const submitted = draft;
    const previousRunId = current?.id ?? null;
    setDraftNotices(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    void act(async () => {
      const request = {
        projectId: project.id,
        provider,
        model,
        file: submitted.file,
        prompt: submitted.prompt,
        continueSession: provider === 'claude' && continueSession,
      };
      if (provider === 'claude') await sendIntent(request, api.run);
      else await api.run(request);
      setSubmittedRuns(prev => ({ ...prev, [key]: { draft: submitted, previousRunId } }));
    });
  }

  const symbolDescriptor = provider === 'claude'
    ? { id: model, name: 'Claude' }
    : { id: model, name: providerLabel };
  const badgeText = supervised
    ? 'Solo relevo supervisado'
    : singleTurn
      ? data?.available ? 'Consulta CLI de 1 turno · sin historial continuo' : 'CLI no localizado · consulta de 1 turno'
      : data?.available ? 'CLI localizado en este equipo' : 'CLI no localizado';

  return <section className="acp-panel codex-project" aria-labelledby="cli-agent-heading">
    <div className="acp-section-heading">
      <span className="agent-name">
        <ModelSymbol model={symbolDescriptor} />
        <h2 tabIndex={-1} id="cli-agent-heading">{providerLabel}</h2>
      </span>
      <span className="acp-badge">{badgeText}</span>
    </div>
    <p className="acp-note">
      {provider === 'claude'
        ? 'Escribe tu encargo para Claude Code. Revisa los permisos al autorizar el envío.'
        : supervised ? 'Para elegir Gemini, selecciona Antigravity en Agente y abre «Modelo y configuración». También puedes copiar el encargo a la aplicación externa.'
        : `Consulta CLI de un solo turno y solo lectura con ${providerLabel}, sin conversación continua ni memoria entre envíos. Revisa la instrucción y el archivo elegido antes de autorizar.`}
    </p>
    <p className="acp-project-path">{project.root}</p>
    {!data && !loadFailed && <p role="status">Comprobando cliente {providerLabel}…</p>}
    {provider === 'claude' && <DispatchReceipts snapshot={data} />}
    {data && !data.available && <p className="acp-warning">
      {provider === 'claude'
        ? 'Instala e inicia sesión en Claude Code CLI para ejecutar desde aquí.'
        : provider === 'gemini' ? 'Instala Antigravity CLI e inicia sesión para preparar consultas hacia Gemini.'
        : provider === 'opencode' ? 'Instala OpenCode CLI y configura tu proveedor antes de ejecutar.'
        : `Instala OpenCode CLI y configura tu acceso a ${providerLabel} antes de ejecutar.`}
    </p>}
    {error && <div className="acp-error" role="alert">
      <p>{error}</p>
      {loadFailed && <button type="button" className="button" onClick={() => { setError(''); void refresh(); }}>Volver a comprobar</button>}
    </div>}
    {draftNotice && <p className="acp-feedback" role="status">{draftNotice}</p>}

    {data && data.runs.length > 0 && <section className="codex-history" aria-labelledby="cli-history-heading">
      <div className="acp-section-heading">
        <h3 id="cli-history-heading">Historial con {providerLabel}</h3>
        <span className="acp-badge" role="status">{labels[current!.status]}</span>
      </div>
      {singleTurn && <p className="acp-note">Registro local de consultas independientes de un turno (sin historial continuo en el proveedor).</p>}
      <ProjectUsage totals={data.tokenTotals} />
      <ProjectMessages key={key}>
      {data.hasMore && <button type="button" className="button" onClick={() => setLimits(currentLimits => ({
        ...currentLimits, [key]: limit + cliAgentHistoryPageSize,
      }))}>Ver ejecuciones anteriores</button>}
      {data.runs.toReversed().map(run => (
        <article key={run.id} className="acp-entry">
          <div className="acp-entry acp-entry-user">
            <div className="acp-entry-heading"><strong>Tú</strong></div>
            <p className="codex-text">{run.prompt}</p>
          </div>
          <div className="acp-entry-heading">
            <strong><ModelLabel id={run.model}>{models.find(item => item.id === run.model)?.name ?? run.model}</ModelLabel>{run.file ? ` · ${run.file}` : ''}</strong>
            <span className="acp-badge">{labels[run.status]} · {new Date(run.startedAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</span>
          </div>
          {run.message && <p className="acp-note" role={run.status === 'failed' ? 'alert' : undefined}>{run.message}</p>}
          {run.output && (
            <div className="acp-message" style={{ marginTop: 10 }}>
              <AgentMarkdown text={run.output} outputs={[]} open={() => {}} disabled
                onReply={provider === 'claude' && run === current && !running && continueSession && data.activeSessionId && run.sessionId === data.activeSessionId
                  ? () => document.getElementById('cli-agent-prompt')?.focus() : undefined} />
            </div>
          )}
          {renderGeneratedImages(run.generatedImages, project.id, imagePreviews)}
          {run === current && !running && !draft.prompt.trim() && !draft.file.trim() && <div className="acp-actions" style={{ marginTop: 8 }}>
            <button type="button" className="button" onClick={() => {
              edit({ file: run.file, prompt: run.prompt });
              document.getElementById('cli-agent-prompt')?.focus();
            }}>Reutilizar instrucción</button>
          </div>}
        </article>
      ))}
      </ProjectMessages>
    </section>}
    <form onSubmit={submit} className="codex-form">
      <div className="acp-field">
        <label htmlFor="cli-agent-prompt">Instrucción para {providerLabel}</label>
        <textarea id="cli-agent-prompt" value={draft.prompt} onChange={event => edit({ prompt: event.target.value })}
          required readOnly={pending} rows={3} placeholder={provider === 'claude' && continueSession && data?.activeSessionId ? 'Continúa con este encargo…' : '¿Qué necesitas que haga el agente?'} maxLength={cliAgentLimits.prompt}
          aria-describedby={supervised ? undefined : 'cli-agent-prompt-help'}
          aria-keyshortcuts="Control+Enter Shift+Enter" onKeyDown={supervised ? undefined : event => composerKey(event, !pending && !!data?.available && !data.busy && !!draft.prompt.trim())} />
        {!supervised && <p id="cli-agent-prompt-help" className="acp-note">{composerKeys}. Si cancelas, conservas tu borrador.</p>}
      </div>
      <div className="acp-config-grid">
        <div className="acp-field">
          <label htmlFor="cli-agent-model">Modelo ({providerLabel})</label>
          <ModelPicker id="cli-agent-model" value={model} disabled={pending || running}
            onChange={event => setSelectedModels(currentModels => ({ ...currentModels, [key]: event.target.value }))}>
            {models.map(item => <ModelChoice key={item.id} value={item.id}>{item.name}</ModelChoice>)}
          </ModelPicker>
        </div>
        <div className="acp-field">
          <label htmlFor="cli-agent-file">Archivo del proyecto (opcional)</label>
          <div className="acp-folder-field">
            <input id="cli-agent-file" value={draft.file} placeholder="Archivo opcional" onChange={event => edit({ file: event.target.value })}
              readOnly={pending} maxLength={cliAgentLimits.path} autoComplete="off" spellCheck={false} aria-describedby="cli-agent-file-help" />
            <button type="button" className="button" disabled={pending}
              onClick={() => void act(async () => {
                const selected = await api.chooseFile(project.id);
                if (selected) edit({ file: selected });
              })}>Elegir archivo</button>
          </div>
          <p id="cli-agent-file-help" className="acp-note">
            Ruta relativa · Texto UTF-8 de hasta 64 KB.
          </p>
        </div>
      </div>

      {provider === 'claude' && <label className="org-check">
        <input type="checkbox" checked={continueSession} disabled={pending}
          onChange={event => { const enabled = event.target.checked; setSessionPreference(prev => ({ ...prev, [key]: enabled })); }} />
        <span>Continuar el hilo de conversación guardado en este proyecto{data?.activeSessionId ? ` (${data.activeSessionId.slice(0, 8)}…)` : ''}</span>
      </label>}

      <ProjectProgress agent={providerLabel} current={current} pending={pending} />
      <div className="acp-actions">
        {!supervised && <button type="submit" className="button primary" aria-keyshortcuts="Enter"
          disabled={pending || !data?.available || data.busy || !draft.prompt.trim()}>Ejecutar con {providerLabel}</button>}
        {running && <button className="button" type="button" disabled={pending || current.status === 'cancelling'}
          onClick={() => void act(() => api.cancel(project.id, current.id))}>Cancelar ejecución</button>}
      </div>
      {data?.busy && !running && <p className="acp-note">Hay otra ejecución CLI activa en este momento.</p>}
    </form>
    <SupervisedHandoff client={supervised ? 'Antigravity' : providerLabel} root={project.root} prompt={draft.prompt} file={draft.file} model={model} primary={supervised} />
  </section>;
}
