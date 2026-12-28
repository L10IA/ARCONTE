import { ModelLabel } from '../ui/model-identity.tsx';
import {useMemo,useState} from 'react';
import type {Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {areas11,attention11,auditUX11,fixUX11,profiles11,report11,walk11,type Issue11,type Profile11}
  from '../../../../../packages/core/src/lienzo-11-audit.ts';
import {charge11,consult11,readReview11,remaining11,reviewBrief11,spec11,specialists11,testCases11,
  type Budget11,type Note11,type Specialist11,type Spent11} from '../../../../../packages/core/src/lienzo-11-specialists.ts';
import {StaticPage} from './trial.tsx';
import type {Channel11} from './connected-studio.tsx';
import type {reviewHelp} from './review-guidance.ts';
import './review-studio.css';

export type Consulting11={spent:Spent11;limit:Budget11;spend:(value:Spent11)=>void;cap:(value:Budget11)=>void};
type Topic=keyof typeof reviewHelp;
type Props=Consulting11&{shot:Work11&{page:string};channel?:Channel11;help:(key:Topic)=>void;close:()=>void;
  locate:(id:string)=>void;review:(doc:FreeDoc,details:string[])=>void};
const tabs={audit:'Auditoría',walk:'Recorridos',specialists:'Especialistas',testPlan:'Pruebas'} as const;
const levels=['','Baja','Media','Alta'];
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo completar la revisión.';
export function saveText(text:string,name:string,type='text/markdown'){
  const link=document.createElement('a');
  link.download=name;link.href=URL.createObjectURL(new Blob([text],{type:type+';charset=utf-8'}));
  document.body.append(link);
  try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),60000);}
}
const key=(i:Issue11)=>i.rule+' '+i.pageId+' '+(i.id??'')+' '+i.detail;

function Audit({shot,locate,review}:Pick<Props,'shot'|'locate'|'review'>){
  const issues=useMemo(()=>auditUX11(shot.doc),[shot.doc]);
  const [area,filter]=useState(''),[chosen,choose]=useState<string[]>([]),[problem,fail]=useState('');
  const rows=issues.filter(i=>!area||i.area===area),picked=issues.filter(i=>chosen.includes(key(i)));
  function propose(){
    try{const {doc,details}=fixUX11(shot,picked);fail('');review(doc,details);}catch(e){fail(describe(e));}
  }
  return <>
    <p>Reglas locales sobre el diseño. Orientan la revisión y no sustituyen una prueba con personas.</p>
    <div className="ct-row"><label>Área<select value={area} onChange={e=>filter(e.target.value)}>
      <option value="">Todas · {issues.length}</option>
      {Object.entries(areas11).map(([k,name])=>{const n=issues.filter(i=>i.area===k).length;return n?<option key={k} value={k}>{name} · {n}</option>:null;})}
    </select></label>
      <button disabled={!issues.length} onClick={()=>saveText(report11(shot.doc,issues),'LIENZO-mejoras.md')}>Descargar informe</button></div>
    {!rows.length&&<p role="status">Sin observaciones con estas reglas.</p>}
    <div className="rv-list">{rows.slice(0,60).map(i=><div className="ct-box" key={key(i)}>
      <div className="ct-row"><b className={'rv-level rv-'+i.level}>{levels[i.level]}</b><small>{areas11[i.area]} · {i.page} · {i.name}</small></div>
      <span>{i.detail}</span><span className="ct-new">{i.advice}</span>
      <div className="ct-row">{i.id&&<button onClick={()=>locate(i.id!)}>Ir a la capa</button>}
        {i.fix&&<label className="ct-check"><input type="checkbox" checked={chosen.includes(key(i))}
          onChange={e=>choose(e.target.checked?[...chosen,key(i)]:chosen.filter(k=>k!==key(i)))}/>Incluir arreglo</label>}</div>
    </div>)}</div>
    {rows.length>60&&<small>Se muestran 60. El informe las incluye todas.</small>}
    {problem&&<p role="alert">{problem}</p>}
    <button className="fs-primary" disabled={!picked.length} onClick={propose}>Revisar arreglos · {picked.length}</button>
  </>;
}

