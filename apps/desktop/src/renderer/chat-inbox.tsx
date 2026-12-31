import { composerKey, composerKeys } from './ui/composer-key.ts';
import { useEffect, useRef, useState } from 'react';
import { LocalMcpPanel } from './local-mcp.tsx';
import { localChatHelp } from '../../../../packages/contracts/src/chat-local-help.ts';
import { ChatParticipants, ParticipantNames } from './chat-participants.tsx';
import { ChatCommands, lookupChatCommand, isChatCommandPrefix, type ChatCommand } from './chat-commands.tsx';
import type { InboxParticipant, InboxClient, InboxRequest, InboxThread } from '../../../../packages/contracts/src/chat-inbox.ts';
import type { AcpProjectEntry } from '../../../../packages/contracts/src/acp-workspace.ts';
import { cliAgentModels } from '../../../../packages/contracts/src/cli-agent-project.ts';
import type { CodexModelsCatalog } from '../../../../packages/contracts/src/codex-project.ts';
import { chatDefaultModel, effortLabel } from '../../../../packages/contracts/src/model-effort.ts';
import { EffortPicker, useChatEffort } from './chat-effort.tsx';
import { clients } from './chat-session-model.ts';
import { AgentMarkdown } from './acp-markdown.tsx';
import { clientProblem } from '../../../../packages/contracts/src/client-problem.ts';
import { ConnectFor } from './agent-accounts.tsx';
import { FirstSteps } from './first-steps.tsx';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { ActionIcon, ArconteMark } from './ui/icons.tsx';
import { Signal } from './ui/signal.tsx';
import { ModelChoice, ModelLabel, ModelPicker, ModelSymbol } from './ui/model-identity.tsx';
import { ContextUsage } from './studios/savings/ContextUsage.tsx';
import { useMentionChoice } from './chat-work-modes.tsx';
import { CodexProfileHelp, useProjectRequest, type ProjectRequest } from './chat-requests.tsx';
import { RecentChats } from './chat-library.tsx';

