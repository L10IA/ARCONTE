import {useCallback,useEffect,useMemo,useRef,useState,type MouseEvent} from 'react';
import {defaultBrand} from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import type {Choice11} from '../../../../../packages/core/src/lienzo-11-app.ts';
import {adapters11,contentKey11,keyNames11,type Detail11,type Field11,type Intent11} from '../../../../../packages/core/src/lienzo-11-code.ts';
import type {CodePort11,CodeState11,Draft11,Lock11,Shot11} from '../../../../../packages/core/src/lienzo-11-code-book.ts';
import {defaults} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {options11,type Direction11} from '../../../../../packages/core/src/lienzo-11-options.ts';
import {decide11} from '../../../../../packages/core/src/lienzo-11-taste.ts';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';
import type {Tasting11} from './taste-studio.tsx';

import {TeamStudio} from './team-studio.tsx';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
type Props={studio:StudioPort11;port:CodePort11;taste:Tasting11;memory?:Direction11;help:()=>void};
type Row=Intent11&{label:string};
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo completar la operación.';
const numeric=['fontSize','borderRadius','padding'],colors=['color','background'];
const stateName=(v:Choice11)=>v===null?'Ninguno':v===true?'Sí':v===false?'No':v||'Vacío';
const at=(p:{file:string;line:number})=>p.file+':'+p.line;
function initial(f:Field11){
  if(numeric.includes(f.key))return /^\d{1,3}(?:px)?$/.test(f.value)?f.value.replace('px',''):'';
  if(colors.includes(f.key))return /^#[a-f\d]{6}$/i.test(f.value)?f.value:'';
  return f.value;
}
function Picture({shot,pick,select,near}:{near?:boolean;shot:Shot11;pick?:string;select?:(key:string)=>void}){
  const src = safeRasterDataUrl('data:image/png;base64,' + shot.image);
  const box = shot.boxes.find(b => b.key === pick);
  function hit(e:MouseEvent<HTMLDivElement>){
    const r=e.currentTarget.getBoundingClientRect(),x=(e.clientX-r.left)*shot.width/r.width,y=(e.clientY-r.top)*shot.height/r.height;
    const found=shot.boxes.filter(b=>x>=b.x&&x<=b.x+b.w&&y>=b.y&&y<=b.y+b.h).sort((a,b)=>a.w*a.h-b.w*b.h)[0];
    if(found)select?.(found.key);
  }
  if(!src)return null;
  // Cerca de la pieza, a tamaño real, para comparar propuestas.
  const close=near&&box?{width:shot.width,left:-Math.max(0,box.x-24),top:-Math.max(0,box.y-Math.max(24,70-box.h/2))}:undefined;
  return <div className={close?'pj-shot pj-near':'pj-shot'}><div className="pj-page" style={close} onClick={select&&hit}>
    <img src={src} alt="Pantalla calculada a partir del código" draggable={false}/>
    {box&&<span className="pj-pick" style={{left:box.x/shot.width*100+'%',top:box.y/shot.height*100+'%',width:box.w/shot.width*100+'%',height:box.h/shot.height*100+'%'}}/>}
  </div></div>;
}

