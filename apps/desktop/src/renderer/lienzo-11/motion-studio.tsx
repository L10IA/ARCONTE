import {useEffect,useMemo,useState} from 'react';
import type {Context11,Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {cost11,ease11,entrances11,motionFromText11,motionProblem11,pose11,presets11,triggers11,
  type Ease11,type Entrance11,type Frame11,type Motion11} from '../../../../../packages/core/src/lienzo-11-motion.ts';
import {Field,Slide} from './fields.tsx';
import {PageView} from './piece-look.tsx';
import type {motionHelp} from './motion-guidance.ts';
import './motion-studio.css';

type Topic=keyof typeof motionHelp;
export type Shot11=Work11&{page:string;pick?:string};
/** Guarda un cambio propio que se puede deshacer. Devuelve el motivo si no se pudo. */
export type Keep11=(doc:FreeDoc,meta:Context11)=>string;
type Props={shot:Shot11;keep:Keep11;help:(key:Topic)=>void};

const triggers={enter:'Al entrar en la pantalla',hover:'Al pasar el puntero o recibir el foco',press:'Al pulsar',scroll:'Al desplazar'};
const entrances={fade:'Aparecer',slide:'Deslizar',rise:'Subir',zoom:'Acercar'};
const curves:Record<string,{name:string;ease:Ease11}>={soft:{name:'Suave',ease:{curve:[.2,.7,.2,1]}},linear:{name:'Lineal',ease:{curve:[0,0,1,1]}},
  accelerate:{name:'Acelerar',ease:{curve:[.5,0,1,.5]}},brake:{name:'Frenar',ease:{curve:[0,.5,.3,1]}},spring:{name:'Muelle',ease:{spring:{stiffness:180,damping:12}}}};
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const total=(m:Motion11)=>m.delay+m.duration*m.repeat;
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo preparar el movimiento.';
const bound=(v:string,lo:number,hi:number)=>Math.max(lo,Math.min(hi,Math.round(Number(v)||0)));

/** Reloj de la vista. Se detiene al terminar y nunca empieza por su cuenta. */
function useClock(end:number){
  const [ms,seek]=useState(end),[speed,play]=useState(0);
  useEffect(()=>{
    if(!speed)return;
    let frame=0,last=performance.now(),now=0;
    const step=(t:number)=>{
      now+=Math.max(0,t-last)*speed;last=t;seek(Math.min(end,now));
      if(now<end)frame=requestAnimationFrame(step);else play(0);
    };
    frame=requestAnimationFrame(step);
    return ()=>cancelAnimationFrame(frame);
  },[speed,end]);
  return {ms:Math.min(ms,end),seek:(n:number)=>{play(0);seek(n);},play,playing:speed>0};
}
function Curve({ease}:{ease:Ease11}){
  const line=Array.from({length:51},(_,i)=>(10+i*2.2).toFixed(1)+','+(95-ease11(ease,i/50)*75).toFixed(2)).join(' ');
  return <svg className="mo-curve" viewBox="0 0 130 110" role="img" aria-label="Curva de aceleración"><path d="M10 95H120M10 20H120" stroke="#3e4956"/>
    <polyline points={line} fill="none" stroke="#8ec7ff" strokeWidth="3"/></svg>;
}

function PieceMotion({shot,keep,help}:Props){
  const {doc,meta}=shot,page=doc.pages.find(p=>p.id===shot.page)!;
  const choices=page.layers.filter(l=>!l.hidden&&!l.locked);
  const [id,aim]=useState(choices.find(l=>l.id===shot.pick)?.id??choices[0]?.id??'');
  const layer=choices.find(l=>l.id===id);
  const [draft,set]=useState<Motion11|undefined>(layer?.motion);
  const [frame,pick]=useState(0),[phrase,write]=useState(''),[name,title]=useState('');
  const [speed,tempo]=useState(1),[reduced,reduce]=useState(false);
  const [notice,say]=useState(''),[problem,fail]=useState('');
  const changed=!same(draft,layer?.motion),trouble=draft?motionProblem11(draft):'';
  const clock=useClock(draft&&!trouble?total(draft):1);
  const cost=useMemo(()=>cost11({...doc,pages:doc.pages.map(p=>p.id===page.id?{...p,layers:p.layers.map(l=>l.id===id?{...l,motion:trouble?undefined:draft}:l)}:p)}),
    [doc,page.id,id,draft,trouble]);
  if(!layer)return <p role="status">Añade una pieza visible y sin candado para animarla.</p>;
  const library=meta.motions??[],current=draft?.frames[frame],last=!!draft&&frame===draft.frames.length-1;
  const spring=draft&&'spring' in draft.ease?draft.ease.spring:undefined,curve=draft&&'curve' in draft.ease?draft.ease.curve:undefined;
  const curveName=Object.entries(curves).find(([k,c])=>spring?k==='spring':same(c.ease,draft?.ease))?.[0]??'own';
  function edit(next:Motion11|undefined){set(next);say('');fail('');if(next&&frame>=next.frames.length)pick(0);}
  const frames=(list:Frame11[])=>edit({...draft!,frames:list});
  const part=(values:Partial<Frame11>)=>frames(draft!.frames.map((f,i)=>i===frame?{...f,...values}:f));
  function choose(next:string){aim(next);set(choices.find(l=>l.id===next)?.motion);pick(0);say('');fail('');}
  function add(){
    const m=draft!,now=Math.round(Math.max(0,clock.ms-m.delay)%m.duration/m.duration*100);
    const beside=m.frames[frame+1]??m.frames[frame-1]!;
    const at=m.frames.some(f=>f.at===now)||now<=0||now>=100?Math.round((m.frames[frame]!.at+beside.at)/2):now;
    if(m.frames.length>=8||m.frames.some(f=>f.at===at)){fail('Mueve el momento a un espacio libre. Caben ocho fotogramas.');return;}
    const p=pose11({...m,delay:0,repeat:1},at/100*m.duration);
    const made:Frame11={at,x:Math.round(p.x),y:Math.round(p.y),scale:Math.round(p.scale),rotate:Math.round(p.rotate),opacity:Math.round(Math.max(0,Math.min(100,p.opacity)))};
    const list=[...m.frames,made].sort((a,b)=>a.at-b.at);
    frames(list);pick(list.indexOf(made));
  }
  function store(next:typeof library,message:string){
    const {motions:_,...rest}=meta,error=keep(doc,next.length?{...rest,motions:next}:rest);
    fail(error);say(error?'':message);
  }
  function save(){
    const pages=doc.pages.map(p=>p.id===page.id?{...p,layers:p.layers.map(l=>{
      if(l.id!==id)return l;
      const {motion:_,...rest}=l;
      return draft?{...rest,motion:draft}:rest;
    })}:p);
    const error=keep({...doc,pages},meta);
    fail(error);say(error?'':'Movimiento guardado.');
  }
  return <div className="mo-split">
    <div className="cn-stack">
      <PageView doc={doc} page={page} width={300} poses={draft&&!trouble&&!reduced?{[id]:pose11(draft,clock.ms)}:{}}/>
      <div className="cn-buttons"><button className="fs-primary" disabled={!draft||!!trouble||reduced}
        onClick={()=>clock.play(clock.playing?0:speed)}>{clock.playing?'Detener':'Reproducir'}</button></div>
      <label>Velocidad<select aria-label="Velocidad" value={speed} onChange={e=>{tempo(Number(e.target.value));clock.play(0);}}>
        <option value={1}>Normal</option><option value={.5}>Lenta · 0,5×</option><option value={.25}>Muy lenta · 0,25×</option><option value={.1}>Detalle · 0,1×</option></select></label>
      <label className="fs-check"><input type="checkbox" checked={reduced} onChange={e=>{reduce(e.target.checked);clock.play(0);}}/>Ver con movimiento reducido</label>
      {reduced?<small>Quien reduce el movimiento en su equipo ve el diseño quieto.</small>:
        <small>Piezas con movimiento · {cost.moving}. A la vez · {cost.together}.</small>}
      {cost.warnings.map(w=><p key={w} role="alert">{w}</p>)}
    </div>
    <div className="cn-stack">
      <label>Pieza<select aria-label="Pieza" value={id} disabled={changed} onChange={e=>choose(e.target.value)}>{choices.map(l=><option key={l.id} value={l.id}>{l.name}{l.motion?' ●':''}</option>)}</select></label>
      <div className="cn-card" data-free-help="motionText">
        <label>Describe el movimiento<input type="text" maxLength={300} value={phrase} onChange={e=>write(e.target.value)} placeholder="Que aparezca desde abajo en 600 ms"/></label>
        <div className="cn-buttons"><button disabled={!phrase.trim()} onClick={()=>{try{edit(motionFromText11(phrase));pick(0);}catch(e){fail(describe(e));}}}>Preparar movimiento</button>
          <button aria-label="Guía para describir un movimiento" onClick={()=>help('motionText')}>?</button></div>
      </div>
      <label>Partir de<select aria-label="Partir de" value="" onChange={e=>{
        const [from,key='']=e.target.value.split(':');
        const found=from==='p'?presets11[key]?.motion:library[Number(key)]?.motion;
        if(found){edit(structuredClone(found));pick(0);}
      }}><option value="">Elige un movimiento</option>
        {library.length>0&&<optgroup label="Guardados en el documento">{library.map((m,i)=><option key={m.name} value={'l:'+i}>{m.name}</option>)}</optgroup>}
        <optgroup label="Incluidos">{Object.entries(presets11).map(([k,m])=><option key={k} value={'p:'+k}>{m.name}</option>)}</optgroup></select></label>
      {!draft&&<p>Esta pieza no tiene movimiento.</p>}
      {draft&&<>
        <label>Cuándo<select aria-label="Cuándo" value={draft.on} onChange={e=>edit({...draft,on:e.target.value as Motion11['on']})}>
          {triggers11.map(t=><option key={t} value={t}>{triggers[t]}</option>)}</select></label>
        <div className="mo-fields">
          <Field num label="Duración, ms" value={draft.duration} onApply={v=>edit({...draft,duration:bound(v,80,4000)})}/>
          <Field num label="Retraso, ms" value={draft.delay} onApply={v=>edit({...draft,delay:bound(v,0,3000)})}/>
          <Field num label="Repeticiones" value={draft.repeat} onApply={v=>edit({...draft,repeat:bound(v,1,10)})}/>
        </div>
        <div data-free-help="timeline">
          <div className="fs-row"><b>Línea de tiempo</b><button aria-label="Guía de la línea de tiempo" onClick={()=>help('timeline')}>?</button></div>
          <div className="mo-track"><i style={{left:Math.max(0,Math.min(100,(clock.ms-draft.delay)/draft.duration*100))+'%'}}/>
            {draft.frames.map((f,i)=><button key={i} style={{left:f.at+'%'}} aria-pressed={i===frame} aria-label={'Fotograma '+(i+1)}
              onClick={()=>{pick(i);clock.seek(draft.delay+f.at/100*draft.duration);}}>{i+1}</button>)}</div>
          <Slide label="Momento" unit=" ms" min={0} max={trouble?1:total(draft)} value={Math.round(clock.ms)} change={clock.seek}/>
          {current&&<div className="mo-fields">
            <Field num label="En, %" disabled={frame===0||last} value={current.at} onApply={v=>part({at:bound(v,1,99)})}/>
            <Field num label="Mover X" disabled={last} value={current.x} onApply={v=>part({x:bound(v,-600,600)})}/>
            <Field num label="Mover Y" disabled={last} value={current.y} onApply={v=>part({y:bound(v,-600,600)})}/>
            <Field num label="Escala, %" disabled={last} value={current.scale} onApply={v=>part({scale:bound(v,10,300)})}/>
            <Field num label="Giro, °" disabled={last} value={current.rotate} onApply={v=>part({rotate:bound(v,-360,360)})}/>
            <Field num label="Opacidad, %" disabled={last} value={current.opacity} onApply={v=>part({opacity:bound(v,0,100)})}/>
          </div>}
          {last&&<small>El último fotograma es el diseño en reposo. Cámbialo en el lienzo.</small>}
          <div className="cn-buttons"><button onClick={add}>Añadir fotograma</button>
            <button disabled={frame===0||last||draft.frames.length<3} onClick={()=>{frames(draft.frames.filter((_,i)=>i!==frame));pick(0);}}>Quitar fotograma</button></div>
        </div>
        <div className="cn-card" data-free-help="easing">
          <div className="fs-row"><label>Aceleración<select aria-label="Aceleración" value={curveName} onChange={e=>{const c=curves[e.target.value];if(c)edit({...draft,ease:structuredClone(c.ease)});}}>
            {Object.entries(curves).map(([k,c])=><option key={k} value={k}>{c.name}</option>)}<option value="own" disabled>Personalizada</option></select></label>
            <Curve ease={draft.ease}/><button aria-label="Guía de aceleración" onClick={()=>help('easing')}>?</button></div>
          {curve&&<div className="mo-fields">{['Inicio X','Inicio Y','Final X','Final Y'].map((label,i)=><Field key={label} num label={label} value={curve[i]!} onApply={v=>{
            const n=Number(v),next=[...curve] as typeof curve;
            if(!Number.isFinite(n))return;
            next[i]=Math.round(Math.max(i%2?-1:0,Math.min(i%2?2:1,n))*100)/100;edit({...draft,ease:{curve:next}});
          }}/>)}</div>}
          {spring&&<><Slide label="Rigidez" min={20} max={600} value={spring.stiffness} change={stiffness=>edit({...draft,ease:{spring:{...spring,stiffness}}})}/>
            <Slide label="Amortiguación" min={4} max={60} value={spring.damping} change={damping=>edit({...draft,ease:{spring:{...spring,damping}}})}/></>}
        </div>
        <details data-free-help="motionLibrary"><summary>Biblioteca del documento · {library.length}</summary>
          <label>Nombre del movimiento<input type="text" maxLength={60} value={name} onChange={e=>title(e.target.value)}/></label>
          <div className="cn-buttons"><button disabled={!name.trim()||!!trouble||library.length>=30}
            onClick={()=>store([...library.filter(m=>m.name!==name.trim()),{name:name.trim(),motion:draft}],'Guardado en la biblioteca.')}>Guardar este movimiento</button>
            <button aria-label="Guía de la biblioteca" onClick={()=>help('motionLibrary')}>?</button></div>
          {library.map(m=><div className="fs-row" key={m.name}><span>{m.name}</span><button onClick={()=>store(library.filter(v=>v!==m),'Retirado de la biblioteca.')}>Retirar</button></div>)}
        </details>
      </>}
      {trouble&&<p role="alert">{trouble}</p>}{problem&&<p role="alert">{problem}</p>}{notice&&<p role="status">{notice}</p>}
      <div className="cn-buttons"><button className="fs-primary" disabled={!changed||!!trouble} onClick={save}>Aplicar a la pieza</button>
        <button disabled={!changed} onClick={()=>edit(layer.motion)}>Descartar cambios</button>
        <button disabled={!draft} onClick={()=>edit(undefined)}>Quitar movimiento</button></div>
    </div>
  </div>;
}

function PageMotion({shot,keep}:Pick<Props,'shot'|'keep'>){
  const {doc,meta}=shot,[id,aim]=useState(shot.page),page=doc.pages.find(p=>p.id===id)??doc.pages[0]!;
  const [every,all]=useState(false),[problem,fail]=useState('');
  const enter=page.enter;
  function set(next:Entrance11|undefined){
    fail(keep({...doc,pages:doc.pages.map(p=>{
      if(p!==page&&!every)return p;
      const {enter:_,...rest}=p;
      return next?{...rest,enter:next}:rest;
    })},meta));
  }
  return <div className="cn-stack">
    <p>Se ve al llegar desde otra pantalla, en Probar y en la entrega HTML o React.</p>
    <label>Pantalla<select aria-label="Pantalla" value={page.id} onChange={e=>aim(e.target.value)}>{doc.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label className="fs-check"><input type="checkbox" checked={every} onChange={e=>all(e.target.checked)}/>Aplicar el siguiente cambio a todas las pantallas</label>
    <label>Transición<select aria-label="Transición" value={enter?.kind??''} onChange={e=>set(e.target.value?{kind:e.target.value as Entrance11['kind'],duration:enter?.duration??280}:undefined)}>
      <option value="">Sin transición</option>{entrances11.map(k=><option key={k} value={k}>{entrances[k]}</option>)}</select></label>
    {enter&&<Field num label="Duración, ms" value={enter.duration} onApply={v=>set({...enter,duration:bound(v,80,1200)})}/>}
    {problem&&<p role="alert">{problem}</p>}
    <small>Cada cambio se puede deshacer en el estudio.</small>
  </div>;
}
export function MotionStudio({shot,keep,help}:Props){
  const tabs={motion:'Pieza',transition:'Pantalla'} as const;
  const [tab,show]=useState<keyof typeof tabs>('motion');
  return <div className="cn-stack" data-free-help={tab}>
    <div className="fs-row"><div className="cn-buttons" role="group" aria-label="Qué animar">{(Object.keys(tabs) as (keyof typeof tabs)[]).map(k=>
      <button key={k} data-free-help={k} aria-pressed={k===tab} onClick={()=>show(k)}>{tabs[k]}</button>)}</div>
      <button aria-label="Ayuda de animación" onClick={()=>help(tab)}>?</button></div>
    {tab==='motion'?<PieceMotion {...{shot,keep,help}}/>:<PageMotion {...{shot,keep}}/>}
  </div>;
}
