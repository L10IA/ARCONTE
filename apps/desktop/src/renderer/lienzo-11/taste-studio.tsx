import {useEffect,useMemo,useRef,useState} from 'react';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import type {Sealed} from '../../../../../packages/core/src/lienzo-11-sealed.ts';
import {blankTaste11,forget11,inferences11,ruleKinds11,type RuleKind11,type Taste11} from '../../../../../packages/core/src/lienzo-11-taste.ts';
import {voices} from '../../../../../packages/core/src/lienzo-11-options.ts';

export type Tasting11={value?:Taste11;problem:string;change:(next:(value:Taste11)=>Taste11)=>Promise<boolean>;clear:()=>Promise<void>};
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudieron guardar las preferencias.';
/** Preferencias del proyecto abierto. Los cambios se guardan de uno en uno y en orden. */
export function useTaste11(port?:StudioPort11):Tasting11{
  const [value,show]=useState<Taste11>(),[problem,fail]=useState('');
  const last=useRef<Sealed<Taste11>|undefined>(undefined),queue=useRef<Promise<unknown>>(Promise.resolve());
  useEffect(()=>{
    let live=true;
    last.current=undefined;show(undefined);fail('');
    if(port?.taste)port.taste().then(entry=>{if(live){last.current=entry;show(entry.value);}},e=>{if(live)fail(describe(e));});
    return ()=>{live=false;};
  },[port]);
  function inOrder<T>(work:()=>Promise<T>){
    const next=queue.current.then(work);
    queue.current=next.catch(()=>{});
    return next;
  }
  return {value,problem,
    change:next=>inOrder(async()=>{
      const entry=last.current;
      if(!entry||!port?.saveTaste)return false;
      try{
        const changed=next(entry.value);
        if(changed===entry.value)return true;
        last.current=await port.saveTaste(changed,entry.revision);show(last.current.value);fail('');return true;
      }catch(e){fail(describe(e));return false;}
    }),
    clear:()=>inOrder(async()=>{
      try{await port!.clearTaste!();last.current=await port!.taste!();show(last.current.value);fail('');}catch(e){fail(describe(e));}
    })};
}
const when=(t:number)=>new Date(t).toLocaleDateString('es-MX',{dateStyle:'medium'});
export function TasteStudio({taste,direction,close}:{taste:Tasting11;direction:()=>void;close:()=>void}){
  const value=taste.value??blankTaste11();
  const [kind,sort]=useState<RuleKind11>('brand'),[text,write]=useState(''),[fixing,fix]=useState<string>(),[erase,ask]=useState(false);
  const found=useMemo(()=>inferences11(value),[value]);
  const titles=new Map(value.decisions.map(d=>[d.id,d.title]));
  const drop=(id:string)=>void taste.change(t=>({...t,rules:t.rules.filter(r=>r.id!==id),decisions:t.decisions.filter(d=>d.id!==id)}));
  async function save(){
    const line=text.replace(/\s+/g,' ').trim();
    if(!line)return;
    const ok=await taste.change(t=>fixing?{...t,rules:t.rules.map(r=>r.id===fixing?{...r,kind,text:line,time:Date.now()}:r)}:
      {...t,rules:[...t.rules,{id:crypto.randomUUID(),kind,text:line,time:Date.now()}]});
    if(ok){write('');fix(undefined);}
  }
  const d=value.direction;
  return <div className="ct-studio" data-free-help="taste">
    <p>Solo valen para este proyecto. Se guardan cifradas en tu equipo y quedan fuera de las descargas.</p>
    <section className="ct-box" aria-label="Reglas del proyecto"><strong>Tus reglas · {value.rules.length}</strong>
      <small>La dirección visual orienta las alternativas. En Equipo puedes elegir qué reglas compartir antes de enviar.</small>
      <div className="ct-row"><span>{d?['Tono '+voices[d.voice].toLowerCase(),d.color&&'Principal '+d.color,d.radius!==undefined&&'Esquinas de '+d.radius+' px'].filter(Boolean).join(' · '):'Sin dirección visual'}</span>
        <button onClick={direction}>Cambiar dirección visual</button></div>
      {value.rules.map(r=><div className="ct-row" key={r.id}><span><small>{ruleKinds11[r.kind]} · {when(r.time)}</small><br/>{r.text}</span>
        <span className="ct-row"><button aria-label={'Corregir la regla '+r.text} onClick={()=>{fix(r.id);sort(r.kind);write(r.text);}}>Corregir</button>
          <button aria-label={'Borrar la regla '+r.text} onClick={()=>{drop(r.id);if(fixing===r.id){fix(undefined);write('');}}}>Borrar</button></span></div>)}
      <div className="ct-grid"><label>Tipo de regla<select value={kind} onChange={e=>sort(e.target.value as RuleKind11)}>
        {Object.entries(ruleKinds11).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>
        <label>Regla<input value={text} maxLength={240} placeholder="Evita los signos de exclamación" onChange={e=>write(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')void save();}}/></label></div>
      <div className="ct-row"><button className="fs-primary" disabled={!text.trim()} onClick={()=>void save()}>{fixing?'Guardar corrección':'Añadir regla'}</button>
        {fixing&&<button onClick={()=>{fix(undefined);write('');}}>Cancelar</button>}</div>
    </section>
    <section className="ct-box" aria-label="Sugerencias"><strong>Sugerencias · {found.length}</strong>
      <small>Se deducen de tus decisiones. Una regla escrita siempre va primero.</small>
      {!found.length&&<p>Aparecerán cuando aceptes dos propuestas con un rasgo común.</p>}
      {found.map(i=><div className="ct-row" key={i.id}><span>{i.text}<br/><small>Se apoya en: {i.because.map(id=>titles.get(id)).join(', ')}</small>
        {i.overruled&&<><br/><small>Sin efecto. Ya decide tu regla: {i.overruled}</small></>}</span>
        <span className="ct-row">{!i.overruled&&<button onClick={()=>void taste.change(t=>({...t,direction:{voice:'original',...t.direction,...i.direction}}))}>Convertir en regla</button>}
          <button onClick={()=>void taste.change(t=>forget11(t,i.id))}>Olvidar</button></span></div>)}
      {value.forgotten.length>0&&<button onClick={()=>void taste.change(t=>({...t,forgotten:[]}))}>Recuperar sugerencias olvidadas · {value.forgotten.length}</button>}
    </section>
    <section className="ct-box" aria-label="Decisiones"><strong>Decisiones · {value.decisions.length}</strong>
      <label className="ct-check"><input type="checkbox" checked={value.remember} onChange={e=>{const remember=e.target.checked;void taste.change(t=>({...t,remember}));}}/>Recordar lo que acepto y rechazo</label>
      {[...value.decisions].reverse().slice(0,40).map(x=><div className="ct-row" key={x.id}><span><small>{x.outcome==='accepted'?'Aceptada':'Rechazada'} · {when(x.time)} · {x.origin}</small><br/>{x.title}
        {x.reason&&<><br/><small>Motivo: {x.reason}</small></>}</span><button aria-label={'Borrar la decisión '+x.title} onClick={()=>drop(x.id)}>Borrar</button></div>)}
      {value.decisions.length>40&&<small>Se muestran las 40 más recientes.</small>}
    </section>
    {taste.problem&&<p role="alert">{taste.problem}</p>}
    <div className="ct-row">{erase?<><span>Se borrarán todas las preferencias de este proyecto.</span>
      <button onClick={()=>{ask(false);void taste.clear();}}>Borrar todo</button><button onClick={()=>ask(false)}>Conservar</button></>:
      <button onClick={()=>ask(true)}>Borrar las preferencias del proyecto</button>}
      <button onClick={close}>Volver al diseño</button></div>
  </div>;
}
