import {Delivery,type Channel11} from './connected-studio.tsx';
import type {ConnectedTopic} from './connected-guidance.ts';
import {useEffect,useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {drawingBrief,interpretReply,boxInk,inkBox,interpretInk,newSheet,proposeDrawing,sketchKinds,visitExample,
  type Ink,type Sheet,type SketchKind} from '../../../../../packages/core/src/lienzo-11-drawing.ts';
import './sketch-studio.css';

type Props={
  doc:FreeDoc;pageId:string;reuse?:number[][];
  onPropose:(next:FreeDoc,focusPage:string,focusLayer:string|undefined,paths:Record<string,number[][]>,details:string[])=>void;
  channel?:Channel11;
  help:(topic:'sketch'|'interpret'|'drawingAgent'|ConnectedTopic)=>void;close:()=>void;
};
type State={sheets:Sheet[];index:number;selected:number;separate:boolean};
const unit=(v:number)=>Math.round(Math.min(1,Math.max(0,v))*10000)/10000;
const words:Record<SketchKind,string>={heading:'Título',text:'Descripción',email:'Correo electrónico',input:'Nombre',
  button:'Continuar',card:'Detalles de la visita',rect:'',ellipse:''};
export function SketchStudio({doc,pageId,onPropose,help,close,reuse,channel}:Props){
  const [busy,wait]=useState(false),[consent,allow]=useState(false);
  const inFlight=useRef<(()=>void)|undefined>(undefined);
  const direct=channel?.direct;
  useEffect(()=>()=>{inFlight.current?.();inFlight.current=undefined;},[]);
  const current=doc.pages.find(p=>p.id===pageId)!;
  const [state,set]=useState<State>(()=>({sheets:[newSheet('Boceto')],index:0,selected:-1,separate:current.layers.some(l=>!l.hidden)}));
  const {sheets,index,selected,separate}=state;
  const [history,past]=useState<State[]>([]);
  const [preview,show]=useState(false);
  const [intent,describe]=useState('');
  const [brief,prepare]=useState<{text:string;base:State}>();
  const [reply,answer]=useState('');
  const [warning,warn]=useState('');
  const [pending,render]=useState<number[][]>([]);
  const pointer=useRef<{id:number;points:number[][]}|null>(null);
  const sheet=sheets[index]!,active=sheet.inks[selected];
  const actual=!separate&&index===0;
  const pageName=(s:Sheet,i:number)=>i===0&&!separate?current.name:s.title;
  const destinations=[
    ...sheets.flatMap((s,i)=>i===index?[]:[{id:s.key,label:pageName(s,i)+' · Hoja '+(i+1)}]),
    ...doc.pages.filter(p=>(separate||p.id!==pageId)).map(p=>({id:p.id,label:p.name+' · Proyecto'}))
  ];
  function commit(next:State){
    past([state,...history].slice(0,40));set(next);warn('');show(false);
  }
  function update(patch:Partial<Sheet>,choose=selected,record=false){
    const next={...state,sheets:sheets.map((s,i)=>i===index?{...s,...patch}:s),selected:choose};
    if(record)commit(next);else{set(next);warn('');}
  }
  function edit(patch:Partial<Ink>){
    update({inks:sheet.inks.map((ink,i)=>i===selected?{...ink,...patch}:ink)});
  }
  function chooseKind(kind:SketchKind){
    if(!active)return;
    const clear=kind==='ellipse'||kind==='rect';
    edit({kind,text:clear?'':(active.text&&active.text!==words[active.kind]?active.text:words[kind]),
      target:kind==='button'?(active.target||destinations[0]?.id||''):'',reason:'Tipo elegido por ti.'});
  }
  function add(points:number[][]){
    if(sheet.inks.length>=32){warn('Ya hay 32 trazos. Añade otra hoja.');return;}
    try{
      const ink=interpretInk(points,doc);
      if(ink.kind==='button')ink.target=destinations[0]?.id??'';
      update({inks:[...sheet.inks,ink]},sheet.inks.length,true);
    }catch(e){warn((e as Error).message);}
  }
  function advance(e:PointerEvent<SVGSVGElement>){
    const stroke=pointer.current;
    if(stroke?.id!==e.pointerId)return;
    const r=e.currentTarget.getBoundingClientRect();
    const at=[unit((e.clientX-r.left)/r.width),unit((e.clientY-r.top)/r.height)];
    const last=stroke.points.at(-1);
    if(last&&Math.hypot(last[0]!-at[0]!,last[1]!-at[1]!)<.002)return;
    if(stroke.points.length>=256)stroke.points=stroke.points.filter((_,i)=>i%2===0);
    stroke.points.push(at);render([...stroke.points]);
  }
  function finish(e:PointerEvent<SVGSVGElement>,cancel=false){
    const stroke=pointer.current;
    if(stroke?.id!==e.pointerId)return;
    if(!cancel)advance(e);
    pointer.current=null;render([]);
    if(!cancel)add(stroke.points);
  }
  useEffect(()=>{allow(false);},[brief,state,direct?.turns]);
  useLayoutEffect(()=>{allow(false);answer('');if(direct)warn('');},[direct?.identity]);
  async function send(){
    if(!consent||!direct||busy||!brief||brief.base!==state)return;
    inFlight.current=direct.stop;
    wait(true);allow(false);answer('');warn('');
    try{
      const raw=await direct.send(brief.text,'drawing');
      if(!inFlight.current)return;
      answer(raw);accept(raw);
    }catch(e){warn(e instanceof Error?e.message:'No se recibió la propuesta.');}
    finally{inFlight.current=undefined;wait(false);}
  }
  function ask(){
    try{
      prepare({text:drawingBrief(sheets,intent),base:state});answer('');warn('');
    }catch(e){prepare(undefined);warn((e as Error).message);}
  }
  function accept(raw=reply){
    if(!brief||brief.base!==state){warn('El boceto cambió. Prepara el encargo otra vez.');return;}
    try{
      const result=interpretReply(sheets,raw);
      commit({...state,sheets:result,index:0,selected:0});
      show(true);prepare(undefined);answer('');
    }catch(e){warn((e as Error).message);}
  }
  function submit(){
    try{
      const result=proposeDrawing(doc,pageId,sheets,separate);
      onPropose(result.next,result.focusPage,result.focusLayer,result.paths,result.details);
    }catch(e){warn((e as Error).message);}
  }
  const points=(path:number[][])=>path.map(([x,y])=>x!*doc.w+','+y!*doc.h).join(' ');
  const width=Math.min(100,Math.max(50,100*doc.w/doc.h));
  const pencilY=.09+(sheet.inks.length%6)*.14;
  const sample=sheet.inks.length%6===0?[[.1,pencilY],[.84,pencilY]]:boxInk(.09,pencilY,.82,.09);

  return <div className="sk-root">
    <div className="sk-head" data-free-help="sketch">
      <div><h3>Dibuja una pieza por trazo</h3><p>Una línea arriba sugiere un título. Prueba un recuadro ancho abajo para un botón. Las reglas funcionan en tu equipo.</p></div>
      <button aria-label="Ayuda del boceto" className="fs-help" onClick={()=>help('sketch')}>?</button>
    </div>
    <div className="sk-grid" inert={busy}>
      <section className="sk-draw" data-free-help="sketch">
        <div className="sk-row">
          <button className="fs-primary" onClick={()=>add(sample)}>Añadir trazo</button>
          <button onClick={()=>commit({sheets:visitExample(),selected:0,index:0,separate:current.layers.some(l=>!l.hidden)})}>Ejemplo de visita</button>
          {reuse&&<button onClick={()=>add(reuse)}>Reutilizar trazo</button>}
          <button onClick={()=>{const prior=history[0];if(prior){set(prior);past(history.slice(1));warn('');show(false);}}} disabled={!history.length}>Deshacer trazo</button>
          <button onClick={()=>update({inks:[]},-1,true)} disabled={!sheet.inks.length}>Limpiar hoja</button>
        </div>
        <div className="sk-wrap">
          <div className="sk-paper" style={{width:width+'%',maxWidth:Math.round(420*doc.w/doc.h),aspectRatio:doc.w+'/'+doc.h}}>
            <svg aria-label="Hoja para dibujar" role="img" viewBox={'0 0 '+doc.w+' '+doc.h}
              onPointerDown={e=>{
                if(e.button!==0||preview||pointer.current)return;
                e.currentTarget.setPointerCapture(e.pointerId);
                pointer.current={id:e.pointerId,points:[]};advance(e);
              }}
              onPointerMove={advance} onPointerUp={e=>finish(e)} onPointerCancel={e=>finish(e,true)}
              onLostPointerCapture={e=>finish(e,true)}>
              {!preview&&sheet.inks.map((ink,i)=><polyline key={i} points={points(ink.points)} stroke={i===selected?'#1264cf':'#27374a'}/>)}
              {!!pending.length&&<polyline points={points(pending)} stroke="#cc5a29"/>}
            </svg>
            {!sheet.inks.length&&!pending.length&&<div className="sk-tip">Dibuja aquí o pulsa Añadir trazo</div>}
            {sheet.inks.map((ink,i)=>{
              const box=inkBox(ink,doc);
              const pos={left:100*box.x/doc.w+'%',top:100*box.y/doc.h+'%'};
              return preview?<div key={i} className={'sk-preview sk-'+ink.kind} style={{...pos,width:100*box.w/doc.w+'%',height:100*box.h/doc.h+'%'}}>
                {ink.kind!=='rect'&&ink.kind!=='ellipse'?ink.text:''}
              </div>:<span key={i} className="sk-badge" style={pos}>{i+1}</span>;
            })}
          </div>
        </div>
        <div className="sk-row">
          <button onClick={()=>show(!preview)} aria-pressed={preview} disabled={!sheet.inks.length}>{preview?'Volver a dibujar':'Ver propuesta'}</button>
          <small>{preview?'Vista aproximada de las piezas nuevas':sheet.inks.length+' de 32 trazos'}</small>
        </div>
      </section>
      <section className="sk-info" data-free-help="interpret">
        <div className="sk-head"><h3>Interpretar el boceto</h3>
          <button className="fs-help" aria-label="Ayuda de interpretación" onClick={()=>help('interpret')}>?</button></div>
        <label>Colocar en<select value={separate?'new':'current'} onChange={e=>{
          const separate=e.target.value==='new';
          commit({...state,separate,sheets:sheets.map(s=>({...s,inks:s.inks.map(i=>i.target===pageId?{...i,target:''}:i)}))});
        }}>
          <option value="current">Pantalla actual</option><option value="new">Pantallas nuevas</option>
        </select></label>
        <p>{separate?'Si hay espacio, se añadirán accesos de ida y vuelta desde «'+current.name+'».':'La primera hoja añade capas sobre «'+current.name+'». Se conservan las piezas existentes.'}</p>
        <div className="sk-row">
          {sheets.map((s,i)=><button key={s.key} aria-pressed={i===index} onClick={()=>{set({...state,index:i,selected:s.inks.length-1});warn('');show(false);}}>Hoja {i+1}</button>)}
          <button disabled={sheets.length>=8} onClick={()=>commit({...state,sheets:[...sheets,newSheet('Pantalla '+(sheets.length+1))],index:sheets.length,selected:-1})}>Añadir hoja</button>
          {index>0&&<button onClick={()=>commit({...state,index:0,selected:0,sheets:sheets.filter(s=>s!==sheet).map(s=>({...s,
            inks:s.inks.map(i=>i.target===sheet.key?{...i,target:''}:i)}))})}>Quitar hoja</button>}
        </div>
        {!actual&&<label>Nombre de hoja<input type="text" maxLength={50} value={sheet.title} onChange={e=>update({title:e.target.value})}/></label>}
        {!!sheet.inks.length&&<label>Trazo<select value={selected} onChange={e=>set({...state,selected:Number(e.target.value)})}>
          {sheet.inks.map((ink,i)=><option key={i} value={i}>{i+1} · {sketchKinds[ink.kind]} · {ink.text.slice(0,24)}</option>)}
        </select></label>}
        {active?<div className="sk-edit">
          <label>Tipo de pieza<select value={active.kind} onChange={e=>chooseKind(e.target.value as SketchKind)}>
            {Object.entries(sketchKinds).map(([id,name])=><option key={id} value={id}>{name}</option>)}
          </select></label>
          <p role="status">{active.reason}</p>
          {active.kind!=='rect'&&active.kind!=='ellipse'&&<label>Texto de pieza<input type="text" value={active.text} maxLength={160} onChange={e=>edit({text:e.target.value})}/></label>}
          {active.kind==='button'&&<label>Destino del botón<select value={active.target} onChange={e=>edit({target:e.target.value})}>
            <option value="">Selecciona otra hoja o pantalla</option>
            {destinations.map(d=><option key={d.id} value={d.id}>{d.label}</option>)}
          </select></label>}
          <button onClick={()=>update({inks:sheet.inks.filter((_,i)=>i!==selected)},Math.min(selected,sheet.inks.length-2),true)}>Quitar trazo</button>
        </div>:<p>Prueba el ejemplo de dos hojas o empieza con un trazo. Puedes cambiar el tipo y el contenido antes de aplicarlos.</p>}
      </section>
    </div>
    <details className="sk-agent" data-free-help="drawingAgent">
      <summary>Interpretar con un agente</summary>
      <div className="sk-head"><p>Comparte una descripción de los trazos con tu agente. Revisa el contenido antes de copiarlo.</p>
        <button aria-label="Guía del boceto con agente" onClick={()=>help('drawingAgent')}>?</button></div>
      <fieldset disabled={busy}>
      {channel&&<Delivery {...channel} drawing guide={help}/>}
      <label>Objetivo del boceto<textarea rows={2} maxLength={600} value={intent} placeholder="Quiero un formulario de visita y una confirmación."
        onChange={e=>{describe(e.target.value);prepare(undefined);answer('');warn('');}}/></label>
      <button onClick={ask}>Preparar encargo del boceto</button>
      {brief&&brief.base!==state&&<p>El boceto cambió. Vuelve a preparar el encargo antes de continuar.</p>}
      {brief&&brief.base===state&&<>
        <label>Encargo del boceto<textarea aria-label="Encargo del boceto" readOnly rows={4} value={brief.text} onFocus={e=>e.target.select()}/></label>
        <p>Copia el texto en el cliente que elijas. Pega aquí su respuesta para probarla sin aplicarla al documento.</p>
        {direct&&<><label className="fs-check"><input type="checkbox" checked={consent} onChange={e=>allow(e.target.checked)}/>Autorizo este envío a {direct.label} para interpretar los trazos.</label>
          <button className="fs-primary" disabled={!consent} onClick={()=>void send()}>Enviar boceto al agente</button></>}
        <label>Propuesta JSON del boceto<textarea rows={3} maxLength={32768} value={reply} onChange={e=>answer(e.target.value)}/></label>
        <button disabled={!reply.trim()} onClick={()=>accept()}>Ver interpretación del agente</button>
      </>}
      </fieldset>
      {busy&&<button onClick={()=>direct?.stop()}>Detener espera</button>}
    </details>
    {busy&&<p role="status">Esperando al agente. Cerrar descarta la respuesta. El encargo ya enviado puede consumir cuota.</p>}
    {warning&&<p className="sk-error" role="alert">{warning}</p>}
    <div className="sk-row sk-actions">
      <button onClick={close}>Cancelar</button><button className="fs-primary" disabled={busy||!sheets.some(s=>s.inks.length)} onClick={submit}>Revisar capas</button>
    </div>
  </div>;
}
