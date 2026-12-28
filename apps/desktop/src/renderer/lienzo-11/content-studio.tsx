import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {Work11,StudioSource} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {FreeDoc,FreeLayer} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {contentRows,formatSample11,placeholders11,regions11,reviseContent11,termChange11,textProblem11,
  type ContentChange11,type Region11} from '../../../../../packages/core/src/lienzo-11-content.ts';
import {blankGuide11,localeNotes11,setTranslation11,translationChanges11,type Guide11} from '../../../../../packages/core/src/lienzo-11-voice.ts';
import {VoiceStudio} from './voice-studio.tsx';
import './content-studio.css';

type Props={shot:Work11;source:StudioSource;help:(key:Mode)=>void;close:()=>void;keep:(guide:Guide11)=>string;locate:(id:string)=>void;
  review:(next:FreeDoc,details:string[])=>void};
type Mode='glossary'|'language'|'voice';
const size=8;
function Fit({layer,text,lang,scale}:{layer:FreeLayer;text:string;lang:Region11;scale:number}){
  const measure=useRef<HTMLDivElement>(null);
  const [overflow,set]=useState(false);
  const field=layer.kind==='input'||layer.kind==='email';
  useLayoutEffect(()=>{
    const el=measure.current;
    if(el)set(el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1);
  },[layer,text,lang,scale]);
  return <>
    <div className="ct-crop" aria-hidden="true">
      <div ref={measure} lang={lang} dir={lang==='ar-EG'?'rtl':'ltr'} style={{
        width:layer.w,height:layer.h,fontSize:layer.size*scale,fontFamily:(layer.font??'Segoe UI')+', sans-serif',
        fontWeight:layer.kind==='heading'||layer.kind==='button'?700:400,whiteSpace:field?'pre':'pre-wrap',
        paddingInline:field||layer.kind==='card'||layer.kind==='button'?12:0
      }}>{text}</div>
    </div>
    <small className={overflow?'ct-warning':''}>Ajuste estimado en {layer.w} × {layer.h} px al {scale*100} % · {overflow?'Podría recortarse':'Cabe en la capa'}</small>
  </>;
}
export function ContentStudio({shot,help,close,review,keep,locate}:Props){
  const guide=shot.meta.guide??blankGuide11();
  const rows=useMemo(()=>contentRows(shot),[shot]);
  const [mode,switchTo]=useState<Mode>('glossary');
  const [term,search]=useState(''),[replacement,replace]=useState('');
  const [excluded,exclude]=useState<Set<string>>(new Set()),[page,turn]=useState(0);
  const [id,choose]=useState((shot as Work11&{pick?:string}).pick);
  const [lang,translate]=useState<Region11>('en-US'),[n,quantity]=useState(2);
  const [expand,stretch]=useState(false),[large,zoom]=useState(false);
  const [drafts,save]=useState<Record<string,string>>({});
  const [error,fail]=useState(''),[message,say]=useState('');
  const [together,compare]=useState(false);
  const matches=useMemo(()=>rows.flatMap(({page,layer,reason})=>{
    const match=termChange11(layer.text,term,replacement);
    if(!match)return [];
    return [{id:layer.id,page,name:layer.name,before:layer.text,after:match.after,reason:reason||match.problem}];
  }),[rows,term,replacement]);
  const changes=matches.filter(m=>!m.reason&&!excluded.has(m.id));
  const result=rows.find(row=>row.layer.id===id)??rows.find(row=>!row.reason)??rows[0];
  const sample=formatSample11(lang,n);
  const layer=result?.layer;
  const key=layer?.id+'/'+lang;
  const kept=layer&&guide.translations[layer.id]?.[lang];
  const variant=drafts[key]??kept??layer?.text??'';
  const ready=useMemo(()=>translationChanges11(shot,guide,lang),[shot,guide,lang]);
  const notes=localeNotes11(variant,lang);
  const issue=result?.reason||(layer?textProblem11(layer.text,variant):'');
  const test=expand?variant+' '+variant:variant;
  const direction=sample.rtl?'rtl':'ltr';
  function submit(edits:ContentChange11[]){
    fail('');
    try{
      const {next,details}=reviseContent11(shot,edits);
      review(next,details);
    }catch(e){fail(e instanceof Error?e.message:'Revisa el contenido e inténtalo de nuevo.');}
  }
  function selectMode(next:Mode){switchTo(next);fail('');say('');}
  function keepTranslation(text:string){
    if(!layer)return;
    say('');
    const problem=keep(setTranslation11(guide,layer.id,lang,text));
    fail(problem);
    if(problem)return;
    const rest={...drafts};delete rest[key];save(rest);
    say(text?'Traducción guardada en el documento.':'Traducción retirada del documento.');
  }
  let variables:string[]=[];
  if(layer)try{variables=placeholders11(layer.text);}catch{/* The validation message explains the issue. */}
  return <div className="ct-studio" data-free-help={mode}>
    <div className="ct-row">
      <button aria-pressed={mode==='glossary'} onClick={()=>selectMode('glossary')}>Sustituir término</button>
      <button aria-pressed={mode==='language'} onClick={()=>selectMode('language')}>Probar idiomas</button>
      <button aria-pressed={mode==='voice'} onClick={()=>selectMode('voice')}>Manual de voz</button>
      <button aria-label="Ayuda de textos" onClick={()=>help(mode)}>?</button>
    </div>
    {!layer?<p>Agrega una capa de texto o un botón visible para empezar.</p>:mode==='voice'?<VoiceStudio {...{shot,guide,keep,submit,locate}}/>:mode==='glossary'?<>
      <p>Busca un texto en todas las pantallas. Respeta mayúsculas y puede coincidir con parte de una palabra.</p>
      <div className="ct-grid">
        <label>Buscar texto<input value={term} maxLength={2000} placeholder="sesión" onChange={e=>{
          search(e.target.value);exclude(new Set());turn(0);fail('');
        }}/></label>
        <label>Sustituir por<input value={replacement} maxLength={2000} placeholder="cuenta" onChange={e=>{
          replace(e.target.value);fail('');
        }}/></label>
      </div>
      <p role="status">{term.trim()?matches.length?
        matches.length+' coincidencias por capa · '+changes.length+' para revisión. Desmarca las que quieras conservar.':
        'Sin coincidencias fuera de las variables.':'Se omiten imágenes, formas y capas ocultas. Las variables se conservan.'}</p>
      {matches.slice(page*size,(page+1)*size).map(m=>
        <label className="ct-option" key={m.id}><input type="checkbox" disabled={!!m.reason}
          aria-label={'Incluir '+m.page+' · '+m.name} checked={!m.reason&&!excluded.has(m.id)}
          onChange={e=>{const next=new Set(excluded);if(e.target.checked)next.delete(m.id);else next.add(m.id);exclude(next);fail('');}}/>
          <span><small>{m.page} · {m.name}</small>
            <bdi>{m.before}</bdi>
            {m.reason?<span className="ct-warning">{m.reason}</span>:<bdi className="ct-new">{m.after}</bdi>}
          </span>
        </label>)}
      {matches.length>size&&<div className="ct-row">
        <button disabled={page===0} onClick={()=>turn(page-1)}>Anterior</button>
        <small>{page+1} de {Math.ceil(matches.length/size)}</small>
        <button disabled={(page+1)*size>=matches.length} onClick={()=>turn(page+1)}>Siguiente</button>
      </div>}
      <button className="fs-primary" disabled={!changes.length} onClick={()=>submit(changes)}>Revisar sustituciones</button>
    </>:<>
      <div className="ct-grid">
        <label>Texto de origen<select aria-label="Texto de origen" value={layer.id} onChange={e=>{choose(e.target.value);fail('');}}>
          {rows.map(r=><option key={r.layer.id} value={r.layer.id}>{r.page} · {r.layer.name} {r.reason?' · '+r.reason:''}</option>)}
        </select></label>
        <label>Idioma de prueba<select aria-label="Idioma de prueba" value={lang} onChange={e=>{translate(e.target.value as Region11);fail('');}}>
          {Object.entries(regions11).map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </select></label>
      </div>
      <div className="ct-grid">
        <section className="ct-box"><small>Original · {result?.page}</small><bdi>{layer.text}</bdi></section>
        <label>Traducción manual<textarea aria-label="Traducción manual" rows={3} value={variant} lang={lang} dir={direction} maxLength={2000}
          disabled={!!result?.reason} onChange={e=>{save({...drafts,[key]:e.target.value});fail('');}}/></label>
      </div>
      {variables.length>0&&<small>Conserva estas variables en orden · {variables.join(' · ')}</small>}
      {issue&&<p role="alert" className="ct-warning">{issue}</p>}
      {notes.length>0&&<ul className="ct-warning">{notes.map(note=><li key={note}>{note}</li>)}</ul>}
      <div className="ct-row">
        <button disabled={!!issue||variant===layer.text||variant===kept} onClick={()=>keepTranslation(variant)}>Guardar traducción</button>
        {kept!==undefined&&<button onClick={()=>keepTranslation('')}>Retirar traducción</button>}
        <button aria-pressed={together} onClick={()=>compare(!together)}>Comparar idiomas</button>
      </div>
      {together&&<section className="ct-box" aria-label="Comparación de idiomas">{(Object.keys(regions11) as Region11[]).map(region=>{
        const text=drafts[layer.id+'/'+region]??guide.translations[layer.id]?.[region];
        return <div key={region}><small>{regions11[region]}{text===undefined?' · Sin traducción':''}</small>
          <bdi lang={region} dir={region==='ar-EG'?'rtl':'ltr'}>{text??layer.text}</bdi><Fit layer={layer} text={text??layer.text} lang={region} scale={1}/></div>;
      })}</section>}
      <div className="ct-row">
        <label className="ct-check"><input type="checkbox" checked={expand} onChange={e=>stretch(e.target.checked)}/>Duplicar longitud</label>
        <label className="ct-check"><input type="checkbox" checked={large} onChange={e=>zoom(e.target.checked)}/>Texto al 200 %</label>
      </div>
      <section className="ct-box">
        <small>Prueba de lectura · {sample.rtl?'Derecha a izquierda':'Izquierda a derecha'}</small>
        <div lang={lang} dir={direction} className="ct-read" style={{fontSize:large?'2em':'1em'}}>{test}</div>
        <Fit layer={layer} text={test} lang={lang} scale={large?2:1}/>
      </section>
      <div className="ct-row">
        <label>Reservas de ejemplo<select aria-label="Reservas de ejemplo" value={n} onChange={e=>quantity(Number(e.target.value))}>
          {[0,1,2,3,11,100].map(v=><option key={v}>{v}</option>)}
        </select></label>
        <div lang={lang} dir={direction} className="ct-sample">
          <strong>{sample.label}</strong><div>{sample.date} · {sample.money} · {sample.length}</div>
        </div>
      </div>
      <small>Solo se aplicará el texto que escribas en esta capa. La dirección, el tamaño y las muestras son pruebas locales. Al cerrar se pierden los borradores que no hayas guardado.</small>
      <button className="fs-primary" disabled={!!issue||variant===layer.text} onClick={()=>submit([{id:layer.id,before:layer.text,after:variant}])}>Revisar traducción</button>
      <section className="ct-box"><strong>Llevar {regions11[lang]} al documento</strong>
        <p>{ready.changes.length} textos listos · {ready.missing.length} sin traducir{ready.blocked.length?' · '+ready.blocked.length+' protegidos':''}</p>
        <button disabled={!ready.changes.length} onClick={()=>submit(ready.changes)}>Revisar todos los textos</button>
        <small>Los textos actuales se sustituyen. Guarda antes una versión si quieres conservar las dos.</small></section>
    </>}
    {message&&<p role="status">{message}</p>}
    {error&&<p role="alert">{error}</p>}
    <button onClick={close}>Volver al diseño</button>
  </div>;
}
