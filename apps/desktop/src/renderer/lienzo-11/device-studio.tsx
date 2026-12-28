import {useEffect,useRef,useState} from 'react';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import type {PreviewStatus11} from '../../../../../packages/core/src/lienzo-11-preview.ts';
import {writeUnited,type StudioSource,type Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {DeviceTopic} from './device-guidance.ts';
import {useRaster} from './raster.ts';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';
import './device-studio.css';

type Props={port:StudioPort11;source:StudioSource;shot:Work11;help:(topic:DeviceTopic)=>void;close:()=>void};
const describe=(e:unknown)=>e instanceof Error?e.message:'Comprueba tu Wi-Fi privada y vuelve a intentarlo.';
export function DeviceStudio({port,source,shot,help,close}:Props){
  const [options,list]=useState<Array<{id:string;label:string}>>([]),[id,select]=useState('');
  const [error,warn]=useState(''),[info,tell]=useState(''),[busy,wait]=useState(false);
  const [consent,allow]=useState(false),[image,show]=useState(''),[state,update]=useState<PreviewStatus11>();
  const serial=useRef(0);
  async function scan(){
    const n=++serial.current;
    allow(false);wait(true);warn('');list([]);select('');
    try{
      const found=await port.networks();
      if(n!==serial.current)return;
      list(found);
      if(found.length===1)select(found[0]!.id);
      if(!found.length)warn('No hay una Wi-Fi privada disponible. Puedes seguir probando tamaños en este equipo.');
    }catch{if(n===serial.current)warn('No se pudo verificar una Wi-Fi privada. Prueba de nuevo.');}
    finally{if(n===serial.current)wait(false);}
  }
  useEffect(()=>{
    void scan();
    return ()=>{serial.current++;void port.revokeQR().catch(()=>{});};
  },[port]);
  async function revoke(message:string){
    const n=++serial.current;
    wait(true);allow(false);show('');update(undefined);
    try{
      await port.revokeQR();
      if(n===serial.current){tell(message);await scan();}
    }catch{if(n===serial.current){warn('No se pudo confirmar el cierre. Cierra el estudio o espera el vencimiento.');wait(false);}}
  }
  useEffect(()=>{
    if(!image)return;
    const n=serial.current;
    const timer=setInterval(async()=>{
      try{
        const next=await port.qrStatus();
        if(n!==serial.current)return;
        if(!next?.active){void revoke('La vista venció o la red cambió. El QR anterior ya no sirve.');return;}
        update(next);
      }catch{if(n===serial.current)void revoke('Vista detenida por pérdida de comunicación.');}
    },1000);
    return ()=>clearInterval(timer);
  },[image,port]);
  async function start(){
    if(!consent||busy||!id)return;
    const n=++serial.current;
    wait(true);warn('');tell('');allow(false);
    try{
      const result=await port.shareQR(id,writeUnited(shot,source),true);
      if(n===serial.current){show(result.image);update(result.state);}
    }catch(e){
      if(n===serial.current){tell(describe(e));await scan();}
    }finally{if(n===serial.current)wait(false);}
  }
  const left=Math.ceil((state?.remaining??0)/1000);
  const drawn=useRaster(image);
  const code = safeRasterDataUrl(drawn);
  return <div className="cn-stack dv-device" data-free-help="shareQR">
    {info&&<p role="status">{info}</p>}
    {image&&state?<div className="dv-pair">
      <div data-free-help="pairDevice">
        {code?<img src={code} alt="QR temporal para abrir el prototipo en la Wi-Fi privada"/>:<p role="status">{drawn===null?'No se pudo dibujar el código. Revoca el acceso y vuelve a generarlo.':'Dibujando el código…'}</p>}
        <p>Caduca en {Math.floor(left/60)} min {String(left%60).padStart(2,'0')} s</p>
        <button onClick={()=>help('pairDevice')}>Cómo escanear</button>
      </div>
      <div className="cn-stack" data-free-help="testDevice">
        <strong role="status">{state.reported?'El visor avisó que terminó':state.online?'Visor conectado':state.opened?'Visor sin señal':'Esperando al dispositivo'}</strong>
        <p>Escanea con la cámara en la misma Wi-Fi. Prueba el recorrido, gira el dispositivo y pulsa «Avisar que ya probé» en el visor.</p>
        <p>El aviso confirma una acción del visor. Comprueba en el dispositivo cómo se ve y responde.</p>
        <button onClick={()=>help('testDevice')}>Guía de prueba física</button>
        <div className="cn-card" data-free-help="revokeQR">
          <button className="fs-primary" onClick={()=>void revoke('Acceso revocado. Los visores se cerrarán al comprobar el enlace.')}>Revocar acceso</button>
          <button aria-label="Ayuda sobre revocación" onClick={()=>help('revokeQR')}>?</button>
          <p>Salir de este diálogo también cierra el acceso.</p>
        </div>
      </div>
    </div>:<>
      <b>{shot.doc.name} · {shot.doc.pages.length} pantallas</b>
      <p>Se compartirá una vista HTML de todas las pantallas durante cinco minutos. Quedan fuera las capas ocultas, el editable, la conversación y los permisos.</p>
      <label>Red de prueba<select aria-label="Red de prueba" disabled={busy} value={id} onChange={e=>{allow(false);select(e.target.value);}}>
        <option value="">Elige una red</option>{options.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
      </select></label>
      <button disabled={busy} onClick={()=>void scan()}>Actualizar redes</button>
      <div className="cn-card"><b>Solo para contenido de prueba</b>
        <p>Revisa también las imágenes completas, incluso lo que quede fuera del recorte. HTTP sin cifrar. Quien tenga el QR y acceso a la red puede ver o copiar el diseño. Evita datos personales, contraseñas reales y redes públicas.</p>
        <label className="fs-check"><input type="checkbox" disabled={busy||!id} checked={consent} onChange={e=>allow(e.target.checked)}/>
        He revisado el contenido y autorizo esta vista en la red seleccionada.</label>
      </div>
      <button className="fs-primary" disabled={!consent||!id||busy} onClick={()=>void start()}>{busy?'Comprobando…':'Generar QR'}</button>
    </>}
    {error&&<p role="alert">{error}</p>}
    <button onClick={close}>{image?'Cerrar y revocar':'Volver al diseño'}</button>
  </div>;
}
