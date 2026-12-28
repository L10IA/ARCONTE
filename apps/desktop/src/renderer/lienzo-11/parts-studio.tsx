import {useMemo,useState} from 'react';
import type {Context11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {createPart11,drift11,findRepeats11,placePart11,syncPart11,type Part11,type Repeat11} from '../../../../../packages/core/src/lienzo-11-parts.ts';
import type {Keep11,Shot11} from './motion-studio.tsx';
import type {motionHelp} from './motion-guidance.ts';

type Props={shot:Shot11;keep:Keep11;help:(key:keyof typeof motionHelp)=>void;locate:(id:string)=>void;
  review:(doc:FreeDoc,meta:Context11,title:string,details:string[],pick?:string)=>void};
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo preparar el componente.';

export function PartsStudio({shot,keep,help,locate,review}:Props){
  const {doc,meta}=shot,parts=meta.parts??[];
  const repeats=useMemo(()=>findRepeats11(doc,meta.parts),[doc,meta.parts]);
  const [names,label]=useState<Record<number,string>>({}),[from,base]=useState<Record<string,number>>({}),[problem,fail]=useState('');
  const pageName=(id:string)=>doc.pages.find(p=>p.id===id)?.name??'';
  const attempt=(fn:()=>void)=>{fail('');try{fn();}catch(e){fail(describe(e));}};
  const store=(next:Part11[])=>{const {parts:_,...rest}=meta;fail(keep(doc,next.length?{...rest,parts:next}:rest));};
  const create=(r:Repeat11,i:number)=>attempt(()=>{store(createPart11(meta.parts,r,names[i]??r.name));label({});});
  return <div className="cn-stack" data-free-help="parts">
    <div className="fs-row"><p>Agrupa piezas repetidas para cambiar su aspecto una sola vez. El texto, la imagen y el destino de cada copia se conservan.</p>
      <button aria-label="Ayuda de componentes" onClick={()=>help('parts')}>?</button></div>
    {parts.map(part=>{
      const source=Math.min(from[part.id]??0,part.copies.length-1),pending=drift11(doc,part,source);
      return <div className="cn-card" key={part.id}>
        <div className="fs-row"><b>{part.name}</b><small>Copias · {part.copies.length}</small></div>
        <label>Copia de referencia<select aria-label="Copia de referencia" value={source} onChange={e=>base({...from,[part.id]:Number(e.target.value)})}>
          {part.copies.map((c,i)=><option key={c.layers[0]} value={i}>{i+1} · {pageName(c.page)}</option>)}</select></label>
        <p role="status">{pending.length?'Copias distintas de la referencia · '+pending.length:'Todas las copias coinciden.'}</p>
        <div className="cn-buttons">
          <button className="fs-primary" disabled={!pending.length} onClick={()=>attempt(()=>{const r=syncPart11(doc,part,source);review(r.doc,meta,'Actualizar componente',r.details);})}>Revisar actualización</button>
          <button onClick={()=>attempt(()=>{const r=placePart11(doc,part,shot.page);
            review(r.doc,{...meta,parts:parts.map(p=>p===part?r.part:p)},'Añadir copia',[part.name+' · '+pageName(shot.page)],r.pick);})}>Añadir copia</button>
          <button onClick={()=>locate(part.copies[source]!.layers[0]!)}>Ir a la copia</button>
          <button onClick={()=>store(parts.filter(p=>p!==part))}>Separar copias</button>
        </div>
      </div>;
    })}
    <h3>Repeticiones encontradas</h3>
    {!repeats.length&&<p role="status">No hay otras piezas iguales en aspecto y medidas.</p>}
    {repeats.slice(0,12).map((r,i)=><div className="cn-card" key={r.copies[0]!.layers[0]}>
      <small>Copias · {r.copies.length} · {[...new Set(r.copies.map(c=>pageName(c.page)))].join(', ')}</small>
      <p>{r.varies.length?'Cambia entre copias · '+r.varies.join(', '):'Las copias son idénticas.'}</p>
      <label>Nombre del componente<input type="text" maxLength={120} value={names[i]??r.name} onChange={e=>label({...names,[i]:e.target.value})}/></label>
      <button onClick={()=>create(r,i)}>Crear componente</button>
    </div>)}
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
