import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {wordless11,type FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {agentBrief,agentChat,chatLayer,localChat,type ChatPlan} from '../../../../../packages/core/src/lienzo-11-chat.ts';
import {Delivery,type Channel11} from './connected-studio.tsx';
import type {ConnectedTopic} from './connected-guidance.ts';
import './chat-studio.css';

interface Props {
  doc:FreeDoc;
  pageId:string;
  layerId?:string;
  onPropose:(next:FreeDoc,details:string[])=>void;
  channel?:Channel11;
  help:(topic:'chat'|'agent'|ConnectedTopic)=>void;
  close:()=>void;
  request?:(prompt:string)=>Promise<string>;
}
export function ChatStudio({doc,pageId,layerId,onPropose,help,close,request,channel}:Props){
  const inFlight=useRef<(()=>void)|undefined>(undefined);
  const active=channel?.direct;
  const submit=active?(prompt:string)=>active.send(prompt,'chat'):request;
  const [mode,switchTo]=useState<'chat'|'agent'>('chat');
  const [instruction,type]=useState('');
  const [reply,edit]=useState('');
  const [exact,prepare]=useState('');
  const [plan,propose]=useState<ChatPlan>();
  const [message,tell]=useState(''),[error,fail]=useState('');
  const [busy,wait]=useState(false);
  const [consent,allow]=useState(false);
  const ticket=useRef(0);
  const input=useRef<HTMLTextAreaElement>(null),outgoing=useRef<HTMLTextAreaElement>(null);
  const action=useRef<HTMLButtonElement>(null);
  const local=mode==='chat';
  useEffect(()=>{allow(false);},[active?.turns]);
  useLayoutEffect(()=>{
    allow(false);propose(undefined);edit('');tell('');
    if(active)fail('');
  },[active?.identity]);
  useEffect(()=>()=>{inFlight.current?.();},[]);
  function clear(){
    propose(undefined);fail('');tell('');allow(false);
  }
  function reset(){
    clear();edit('');prepare('');ticket.current++;wait(false);
  }
  useEffect(()=>{
    reset();type('');
    return ()=>{ticket.current++;};
  },[doc,pageId,layerId]);
  useEffect(()=>{if(plan)action.current?.focus();},[plan]);
  let layer;
  try{layer=chatLayer(doc,pageId,layerId);}catch(err){
    return <div className="fc-chat" data-free-help="chat">
      <p role="alert">{(err as Error).message}</p>
      <div className="fc-row"><button onClick={close}>Volver al diseño</button><button onClick={()=>help('chat')}>Ver guía de chat</button></div>
    </div>;
  }
  const shapes=wordless11(layer.kind);
  const page=doc.pages.find(p=>p.id===pageId)!;
  const target=doc.pages.find(p=>p.id!==pageId&&p.id!==layer.target&&
    doc.pages.filter(s=>s.name===p.name).length===1&&!/["«»“”]/.test(p.name));
  const examples=[
    !shapes&&'Texto "Reservar ahora", fondo #235245 y tamaño 18',
    layer.kind!=='image'&&'Fondo azul',
    !shapes&&'Color blanco',
    layer.kind!=='ellipse'&&'Radio 16',
    layer.x+layer.w+8<=doc.w?'Mueve 8 px a la derecha':'Centra horizontalmente',
    layer.kind==='button'&&target&&'Enlaza a «'+target.name+'»'
  ].filter((s):s is string=>!!s);
  const showError=(err:unknown)=>fail(err instanceof Error?err.message:'No se pudo interpretar el cambio.');
  function command(value:string){reset();type(value);}
  function begin(){
    clear();
    try{
      if(local)propose(localChat(doc,pageId,layerId,instruction));
      else prepare(agentBrief(doc,pageId,layerId,instruction));
    }catch(err){showError(err);}
  }
  function validate(text:string){
    clear();
    try{propose(agentChat(doc,pageId,layerId,text));}
    catch(err){showError(err);}
  }
  async function copy(){
    outgoing.current?.select();
    const serial=ticket.current;
    try{
      await navigator.clipboard.writeText(exact);
      if(serial===ticket.current)tell('Encargo copiado. Pégalo solo en el agente que hayas elegido.');
    }catch{
      if(serial===ticket.current)tell('El texto está seleccionado. Usa Ctrl + C o la opción Copiar.');
    }
  }
  async function send(){
    if(!submit||!consent||!exact||busy)return;
    const serial=++ticket.current;
    clear();wait(true);edit('');
    try{
      inFlight.current=active?.stop;
      const response=await submit(exact);
      if(serial!==ticket.current)return;
      if(typeof response!=='string'||response.length>16384){fail('La respuesta no cumple el formato esperado.');return;}
      edit(response);validate(response);
    }catch(e){
      if(serial===ticket.current)fail(e instanceof Error?e.message:'No se recibió la propuesta. Vuelve al chat local o elige otro cliente.');
    }finally{inFlight.current=undefined;if(serial===ticket.current)wait(false);}
  }
  return <div className="fc-chat" data-free-help={mode}>
    <div className="fc-row">
      <div className="fc-scope"><small>Solo esta capa · {page.name}</small><strong>{layer.name}</strong></div>
      <button aria-label={local?'Guía de chat local':'Guía del agente'} data-free-help={mode} onClick={()=>help(mode)}>?</button>
    </div>
    <fieldset disabled={busy}>
      <div className="fc-row">
        <button aria-pressed={local} data-free-help="chat" onClick={()=>{if(!local){reset();switchTo('chat');}}}>Chat local</button>
        <button aria-pressed={!local} data-free-help="agent" onClick={()=>{if(local){reset();switchTo('agent');}}}>Con agente</button>
      </div>
      {local?<p>Usa instrucciones breves en español o inglés. El intérprete local entiende los ejemplos y combina cambios separados por comas. No hay envíos.</p>:
        <p>Prepara un encargo de texto y estilo. Podrás revisar los datos antes de compartirlos. La imagen, los enlaces y las otras capas quedan fuera.</p>}
      {!local&&channel&&<Delivery {...channel} guide={help}/>}
      {!local&&layer.kind==='image'?<p role="status">El agente trabaja con texto y estilo. Para mover o redimensionar una foto, elige Chat local.</p>:<>
        <label>Instrucción<textarea ref={input} aria-label="Instrucción" rows={2} value={instruction}
          maxLength={2000} onChange={e=>command(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing){e.preventDefault();begin();}}}
          placeholder={local?examples[0]:'Haz la etiqueta más breve sin cambiar su intención.'}/></label>
        {local&&<div className="fc-examples">{examples.map(value=>
          <button key={value} onClick={()=>{command(value);input.current?.focus();}}>{value}</button>)}</div>}
        <div className="fc-row"><button className="fs-primary" disabled={!instruction.trim()} onClick={begin}>
          {local?'Preparar cambios':'Preparar encargo'}
        </button><small>Ctrl + Enter</small></div>
        {local?<details><summary>Más instrucciones</summary>
          <p>Prueba «Ancho 200, alto 64», «X 24, Y 40», «Centra verticalmente» o «Mueve 8 px abajo». En una pieza con texto, prueba «Alinea al centro» o «Color #142d32».</p>
          <p>Para conservar comas y la palabra «y», escribe la etiqueta entre comillas. Para cambiar la ruta de un botón, usa Enlaza a "Nombre de pantalla".</p>
        </details>:<>
          {exact&&<div className="fc-exact">
            <label>Encargo exacto<textarea ref={outgoing} aria-label="Encargo exacto" readOnly rows={5} value={exact}/></label>
            <small>Comprueba que no incluya información privada. Copiar coloca el texto en el portapapeles.</small>
            <div className="fc-row"><button onClick={()=>void copy()}>Copiar encargo</button></div>
            {submit?<><label className="fs-check">
              <input type="checkbox" checked={consent} onChange={e=>allow(e.target.checked)}/>
              Autorizo este envío a {active?.label??'mi agente'} para una propuesta.
            </label>
              <div className="fc-row"><button disabled={!consent} onClick={()=>void send()}>Enviar al agente</button></div></>:
              <p>{channel?'Elige un agente para enviar directamente.':'Esta vista funciona sin conexión.'} También puedes copiar el encargo y pegar aquí la respuesta.</p>}
          </div>}
          <label>Respuesta JSON<textarea rows={3} aria-label="Respuesta JSON" value={reply} maxLength={16384}
            placeholder='{"changes":{"Fondo 1":"#235245"}}' onChange={e=>{clear();edit(e.target.value);}}/></label>
          <div className="fc-row"><button disabled={!reply.trim()} onClick={()=>validate(reply)}>Validar respuesta</button></div>
        </>}
      </>}
    </fieldset>
    {busy&&active&&<button onClick={active.stop}>Detener espera</button>}
    {error&&<p className="fc-alert" role="alert">{error}</p>}
    {(message||busy)&&<p role="status">{busy?'Esperando la respuesta. Cerrar esta ventana descarta la respuesta, pero no cancela el envío.':message}</p>}
    {plan&&<div className="fc-diff">
      <b>Antes y después</b>
      <ul aria-live="polite">{plan.details.map(line=><li key={line}>{line}</li>)}</ul>
      <small>La capa sigue intacta. Podrás confirmar o descartar el cambio en la revisión.</small>
      <div className="fc-row">
        <button ref={action} className="fs-primary" onClick={()=>onPropose(plan.next,plan.details)}>Revisar en el documento</button>
        <button onClick={clear}>Descartar propuesta</button>
      </div>
    </div>}
  </div>;
}
