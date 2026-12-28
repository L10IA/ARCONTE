import {useState} from 'react';
import type {FreeLayer,FreePage} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {gaps11,type Action11,type Gap11,type Line11,type Rect11,type Style11} from '../../../../../packages/core/src/lienzo-11-arrange.ts';
import {Field,Tone} from './fields.tsx';

const align:[Action11,string][]=[['left','Izquierda'],['center','Centro horizontal'],['right','Derecha'],['top','Arriba'],['middle','Centro vertical'],['bottom','Abajo']];
export function AlignButtons({run,disabled=false}:{run:(action:Action11)=>void;disabled?:boolean}){
  return <div className="fs-two" role="group" aria-label="Alinear">{align.map(([k,label])=>
    <button key={k} disabled={disabled} onClick={()=>run(k)}>{label}</button>)}</div>;
}
export function CopyTo({pages,page,disabled=false,copy}:{pages:readonly FreePage[];page:string;disabled?:boolean;copy:(id:string)=>void}){
  const others=pages.filter(p=>p.id!==page),[to,aim]=useState('');
  const target=others.some(p=>p.id===to)?to:others[0]?.id;
  if(!target)return null;
  return <div><label>Copiar a otra pantalla<select aria-label="Pantalla de destino de la copia" disabled={disabled} value={target} onChange={e=>aim(e.target.value)}>
    {others.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <button className="fs-link" disabled={disabled} onClick={()=>copy(target)}>Copiar aquí</button></div>;
}
export function ArrangePanel({list,pages,page,run,style,duplicate,remove,copy,single}:{
  list:FreeLayer[];pages:readonly FreePage[];page:string;run:(action:Action11)=>void;style:(value:Style11,key?:string)=>void;
  duplicate:()=>void;remove:()=>void;copy:(id:string)=>void;single:(id:string)=>void;
}){
  const free=list.filter(l=>!l.locked),locked=list.filter(l=>l.locked);
  const common=<K extends 'fill'|'color'|'size'|'radius'>(k:K)=>free.every(l=>l[k]===free[0]?.[k])?free[0]?.[k]:undefined;
  const [a,b]=list,gaps=list.length===2?gaps11(a!,[b!],{w:1e6,h:1e6}).filter(g=>g.side==='left'&&b!.x+b!.w<=a!.x||g.side==='right'&&b!.x>=a!.x+a!.w||
    g.side==='top'&&b!.y+b!.h<=a!.y||g.side==='bottom'&&b!.y>=a!.y+a!.h).filter(g=>g.side==='left'||g.side==='right'?b!.y<a!.y+a!.h&&b!.y+b!.h>a!.y:b!.x<a!.x+a!.w&&b!.x+b!.w>a!.x):[];
  return <div className="fs-several">
    <p>{free.length} piezas se pueden cambiar a la vez.</p>
    {locked.length>0&&<p role="status">Con candado, sin cambios · {locked.map(l=>l.name).join(', ')}</p>}
    {gaps.map(g=><p key={g.side}>Separación · {g.value} px</p>)}
    <h3>Alinear</h3><AlignButtons run={run} disabled={free.length<2}/>
    <h3>Repartir</h3><div className="fs-two"><button disabled={free.length<3} onClick={()=>run('row')}>En horizontal</button>
      <button disabled={free.length<3} onClick={()=>run('column')}>En vertical</button></div>
    <h3>Estilo común</h3>
    <fieldset disabled={!free.length}>
      <Tone label="Fondo común" value={common('fill')??''} change={fill=>style({fill},'fill')}/>
      <Tone label="Color común" value={common('color')??''} change={color=>style({color},'color')}/>
      <div className="fs-two"><Field label="Tamaño común" num value={common('size')??''} onApply={v=>style({size:Math.round(+v)})}/>
        <Field label="Radio común" num value={common('radius')??''} onApply={v=>style({radius:Math.round(+v)})}/></div>
    </fieldset>
    <CopyTo pages={pages} page={page} copy={copy} disabled={!free.length}/>
    <div className="fs-stack"><button disabled={!free.length} onClick={duplicate}>Duplicar selección</button>
      <button disabled={!free.length} onClick={remove}>Eliminar selección</button></div>
    <details><summary>Piezas elegidas · {list.length}</summary>{list.map(l=><button key={l.id} className="fs-list" onClick={()=>single(l.id)}><span>{l.name}</span></button>)}</details>
  </div>;
}
/** Guías y distancias mientras se mueve una pieza. Las medidas están en píxeles del documento. */
export function Guides({box,lines,gaps,doc,unit}:{box:Rect11;lines:readonly Line11[];gaps:readonly Gap11[];doc:{w:number;h:number};unit:number}){
  return <svg className="fs-guides" viewBox={'0 0 '+doc.w+' '+doc.h} aria-hidden="true">
    {lines.map(l=><line key={l.axis} data-guide={l.axis} strokeWidth={unit} {...(l.axis==='x'?{x1:l.at,x2:l.at,y1:l.from,y2:l.to}:{y1:l.at,y2:l.at,x1:l.from,x2:l.to})}/>)}
    {gaps.map(g=><g key={g.side} data-gap={g.side}><line className="fs-gap" strokeWidth={unit} x1={g.x1} x2={g.x2} y1={g.y1} y2={g.y2}/>
      <text x={(g.x1+g.x2)/2} y={(g.y1+g.y2)/2} fontSize={12*unit} strokeWidth={3*unit} textAnchor="middle" dominantBaseline="central">{g.value}</text></g>)}
    <rect className="fs-box" x={box.x} y={box.y} width={box.w} height={box.h} strokeWidth={unit}/>
  </svg>;
}
