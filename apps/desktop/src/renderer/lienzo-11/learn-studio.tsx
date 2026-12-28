import {useMemo,useState} from 'react';
import type {Context11,Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {arm11,compare11,exits11,ideas11,impact11,lessons11,mixed11,paths11,pieces11,points11,practice11,readEvents11,readLessons11,sample11,
  template11,writeLessons11,type Arm11,type Data11,type Experiment11,type Lesson11,type Result11} from '../../../../../packages/core/src/lienzo-11-learning.ts';
import {StaticPage} from './trial.tsx';
import {saveText} from './review-studio.tsx';
import type {learnHelp} from './learn-guidance.ts';
import './review-studio.css';

type Topic=keyof typeof learnHelp;
type Props={shot:Work11&{page:string};help:(key:Topic)=>void;close:()=>void;locate:(id:string)=>void;keep:(meta:Context11)=>string};
const tabs={learnData:'Datos',experiments:'Experimentos',lessons:'Aprendizajes'} as const;
const decisions:Record<Result11['decision'],string>={keep:'Conservar el cambio',drop:'Retirar el cambio',repeat:'Repetir la prueba'};
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo leer el archivo.';
const percent=(n:number)=>(n*100).toFixed(1)+' %';
const signedPoints=(n:number)=>(n>0?'+':'')+(n*100).toFixed(1);
type Start={hypothesis:string;page:string;layer?:string};

function Measure({shot,data,load,locate,start}:Pick<Props,'shot'|'locate'>&{data?:Data11;load:(d?:Data11)=>void;start:(s:Start)=>void}){
  const {doc}=shot;
  const [agreed,agree]=useState(false),[problem,fail]=useState(''),[page,see]=useState(shot.page);
  const view=useMemo(()=>data&&{exits:exits11(data,doc),paths:paths11(data,doc),pieces:pieces11(data,doc,page),
    points:points11(data,page),ideas:ideas11(data,doc),mixed:mixed11(data)},[data,doc,page]);
  function read(raw:string,consent:boolean){
    try{load(readEvents11(raw,doc,consent));fail('');}catch(e){load(undefined);fail(describe(e));}
  }
  async function open(file?:File){
    if(!file)return;
    if(file.size>8*1024*1024){fail('El registro supera 8 MiB. Divide el periodo.');return;}
    try{read(await file.text(),agreed);}catch(e){fail(describe(e));}
  }
  return <>
    <p>Lee un CSV de uso en este equipo. No se envía, no se guarda y se borra al cerrar esta ventana.</p>
    <label className="ct-check"><input type="checkbox" checked={agreed} onChange={e=>agree(e.target.checked)}/>Tengo permiso para usar estos datos y no identifican a nadie</label>
    <label>Registro CSV<input type="file" aria-label="Registro CSV" accept=".csv,text/csv" disabled={!agreed} onChange={e=>{void open(e.target.files?.[0]);e.target.value='';}}/></label>
    <div className="ct-row">
      <button onClick={()=>read(practice11(doc),true)}>Cargar datos de ejemplo</button>
      <button onClick={()=>saveText(template11(),'LIENZO-registro.csv','text/csv')}>Descargar modelo</button>
      {data&&<button onClick={()=>load(undefined)}>Borrar datos</button>}
    </div>
    {problem&&<p role="alert">{problem}</p>}
    {data&&view&&<>
      <p role="status">Sesiones: {data.sessions} · Eventos: {data.events.length} · Filas sin relación con el documento: {data.ignored}</p>
      {view.mixed>0&&<p className="ct-warning">Sesiones que aparecen en más de una versión: {view.mixed}. La comparación A/B no es válida.</p>}
      <div className="ct-grid">
        <section className="ct-box" aria-label="Final de las sesiones"><b>Dónde terminan sin llegar a la meta</b>
          <ul>{view.exits.map(e=><li key={e.page}>{e.name} · {e.left} / {e.visits} · {percent(e.rate)}</li>)}</ul></section>
        <section className="ct-box" aria-label="Recorridos más frecuentes"><b>Recorridos más frecuentes</b>
          <ol>{view.paths.map(p=><li key={p.route}>{p.route} · {p.sessions}</li>)}</ol></section>
      </div>
      <section className="ct-box" aria-label="Uso de la pantalla">
        <label>Pantalla medida<select aria-label="Pantalla medida" value={page} onChange={e=>see(e.target.value)}>{doc.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <div className="ct-grid"><div className="rv-map"><StaticPage work={shot} page={page}/>
          <svg viewBox={'0 0 '+doc.w+' '+doc.h} aria-hidden="true">{view.points.map((p,i)=><circle key={i} cx={p.x*doc.w} cy={p.y*doc.h} r={doc.w*.05} fill="#e4572e" opacity=".12"/>)}</svg></div>
          <div><b>Toques por pieza</b>
            {view.pieces.length?<ul>{view.pieces.map(p=><li key={p.id}>{p.name} · {p.taps} · {percent(p.share)}</li>)}</ul>:<p>Sin toques en esta pantalla.</p>}
            <small>Puntos registrados: {view.points.length}. El porcentaje es la parte de las sesiones de la pantalla que tocó la pieza.</small></div></div>
      </section>
      <section className="ct-box" aria-label="Oportunidades"><b>Oportunidades · {view.ideas.length}</b>
        <small>Unen recuentos y observaciones del diseño. Son hipótesis para probar, no causas.</small>
        <div className="rv-list">{view.ideas.map((v,i)=><div className="ct-box" key={i}><span>{v.evidence}</span><span className="ct-new">{v.idea}</span>
          <div className="ct-row"><button onClick={()=>start({hypothesis:(v.evidence+' '+v.idea).slice(0,400),page:v.page,...(v.layer?{layer:v.layer}:{})})}>Preparar experimento</button>
            {v.layer&&<button onClick={()=>locate(v.layer!)}>Ir a la capa</button>}</div></div>)}</div></section>
    </>}
  </>;
}

const integer=(s:string)=>/^\d{1,8}$/.test(s.trim())?Number(s):NaN;
const decimal=(s:string)=>/^-?\d{1,9}(?:[.,]\d{1,4})?$/.test(s.trim())?Number(s.replace(',','.')):NaN;
function Outcome({a,b,goal,stop,needed}:{a:Arm11;b:Arm11;goal:number;stop:number;needed:number}){
  const c=useMemo(()=>{try{return compare11(a,b);}catch{return undefined;}},[a,b]);
  if(!c)return null;
  return <div role="status"><b>{c.clear?c.diff>0?'La versión B obtiene más metas.':'La versión B obtiene menos metas.':'La diferencia no está demostrada.'}</b>
    <p>A: {percent(c.a)} · B: {percent(c.b)} · Diferencia en puntos: {signedPoints(c.diff)} · Intervalo del 95 %: {signedPoints(c.lo)} / {signedPoints(c.hi)}</p>
    {Math.min(a.sessions,b.sessions)<needed&&<p className="ct-warning">Muestra incompleta. Sesiones previstas por versión: {needed}.</p>}
    {c.clear&&c.diff*100>=goal&&<p className="ct-new">Alcanza el objetivo que escribiste.</p>}
    {c.diff*100<=stop&&<p className="ct-warning">Cumple el criterio de retirada que escribiste.</p>}
  </div>;
}
function Closing({item,data,save}:{item:Experiment11;data?:Data11;save:(r:Result11)=>void}){
  const [counts,count]=useState(['','','','']),[decision,decide]=useState<Result11['decision']>('repeat'),[note,write]=useState('');
  const arms=useMemo(()=>{
    const [a,b,c,d]=counts.map(integer) as [number,number,number,number];
    return {a:{sessions:a,goals:b},b:{sessions:c,goals:d}};
  },[counts]);
  const valid=useMemo(()=>{try{compare11(arms.a,arms.b);return true;}catch{return false;}},[arms]);
  const versions=data?.versions??[];
  function fill(){
    const x=arm11(data!,versions[0]!),y=arm11(data!,versions[1]!);
    count([x.sessions,x.goals,y.sessions,y.goals].map(String));
  }
  return <details><summary>Anotar resultado</summary>
    <div className="ct-grid">{['Sesiones en A','Metas en A','Sesiones en B','Metas en B'].map((name,i)=><label key={name}>{name}
      <input type="text" aria-label={name} inputMode="numeric" value={counts[i]} onChange={e=>count(counts.map((v,n)=>n===i?e.target.value:v))}/></label>)}</div>
    {versions.length>1&&<button onClick={fill}>Usar el registro · {versions[0]} / {versions[1]}</button>}
    <Outcome {...arms} goal={item.target} stop={item.stop} needed={item.sample}/>
    <label>Decisión<select aria-label="Decisión" value={decision} onChange={e=>decide(e.target.value as Result11['decision'])}>
      {Object.entries(decisions).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>
    <label>Límites y notas<textarea aria-label="Límites y notas" maxLength={600} value={note} onChange={e=>write(e.target.value)}/></label>
    <button className="fs-primary" disabled={!valid} onClick={()=>save({date:new Date().toLocaleDateString('sv-SE'),...arms,decision,note})}>Guardar resultado</button>
  </details>;
}
function Impact({a,b}:{a:Arm11;b:Arm11}){
  const [visits,visit]=useState(''),[value,price]=useState('');
  const result=useMemo(()=>{try{return visits&&value?impact11(a,b,integer(visits),decimal(value)):undefined;}catch{return undefined;}},[a,b,visits,value]);
  return <details><summary>Estimar el efecto económico</summary>
    <div className="ct-grid"><label>Sesiones al mes<input type="text" aria-label="Sesiones al mes" inputMode="numeric" value={visits} onChange={e=>visit(e.target.value)}/></label>
      <label>Valor de cada meta<input type="text" aria-label="Valor de cada meta" inputMode="decimal" value={value} onChange={e=>price(e.target.value)}/></label></div>
    {result&&<p role="status">Estimación mensual: {result.expected.toLocaleString('es-MX')} · Mínimo: {result.low.toLocaleString('es-MX')} · Máximo: {result.high.toLocaleString('es-MX')}</p>}
    {result&&!result.clear&&<p className="ct-warning">La diferencia no está demostrada. El efecto puede ser nulo.</p>}
    <small>Multiplica la diferencia por las sesiones y el valor que indicas. No incluye costes ni temporadas.</small>
  </details>;
}

function Trials({shot,data,seed,store}:Pick<Props,'shot'>&{data?:Data11;seed?:Start;store:(list:Experiment11[])=>string}){
  const {doc,meta}=shot,list=meta.experiments??[];
  const [hypothesis,suppose]=useState(seed?.hypothesis??''),[change,alter]=useState('');
  const [page,place]=useState(seed?.page??shot.page),[layer,piece]=useState(seed?.layer??'');
  const [base,rate]=useState('10'),[target,aim]=useState('2'),[stop,halt]=useState('-1'),[problem,fail]=useState(''),[done,say]=useState('');
  const sample=useMemo(()=>{try{return sample11(decimal(base)/100,decimal(target)/100);}catch{return 0;}},[base,target]);
  const own=doc.pages.find(p=>p.id===page)?.layers.filter(l=>!l.hidden)??[];
  const name=(e:Experiment11)=>{
    const p=doc.pages.find(v=>v.id===e.page),l=p?.layers.find(v=>v.id===e.layer);
    return (p?.name??'Pantalla retirada')+(l?' · '+l.name:'');
  };
  function commit(next:Experiment11[],message:string){const error=store(next);fail(error);say(error?'':message);return !error;}
  function add(){
    const item:Experiment11={id:crypto.randomUUID(),hypothesis:hypothesis.trim(),change:change.trim(),page,target:decimal(target),stop:decimal(stop),sample,...(layer?{layer}:{})};
    if(commit([...list,item],'Experimento guardado.')){suppose('');alter('');}
  }
  const ready=!!hypothesis.trim()&&!!change.trim()&&sample>0&&sample<=1e7&&decimal(stop)<decimal(target);
  return <>
    <section className="ct-box" aria-label="Nuevo experimento"><b>Nuevo experimento</b>
      <label>Hipótesis<textarea aria-label="Hipótesis" maxLength={400} value={hypothesis} onChange={e=>suppose(e.target.value)}/></label>
      <label>Cambio en la versión B<textarea aria-label="Cambio en la versión B" maxLength={400} value={change} onChange={e=>alter(e.target.value)}/></label>
      <div className="ct-grid">
        <label>Pantalla del experimento<select aria-label="Pantalla del experimento" value={page} onChange={e=>{place(e.target.value);piece('');}}>
          {doc.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Pieza medida<select aria-label="Pieza medida" value={layer} onChange={e=>piece(e.target.value)}><option value="">Toda la pantalla</option>
          {own.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>Tasa actual, %<input type="text" aria-label="Tasa actual, %" inputMode="decimal" value={base} onChange={e=>rate(e.target.value)}/></label>
        <label>Objetivo, puntos<input type="text" aria-label="Objetivo, puntos" inputMode="decimal" value={target} onChange={e=>aim(e.target.value)}/></label>
        <label>Punto de retirada, puntos<input type="text" aria-label="Punto de retirada, puntos" inputMode="decimal" value={stop} onChange={e=>halt(e.target.value)}/></label>
      </div>
      <p role="status">{sample?'Sesiones necesarias por versión · '+sample.toLocaleString('es-MX'):'Indica una tasa actual y un cambio posible.'}</p>
      <small>Muestra para detectar el objetivo con un 80 % de potencia y un 5 % de error. Fija los criterios antes de empezar.</small>
      <button className="fs-primary" disabled={!ready} onClick={add}>Guardar experimento</button></section>
    {problem&&<p role="alert">{problem}</p>}{done&&<p role="status">{done}</p>}
    {list.map(e=><section className="ct-box" key={e.id} aria-label="Experimento">
      <small>{name(e)} · Objetivo: {e.target} · Retirada: {e.stop} · Muestra: {e.sample.toLocaleString('es-MX')}</small>
      <b>{e.hypothesis}</b><span>{e.change}</span>
      {e.result?<><Outcome a={e.result.a} b={e.result.b} goal={e.target} stop={e.stop} needed={e.sample}/>
        <p>{e.result.date} · {decisions[e.result.decision]}</p>{e.result.note&&<p>{e.result.note}</p>}<Impact a={e.result.a} b={e.result.b}/></>:
        <Closing item={e} data={data} save={result=>commit(list.map(v=>v===e?{...e,result}:v),'Resultado guardado.')}/>}
      <div className="ct-row"><button onClick={()=>commit(list.filter(v=>v!==e),'Experimento retirado. Puedes recuperarlo con Deshacer.')}>Retirar experimento</button></div>
    </section>)}
    {!list.length&&<p>Todavía no hay experimentos en este documento.</p>}
  </>;
}

function LessonList({list}:{list:readonly Lesson11[]}){
  return <div className="rv-list">{list.map((l,i)=><div className="ct-box" key={i}><b>{l.hypothesis}</b><span>{l.change}</span>
    <small>{decisions[l.decision]} · Diferencia en puntos: {l.diff} · {l.clear?'Demostrada':'No demostrada'}</small></div>)}</div>;
}
function Lessons({shot}:Pick<Props,'shot'>){
  const own=useMemo(()=>lessons11(shot.meta.experiments??[]),[shot.meta.experiments]);
  const [other,bring]=useState<Lesson11[]>(),[problem,fail]=useState('');
  async function open(file?:File){
    if(!file)return;
    try{bring(readLessons11(file.size>400000?'':await file.text()));fail('');}catch(e){bring(undefined);fail(describe(e));}
  }
  return <>
    <p>Reúne los experimentos con resultado. El archivo no incluye el proyecto, las pantallas, las piezas ni los recuentos.</p>
    {own.length?<><LessonList list={own}/><p className="ct-warning">Los textos que escribiste sí se incluyen. Quita nombres de clientes antes de compartirlos.</p>
      <button className="fs-primary" onClick={()=>saveText(writeLessons11(own),'LIENZO-aprendizajes.json','application/json')}>Descargar aprendizajes</button></>:
      <p>Anota el resultado de un experimento para reunir aprendizajes.</p>}
    <section className="ct-box" aria-label="Aprendizajes de otro proyecto"><b>Aprendizajes de otro proyecto</b>
      <label>Archivo de aprendizajes<input type="file" aria-label="Archivo de aprendizajes" accept=".json,application/json" onChange={e=>{void open(e.target.files?.[0]);e.target.value='';}}/></label>
      <small>Se consultan aquí sin añadirse al documento.</small>
      {problem&&<p role="alert">{problem}</p>}{other&&<LessonList list={other}/>}</section>
  </>;
}

export function LearnStudio({shot,help,close,locate,keep}:Props){
  const [tab,open]=useState<Topic>('learnData'),[data,load]=useState<Data11>(),[seed,plant]=useState<Start>();
  function store(list:Experiment11[]){
    const {experiments:_,...rest}=shot.meta;
    return keep({...rest,...(list.length?{experiments:list}:{})});
  }
  return <div className="ct-studio" data-free-help={tab}>
    <div className="ct-row" role="group" aria-label="Qué aprender">{(Object.keys(tabs) as Topic[]).map(k=>
      <button key={k} data-free-help={k} aria-pressed={tab===k} onClick={()=>{plant(undefined);open(k);}}>{tabs[k]}</button>)}
      <button aria-label="Ayuda de aprendizaje" onClick={()=>help(tab)}>?</button></div>
    {tab==='learnData'?<Measure {...{shot,data,load,locate}} start={s=>{plant(s);open('experiments');}}/>:
      tab==='experiments'?<Trials {...{shot,data,seed,store}}/>:<Lessons shot={shot}/>}
    <button onClick={close}>Volver al diseño</button>
  </div>;
}
