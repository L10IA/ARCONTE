import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {issuesFree} from '../../../../../packages/core/src/lienzo-11-free.ts';
import type {StudioSource,Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {formats,illustration,imageFile,pagePDF,reactFile,reviewFile,type Format} from './delivery-files.ts';
import {film11,rates11} from '../../../../../packages/core/src/lienzo-11-video.ts';
import {videoFile} from './video-file.ts';
import {useRaster} from './raster.ts';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';
import './delivery-studio.css';

const labels={raster:'Imagen',pdf:'PDF',video:'Vídeo',react:'Proyecto React',reviewPack:'Paquete de revisión'};
type Topic=keyof typeof labels;
type Props={shot:Work11&{page?:string};source:StudioSource;help:(key:Topic)=>void;close:()=>void};

function download(blob:Blob,name:string){
  const link=document.createElement('a');
  link.download=name;link.href=URL.createObjectURL(blob);
  document.body.append(link);
  try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),60000);}
}

export function DeliveryStudio({shot,source,help,close}:Props){
  const {doc}=shot;
  const [topic,show]=useState<Topic>('raster');
  const [id,select]=useState(shot.page??doc.start);
  const [format,pick]=useState<Format>('PNG'),[scale,resize]=useState(1);
  const [editable,include]=useState(false);
  const [scope,record]=useState(''),[hold,rest]=useState(1000),[fps,flow]=useState(30);
  const [busy,wait]=useState(false),[message,say]=useState(''),[problem,fail]=useState('');
  const active=useRef<AbortController|null>(null);
  useLayoutEffect(()=>()=>{active.current?.abort();},[]);
  const page=doc.pages.find(p=>p.id===id)??doc.pages[0]!;
  const number=doc.pages.indexOf(page)+1;
  const pixelScale=format==='SVG'?1:scale;
  const issues=useMemo(()=>issuesFree(doc),[doc]);
  const preview=useMemo(()=>{
    try{return illustration(doc,page.id);}catch{return '';}
  },[doc,page.id]);
  const raster=useRaster(preview);
  const shown = safeRasterDataUrl(raster);
  const pages=doc.pages.length===1?'1 pantalla':doc.pages.length+' pantallas';
  const film=useMemo(()=>{
    if(topic!=='video')return undefined;
    const order=scope?[scope]:[doc.start,...doc.pages.map(p=>p.id).filter(p=>p!==doc.start)];
    try{return {plan:film11(doc,order,hold,fps)};}catch(e){return {problem:e instanceof Error?e.message:''};}
  },[topic,doc,scope,hold,fps]);
  const title=topic==='raster'?format:topic==='pdf'?'PDF':topic==='video'?'WebM':'ZIP';
  function reset(){say('');fail('');}
  function stop(){
    active.current?.abort();active.current=null;
    wait(false);say('Entrega cancelada.');
  }
  async function prepare(){
    if(active.current)return;
    reset();wait(true);
    const controller=active.current=new AbortController();
    const signal=controller.signal;
    const progress=(n:number)=>say('Preparando pantalla '+n+' de '+doc.pages.length+'…');
    try{
      const blob=topic==='raster'?await imageFile(doc,page.id,format,pixelScale,signal):
        topic==='pdf'?await pagePDF(doc,{signal,progress}):topic==='video'?await videoFile(doc,film!.plan!,signal,n=>say('Creando fotograma '+n+' de '+film!.plan!.frames+'…')):topic==='react'?await reactFile(doc):await reviewFile(shot,source,editable,{signal,progress});
      if(signal.aborted)return;
      const name=topic==='raster'?'LIENZO-'+String(number).padStart(2,'0')+'.'+format.toLowerCase():
        topic==='pdf'?'LIENZO-pantallas.pdf':topic==='video'?'LIENZO-video.webm':topic==='react'?'LIENZO-React.zip':'LIENZO-revision.zip';
      download(blob,name);
      say('Descarga solicitada · '+name+' · '+Math.ceil(blob.size/1024)+' KiB. Comprueba el archivo en Descargas.');
    }catch(e){
      if(!signal.aborted){say('');fail(e instanceof Error?e.message:'No se pudo preparar la entrega.');}
    }finally{
      if(active.current===controller){active.current=null;wait(false);}
    }
  }
  return <div className="dv-studio" data-free-help={topic}>
    <fieldset disabled={busy}>
      <div className="us-actions" role="group" aria-label="Qué entregar">
        {(Object.keys(labels) as Topic[]).map(key=><button key={key} data-free-help={key}
          aria-pressed={key===topic} onClick={()=>{show(key);include(false);reset();}}>{labels[key]}</button>)}
      </div>
      <div className="dv-card">
        <div className="fs-row"><strong>{topic==='raster'?page.name:doc.name}</strong>
          <button aria-label="Ayuda de entrega" onClick={()=>help(topic)}>?</button>
        </div>
        {topic==='raster'?<>
          <div className="dv-split">
            <div className="dv-preview">{shown?<img src={shown} alt={'Vista de '+page.name}/>:<small>{preview&&raster===undefined?'Preparando la vista…':'Vista no disponible'}</small>}</div>
            <div>
              <label>Pantalla<select aria-label="Pantalla de entrega" value={page.id} onChange={e=>{select(e.target.value);reset();}}>
                {doc.pages.map((p,i)=><option key={p.id} value={p.id}>{i+1} · {p.name}</option>)}
              </select></label>
              <label>Formato<select aria-label="Formato de imagen" value={format} onChange={e=>{pick(e.target.value as Format);reset();}}>
                {Object.keys(formats).map(f=><option key={f}>{f}</option>)}
              </select></label>
              {format!=='SVG'&&<label>Escala<select aria-label="Escala de imagen" value={scale} onChange={e=>{resize(Number(e.target.value));reset();}}>
                <option value={1}>1× · Original</option><option value={2}>2× · Doble</option>
              </select></label>}
              <strong>{doc.w*pixelScale} × {doc.h*pixelScale} px</strong>
            </div>
          </div>
          <p>PNG conserva los bordes. JPEG y WebP comprimen la imagen. SVG permite ampliar las formas y mantiene las fotos incrustadas.</p>
          <small>Solo se incluyen las capas visibles. El ajuste del texto puede variar según la fuente.</small>
        </>:topic==='pdf'?<>
          <p>{pages} · {doc.w} × {doc.h} px por página</p>
          <p>Se crea una página por pantalla en el orden del documento. Cada página es una imagen fija con fondo y capas visibles.</p>
          <small>El texto queda dentro de la imagen. Para probar botones o usar un lector de pantalla, abre el HTML del paquete.</small>
        </>:topic==='video'?<>
          <div className="cn-buttons">
            <label>Contenido del vídeo<select aria-label="Contenido del vídeo" value={scope} onChange={e=>{record(e.target.value);reset();}}>
              <option value="">Todas las pantallas</option>{doc.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label>Pausa por pantalla<select aria-label="Pausa por pantalla" value={hold} onChange={e=>{rest(Number(e.target.value));reset();}}>
              {[500,1000,2000,4000].map(n=><option key={n} value={n}>{n/1000} s</option>)}</select></label>
            <label>Fluidez<select aria-label="Fluidez" value={fps} onChange={e=>{flow(Number(e.target.value));reset();}}>
              {rates11.map(n=><option key={n} value={n}>{n} fps</option>)}</select></label>
          </div>
          {film?.plan?<strong>{film.plan.w} × {film.plan.h} px · {(film.plan.duration/1000).toFixed(1)} s · {film.plan.frames} fotogramas</strong>:
            <p role="alert">{film?.problem}</p>}
          <p>Recorre las pantallas con sus transiciones y animaciones de entrada. Se crea en este equipo y se comprueba fotograma a fotograma antes de descargarlo.</p>
          <small>WebM sin sonido. No incluye pulsaciones ni datos escritos. Con el movimiento reducido del sistema, el vídeo conserva sus animaciones.</small>
        </>:topic==='react'?<>
          <p>{pages} · Componentes de React con TypeScript, datos en JSON, estilos e imágenes por separado.</p>
          <p>Incluye las capas visibles, los destinos y la comprobación de formularios. Funciona sin LIENZO.</p>
          <small>Para generar la página hacen falta Node.js y npm. Las dependencias se descargan al ejecutar npm install.</small>
        </>:<>
          <p>{pages} · HTML navegable, una imagen PNG por pantalla y un informe JSON con las observaciones del diseño.</p>
          <label className="fs-check"><input type="checkbox" checked={editable} onChange={e=>{include(e.target.checked);reset();}}/>
            Incluir el editable completo</label>
          {editable?<p className="dv-warning">La copia incluye capas ocultas, imágenes y trazos originales. Revísala antes de compartirla.</p>:
            <p>El editable y las capas ocultas quedan fuera. Revisa los datos de las pantallas visibles antes de compartirlos.</p>}
          <small>Extrae el ZIP y abre index.html. El prototipo usa datos locales y puede mostrar diferencias de tipografía.</small>
        </>}
      </div>
      {issues.length>0&&<details><summary>Revisar antes de entregar · {issues.length}</summary>
        <ul>{issues.map((item,i)=><li key={i}>{item}</li>)}</ul></details>}
    </fieldset>
    <div className="us-actions">
      {busy?<button onClick={stop}>Cancelar entrega</button>:<>
        <button className="fs-primary" disabled={topic==='video'&&!film?.plan} onClick={()=>void prepare()}>Descargar {title}</button>
        <button onClick={close}>Volver al diseño</button>
      </>}
    </div>
    <div role="status">{message}</div>
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
