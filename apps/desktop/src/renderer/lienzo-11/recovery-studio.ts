import {useLayoutEffect,useRef,useState} from 'react';
import {checkpoint11,flushCheckpoints11,type Checkpoint11} from './checkpoint.ts';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import {parseUnited,writeUnited,type StudioSource,type Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';

export type Resume11={work?:Work11&{page:string};time?:number;fallback?:boolean;blocked?:boolean};
export async function loadRecovery(port:StudioPort11,source:StudioSource):Promise<Resume11>{
  try{
    const draft=await port.recover();
    if(!draft)return {};
    return {work:{...parseUnited(draft.raw,source),page:draft.page},time:draft.time,fallback:draft.fallback};
  }catch{return {blocked:true};}
}
function clock(time:number){
  return new Date(time).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
}

export function useRecovery11(port:StudioPort11|undefined,source:StudioSource|undefined,
  shot:Work11&{page:string},dirty:boolean,session:number,initial?:Resume11){
  const [state,say]=useState(initial?.blocked?'Copia no disponible':initial?.time?'Recuperado · '+clock(initial.time):'Recuperación activa');
  const blocked=useRef(!!initial?.blocked),last=useRef(0),needClear=useRef(!!initial?.work);
  const [attempt,retry]=useState(0);
  const previous=useRef(session);
  const [notice,explain]=useState(initial?.blocked?'No se pudo leer la copia. Se conserva sin sobrescribir. Guarda un editable independiente.':
    initial?.fallback?'La copia más reciente estaba dañada. Se abrió la anterior.':'');
  const first=useRef(initial?.work?.doc);
  const pending=useRef<Checkpoint11|undefined>(undefined);
  const {doc,meta}=shot;
  useLayoutEffect(()=>{
    if(!port||!source||blocked.current)return;
    if(first.current===doc&&dirty)return;
    first.current=undefined;
    let stale=false;
    const changed=previous.current!==session;
    previous.current=session;
    const error=()=>{if(!stale){say('Revisar copia');explain('No se pudo confirmar la copia local. Guarda un editable antes de salir.');}};
    if(!dirty||changed){
      if(needClear.current){
        void port.clearBackup().then(()=>{
          if(!stale){needClear.current=false;say('Recuperación activa');explain('');}
        },error);
      }else say('Recuperación activa');
      last.current=0;
      if(!dirty)return ()=>{stale=true;};
    }
    // Coalesce typing, but still checkpoint during a long uninterrupted edit.
    if(!last.current)last.current=Date.now();
    say('Protegiendo…');
    const protect=checkpoint11(async()=>{
      clearTimeout(timer);
      try{
        const raw=writeUnited({doc,meta},source);
        last.current=0;
        needClear.current=true;
        const time=await port.backup(raw,shot.page);
        if(!stale){say('Copia protegida · '+clock(time));explain('');}
      }catch(e){error();throw e;}
    });
    const timer=window.setTimeout(protect,Math.max(0,Math.min(350,1500-(Date.now()-last.current))));
    pending.current=protect;
    return ()=>{
      stale=true;clearTimeout(timer);
      if(pending.current===protect)pending.current=undefined;
    };
  },[port,doc,meta,dirty,session,attempt]);
  /** Guarda ya la copia que esperaba su turno, por ejemplo antes de cerrar el estudio. */
  const flush=async()=>{
    if(dirty&&blocked.current){
      explain('Guarda una versión en Proyecto antes de salir. La copia anterior no se puede leer.');
      return false;
    }
    const ok=await flushCheckpoints11(pending);
    if(!ok)explain('Sigues en el estudio. Abre Recuperación para reintentar la copia o guarda una versión en Proyecto.');
    return ok;
  };
  return {state,notice,flush,retry:blocked.current?undefined:()=>retry(n=>n+1)};
}
