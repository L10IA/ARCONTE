import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {useEffect,useState} from 'react';
import type {BrandKit,Prototype} from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import {computeWcagContrastRatio as contrast} from '../../../../../packages/contracts/src/visual-studio.ts';
import {colors,defaults,fontOptions,materialize,reviseLayer,routes,validateDesign,validateMap,withDetail} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {identity,type Copy11} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {context,Learn,Modal11} from './panels.tsx';
import type {Function11} from './guidance.ts';
import {decodeAssets,measureCopy} from './geometry.ts';

export type Operation={source?:{page:string;id:string};after:Copy11;topic:Function11;title:string;detail:string[]};
type Panel={
  data:Copy11;close:()=>void;guide:(key:Function11)=>void;
  review:(change:Operation)=>void;select:(page:string,id:string)=>void;
};
export function BrandPanel({data,brand,close,guide,review,document11}:Panel&{brand:BrandKit;document11?:FreeDoc}){
  const start=data.design??defaults(brand);
  const [draft,set]=useState(start);
  const palette=draft[draft.mode];
  const score=contrast(palette.ink,palette.background);
  const dark=contrast('#000000',palette.primary).ratio;
  const light=contrast('#ffffff',palette.primary).ratio;
  const buttons=data.prototype.screens.flatMap(s=>s.elements.filter(e=>e.kind==='button'));
  const custom=buttons.filter(e=>e.fill);
  const total=document11?.pages.flatMap(p=>p.layers.filter(l=>l.kind==='button'&&!l.hidden)).length;
  let warning='';
  try{validateDesign(draft);}catch(e){warning=(e as Error).message;}
  const modes={light:'Claro',dark:'Oscuro'};
  const diff:string[]=[];
  for(const mode of ['light','dark'] as const)for(const k of Object.keys(colors) as (keyof typeof colors)[]){
    if(start[mode][k]!==draft[mode][k])diff.push(modes[mode]+' · '+colors[k]+' '+start[mode][k]+' → '+draft[mode][k]);
  }
  if(start.mode!==draft.mode)diff.unshift('Tema '+modes[start.mode]+' → '+modes[draft.mode]);
  for(const [key,label] of [['font','Cuerpo'],['headingFont','Títulos'],['radius','Radio']] as const){
    if(start[key]!==draft[key])diff.push(label+' · '+start[key]+' → '+draft[key]);
  }
  return <Modal11 title="Marca del proyecto" topic="brand" close={close}>
    <div className="le-modal-body le-brand">
      <div className="le-row">
        <nav aria-label="Tema del prototipo">{(['light','dark'] as const).map(mode=>
          <button key={mode} aria-pressed={draft.mode===mode} onClick={()=>set({...draft,mode})}>{modes[mode]}</button>)}</nav>
        <Learn topic="brand" guide={guide}/>
      </div>
      <div className="le-sample" style={{backgroundColor:palette.background,color:palette.ink,fontFamily:draft.font}}>
        <div><b style={{fontFamily:draft.headingFont}}>{document11?.name??'Bruma'}</b><span>{document11?'Muestra de estilo':'Refugios junto al lago'}</span></div>
        <strong style={{backgroundColor:palette.primary,color:dark>light?'black':'white',borderRadius:draft.radius}}>Ver viaje</strong>
        <i style={{background:palette.accent}}/>
      </div>
      {document11?<p>{document11.pages.length} pantallas · {total} botones visibles. Revisa la propuesta para ver qué capas conservan sus ajustes.</p>:
        <p>{data.prototype.screens.length} pantallas · Botones con color de marca ({buttons.length-custom.length}) · Con fondo local ({custom.length})</p>}
      <section {...context('palette')}>
        <div className="le-row"><h3>Colores · {modes[draft.mode]}</h3><Learn topic="palette" guide={guide}/></div>
        <div className="le-tokens">
          {(Object.keys(colors) as (keyof typeof colors)[]).map(k=><label key={k}>
            <input aria-label={'Color '+colors[k]} type="color" value={palette[k]}
              onChange={e=>set({...draft,[draft.mode]:{...palette,[k]:e.target.value}})}/>
            <span>{colors[k]}<small>{palette[k].toUpperCase()}</small></span></label>)}
        </div>
        <p>Contraste del texto {score.ratio} a 1 · Del botón {Math.max(dark,light)} a 1</p>
      </section>
      <section {...context('fonts')}>
        <div className="le-row"><h3>Tipografía y forma</h3><Learn topic="fonts" guide={guide}/></div>
        <div className="le-fonts">
          {(['headingFont','font'] as const).map(k=><label key={k}>{k==='font'?'Cuerpo':'Títulos'}
            <select value={draft[k]} onChange={e=>set({...draft,[k]:e.target.value})}>
              {fontOptions.map(name=><option key={name}>{name}</option>)}
            </select></label>)}
          <label>Radio en px<input aria-label="Radio en px" type="number" min="0" max="32" value={draft.radius}
            onChange={e=>set({...draft,radius:Number(e.target.value)})}/></label>
        </div>
        <p>Las fuentes dependen del dispositivo. La plantilla cambia a la vista compacta hasta 570 px de ancho.</p>
      </section>
      {warning&&<p role="alert">{warning}</p>}
      <div className="le-buttons"><button className="le-action" disabled={!!warning||!diff.length}
        onClick={()=>review({after:{...data,design:draft},topic:'brand',title:'Marca compartida',detail:diff})}>Revisar marca</button>
        <button disabled={!diff.length} onClick={()=>set(start)}>Restablecer muestra</button></div>
    </div>
  </Modal11>;
}

