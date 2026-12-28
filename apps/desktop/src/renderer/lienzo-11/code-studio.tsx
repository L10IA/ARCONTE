import {useMemo,useRef,useState} from 'react';
import type {Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {changeMarkup11,markupValue11,readMarkup11,viewMarkup11,type MarkupChange11,type MarkupKey11,type MarkupResult11}
  from '../../../../../packages/core/src/lienzo-11-markup.ts';
import {criteria11,fidelity11,repairFidelity11,type Criterion11,type Fidelity11} from '../../../../../packages/core/src/lienzo-11-fidelity.ts';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import type {reviewHelp} from './review-guidance.ts';
import {saveText} from './review-studio.tsx';
import type {Direction11} from '../../../../../packages/core/src/lienzo-11-options.ts';
import {ProjectStudio} from './project-studio.tsx';
import type {Tasting11} from './taste-studio.tsx';

type Topic=Extract<keyof typeof reviewHelp,'markup'|'fidelity'>|'project';
type Props={shot:Work11;taste:Tasting11;memory?:Direction11;port?:StudioPort11;help:(key:Topic)=>void;close:()=>void};
const labels:Record<MarkupKey11,string>={text:'Texto',alt:'Texto alternativo',placeholder:'Texto de ayuda',color:'Color del texto',
  background:'Fondo',fontSize:'Tamaño de letra · px',borderRadius:'Radio · px',padding:'Espaciado · px'};
const numeric=['fontSize','borderRadius','padding'];
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo completar la operación.';
/** El valor en línea solo se precarga si el control puede representarlo. */
function initial(key:MarkupKey11,value:string){
  if(numeric.includes(key))return /^\d{1,3}px$/.test(value)?value.slice(0,-2):'';
  if(key==='color'||key==='background')return /^#[a-f\d]{6}$/i.test(value)?value:'';
  return value;
}

export function CodeStudio({shot,port,taste,memory,help,close}:Props){
  const [tab,open]=useState<Topic>(port?.project?'project':'markup'),[name,call]=useState('');
  const [versions,push]=useState<string[]>([]),[at,move]=useState(0);
  const [pick,select]=useState<number>(),[draft,edit]=useState<MarkupChange11>({}),[query,search]=useState(''),[all,include]=useState(false);
  const [proposal,propose]=useState<MarkupResult11>(),[width,size]=useState(1120);
  const [result,compare]=useState<Fidelity11>(),[chosen,choose]=useState<number[]>([]);
  const [problem,fail]=useState(''),[message,say]=useState('');
  const picker=useRef<HTMLInputElement>(null);
  const source=versions[at];
  const page=useMemo(()=>{try{return source===undefined?undefined:readMarkup11(source);}catch{return undefined;}},[source]);
  const node=pick===undefined?undefined:page?.nodes[pick];
  const rows=useMemo(()=>page?.nodes.filter(n=>(all||!n.reason&&(n.edits.includes('text')||n.tag==='img'||n.edits.includes('placeholder')))&&
    n.label.toLocaleLowerCase('es').includes(query.toLocaleLowerCase('es')))??[],[page,query,all]);
  function reset(){fail('');say('');propose(undefined);}
  function keep(next:string,text:string){push([...versions.slice(0,at+1),next].slice(-30));move(Math.min(at+1,29));propose(undefined);edit({});compare(undefined);choose([]);fail('');say(text);}
  async function load(file:File){
    reset();
    try{
      if(file.size>2*1024*1024)throw Error('Elige un archivo HTML de texto de hasta 2 MiB.');
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      readMarkup11(text);
      push([text]);move(0);call(file.name);select(undefined);edit({});compare(undefined);choose([]);
    }catch(e){fail(e instanceof TypeError?'El archivo no usa UTF-8. Conviértelo antes de abrirlo.':describe(e));}
  }
  async function view(html:string,id:number|null){
    fail('');
    try{await port!.previewMarkup!(html,id,width);}catch(e){fail(describe(e));}
  }
  function step(n:number){move(at+n);reset();edit({});compare(undefined);choose([]);}
  const preview=proposal?.next??source;
  const deviations=result?.deviations??[];
  return <div className="ct-studio" data-free-help={tab}>
    <div className="ct-row" role="group" aria-label="Trabajo con código">
      {port?.project&&<button data-free-help="project" aria-pressed={tab==='project'} onClick={()=>{open('project');reset();}}>Proyecto</button>}
      <button data-free-help="markup" aria-pressed={tab==='markup'} onClick={()=>{open('markup');reset();}}>Editar HTML</button>
      <button data-free-help="fidelity" aria-pressed={tab==='fidelity'} onClick={()=>{open('fidelity');reset();}}>Comparar con el diseño</button>
      <button aria-label="Ayuda de código" onClick={()=>help(tab)}>?</button></div>
    {tab==='project'&&port?.project?<><p>Lee la aplicación de este proyecto y escribe en su código solo lo que apruebes.</p><ProjectStudio {...{taste,memory}} studio={port} port={port.project} help={()=>help('project')}/></>:<>
    <p>{tab==='markup'?'Abre una página en copia, cambia una pieza y descarga el resultado. El archivo original no se toca.':
      'Comprueba si el HTML que hizo tu equipo a partir de LIENZO sigue siendo fiel al diseño.'}</p>
    <input ref={picker} hidden type="file" aria-label="Página HTML" accept=".html,.htm,text/html" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void load(file);}}/>
    <button className={page?undefined:'fs-primary'} onClick={()=>picker.current?.click()}>{page?'Elegir otra página HTML':'Elegir página HTML'}</button>
    {page&&source!==undefined&&<>
      <div className="ct-row"><strong>{name}</strong><small>{page.nodes.length} elementos · {new Blob([source]).size.toLocaleString('es-MX')} bytes</small>
        <button disabled={!at} onClick={()=>step(-1)}>Deshacer</button><button disabled={at>=versions.length-1} onClick={()=>step(1)}>Rehacer</button></div>
      {page.warnings.length>0&&<ul className="ct-warning">{page.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
      {tab==='markup'?<>
        <div className="ct-grid"><section className="ct-box">
          <label>Buscar pieza<input value={query} onChange={e=>search(e.target.value)}/></label>
          <label className="ct-check"><input type="checkbox" checked={all} onChange={e=>include(e.target.checked)}/>Ver toda la estructura</label>
          <div className="rv-nodes" role="listbox" aria-label="Piezas de la página">{rows.slice(0,200).map(n=>
            <button key={n.id} role="option" aria-selected={n.id===pick} title={n.reason} style={{paddingInlineStart:8+Math.min(n.depth,8)*(all?8:0)}}
              onClick={()=>{select(n.id);edit({});reset();}}>{n.label}{n.reason?' · Solo lectura':''}</button>)}</div>
          {rows.length>200&&<small>Se muestran 200. Usa la búsqueda para llegar a las demás.</small>}
        </section>
        <section className="ct-box">{!node?<p>Elige una pieza de la lista.</p>:node.reason?<><strong>{node.label}</strong><p>{node.reason}.</p></>:<>
          <strong>{node.label}</strong>
          {node.edits.map(k=>{
            const current=initial(k,markupValue11(page,node,k)),value=draft[k]??current;
            const set=(v:string)=>{const next={...draft};if(v===current||!v&&k!=='alt')delete next[k];else next[k]=v;edit(next);reset();};
            return <label key={k}>{labels[k]}{k==='color'||k==='background'?<input type="color" value={value||'#000000'} onChange={e=>set(e.target.value)}/>:
              numeric.includes(k)?<input type="number" min={k==='fontSize'?8:0} max={400} value={value} placeholder="Heredado" onChange={e=>set(e.target.value)}/>:
              <textarea rows={2} value={value} maxLength={2000} onChange={e=>set(e.target.value)}/>}</label>;
          })}
          <button disabled={!Object.keys(draft).length} onClick={()=>{try{propose(changeMarkup11(page,source,node.id,draft));fail('');say('');}catch(e){fail(describe(e));}}}>Revisar cambio</button>
        </>}</section></div>
        {proposal&&<section className="ct-box"><strong>Propuesta</strong><ul>{proposal.details.map(d=><li key={d}>{d}</li>)}</ul>
          {proposal.warnings.map(w=><p className="ct-warning" key={w}>{w}</p>)}
          <small>Las demás piezas quedan idénticas, carácter por carácter.</small>
          <button className="fs-primary" onClick={()=>keep(proposal.next,'Cambio aplicado a la copia.')}>Aplicar a la copia</button></section>}
      </>:<>
        <button className="fs-primary" onClick={()=>{reset();choose([]);try{compare(fidelity11(shot.doc,source));}catch(e){compare(undefined);fail(describe(e));}}}>Comparar ahora</button>
        {result&&<section className="ct-box"><strong>Fidelidad · {result.score} de 100</strong>
          <ul>{(Object.keys(criteria11) as Criterion11[]).map(k=><li key={k}>{criteria11[k].name} · {result.parts[k].matched} de {result.parts[k].total} · pesa {criteria11[k].weight}</li>)}</ul>
          {result.extra>0&&<p className="ct-warning">La página contiene {result.extra} piezas que no están en el diseño.</p>}
          <small>Se compara el estilo escrito en cada pieza. Una hoja de estilos externa o un programa pueden cambiar el aspecto final.</small>
          {deviations.slice(0,60).map((d,i)=><label className="ct-option" key={i}><input type="checkbox" disabled={!d.repairable} checked={chosen.includes(i)}
            onChange={e=>choose(e.target.checked?[...chosen,i]:chosen.filter(n=>n!==i))}/>
            <span><small>{d.page} · {d.name} · {criteria11[d.criterion].name}{d.repairable?'':' · Requiere revisión manual'}</small><br/>{d.detail}</span></label>)}
          {deviations.length>60&&<small>Se muestran 60 de {deviations.length}. Corrige estas y vuelve a comparar.</small>}
          {deviations.length>0&&<button disabled={!chosen.length} onClick={()=>{
            try{keep(repairFidelity11(shot.doc,source,chosen.map(i=>deviations[i]!)),'Corrección aplicada a la copia. Compárala de nuevo.');}catch(e){fail(describe(e));}
          }}>Corregir {chosen.length} en la copia</button>}</section>}
      </>}
      <div className="ct-row">
        {port?.previewMarkup?<><label>Ancho<select value={width} onChange={e=>size(Number(e.target.value))}>{[390,768,1120].map(n=><option key={n} value={n}>{n} px</option>)}</select></label>
          <button onClick={()=>void view(preview!,tab==='markup'?pick??null:null)}>{proposal?'Ver propuesta':'Ver copia'}</button></>:null}
        <button onClick={()=>{saveText(source,name.replace(/\.html?$/i,'')+'-copia.html','text/html');say('Descarga solicitada. Comprueba el archivo antes de sustituir el original.');}}>Descargar copia</button></div>
      {!port?.previewMarkup&&<iframe className="rv-frame" title="Vista de la copia" sandbox="" srcDoc={viewMarkup11(readMarkup11(preview!),pick)}/>}
    </>}
    {message&&<p role="status">{message}</p>}
    {problem&&<p role="alert">{problem}</p>}
    </>}
    <button onClick={close}>Volver al diseño</button>
  </div>;
}
