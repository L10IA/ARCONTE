import { useEffect, useRef, useState } from 'react';
import { notificationDefaults, type NotificationPreferences } from '../../../../../packages/contracts/src/preferences.ts';
import { ActionIcon } from '../ui/icons.tsx';
import './notification-settings.css';

const topics=[
  ['task','check','Fin de una tarea','Recibe el resultado o entérate si el trabajo falló o se canceló.'],
  ['permission','shield','Solicitudes de permiso','Lee el resumen y decide en el mismo aviso.'],
  ['question','chat','Preguntas del agente','Abre la pregunta y responde en la conversación de origen.'],
  ['update','download','Actualización disponible','Avisa solo de versiones estables con firma verificada.'],
] as const;
type Options={value?:NotificationPreferences; busy:boolean; save(value:NotificationPreferences):Promise<boolean>};

export function NotificationSettings({value=notificationDefaults,busy,save}:Options) {
  const [draft,setDraft]=useState<NotificationPreferences|null>(null);
  const [message,setMessage]=useState('');
  const [channel,setChannel]=useState<{configured:boolean;version?:string}>();
  const heading=useRef<HTMLHeadingElement>(null);
  const settings=draft??value;
  const selected=topics.some(([id])=>settings[id]);
  useEffect(()=>{
    let active=true;
    window.arconte.systemBar?.updateNotice?.().then(info=>{if(active)setChannel(info);}).catch(()=>{});
    return ()=>{active=false;};
  },[value.enabled,value.update]);
  const focus=()=>requestAnimationFrame(()=>heading.current?.focus());
  async function store(next:NotificationPreferences,move=false) {
    setMessage('');
    if(await save(next)) {setDraft(null);if(move)focus();}
  }
  async function sample(){
    try {
      if(await window.arconte.systemBar.testNotification?.()){
        setMessage('Aviso de prueba solicitado. Puedes cerrarlo con Escape.');
        return;
      }
    } catch { /* Use a local explanation. */ }
    setMessage('No se pudo mostrar el aviso. Cierra cualquier aviso pendiente y vuelve a intentarlo.');
  }
  return <section className="settings-card push-preferences" aria-labelledby="settings-notifications">
    <div className="push-heading">
      <h2 id="settings-notifications" tabIndex={-1} ref={heading}>Notificaciones de escritorio</h2>
      <span className="push-state" data-enabled={value.enabled}>{value.enabled?'Activadas':'Desactivadas'}</span>
    </div>
    {draft?<div className="push-ask">
      <h3>¿Permites que ARCONTE te muestre avisos en este equipo?</h3>
      <p>Verás el agente y un resumen breve. Los mensajes y las rutas se muestran solo al abrir el detalle. Activar los avisos no autoriza ninguna acción.</p>
    </div>:<p className="meta">Funcionan mientras ARCONTE esté abierto, incluso sin la Barra. Puedes cambiar tu decisión cuando quieras.</p>}
    {(value.enabled||draft) && <>
      <fieldset disabled={busy} className="push-list">
        <legend>Qué quieres recibir</legend>
        {topics.map(([id,icon,label,detail])=><label key={id}>
          <ActionIcon name={icon} size={19}/>
          <span><strong>{label}</strong><small>{detail}</small></span>
          <input type="checkbox" data-testid={'push-'+id} checked={settings[id]} onChange={event=>{
            const next={...settings,[id]:event.currentTarget.checked};
            if(draft)setDraft(next);else void store(next);
          }}/>
        </label>)}
      </fieldset>
      {settings.update && <p className="meta" role="status">{!channel?.configured?
        'El canal de versiones todavía no está configurado. Tu elección queda guardada.':
        channel.version?'Versión disponible'+' · '+channel.version:'Te avisa cuando ARCONTE encuentra una versión nueva. La búsqueda se activa en Actualizaciones.'}</p>}
      {!selected && <p className="meta" role="status">Selecciona al menos un tipo de aviso para recibir notificaciones.</p>}
    </>}
    <div className="acp-actions">
      {draft?<><button type="button" className="button primary" disabled={busy||!selected} data-testid="push-confirm"
        onClick={()=>void store({...draft,enabled:true},true)}>Permitir notificaciones</button>
        <button className="button" type="button" disabled={busy} data-testid="push-decline"
          onClick={()=>{setDraft(null);focus();}}>Ahora no</button></>:
        value.enabled?<><button className="button" type="button" data-testid="push-test" disabled={busy}
          onClick={()=>void sample()}>Probar aviso</button>
        <button className="button" type="button" data-testid="push-disable" disabled={busy}
          onClick={()=>void store({...value,enabled:false},true)}>Desactivar notificaciones</button></>:
        <button className="button primary" type="button" data-testid="push-enable" disabled={busy}
          onClick={()=>{setMessage('');setDraft({...value});focus();}}>Activar notificaciones</button>}
    </div>
    {message&&<p role="status" className="meta">{message}</p>}
  </section>;
}