function Walk({shot}:Pick<Props,'shot'>){
  const {doc}=shot;
  const [goal,aim]=useState(doc.pages.find(p=>p.id!==doc.start)?.id??doc.start),[view,look]=useState(shot.page);
  const results=useMemo(()=>(Object.keys(profiles11) as Profile11[]).map(id=>({id,...walk11(doc,goal,id)})),[doc,goal]);
  const focus=useMemo(()=>attention11(doc,view),[doc,view]);
  const pages=doc.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>);
  return <>
    <p>Simula el camino más corto desde el inicio. Los límites de cada perfil son supuestos de ensayo, no datos de personas.</p>
    <label>Pantalla de llegada<select value={goal} onChange={e=>aim(e.target.value)}>{pages}</select></label>
    {results[0]!.complete&&<small>{results[0]!.route.join(' → ')} · Acciones: {results[0]!.taps} · Palabras: {results[0]!.words} · Datos: {results[0]!.fields}</small>}
    <div className="ct-grid">{results.map(r=><div className="ct-box" key={r.id}>
      <b>{profiles11[r.id].name}</b>
      {r.barriers.length?<ul className="ct-warning">{r.barriers.map(b=><li key={b}>{b}</li>)}</ul>:<span className="ct-new">Sin barreras con estos límites.</span>}
    </div>)}</div>
    <section className="ct-box" aria-label="Atención estimada">
      <label>Atención estimada<select value={view} onChange={e=>look(e.target.value)}>{pages}</select></label>
      <div className="ct-grid"><div className="rv-map"><StaticPage work={shot} page={view}/>
        <svg viewBox={'0 0 '+doc.w+' '+doc.h} aria-hidden="true">{focus.slice(0,8).map(f=>
          <ellipse key={f.id} cx={f.x+f.w/2} cy={f.y+f.h/2} rx={f.w*.55} ry={f.h*.7} fill="#e4572e" opacity={Math.min(.65,.08+f.share/45)}/>)}</svg></div>
        <ol>{focus.slice(0,6).map(f=><li key={f.id}>{f.name} · {f.share} %</li>)}</ol></div>
      <small>Se calcula con tamaño, contraste, tipo y posición. No procede de medir la mirada de nadie.</small>
    </section>
  </>;
}

