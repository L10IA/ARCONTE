import { ModelChoice, ModelLabel, ModelPicker } from '../ui/model-identity.tsx';
import {useEffect,useRef,useState} from 'react';
import type {Client11,Connection11,Direct11,Provider11,StudioPort11,Project11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import type {Version11} from '../../../../../packages/core/src/lienzo-11-project.ts';
import {parseUnited,writeUnited,type StudioSource,type Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {specialists11,type Specialist11} from '../../../../../packages/core/src/lienzo-11-specialists.ts';
import type {ConnectedTopic} from './connected-guidance.ts';
import './connected-studio.css';

type StudioAgent = Direct11 & { model: string };
export type Channel11={direct?:StudioAgent;choose:()=>void};
type Guide=(key:ConnectedTopic)=>void;
export type Binding11={project:Project11;version:Version11};
export type ProjectProps={port:StudioPort11;binding?:Binding11;source:StudioSource;shot:Work11;dirty:boolean;
  saved:(entry:Binding11)=>void;restore:(work:Work11,entry:Binding11)=>void};
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo terminar la operación.';
export function useDirect11(port:StudioPort11|undefined,project?:string){
  const [connection,set]=useState<Connection11>(),[client,name]=useState('');
  const [messages,note]=useState<string[]>([]);
  const generation=useRef(0);
  function stop(){
    generation.current++;set(undefined);note([]);
    void port?.disconnect().catch(()=>{});
  }
  useEffect(()=>{
    set(undefined);note([]);
    return ()=>{generation.current++;void port?.disconnect().catch(()=>{});};
  },[port,project]);
  async function choose(provider:Provider11,model:string,label:string){
    if(!port)return;
    const at=++generation.current;
    const connected=await port.choose(provider,model,crypto.randomUUID());
    if(at===generation.current){set(connected);name(label);note([]);}
  }
  const direct:StudioAgent|undefined=port&&connection?{
    identity:connection.scope,model:connection.model,label:client+' · '+connection.model,turns:connection.turns,stop,
    async send(prompt,purpose){
      const at=generation.current;
      try{
        const {scope,ticket}=connection;
        const result=await port.send({scope,ticket,prompt,purpose,consent:true});
        const next=result.connection;
        if(generation.current!==at||next.scope!==scope||next.provider!==connection.provider||
          next.model!==connection.model||next.turns!==connection.turns+1)throw Error('La conversación cambió. No se usará esta respuesta.');
        set(next);
        const body=JSON.parse(prompt.split('\n').at(-1)!);
        note(list=>[...list.slice(-5),purpose==='resize'?'Adaptar · '+({mobile:'Móvil',tablet:'Tableta',desktop:'Escritorio'} as Record<string,string>)[body.target]:(purpose==='drawing'?'Boceto':purpose==='review'?'Revisión':'Chat')+' · '+String(purpose==='review'?specialists11[body.specialty as Specialist11].name:body.peticion??body.intent).slice(0,130)]);
        return result.output;
      }catch(e){if(generation.current===at)stop();throw e;}
    }
  }:undefined;
  return {direct,choose,stop,messages};
}
export function AgentPanel({port,direct,choose,close,guide,messages}:{
  port:StudioPort11;close:()=>void;guide:Guide
}&ReturnType<typeof useDirect11>){
  const [clients,list]=useState<Client11[]>([]),[provider,pick]=useState<Provider11>();
  const [model,select]=useState(''),[problem,fail]=useState(''),[busy,wait]=useState(false);
  useEffect(()=>{let active=true;port.clients().then(items=>{if(active)list(items);}).catch(e=>fail(describe(e)));
    return ()=>{active=false;};},[port]);
  const current=clients.find(c=>c.id===provider);
  async function chooseProvider(target:Client11){
    pick(target.id);select('');fail('');
    if(target.models.length){select(target.models[0]!.id);return;}
    if(target.id!=='codex')return;
    wait(true);
    try{
      const models=await port.models();
      list(items=>items.map(c=>c.id===target.id?{...c,models}:c));select(models[0]?.id??'');
    }catch(e){fail(describe(e));}finally{wait(false);}
  }
  async function confirm(){
    if(!current||!model||busy)return;
    wait(true);fail('');
    try{await choose(current.id,model,current.name);close();}
    catch(e){fail(describe(e));}finally{wait(false);}
  }
  return <div className="cn-stack" data-free-help="chooseAgent">
    {direct&&<section data-free-help="continuity" className="cn-card">
      <div className="fs-row"><b><ModelLabel id={direct.model}>{direct.label}</ModelLabel></b><button onClick={()=>guide('continuity')}>Guía del hilo</button></div>
      <p>{direct.turns>1?'Mismo hilo confirmado · '+direct.turns+' consultas':direct.turns?'Primera respuesta confirmada. El siguiente envío intentará continuar el hilo.':'Conversación nueva. Aún no se ha enviado nada.'}</p>
      {messages.length>0&&<details><summary>Últimas peticiones</summary><ol>{messages.map((s,i)=><li key={i}>{s}</li>)}</ol></details>}
      <button onClick={()=>{direct.stop();close();}}>Desconectar y volver al modo local</button>
    </section>}
    <h3>{direct?'Empezar otra conversación':'Elige el cliente de escritorio'}</h3>
    <p>Se usa la sesión del cliente elegido. La cuenta y el modelo se comprueban al enviar. No se usan claves de API.</p>
    <div className="cn-clients">{clients.map(c=>
      <button key={c.id} disabled={!c.available||busy} aria-pressed={provider===c.id} onClick={()=>void chooseProvider(c)}>
        <b><ModelLabel id={c.id}>{c.name}</ModelLabel></b><small>{!c.available?'No detectado':c.id==='codex'?'Consultar modelos':'Elegir modelo'}</small>
      </button>)}</div>
    {current&&!!current.models.length&&<label>Modelo solicitado
      <ModelPicker aria-label="Modelo solicitado" value={model} onChange={e=>select(e.target.value)}>{current.models.map(m=><ModelChoice key={m.id} value={m.id}>{m.name}</ModelChoice>)}</ModelPicker>
    </label>}
    <p>El cliente podría conservar el hilo y descontar uso de tu plan. Al abrir otro documento, vincularlo a otro proyecto o cambiar de agente, LIENZO deja de usar ese hilo.</p>
    <details><summary>Antigravity y otros clientes</summary><p>Usa el intercambio manual del encargo y la respuesta JSON. El envío directo requiere aislamiento y confirmación del cliente.</p></details>
    {problem&&<p role="alert">{problem}</p>}
    <button className="fs-primary" disabled={!model||busy} onClick={()=>void confirm()}>{busy?'Comprobando…':direct?'Empezar otro hilo':'Usar este agente'}</button>
  </div>;
}

export function Delivery({direct,choose,guide,drawing=false}:{direct?:StudioAgent;choose:()=>void;guide:Guide;drawing?:boolean}){
  const topic=drawing?'directDrawing':'directChat';
  return <div className="cn-card" data-free-help={topic}>
    <div className="fs-row"><strong>{direct?<ModelLabel id={direct.model}>{direct.label}</ModelLabel>:'Sin agente seleccionado'}</strong>
      <button onClick={()=>guide(topic)} aria-label="Ayuda del envío directo">?</button></div>
    {direct&&<p>{direct.turns>1?'Mismo hilo confirmado · '+direct.turns+' turnos.':direct.turns?'Se intentará continuar la conversación anterior.':'Consulta nueva.'} El cliente puede conservar el hilo.</p>}
    <button onClick={choose}>{direct?'Ver agente y conversación':'Elegir agente'}</button>
  </div>;
}
function when(t:string){return new Date(t).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short'});}
export function ProjectPanel({port,source,shot,binding,saved,restore,dirty,guide,close}:ProjectProps&{guide:Guide;close:()=>void}){
  const [items,list]=useState<Project11[]>([]),[id,select]=useState(''),[versions,set]=useState<Version11[]>([]);
  const [name,edit]=useState(''),[openNew,show]=useState(false),[busy,wait]=useState(true);
  const [include,scan]=useState(binding?.project.kind==='arconte');
  const [problem,fail]=useState(''),[status,say]=useState(''),[candidate,preview]=useState<Version11>();
  const sequence=useRef(0);
  const project=items.find(item=>item.id===id);
  const base=binding?.project.id===id?binding.version:undefined;
  const latest=versions.find(v=>v.documentId===base?.documentId);
  const old=!!base&&!!latest&&latest.revision!==base.revision;
  function begin(){const serial=++sequence.current;wait(true);fail('');say('');preview(undefined);return serial;}
  async function refresh(desktop:boolean,target='',newName=''){
    const serial=begin();
    try{
      if(newName){const created=await port.create(newName);target=created.id;edit('');show(false);}
      const all=await port.projects(desktop);
      if(sequence.current!==serial)return;
      scan(desktop);list(all);
      const next=all.find(p=>p.id===target)?.id??(port.fixed?all[0]?.id:undefined)??'';
      select(next);set([]);
      if(next){
        const rows=await port.versions(next);
        if(sequence.current===serial)set(rows);
      }
      if(newName)say('Proyecto creado. Comprueba el destino antes de agregar el diseño.');
    }catch(e){if(sequence.current===serial){select('');set([]);fail(describe(e));}}
    finally{if(sequence.current===serial)wait(false);}
  }
  useEffect(()=>{void refresh(include,binding?.project.id);return ()=>{sequence.current++;};},[]);
  async function commit(copy=false){
    if(!project||busy)return;
    const serial=begin();
    try{
      const version=await port.save(id,writeUnited(shot,source),base?{documentId:base.documentId,revision:base.revision,copy:copy||undefined}:undefined);
      if(sequence.current!==serial)return;
      saved({project,version});
      say(project.name+' · Versión '+version.revision+' verificada. Puedes volver al diseño.');
      set(await port.versions(id));
    }catch(e){
      fail(describe(e));
      try{set(await port.versions(id));}catch{set([]);}
    }finally{wait(false);}
  }
  async function load(){
    if(!candidate||!project||busy)return;
    const serial=begin();
    try{
      const item=await port.open(id,candidate.documentId,candidate.revision);
      if(sequence.current!==serial)return;
      if(item.version.sha256!==candidate.sha256)throw Error('La versión seleccionada cambió. Actualiza la lista.');
      restore(parseUnited(item.raw,source),{project,version:item.version});
      close();
    }catch(e){fail(describe(e));}finally{wait(false);}
  }
  return <div className="cn-stack" aria-busy={busy} data-free-help="project">
    <p>{port.fixed?'Las versiones se guardan en ARCONTE, dentro de este proyecto. La versión 1.0 y la carpeta del proyecto permanecen intactas.':
      'La copia se guarda en el registro de ARCONTE del perfil 1.1. La versión 1.0 y la carpeta del proyecto permanecen intactas.'}</p>
    <fieldset disabled={busy}>
      {!port.fixed&&<><label>Proyecto de destino<select aria-label="Proyecto de destino" value={id} onChange={e=>void refresh(include,e.target.value)}>
        <option value="">Elige un proyecto</option>{items.map(p=><option key={p.id} value={p.id}>{p.name} · {p.kind==='local'?'1.1':'ARCONTE'} · {p.id.slice(0,6)}</option>)}
      </select></label>
      <div className="cn-buttons"><button onClick={()=>show(!openNew)}>{openNew?'Cancelar creación':'Nuevo proyecto 1.1'}</button>
        <button onClick={()=>void refresh(!include,id)}>{include?'Solo perfil 1.1':'Ver proyectos de ARCONTE'}</button></div></>}
      {openNew&&<section className="cn-card"><label>Nombre del proyecto<input value={name} maxLength={100} placeholder="Mi estudio" onChange={e=>edit(e.target.value)}/></label>
        <button disabled={!name.trim()} onClick={()=>void refresh(include,'',name.trim())}>Crear proyecto</button></section>}
      {include&&<p>Los nombres de ARCONTE se consultan en modo lectura. Los documentos vinculados se abren desde LIENZO 1.1.</p>}
      {status&&<p role="status">{status}</p>}
      {project&&!candidate&&<>
        <section className="cn-card" data-free-help="attach">
          <div className="fs-row"><b>{shot.doc.name}</b><button onClick={()=>guide('attach')}>Guía de guardado</button></div>
          <p>{shot.doc.pages.length} pantallas · {Object.keys(shot.meta.paths).length} trazos · Destino «{project.name}»</p>
          <p>Se conserva el editable con sus imágenes y reglas. El chat, los permisos y los borradores quedan fuera.</p>
          {!base&&<p>Al vincular el documento, tendrás que volver a elegir agente para iniciar otro hilo.</p>}
          {old&&<div data-free-help="conflict"><p role="alert">Tienes la versión {base.revision}. La más reciente es la {latest.revision}. Guarda una copia o abre la última.</p>
            <button onClick={()=>guide('conflict')}>Guía de conflictos</button></div>}
          <button className="fs-primary" onClick={()=>void commit(old)}>{old?'Guardar una copia':base?'Guardar nueva versión':'Agregar al proyecto'}</button>
        </section>
      </>}
      {project&&<section data-free-help="versions">
        <div className="fs-row"><h3>Versiones en el proyecto</h3><button onClick={()=>guide('versions')}>Guía de versiones</button></div>
        {candidate?<section className="cn-card"><b>{candidate.name} · v{candidate.revision}</b><p>{candidate.pages} pantallas · {when(candidate.createdAt)}</p>
          <p>{dirty?'Hay cambios sin guardar. Al abrir se perderán esos cambios y el historial actual.':'Al abrir esta versión empezarás otro historial y otra conversación.'}</p>
          <div className="cn-buttons"><button className="fs-primary" onClick={()=>void load()}>{dirty?'Reemplazar y abrir':'Confirmar apertura'}</button>
            <button onClick={()=>preview(undefined)}>Cancelar</button></div></section>:
          !versions.length?<p>Aún no hay diseños guardados en este proyecto.</p>:
          <div className="cn-versions">{versions.map(v=><div className="fs-row" key={v.documentId+'-'+v.revision}>
            <div><b>{v.name} · v{v.revision}</b><small>{when(v.createdAt)} · {v.documentId.slice(0,6)}</small></div>
            <button onClick={()=>preview(v)}>Abrir versión</button></div>)}</div>}
      </section>}
    </fieldset>
    {busy&&<p role="status">Comprobando el registro…</p>}
    {problem&&<div data-free-help="conflict"><p role="alert">{problem}</p><button onClick={()=>guide('conflict')}>Cómo resolverlo</button></div>}
    <button onClick={close} disabled={busy}>Volver al diseño</button>
  </div>;
}
