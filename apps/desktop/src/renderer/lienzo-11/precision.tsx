import {useLayoutEffect,useMemo,useRef,useState,type PointerEvent as ReactPointer} from 'react';
import type {BrandKit} from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import {resolveFlow} from '../../../../../packages/core/src/lienzo-11-flow.ts';
import {identity,type Copy11} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {batchStyle11,gap11,localPoint11,trace11,type Point11} from '../../../../../packages/core/src/lienzo-11-precision.ts';
import type {Lienzo11Box} from '../../../../../packages/core/src/lienzo-11-review.ts';
import {PrototypeSurface} from '../prototype-surface.tsx';
import {pageHeightRule,viewportHeight} from './geometry.ts';
import type {Function11} from './guidance.ts';
import {context,Learn,Modal11} from './panels.tsx';
import type {Operation} from './professional.tsx';
import './precision.css';

type Props={
  data:Copy11;brand:BrandKit;assets:Record<string,string>;page:string;item:string;
  review:(op:Operation)=>void;guide:(key:Function11)=>void;close:()=>void;
};
type Mode='pick'|'trace'|'pan';
type Gesture={pointer:number;path:Point11[];left:number;top:number;start:Point11};
const px=(n:number)=>Number(n.toFixed(1))+' px';
const modes={pick:'Seleccionar',trace:'Trazo',pan:'Desplazar'};
const help={
  pick:'Pulsa una capa para añadirla o quitarla. En la lista usa Tab y Espacio.',
  trace:'Cruza las capas o rodéalas con un trazo cerrado. Se suman a la selección.',
  pan:'Arrastra para mover la vista. También puedes usar el teclado o las barras de desplazamiento.',
};