export type FreeDraft = {text:string; members?:InboxParticipant[]; file?:string; client?:InboxClient; model?:string; uncertain?:string; sending?:string; projectId?:string};
type Props = {
  id:string; project?:AcpProjectEntry; active:boolean; contextOpen:boolean;
  row?:InboxThread; recent:InboxThread[]; projects:AcpProjectEntry[];
  draft:FreeDraft; edit:(patch:Partial<FreeDraft>) => void;
  catalog?:CodexModelsCatalog; setCatalog:(models:CodexModelsCatalog) => void;
  request:(ask:ProjectRequest) => void; open:(row:InboxThread) => void; history:()=>void;
  register:(row:InboxThread) => void; reload:()=>Promise<InboxThread[]>;
  disabled:boolean;
  onCommand:(command:'instrucciones'|'memoria'|'skills'|'plugins'|'lienzo'|'forja')=>void;
};
export function InboxConversation({id, row, active, project, draft, edit, open, request, recent, projects,
  catalog, setCatalog, contextOpen, history, register, reload, onCommand, disabled}: Props) {
  const editor=useRef<HTMLTextAreaElement>(null);
  const transcript=useRef<HTMLDivElement>(null);
  const sending=draft.sending;
  const [failure,setFailure]=useState('');
  const [missingReceipt,setMissingReceipt]=useState<string>();
  const [reading,setReading]=useState(false);
  const [mcp,setMcp]=useState(false);
  const [help,setHelp]=useState(false);
  const members=draft.members ?? row?.members ?? [];
  const last=row?.turns.at(-1);
  const client=draft.client ?? last?.client ?? 'codex';
  const pending=!!row?.turns.some(turn=>turn.status==='running');
  const locked=!!sending || pending || disabled || reading || !!draft.uncertain;
  const guard=useRef(false);
  const text=draft.text;
  const projectId=project?.id ?? null;
  const attach=(file:string) => edit({file});
  const picked=draft.model ?? (!last?.groupId && last?.client===client ? last.model : '') ?? '';
  const autoModel=client==='codex' ? catalog?.effectiveDefaultModel : null;
  const defaultModel=autoModel || chatDefaultModel(client);
  const defaultName=client==='claude'
    ? cliAgentModels.claude.find(item=>item.id===defaultModel)?.name ?? defaultModel
    : catalog?.models.find(item=>(item.model || item.id)===defaultModel)?.displayName || defaultModel;
  const model=picked || defaultModel;
  const all=/^@all(?:\s|$)/i.test(text.trimStart());
  const command=lookupChatCommand(text);
  const partial=isChatCommandPrefix(text);
  const models=catalog?.models.map(m=>m.model || m.id) ?? [];
  const setting=useChatEffort(projectId,client,model,catalog);
  const scope=JSON.stringify([id,projectId,client,draft.model,draft.file,setting.value]);
  const instruction=useProjectRequest(command||partial||all ? "" : text,project?.id ?? '',draft.file ?? '',attach,locked ? undefined : request,scope);
  const mentions=useMentionChoice(command||partial||all ? "" : text,scope,locked ? undefined : value => request({kind:'work',mode:'live',text:value}));
  const valid=!partial && (!all || (members.length>=2 && !!text.trim().slice(4).trim())) && !!text.trim() && !locked && !mentions.requiresChoice && (!instruction || !!instruction.action) && !draft.uncertain;
  const empty=!row?.turns.length;
  useEffect(() => {
    if (active && transcript.current) transcript.current.scrollTop=transcript.current.scrollHeight;
  },[active,last?.dispatchId,last?.status,row?.turns.filter(t=>t.status==="running").length]);
  useEffect(() => {
    if (!active || (!pending && !sending)) return;
    const timer=setInterval(() => { void reload().catch(() => setFailure('No se pudo comprobar la respuesta. Abre el historial.')); },900);
    return () => clearInterval(timer);
  },[active,pending,sending,reload]);
  function example(value:string) { edit({text:value}); editor.current?.focus(); }
  function choose(action:ChatCommand) {
    if(!active||locked) return;
    setHelp(action==='ayuda');
    edit({text:''});
    switch(action) {
      case 'mcp': setMcp(true); break;
      case 'grupo': example('@all '); break;
      case 'ayuda': editor.current?.focus(); break;
      case 'proyecto': request({kind:'create'}); break;
      case 'historial': history(); break;
      case 'delegar': request({kind:'work',mode:'live',text:''}); break;
      default: onCommand(action);
    }
  }
  async function send() {
    if (!valid || guard.current || !active) return;
    if (command) { choose(command); return; }
    if (instruction?.action) { instruction.action(); return; }
    const input:InboxRequest={id,projectId,client,text:text.trim(),dispatchId:crypto.randomUUID(),
      ...(members.length || row?.members ? {members}:{}),
      ...(picked || model!==chatDefaultModel(client) || setting.value ? {model}:{}),...(!all && setting.value ? {effort:setting.value}:{}),
      ...(draft.file ? {file:draft.file}:{})};
    guard.current=true;
    edit({sending:input.dispatchId,client,model:picked});
    setFailure('');
    try {
      const next=await window.arconte.chatInbox.send(input);
      const turn=next.turns.find(t=>t.dispatchId===input.dispatchId);
      if (!turn || next.id!==id || next.projectId!==projectId) throw new Error('Falta confirmar la respuesta.');
      register(next);
      if (!recover(next,input.dispatchId)) throw new Error('Falta confirmar la respuesta.');
    } catch (error) {
      try {
        const next=(await reload()).find(t=>t.id===id);
        if (!recover(next,input.dispatchId)) setFailure(stripIpcErrorPrefix(error,'Revisa el historial antes de volver a intentarlo.'));
      } catch {
        edit({uncertain:input.dispatchId});
      }
    } finally { guard.current=false; edit({sending:undefined}); }
  }
  async function chooseFile() {
    if (!project || locked) return;
    setReading(true); setFailure('');
    try {
      const file=await (client==='codex' ? window.arconte.codex : window.arconte.cliAgent).chooseFile(project.id);
      if(file) attach(file);
    } catch {setFailure('No se pudo adjuntar ese archivo del proyecto.');}
    finally {setReading(false);}
  }
  async function loadModels() {
    setReading(true); setFailure('');
    try { setCatalog(await window.arconte.codex.listModels()); }
    catch (cause) { setFailure(clientProblem('codex',stripIpcErrorPrefix(cause),true) ?? 'No se pudieron consultar los modelos de Codex.'); }
    finally { setReading(false); }
  }
  function recover(thread:InboxThread|undefined, receipt:string|undefined) {
    if(!receipt || !thread || thread.id!==id || thread.projectId!==projectId) return false;
    const deliveries=thread.turns.filter(t=>t.dispatchId===receipt || t.groupId===receipt);
    if (!deliveries.length) return false;
    if (!deliveries.some(t=>t.status==='running')) {
      const clear=deliveries.some(t=>t.status==='completed'||(t.groupId===receipt && !t.notSent));
      edit({uncertain:undefined,...(clear?{text:'',file:''}:{})});
    } else if (draft.uncertain!==receipt) edit({uncertain:receipt});
    return true;
  }
  async function check() {
    if(reading) return;
    setReading(true);setMissingReceipt(undefined);setFailure('');
    try {
      if (!recover((await reload()).find(t=>t.id===id),draft.uncertain)) {
        setMissingReceipt(draft.uncertain);
        setFailure('Este envío no aparece en el historial. Comprueba el cliente antes de iniciar otra consulta.');
      }
    } catch {setFailure('No se pudo consultar el historial.');}
    finally { setReading(false); }
  }
  useEffect(()=>{ if(draft.uncertain) recover(row,draft.uncertain); },[draft.uncertain,row]);
  const recentRows=recent.filter(t=>t.id!==id).slice(0,4);
  return <div className={'ci-layout'+(contextOpen?' ci-with-context':'')} data-testid="chat-inbox">
    {mcp && active && <LocalMcpPanel close={()=>setMcp(false)} insert={value=>{
      if (locked||value.length+text.length>8000) throw new Error('Borrador ocupado o lleno.');
      example(text+value);
    }}/>}
    <div className={'ci-main'+(empty?' ci-start':'')}>
      {empty ? <div className="ci-greeting">
        <h2>Nueva conversación</h2>
        <p>{project ? 'Estás en '+project.name+'. Elige qué compartir con el agente.' :
          'Empieza con una pregunta o elige un proyecto para trabajar con tus archivos.'}</p>
      </div> : <div className="chat-transcript" tabIndex={0} role="log" aria-label="Conversación" ref={transcript}>
        {row?.turns.map(turn=><article className="chat-turn" key={turn.dispatchId}>
          {(!turn.groupId || turn.dispatchId===turn.groupId) && <div className="chat-question">{turn.text}{turn.file && <small>{turn.file}</small>}</div>}
          <div className="chat-reply">
            {turn.localHelp ? <div className="chat-byline" data-testid="local-help">
              <ArconteMark size={20}/><strong>ARCONTE</strong><span>Ayuda local · 0 tokens · Sin envío</span>
            </div> : <div className="chat-byline"><ModelSymbol model={{id:turn.model||turn.client,name:clients[turn.client]}}/>
              <strong>{clients[turn.client]}</strong>{turn.model && <span>{turn.model}</span>}{turn.effort && <span>Esfuerzo solicitado · {effortLabel(turn.effort)}</span>}{turn.imported && <span>Copia local</span>}</div>}
            {turn.status==='running' && <p role="status" className="signal-line"><Signal state="working"/>Esperando autorización o respuesta…</p>}
            {turn.output && <AgentMarkdown hideSource text={turn.output} outputs={[]} open={()=>{}} disabled/>}
            <ContextUsage data={turn.efficiency}/>
            {turn.status==='cancelled' && <p>Consulta cancelada.</p>}
            {turn.error && <p className="acp-warning">{turn.error}</p>}{turn===last && <ConnectFor message={turn.error}/>}<CodexProfileHelp message={turn.error}/>
          </div>
        </article>)}
      </div>}
      {(sending||pending) && <div className="ci-line ci-progress" role="status">
        <strong>{all ? <><ActionIcon name="team" /> Grupo</> : <ModelLabel id={model}>{clients[client]}</ModelLabel>}</strong>
        <span>Consulta en curso · Esperando confirmación o respuesta</span></div>}
      {failure && <div role="alert" className="acp-warning">{failure} <ConnectFor message={failure} done={()=>setFailure('')}/><CodexProfileHelp message={failure}/></div>}
      {draft.uncertain && <p role="alert">No se confirmó el envío. <button className="button" disabled={reading} onClick={check}>Consultar estado</button>
        {missingReceipt===draft.uncertain && !pending && !disabled && <button type="button" className="button" disabled={reading}
          onClick={()=>{edit({uncertain:undefined,file:undefined});setMissingReceipt(undefined);setFailure('Borrador recuperado sin reenviar.');}}>
          Recuperar texto sin enviar</button>}</p>}
      <form className="chat-composer ci-composer" onSubmit={e=>{e.preventDefault();void send();}}>
        {help && <aside data-testid="command-help" className="acp-note" role="status">
          <strong>ARCONTE · Ayuda local · 0 tokens · Sin envío</strong>
          <p>{localChatHelp('¿Qué puedo hacer aquí?')}</p>
          <button type="button" className="ci-link" onClick={()=>{setHelp(false);editor.current?.focus();}}>Cerrar ayuda</button>
        </aside>}
        {draft.file && <div className="chat-file">{draft.file}<button type="button" className="button" disabled={locked} onClick={()=>attach('')}>Quitar</button></div>}
        <textarea ref={editor} rows={3} data-testid="inbox-prompt" aria-label={'Mensaje para '+clients[client]}
          placeholder="Pregunta, escribe / para ver comandos o @all para consultar al grupo…" readOnly={locked} value={text}
          maxLength={8000} onChange={e=>{edit({text:e.target.value});setFailure('');}}
          aria-keyshortcuts="Control+Enter Shift+Enter" onKeyDown={event => composerKey(event, valid)}/>
        {active && !locked && <ChatCommands text={text} editor={editor} choose={choose} projectId={projectId}
          scope={JSON.stringify([scope,project?.root,model])} max={8000} setText={example}/>}
        {all && <p className="acp-note" role="status">{members.length<2 ? 'En Grupo, elige dos o más modelos para usar @all.' :
          <>{'Recibirán el mensaje y el contexto autorizado · '}<ParticipantNames members={members} showId />{'. Una consulta por modelo, con su esfuerzo predeterminado.'}</>}</p>}
        {!all && members.length>1 && !!text.trim() && !command && !partial && !locked && <div className="ci-tools"><button type="button" className="ci-link" data-testid="ask-group" onClick={()=>example('@all '+text.trim())}><ActionIcon name="team"/>Preguntar a todo el grupo</button></div>}
        {mentions.suggestion}
        {instruction?.hint}
        {!!text.trim() && !command && !partial && !all && !mentions.requiresChoice && !instruction && !locked && <div className="ci-tools">
          <button type="button" className="ci-link" data-testid="work-in-folder" title="Aquí los agentes solo contestan. En una carpeta también leen, escriben y ejecutan." onClick={()=>request({kind:'work',mode:'live',text})}><ActionIcon name="folder"/>{project?'Que un agente lo haga en la carpeta':'Trabajar en una carpeta'}</button>
        </div>}
        <div className="ci-line">
          {project && <button type="button" className="button" aria-label="Adjuntar texto del proyecto" disabled={locked} onClick={chooseFile}><ActionIcon name="plus"/></button>}
          <ModelPicker aria-label="Agente del chat" disabled={locked} value={client} onChange={e=>edit({client:e.target.value as InboxClient,model:''})}>
            <ModelChoice value="codex">Codex</ModelChoice><ModelChoice value="claude">Claude Code</ModelChoice>
          </ModelPicker>
          <ModelPicker aria-label="Modelo de la conversación" disabled={locked} value={picked} onChange={e=>edit({model:e.target.value})}
            title={picked || (autoModel ? 'Auto · '+autoModel : ['Predeterminado de ARCONTE',defaultName].join(' · '))}>
            <ModelChoice value="" model={defaultModel} aria-label={autoModel ? undefined : [defaultName, 'Predeterminado de ARCONTE'].join(' · ')} title={autoModel ? undefined : 'Predeterminado de ARCONTE'}>{autoModel ? 'Auto · '+autoModel : defaultName}</ModelChoice>
            {client==='claude' && picked && !cliAgentModels.claude.some(m=>m.id===picked) &&
              <ModelChoice value={picked} disabled>{picked}</ModelChoice>}
            {client==='codex' ? Array.from(new Set([...models,...(picked?[picked]:[])])).map(m=><ModelChoice key={m} value={m}>{m}</ModelChoice>) :
              cliAgentModels.claude.map(m=><ModelChoice key={m.id} value={m.id}>{m.name}</ModelChoice>)}
          </ModelPicker>
          {!all && <EffortPicker testId="inbox-effort" setting={setting} disabled={locked}/>}
          <ChatParticipants members={members} onChange={next=>edit({members:next})} active={{client,model}} models={models} disabled={locked}/>
          {client==='codex' && <button type="button" className="ci-link" disabled={locked} onClick={loadModels}>Ver modelos</button>}
          {pending || sending ? <button className="button ci-end" type="button" onClick={()=>void window.arconte.chatInbox.cancel(id)
            .catch(()=>setFailure('Revisa si la consulta sigue activa.'))}>Cancelar</button>
            : <button className="button primary ci-end" data-testid="inbox-send" aria-keyshortcuts="Enter" type="submit" disabled={!valid}>
              {command?'Abrir':partial?'Elige un comando':all?'Enviar al grupo':instruction?.label || 'Enviar'}<ActionIcon name={instruction?.action?'folder':'send'}/></button>}
        </div>
        <span className="acp-note">{composerKeys}</span>
      </form>
      {empty && active && !project && !disabled && !recentRows.length && <FirstSteps projects={projects.length} choose={()=>request({kind:'work',mode:'live',text})}/>}
      {empty && !text && <div className="ci-starters">
        <button type="button" onClick={()=>example('Ayúdame a investigar ')}><ActionIcon name="search"/>Investigar</button>
        <button type="button" onClick={()=>request({kind:'create'})}><ActionIcon name="folder"/>Crear proyecto</button>
        <button type="button" onClick={()=>example('@Codex revisa el código. @Claude propone pruebas.')}><ActionIcon name="list"/>Repartir tareas</button>
      </div>}
      <div className="chat-foot"><span><ActionIcon name="shield"/>{project ? 'Revisa archivos y memoria antes de enviar' : 'Sin acceso a tus proyectos'}</span>
        <span>{empty?'Tú autorizas cada envío':'Contexto reciente del chat, incluso al cambiar de modelo · Revisa antes de enviar'}</span></div>
      {empty && !!recentRows.length && <section className="ci-recent"><div className="ci-line"><h3>Recientes</h3>
        <button type="button" className="ci-link ci-end" onClick={history}>Ver todo</button></div>
        <RecentChats rows={recentRows} open={open} projects={projects}/></section>}
    </div>
    {contextOpen && <aside id="chat-context" className="chat-context ci-context" aria-labelledby="chat-context-heading">
      <h2 id="chat-context-heading" tabIndex={-1}>Entorno</h2>
      <div className="chat-summary"><strong><ActionIcon name="folder"/>{project?.name||'Sin proyecto'}</strong>
        <p>{project?'Puedes adjuntar un texto de hasta 48 KiB. Revisa también las instrucciones de proyecto antes de compartir.':'Puedes conversar sin elegir una carpeta. Para cambiar archivos, primero vincula un proyecto.'}</p>
        <button type="button" className="button" disabled={locked} onClick={()=>request({kind:'move'})}>{project?'Cambiar proyecto':'Vincular proyecto'}</button>
        <strong><ActionIcon name="shield"/>Contexto</strong>
        <p>ARCONTE guarda el chat en este equipo. En «Memoria y ahorro» puedes retirar los permisos de envío. Cambiar de proyecto inicia un contexto nuevo.</p>
      </div>
    </aside>}
  </div>;
}
