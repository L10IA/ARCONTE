import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {useState,type CSSProperties} from 'react';
import type {BrandKit} from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import {identity,type Copy11} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {routes} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {
  bookings,bookingIds,conditions,flowEffects,matchesFlow,sampleFlow,serviceStates,states,validateFlow,
  type Flow11,type FlowRule,type ServiceState,
} from '../../../../../packages/core/src/lienzo-11-flow.ts';
import {exampleOf} from '../../../../../packages/core/src/lienzo-11-example.ts';
import {context,Learn,Modal11} from './panels.tsx';
import type {Operation} from './professional.tsx';
import type {Function11} from './guidance.ts';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';
import './flujo.css';

type Props={
  document11?:FreeDoc;
  data:Copy11;brand:BrandKit;assets:Record<string,string>;page:string;item:string;
  review:(op:Operation)=>void;guide:(k:Function11)=>void;close:()=>void;
};
const sensors={normal:'Sin filtro',gray:'Escala de grises',contrast:'Contraste reducido'};
const density={normal:'Normal',dense:'Compacta',large:'Texto grande'};
const tests=Object.keys(conditions) as FlowRule['when'][];
const emptyFlow:Flow11={state:'ready',booking:'lago',rules:[]};
const summary=(flow:Flow11|undefined,words:ReturnType<typeof exampleOf>)=>flow?
  serviceStates[flow.state]+' · '+words.bookings[flow.booking]+' · Condiciones activadas ('+flow.rules.length+')':
  'Mapa y textos del diseño';
const short=(s:string)=>s.length>60?s.slice(0,59)+'…':s;

