import { useEffect, useState } from 'react';
import type { AcpProjectEntry, AcpTaskEntry } from '../../../../packages/contracts/src/acp-workspace.ts';
import type { InboxThread } from '../../../../packages/contracts/src/chat-inbox.ts';
import type { LiveSummary } from '../../../../packages/contracts/src/live-chat.ts';
import { clients, nativeThread, relevantRuns, type ChatClient, type Run } from './chat-session-model.ts';
import { LocalDialog } from './chat-requests.tsx';
import { ActionIcon } from './ui/icons.tsx';
import { ModelLabel, ModelSymbol } from './ui/model-identity.tsx';
import type { ChatDestination } from './direct-chat.tsx';

const date = new Intl.DateTimeFormat('es-MX', {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
function when(time: string) { const value = new Date(time); return isNaN(+value) ? '' : date.format(value); }

export function RecentChats({ rows, projects, open }: {
  rows: InboxThread[]; projects: AcpProjectEntry[]; open: (row: InboxThread) => void;
}) {
  return <div className="ci-entries">{rows.map(row => {
    const last = row.turns.at(-1);
    const label = row.projectId ? projects.find(p => p.id === row.projectId)?.name ?? 'Proyecto no disponible' : 'Sin proyecto';
    return <button type="button" key={row.id} onClick={() => open(row)}>
      {row.favorite?<span aria-label="Favorito" className="ci-favorite">★</span>:<ActionIcon name="chat" />}<span><strong>{row.title}</strong>
      <small>{label}{last && <> · {last.localHelp ? 'ARCONTE' : <ModelLabel id={last.model || last.client}>{clients[last.client]}</ModelLabel>}</>}</small></span>
      <time dateTime={row.updatedAt}>{when(row.updatedAt)}</time>
    </button>;
  })}</div>;
}

export function ChatLibrary({ rows, projects, tasks, labels, current, open, jump, close, drafts, resume }: {
  drafts: Record<string,{text:string;projectId?:string}>; resume:(id:string,projectId?:string)=>void;
  rows: InboxThread[]; projects: AcpProjectEntry[]; tasks: AcpTaskEntry[]; labels: Map<string,string>;
  current?: string; open: (row: InboxThread) => void; jump: (value: ChatDestination) => void; close: () => void;
}) {
  const [filter,setFilter] = useState('');
  const [order,setOrder] = useState<'recent'|'stars'|'project'>('recent');
  const [projectId,setProjectId] = useState(current || (projects.length === 1 ? projects[0]!.id : ''));
  const [limit,setLimit] = useState(24);
  const [teams,setTeams] = useState<{projectId:string; rows:LiveSummary[]}>();
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    window.arconte.liveChat.list(projectId).then(rows => { if (live) setTeams({projectId,rows:rows.filter(row => !row.damaged)}); }, () => {});
    return () => { live = false; };
  },[projectId]);
  const [loaded,setLoaded] = useState<{projectId:string; runs: {client:ChatClient;run:Run}[]; more:boolean; failed:boolean}>();
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    const entries = Object.keys(clients) as ChatClient[];
    void Promise.allSettled(entries.map(async client => {
      const snapshot = client === 'codex' ? await window.arconte.codex.snapshot(projectId, limit)
        : await window.arconte.cliAgent.snapshot(projectId, client, limit);
      const runs = relevantRuns(snapshot,projectId,client);
      return {more:snapshot.hasMore, rows:runs.map(run => ({client,run}))};
    })).then(results => {
      if (!live) return;
      const groups = results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
      setLoaded({projectId, runs:groups.flatMap(g => g.rows).sort((a,b) => b.run.startedAt.localeCompare(a.run.startedAt)),
        more:groups.some(g => g.more),failed:groups.length < entries.length});
    });
    return () => { live = false; };
  },[projectId,limit]);
  const found = (s:string) => s.toLowerCase().includes(filter.trim().toLowerCase());
  const matches = rows.filter(row => (order!=='stars'||row.favorite) && (found(row.title) ||
    found(drafts[row.id]?.text??'') || found(labels.get(row.projectId??'')??'') || row.turns.some(turn => found(turn.text) || found(turn.output))))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const groups=new Map<string|null,InboxThread[]>();
  if(order==='project') for(const row of matches) {
    const group=groups.get(row.projectId)??[];
    group.push(row);
    groups.set(row.projectId,group);
  }
  const pending=Object.entries(drafts).filter(([id,draft])=>draft.text.trim() && found(draft.text) &&
    !rows.some(row=>row.id===id) && (!draft.projectId||labels.has(draft.projectId)));
  const saved = loaded?.projectId === projectId ? loaded : null;
  const seen=new Set<string>();
  const runs = saved?.runs.filter(({client,run}) => {
    if (!found(run.prompt) && !found(run.output)) return false;
    const thread=nativeThread(run);
    if (!thread) return true;
    const key=JSON.stringify([client,thread]);
    if(seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const acp = tasks.filter(t => t.projectId === projectId && found(t.title));
  const team = teams?.projectId === projectId ? teams.rows.filter(row => found(row.title)) : [];
  return <LocalDialog title="Historial de conversaciones" close={close}>
    <input type="search" data-initial-focus aria-label="Buscar en conversaciones" value={filter} placeholder="Buscar una conversación…"
      onChange={e => setFilter(e.target.value)} />
    <div className="ci-line" role="group" aria-label="Mostrar conversaciones">
      {(['recent','stars','project'] as const).map(key=><button key={key} type="button" className="button"
        aria-pressed={order===key} onClick={()=>setOrder(key)}>
        {{recent:'Recientes',stars:'Favoritos',project:'Por proyecto'}[key]}</button>)}
    </div>
    {order==='recent' && !!pending.length && <><h3>Borradores sin enviar</h3><div className="ci-entries">
      {pending.map(([id,draft])=><button key={id} type="button" onClick={()=>resume(id,draft.projectId)}>
        <ActionIcon name="chat"/><span><strong>{draft.text}</strong><small>{labels.get(draft.projectId??'')||'Sin proyecto'}</small></span>
      </button>)}
    </div></>}
    {order==='project' ? Array.from(groups,([id,items])=><section key={id??''}>
      <h3>{id?labels.get(id)??'Proyecto no disponible':'Sin proyecto'}</h3>
      <RecentChats rows={items} open={open} projects={projects}/>
    </section>) : <><h3>{order==='stars'?'Chats favoritos':'Chats guardados en ARCONTE'}</h3>
      <RecentChats rows={matches} open={open} projects={projects} /></>}
    {!matches.length && <p>{filter.trim() ? 'Sin coincidencias.' : order==='stars'?'Para guardar un chat local, ábrelo y pulsa ☆ Favorito.':'Aquí aparecerán tus chats nuevos, incluso los que empieces sin proyecto.'}</p>}
    {!!projects.length && order!=='stars' && <><h3>Conversaciones de los agentes</h3>
      <select aria-label="Historial por proyecto" value={projectId} onChange={e => {setProjectId(e.target.value);setLimit(24);}}>
        <option value="">Elige un proyecto…</option>
        {projects.map(row => <option key={row.id} value={row.id}>{labels.get(row.id)}</option>)}
      </select>
      {projectId && !saved && <p role="status">Buscando en el historial local…</p>}
      {saved?.failed && <p role="alert">No se pudo leer el historial de algún cliente.</p>}
      {saved && !acp.length && !runs?.length && !team.length && <p>No hay conversaciones que coincidan en este proyecto.</p>}
      <div className="ci-entries">
        {team.map(row => <button type="button" key={row.id} onClick={() => jump({projectId,client:'codex',mode:'live',conversationId:row.id})}>
          <ActionIcon name="team" /><span><strong>{row.title || 'Sin mensajes todavía'}</strong><small>{'En equipo · ' + row.agents.join(', ')}</small></span><time dateTime={row.updatedAt}>{when(row.updatedAt)}</time></button>)}
        {runs?.map(({client,run}) => <button type="button" key={client+run.id}
          onClick={() => jump({projectId,client,runId:run.id,limit})}>
          <ModelSymbol model={{id:run.model || client, name:clients[client]}} /><span><strong>{run.prompt}</strong><small>{clients[client]} · {nativeThread(run) ? 'Hilo' : 'Consulta'}</small></span>
          <time dateTime={run.startedAt}>{when(run.startedAt)}</time></button>)}
        {acp.map(row => <button type="button" key={row.id} onClick={() => jump({projectId,client:'antigravity',taskId:row.id})}>
          <ModelSymbol model={{id:'antigravity',name:'Antigravity'}} /><span><strong>{row.title}</strong><small>Antigravity</small></span><time dateTime={row.createdAt}>{when(row.createdAt)}</time></button>)}
      </div>
      {saved?.more && <button type="button" className="button" onClick={() => setLimit(n => n+24)}>Buscar en mensajes anteriores</button>}
    </>}
  </LocalDialog>;
}
