import { ModelSymbol } from './ui/model-identity.tsx';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { AcpProjectEntry, AcpTaskEntry } from '../../../../packages/contracts/src/acp-workspace.ts';
import type { InboxThread } from '../../../../packages/contracts/src/chat-inbox.ts';
import type { CodexModelsCatalog } from '../../../../packages/contracts/src/codex-project.ts';
import { ChatSession } from './chat-session.tsx';
import type { DirectClient } from './chat-provider.tsx';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { ActionIcon } from './ui/icons.tsx';
import { projectLabels } from './acp-workspace.tsx';
import { ModeOptions, modeNames, type ChatMode } from './chat-work-modes.tsx';
import { AgentAccounts } from './agent-accounts.tsx';
import { noteProject } from './project-choices.ts';
import { ProjectManager } from './project-manager.tsx';
import { ProjectPicker } from './project-picker.tsx';
import { Menu } from './live-chat/live-parts.tsx';
import { LiveWorkspace } from './live-chat/live-chat.tsx';
import { liveOpen } from './live-chat/live-drafts.ts';
import { WorkConversation } from './chat-work.tsx';
import { ChatLibrary } from './chat-library.tsx';
import { CodexPairing } from './codex-pairing.tsx';
import { ChatTextPermissions, RememberedPermissions } from './chat-text-permissions.tsx';
import { ChatProjectDialog } from './chat-project-dialog.tsx';
import { InboxConversation, type FreeDraft } from './chat-inbox.tsx';
import { clientAt, freeDrafts, lastPlace, unfinishedPlace, workDrafts } from './chat-drafts.ts';
import { useKept } from './kept-state.ts';
import { LocalDialog, type ProjectRequest } from './chat-requests.tsx';
import { ProjectSavings } from './studios/savings/AuthorizedSavingsSection.tsx';
import './chat-work.css';
import './chat-inbox.css';