export function PrecisionPanel({data,brand,assets,page,item,review,guide,close}:Props){
  const visible=useMemo(()=>resolveFlow(data.flow,data.prototype),[data.flow,data.prototype]);
  const screen=visible.screens.find(s=>s.id===page)!;
  const [chosen,choose]=useState([item]);
  const [width,resize]=useState(()=>innerWidth<950?390:768);
  const [zoom,scale]=useState(1);
  const [mode,tool]=useState<Mode>('pick');
  const [size,setSize]=useState('18');
  const [fill,paint]=useState(brand.primary);
  const [useSize,setUseSize]=useState(false);
  const [useFill,setUseFill]=useState(false);
  const [original,peek]=useState(false);
  const [path,draw]=useState<Point11[]>([]);
  const [notice,tell]=useState('');
  const [height,setHeight]=useState(()=>viewportHeight(width));
  const [boxes,measure]=useState<Lienzo11Box[]>([]);
  const scroll=useRef<HTMLDivElement>(null);
  const frame=useRef<HTMLDivElement>(null);
  const gesture=useRef<Gesture|null>(null);
  const anchor=useRef<Point11|null>(null);
  const invalid=useSize&&(!Number.isInteger(Number(size))||Number(size)<12||Number(size)>120);
  const batch=useMemo(()=>chosen.length&&!invalid&&(useSize||useFill)?
    batchStyle11(data,page,chosen,{...(useSize?{fontSize:Number(size)}:{}),...(useFill?{fill}:{})}):undefined,
    [data,page,chosen,useSize,useFill,size,fill,invalid]);
  const preview=useMemo(()=>batch?.changed.length&&!original?resolveFlow(data.flow,batch.prototype):visible,
    [batch,original,visible,data.flow]);
  const locked=(id:string)=>data.locks.includes(identity(page,id));
  const label=(id:string)=>screen.elements.find(e=>e.id===id)!.text;
  const excluded=(id:string)=>locked(id)?'Con candado':screen.elements.find(e=>e.id===id)?.kind==='image'?'Imagen':
    batch?.skipped.find(row=>row.id===id)?.reason;
  const active=boxes.filter(r=>chosen.includes(r.elementId));
  const gap=active.length===2?gap11(active[0]!,active[1]!):undefined;
  const enabled=!!batch?.changed.length&&!invalid&&boxes.length===screen.elements.length;

  // Medir el mismo árbol que se ve, sin recrear la distribución. Las coordenadas de la guía
  // excluyen el zoom y se recalculan tras cambios de fuentes, imágenes, tamaño y propuesta.
  useLayoutEffect(()=>{
    const paper=frame.current!;
    const surface=paper.querySelector<HTMLElement>('.prototype-surface')!;
    const shadow=surface.shadowRoot!;
    const sheet=new CSSStyleSheet();
    sheet.replaceSync(pageHeightRule(width));
    shadow.adoptedStyleSheets=[...shadow.adoptedStyleSheets,sheet];
    let alive=true,handle=0;
    const read=()=>{
      const base=paper.getBoundingClientRect();
      const elements=Array.from(shadow.querySelectorAll<HTMLElement>('[data-proto-element]'));
      const result=elements.map(el=>{
        const r=el.getBoundingClientRect();
        return {screenId:page,elementId:el.dataset.protoElement!,x:(r.x-base.left)/zoom,y:(r.y-base.top)/zoom,
          width:r.width/zoom,height:r.height/zoom};
      });
      measure(result.filter(r=>r.width>0&&r.height>0));
      setHeight(Math.max(viewportHeight(width),Math.ceil(surface.getBoundingClientRect().height/zoom)));
    };
    const schedule=()=>{
      if(!alive)return;
      cancelAnimationFrame(handle);handle=requestAnimationFrame(read);
    };
    const observer=new ResizeObserver(schedule);
    observer.observe(surface);
    shadow.addEventListener('load',schedule,true);
    measure([]);schedule();
    void document.fonts.ready.then(schedule);
    return ()=>{
      alive=false;cancelAnimationFrame(handle);observer.disconnect();
      shadow.removeEventListener('load',schedule,true);
      shadow.adoptedStyleSheets=shadow.adoptedStyleSheets.filter(s=>s!==sheet);
    };
  },[width,zoom,preview,brand,assets,page]);

  function at(x:number,y:number){
    const r=frame.current!.getBoundingClientRect();
    return localPoint11({x,y},{x:r.left,y:r.top},zoom);
  }
  function changeZoom(next:number){
    if(next===zoom)return;
    const viewport=scroll.current!;
    const r=viewport.getBoundingClientRect();
    anchor.current=at(r.left+viewport.clientWidth/2,r.top+viewport.clientHeight/2);
    scale(next);
  }
  useLayoutEffect(()=>{
    const viewport=scroll.current!,paper=frame.current!;
    const p=anchor.current;
    anchor.current=null;
    const r=paper.getBoundingClientRect(),v=viewport.getBoundingClientRect();
    viewport.scrollBy(r.left-v.left+(p?.x??width/2)*zoom-viewport.clientWidth/2,
      p?r.top-v.top+p.y*zoom-viewport.clientHeight/2:-viewport.scrollTop);
  },[width,zoom]);

  function toggle(id:string,locate=false){
    choose(prev=>prev.includes(id)?prev.filter(key=>key!==id):[...prev,id]);
    tell('');
    if(!locate)return;
    const r=boxes.find(b=>b.elementId===id);
    if(!r)return;
    const viewport=scroll.current!,b=frame.current!.getBoundingClientRect(),v=viewport.getBoundingClientRect();
    viewport.scrollBy(b.left-v.left+(r.x+r.width/2)*zoom-viewport.clientWidth/2,
      b.top-v.top+(r.y+r.height/2)*zoom-viewport.clientHeight/2);
  }
  function cancel(){gesture.current=null;draw([]);}
  function begin(e:ReactPointer<HTMLDivElement>){
    if(mode==='pick'||!e.isPrimary||e.button!==0||gesture.current)return;
    const viewport=scroll.current!;
    e.currentTarget.setPointerCapture(e.pointerId);
    const points=[at(e.clientX,e.clientY)];
    gesture.current={pointer:e.pointerId,path:points,left:viewport.scrollLeft,top:viewport.scrollTop,start:{x:e.clientX,y:e.clientY}};
    if(mode==='trace')draw([...points]);
    tell('');
  }
  function move(e:ReactPointer<HTMLDivElement>,finish=false){
    const g=gesture.current;
    if(!g||g.pointer!==e.pointerId)return;
    if(mode==='pan')scroll.current!.scrollTo(g.left+g.start.x-e.clientX,g.top+g.start.y-e.clientY);
    else{
      const p=at(e.clientX,e.clientY),last=g.path.at(-1)!;
      if(finish||Math.hypot(p.x-last.x,p.y-last.y)*zoom>=2){
        if(g.path.length>=2048){cancel();tell('Trazo demasiado largo. Inténtalo en dos partes.');return;}
        g.path.push(p);
        if(!finish)draw([...g.path]);
      }
      if(finish){
        const ids=trace11(boxes,g.path,12/zoom);
        choose(prev=>Array.from(new Set([...prev,...ids])));
        tell(ids.length?'Capas en el trazo · '+ids.length:'El trazo no alcanzó ninguna capa.');
      }
    }
    if(finish)cancel();
  }
  function submit(){
    if(!batch||!enabled)return;
    const count=batch.changed.length;
    review({after:{...data,prototype:batch.prototype},source:{page,id:batch.changed[0]!.id},topic:'batch',
      title:screen.name+' · '+count+(count===1?' capa':' capas'),
      detail:[...batch.changed.map(row=>label(row.id)+' · '+row.detail),
        ...batch.skipped.map(row=>'Sin editar · '+label(row.id)+' · '+row.reason)]});
  }
  return <Modal11 title="Precisión" topic="precision" close={close} wide>
    <div className="lp-root">
      <div className="lp-area">
        <div className="lp-tools">
          <nav aria-label="Herramienta de selección">{(Object.keys(modes) as Mode[]).map(m=>
            <button key={m} {...context(m==='trace'?'lasso':'precision')} aria-pressed={mode===m}
              onClick={()=>{cancel();tool(m);tell('');}}>{modes[m]}</button>)}</nav>
          <Learn topic="lasso" guide={guide}/>
          <div className="lp-options" {...context('precision')}>
            <select aria-label="Ancho de pantalla" value={width} onChange={e=>{cancel();resize(Number(e.target.value));}}>
              {[390,768,1440].map(w=><option key={w} value={w}>{w} px</option>)}
            </select>
            <nav aria-label="Zoom">{[.25,1,4].map(z=><button key={z} aria-pressed={z===zoom}
              onClick={()=>changeZoom(z)}>{z*100}%</button>)}</nav>
            <Learn topic="precision" guide={guide}/>
          </div>
        </div>
        <div className={'lp-scroll lp-'+mode} ref={scroll} role="region" tabIndex={0}
          {...context(mode==='trace'?'lasso':'precision')} aria-label={'Lienzo de '+screen.name} aria-describedby="lp-help"
          onKeyDown={e=>{
            if(e.key==='Escape'&&gesture.current){e.preventDefault();cancel();return;}
            if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a'){
              e.preventDefault();choose(screen.elements.map(el=>el.id));tell('');
            }
          }}>
          <div className="lp-space" onPointerDown={begin} onPointerMove={e=>move(e)} onPointerUp={e=>move(e,true)}
            onLostPointerCapture={cancel} onPointerCancel={cancel}
            onClick={e=>{
              if(mode!=='pick')return;
              const hit=trace11(boxes,[at(e.clientX,e.clientY)],0)[0];
              if(hit)toggle(hit);
            }}>
            <div className="lp-frame" ref={frame} style={{width:width*zoom,height:height*zoom}}>
              <div inert className="lp-surface" style={{width,transform:'scale('+zoom+')'}}>
                <PrototypeSurface prototype={preview} screenId={page} brand={brand} assets={assets} mobile={width===390}
                  editing={false} readOnly={false} selectedId={null} onNavigate={()=>{}} onSelect={()=>{}}/>
              </div>
              {active.map(b=><span key={b.elementId} aria-hidden="true" className={'lp-box'+(excluded(b.elementId)?' lp-omit':'')}
                style={{left:b.x*zoom,top:b.y*zoom,width:b.width*zoom,height:b.height*zoom}}/>)}
              <svg className="lp-lines" aria-hidden="true">
                {gap&&<line stroke="#db2876" strokeWidth="2.5" x1={gap.x1*zoom} x2={gap.x2*zoom} y1={gap.y1*zoom} y2={gap.y2*zoom}/>}
                {path.length>0&&<polyline stroke="#1262df" strokeWidth="3" strokeLinejoin="round" fill="none"
                  points={path.map(p=>p.x*zoom+','+p.y*zoom).join(' ')}/>}
              </svg>
              {gap&&<span className="lp-meter" aria-hidden="true" style={{left:(gap.x1+gap.x2)*zoom/2,top:(gap.y1+gap.y2)*zoom/2}}>{px(gap.distance)}</span>}
            </div>
          </div>
        </div>
        <div className="lp-tip"><p id="lp-help">{help[mode]}</p>
          {!!batch?.changed.length&&<button aria-pressed={original} onClick={()=>peek(!original)}>{original?'Ver propuesta':'Ver original'}</button>}
        </div>
      </div>
      <div className="lp-panel">
        <section {...context('measure')}>
          <div className="le-row"><h3>{screen.name}</h3><Learn topic="measure" guide={guide}/></div>
          <div className="lp-reading" role="status" tabIndex={0}>
            <strong>{chosen.length} de {screen.elements.length} capas</strong>
            <p>{gap?'Distancia entre bordes · '+px(gap.distance):active.length===1?
              'Ancho '+px(active[0]!.width)+' · Alto '+px(active[0]!.height):'Elige dos capas para medir la distancia.'}</p>
            {notice&&<p>{notice}</p>}
          </div>
          <div className="le-row" {...context('lasso')}>
            <button onClick={()=>{choose(screen.elements.map(e=>e.id));tell('');}}>Seleccionar todo</button>
            <button disabled={!chosen.length} onClick={()=>{choose([]);tell('');}}>Limpiar</button>
          </div>
          <div className="lp-list" role="group" aria-label="Capas de la pantalla" {...context('precision')}>
            {screen.elements.map((e,i)=><button key={e.id} aria-pressed={chosen.includes(e.id)} title={e.text}
              onClick={()=>toggle(e.id,true)}><b aria-hidden="true">{chosen.includes(e.id)?'✓':i+1}</b>
              <span>{e.text}</span>{excluded(e.id)&&<small>{excluded(e.id)}</small>}</button>)}
          </div>
        </section>
        <section {...context('batch')} className="lp-batch">
          <div className="le-row"><h3>Cambiar en conjunto</h3><Learn topic="batch" guide={guide}/></div>
          <div className="le-row">
            <label><input type="checkbox" checked={useSize} onChange={e=>setUseSize(e.target.checked)}/>Texto en px</label>
            <input aria-label="Tamaño del lote en px" type="number" min={12} max={120} step={1} value={size}
              aria-invalid={invalid} onChange={e=>{setSize(e.target.value);setUseSize(true);peek(false);}}/>
          </div>
          <div className="le-row">
            <label><input type="checkbox" checked={useFill} onChange={e=>setUseFill(e.target.checked)}/>Fondo</label>
            <small>{fill.toUpperCase()}</small>
            <input type="color" aria-label="Fondo del lote" value={fill} onChange={e=>{paint(e.target.value);setUseFill(true);peek(false);}}/>
          </div>
          <p role="status">{invalid?'Usa un tamaño entero de 12 a 120 px.':batch?
            'Con cambios · '+batch.changed.length+' · Sin editar · '+batch.skipped.length:
            chosen.length?'Activa el tamaño, el fondo o ambos.':'Selecciona al menos una capa.'}</p>
          <button className="le-action" disabled={!enabled} onClick={submit}>Revisar lote</button>
          <p>Se omiten las imágenes y los candados. Si el lote mueve una capa con candado, la revisión se detiene.</p>
        </section>
      </div>
    </div>
  </Modal11>;
}
