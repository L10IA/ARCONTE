import { useEffect, useRef, useState } from 'react';
import type { ChatWorkApi, ChatWorkSnapshot } from '../../../../packages/contracts/src/chat-work.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';

export function inProgress(item: ChatWorkSnapshot) {
  return !['failed', 'cancelled', 'done'].includes(item.status);
}

type Feed = { snapshot: ChatWorkSnapshot | null; checked: boolean; error?: string };
type Call = (api: ChatWorkApi) => Promise<ChatWorkSnapshot>;

// Mounted by project + root. Keep a single in-flight read, discard any older read
// when a mutation takes priority, and never replay a write on a missing receipt.
export function useChatWork(projectId: string, active: boolean) {
  const [feed, setFeed] = useState<Feed>({ snapshot: null, checked: false });
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState('');
  const pending = useRef(false);
  const reader = useRef(false);
  const generation = useRef(0);
  const live = useRef(active);
  live.current = active;
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    if (!active || !projectId) {
      setFeed(old => ({ ...old, checked: false }));
      return;
    }
    let stopped = false;
    const epoch = generation.current;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (stopped || generation.current !== epoch) return;
      if (pending.current || reader.current) {
        timer = setTimeout(poll, 200);
        return;
      }
      reader.current = true;
      const stamp = generation.current;
      try {
        const snapshot = await window.arconte.chatWork.snapshot(projectId);
        if (stopped || !live.current || generation.current !== stamp) return;
        if (snapshot && snapshot.projectId !== projectId) throw new Error('El encargo corresponde a otro proyecto.');
        setFeed({ snapshot, checked: true });
        if (snapshot && inProgress(snapshot) && snapshot.status !== 'ready') timer = setTimeout(poll, 600);
      } catch {
        if (!stopped && live.current && generation.current === stamp) {
          setFeed(old => ({ ...old, checked: false, error: 'Estado no disponible. Consulta el estado antes de continuar. No se repetirá ninguna solicitud.' }));
        }
      } finally { reader.current = false; }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [active, projectId, revision]);

  async function act(label: string, id: string | null, call: Call) {
    if (pending.current || !live.current || !feed.checked || !projectId || (id && id !== feed.snapshot?.id)) return;
    pending.current = true;
    generation.current++;
    setBusy(label);
    try {
      const snapshot = await call(window.arconte.chatWork);
      if (!snapshot || snapshot.projectId !== projectId || (id && snapshot.id !== id)) throw new Error('No se pudo confirmar el encargo.');
      if (live.current) setFeed({ snapshot, checked: true });
      refresh();
      return snapshot;
    } catch (error) {
      setFeed(old => ({ ...old, checked: false, error: stripIpcErrorPrefix(error, 'Falta la confirmación de la operación.') +
        ' Consulta el estado antes de volver a intentarlo.' }));
    } finally {
      pending.current = false;
      setBusy('');
    }
  }
  return { ...feed, act, busy, refresh, locked: !!busy || !feed.checked || !active };
}