export type ChatDestination = {
  threadId?:string;
  projectId: string; client: DirectClient; taskId?: string; mode?: ChatMode; workId?: string; runId?: string; limit?: number;
  /** Texto que se deja escrito en el chat del proyecto, sin enviarlo. */
  text?: string;
  /** Conversación con agentes en la carpeta. */
  conversationId?: string;
};
export function focusDirectChatIfOutside() {
  const title = document.getElementById('direct-heading');
  if (title && !title.closest('.direct-workspace')?.contains(document.activeElement)) title.focus();
}
const scope=(p?:AcpProjectEntry)=>JSON.stringify([p?.id,p?.root]);
export const DirectChatWorkspace = memo(function DirectChatWorkspace({ active, destination, contextOpen, onProjects, onTool, onDesign, onProjectChat, visit, fresh }: {
  active: boolean;
  destination: ChatDestination | null;
  contextOpen: boolean;
  onProjects: () => void;
  /** `from`: el proyecto y lo que se escribió tras el comando, para no empezar de cero en la herramienta. */
  onTool: (tool:'skills'|'plugins'|'forja'|'lienzo', from?: {projectId:string; text:string}) => void;
  /** Abre el diseño del proyecto en LIENZO, en la primera de esas pantallas que exista. */
  onDesign: (projectId: string, pages: string[]) => void;
  onProjectChat: (projectId: string, taskId: string, name: string) => void;
  visit: number;
  fresh: number;
}) {
  const [projects,setProjects]=useState<AcpProjectEntry[]>([]);
  const [tasks,setTasks]=useState<AcpTaskEntry[]>([]);
  const [choice,setChoice]=useState('');
  const [error,setError]=useState('');
  const [problem,setProblem]=useState('');
  const [toolbar,setToolbar]=useState<HTMLDivElement|null>(null);
  const [liveToolbar,setLiveToolbar]=useState<HTMLDivElement|null>(null);
  const [retry,setRetry]=useState(0);
  const [available,setReady]=useState(false);
  const [nativeScope,setNativeScope]=useState('');
  const [modes,setModes]=useState<Record<string,ChatMode>>({});
  const [drafts,setDrafts]=useKept(workDrafts);
  const [codexModels,setCodexModels]=useState<CodexModelsCatalog>();
  const [transfer,setTransfer]=useState<{key:string; mode:ChatMode; text:string}>();
  const [target,setTarget]=useState<ChatDestination|null>(null);
  const [dialog,setDialog]=useState<ProjectRequest|null>(null);
  const [library,setLibrary]=useState(false);
  const [savingsFor,setSavingsFor]=useState<string>();
  const [pairing,setPairing]=useState(false);
  const moreButton=useRef<HTMLSpanElement>(null);
  const [accounts,setAccounts]=useState(false);
  const [managing,setManaging]=useState(false);
  function closeSavings() {
    setSavingsFor(undefined);
    requestAnimationFrame(()=>moreButton.current?.querySelector('button')?.focus());
  }
  const [marking,setMarking]=useState(false);
  const [markError,setMarkError]=useState('');
  const [inbox,setInbox]=useState<InboxThread[]>([]);
  const [localId,setLocalId]=useState<string|null>(()=>crypto.randomUUID());
  const [scratch,setScratch]=useKept(freeDrafts);
  const [rememberFree,setRememberFree]=useState(localId);
  const newThread=useRef('');
  const loaded=useRef(0);
  const handled=useRef<ChatDestination|null>(null);
  const lastFresh=useRef(0);
  const reopened=useRef(false);
  const resolving=fresh!==lastFresh.current || (!!destination && destination!==handled.current);
  const ready=available && !resolving;
  const project=projects.find(p=>p.id===choice);
  const showDesign=useCallback((pages:string[])=>onDesign(choice,pages),[choice,onDesign]);
  const nativeProject=projects.find(p=>scope(p)===nativeScope);
  const nativeVisible=ready && !!project && !localId && nativeProject===project;
  const key=scope(project);
  // Con una carpeta se trabaja con agentes. Sin ella solo se conversa.
  const mode=modes[key]??(project && !localId?'live':'direct');
  const row=inbox.find(t=>t.id===localId);
  const stored=localId && scratch[localId] || {text:''};
  const draft=stored.projectId===choice ? stored : {...stored,projectId:choice,file:undefined};
  const localFallback=!!error && !resolving && !!localId && !choice && !row?.projectId;
  const inFlight=!!localId && (!!draft.sending || !!draft.uncertain || row?.turns.some(t=>t.status==='running'));
  const labels=projectLabels(projects);
  const reload=useCallback(async()=>{
    const version=++loaded.current;
    try {
      const rows=await window.arconte.chatInbox.list();
      if (loaded.current===version) {setInbox(rows);setProblem('');}
      return rows;
    } catch (cause) {
      if (loaded.current===version) setProblem(stripIpcErrorPrefix(cause,'No se pudo abrir el historial local.'));
      throw cause;
    }
  },[]);
  useEffect(()=>window.arconte.systemBar?.onActivity?.(()=>{
    if (active) void reload().catch(()=>{});
  }),[active,reload]);
  function register(next:InboxThread) {
    loaded.current++;
    setInbox(rows=>[next,...rows.filter(c=>c.id!==next.id)]);
  }
  async function toggleFavorite(thread:InboxThread) {
    if (marking || thread.turns.some(t=>t.status==='running')) return;
    setMarking(true);setMarkError('');
    try {
      register(await window.arconte.chatInbox.favorite(thread.id,!thread.favorite));
    } catch (cause) {
      setMarkError(stripIpcErrorPrefix(cause,'No se pudo cambiar el favorito.'));
    } finally { setMarking(false); }
  }
  function edit(patch:Partial<FreeDraft>) {
    if (!localId) return;
    setScratch(all=>{
      const previous=all[localId]??{text:'',projectId:choice};
      if (patch.file && previous.projectId!==choice) return all;
      return {...all,[localId]:{...previous,...patch}};
    });
  }
  useEffect(()=>{
    if (ready||localFallback) lastPlace.set({last:{chat:localId,projectId:choice,mode}});
  },[ready,localFallback,localId,choice,mode]);
  function show(next:AcpProjectEntry|undefined, chat:string|null, jump:ChatDestination|null=null, keep=false) {
    if (next) noteProject(next.id);
    const conversation=jump?.conversationId;
    if (next && conversation) liveOpen.set(all=>({...all,[next.id]:conversation}));
    setChoice(next?.id??'');
    setLocalId(chat);
    if (!next && chat) setRememberFree(chat);
    if (next && !chat) setNativeScope(scope(next));
    setModes(all=>({...all,[scope(next)]:jump?.mode??(chat || !next || jump?.taskId || jump?.runId ? 'direct' : !jump && all[scope(next)] && all[scope(next)]!=='direct' ? all[scope(next)]! : 'live')}));
    setTarget(jump);if (!keep) setTransfer(undefined);setLibrary(false);setDialog(null);
  }
  function open(row:InboxThread) {
    const p=projects.find(item=>item.id===row.projectId);
    const projectId=row.projectId??'';
    setScratch(all=> {
      const before=all[row.id];
      return !before || before.projectId===projectId ? all :
        {...all,[row.id]:{...before,projectId,file:undefined}};
    });
    show(p,row.id);
    if (row.projectId && !p) setChoice(row.projectId);
  }
  function jump(value:ChatDestination) {
    const p=projects.find(item=>item.id===value.projectId);
    if (p) show(p,null,value);
  }
  function select(next:ChatMode) {
    if (!ready && next!=='direct') return;
    if (!project && next!=='direct') {
      setDialog({kind:'work',mode:next,text:draft.text});return;
    }
    setModes(old=>({...old,[key]:next}));setTransfer(undefined);
  }
  function request(ask:ProjectRequest) {
    if (!ready) {setError('Vuelve a cargar tus proyectos para elegir una carpeta.');return;}
    if(inFlight && ask.kind!=='work') return;
    if (ask.kind==='work' && project) {
      const next=ask.mode??'individual';
      select(next);
      if (ask.text) setTransfer({key,mode:next,text:ask.text});
    } else setDialog(ask);
  }
  async function confirm(next:AcpProjectEntry|null) {
    if (!dialog) return;
    if (dialog.kind==='work' && next) {
      const to=dialog.mode??'individual';
      show(next,null,{projectId:next.id,client:draft.client??'codex',mode:to});
      if (dialog.text) setTransfer({key:scope(next),mode:to,text:dialog.text});
    } else if (dialog.imported?.length) {
      const saved=await window.arconte.chatInbox.importThread(crypto.randomUUID(),next?.id??null,dialog.imported);
      register(saved); show(next??undefined,saved.id);
    } else if (localId) {
      if (row && row.projectId!==(next?.id??null)) {
        const destinationId=next?.id??null;
        const moved=await window.arconte.chatInbox.move(localId,destinationId).catch(async cause=>{
          // A lost receipt must not replay a move or restore attachments from the first project.
          const current=(await reload()).find(thread=>thread.id===localId);
          if (!current || current.projectId!==destinationId) throw cause;
          return current;
        });
        if(moved.id!==localId || moved.projectId!==destinationId) throw Error('No se pudo confirmar el proyecto de destino.');
        register(moved);
      }
      edit({projectId:next?.id??'',...(choice!==next?.id?{file:undefined}:{}),
        ...(dialog.command && dialog.command===draft.text?{text:''}:{})});
      if (next && rememberFree===localId) setRememberFree(null);
      const native=next && !row && (localId!==newThread.current || !projects.some(p=>p.id===next.id)) &&
        (!draft.text.trim() || dialog.command===draft.text);
      show(next??undefined,native ? null : localId,native ? {projectId:next.id,client:draft.client??'codex'} : null);
    } else if (next) show(next,null);
  }
  useEffect(()=>{
    setSavingsFor(undefined);
    if (!active) {setReady(false);setLibrary(false);setDialog(null);return;}
    let live=true;
    const startNew=fresh!==lastFresh.current;
    if (startNew || (destination && destination!==handled.current)) setReady(false);
    if (startNew) {
      lastFresh.current=fresh;
      newThread.current=crypto.randomUUID();
      // Quien ya trabaja en una carpeta empieza otra conversación ahí. «Sin proyecto» está a un clic.
      if (project && !destination) {liveOpen.set(all=>({...all,[project.id]:''}));show(project,null,{projectId:project.id,client:clientAt({projectId:project.id}),mode:'live'});}
      else show(undefined,newThread.current);
    }
    focusDirectChatIfOutside();
    const pendingRows=reload().catch(()=>[]);
    setError('');
    window.arconte.acp.directory().then(async value=>{
      const rows=destination?.threadId ? await pendingRows : [];
      if (!live) return;
      setProjects(value.projects);setTasks(value.tasks??[]);
      if (startNew) {
        requestAnimationFrame(()=>[...document.querySelectorAll<HTMLElement>('.direct-workspace :is([data-testid="inbox-prompt"], .lc-start textarea)')].find(field=>field.offsetParent)?.focus());
      } else if (destination && destination!==handled.current) {
        const p=value.projects.find(v=>v.id===destination.projectId);
        if (destination.threadId) {
          const target=rows.find(t=>t.id===destination.threadId && (t.projectId??'')===destination.projectId);
          if (!target || (destination.projectId && !p)) {
            setError('Esta conversación ya no está disponible aquí. Revisa el historial.');
            handled.current=destination;
            setReady(true);
            setLibrary(true);
            return;
          }
          show(p,target.id);
        } else {
          show(p,null,destination);setChoice(destination.projectId);
          if (p && destination.text && (destination.mode??'live')==='live') setTransfer({key:scope(p),mode:'live',text:destination.text});
        }
      } else if (!reopened.current) {
        const spot=unfinishedPlace(value.projects);
        if (spot) {
          const p=value.projects.find(v=>v.id===spot.projectId);
          setModes(all=>({...all,[scope(p)]:spot.mode}));
          show(p,spot.chat,p && !spot.chat && spot.mode==='direct' ? {projectId:p.id,client:clientAt({projectId:p.id}),mode:'direct'} : null);
        }
      }
      reopened.current=true;
      handled.current=destination;
      setReady(true);
    }).catch(cause=>{
      if (live) {setError(stripIpcErrorPrefix(cause,'No se pudo leer la lista de proyectos.'));setReady(false);}
    });
    return ()=>{live=false;};
  },[active,destination,visit,retry,fresh,reload]);
  function history() {setLibrary(true);void reload().catch(()=>{});}
  const missing=!!choice && !project;
  function talkOnly(text:string) {
    if (!project) return;
    const id=crypto.randomUUID();
    setScratch(prev=>({...prev,[id]:{projectId:project.id,text}}));
    show(project,id);
  }
  const nativeCommand:import('./chat-commands.tsx').ProjectCommand=(name,text)=>{
    if(!project || !ready || missing || (mode==='direct' && !nativeVisible)) return;
    if(name==='grupo') {
      const id=crypto.randomUUID();
      setScratch(prev=>({...prev,[id]:{projectId:project.id,text:text||'@all '}}));
      show(project,id);
    } else if(name==='instrucciones') setPairing(true);
    else if(name==='memoria') setSavingsFor(key);
    else if(name==='historial') history();
    else if(name==='proyecto') request({kind:'create'});
    else if(name==='delegar') select('individual');
    else if(name==='lienzo'||name==='forja'||name==='skills'||name==='plugins') onTool(name,{projectId:project.id,text:text??''});
  };
  const direct=mode==='direct';
  return <section className="direct-workspace" aria-labelledby="direct-heading">
    <header className="direct-head">
      <h1 id="direct-heading" tabIndex={-1}>Chat</h1>
      <ProjectPicker projects={projects} value={resolving ? destination?.projectId??'' : choice} name={project && labels.get(project.id)} missing={missing}
        disabled={!ready} choose={id=>{
          const p=projects.find(item=>item.id===id);
          if(p && localId && !choice && !row && (draft.text.trim() || localId===newThread.current) && !inFlight) {
            // Lo escrito sin proyecto pasa al chat de la carpeta, listo para enviarse.
            if (draft.text.trim()) setTransfer({key:scope(p),mode:'live',text:draft.text});
            edit({text:'',projectId:'',file:undefined});setRememberFree(localId);
            show(p,null,null,!!draft.text.trim());return;
          }
          show(p,p?null:rememberFree??crypto.randomUUID());
        }} busy={inFlight} create={()=>request({kind:'create'})} manage={()=>setManaging(true)}/>
      {mode==='live' && ready && !missing && !!project && <div className="lc-tools" ref={setLiveToolbar}/>}
      <div className="ci-head-actions">
      <button className="button" type="button" data-testid="chat-library" title="Historial" aria-label="Historial" disabled={!ready&&!localFallback} onClick={history}><ActionIcon name="history"/><span>Historial</span></button>
      <span ref={moreButton}><Menu className="button" name="Más opciones del chat" data-testid="chat-more" label={<>Más <i aria-hidden="true">▾</i></>}>{close=>{
        const go=(run:()=>void)=>()=>{close();run();};
        return <div className="chat-more">
          {ready && row && direct && <button className="lc-option" type="button" aria-pressed={!!row.favorite}
            aria-label={row.favorite?'Quitar de favoritos':'Guardar en favoritos'} disabled={inFlight||marking} onClick={()=>void toggleFavorite(row)}>
            <span>{row.favorite?'★':'☆'} Favorito</span></button>}
          {ready && localId && (!!row || !!draft.text || !!project) && <button className="lc-option" type="button" disabled={inFlight}
            onClick={go(()=>request({kind:'move'}))}><ActionIcon name="folder"/>Mover chat</button>}
          {ready && project && !missing && <>
            <button type="button" className="lc-option" data-testid="chat-to-lienzo" onClick={go(()=>onTool('lienzo',{projectId:project.id,text:''}))}><ActionIcon name="rename"/><span>Diseñar en LIENZO<small>Con los agentes de este proyecto</small></span></button>
            <button type="button" className="lc-option" data-testid="chat-to-forja" onClick={go(()=>onTool('forja',{projectId:project.id,text:''}))}><ActionIcon name="settings"/><span>Crear una herramienta en FORJA<small>Para usarla aquí con «/»</small></span></button></>}
          <button type="button" className="lc-option" data-testid="chat-accounts" onClick={go(()=>setAccounts(true))}><ActionIcon name="team"/>Agentes y cuentas</button>
          <button className="lc-option" type="button" data-testid="chat-savings" aria-haspopup="dialog"
            disabled={!ready || missing} onClick={go(()=>setSavingsFor(key))}><ActionIcon name="shield"/><span>Memoria y ahorro<small>Y los permisos que guardaste</small></span></button>
          <button type="button" className="lc-option" data-testid="pair-codex" aria-haspopup="dialog" disabled={inFlight}
            onClick={go(()=>setPairing(true))}><ModelSymbol model={{ id: 'codex', name: 'Codex' }} />Emparejar Codex</button>
          {ready && !missing && <ModeOptions mode={mode} select={next=>{close();select(next);}}/>}
        </div>;
      }}</Menu></span>
      </div>
      <div className="chat-toolbar" hidden={!project || !ready || !!localId || !direct} ref={setToolbar}/>
    </header>
    {active && pairing && <CodexPairing close={()=>{setPairing(false);setCodexModels(undefined);}}/>}
    {markError && <p role="alert" className="acp-warning">{markError}</p>}
    {error && <p className="acp-warning" role="alert">{error} <button className="button" onClick={()=>setRetry(n=>n+1)}>Reintentar</button></p>}
    {problem && <p role="alert" className="acp-warning">{problem} <button type="button" className="button" onClick={()=>void reload().catch(()=>{})}>Reintentar lectura</button></p>}
    {missing && <p role="alert" className="acp-warning">Ese proyecto ya no está disponible.
      <button className="button" type="button" onClick={onProjects}>Abrir Proyectos</button></p>}
    {ready && !!project && mode!=='live' && <div className="cw-modes chat-other-mode"><strong>{modeNames[mode]}</strong>
      <button type="button" data-testid="back-to-chat" onClick={()=>select('live')}><ActionIcon name="undo"/>Volver al chat del proyecto</button></div>}
    {accounts && active && <LocalDialog title="Agentes y cuentas" close={()=>setAccounts(false)}>
      <p>Cada agente usa la cuenta con la que tú entraste en su programa. ARCONTE no ve tus contraseñas.</p><AgentAccounts/></LocalDialog>}
    {project && modes[key] && <div className="chat-host" hidden={!ready}>
      <WorkConversation key={key} project={project} mode={mode==='live'?'direct':mode} active={active&&ready} select={select} onCommand={nativeCommand}
        workTarget={target?.workId && target.projectId===project.id ? target : undefined}
        initialAgent={(target?.client??draft.client)==='claude'?'claude-code':'codex'}
        drafts={drafts} setDrafts={setDrafts} codexModels={codexModels}
        transfer={transfer?.key===key && transfer.mode===mode ? transfer.text : undefined}
        clearTransfer={()=>setTransfer(undefined)} contextOpen={contextOpen}/>
      {mode==='live' && <LiveWorkspace key={project.id} project={project} active={active&&ready} toolbar={liveToolbar} showDesign={showDesign}
        transfer={transfer?.key===key && transfer.mode==='live' ? transfer.text : undefined} clearTransfer={()=>setTransfer(undefined)} talkOnly={talkOnly}
        onTool={(tool,text)=>onTool(tool,{projectId:project.id,text})}/>}
    </div>}
    {localId && <div hidden={!direct||(!ready&&!localFallback)}>
      <InboxConversation key={localId} id={localId} row={row} project={project} active={active&&(ready||localFallback)&&direct}
        catalog={codexModels} setCatalog={setCodexModels}
        contextOpen={contextOpen} draft={draft} edit={edit} request={request} recent={localFallback?inbox.filter(t=>!t.projectId):inbox} projects={projects}
        disabled={!!problem||missing||(!ready&&!localFallback)||!!(row && row.projectId!==(project?.id??null))}
        onCommand={command=>{
          if(command==='instrucciones') setPairing(true);
          else if(command==='memoria') setSavingsFor(key);
          else onTool(command);
        }} register={register} open={open} history={history} reload={reload}/>
    </div>}
    {nativeProject && <div hidden={!nativeVisible||!direct} className="chat-host">
      <ChatSession onCommand={nativeCommand} active={active&&nativeVisible&&direct} projectId={nativeProject.id} project={nativeProject}
        destination={!nativeVisible || (target?.mode && target.mode!=='direct')?null:target}
        toolbar={nativeVisible&&direct?toolbar:null} contextOpen={contextOpen}
        onProjectChat={onProjectChat} onCodexCatalog={setCodexModels} onRequest={request}
        onMentions={text=>request({kind:'work',mode:'live',text})}/>
    </div>}
    {active && ready && !missing && savingsFor===key &&
      <LocalDialog title="Memoria y ahorro" close={closeSavings}>
        <ChatTextPermissions key={'send-'+key} projectId={project?.id ?? null} />
        {project && <RememberedPermissions key={'live-'+key} projectId={project.id}/>}
        {project ? <ProjectSavings key={key} project={project} native={nativeVisible && direct}/> :
          <div className="savings-panel">
            <h3>Sin proyecto</h3>
            <p>ARCONTE puede quitar repeticiones de esta conversación. Comparte hasta cuatro intercambios recientes o las respuestas del último grupo dentro de un límite de 12 KiB. Si la respuesta anterior supera los 12 KiB, puede mostrar hasta tres líneas relevantes como extractos. Revisa el texto antes de enviarlo.</p>
            <p>Se excluyen las copias importadas y los intercambios anteriores al cambio de proyecto. No se incorporan recuerdos de otros chats.</p>
            <p>Para recordar hechos comprobados, elige un proyecto arriba y vuelve a abrir «Memoria y ahorro».</p>
            <h3>Cómo comprobar el consumo</h3>
            <p>Abre «Contexto y consumo» en una respuesta compatible para ver los tokens informados por el cliente. Reducir los bytes del contexto no garantiza que uses menos tokens.</p>
          </div>}
      </LocalDialog>}
    {active && ready && managing && <ProjectManager close={()=>setManaging(false)} changed={()=>void window.arconte.acp.directory().then(value=>{
      setProjects(value.projects);setTasks(value.tasks??[]);
    }).catch(cause=>setError(stripIpcErrorPrefix(cause,'No se pudo leer la lista de proyectos.')))}/>}
    {active && library && (ready||localFallback) && <ChatLibrary rows={localFallback?inbox.filter(t=>!t.projectId):inbox}
      projects={localFallback?[]:projects} labels={localFallback?new Map():labels} tasks={tasks} current={project?.id}
      drafts={scratch} resume={(id,p)=>show(projects.find(v=>v.id===p),id)}
      open={open} jump={jump} close={()=>setLibrary(false)}/>}
    {active && ready && dialog && <ChatProjectDialog projects={projects} labels={labels} current={choice||undefined}
      local={!!row} ask={dialog} close={()=>setDialog(null)} confirm={confirm}
      created={p=>setProjects(rows=>[...rows.filter(r=>r.id!==p.id),p])}/>}
  </section>;
});
