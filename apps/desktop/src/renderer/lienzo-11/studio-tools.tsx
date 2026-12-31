import { ModelLabel, ModelSymbol } from '../ui/model-identity.tsx';
import {useContext,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {carry11} from '../../../../../packages/core/src/lienzo-11-desk.ts';
import {identity} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {options11,iterate11,type Direction11} from '../../../../../packages/core/src/lienzo-11-options.ts';
import {styleAdditions,addBruma,applyBrandOperation,brumaData,checkProposal,writeUnited,
  type Context11,type Scope11,type Work11,type Proposal11,type StudioSource} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {Guide11 as Guide11Voice} from '../../../../../packages/core/src/lienzo-11-voice.ts';
import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {freeHTML} from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import {AskAgents11} from './ask-agents.ts';
import {ChatStudio} from './chat-studio.tsx';
import {SketchStudio} from './sketch-studio.tsx';
import {BrandPanel,MapPanel,type Operation} from './professional.tsx';
import {VariablesPanel} from './variables.tsx';
import {DirectionPanel} from './options.tsx';
import {FlowPanel} from './flujo.tsx';
import {Guide11} from './help.tsx';
import {functions11,type Function11} from './guidance.ts';
import {ContentStudio} from './content-studio.tsx';
import {DeliveryStudio} from './delivery-studio.tsx';
import {reviewHelp} from './review-guidance.ts';
import {ReviewStudio} from './review-studio.tsx';
import {CodeStudio} from './code-studio.tsx';
import {defaultBudget11,type Spent11} from '../../../../../packages/core/src/lienzo-11-specialists.ts';
import {motionHelp} from './motion-guidance.ts';
import {MotionStudio} from './motion-studio.tsx';
import {PartsStudio} from './parts-studio.tsx';
import {MarksStudio} from './marks-studio.tsx';
import {learnHelp} from './learn-guidance.ts';
import {LearnStudio} from './learn-studio.tsx';
import {tasteHelp} from './taste-guidance.ts';
import {TasteStudio,useTaste11} from './taste-studio.tsx';
import {decide11,direction11,type Traits11} from '../../../../../packages/core/src/lienzo-11-taste.ts';
import {protectionHelp,webHelp} from './stage-five-guidance.ts';
import type {useRecovery11} from './recovery-studio.ts';
import {unitedHelp as originalHelp} from './united-guidance.ts';
import {connectedHelp} from './connected-guidance.ts';
import {AgentPanel,ProjectPanel,useDirect11,type ProjectProps} from './connected-studio.tsx';
import {ResizeStudio} from './resize-studio.tsx';
import {DeviceStudio} from './device-studio.tsx';
import {OpenTrial,Preview11,TrialHost} from './trial.tsx';
import {deviceHelp} from './device-guidance.ts';
import {resizeHelp} from './resize-guidance.ts';
const basicHelp={...originalHelp,...webHelp,...resizeHelp,...reviewHelp,...motionHelp,...learnHelp};
const unitedHelp={...basicHelp,...connectedHelp,...protectionHelp,...deviceHelp,...tasteHelp};
type UnitedTopic=keyof typeof unitedHelp;
// Los paneles de Bruma usan los estilos del editor original. El escritorio no incluye ese editor.
import './editor.css';
import './studio-tools.css';

type Shot=Work11&{page:string;pick?:string};
type Props={protection?:ReturnType<typeof useRecovery11>;project?:ProjectProps;source:StudioSource;shot:Shot;version:number;/** Cambios de los agentes. */edits:number;apply:(p:Proposal11)=>void;
  choose:(page:string,pick?:string)=>void;request?:(s:string)=>Promise<string>};
import {TeamStudio} from './team-studio.tsx';
import {editableLayer11,agentChat} from '../../../../../packages/core/src/lienzo-11-chat.ts';
type Tool='team'|'taste'|'learn'|'motion'|'parts'|'marks'|'audit'|'code'|'resize'|'device'|'delivery'|'content'|'web'|'recovery'|'bruma'|'sketch'|'chat'|'brand'|'map'|'variables'|'flow'|'alternatives'|'direction';
type Change={proposal:Proposal11;version:number;edits:number;base:Shot;scope:Scope11;traits?:Traits11};
const describe=(e:unknown)=>e instanceof Error?e.message:'Revisa los cambios antes de continuar.';
function Window11({title,topic,children,close,help}:{title:string;topic:UnitedTopic;children:ReactNode;close:()=>void;help?:(key:UnitedTopic)=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const d=ref.current!,prior=document.activeElement;
    d.showModal();
    return ()=>{d.close();if(prior instanceof HTMLElement&&prior.isConnected)prior.focus({preventScroll:true});};
  },[]);
  const dismiss=()=>{if(!ref.current?.querySelector('.cn-stack[aria-busy="true"]'))close();};
  return <dialog ref={ref} aria-label={title} data-free-help={topic} className="us-popup" onCancel={e=>{e.preventDefault();dismiss();}}>
    <div className="fs-row"><h2>{title}</h2><div className="fs-group">
      {help&&<button aria-label={'Guía de '+title} onClick={()=>help(topic)}>?</button>}
      <button onClick={dismiss} aria-label="Cerrar ventana">Cerrar ×</button></div></div>
    {children}
  </dialog>;
}
function Lesson({connected,topic,change,close}:{connected:boolean;topic:UnitedTopic;change:(t:UnitedTopic)=>void;close:()=>void}){
  const [answer,set]=useState<number>();
  const g=unitedHelp[topic];
  return <Window11 title="Guías del documento" topic={topic} close={close}>
    <select aria-label="Guía del documento" value={topic} onChange={e=>{change(e.target.value as UnitedTopic);set(undefined);}}>
      {Object.entries(connected?unitedHelp:basicHelp).map(([k,v])=><option key={k} value={k}>{v.title}</option>)}
    </select>
    <h3>{g.hint}</h3>
    <ol>{g.instructions.map(s=><li key={s}>{s}</li>)}</ol>
    <div className="us-quiz">
      <small>Comprueba lo aprendido</small><h3>{g.question}</h3>
      {g.options.map((s,i)=><button key={s} onClick={()=>set(i)} aria-pressed={i===answer}>{s}</button>)}
      <p aria-live="polite">{answer!==undefined&&(answer===g.correct?'Correcto. ':'Inténtalo de nuevo. ')+g.explanation}</p>
    </div>
    <p><b>Practica · </b>{g.exercise}</p><button className="fs-primary" onClick={close}>Continuar</button>
  </Window11>;
}
function Alternatives({shot,source,guide,memory,notes,review,close}:Pick<Props,'shot'|'source'>&{notes:string[];
  guide:(t:Function11)=>void;memory?:Direction11;review:(op:Operation)=>void;close:()=>void
}){
  const data=useMemo(()=>brumaData(shot,source),[shot,source]);
  const [options,replace]=useState(()=>options11(source.brand,data.design,memory));
  const [index,set]=useState(0);
  const current=options[index]!;
  const plan=useMemo(()=>{
    const after={...data,design:current.design};
    try{return {work:{...shot,...applyBrandOperation(shot,after,source)},after};}catch(e){return {problem:describe(e)};}
  },[shot,data,source,current]);
  function adjust(i:number,action:Parameters<typeof iterate11>[2]){
    const next=iterate11(options,i,action);
    replace(next);
    if(next[index]?.hidden)set(next.findIndex(v=>!v.hidden));
  }
  return <Window11 title="Alternativas de diseño" topic="bruma" close={close}>
    <div className="us-split" data-help="alternatives"><div>
      <div className="fs-row"><b>Elige una dirección</b><button onClick={()=>guide('alternatives')}>Guía</button></div>
      {notes.length>0&&<details><summary>Preferencias usadas · {notes.length}</summary><ul>{notes.map(n=><li key={n}>{n}</li>)}</ul></details>}
      <div className="us-swatches">{options.map((v,i)=>v.hidden?null:
        <button key={v.name} onClick={()=>set(i)} aria-pressed={i===index}>
          <i style={{background:v.design[v.design.mode].primary}}/>{v.name}</button>)}</div>
      <p>{current.benefit} {current.risk}</p>
      <div data-help="iterate">
        <div className="fs-row"><b>Ajusta esta opción</b><button onClick={()=>guide('iterate')}>Guía</button></div>
        <label>Color principal<input type="color" value={current.design[current.design.mode].primary}
          onChange={e=>adjust(index,{color:e.target.value})}/></label>
        <label>Radio · {current.design.radius} px<input type="range" min="0" max="32" value={current.design.radius}
          onChange={e=>adjust(index,{radius:Number(e.target.value)})}/></label>
        <button disabled={options.filter(v=>!v.hidden).length===1} onClick={()=>adjust(index,'hide')}>Descartar esta opción</button>
        {options.map((v,i)=>v.hidden&&<button key={i} onClick={()=>adjust(i,'show')}>Recuperar {v.name}</button>)}
      </div>
      <p>El estilo se aplica a las pantallas del documento. Se respetan los ajustes individuales.</p>
      {plan.problem&&<p role="alert">{plan.problem}</p>}
      <button className="fs-primary" disabled={!plan.work} onClick={()=>plan.after&&review({after:plan.after,
        topic:'alternatives',title:current.name,detail:[current.benefit,current.risk,'Radio de '+current.design.radius+' px · '+current.design[current.design.mode].primary]})}>Revisar alternativa</button>
      <button data-help="tryOption" onClick={()=>guide('tryOption')}>Guía de prueba</button>
    </div>{plan.work&&<Preview11 work={plan.work} page={plan.work.page}/>}</div>
  </Window11>;
}

