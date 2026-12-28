import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { codexHistoryPageSize, type CodexModelsCatalog } from '../../../../packages/contracts/src/codex-project.ts';
import { cliAgentHistoryPageSize } from '../../../../packages/contracts/src/cli-agent-project.ts';
import type { ModelEffort } from '../../../../packages/contracts/src/model-effort.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { chatKey, chats, writeChat } from './chat-drafts.ts';
import { waitingForDispatch } from './ui/dispatch-receipts.tsx';
import { createDispatchIntent } from './ui/use-dispatch-intent.ts';
import { emptyChat, nativeThread, reconcileChat, relevantRuns, type ChatDraft, type ChatClient, type Run, type Snapshot, type StudioTarget } from './chat-session-model.ts';

// An IPC response can be lost after Main accepts a request. Keep its retry identity
// in the same session and scope as the draft, including while another client is open.
const submissions = new Map<string, ReturnType<typeof createDispatchIntent>>();
// Las marcas identifican el origen del turno, nunca una mención dentro del texto.
const origins = new Map<string, StudioTarget['studio']>();
function rememberOrigin(projectId: string, client: ChatClient, id: string, product: StudioTarget['studio']) {
  const key = JSON.stringify([projectId, client, id]);
  origins.set(key, product);
  if (origins.size > 512) origins.delete(origins.keys().next().value!);
}

