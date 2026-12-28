import {useMemo,useState} from 'react';
import {resizeProposal,resizeTargets,type ResizeTarget} from '../../../../../packages/core/src/lienzo-11-resize.ts';
import type {Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {StaticPage} from './trial.tsx';

type Frame={key:string;title:string;work?:Work11;problem?:string};
/** Todas las pantallas juntas, o una pantalla en los tres tamaños. No cambia el documento. */
export function Overview({shot,open}:{shot:Work11&{page:string;pick?:string};open:(page:string)=>void}){
  const [sizes,show]=useState(false),[page,choose]=useState(shot.page),{doc}=shot;
  const frames=useMemo<Frame[]>(()=>!sizes?[]:(Object.keys(resizeTargets) as ResizeTarget[]).map(key=>{
    const {name,w,h}=resizeTargets[key],title=name+' · '+w+' × '+h;
    if(doc.w===w&&doc.h===h)return {key,title,work:shot};
    try{const next=resizeProposal(shot,key);return {key,title,work:{doc:next.doc,meta:next.meta}};}
    catch(e){return {key,title,problem:e instanceof Error?e.message:'No se pudo calcular este tamaño.'};}
  }),[sizes,shot,doc]);
  return <div data-free-help="overview">
    <div className="fs-group" role="group" aria-label="Panorama">
      <button aria-pressed={!sizes} onClick={()=>show(false)}>Todas las pantallas</button>
      <button aria-pressed={sizes} onClick={()=>show(true)}>Tres tamaños</button>
    </div>
    {sizes?<>
      <label>Pantalla para comparar<select aria-label="Pantalla para comparar" value={page} onChange={e=>choose(e.target.value)}>
        {doc.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <p>El diseño mide {doc.w} × {doc.h} px. Los otros tamaños muestran el ajuste local de Adaptar, sin aplicarlo.</p>
      <div className="fs-sizes">{frames.map(f=><figure key={f.key}><figcaption>{f.title}</figcaption>
        {f.work?<StaticPage work={f.work} page={page}/>:<p role="status">{f.problem}</p>}</figure>)}</div>
    </>:<div className="fs-screens">{doc.pages.map(p=><button key={p.id} aria-pressed={p.id===shot.page} aria-label={'Abrir '+p.name} onClick={()=>open(p.id)}>
      <StaticPage work={shot} page={p.id}/><span>{p.name}</span>{p.id===doc.start&&<small>Pantalla de inicio</small>}</button>)}</div>}
  </div>;
}
