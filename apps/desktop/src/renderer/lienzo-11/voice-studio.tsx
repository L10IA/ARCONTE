import {useMemo,useState} from 'react';
import type {Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {ContentChange11} from '../../../../../packages/core/src/lienzo-11-content.ts';
import {inspectVoice11,snippet11,snippets11,validateGuide11,voiceFixes11,type Guide11,type Snippet11}
  from '../../../../../packages/core/src/lienzo-11-voice.ts';

type Props={shot:Work11;guide:Guide11;keep:(guide:Guide11)=>string;submit:(changes:ContentChange11[])=>void;
  locate:(id:string)=>void};
const tones={close:'Cercano',neutral:'Neutro',formal:'Formal'};
const addresses={any:'Sin preferencia',tu:'De tú',usted:'De usted'};

export function VoiceStudio({shot,guide,keep,submit,locate}:Props){
  const [draft,edit]=useState<Guide11>(guide);
  const [use,prefer]=useState(''),[avoid,reject]=useState('');
  const [kind,choose]=useState<Snippet11>('empty'),[subject,about]=useState('');
  const [message,say]=useState(''),[problem,fail]=useState('');
  const changed=JSON.stringify({...draft,translations:{}})!==JSON.stringify({...guide,translations:{}});
  const findings=useMemo(()=>inspectVoice11(shot,draft),[shot,draft]);
  const fixes=useMemo(()=>voiceFixes11(findings),[findings]);
  const ideas=useMemo(()=>{try{return snippet11(kind,subject,draft.address);}catch{return [];}},[kind,subject,draft.address]);
  function change(values:Partial<Guide11>){edit({...draft,...values});say('');fail('');}
  function add(){
    const next={...draft,terms:[...draft.terms,{use:use.trim(),avoid:avoid.split(',').map(s=>s.trim()).filter(Boolean)}]};
    try{validateGuide11(next,shot.doc);}
    catch(e){fail(e instanceof Error?e.message:'Revisa el término.');return;}
    edit(next);prefer('');reject('');say('');fail('');
  }
  function save(){
    const issue=keep({...draft,translations:guide.translations});
    if(issue)fail(issue);else{fail('');say('Manual guardado en el documento. Guarda una versión para conservarlo en el proyecto.');}
  }
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);say('Texto copiado. Pégalo en la capa y adáptalo.');}
    catch{say('Selecciona el texto y usa Ctrl + C.');}
  }
  return <>
    <p>El manual acompaña al documento y se revisa en este equipo. Señala lo que conviene leer. La decisión es tuya.</p>
    <div className="ct-grid">
      <label>Público<input value={draft.audience} maxLength={200} placeholder="Personas que reservan por primera vez" onChange={e=>change({audience:e.target.value})}/></label>
      <label>Tono<select value={draft.tone} onChange={e=>change({tone:e.target.value as Guide11['tone']})}>
        {Object.entries(tones).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>Trato<select value={draft.address} onChange={e=>change({address:e.target.value as Guide11['address']})}>
        {Object.entries(addresses).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>Palabras por frase, como máximo · {draft.maxWords}<input type="range" min={6} max={60} value={draft.maxWords}
        onChange={e=>change({maxWords:Number(e.target.value)})}/></label>
    </div>
    <section className="ct-box">
      <strong>Glosario · {draft.terms.length}</strong>
      {draft.terms.map((term,i)=><div className="ct-row" key={term.use+i}>
        <span><bdi className="ct-new">{term.use}</bdi><small>Evitar · {term.avoid.join(', ')}</small></span>
        <button aria-label={'Quitar '+term.use} onClick={()=>change({terms:draft.terms.filter((_,n)=>n!==i)})}>Quitar</button>
      </div>)}
      <div className="ct-grid">
        <label>Término recomendado<input value={use} maxLength={80} placeholder="cuenta" onChange={e=>prefer(e.target.value)}/></label>
        <label>Palabras que se evitan<input value={avoid} maxLength={400} placeholder="usuario, perfil" onChange={e=>reject(e.target.value)}/></label>
      </div>
      <button disabled={!use.trim()||!avoid.trim()} onClick={add}>Añadir al glosario</button>
    </section>
    <button className="fs-primary" disabled={!changed} onClick={save}>Guardar manual</button>
    <section className="ct-box">
      <strong>Revisión del documento · {findings.length}</strong>
      {!findings.length&&<p>Sin observaciones con estas reglas.</p>}
      {findings.slice(0,40).map((f,i)=><div className="ct-row" key={i}>
        <span><small>{f.page} · {f.name}</small><bdi>{f.text}</bdi><span className="ct-warning">{f.detail}</span></span>
        <button onClick={()=>locate(f.id)}>Ir a la capa</button>
      </div>)}
      {findings.length>40&&<small>Se muestran 40. Corrige estas y repite la revisión.</small>}
      {fixes.length>0&&<button onClick={()=>submit(fixes)}>Revisar sustituciones del glosario · {fixes.length}</button>}
    </section>
    <details className="ct-box"><summary>Textos de partida</summary>
      <div className="ct-grid">
        <label>Situación<select value={kind} onChange={e=>choose(e.target.value as Snippet11)}>
          {(Object.keys(snippets11) as Snippet11[]).map(k=><option key={k} value={k}>{snippets11[k].title}</option>)}</select></label>
        <label>De qué se trata<input value={subject} maxLength={80} placeholder="tus reservas" onChange={e=>about(e.target.value)}/></label>
      </div>
      {ideas.map(text=><div className="ct-row" key={text}><bdi>{text}</bdi><button onClick={()=>void copy(text)}>Copiar</button></div>)}
      <small>Son plantillas locales. No se envía nada a un agente.</small>
    </details>
    {message&&<p role="status">{message}</p>}
    {problem&&<p role="alert">{problem}</p>}
  </>;
}
