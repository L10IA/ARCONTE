import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import type { SideChatInspectSelectionResult, SideChatThread } from '../../../../packages/contracts/src/side-chat.ts';
import { errorText, usePanelFeedback } from './governance/panel-feedback.ts';
import { sideDrafts, sideProject } from './project-drafts.ts';

function formatClock(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function SideChatPanel({
  active,
  onTaskPromoted,
}: {
  active: boolean;
  onTaskPromoted?: () => void;
}) {
  const api = window.arconte.sideChat;
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const [projectId, setProjectId] = useState('');
  const selectedProjectIdRef = useRef(projectId);
  selectedProjectIdRef.current = projectId;

  const [threads, setThreads] = useState<SideChatThread[]>([]);
  // getSnapshot devuelve los hilos en orden de actualización. Nunca usar el de otro proyecto.
  const activeThread = threads.find(t => t.projectId === projectId);
  const lastMessage = activeThread?.messages.at(-1);
  const [filePath, setFilePath] = useState('');
  const [startLineText, setStartLineText] = useState('');
  const [endLineText, setEndLineText] = useState('');
  const [pinned, setPinned] = useState<SideChatInspectSelectionResult | null>(null);
  const [question, setQuestion] = useState('');
  const [checkedThreadId, setCheckedThreadId] = useState('');

  const [promoteTitle, setPromoteTitle] = useState('');
  const [confirmedMessageId, setConfirmedMessageId] = useState('');
  const confirmPromote = !!lastMessage && confirmedMessageId === lastMessage.id;
  const [promotedTaskId, setPromotedTaskId] = useState('');

  const resetPromotion = useCallback(() => {
    setConfirmedMessageId('');
    setPromotedTaskId('');
    setPromoteTitle('');
  }, []);

  const invalidateSelection = useCallback(() => {
    setPinned(null);
    setNotice('');
    setError('');
    resetPromotion();
  }, [resetPromotion, setNotice, setError]);

  const selectProject = useCallback((id: string) => {
    const draft = sideDrafts.get()[id];
    setProjectId(id);
    setFilePath(draft?.file ?? '');
    setStartLineText(draft?.start ?? '');
    setEndLineText(draft?.end ?? '');
    setQuestion(draft?.question ?? '');
    invalidateSelection();
    setCheckedThreadId('');
  }, [invalidateSelection]);

  useEffect(() => {
    if (!projectId) return;
    sideDrafts.set(all => ({ ...all, [projectId]: { file: filePath, start: startLineText, end: endLineText, question } }));
    sideProject.set({ last: projectId });
  }, [projectId, filePath, startLineText, endLineText, question]);

  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setCheckedThreadId('');
    setConfirmedMessageId('');
    setNotice('');
    setError('');
    void Promise.all([window.arconte.arconteHub.getSnapshot(), api.getSnapshot()]).then(([hub, chat]) => {
      if (cancelled) return;
      setProjects(hub.knownProjects);
      setThreads(chat.threads);
      const current = selectedProjectIdRef.current;
      if (!hub.knownProjects.some(p => p.id === current)) {
        const last = hub.knownProjects.find(p => p.id === sideProject.get().last);
        selectProject((last ?? hub.knownProjects[0])?.id ?? '');
      }
    }).catch(err => {
      if (cancelled) return;
      setProjects([]);
      setThreads([]);
      selectProject('');
      setError(errorText(err));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [active, api, retry, selectProject, setError, setNotice]);

  const handlePinSelection = (event: FormEvent) => {
    event.preventDefault();
    if (!projectId.trim()) {
      setError('Selecciona un proyecto registrado antes de fijar código.');
      return;
    }
    const startLine = Number.parseInt(startLineText, 10);
    const endLine = Number.parseInt(endLineText, 10);
    invalidateSelection();
    void runAction(async () => {
      const inspected = await api.inspectSelection({
        projectId: projectId.trim(),
        filePath: filePath.trim(),
        ...(Number.isInteger(startLine) ? { startLine } : {}),
        ...(Number.isInteger(endLine) ? { endLine } : {}),
      });
      setPinned(inspected);
      setStartLineText(String(inspected.startLine));
      setEndLineText(String(inspected.endLine));
      setNotice(`Selección fijada (${inspected.filePath} · ${inspected.startLine}-${inspected.endLine}).`);
    });
  };

  const handleSendQuestion = (event: FormEvent) => {
    event.preventDefault();
    if (!pinned || pinned.projectId !== projectId) {
      setError('Fija el fragmento del archivo que quieres consultar.');
      return;
    }
    const q = question.trim();
    if (!q) {
      setError('Escribe una pregunta para consultar en solo lectura.');
      return;
    }
    void runAction(async () => {
      resetPromotion();
      const result = await api.querySelection({
        ...(activeThread && activeThread.projectId === pinned.projectId
          ? { threadId: activeThread.id }
          : {}),
        selection: {
          projectId: pinned.projectId,
          filePath: pinned.filePath,
          startLine: pinned.startLine,
          endLine: pinned.endLine,
          selectedText: pinned.selectedText,
          versionSha256: pinned.versionSha256,
        },
        question: q,
      }).catch(err => {
        setPinned(null);
        setCheckedThreadId('');
        throw new Error(`${errorText(err)} Revisa el archivo y vuelve a fijar la selección. Conservamos tu pregunta.`);
      });
      setThreads(cur => [result.thread, ...cur.filter(t => t.id !== result.thread.id)]);
      setQuestion('');
      setCheckedThreadId(result.thread.id);
      setPromoteTitle(`Revisar ${pinned.filePath}:${pinned.startLine}-${pinned.endLine}`.slice(0, 180));
    }, 'Consulta guardada con la versión del archivo que revisaste.');
  };

  const handleCheckFreshness = () => {
    if (!activeThread) return;
    void runAction(async () => {
      const res = await api.checkSelectionFreshness(activeThread.id);
      setCheckedThreadId(res.threadId);
      if (res.stale) {
        setConfirmedMessageId('');
        if (pinned?.filePath === activeThread.latestSelection.filePath && pinned.versionSha256 === res.previousSha256) {
          setPinned(null);
        }
      }
      setThreads(cur =>
        cur.map(t => (t.id === activeThread.id ? { ...t, stale: res.stale, staleReason: res.reason } : t)),
      );
      setNotice(
        res.stale
          ? 'El archivo cambió o ya no está disponible. Vuelve a fijar el fragmento para consultarlo.'
          : 'La versión de la última consulta coincide con el archivo actual.',
      );
    });
  };

  const handlePromote = (event: FormEvent) => {
    event.preventDefault();
    if (!activeThread || !lastMessage) return;
    if (!confirmPromote) {
      setError('Confirma que quieres crear una tarea con la última consulta.');
      return;
    }
    void runAction(async () => {
      const defaultTitle = `Seguimiento de ${activeThread.latestSelection.filePath}`.slice(0, 180);
      const res = await api.promoteToTask({
        threadId: activeThread.id,
        messageId: lastMessage.id,
        title: (promoteTitle.trim() || defaultTitle).slice(0, 180),
        confirmPromote: true,
      });
      setPromotedTaskId(res.taskId);
      setConfirmedMessageId('');
      setNotice(`Tarea creada a partir de ${res.selection.filePath}:${res.selection.startLine}–${res.selection.endLine}.`);
      setThreads(cur =>
        cur.map(t =>
          t.id === activeThread.id
            ? { ...t, promotedTaskIds: [...t.promotedTaskIds, res.taskId] }
            : t,
        ),
      );
      onTaskPromoted?.();
    });
  };

  const header = (
    <>
      <div className="side-chat-header">
        <h2 id="side-chat-heading">Chat lateral</h2>
        <span className="side-chat-badge is-readonly" data-testid="side-chat-readonly-badge">
          Solo lectura · Sin cambios en tus archivos
        </span>
      </div>

      {error && (
        <p role="alert" className="status-banner is-error side-chat-banner">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="status-banner is-success side-chat-banner" data-testid="side-chat-notice">
          {notice}
        </p>
      )}

    </>
  );
  if (!active || loading || !projects.length) {
    return (
      <section className="side-chat-panel" aria-labelledby="side-chat-heading" data-testid="side-chat-panel">
        {header}
        {(!active || loading) && <p role="status" className="meta">Cargando proyectos…</p>}
        {active && !loading && (error
          ? <button type="button" className="button" onClick={() => setRetry(n => n + 1)}>Volver a cargar proyectos</button>
          : <p className="meta">Abre Proyectos y guarda una carpeta para consultar sus archivos aquí.</p>)}
      </section>
    );
  }

  return (
    <section className="side-chat-panel" aria-labelledby="side-chat-heading" data-testid="side-chat-panel">
      {header}
      <form className="side-chat-card" onSubmit={handlePinSelection}>
        <label className="side-chat-label" htmlFor="side-chat-project">
          Proyecto
        </label>
        <select
          id="side-chat-project"
          data-testid="side-chat-project-select"
          value={projectId}
          disabled={busy}
          onChange={e => selectProject(e.target.value)}
        >
          {projects.map(p => <option key={p.id} value={p.id}>
            {p.name}{projects.some(other => other.id !== p.id && other.name === p.name) ? ` · ${p.root || p.id}` : ''}
          </option>)}
        </select>

        <label className="side-chat-label" htmlFor="side-chat-file">
          Ruta dentro del proyecto
        </label>
        <input
          id="side-chat-file"
          data-testid="side-chat-file-input"
          type="text"
          value={filePath}
          disabled={busy}
          placeholder="src/archivo.ts"
          onChange={e => { setFilePath(e.target.value); invalidateSelection(); }}
        />

        <div className="side-chat-lines-row">
          <div>
            <label className="side-chat-label" htmlFor="side-chat-start">
              Línea inicial
            </label>
            <input
              id="side-chat-start"
              data-testid="side-chat-start-input"
              type="number"
              min={1}
              value={startLineText}
              disabled={busy}
              onChange={e => { setStartLineText(e.target.value); invalidateSelection(); }}
            />
          </div>
          <div>
            <label className="side-chat-label" htmlFor="side-chat-end">
              Línea final
            </label>
            <input
              id="side-chat-end"
              data-testid="side-chat-end-input"
              type="number"
              min={1}
              value={endLineText}
              disabled={busy}
              onChange={e => { setEndLineText(e.target.value); invalidateSelection(); }}
            />
          </div>
        </div>

        <p className="meta">Deja ambas líneas en blanco para ver las primeras 20.</p>
        <button
          type="submit"
          className="button side-chat-btn-full"
          data-testid="side-chat-pin-btn"
          disabled={busy || !projectId || !filePath.trim()}
        >
          Fijar selección
        </button>
      </form>

      {pinned && (
        <div className="side-chat-card" data-testid="side-chat-pinned-box">
          <div className="side-chat-meta-row">
            <strong>
              {pinned.filePath}:{pinned.startLine}-{pinned.endLine}
            </strong>
            <code className="side-chat-sha" data-testid="side-chat-sha">
              sha256:{pinned.versionSha256.slice(0, 12)}
            </code>
          </div>
          <pre className="side-chat-code" tabIndex={0} role="region" aria-label="Fragmento seleccionado">{pinned.selectedText}</pre>
        </div>
      )}

      <form className="side-chat-card" onSubmit={handleSendQuestion}>
        <label className="side-chat-label" htmlFor="side-chat-question">
          Consulta sobre la selección
        </label>
        <textarea
          id="side-chat-question"
          data-testid="side-chat-question-input"
          rows={3}
          value={question}
          disabled={busy}
          maxLength={8000}
          placeholder="¿Qué quieres revisar en este fragmento?"
          aria-describedby="side-chat-help"
          onChange={e => setQuestion(e.target.value)}
        />
        <p className="meta" id="side-chat-help">
          {pinned ? 'La consulta queda en este proyecto. No se envía a un agente.' : 'Fija una selección para guardar tu consulta.'}
        </p>
        <button
          type="submit"
          className="button primary side-chat-btn-full"
          data-testid="side-chat-send-btn"
          disabled={busy || !pinned || !question.trim()}
        >
          Guardar consulta
        </button>
      </form>

      {activeThread && (
        <div className="side-chat-card" data-testid="side-chat-thread">
          <div className="side-chat-meta-row">
            <strong>Conversación ({activeThread.messages.length})</strong>
            <span
              className={`side-chat-badge ${activeThread.stale ? 'is-stale' : checkedThreadId === activeThread.id ? 'is-fresh' : 'is-readonly'}`}
              data-testid="side-chat-freshness-badge"
            >
              {activeThread.stale ? 'Versión anterior' : checkedThreadId === activeThread.id ? 'Verificada' : 'Sin verificar'}
            </span>
          </div>
          {activeThread.staleReason && <p className="meta">{activeThread.staleReason}</p>}
          <button
            type="button"
            className="button side-chat-btn-full"
            data-testid="side-chat-freshness-btn"
            disabled={busy}
            onClick={handleCheckFreshness}
          >
            Comparar con el archivo actual
          </button>

          <ul className="side-chat-messages" aria-label="Mensajes del chat lateral" tabIndex={0}>
            {activeThread.messages.map(msg => (
              <li key={msg.id} className={`side-chat-msg is-${msg.role}`}>
                <div className="side-chat-msg-head">
                  <strong>{msg.role === 'user' ? 'Tú' : 'ARCONTE'}</strong>
                  <span>{formatClock(msg.createdAt)}</span>
                </div>
                <p>{msg.content}</p>
                <small className="side-chat-provenance">
                  {msg.provenance.filePath}:L{msg.provenance.startLine}-{msg.provenance.endLine} · sha:
                  {msg.provenance.versionSha256.slice(0, 8)} · Solo lectura
                </small>
              </li>
            ))}
          </ul>

          <form className="side-chat-promote" onSubmit={handlePromote}>
            <label className="side-chat-label" htmlFor="side-chat-promote-title">
              Título de la tarea local
            </label>
            <input
              id="side-chat-promote-title"
              data-testid="side-chat-promote-title"
              type="text"
              maxLength={180}
              value={promoteTitle}
              disabled={busy}
              placeholder="Título de la tarea…"
              onChange={e => { setPromoteTitle(e.target.value); setConfirmedMessageId(''); }}
            />
            <label className="side-chat-check">
              <input
                type="checkbox"
                data-testid="side-chat-promote-confirm"
                checked={confirmPromote}
                disabled={busy || !lastMessage}
                onChange={e => setConfirmedMessageId(e.target.checked && lastMessage ? lastMessage.id : '')}
              />
              <span>Crear una tarea con la última consulta de {activeThread.latestSelection.filePath}
                {' '}(líneas {activeThread.latestSelection.startLine}–{activeThread.latestSelection.endLine})
                {activeThread.stale && <strong> con la versión anterior</strong>}</span>
            </label>
            <button
              type="submit"
              className="button side-chat-btn-full"
              data-testid="side-chat-promote-btn"
              disabled={busy || !confirmPromote}
            >
              Crear tarea local
            </button>
            {promotedTaskId && (
              <details className="meta" data-testid="side-chat-promoted-id">
                <summary>Identificador de la tarea creada</summary><code>{promotedTaskId}</code>
              </details>
            )}
          </form>
        </div>
      )}
    </section>
  );
}