function WebProfiles({shot}:{shot:Shot}){
  const sizes=[[390,844],[768,960],[1120,720]] as const;
  const [profile,set]=useState(0),[active,show]=useState(false);
  const [width,height]=sizes[profile]!;
  const host=useContext(TrialHost);
  const html=useMemo(()=>{
    try{return freeHTML(shot.doc);}catch{return '';}
  },[shot.doc]);
  return <div className="cn-stack" data-free-help="profiles">
    <p>Prueba el HTML local con datos ficticios. Estos tamaños son simulados. Cambiar de perfil vuelve al inicio.</p>
    <div className="cn-buttons">{['Móvil','Tableta','Escritorio'].map((name,i)=>
      <button key={name} aria-pressed={i===profile} onClick={()=>set(i)}>{name}</button>)}</div>
    <div className="fs-row"><b>{width} × {height} px</b>
      {!host?<button className="fs-primary" onClick={()=>show(!active)} disabled={!html}>{active?'Revocar vista':'Abrir vista temporal'}</button>:
        html&&<OpenTrial work={shot} start={shot.doc.start} width={width} label="Abrir vista temporal"/>}</div>
    {!html&&<p role="alert">Comprueba el documento antes de generar la vista.</p>}
    {host?<p>Se abre en una ventana aislada, sin red ni acceso al proyecto. Ciérrala al terminar.</p>:active?<div className="us-profile"><iframe key={profile} sandbox="allow-scripts" title="Prueba web local"
      style={{width,height,maxWidth:'none',maxHeight:'none',border:0}} srcDoc={html}/></div>:
      <p role="status">Sin vista activa. El diseño permanece en tu equipo.</p>}
  </div>;
}
/** Con poco ancho, parte de las herramientas espera detrás de «Más». Se conserva mientras la ventana siga abierta. */
let everyTool=false;
export function StudioTools({source,shot,version,edits,apply,choose,request,project,protection}:Props){
  const [host,manage]=useState<'project'|'client'>();
  const agent=useDirect11(project?.port,project?.binding&&project.binding.project.id+'/'+project.binding.version.documentId);
  const channel=project?{direct:agent.direct,choose:()=>manage('client')}:undefined;
  const [tool,open]=useState<Tool>(),[lesson,teach]=useState<UnitedTopic>(),[topic,guide]=useState<Function11>();
  const [pending,propose]=useState<Change>(),[problem,warn]=useState<string>();
  const [session,remember]=useState<Direction11>(),[reason,explain]=useState('');
  const taste=useTaste11(project?.port);
  const used=useMemo(()=>taste.value?direction11(taste.value):{direction:session,notes:[]},[taste.value,session]);
  const memory=used.direction;
  const [spent,spend]=useState<Spent11>({}),[limit,cap]=useState(defaultBudget11);
  const {doc,page:pageId,pick,meta}=shot;
  const {brand,assets}=source;
  const close=()=>open(undefined),askAgents=useContext(AskAgents11);
  const data=useMemo(()=>brumaData(shot,source),[shot,source]);
  const links=meta.origin;
  const page=Object.entries(links?.pages??{}).find(([,v])=>v===pageId)?.[0]??data.prototype.startId;
  const screen=data.prototype.screens.find(s=>s.id===page);
  const item=screen?.elements.find(e=>links?.layers[identity(page,e.id)]===pick)?.id??screen?.elements.find(e=>e.kind==='button')?.id??'';
  const selection=doc.pages.find(p=>p.id===pageId)?.layers.find(l=>l.id===pick);
  function select(p:string,id:string){
    const a=links?.pages[p],b=links?.layers[identity(p,id)];
    if(a&&b&&doc.pages.find(v=>v.id===a)?.layers.some(l=>l.id===b)){close();choose(a,b);}
    else warn('La pieza ya no está en el documento. Puedes recuperar una eliminación reciente con Deshacer.');
  }
  const fields=useMemo(()=>{
    try{return editableLayer11(doc,pageId,pick);}
    catch{return {};}
  },[doc,pageId,pick]);
  const bar=useRef<HTMLElement>(null);
  const [all,spread]=useState(everyTool);
  useLayoutEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.key!=='F1'||!(e.target instanceof Element)||!bar.current?.checkVisibility())return;
      const contextual=e.target.closest<HTMLElement>('.fs-united [data-united-help]')?.dataset.unitedHelp as UnitedTopic;
      if(contextual){e.preventDefault();teach(contextual);return;}
      const el=e.target.closest<HTMLElement>('[data-help],[data-free-help]');
      if(!el?.closest('.us-portal,.us-tools'))return;
      e.preventDefault();
      if(lesson||topic||problem)return;
      const k=el.dataset.freeHelp as UnitedTopic,t=el.dataset.help as Function11;
      if(k&&Object.hasOwn(unitedHelp,k))teach(k);
      else if(functions11.includes(t))guide(t);
    }
    window.addEventListener('keydown',key,true);
    return ()=>window.removeEventListener('keydown',key,true);
  },[lesson,topic,problem]);
  /** Comprueba la propuesta sobre el documento de ahora. Lo que los agentes hicieron mientras se revisaba se conserva. */
  function validate(change:Change):Proposal11{
    if(change.version!==version)throw Error('El documento cambió. Prepara una propuesta nueva.');
    const work=change.edits===edits?change.proposal:carry11(change.base,change.proposal,shot);
    if(!work)throw Error('Un agente cambió lo mismo mientras lo revisabas. Prepara una propuesta nueva.');
    const proposal={...change.proposal,doc:work.doc,meta:work.meta};
    checkProposal(shot,proposal,change.scope,pick);
    writeUnited(proposal,source);
    return proposal;
  }
  function reviewChange(scope:Change['scope'],build:()=>Proposal11,traits?:Traits11){
    try{
      const change={proposal:build(),version,edits,base:shot,scope,traits};
      validate(change);explain('');propose(change);
    }catch(e){warn(describe(e));}
  }
  function locate(id:string){
    const target=doc.pages.find(p=>p.layers.some(l=>l.id===id));
    if(target){close();choose(target.id,id);}
  }
  /** Cambios que la persona ya ve mientras los prepara: se guardan sin abrir la revisión y se pueden deshacer. */
  function keep(scope:Scope11,title:string,next:FreeDoc,meta:Context11){
    try{
      apply(validate({version,edits,base:shot,scope,proposal:{doc:{...next},meta,page:pageId,pick,title,details:[]}}));
      return '';
    }catch(e){return describe(e);}
  }
  function confirm(){
    if(!pending)return;
    try{apply(validate(pending));settle('accepted');close();}
    catch(e){warn(describe(e));}
  }
  /** Cierra la revisión. La decisión se guarda en las preferencias del proyecto si la persona lo permite. */
  function settle(outcome:'accepted'|'rejected'){
    if(pending&&taste.value?.remember){
      const {proposal:{title},traits}=pending;
      void taste.change(t=>decide11(t,{title,outcome,reason,origin:'Revisión del documento',traits}));
    }
    propose(undefined);
  }
  function review(op:Operation){
    reviewChange('bruma',()=>{
      const next=applyBrandOperation(shot,op.after,source);
      const page=op.source&&next.meta.origin?.pages[op.source.page];
      const id=op.source&&next.meta.origin?.layers[identity(op.source.page,op.source.id)];
      const reachable=page&&next.doc.pages.find(p=>p.id===page)?.layers.some(l=>l.id===id);
      const original=brumaData(shot,source).library?.aliases??{};
      const updated=brumaData(next,source).library?.aliases??{};
      const lost=Object.keys(original).filter(k=>!Object.hasOwn(updated,k));
      const details=lost.length?[...op.detail,'Se desvincularán estas variables · '+lost.join(', ')]:op.detail;
      return {...next,page:reachable?page:pageId,pick:reachable?id:pick,title:op.title,details};
    },op.topic==='alternatives'&&op.after.design?{color:op.after.design[op.after.design.mode].primary,radius:op.after.design.radius,font:op.after.design.headingFont}:undefined);
  }
  const shared={data,brand,assets,close,guide,review,select,page,item,document11:doc};
  const selected=pick&&meta.paths[pick];
  /** Los agentes leen el diseño por nombres. El id solo hace falta si hay dos iguales. */
  function about(){
    const layers=doc.pages.find(p=>p.id===pageId),name=layers?.name??'';
    if(!selection)return `En LIENZO, pantalla «${name}»: `;
    const twin=layers!.layers.filter(l=>l.name===selection.name).length>1;
    return `En LIENZO, pantalla «${name}», pieza «${selection.name}»${twin?` (${selection.id})`:''}: `;
  }
  const proposal=pending?.proposal;
  return <>
    <nav ref={bar} className="us-tools" aria-label="Herramientas del documento" data-free-help="document" data-all={all||undefined}>
      {askAgents&&<button data-free-help="document" data-testid="lienzo-ask" title={selection?'Pedir a tus agentes un cambio en '+selection.name:'Pedir a tus agentes un cambio en esta pantalla'}
        onClick={()=>askAgents(about())}>Pedir a un agente</button>}
      <button data-free-help="bruma" title="Marca, alternativas y flujos" onClick={()=>open('bruma')}>
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 14 7 4l3 6 2-4 5 8Z"/></svg>Bruma</button>
      <button data-free-help="sketch" title={selected?'Reutilizar el trazo original':'Dibujar y convertir en capas'} onClick={()=>open('sketch')}>
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true"><path d="m3 11 9-9 4 4-9 9-5 1Z M10 4l4 4"/></svg>Boceto</button>
      <button className={askAgents&&'us-extra'} data-free-help="chat" title={selection?'Editar '+selection.name:'Selecciona una pieza para editarla'} onClick={()=>open('chat')}>
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 3h14v10H8l-5 3v-3H2Z M5 7h8M5 10h5"/></svg>Chat</button>
      {project&&<>
        <button className={askAgents&&'us-extra'} data-free-help="chooseAgent" aria-label="Agente" title={agent.direct?.label??'Elegir agente'} onClick={()=>manage('client')}>
          <i className={agent.direct?'cn-linked':'cn-dot'} aria-hidden="true">
            {agent.direct&&<ModelSymbol model={{id:agent.direct.model,name:agent.direct.label}}/>}
          </i>Agente</button>
        {project.port.team&&<button className="us-extra" data-free-help="chooseAgent" data-testid="lienzo-team" onClick={()=>open('team')}>Equipo</button>}
        <button data-free-help="project" aria-label="Proyecto" title={project.binding?.project.name??'Agregar al proyecto'} onClick={()=>manage('project')}>Proyecto{project.binding?' · v'+project.binding.version.revision:''}</button>
      </>}
      <button className="us-extra" data-free-help="motion" title="Animar piezas y pantallas" onClick={()=>open('motion')}>Animar</button>
      <button className="us-extra" data-free-help="parts" title="Reutilizar piezas repetidas" onClick={()=>open('parts')}>Componentes</button>
      <button className="us-extra" data-free-help="marks" title="Dibujar sobre la pantalla para editarla" onClick={()=>open('marks')}>Marcar</button>
      <button className="us-extra" data-free-help="resize" title="Adaptar tamaño o ampliar una imagen" onClick={()=>open('resize')}>Adaptar</button>
      <button className="us-extra" data-free-help="glossary" aria-label="Textos e idiomas" title="Textos e idiomas" onClick={()=>open('content')}>Textos</button>
      <button className="us-extra" data-free-help="audit" title="Auditoría, recorridos, especialistas y pruebas" onClick={()=>open('audit')}>Revisar</button>
      <button className="us-extra" data-free-help="learnData" title="Datos con permiso, experimentos y aprendizajes" onClick={()=>open('learn')}>Aprender</button>
      {taste.value&&<button className="us-extra" data-free-help="taste" title="Reglas, decisiones y sugerencias de este proyecto" onClick={()=>open('taste')}>Preferencias</button>}
      <button className="us-extra" data-free-help="markup" title="Editar HTML en copia y comparar con el diseño" onClick={()=>open('code')}>Código</button>
      <button className="us-extra" data-free-help="raster" title="Imágenes, vídeo, PDF, React y paquete de revisión" onClick={()=>open('delivery')}>Entregar</button>
      <button className="us-more" aria-expanded={all} onClick={()=>spread(everyTool=!all)}>{all?'Menos':'Más'}</button>
      {protection&&<button aria-label="Recuperación" className="us-protection" data-free-help="recovery" title={protection.state}
        onClick={()=>open('recovery')}>{protection.notice?'Revisar copia':protection.state.split(' · ')[0]}</button>}
      <small>{project?.binding?project.binding.project.name:agent.direct?<ModelLabel id={agent.direct.model}>{agent.direct.label}</ModelLabel>:selected?'Trazo editable':selection?.name??'Diseño libre'}</small>
      <button aria-label="Guías del documento" title="Guías del documento · F1" onClick={()=>teach('document')}>?</button>
    </nav>
    {createPortal(<>
      <div className="fs-app us-portal">
        {tool==='team'&&project&&<Window11 title="Equipo de diseño" topic="chooseAgent" close={close}>
          <TeamStudio key={JSON.stringify([version,pageId,pick])} taste={taste.value} port={project.port} label={selection?.name??''} focus={{surface:'design',fields}}
            finish={(result,mode)=>{
              const plan=agentChat(doc,pageId,pick,JSON.stringify({changes:result.changes}));
              if(mode==='execute'){
                const issue=keep('chat','Equipo de diseño',plan.next,meta);
                if(issue)throw Error(issue);
                close();
              }else reviewChange('chat',()=>({doc:plan.next,page:pageId,pick,details:plan.details,meta,title:'Equipo de diseño'}));
            }}/>
        </Window11>}
        {tool==='resize'&&<Window11 title="Adaptar tamaño" topic="resize" close={close} help={teach}>
          <ResizeStudio {...{shot,channel,close}} help={teach} review={reviewChange}/>
        </Window11>}
        {tool==='device'&&project&&<Window11 title="Probar en dispositivo" topic="shareQR" close={close} help={teach}>
          <DeviceStudio port={project.port} {...{shot,source,close}} help={teach}/>
        </Window11>}
        {tool==='web'&&<Window11 title="Prueba web" topic="profiles" close={close} help={teach}>
          {project&&<button data-free-help="shareQR" onClick={()=>open('device')}>Probar en dispositivo</button>}
          <WebProfiles shot={shot}/>
        </Window11>}
        {tool==='recovery'&&protection&&<Window11 title="Recuperación" topic="recovery" close={close} help={teach}>
          <div className="cn-stack">
            <h3>{protection.state}</h3>
            {protection.notice&&<p role="alert">{protection.notice}</p>}
            <p>Este equipo conserva las dos últimas copias cifradas de los cambios aplicados. Tras una interrupción se abre la más reciente que supere la comprobación.</p>
            <p>La recuperación abre una copia independiente. No guarda el chat, permisos, propuestas pendientes ni historial. Puedes perder los últimos cambios mientras aparece Protegiendo.</p>
            <div className="cn-card" data-free-help="saveSafety">
              <b>Conservar el diseño</b>
              <p>Usa Proyecto para guardar una versión. Al cerrar ARCONTE la copia se conserva. Abrir otro documento la retira. Verifica las descargas antes de salir.</p>
              <button onClick={()=>teach('saveSafety')}>Guía de conservación</button>
              {protection.retry&&protection.notice&&<button onClick={protection.retry}>Reintentar copia</button>}
            </div>
            <button onClick={close}>Volver al diseño</button>
          </div>
        </Window11>}
        {tool==='motion'&&<Window11 title="Animar" topic="motion" close={close} help={teach}>
          <MotionStudio shot={shot} help={teach} keep={(doc,meta)=>keep('motion','Movimiento',doc,meta)}/>
        </Window11>}
        {tool==='parts'&&<Window11 title="Componentes" topic="parts" close={close} help={teach}>
          <PartsStudio {...{shot,locate}} help={teach} keep={(doc,meta)=>keep('parts','Componentes',doc,meta)}
            review={(doc,meta,title,details,made)=>reviewChange('parts',()=>({doc,meta,page:pageId,pick:made??pick,title,details}))}/>
        </Window11>}
        {tool==='marks'&&<Window11 title="Marcar sobre la pantalla" topic="marks" close={close} help={teach}>
          <MarksStudio shot={shot} help={teach} review={(scope,doc,title,details,made)=>reviewChange(scope,()=>({doc:scope==='sketch'?styleAdditions(shot,doc,source):doc,meta,page:pageId,pick:made,title,details}))}/>
        </Window11>}
        {tool==='audit'&&<Window11 title="Revisar" topic="audit" close={close} help={teach}>
          <ReviewStudio {...{shot,channel,close,locate,spent,limit,spend,cap}} help={teach}
            review={(doc,details)=>reviewChange('audit',()=>({doc,page:pageId,pick,details,meta,title:'Arreglos de la auditoría'}))}/>
        </Window11>}
        {tool==='taste'&&taste.value&&<Window11 title="Preferencias" topic="taste" close={close} help={teach}>
          <TasteStudio {...{taste,close}} direction={()=>open('direction')}/>
        </Window11>}
        {tool==='learn'&&<Window11 title="Aprender con datos" topic="learnData" close={close} help={teach}>
          <LearnStudio {...{shot,close,locate}} help={teach} keep={meta=>keep('learn','Experimentos',doc,meta)}/>
        </Window11>}
        {tool==='code'&&<Window11 title="Código" topic="markup" close={close} help={teach}>
          <CodeStudio {...{shot,close,taste,memory}} port={project?.port} help={teach}/>
        </Window11>}
        {tool==='delivery'&&<Window11 title="Entregar" topic="raster" close={close} help={teach}>
          <DeliveryStudio {...{shot,source,close}} help={teach}/>
        </Window11>}
        {tool==='content'&&<Window11 title="Textos e idiomas" topic="glossary" close={close} help={teach}>
          <ContentStudio {...{shot,source,close}} help={teach} keep={(guide:Guide11Voice)=>keep('voice','Manual de voz',doc,{...meta,guide})} locate={locate}
            review={(doc,details)=>reviewChange('content',()=>({doc,page:pageId,pick,details,meta,title:'Textos e idiomas'}))}/>
        </Window11>}
        {tool==='sketch'&&<Window11 title="Boceto asistido" topic="sketch" close={close}>
          <SketchStudio {...{doc,pageId,close,channel}} help={teach} reuse={selected||undefined}
            onPropose={(doc,page,pick,paths,details)=>reviewChange('sketch',()=>({doc:styleAdditions(shot,doc,source),page,pick,details,
              meta:{...meta,paths:{...meta.paths,...paths}},title:'Añadir boceto'}))}/>
        </Window11>}
        {tool==='chat'&&<Window11 title="Editar por chat" topic="chat" close={close}>
          <ChatStudio {...{doc,pageId,close,request,channel}} help={teach} layerId={pick}
            onPropose={(doc,details)=>reviewChange('chat',()=>({doc,page:pageId,pick,details,meta,title:'Edición por chat'}))}/>
        </Window11>}
        {tool==='bruma'&&<Window11 title="Bruma y diseño" topic="bruma" close={close} help={teach}>
          <h3>Estilo del documento</h3>
          <div className="us-menu">
            <button onClick={()=>open('brand')}>Marca y tipografía</button><button onClick={()=>open('variables')}>Variables y recursos</button>
            <button onClick={()=>open('direction')}>Dirección creativa</button><button onClick={()=>open('alternatives')}>Alternativas de diseño</button>
          </div>
          <button data-free-help="profiles" onClick={()=>open('web')}>Prueba web</button>
          <h3>Plantilla Bruma</h3>
          {links?<><p>Las reservas de ejemplo pertenecen a las pantallas de Bruma. Para conectar otras pantallas elige el destino del botón en el inspector.</p>
            <div className="us-menu"><button onClick={()=>open('map')}>Mapa de Bruma</button>
            <button onClick={()=>open('flow')}>Flujos y estados</button></div></>:
            <><p>Añade Acceso y Mis viajes con sus conexiones. Podrás modificarlas como cualquier pantalla.</p>
              <button className="fs-primary" onClick={()=>reviewChange('bruma',()=>addBruma(shot,source))}>Incorporar Bruma</button></>}
        </Window11>}
        {tool==='alternatives'&&<Alternatives {...{shot,source,memory,guide,review,close}} notes={used.notes}/>}
      </div>
      <div className="le-app us-portal">
        {tool==='map'&&<MapPanel {...shared}/>}
        {tool==='flow'&&<FlowPanel {...shared}/>}
        {tool==='brand'&&<BrandPanel {...shared}/>}
        {tool==='variables'&&<VariablesPanel {...shared}/>}
        {tool==='direction'&&<DirectionPanel {...{assets,close,guide}} kept={!!taste.value} memory={taste.value?taste.value.direction:session} save={v=>{
          if(taste.value)void taste.change(({direction:_,...t})=>v?{...t,direction:JSON.parse(JSON.stringify(v))}:t);else remember(v);
          open('alternatives');}}/>}
        {topic&&<Guide11 deferred topic={topic} close={()=>guide(undefined)}/>}
      </div>
      <div className="fs-app us-portal">
        {proposal&&<Window11 title="Revisar propuesta" topic="review" close={()=>propose(undefined)} help={teach}>
          <div className="us-split">
            <div><small>Antes de aplicar · {doc.name}</small>
              <h2>{proposal.title}</h2>
              <ul>{proposal.details.map((s,i)=><li key={i}>{s}</li>)}</ul>
              <p>Prueba la pantalla con datos ficticios. El documento sigue intacto.</p>
              {taste.value?.remember&&<label data-free-help="taste">Motivo de tu decisión · Opcional<input value={reason} maxLength={240} onChange={e=>explain(e.target.value)}/></label>}
              <div className="us-actions"><button className="fs-primary" onClick={confirm}>Aplicar al documento</button>
                <button onClick={()=>propose(undefined)}>Volver al borrador</button>
                {taste.value?.remember&&<button onClick={()=>settle('rejected')}>Rechazar y recordar</button>}</div>
              {taste.problem&&<p role="alert">{taste.problem}</p>}
            </div><Preview11 work={proposal} page={proposal.page}/>
          </div>
        </Window11>}
        {project&&host==='project'&&<Window11 title="Proyecto de ARCONTE" topic="project" close={()=>manage(undefined)} help={teach}>
          <ProjectPanel {...project} guide={teach} close={()=>manage(undefined)}/>
        </Window11>}
        {project&&host==='client'&&<Window11 title="Agente del documento" topic="chooseAgent" close={()=>manage(undefined)} help={teach}>
          <AgentPanel port={project.port} {...agent} close={()=>manage(undefined)} guide={teach}/>
        </Window11>}
        {lesson&&<Lesson connected={!!project} topic={lesson} change={teach} close={()=>teach(undefined)}/>}
        {problem&&<Window11 title="Revisa la propuesta" topic="review" close={()=>warn(undefined)}>
          <p role="alert">{problem}</p><button onClick={()=>warn(undefined)}>Entendido</button></Window11>}
      </div>
    </>,document.body)}
  </>;
}
