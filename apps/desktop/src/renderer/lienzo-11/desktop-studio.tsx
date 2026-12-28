import {useEffect,useRef,useState,type RefObject} from 'react';
import type {Lienzo11Method} from '../../../../../packages/contracts/src/lienzo-11.ts';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import {parseUnited,type StudioSource} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {FreeStudio,type GoTo11,type Opened11} from './free-studio.tsx';
import {loadRecovery,type Resume11} from './recovery-studio.ts';

/** Puerto del estudio sobre la apertura vigente. La autoridad permanece en el proceso principal. */
export function desktopPort11(session:string):StudioPort11{
  const call=(method:Lienzo11Method)=>async(...args:unknown[])=>await window.arconte.lienzo11.call(session,method,args) as never;
  return {
    fixed:true,
    team:{ledger:call('teamLedger'),begin:call('teamBegin'),turn:call('teamTurn'),stop:call('teamStop')},
    networks:call('networks'),shareQR:call('shareQR'),qrStatus:call('qrStatus'),revokeQR:call('revokeQR'),
    recover:call('recover'),backup:call('backup'),clearBackup:call('clearBackup'),
    clients:call('clients'),models:call('models'),choose:call('choose'),disconnect:call('disconnect'),send:call('send'),
    projects:()=>call('projects')(),versions:call('versions'),save:call('save'),open:call('open'),preview:call('preview'),previewMarkup:call('previewMarkup'),
    taste:call('taste'),saveTaste:call('saveTaste'),clearTaste:call('clearTaste'),
    live:{ready:call('liveReady'),reply:call('liveReply'),
      onAsk:listener=>window.arconte.lienzo11.onAsk(ask=>{if(ask.kind!=='open'&&ask.session===session)listener(ask);}),
      onRest:listener=>window.arconte.liveChat.onChange(({id,agents})=>{
        for(const agent of agents)if(agent.status==='idle'||agent.status==='paused'||agent.status==='removed')listener(`${id}:${agent.id}`);
      })},
    project:{code:call('code'),codeStamp:call('codeStamp'),codePiece:call('codePiece'),codeShot:call('codeShot'),codePropose:call('codePropose'),
      codeApply:call('codeApply'),codeDiscard:call('codeDiscard'),codeUndo:call('codeUndo'),codeLocks:call('codeLocks')},
    create:async()=>{throw Error('Crea el proyecto desde Proyectos.');}
  };
}

type Ready={port:StudioPort11;source:StudioSource;recovery:Resume11;opened?:Opened11;notice?:string};
async function prepare(projectId:string,keep:(session:string)=>boolean):Promise<Ready|undefined>{
  const {session,source}=await window.arconte.lienzo11.start(projectId);
  if(!keep(session))return;
  const port=desktopPort11(session);
  const recovery=await loadRecovery(port,source);
  if(recovery.work)return {port,source,recovery};
  // Sin cambios pendientes se retoma la última versión guardada del proyecto.
  try{
    const [project]=await port.projects(true),[last]=await port.versions(projectId);
    if(!project||!last)return {port,source,recovery};
    const {raw,version}=await port.open(projectId,last.documentId,last.revision);
    return {port,source,recovery,opened:{work:parseUnited(raw,source),entry:{project,version}}};
  }catch{
    return {port,source,recovery,notice:'No se pudo abrir la última versión guardada. Revísala en Proyecto.'};
  }
}

export function DesktopStudio11({projectId,leave,goTo}:{projectId:string;leave:RefObject<(()=>Promise<boolean>)|undefined>;goTo?:GoTo11}){
  const [ready,set]=useState<Ready>(),[problem,fail]=useState(''),[attempt,retry]=useState(0);
  const dirty=useRef(false);
  useEffect(()=>window.arconte.lienzo11.onBeforeClose(async()=>leave.current?leave.current():!dirty.current),[leave]);
  useEffect(()=>{
    let live=true,session='';
    set(undefined);fail('');
    prepare(projectId,value=>{
      session=value;
      if(!live)void window.arconte.lienzo11.stop(value).catch(()=>{});
      return live;
    }).then(value=>{if(live&&value)set(value);},e=>{
      if(live)fail(e instanceof Error?e.message:'No se pudo abrir LIENZO 1.1.');
    });
    return ()=>{live=false;if(session)void window.arconte.lienzo11.stop(session).catch(()=>{});};
  },[projectId,attempt]);
  if(problem)return <div className="status-banner is-error" role="alert"><p>{problem}</p>
    <button type="button" className="button" onClick={()=>retry(n=>n+1)}>Volver a intentarlo</button></div>;
  if(!ready)return <p className="lienzo-notice" role="status">Abriendo LIENZO 1.1…</p>;
  const {port,source,recovery,opened,notice}=ready;
  return <FreeStudio photo={source.assets['recursos/lago.webp']} bruma={()=>{}} onDirty={value=>{dirty.current=value;}}
    studio={source} port={port} recovery={recovery} opened={opened} notice={notice} leave={leave} goTo={goTo}/>;
}