function Notes({notes,locate}:{notes:Note11[];locate:Props['locate']}){
  return <div className="rv-list">{notes.slice(0,40).map((n,i)=><div className="ct-box" key={i}>
    <small>{n.page} · {n.name}</small><span>{n.detail}</span><span className="ct-new">{n.advice}</span>
    {n.id&&<div className="ct-row"><button onClick={()=>locate(n.id!)}>Ir a la capa</button></div>}</div>)}</div>;
}
function Specialists({shot,channel,locate,spent,limit,spend,cap}:Omit<Props,'help'|'close'|'review'>){
  const [role,pick]=useState<Specialist11>('ux'),[answers,keep]=useState<Partial<Record<Specialist11,Note11[]>>>({});
  const [busy,wait]=useState(false),[ready,prepare]=useState<ReturnType<typeof reviewBrief11>>(),[problem,fail]=useState('');
  const notes=useMemo(()=>consult11(shot,role),[shot,role]);
  const left=remaining11(spent,role,limit),direct=channel?.direct,answer=answers[role];
  const page=shot.doc.pages.find(p=>p.id===shot.page);
  const fits=!!ready&&left.calls>0&&ready.prompt.length<=left.characters;
  function brief(){try{prepare(reviewBrief11(shot,shot.page,role));fail('');}catch(e){fail(describe(e));}}
  async function ask(){
    if(!direct||!ready||!fits||busy)return;
    wait(true);fail('');
    let used=ready.prompt.length;
    try{
      const output=await direct.send(ready.prompt,'review');
      used+=output.length;
      keep({...answers,[role]:readReview11(output,shot,shot.page,ready.ids)});
      prepare(undefined);
    }catch(e){fail(describe(e));}
    finally{spend(charge11(spent,role,used));wait(false);}
  }
  return <>
    <label>Especialidad<select value={role} disabled={busy} onChange={e=>{pick(e.target.value as Specialist11);prepare(undefined);fail('');}}>
      {(Object.keys(specialists11) as Specialist11[]).map(k=><option key={k} value={k}>{specialists11[k].name}</option>)}</select></label>
    <p>Mira {specialists11[role].focus}. La revisión local no usa ningún agente.</p>
    {notes.length?<Notes {...{notes,locate}}/>:<p role="status">Sin observaciones locales en esta especialidad.</p>}
    <section className="ct-box">
      <strong>Segunda opinión del agente</strong>
      <p>Opcional. Se envían las piezas visibles de «{page?.name}», sin nombres internos, imágenes ni capas ocultas. Solo devuelve observaciones.</p>
      <div className="ct-grid">
        <label>Consultas por especialidad<select value={limit.calls} onChange={e=>cap({...limit,calls:Number(e.target.value)})}>{[0,1,3,5,10].map(n=><option key={n}>{n}</option>)}</select></label>
        <label>Caracteres por especialidad<select value={limit.characters} onChange={e=>cap({...limit,characters:Number(e.target.value)})}>{[8000,24000,60000].map(n=><option key={n} value={n}>{n.toLocaleString('es-MX')}</option>)}</select></label>
      </div>
      <small>Consultas disponibles: {left.calls} · Caracteres: {left.characters.toLocaleString('es-MX')}. El cliente puede sumar su propio contexto, que no se mide aquí.</small>
      {channel&&!direct&&<button onClick={channel.choose}>Elegir agente</button>}
      {!channel&&<small>Abre un proyecto de ARCONTE para consultar a un agente.</small>}
      {direct&&(ready?<><details><summary>Ver el encargo completo · {ready.prompt.length} caracteres</summary><pre className="rv-brief">{ready.prompt}</pre></details>
        {!fits&&<p className="ct-warning">El encargo supera el presupuesto de esta especialidad.</p>}
        <button className="fs-primary" disabled={!fits||busy} onClick={()=>void ask()}>{busy?'Consultando…':<ModelLabel id={direct.model}>{'Enviar a '+direct.label}</ModelLabel>}</button></>:
        <button disabled={!left.calls} onClick={brief}>Preparar consulta</button>)}
      {answer&&<><strong>Respuesta del agente · {answer.length}</strong><Notes notes={answer} locate={locate}/></>}
    </section>
    {Object.keys(spent).length>0&&<details className="ct-box"><summary>Consumo de esta sesión</summary><ul>{Object.entries(spent).map(([k,v])=>
      <li key={k}>{specialists11[k as Specialist11].name} · Consultas: {v.calls} · Caracteres: {v.characters.toLocaleString('es-MX')}</li>)}</ul></details>}
    {problem&&<p role="alert">{problem}</p>}
  </>;
}
function TestPlan({shot}:Pick<Props,'shot'>){
  const cases=useMemo(()=>testCases11(shot),[shot]),[done,mark]=useState<Record<number,boolean>>({});
  return <>
    <p>Casos obtenidos de las pantallas, los campos y los destinos. Pruébalos con Probar y datos ficticios.</p>
    <div className="ct-row"><strong>{Object.values(done).filter(Boolean).length} de {cases.length} comprobados</strong>
      <button onClick={()=>saveText(spec11(shot),'LIENZO-especificacion.md')}>Descargar especificación</button></div>
    {cases.map((c,i)=><label className="ct-option" key={i}><input type="checkbox" checked={!!done[i]} onChange={e=>mark({...done,[i]:e.target.checked})}/>
      <span><small>{c.page}</small><b>{c.title}</b><br/>{c.steps}<span className="ct-new"> {c.expected}</span></span></label>)}
  </>;
}

export function ReviewStudio(props:Props){
  const [tab,open]=useState<keyof typeof tabs>('audit');
  const {help,close}=props;
  return <div className="ct-studio" data-free-help={tab}>
    <div className="ct-row" role="group" aria-label="Qué revisar">{(Object.keys(tabs) as (keyof typeof tabs)[]).map(k=>
      <button key={k} data-free-help={k} aria-pressed={tab===k} onClick={()=>open(k)}>{tabs[k]}</button>)}
      <button aria-label="Ayuda de la revisión" onClick={()=>help(tab)}>?</button></div>
    {tab==='audit'?<Audit {...props}/>:tab==='walk'?<Walk {...props}/>:tab==='specialists'?<Specialists {...props}/>:<TestPlan {...props}/>}
    <button onClick={close}>Volver al diseño</button>
  </div>;
}
