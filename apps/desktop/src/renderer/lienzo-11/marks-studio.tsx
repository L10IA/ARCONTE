import {useRef,useState,type PointerEvent} from 'react';
import {strokeToPath11} from '../../../../../packages/core/src/lienzo-11-effects.ts';
import {freeLayer,type FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {applyMarks11,readMark11,type Mark11,type MarkAction11} from '../../../../../packages/core/src/lienzo-11-marks.ts';
import type {Shot11} from './motion-studio.tsx';
import {PageView} from './piece-look.tsx';
import type {motionHelp} from './motion-guidance.ts';

const actions={hide:'Ocultar la pieza',move:'Mover hasta el final del trazo',resize:'Ajustar al contorno',card:'Añadir una tarjeta',ignore:'No hacer nada'};
type Props={shot:Shot11;help:(key:keyof typeof motionHelp)=>void;
  review:(scope:'marks'|'sketch',doc:FreeDoc,title:string,details:string[],pick?:string)=>void};

export function MarksStudio({shot,help,review}:Props){
  const {doc}=shot,page=doc.pages.find(p=>p.id===shot.page)!;
  const [mode,turn]=useState<'marks'|'vector'>('marks');
  const [marks,draw]=useState<Mark11[]>([]),[choices,choose]=useState<MarkAction11[]>([]);
  const [live,trace]=useState<[number,number][]>([]),[problem,fail]=useState('');
  const stroke=useRef<{id:number;points:[number,number][]}|undefined>(undefined);
  function advance(e:PointerEvent<SVGSVGElement>){
    const s=stroke.current;
    if(!s||s.id!==e.pointerId)return;
    const box=e.currentTarget.getBoundingClientRect(),fit=(v:number,max:number)=>Math.max(0,Math.min(max,Math.round(v*max)));
    const p:[number,number]=[fit((e.clientX-box.left)/box.width,doc.w),fit((e.clientY-box.top)/box.height,doc.h)],last=s.points.at(-1);
    if(s.points.length>=2000||last&&Math.hypot(last[0]-p[0],last[1]-p[1])<2)return;
    s.points.push(p);trace([...s.points]);
  }
  function finish(e:PointerEvent,abort=false){
    const s=stroke.current;
    if(!s||s.id!==e.pointerId)return;
    stroke.current=undefined;trace([]);
    if(abort||s.points.length<2)return;
    const mark={points:s.points};
    if(mode==='vector'){draw([mark]);return;}
    if(marks.length>=20){fail('Aplica estos trazos antes de añadir otros.');return;}
    draw([...marks,mark]);choose([...choices,readMark11(page,mark).options[0]!]);fail('');
  }
  function clear(){draw([]);choose([]);fail('');}
  function submit(){
    try{
      if(mode==='marks'){const r=applyMarks11(doc,page.id,marks,choices);review('marks',r.next,'Marcas sobre la pantalla',r.details,shot.pick);return;}
      const s=strokeToPath11(marks[0]!.points),base=freeLayer('path',page,doc);
      const layer={...base,x:Math.min(s.x,doc.w-s.w),y:Math.min(s.y,doc.h-s.h),w:s.w,h:s.h,points:s.points,closed:s.closed};
      review('sketch',{...doc,pages:doc.pages.map(p=>p===page?{...p,layers:[...p.layers,layer]}:p)},'Añadir trazo vectorial',
        ['Puntos · '+s.points.length],layer.id);
    }catch(e){fail(e instanceof Error?e.message:'No se pudo interpretar el trazo.');}
  }
  return <div className="mo-split" data-free-help={mode}>
    <PageView doc={doc} page={page} width={420} height={560}>
      <svg className="mk-ink" role="img" aria-label="Pantalla para dibujar" viewBox={'0 0 '+doc.w+' '+doc.h} onPointerDown={e=>{
        if(e.button!==0||stroke.current)return;
        e.currentTarget.setPointerCapture(e.pointerId);stroke.current={id:e.pointerId,points:[]};advance(e);
      }} onPointerMove={advance} onPointerUp={e=>finish(e)} onPointerCancel={e=>finish(e,true)} onLostPointerCapture={e=>finish(e,true)}>
        {marks.map((m,i)=><polyline key={i} points={m.points.map(p=>p.join()).join(' ')}/>)}
        {live.length>0&&<polyline points={live.map(p=>p.join()).join(' ')}/>}
      </svg>
    </PageView>
    <div className="cn-stack">
      <div className="fs-row"><div className="cn-buttons" role="group" aria-label="Qué dibujar">
        <button data-free-help="marks" aria-pressed={mode==='marks'} onClick={()=>{turn('marks');clear();}}>Editar con marcas</button>
        <button data-free-help="vector" aria-pressed={mode==='vector'} onClick={()=>{turn('vector');clear();}}>Trazo vectorial</button></div>
        <button aria-label="Ayuda de dibujo" onClick={()=>help(mode)}>?</button></div>
      <p>{mode==='marks'?'Tacha una pieza para ocultarla, traza una línea desde ella para moverla o rodéala para ajustar su tamaño.':
        'Dibuja una línea o un contorno. Se simplifica y queda como una capa con puntos editables.'}</p>
      {mode==='marks'&&marks.map((m,i)=>{
        const reading=readMark11(page,m);
        return <div className="cn-card" key={i}><b>{i+1} · {reading.label}</b>
          <label>Acción<select aria-label="Acción" value={choices[i]} onChange={e=>choose(choices.map((c,n)=>n===i?e.target.value as MarkAction11:c))}>
            {reading.options.map(o=><option key={o} value={o}>{actions[o]}</option>)}</select></label></div>;
      })}
      {problem&&<p role="alert">{problem}</p>}
      <div className="cn-buttons"><button className="fs-primary" disabled={!marks.length} onClick={submit}>{mode==='marks'?'Revisar marcas':'Revisar trazo'}</button>
        <button disabled={!marks.length} onClick={()=>{draw(marks.slice(0,-1));choose(choices.slice(0,-1));}}>Quitar último trazo</button></div>
      <small>Sin puntero: mueve, oculta y ajusta piezas desde Propiedades, o inserta un Trazo y escribe sus puntos.</small>
    </div>
  </div>;
}