export function useChatChannel(projectId: string, client: ChatClient, active: boolean, studio?: StudioTarget, minimum = 0) {
  const key = chatKey({ projectId, studio }, client);
  const draft = useSyncExternalStore(chats.subscribe, () => chats.get()[key] ?? emptyChat);
  const update = useCallback((patch: Partial<ChatDraft>) => writeChat(key, patch), [key]);
  const [catalog, setCatalog] = useState<CodexModelsCatalog | null>(null);
  const [modelError, setModelError] = useState('');
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelRetry, setModelRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; limit: number; data?: Snapshot; error?: string }>();
  const [limits, setLimits] = useState<Record<string, number>>({});
  const page = client === 'codex' ? codexHistoryPageSize : cliAgentHistoryPageSize;
  const limit = Math.max(limits[key] ?? page, minimum);
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const refresh = () => setRevision(v => v + 1);
  useEffect(()=>{
    if (active && projectId && !studio) return window.arconte.systemBar?.onActivity?.(()=>setRevision(v=>v+1));
  },[active,projectId,!!studio]);
  const source = loaded?.key === key && loaded.limit >= minimum ? loaded : null;
  const data = source?.data ?? null;
  const runs = relevantRuns(data, projectId, client);
  const selected = runs.find(run => run.id === draft.history);
  const thread = studio ? null : nativeThread(selected);
  // Al volver a abrir ARCONTE, la conversación elegida puede quedar fuera de la primera página.
  const searching = !studio && !!draft.history && !!data?.hasMore && !selected && limit < page * 8;
  useEffect(() => {
    if (active && searching && source?.limit === limit) setLimits(old => ({ ...old, [key]: limit + page }));
  }, [active, searching, source?.limit, limit, key, page]);
  const { codex, cliAgent } = window.arconte;

  useEffect(() => {
    if (!active || !projectId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checks = 0;
    async function read() {
      try {
        const snapshot = await (client === 'codex' ? codex.snapshot(projectId, limit) : cliAgent.snapshot(projectId, client, limit));
        if (!live) return;
        const list = relevantRuns(snapshot, projectId, client);
        setLoaded({ key, limit, data: snapshot });
        const awaiting = !!draft.pending && !snapshot.busy && !waitingForDispatch(snapshot);
        if (draft.pending) {
          const tracked = draft.pending;
          const current = chats.get()[key];
          if (current?.pending === tracked) {
            const next = reconcileChat(current, list);
            if (next !== current) {
              if (studio && !tracked.harnessRunId) {
                const added = Object.keys(next.messages).find(id => !Object.hasOwn(current.messages, id));
                if (added) rememberOrigin(projectId, client, added, studio.studio);
              }
              update(next);
            }
            else if (awaiting && tracked.stamp && snapshot.hasMore && limit < page * 8) {
              setLimits(old => ({ ...old, [key]: limit + page }));
              return;
            } else if (awaiting && checks >= 10) update({ pending: undefined,
              error: 'El cliente aún no confirma el envío. Revisa su historial antes de volver a enviarlo.' });
          }
        }
        if (snapshot.busy || waitingForDispatch(snapshot) || (awaiting && ++checks < 11)) timer = setTimeout(read, 700);
      } catch (error) {
        if (live) setLoaded({ key, limit, error: stripIpcErrorPrefix(error, 'No se pudo comprobar el cliente.') });
      }
    }
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [active, client, codex, cliAgent, key, projectId, limit, revision, draft.pending, page, update]);

  useEffect(() => {
    if (!active || client !== 'codex' || !data?.available || !codex.listModels) return;
    let live = true;
    setLoadingModels(true);
    setModelError('');
    void codex.listModels().then(result => {
      if (live) { setCatalog(result); setModelError(result.catalogError || ''); }
    }).catch(error => {
      if (live) { setCatalog(null); setModelError(stripIpcErrorPrefix(error, 'No se pudieron obtener los modelos.')); }
    }).finally(() => { if (live) setLoadingModels(false); });
    return () => { live = false; };
  }, [active, client, codex, data?.available, modelRetry]);

  async function act(operation: () => Promise<void>) {
    if (!active || !projectId || lock.current) return;
    lock.current = true;
    setWorking(true);
    update({ error: '', notice: '' });
    try { await operation(); }
    catch (cause) { update({ error: stripIpcErrorPrefix(cause, 'No se completó la operación. Revisa el cliente y vuelve a intentarlo.') }); }
    finally { lock.current = false; setWorking(false); refresh(); }
  }
  const canSend = Boolean(active && data?.available && !working && !draft.pending && !data.busy &&
    !waitingForDispatch(data) && (studio || !draft.history || selected) && !studio?.busy);
  const send = (body: string, model: string, effort?: ModelEffort) => {
    if (!canSend || !body || !draft.prompt.trim()) return;
    const file = studio ? '' : draft.file;
    const request = { projectId, prompt: body, file,
      ...(effort && (client === 'codex' || client === 'claude') ? { effort } : {}) };
    let harnessRunId: string | undefined;
    void act(async () => {
      const dispatch = submissions.get(key) ?? createDispatchIntent();
      submissions.set(key, dispatch);
      if (client === 'codex') {
        await dispatch({ ...request, ...(model ? { model } : {}), sandboxMode: 'read-only' as const,
          ephemeral: !(thread || (draft.save && !studio)), ...(thread ? { resumeThreadId: thread } : {}) }, input => {
            harnessRunId = 'desktop:' + input.dispatchId;
            return codex.run(input);
          });
      } else if (client === 'claude') {
        await dispatch({ ...request, provider: client, model, readOnly: true, textOnly: true as const,
          continueSession: !!thread, ...(thread ? { sessionId: thread } : {}) }, input => {
            harnessRunId = 'desktop:' + input.dispatchId;
            return cliAgent.run(input);
          });
      } else {
        await cliAgent.run({ ...request, provider: client, model, readOnly: true, continueSession: false });
      }
      if (studio && harnessRunId) rememberOrigin(projectId, client, harnessRunId, studio.studio);
      update({ pending: { harnessRunId, prior: runs.map(run => run.id), body, file, typed: draft.prompt, stamp: studio?.stamp } });
    });
  };
  const origin = (run: Run) => studio?.studio ??
    origins.get(JSON.stringify([run.projectId, client, run.harnessRunId || run.id]));
  return { draft, update, data, runs, selected, searching, thread, working, canSend, send, act, refresh, catalog, modelError, origin,
    loadingModels: client === 'codex' && loadingModels && !!data?.available, retryModels: () => setModelRetry(v => v + 1),
    error: source?.error, loadMore: () => setLimits(old => ({ ...old, [key]: limit + page })),
    attach: () => void act(async () => {
      const file = await (client === 'codex' ? codex : cliAgent).chooseFile(projectId);
      if (file) update({ file });
    }),
    cancel: (id: string) => void act(() => (client === 'codex' ? codex : cliAgent).cancel(projectId, id)),
  };
}