export function ProjectStudio({studio,port,taste,memory,help}:Props){
  const [state,load]=useState<CodeState11>(),[chosen,choose]=useState<Record<string,Choice11>>({}),[screen,go]=useState('');
  const [shot,show]=useState<Shot11>(),[width,size]=useState(1120),[pick,select]=useState<string>(),[piece,inspect]=useState<Detail11>();
  const [values,edit]=useState<Record<string,string>>({}),[targets,aim]=useState<Record<string,string>>({}),[whole,agree]=useState<Record<string,boolean>>({});
  const [rows,prepare]=useState<Row[]>([]),[draft,review]=useState<Draft11>(),[kept,keep]=useState<number[]>([]);
  const [preview,compare]=useState<{selection:number[];draft:Draft11;image:Shot11;revision:string}>();
  const [five,offer]=useState<{name:string;color:string;draft:Draft11;shot:Shot11}[]>([]);
  const [query,search]=useState(''),[reason,explain]=useState(''),[busy,work]=useState(false),[problem,fail]=useState(''),[message,say]=useState('');
  const stamp=useRef(''),turn=useRef(0);
  const refresh=useCallback(async(next=screen,states=chosen)=>{
    const mine=++turn.current;
    try{
      stamp.current=await port.codeStamp();
      const value=await port.code(next,states);
      if(mine!==turn.current)return;
      load(value);
      const image=await port.codeShot(width,value.revision);
      if(mine===turn.current){show(image);fail('');}
    }catch(e){if(mine===turn.current)fail(describe(e));}
  },[port,screen,chosen,width]);
  useEffect(()=>{void refresh();return ()=>{turn.current++;};},[refresh]);
  // Los cambios hechos en el editor de la persona aparecen aquí sin reabrir ni compilar.
  useEffect(()=>{
    const timer=setInterval(()=>{port.codeStamp().then(v=>{if(stamp.current&&v!==stamp.current){review(undefined);offer([]);void refresh();}},()=>{});},1500);
    return ()=>clearInterval(timer);
  },[port,refresh]);
  const revision=state?.revision;
  useEffect(()=>{
    let live=true;
    if(!pick||revision===undefined){inspect(undefined);return;}
    port.codePiece(pick,revision).then(p=>{if(live)inspect(p);},()=>{if(live){inspect(undefined);select(undefined);}});
    return ()=>{live=false;};
  },[port,pick,revision]);
  const view=state?.view,locked=!!state?.stale.length;
  // El cambio confirmado debe ser exactamente el que se calculó para esta selección.
  // Al desmarcar una fila, se renuevan juntos el diff, la captura y el permiso de escritura.
  const ready=preview&&preview.selection===kept&&preview.revision===revision&&preview.image.width===width?preview:undefined;
  useEffect(()=>{
    compare(undefined);
    if(!draft||!kept.length||!revision||locked)return;
    let live=true,temporary:string|undefined;
    const drop=()=>{if(temporary)void port.codeDiscard(temporary).catch(()=>{});};
    async function prepareReview(original:Draft11,base:string){
      fail('');
      const partial=kept.length!==original.intents.length;
      const exact=partial?await port.codePropose(kept.map(i=>original.intents[i]!),base,original.id):original;
      if(partial)temporary=exact.id;
      if(!live){drop();return;}
      const image=await port.codeShot(width,base,exact.id);
      if(live)compare({selection:kept,draft:exact,image,revision:base});
    }
    void prepareReview(draft,revision).catch(e=>{if(live)fail(describe(e));});
    return ()=>{live=false;drop();};
  },[port,draft,kept,revision,width,locked]);
  const pieces=useMemo(()=>view?.pieces.filter(p=>(p.label+' '+p.component+' '+p.file).toLocaleLowerCase('es').includes(query.toLocaleLowerCase('es')))??[],[view,query]);
  const names=new Map(view?.pieces.map(p=>[p.key,p.label]));
  function clear(){edit({});aim({});agree({});fail('');say('');}
  function choosePiece(key:string){select(key);offer([]);clear();}
  async function run(task:()=>Promise<void>){
    work(true);fail('');say('');
    try{await task();}catch(e){fail(describe(e));}finally{work(false);}
  }
  const targetOf=(f:Field11)=>f.targets.find(t=>t.id===targets[f.key])??f.targets[0];
  const wide=(f:Field11)=>{const t=targetOf(f);return !!t&&(t.pieces.length>1||t.elsewhere.length>0);};
  function add(){
    if(!piece)return;
    const next=piece.fields.filter(f=>values[f.key]!==undefined).map(f=>({piece:piece.key,key:f.key,value:values[f.key]!,target:targetOf(f)!.id,all:!!whole[f.key],label:piece.label}));
    prepare([...rows.filter(r=>!next.some(n=>n.piece===r.piece&&n.key===r.key)),...next]);clear();say('Cambios añadidos a la propuesta.');
  }
  const bare=(list:Row[]):Intent11[]=>list.map(({label:_,...i})=>i);
  async function open(next:Draft11){
    review(next);keep(next.changes.map((_,i)=>i));explain('');compare(undefined);
  }
  const propose=()=>run(async()=>open(await port.codePropose(bare(rows),state!.revision)));
  function record(outcome:'accepted'|'rejected',title:string,color?:string){
    const why=reason;explain('');
    void taste.change(t=>decide11(t,{title,outcome,reason:why,origin:'Código del proyecto',...(color?{traits:{color}}:{})}));
  }
  const apply=()=>run(async()=>{
    if(!ready||!draft)return;
    const exact=ready.draft;
    const done=await port.codeApply(exact.id,exact.intents.map((_,i)=>i)),background=exact.intents.find(r=>r.key==='background');
    if(exact.id!==draft.id)void port.codeDiscard(draft.id).catch(()=>{});
    record('accepted',done.title.slice(0,160),background?.value);
    prepare(rows.filter((_,i)=>!kept.includes(i)));review(undefined);offer([]);
    say('Cambio escrito en '+done.files.length+(done.files.length===1?' archivo.':' archivos.'));await refresh();
  });
  const discard=()=>run(async()=>{record('rejected',draft!.changes.map(c=>c.detail).join(' · ').slice(0,160));await port.codeDiscard(draft!.id);review(undefined);});
  /** Cinco direcciones para la pieza elegida. Ninguna se escribe hasta revisarla y aprobarla. */
  const alternatives=()=>run(async()=>{
    explain('');
    const field=(k:string)=>piece!.fields.find(f=>f.key===k),paper=field('background'),ink=field('color'),round=field('borderRadius');
    if(!paper?.targets.length)throw Error('Elige una pieza con un fondo que se pueda editar.');
    const list:typeof five=[];
    for(const option of options11(defaultBrand,defaults(defaultBrand),memory)){
      const palette=option.design[option.design.mode];
      const want=[[paper,palette.primary],[ink,palette.background],[round,String(Math.min(32,option.design.radius))]] as const;
      const intents=want.flatMap(([f,value]):Intent11[]=>{const t=f&&targetOf(f);return f&&t&&t.value.toLowerCase()!==value.toLowerCase()&&t.value!==value+'px'?[{piece:piece!.key,key:f.key,value,target:t.id,all:!!whole.five}]:[];});
      if(!intents.length)continue;
      const made=await port.codePropose(intents,state!.revision);
      list.push({name:option.name,color:palette.primary,draft:made,shot:await port.codeShot(width,state!.revision,made.id)});
    }
    offer(list);
  });
  const locks=state?.locks??[],component=piece?.component??'';
  const toggle=(lock:Lock11)=>run(async()=>{
    const has=locks.some(l=>l.component===lock.component&&l.kind===lock.kind);
    await port.codeLocks(has?locks.filter(l=>l.component!==lock.component||l.kind!==lock.kind):[...locks,lock]);await refresh();
  });
  const lockRow=(name:string,title:string)=><div className="ct-row"><span>{title}</span>{(['content','style'] as const).map(kind=><label className="ct-check" key={kind}><input type="checkbox" disabled={busy}
    checked={locks.some(l=>l.component===name&&l.kind===kind)} onChange={()=>void toggle({component:name,kind})}/>{kind==='content'?'Contenido':'Estilo'}</label>)}</div>;

  if(!state)return <>{problem?<p role="alert">{problem}</p>:<p role="status">Leyendo el proyecto…</p>}<button onClick={()=>void refresh('',{})}>Volver a leer</button></>;
  return <>
    <div className="ct-row"><label>Pantalla<select value={state.view.screen} onChange={e=>{go(e.target.value);choose({});select(undefined);review(undefined);offer([]);prepare([]);}}>
      {state.view.screens.map(s=><option key={s.id} value={s.id}>{s.name+' · '+s.file}</option>)}</select></label>
      {state.view.states.map(s=><label key={s.id}>{s.component+' · '+s.name}<select value={s.choices.indexOf(s.value)} onChange={e=>{choose({...chosen,[s.id]:s.choices[Number(e.target.value)]!});review(undefined);offer([]);}}>
        {s.choices.map((c,i)=><option key={i} value={i}>{stateName(c)}</option>)}</select></label>)}
      <label>Ancho<select value={width} onChange={e=>size(Number(e.target.value))}>{[390,768,1120].map(n=><option key={n} value={n}>{n} px</option>)}</select></label>
      <button aria-label="Ayuda del proyecto" onClick={help}>?</button></div>
    {locked&&<div className="ct-warning" role="alert"><strong>El código tiene un error. Se conserva la última vista válida.</strong>
      <ul>{state.stale.map(p=><li key={p.file+p.line}>{p.file?at(p)+' · ':''}{p.message}</li>)}</ul></div>}
    {!locked&&state.view.problems.length>0&&<div className="ct-warning"><strong>Archivos que no se pudieron leer</strong><ul>{state.view.problems.slice(0,8).map(p=><li key={p.file}>{at(p)} · {p.message}</li>)}</ul></div>}
    {shot&&<Picture {...{shot,pick}} select={choosePiece}/>}
    <small>{state.view.warnings.join(' ')}{state.omitted?' Se omitieron '+state.omitted+' archivos por tamaño o cantidad.':''}</small>
    <div className="ct-grid"><section className="ct-box"><label>Buscar pieza<input value={query} onChange={e=>search(e.target.value)}/></label>
      <div className="rv-nodes" role="listbox" aria-label="Piezas de la pantalla">{pieces.slice(0,300).map(p=><button key={p.key} role="option" aria-selected={p.key===pick} title={at(p)}
        style={{paddingInlineStart:8+Math.min(p.depth,8)*8}} onClick={()=>choosePiece(p.key)}>{p.label}</button>)}</div>
      {pieces.length>300&&<small>Se muestran 300. Usa la búsqueda para llegar a las demás.</small>}</section>
    <section className="ct-box" aria-label="Pieza elegida">{!piece?<p>Elige una pieza en la imagen o en la lista.</p>:<>
      <strong>{piece.label}</strong><small>{at(piece)}{piece.component?' · '+piece.component:''}</small>
      {piece.path.length>0&&<small>Se usa en: {piece.path.map(p=>p.tag+' ('+at(p)+')').join(' › ')}</small>}
      {piece.note&&<small>{piece.note}</small>}
      {piece.fields.map(f=>{
        const t=targetOf(f),value=values[f.key]??initial(f);
        const set=(v:string)=>{const next={...values};if(v===initial(f)||!v&&!contentKey11(f.key))delete next[f.key];else next[f.key]=v;edit(next);fail('');say('');};
        if(!t)return f.value||contentKey11(f.key)?<div key={f.key}><small>{keyNames11[f.key]} · {f.value||'Sin valor'}</small><br/><small>Solo lectura. {f.reason}.</small></div>:null;
        return <div key={f.key} className="pj-field"><label>{keyNames11[f.key]}{colors.includes(f.key)?<input type="color" aria-label={keyNames11[f.key]} disabled={locked} value={value||'#000000'} onChange={e=>set(e.target.value)}/>:
          numeric.includes(f.key)?<input type="number" aria-label={keyNames11[f.key]} disabled={locked} min={f.key==='fontSize'?8:0} max={400} value={value} placeholder={f.value||'Heredado'} onChange={e=>set(e.target.value)}/>:
          <textarea rows={2} aria-label={keyNames11[f.key]} disabled={locked} value={value} maxLength={2000} onChange={e=>set(e.target.value)}/>}</label>
          {(values[f.key]!==undefined||f.key==='background')&&<>{f.targets.length>1&&<label>Dónde escribir<select aria-label={'Dónde escribir · '+keyNames11[f.key]} value={t.id} onChange={e=>{aim({...targets,[f.key]:e.target.value});agree({...whole,[f.key]:false});}}>
            {f.targets.map(x=><option key={x.id} value={x.id}>{x.label+' · '+at(x)}</option>)}</select></label>}
            {values[f.key]!==undefined&&wide(f)&&<div className="ct-warning"><span>Cambia {t.pieces.length} {t.pieces.length===1?'pieza':'piezas'} de esta pantalla{t.elsewhere.length?' y '+t.elsewhere.length+' usos más: '+t.elsewhere.slice(0,4).map(at).join(', '):''}.</span>
              <label className="ct-check"><input type="checkbox" checked={!!whole[f.key]} onChange={e=>agree({...whole,[f.key]:e.target.checked})}/>Cambiar todas</label></div>}</>}
        </div>;
      })}
      <button disabled={!!draft||locked||!Object.keys(values).length||piece.fields.some(f=>values[f.key]!==undefined&&wide(f)&&!whole[f.key])} onClick={add}>Añadir a la propuesta</button>
      <div className="ct-row"><button disabled={locked||busy||!piece.fields.find(f=>f.key==='background')?.targets.length||!whole.five&&piece.fields.some(f=>['background','color','borderRadius'].includes(f.key)&&wide(f))} onClick={()=>void alternatives()}>Ver cinco propuestas</button>
        {piece.fields.some(f=>['background','color','borderRadius'].includes(f.key)&&wide(f))&&<label className="ct-check"><input type="checkbox" checked={!!whole.five} onChange={e=>agree({...whole,five:e.target.checked})}/>También en las piezas que comparten estilo</label>}</div>
    </>}</section></div>
    {piece&&studio.team&&!locked&&!draft&&!rows.length&&<details key={piece.key+state.revision} className="cn-card">
      <summary>Encargar esta pieza al equipo</summary>
      <ProjectTeam taste={taste} studio={studio} piece={piece} revision={state.revision} ready={next=>void run(async()=>{
        prepare(next.intents.map(i=>({...i,label:piece.label})));offer([]);await open(next);
      })}/>
    </details>}
    {five.length>0&&<section className="ct-box" aria-label="Cinco propuestas"><div className="ct-row"><strong>Propuestas para esta pieza</strong>
      <button disabled={busy} onClick={()=>void run(async()=>{for(const o of five)await port.codeDiscard(o.draft.id);record('rejected','Cinco propuestas de estilo');offer([]);review(undefined);})}>Descartar todas</button></div>
      <div className="pj-five">{five.map(o=><div key={o.draft.id}><Picture near shot={o.shot} pick={pick}/><button disabled={busy} onClick={()=>{
        prepare(o.draft.changes.map((c,i)=>({...o.draft.intents[i]!,label:c.detail})));void run(()=>open(o.draft));}}>Revisar {o.name}</button></div>)}</div></section>}
    {rows.length>0&&!draft&&<section className="ct-box" aria-label="Cambios preparados"><strong>Cambios preparados · {rows.length}</strong>
      {rows.map((r,i)=><div className="ct-row" key={r.piece+r.key}><span>{r.label} · {keyNames11[r.key]} → {r.value}</span><button aria-label={'Quitar '+keyNames11[r.key]+' de '+r.label} onClick={()=>prepare(rows.filter((_,n)=>n!==i))}>Quitar</button></div>)}
      <button className="fs-primary" disabled={busy||locked} onClick={()=>void propose()}>Revisar propuesta</button></section>}
    {draft&&<section className="ct-box" aria-label="Propuesta de código"><strong>Propuesta · {draft.changes.length}</strong>
      <p>Los archivos siguen intactos. Elige qué cambios aceptas.</p>
      {draft.changes.map((c,i)=><label className="ct-option" key={i}><input type="checkbox" disabled={busy} checked={kept.includes(i)} onChange={e=>keep(e.target.checked?[...kept,i].sort((a,b)=>a-b):kept.filter(n=>n!==i))}/>
        <span>{c.detail}<br/><small>{at(c)}{c.pieces.length>1?' · Afecta a '+c.pieces.slice(0,6).map(k=>names.get(k)??k).join(', '):''}</small>{c.warnings.map(w=><small className="ct-warning" key={w}><br/>{w}</small>)}</span></label>)}
      {!kept.length?<small>Selecciona al menos un cambio para ver el resultado.</small>:
        !ready&&!locked&&!problem&&<small role="status">Actualizando la vista con los cambios elegidos…</small>}
      {ready&&<Picture shot={ready.image} pick={ready.draft.changes[0]?.pieces[0]}/>}
      {ready?.draft.files.map(f=><details key={f.file} open={ready.draft.files.length<3}><summary>{f.file}</summary><pre className="pj-diff">{f.lines.map((l,i)=><span key={i} data-kind={l.kind}>{(l.kind==='add'?'+ ':l.kind==='remove'?'− ':'  ')+l.text+'\n'}</span>)}</pre></details>)}
      {taste.value?.remember&&<label>Motivo de tu decisión · Opcional<input value={reason} maxLength={240} onChange={e=>explain(e.target.value)}/></label>}
      <div className="ct-row"><button className="fs-primary" disabled={busy||!ready||locked} onClick={()=>void apply()}>Escribir {kept.length} en el proyecto</button>
        <button disabled={busy} onClick={()=>{review(undefined);}}>Seguir editando</button><button disabled={busy} onClick={()=>void discard()}>Rechazar propuesta</button></div></section>}
    <details><summary>Bloqueos</summary><p>Los textos y estilos bloqueados no se pueden cambiar desde aquí ni por un agente. La lógica y las conexiones siempre quedan fuera.</p>
      {lockRow('','Todo el proyecto')}{component&&lockRow(component,component)}{locks.filter(l=>l.component&&l.component!==component).map(l=><div key={l.component+l.kind}>{lockRow(l.component,l.component)}</div>)}</details>
    <details open={state.history.length>0}><summary>Cambios escritos · {state.history.length}</summary>{!state.history.length&&<p>Aquí podrás restaurar lo que escribas.</p>}
      {[...state.history].reverse().slice(0,20).map(h=><div className="ct-row" key={h.id}><span>{h.title}<br/><small>{h.author.kind==='agent'?h.author.name:'Tú'} · {new Date(h.time).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short'})} · {h.files.map(f=>f.file).join(', ')}</small></span>
        {h.undone?<small>Restaurado</small>:<button disabled={busy} onClick={()=>void run(async()=>{await port.codeUndo(h.id);say('Se restauró la versión anterior.');await refresh();})}>Restaurar</button>}</div>)}</details>
    <details><summary>Qué puede hacer con cada tecnología</summary>{adapters11.map(a=><div key={a.tech}><strong>{a.name}</strong><ul><li>Lee: {a.reads}</li><li>Selecciona: {a.selects}</li><li>Modifica: {a.edits}</li><li>Ejecuta: {a.runs}</li><li>Exporta: {a.exports}</li></ul></div>)}</details>
    {message&&<p role="status">{message}</p>}{problem&&<p role="alert">{problem}</p>}
  </>;
}

function ProjectTeam({studio,piece,revision,ready,taste}:{taste:Tasting11;studio:StudioPort11;piece:Detail11;revision:string;ready:(draft:Draft11)=>void}){
  const fields=Object.fromEntries(piece.fields.filter(f=>{
    const t=f.targets[0];return t&&t.pieces.length<=1&&!t.elsewhere.length;
  }).map(f=>[f.key,f.value]));
  return <TeamStudio taste={taste.value} port={studio} label={piece.label} focus={{surface:'code',piece:piece.key,revision,fields}}
    finish={result=>{if(result.draft)ready(result.draft);}}/>;
}
