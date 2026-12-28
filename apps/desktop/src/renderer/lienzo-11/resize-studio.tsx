import { ModelLabel } from '../ui/model-identity.tsx';
import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {resizeBrief,resizeProposal,resizeTargets,type ResizeTarget} from '../../../../../packages/core/src/lienzo-11-resize.ts';
import {enhance2x} from '../../../../../packages/core/src/lienzo-11-superresolution.ts';
import type {Proposal11,Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {Channel11} from './connected-studio.tsx';
import type {ResizeTopic} from './resize-guidance.ts';
import {isSafeRasterDataUrl,safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';

type Props={shot:Work11&{page:string;pick?:string};channel?:Channel11;help:(k:ResizeTopic)=>void;
  review:(kind:'resize'|'enhance',fn:()=>Proposal11)=>void;close:()=>void};
const message=(e:unknown)=>e instanceof Error?e.message:'No se pudo calcular la propuesta.';
const keys=Object.keys(resizeTargets) as ResizeTarget[];

async function magnify(src:string){
  const img=new Image();
  img.src=src;
  await img.decode();
  const w=img.naturalWidth,h=img.naturalHeight;
  if(!w||!h||w*h>1000000||Math.max(w,h)>4096)throw Error('Elige una imagen de hasta un millón de píxeles y 4096 px por lado.');
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('No se pudo abrir la imagen en este equipo.');
  ctx.drawImage(img,0,0);
  const {pixels,width,height,samples,active,validation}=enhance2x(w,h,ctx.getImageData(0,0,w,h).data);
  canvas.width=width;canvas.height=height;
  const out=ctx.createImageData(width,height);out.data.set(pixels);ctx.putImageData(out,0,0);
  const png=canvas.toDataURL('image/png');
  if(!isSafeRasterDataUrl(png))throw Error('No se pudo generar el PNG.');
  const replacement=png.length<=1398100?png:canvas.toDataURL('image/webp',.96);
  return {w,h,width,height,samples,active,validation,png,replacement:replacement.length<=1398100?replacement:undefined};
}
function Picture({shot,help,review}:Props){
  const list=useMemo(()=>shot.doc.pages.flatMap(page=>page.layers.flatMap(layer=>
    layer.kind==='image'&&layer.src&&!layer.hidden&&!layer.locked?[{page,layer}]:[])),[shot.doc]);
  const [id,choose]=useState(shot.pick);
  const item=list.find(l=>l.layer.id===id)??list.find(l=>/^bruma-deco-.+-cover$/.test(l.layer.id))??list[0];
  const [result,show]=useState<Awaited<ReturnType<typeof magnify>>>(),[busy,wait]=useState(false);
  const [error,warn]=useState(''),[real,zoom]=useState(false),[before,toggle]=useState(false);
  if(!item)return <p>Agrega una imagen visible y desbloqueada para probar la ampliación.</p>;
  const {layer,page}=item;
  const shown = safeRasterDataUrl(!result||before?layer.src:result.png);
  async function run(){
    wait(true);show(undefined);warn('');toggle(false);zoom(false);
    try{show(await magnify(layer.src!));}catch(e){warn(message(e));}finally{wait(false);}
  }
  function replace(){
    const src=result?.replacement;
    if(!src)return;
    review('enhance',()=>({
      page:page.id,pick:layer.id,meta:shot.meta,title:'Ampliar una imagen',
      details:[page.name+' · '+layer.name,result.width+' × '+result.height+' px · '+(src===result.png?'PNG':'WebP'),
        'Se conserva la posición y el tamaño de la capa.'],
      doc:{...shot.doc,pages:shot.doc.pages.map(p=>p.id!==page.id?p:{...p,layers:p.layers.map(l=>l.id===layer.id?{...l,src}:l)})}
    }));
  }
  return <div className="cn-stack" data-free-help="enhance">
    <label>Imagen de origen<select aria-label="Imagen de origen" value={layer.id} disabled={busy}
      onChange={e=>{choose(e.target.value);show(undefined);warn('');zoom(false);}}>
      {list.map(({page,layer})=><option key={layer.id} value={layer.id}>{page.name} · {layer.name}</option>)}
    </select></label>
    <p>El modelo aprende de fragmentos de esta imagen en tu equipo. Hasta 1 megapíxel de origen. No se envía la foto.</p>
    <div className="dv-photo">{shown&&<img alt={before||!result?'Imagen original':'Resultado 2×'}
      src={shown} style={real&&result?{width:result.width,maxWidth:'none',maxHeight:'none'}:{}}/>}</div>
    <button disabled={busy} className="fs-primary" onClick={()=>void run()}>{busy?'Analizando…':'Calcular ampliación'}</button>
    {error&&<p role="alert">{error}</p>}
    {result&&<div className="cn-card" data-free-help="enhanceReview">
      <div className="fs-row"><strong>{result.w} × {result.h} → {result.width} × {result.height} px</strong>
        <button aria-label="Ayuda del resultado" onClick={()=>help('enhanceReview')}>?</button></div>
      <p role="status">{result.active?'Modelo local · '+result.samples+' muestras · '+result.validation+' de validación':
        'Interpolación bilineal · No se comprobó una ventaja del modelo en esta imagen.'}</p>
      <p>Compara bordes y texturas. Una mejora estimada no garantiza que el detalle sea fiel al original.</p>
      <div className="cn-buttons">
        <button onClick={()=>toggle(!before)} aria-pressed={before}>{before?'Ver resultado':'Comparar original'}</button>
        <button onClick={()=>zoom(!real)} aria-pressed={real}>{real?'Ajustar vista':'Ver al 100 %'}</button>
        <button onClick={()=>{const a=document.createElement('a');a.download='Lienzo-2x.png';a.href=result.png;a.click();}}>Descargar PNG 2×</button>
      </div>
      {result.replacement?<><p>{result.replacement===result.png?'Puedes sustituir la imagen conservando su marco.':'La capa usará WebP comprimido para respetar el límite de 1 MiB. La descarga conserva el PNG.'}</p>
        <button className="fs-primary" onClick={replace}>Revisar reemplazo</button></>:<p>La imagen supera 1 MiB. Descarga el PNG por separado.</p>}
    </div>}
  </div>;
}

export function ResizeStudio(props:Props){
  const {shot,channel,help,review,close}=props;
  const [photo,show]=useState(false),[target,choose]=useState<ResizeTarget>(shot.doc.w===1120?'mobile':'desktop');
  const [reply,edit]=useState(''),[consent,allow]=useState(false),[busy,wait]=useState(false),[error,warn]=useState('');
  const active=channel?.direct;
  const stop=useRef<(()=>void)|undefined>(undefined);
  useLayoutEffect(()=>()=>{stop.current?.();stop.current=undefined;},[]);
  useLayoutEffect(()=>{allow(false);edit('');if(active)warn('');},[active?.identity,target,photo]);
  const brief=useMemo(()=>{try{return {text:resizeBrief(shot,target)};}catch(e){return {error:message(e)};}},[shot.doc,target]);
  async function send(){
    if(!active||!brief.text||!consent||busy)return;
    stop.current=active.stop;wait(true);allow(false);warn('');edit('');
    try{
      const response=await active.send(brief.text,'resize');
      if(stop.current===active.stop){resizeProposal(shot,target,response);edit(response);}
    }catch(e){warn(message(e));}finally{stop.current=undefined;wait(false);}
  }
  return <div className="cn-stack">
    <div className="cn-buttons">
      <button disabled={busy} aria-pressed={!photo} onClick={()=>show(false)}>Composición</button>
      <button disabled={busy} data-free-help="enhance" aria-pressed={photo} onClick={()=>show(true)}>Imagen 2×</button>
      <button aria-label="Ayuda del ajuste" onClick={()=>help(photo?'enhance':'resize')}>?</button>
    </div>
    {photo?<Picture {...props}/>:<>
      <p>Adaptar las {shot.doc.pages.length} pantallas desde {shot.doc.w} × {shot.doc.h} px. Las pantallas con capas bloqueadas conservan sus posiciones.</p>
      <div className="dv-sizes">{keys.map(key=>{
        const size=resizeTargets[key];
        return <button key={key} aria-label={size.name} disabled={busy} aria-pressed={target===key} onClick={()=>choose(key)}>
          <i style={{aspectRatio:size.w+'/'+size.h}}/><b>{size.name}</b><small>{size.w} × {size.h}</small></button>;
      })}</div>
      {brief.error?<p role="alert">{brief.error}</p>:<>
        <button className="fs-primary" disabled={busy} onClick={()=>review('resize',()=>resizeProposal(shot,target))}>Revisar ajuste local</button>
        <details className="cn-card" data-free-help="resizeAgent">
          <summary>Consultar al agente</summary>
          <div className="cn-stack">
            <p>El modelo elige una opción por pantalla. Este encargo solo incluye medidas, recuentos y alternativas. Un hilo activo puede conservar consultas anteriores.</p>
            <button onClick={()=>help('resizeAgent')}>Guía del ajuste con agente</button>
            <label>Encargo de ajuste<textarea aria-label="Encargo de ajuste" value={brief.text} readOnly rows={5} onFocus={e=>e.target.select()}/></label>
            {channel&&<button disabled={busy} onClick={channel.choose}>{active?<ModelLabel id={active.model}>{active.label}</ModelLabel>:'Elegir agente'}</button>}
            {active&&<><label className="fs-check"><input type="checkbox" disabled={busy} checked={consent} onChange={e=>allow(e.target.checked)}/>Autorizo este envío a {active.label}.</label>
              {busy?<button onClick={()=>active.stop()}>Detener espera</button>:<button disabled={!consent} onClick={()=>void send()}>Pedir ajuste al modelo</button>}</>}
            <label>Respuesta de ajuste<textarea aria-label="Respuesta de ajuste" value={reply} rows={2} maxLength={2048} disabled={busy} onChange={e=>edit(e.target.value)}/></label>
            {error&&<p role="alert">{error}</p>}
            <button disabled={busy||!reply.trim()} onClick={()=>review('resize',()=>resizeProposal(shot,target,reply))}>Revisar ajuste del agente</button>
          </div>
        </details>
      </>}
    </>}
    <button onClick={close}>Volver al diseño</button>
  </div>;
}
