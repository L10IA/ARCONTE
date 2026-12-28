import {createContext,useContext,useMemo,useState} from 'react';
import type {Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {freeHTML,freeSVG} from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';
import {useRaster} from './raster.ts';

export type Trial11=(work:Work11,start:string,width:number)=>Promise<void>;
/**
 * En el escritorio, la prueba interactiva se abre en la ventana aislada del proceso principal porque
 * la política de la ventana de ARCONTE no ejecuta documentos incrustados. Sin ese anfitrión (taller
 * del navegador) se conserva el marco local.
 */
export const TrialHost=createContext<Trial11|undefined>(undefined);

/** Tamaño de prueba más cercano al formato del documento. */
export const trialWidth=(w:number)=>w<=480?390:w<=900?768:1120;

export function StaticPage({work,page}:{work:Work11;page:string}){
  const name=work.doc.pages.find(p=>p.id===page)?.name??work.doc.name;
  const svg=useMemo(()=>{
    try{return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(freeSVG(work.doc,page));}catch{return '';}
  },[work.doc,page]);
  const drawn=useRaster(svg);
  const picture = safeRasterDataUrl(drawn);
  return picture?<img className="us-still" src={picture} alt={'Vista de '+name}/>:
    <p role="status">{svg&&drawn===undefined?'Dibujando la vista…':'No se pudo dibujar la vista. Revisa los textos y el tamaño del editable.'}</p>;
}

export function OpenTrial({work,start,width,label='Abrir prueba interactiva'}:{work:Work11;start:string;width:number;label?:string}){
  const open=useContext(TrialHost);
  const [busy,wait]=useState(false),[problem,fail]=useState('');
  async function launch(){
    if(!open||busy)return;
    wait(true);fail('');
    try{await open(work,start,width);}
    catch(e){fail(e instanceof Error?e.message:'No se pudo abrir la prueba.');}finally{wait(false);}
  }
  return <><button className="fs-primary" disabled={busy} onClick={()=>void launch()}>{label}</button>
    {problem&&<p role="alert">{problem}</p>}</>;
}

/** Vista de una propuesta antes de aplicarla. */
export function Preview11({work,page}:{work:Work11;page:string}){
  const host=useContext(TrialHost);
  const html=useMemo(()=>host?'':freeHTML({...work.doc,start:page}),[host,work.doc,page]);
  if(!host)return <iframe title="Prueba de la propuesta" srcDoc={html} sandbox="allow-scripts"/>;
  return <div className="us-trial"><OpenTrial work={work} start={page} width={trialWidth(work.doc.w)}/>
    <StaticPage work={work} page={page}/></div>;
}
