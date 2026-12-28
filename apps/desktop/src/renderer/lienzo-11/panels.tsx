import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type { Prototype, BrandKit } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import {describeChanges,groupOf,type Copy11} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {clearPoints,readProject,recoverPoint,saveZip,storePoint,type Attachments} from './archive.ts';
import {type Function11,guidance} from './guidance.ts';
import {resolveFlow} from '../../../../../packages/core/src/lienzo-11-flow.ts';
import {defaults,materialize} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {viewportHeight} from './geometry.ts';
import {PrototypeSurface} from '../prototype-surface.tsx';

export const context=(name:Function11)=>({'data-help':name});
type Guide=(topic:Function11)=>void;
type Common={data:Copy11;brand:BrandKit;assets:Record<string,string>;guide:Guide;close:()=>void;revision:number};
export type Saved={data:Copy11;extra:Attachments};
export function Modal11({children,close,title,topic,wide=false,busy=false}:{
  children:ReactNode;close:()=>void;title:string;topic:Function11;wide?:boolean;busy?:boolean;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const d=dialog.current!;
    const previous=document.activeElement;
    d.showModal();
    return ()=>{d.close();if(previous instanceof HTMLElement)previous.focus({preventScroll:true});};
  },[]);
  return <dialog {...context(topic)} className={'le-modal'+(wide?' le-wide-modal':'')} aria-label={title} ref={dialog}
    onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <header><h2>{title}</h2><button onClick={close} disabled={busy} aria-label="Cerrar ventana">Cerrar ×</button></header>
    {children}
  </dialog>;
}
export function Learn({topic,guide}:{topic:Function11;guide:Guide}){
  return <button {...context(topic)} className="le-learn" title={guidance[topic].hint}
    aria-label={'Guía · '+guidance[topic].title} onClick={()=>guide(topic)}>?</button>;
}
function effective(data:Copy11,brand:BrandKit){
  return data.design?data:{...data,design:defaults(brand)};
}
function DocumentSummary({before,after,brand}:{before:Copy11;after:Copy11;brand:BrandKit}){
  const a=before.design??defaults(brand),b=after.design??defaults(brand);
  const differs=(x:unknown,y:unknown)=>JSON.stringify(x)!==JSON.stringify(y);
  const details=[
    differs(a.light,b.light)&&'paleta clara',differs(a.dark,b.dark)&&'paleta oscura',
    a.mode!==b.mode&&'tema activo',differs(before.library?.aliases,after.library?.aliases)&&'alias de color',
    before.library?.sha256!==after.library?.sha256&&'origen de los estilos',
    differs(before.flow,after.flow)&&'escenario o condiciones',
  ].filter(Boolean);
  return details.length?<p>Cambios del documento · {details.join(', ')}.</p>:null;
}
function Differences({before,after,brand}:{before:Copy11;after:Copy11;brand:BrandKit}){
  const changes=describeChanges(effective(before,brand),effective(after,brand));
  if(!changes.length)return null;
  return <details className="le-delta">
    <summary>Ver diferencias por capa</summary>
    <ul>{changes.map(key=>{
      const [id,el]=JSON.parse(key) as [string,string];
      function row(data:Copy11){
        const page=resolveFlow(data.flow,data.prototype).screens.find(s=>s.id===id);
        if(!page)return 'Sin pantalla';
        const index=page.elements.findIndex(e=>e.id===el);
        const item=page.elements[index];
        if(!item)return 'Sin capa';
        const group=groupOf(data.groups[id],el);
        const active=materialize(brand,data.design);
        const style=JSON.stringify(before.design)!==JSON.stringify(after.design)?
          [active.primary,active.background,active.headingFont,active.font,active.radius+' px'].join(' / '):'';
        return [page.name+' · '+(index+1),style,item.text,item.targetId&&'→ '+data.prototype.screens.find(s=>s.id===item.targetId)?.name,item.fill,item.fontSize&&item.fontSize+' px',
          group?.[0],data.locks.includes(key)&&'Con candado'].filter(Boolean).join(' · ');
      }
      return <li key={key}>{row(before)} → {row(after)}</li>;
    })}</ul>
  </details>;
}
export function FilePanel({data,brand,assets,guide,close,template,extra,adopt,revision,missing}:Common&{
  template:Prototype;extra:Attachments;adopt:(project:Saved)=>Promise<void>;missing:boolean;
}){
  const zip=useRef<HTMLInputElement>(null),folder=useRef<HTMLInputElement>(null);
  const [next,preview]=useState<Saved&{title:string}>();
  const [busy,wait]=useState(false);
  const [removing,remove]=useState(false);
  const [note,say]=useState('');
  const input={template,assets,brand};
  useLayoutEffect(()=>{folder.current?.setAttribute('webkitdirectory','');},[]);
  async function work(action:()=>Promise<void>){
    if(busy)return;
    wait(true);say('');remove(false);
    try{await action();}
    catch(e){say(e instanceof Error&&!(e instanceof DOMException)?e.message:'El navegador no permite esta operación. Conserva tu copia en ZIP.');}
    finally{wait(false);}
  }
  function load(files:File[],isFolder:boolean){
    if(files.length)void work(async()=>{
      const verified=await readProject(files,isFolder,input);
      preview({...verified,title:isFolder?'Carpeta verificada':'ZIP verificado'});
    });
  }
  return <Modal11 title="Archivo de trabajo" topic="package" close={close} busy={busy}>
    <div className="le-modal-body">
      <p>{data.prototype.name} · Copia {revision} · {data.prototype.screens.length} pantallas</p>
      <input hidden style={{display:'none'}} type="file" accept=".zip" ref={zip} onChange={e=>{load(Array.from(e.target.files??[]),false);e.target.value='';}}/>
      <input hidden style={{display:'none'}} type="file" multiple ref={folder} onChange={e=>{load(Array.from(e.target.files??[]),true);e.target.value='';}}/>
      <section {...context('package')}>
        <div className="le-row"><h3>Conservar el proyecto</h3><Learn topic="package" guide={guide}/></div>
        <p>El ZIP incluye la copia editable, los grupos, los candados, el HTML y los recursos. El historial solo dura esta sesión.</p>
        {missing&&<p>Recupera los originales en Exportar para usar el ZIP.</p>}
        <button className="le-action" disabled={busy||missing} onClick={()=>void work(async()=>{
          await saveZip({data,extra},input);say('Descarga solicitada. Comprueba Bruma-LIENZO.zip en Descargas.');
        })}>Guardar ZIP editable</button>
      </section>
      {next?<section {...context('reopen')}>
        <h3>{next.title}</h3>
        <p>{next.data.prototype.screens.reduce((n,s)=>n+s.elements.length,0)} capas · {next.data.locks.length} protegidas · {describeChanges(effective(data,brand),effective(next.data,brand)).length} diferencias de capa.</p>
        <DocumentSummary brand={brand} before={data} after={next.data}/>
        <Differences brand={brand} before={data} after={next.data}/>
        <p>Abrir reemplaza la copia y borra su historial, referencia, preferencias privadas y alternativas. El ZIP guarda el diseño, los grupos y los candados. Si quieres conservarlos, guárdalo antes de abrir.</p>
        <div className="le-buttons">
          <button disabled={busy} className="le-action" onClick={()=>void work(()=>adopt(next))}>Abrir en el editor</button>
          <button disabled={busy} onClick={()=>{preview(undefined);say('');}}>Cancelar apertura</button>
        </div>
      </section>:<>
        <section {...context('reopen')}>
          <div className="le-row"><h3>Abrir una copia</h3><Learn topic="reopen" guide={guide}/></div>
          <p>Elige el ZIP de Bruma creado aquí o su carpeta descomprimida. Se verifican sus archivos antes de abrir.</p>
          <div className="le-buttons">
            <button className="le-secondary" disabled={busy||missing} onClick={()=>zip.current?.click()}>Abrir ZIP</button>
            <button className="le-secondary" disabled={busy||missing} onClick={()=>folder.current?.click()}>Abrir carpeta</button>
          </div>
        </section>
        <section {...context('checkpoint')}>
          <div className="le-row"><h3>Recuperación local</h3><Learn topic="checkpoint" guide={guide}/></div>
          <p>Guardar punto conserva textos, grupos, estilos y candados en este navegador. Si el último punto está dañado, se usa el anterior. Usa datos ficticios.</p>
          <div className="le-buttons">
            <button disabled={busy||missing||!!Object.keys(extra).length} className="le-secondary" onClick={()=>void work(async()=>{
              await storePoint(data,template);say('Punto de recuperación verificado en este navegador.');
            })}>Guardar punto</button>
            <button disabled={busy||missing} onClick={()=>void work(async()=>{
              const point=await recoverPoint(template);
              preview({data:point.data,extra:{},title:'Punto del '+new Date(point.time).toLocaleString('es-MX')});
            })}>Recuperar punto</button>
            <button disabled={busy} onClick={()=>remove(!removing)}>{removing?'Cancelar borrado':'Borrar puntos'}</button>
          </div>
          {!!Object.keys(extra).length&&<p>Esta copia incluye archivos adicionales. Guarda el ZIP para conservarlos.</p>}
          {removing&&<button className="le-secondary" disabled={busy} onClick={()=>void work(async()=>{clearPoints();say('Puntos locales eliminados.');})}>Confirmar borrado de los puntos locales</button>}
        </section>
      </>}
      <div role="status">{busy?'Verificando…':note}</div>
    </div>
  </Modal11>;
}