export function FlowPanel({data,document11,brand,assets,page,item,review,guide,close}:Props){
  const p=data.prototype;
  const words=exampleOf(p);
  const links=routes(p);
  const [key,choose]=useState(()=>{
    const current=links.find(l=>l.from===page&&l.button.id===item)??links.find(l=>l.from===page)??links[0]!;
    return identity(current.from,current.button.id);
  });
  const [draft,setDraft]=useState<Flow11>(data.flow??emptyFlow);
  const [other,compare]=useState<ServiceState>(draft.state==='empty'?'ready':'empty');
  const [vision,see]=useState('normal');
  const [size,scale]=useState('normal');
  const [keyboard,simulate]=useState(false);
  const active=links.find(l=>identity(l.from,l.button.id)===key)!;
  const source={page:active.from,id:active.button.id};
  const name=(id:string)=>p.screens.find(s=>s.id===id)?.name??'Sin destino';
  const locked=data.locks.includes(key);
  const selected=(r:FlowRule)=>identity(r.page,r.id)===key;
  const rule=draft.rules.find(selected);
  const alternates=p.screens.filter(s=>s.id!==active.from&&s.id!==active.to);
  const destination=(flow:Flow11)=>rule&&matchesFlow(rule.when,flow)?rule.alternate:active.to!;
  const photo = safeRasterDataUrl(assets['recursos/lago.webp']);
  const logo = safeRasterDataUrl(assets['recursos/marca.webp']);
  const detail=p.screens.some(s=>s.id==='reserva');
  const linked=detail?'Mis viajes y Mi reserva':'Mis viajes';
  const simStyle={
    '--lf-bg':brand.background,'--lf-ink':brand.ink,'--lf-font':brand.font,'--lf-title':brand.headingFont,
    '--lf-accent':brand.primary,'--lf-radius':Math.min(brand.radius,18)+'px',
  } as CSSProperties;
  const before=flowEffects(data.flow,p);
  function lockWarning(flow?:Flow11){
    const after=flowEffects(flow,p);
    const value=(effects:typeof before,k:string)=>JSON.stringify(effects.find(e=>identity(e.page,e.id)===k)?.value);
    return data.locks.some(k=>value(before,k)!==value(after,k))
      ?'El cambio afecta a un botón o texto con candado. Desbloquea la capa antes de continuar.':'';
  }
  let warning=lockWarning(draft);
  try{validateFlow(draft,p);}catch(e){warning=(e as Error).message;}
  const same=JSON.stringify(data.flow)===JSON.stringify(draft);
  function changeRule(when:FlowRule['when']|'',alternate=alternates[0]?.id){
    if(locked)return;
    const next=when&&alternate?{...source,when,alternate}:undefined;
    const rules=draft.rules.flatMap(r=>selected(r)?(next?[next]:[]):[r]);
    if(!rule&&next)rules.push(next);
    setDraft({...draft,rules});
  }
  function submit(flow?:Flow11){
    if(lockWarning(flow))return;
    const after={...data};
    if(flow)after.flow=flow;
    else delete after.flow;
    const detail=[summary(data.flow,words)+' → '+summary(flow,words),flow?
      'Actualiza los datos de '+linked+(document11?'. El HTML mostrará este caso fijo.':'. El HTML y React mostrarán este caso fijo.'):
      'Restablece los textos y destinos del diseño en todas las pantallas.'];
    for(const link of links){
      const find=(f?:Flow11)=>f?.rules.find(r=>r.page===link.from&&r.id===link.button.id);
      const old=find(data.flow),next=find(flow);
      if(!old&&!next)continue;
      const path=(r?:FlowRule)=>r?conditions[r.when]+' → '+name(r.alternate)+' · En otro caso → '+name(link.to!):name(link.to!);
      const to=flow&&next&&matchesFlow(next.when,flow)?next.alternate:link.to!;
      detail.push(name(link.from)+' · '+short(link.button.text)+' · Antes · '+path(old)+' · Después · '+path(next)+' · Resultado · '+name(to));
    }
    const changedRule=flow&&JSON.stringify(flow.rules)!==JSON.stringify(data.flow?.rules??[]);
    review({source:changedRule?source:{page,id:item},after,topic:'flow',title:flow?'Aplicar el escenario':'Quitar el escenario',detail});
  }
  function scene(flow:Flow11,current:boolean){
    const sample=sampleFlow(flow,words);
    const filled=sample.list.length>0;
    const branch=!!rule&&matchesFlow(rule.when,flow);
    return <article className="lf-scene" aria-label={current?'Caso para revisar':'Caso de comparación'}>
      <div className="lf-caption"><strong>{serviceStates[flow.state]}</strong><span>{current?'En revisión':'Solo comparar'}</span></div>
      <div className="lf-route">
        <span>{name(active.from)} · {short(active.button.text)}</span>
        <strong>→ {name(destination(flow))}</strong>
        <small>{rule?(branch?'Se cumple la condición':'Se usa el destino habitual'):'Destino del mapa'}</small>
      </div>
      <div className={'lf-phone lf-'+vision+' lf-'+size} style={simStyle}>
        <div className="lf-mark">{logo&&<img src={logo} alt=""/>}{brand.name}</div>
        <div className="lf-photo">
          {photo&&<img src={photo} alt=""/>}
          <span>Mis viajes</span>
        </div>
        <div className="lf-trip">
          <b>{sample.title}</b>
          <span>{sample.info}</span>
          {filled&&<>
            <strong>{sample.list.length} viajes</strong>
            <ol>{sample.list.map(place=><li key={place}>{place}</li>)}</ol>
          </>}
        </div>
        {keyboard&&<div className="lf-keys" aria-hidden="true">Teclado simulado</div>}
      </div>
    </article>;
  }
  return <Modal11 title="Flujos y estados" topic="flow" close={close} wide>
    <div className="le-modal-body lf-panel">
      <div className="lf-options">
        <div className="le-row"><h3>Recorrido</h3><Learn topic="flow" guide={guide}/></div>
        <p>Elige un botón y comprueba adónde lleva en cada caso. Todo ocurre con datos ficticios.</p>
        <label {...context('flow')}>Botón del mapa
          <select value={key} onChange={e=>choose(e.target.value)}>
            {links.map((l,i)=><option key={identity(l.from,l.button.id)} value={identity(l.from,l.button.id)}>
              {i+1} · {name(l.from)} · {short(l.button.text)}
            </option>)}
          </select>
        </label>
        <section {...context('condition')}>
          <div className="le-row"><h3>Condición del botón</h3><Learn topic="condition" guide={guide}/></div>
          <p>Destino habitual · {name(active.to!)}</p>
          {alternates.length>0?<><label>Si se cumple
            <select value={rule?.when??''} disabled={locked} onChange={e=>changeRule(e.target.value as FlowRule['when']|'')}>
              <option value="">Sin condición</option>
              {tests.map(k=><option key={k} value={k}>{conditions[k]}</option>)}
            </select>
          </label>
          {rule&&<label>Destino alterno
            <select value={rule.alternate} disabled={locked} onChange={e=>changeRule(rule.when,e.target.value)}>
              {alternates.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>}</>:<p>Para probar otra ruta, cierra esta ventana y usa Añadir detalle de reserva en Mapa de pantallas.</p>}
          {locked&&<p>El botón tiene candado. Puedes consultar su recorrido.</p>}
          <details><summary>Dependencias del botón</summary>
            <p>{rule?'Consulta el estado de las reservas'+(rule.when==='confirmed'?' y la confirmación de la reserva elegida':'')+'.':'Solo usa el destino del mapa.'}</p>
            <p>Origen · {name(active.from)}. Destinos · {name(active.to!)}{rule?' y '+name(rule.alternate):''}.</p>
            <p>Los campos de acceso se validan aparte. El simulador no lee sus valores.</p>
          </details>
        </section>
        <section {...context('states')}>
          <div className="le-row"><h3>Servicio de viajes</h3><Learn topic="states" guide={guide}/></div>
          <label>Caso para revisar
            <select value={draft.state} onChange={e=>{
              const state=e.target.value as ServiceState;
              if(other===state)compare(draft.state);
              setDraft({...draft,state});
            }}>{states.map(k=><option key={k} value={k}>{serviceStates[k]}</option>)}</select>
          </label>
          <p>Este caso se usa en {document11?'Probar y HTML':'Probar, HTML y React'} cuando lo apruebas. El servicio es local y simulado.</p>
        </section>
        <section {...context('binding')}>
          <div className="le-row"><h3>Datos compartidos</h3><Learn topic="binding" guide={guide}/></div>
          <label>Reserva de ejemplo
            <select value={draft.booking} onChange={e=>setDraft({...draft,booking:e.target.value as Flow11['booking']})}>
              {bookingIds.map(id=><option key={id} value={id}>{words.bookings[id]} · {bookings[id].confirmed?'Confirmada':'Por confirmar'}</option>)}
            </select>
          </label>
          <p>Vincula los textos de {linked}. La reserva aparece cuando el servicio devuelve viajes.</p>
        </section>
      </div>
      <div className="lf-lab">
        <div {...context('compareStates')}>
          <div className="le-row"><h3>Comparar casos</h3><Learn topic="compareStates" guide={guide}/></div>
          <p>Compara la ruta del botón y una muestra de los datos de Mis viajes. Comprueba el diseño completo en Probar.</p>
          <label>Comparar con
            <select value={other} onChange={e=>compare(e.target.value as ServiceState)}>
              {states.filter(k=>k!==draft.state).map(k=><option key={k} value={k}>{serviceStates[k]}</option>)}
            </select>
          </label>
        </div>
        <div className="lf-cases" aria-live="polite">
          {scene(draft,true)}
          {scene({...draft,state:other},false)}
        </div>
        <section {...context('simulation')}>
          <div className="le-row"><h3>Vista simulada</h3><Learn topic="simulation" guide={guide}/></div>
          <div className="lf-filters">
            <label>Visión<select value={vision} onChange={e=>see(e.target.value)}>
              {Object.entries(sensors).map(([k,label])=><option key={k} value={k}>{label}</option>)}
            </select></label>
            <label>Densidad<select value={size} onChange={e=>scale(e.target.value)}>
              {Object.entries(density).map(([k,label])=><option key={k} value={k}>{label}</option>)}
            </select></label>
            <button aria-pressed={keyboard} onClick={()=>simulate(!keyboard)} className="le-secondary">Teclado simulado</button>
          </div>
          <p>Solo cambia la muestra. Los filtros, el espacio del teclado y la densidad son aproximados. Verifica el foco, la visión y el teclado en dispositivos reales.</p>
        </section>
      </div>
    </div>
    <div className="lf-actions" {...context('flow')}>
      {warning&&<p role="alert">{warning}</p>}
      <div className="le-buttons">
        <button className="le-action" disabled={same||!!warning} onClick={()=>submit(draft)}>Revisar escenario</button>
        {data.flow&&<button className="le-secondary" disabled={!!lockWarning()} onClick={()=>submit()}>Quitar escenario</button>}
        <button onClick={close}>Cancelar</button>
      </div>
    </div>
  </Modal11>;
}
