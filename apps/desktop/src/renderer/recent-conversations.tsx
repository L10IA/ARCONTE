import { useEffect, useState } from 'react';
import { ActionIcon } from './ui/icons.tsx';
import { Signal } from './ui/signal.tsx';

export interface RecentConversation {
  id: string; title: string; updatedAt: string; working: boolean; projectId: string;
  /** Con carpeta y agentes, o solo texto. */
  kind: 'live' | 'text';
}

/** Lo último que se habló, en cualquier proyecto y también sin él. */
export function useRecentConversations(watch: unknown) {
  const [list, setList] = useState<RecentConversation[]>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      // Una lista que no se pueda leer no esconde la otra: cada chat ya explica su propio fallo.
      const [team, text, directory] = await Promise.all([
        window.arconte.liveChat.recent().catch(() => []), window.arconte.chatInbox.list().catch(() => []), window.arconte.acp.directory().catch(() => undefined)]);
      if (!alive) return;
      if (directory) setNames(new Map(directory.projects.map(({ id, name }) => [id, name])));
      const known = directory && new Set(directory.projects.map(({ id }) => id));
      setList([
        ...team.map(({ id, title, updatedAt, working, projectId }): RecentConversation => ({ id, title, updatedAt, working, projectId, kind: 'live' })),
        ...text.map(({ id, title, updatedAt, turns, projectId }): RecentConversation => ({ id, title, updatedAt, working: turns.some(turn => turn.status === 'running'), projectId: projectId ?? '', kind: 'text' })),
      ].filter(({ projectId }) => !projectId || !known || known.has(projectId)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    };
    void load();
    const off = window.arconte.liveChat.onChange(() => { timer ??= setTimeout(() => { timer = undefined; void load(); }, 2000); });
    return () => { alive = false; clearTimeout(timer); off(); };
  }, [watch]);
  return { list, names };
}

export function RecentConversations({ watch, open }: { watch: unknown; open: (conversation: RecentConversation) => void }) {
  const { list, names } = useRecentConversations(watch);
  if (!list.length) return null;
  return <nav aria-labelledby="conversations-title" data-testid="sidebar-conversations">
    <p id="conversations-title" className="sidebar-history-title">Conversaciones</p>
    <ul>{list.slice(0, 12).map(item => <li key={item.kind + item.id}>
      <button type="button" className="rail-button history-task" title={item.title} onClick={() => open(item)}>
        {item.working ? <Signal state="working" /> : <ActionIcon name={item.kind === 'live' ? 'team' : 'chat'} />}
        <span>{item.title || 'Sin mensajes todavía'}<small>{names.get(item.projectId) ?? 'Sin proyecto'}</small></span>
      </button></li>)}</ul>
  </nav>;
}