export function MapPanel({data,close,guide,review,select,page,item}:Panel&{page:string;item:string}){
  const p=data.prototype,links=routes(p);
  const [active,show]=useState(links.find(l=>l.from===page&&l.button.id===item)??links.find(l=>l.from===page)??links[0]!);
  const [dest,point]=useState(active.to!);
  const name=(id:string)=>p.screens.find(s=>s.id===id)?.name;
  const locked=data.locks.includes(identity(active.from,active.button.id));
  const next=reviseLayer(p,active.from,active.button.id,e=>{e.targetId=dest;});
  let warning='';
  try{validateMap(next);}catch(e){warning=(e as Error).message;}
  const expand=()=>review({source:{page:'viajes',id:'volver'},after:{...data,prototype:withDetail(p)},title:'Añadir Mi reserva',topic:'detail',
    detail:['Mis viajes → Ver reserva → Mi reserva','Mi reserva → Volver a mis viajes → Mis viajes','El detalle y sus dos enlaces se guardan juntos para poder ir y volver.']});
  return <Modal11 title="Mapa de pantallas" topic="map" close={close}>
    <div className="le-modal-body">
      <div className="le-row"><h3>{p.screens.length} pantallas · {links.length} conexiones</h3><Learn topic="map" guide={guide}/></div>
      <p>Elige una flecha para revisar adónde lleva su botón.</p>
      <div className="le-graph">
        {p.screens.map((s,i)=><article key={s.id}>
          <div className="le-row"><strong>{i+1} · {s.name}</strong><small>{s.id===p.startId?'Inicio · ':''}Enlaces de entrada ({links.filter(l=>l.to===s.id).length})</small></div>
          {links.filter(l=>l.from===s.id).map(link=><button key={link.button.id} aria-pressed={link.from===active.from&&link.button.id===active.button.id}
            onClick={()=>{show(link);point(link.to!);}}><span>{link.button.text}</span> → <b>{name(link.to!)}</b></button>)}
        </article>)}
      </div>
      <section {...context('route')}>
        <div className="le-row"><h3>{name(active.from)} · {active.button.text}</h3><Learn topic="route" guide={guide}/></div>
        <p>Conexiones actuales a {name(active.to!)} desde {links.filter(l=>l.to===active.to).map(l=>name(l.from)+' · '+l.button.text).join(', ')}.</p>
        <label>Destino<select aria-label="Destino" value={dest} disabled={locked} onChange={e=>point(e.target.value)}>
          {p.screens.filter(s=>s.id!==active.from).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
        </select></label>
        {locked&&<p>Este botón tiene candado. Abre la capa para desbloquearlo.</p>}
        {warning&&<p role="alert">{warning}</p>}
        <div className="le-buttons"><button className="le-action" disabled={locked||!!warning||active.to===dest}
          onClick={()=>review({source:{page:active.from,id:active.button.id},after:{...data,prototype:next},title:'Cambiar destino',topic:'route',
            detail:[name(active.from)+' · '+active.button.text,name(active.to!)+' → '+name(dest),'Revisa si el nombre del botón sigue describiendo el destino.']})}>Revisar conexión</button>
          <button onClick={()=>select(active.from,active.button.id)}>Ir al botón</button></div>
      </section>
      {p.screens.length===2&&<section {...context('detail')}>
        <div className="le-buttons"><button className="le-secondary" disabled={p.screens[1]!.elements.length>=64} onClick={expand}>Añadir detalle de reserva</button>
          <Learn topic="detail" guide={guide}/></div>
        <p>Añade una tercera pantalla con ida y vuelta para ensayar otras rutas.</p>
      </section>}
    </div>
  </Modal11>;
}

type Observation={page:string;id:string;description:string;warning:boolean};
async function audit(prototype:Prototype,brand:BrandKit,assets:Record<string,string>){
  await document.fonts.ready;
  const decoded=await decodeAssets(assets);
  const byWidth=new Map<number,Observation[]>();
  for(const width of [390,768,1440]){
    const rows:Observation[]=[];
    measureCopy(prototype,brand,assets,decoded,width,(root,page)=>{
      let order=0;
      const headings=root.querySelectorAll('h1').length;
      for(const layer of root.querySelectorAll<HTMLElement>('[data-proto-element]')){
        const id=layer.dataset.protoElement!;
        if(layer.matches('h1')){
          rows.push({page,id,description:headings===1?'Título principal':'Hay varios títulos principales',warning:headings!==1});
        }
        if(layer.matches('.pt-image')){
          const alt=layer.querySelector('img')?.alt.trim();
          rows.push({page,id,description:alt?'Imagen con texto alternativo':'Revisa el archivo y el texto alternativo',warning:!alt});
        }
        const control=layer.matches('button')?layer:layer.querySelector('input');
        if(!control)continue;
        const {width:w,height:h}=control.getBoundingClientRect();
        const named=(control.getAttribute('aria-label')??control.textContent)?.trim();
        const focusable=control.tabIndex===0&&!control.disabled;
        const small=w<44||h<44;
        const label=[focusable?'Tab '+(++order):'Revisar foco',Math.floor(w)+' × '+Math.floor(h)+' px',
          !named?'Falta nombre':'',small?'Menos de 44 px':''].filter(Boolean).join(' · ');
        rows.push({page,id,description:label,warning:!named||small||!focusable});
      }
    });
    byWidth.set(width,rows);
  }
  return byWidth;
}
export function AuditPanel({data,brand,assets,guide,close,select,trace,clear}:Panel&{brand:BrandKit;assets:Record<string,string>;trace:string[];clear:()=>void}){
  const [size,set]=useState(390);
  const [result,done]=useState<Map<number,Observation[]>>();
  const [error,fail]=useState('');
  useEffect(()=>{
    let cancelled=false;
    audit(data.prototype,materialize(brand,data.design),assets).then(r=>{if(!cancelled)done(r);})
      .catch(()=>{if(!cancelled)fail('No se pudo medir. Comprueba los recursos y el contenido de la copia.');});
    return ()=>{cancelled=true;};
  },[data.prototype,data.design,brand,assets]);
  const rows=result?.get(size);
  return <Modal11 topic="audit" title="Accesibilidad" close={close}>
    <div className="le-modal-body">
      <div className="le-row"><nav aria-label="Ancho de revisión">{[390,768,1440].map(w=>
        <button key={w} aria-pressed={size===w} onClick={()=>set(w)}>{w} px</button>)}</nav><Learn topic="audit" guide={guide}/></div>
      <p>Orden previsto con Tab y tamaño de los controles. Usamos 44 × 44 px como guía táctil. Comprueba también el zoom, el foco visible y la lectura en voz alta.</p>
      <details {...context('trace')} className="le-trace"><summary>Última prueba ({Math.max(0,trace.length-1)} pasos)</summary>
        <p>Se muestran hasta 20 pulsaciones de la última prueba. Los datos escritos quedan fuera del registro.</p>
        {trace.length?<><strong>{trace[0]}</strong><ol>{trace.slice(1).map((line,i)=><li key={i}>{line}</li>)}</ol></>:
          <p>Usa Probar y pulsa un botón para ver los pasos aquí.</p>}
        <div className="le-buttons"><button className="le-secondary" disabled={!trace.length} onClick={clear}>Borrar recorrido</button><Learn topic="trace" guide={guide}/></div>
      </details>
      {rows?<>
        <h3>{rows.filter(r=>r.warning).length} avisos en {size} px · Elige una capa para verla</h3>
        {data.prototype.screens.map(s=><section key={s.id}><h3>{s.name}</h3>
          {rows.filter(r=>r.page===s.id).map(r=>
            <button className="le-audit" key={r.id} onClick={()=>select(r.page,r.id)}>
              <span>{s.elements.find(e=>e.id===r.id)?.text}</span><small>{r.warning?'Aviso · ':''}{r.description}</small>
            </button>)}
        </section>)}
      </>:<p role="status">{error||'Midiendo las pantallas…'}</p>}
    </div>
  </Modal11>;
}