const sizes=[[390,'Móvil'],[768,'Tableta'],[1440,'Escritorio']] as const;
export function Mini({prototype,brand,assets,screenId,w,h,fold}:{
  prototype:Prototype;brand:BrandKit;assets:Record<string,string>;screenId:string;w:number;h:number;fold:boolean
}){
  const box=useRef<HTMLDivElement>(null);
  const [fit,resize]=useState(0.2);
  const [more,overflow]=useState(false);
  useLayoutEffect(()=>{
    const host=box.current!;
    const root=host.querySelector('.prototype-surface')!.shadowRoot!;
    const css=new CSSStyleSheet();
    css.replaceSync('.pt-root>.pt-page{min-height:'+h+'px}');
    root.adoptedStyleSheets=[...root.adoptedStyleSheets,css];
    const observer=new ResizeObserver(()=>resize(Math.min(host.clientWidth/w,host.clientHeight/h,1)));
    observer.observe(host);
    const content=host.querySelector<HTMLElement>('.prototype-surface')!;
    const height=new ResizeObserver(()=>overflow(content.offsetHeight>h+1));
    height.observe(content);
    return ()=>{observer.disconnect();height.disconnect();root.adoptedStyleSheets=root.adoptedStyleSheets.filter(s=>s!==css);};
  },[w,h]);
  return <div className="le-frame" ref={box}>
    <div className="le-frame-body" style={{width:w*fit,height:h*fit}}>
      <div inert style={{width:w,transform:'scale('+fit+')',transformOrigin:'0 0'}}>
        <PrototypeSurface prototype={prototype} brand={brand} assets={assets} screenId={screenId}
          mobile={w===390} editing={false} readOnly={false} selectedId={null} onSelect={()=>{}} onNavigate={()=>{}}/>
      </div>
      {fold&&<span className="le-hinge" aria-hidden="true"/>}
    </div>
    {more&&<span className="le-more">Continúa abajo ↓</span>}
  </div>;
}
export function ComparePanel({data,brand,assets,guide,close,revision,screenId,baseline,approve}:Common&{
  screenId:string;baseline?:{data:Copy11;revision:number};approve:()=>void
}){
  const [page,show]=useState(screenId);
  const [rotate,turn]=useState(false),[fold,hinge]=useState(false),[original,peek]=useState(false);
  const [confirm,ask]=useState(false);
  const snapshot=original&&baseline?baseline:{data,revision};
  const prototype=resolveFlow(snapshot.data.flow,snapshot.data.prototype);
  const pageId=prototype.screens.some(s=>s.id===page)?page:prototype.startId;
  return <Modal11 title="Comparar tamaños" close={close} topic="multi" wide>
    <div className="le-compare-tools">
      <nav aria-label="Pantalla de comparación">{prototype.screens.map(s=>
        <button key={s.id} aria-pressed={pageId===s.id} onClick={()=>show(s.id)}>{s.name}</button>)}</nav>
      <Learn topic="multi" guide={guide}/>
      <div {...context('rotate')} className="le-buttons">
        <button aria-pressed={rotate} onClick={()=>turn(!rotate)}>Rotar</button>
        <button aria-pressed={fold} onClick={()=>hinge(!fold)}>Simular pliegue</button>
        <Learn topic="rotate" guide={guide}/>
      </div>
    </div>
    <div className="le-triple">
      {sizes.map(([x,title])=>{
        const y=viewportHeight(x);
        const [w,h]=rotate?[y,x]:[x,y];
        return <section key={title} aria-label={title}>
          <div className="le-caption"><strong>{title} · {w} × {h}</strong><span>Copia {snapshot.revision}</span></div>
          <Mini {...{prototype,brand:materialize(brand,snapshot.data.design),assets,screenId:pageId,w,h,fold:fold&&x===768}}/>
        </section>;
      })}
    </div>
    <div className="le-compare-foot" {...context('reference')}>
      <div><h3>{original?'Referencia':'Vista de la copia'} {snapshot.revision}</h3>
        <p role="status">{baseline?'Referencia '+baseline.revision+' · '+describeChanges(effective(data,brand),effective(baseline.data,brand)).length+' capas con diferencias en el proyecto.':'Guarda una referencia para comparar cambios durante esta sesión.'}</p>
        <p>{fold?'La franja central simula una bisagra en la tableta. ':''}Las vistas muestran el primer encuadre. Usa Probar para interactuar.</p>
      </div>
      <div className="le-buttons">
        {baseline&&<button onClick={()=>{ask(false);peek(!original);}}>{original?'Ver copia actual':'Ver referencia'}</button>}
        {confirm&&!original?<><button className="le-action" onClick={()=>{if(original)return;approve();ask(false);peek(false);}}>Confirmar copia {revision}</button>
          <button onClick={()=>ask(false)}>Cancelar</button></>:<button disabled={original} className="le-secondary" onClick={()=>ask(true)}>
          {baseline?'Actualizar referencia':'Fijar referencia'}</button>}
        <Learn topic="reference" guide={guide}/>
      </div>
    </div>
  </Modal11>;
}
