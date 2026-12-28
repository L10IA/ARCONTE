import {useRef,useState} from 'react';
import type {BrandKit,Prototype} from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import type {Copy11} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {defaults,materialize} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {iterate11,options11,sampleColor,summarize11,voiceRules,voices,type Direction11,type Variant11,type Voice} from '../../../../../packages/core/src/lienzo-11-options.ts';
import {resolveFlow} from '../../../../../packages/core/src/lienzo-11-flow.ts';
import {PrototypeSurface} from '../prototype-surface.tsx';
import {context,Learn,Mini,Modal11} from './panels.tsx';
import type {Function11} from './guidance.ts';
import type {Operation} from './professional.tsx';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';
import './options.css';

type Shared={close:()=>void;guide:(topic:Function11)=>void;memory?:Direction11;assets:Record<string,string>};
export type Trials={revision:number;variants:Variant11[];selected:number};

async function extract(file:Blob){
  if(!['image/webp','image/png','image/jpeg'].includes(file.type)||!file.size||file.size>6*1024*1024)
    throw Error('Elige una imagen PNG, JPEG o WebP de hasta 6 MiB.');
  const bitmap=await createImageBitmap(file,{resizeWidth:64,resizeHeight:64,resizeQuality:'low'});
  try{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=64;
    const ctx=canvas.getContext('2d')!;
    ctx.drawImage(bitmap,0,0);
    return sampleColor(ctx.getImageData(0,0,64,64).data);
  }finally{bitmap.close();}
}

export function DirectionPanel({memory,close,guide,save,assets,kept}:Shared&{kept?:boolean;save:(d?:Direction11)=>void}){
  const [draft,edit]=useState<Direction11>(memory??{voice:'original'});
  const [allowed,consent]=useState(false),[busy,wait]=useState(false),[warning,fail]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const sample = safeRasterDataUrl(assets['recursos/lago.webp']);
  async function take(file?:File){
    if(!allowed||busy)return;
    wait(true);fail('');
    try{
      const blob=file??new Blob([Uint8Array.from(atob(sample!.split(',')[1]!),c=>c.charCodeAt(0))],{type:'image/webp'});
      const color=await extract(blob);
      edit(d=>({...d,color,origin:'sample'}));
    }catch(e){fail((e as Error).message.startsWith('Elige')?(e as Error).message:'No pudimos leer la imagen. Prueba otro archivo.');}
    finally{wait(false);consent(false);}
  }
  return <Modal11 title="Dirección visual" topic="direction" busy={busy} close={close}>
    <div className="le-modal-body le-direction">
      <div className="le-row"><h3>Voz de la marca</h3><Learn topic="direction" guide={guide}/></div>
      <p>Estas reglas orientan las cinco alternativas de esta copia. El diseño actual se mantiene hasta que apliques una.</p>
      <label>Tono<select value={draft.voice} onChange={e=>edit({...draft,voice:e.target.value as Voice})}>
        {Object.entries(voices).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
      <p>{voiceRules[draft.voice]}</p>
      <section {...context('sample')}>
        <div className="le-row"><h3>Referencia de color</h3><Learn topic="sample" guide={guide}/></div>
        <p>Se calcula el color dominante en tu dispositivo. Solo se conserva el color elegido. La imagen no se guarda ni se envía.</p>
        <label className="le-allow"><input type="checkbox" checked={allowed} disabled={busy} onChange={e=>consent(e.target.checked)}/>Tengo permiso para usar esta imagen como referencia local.</label>
        <input hidden style={{display:'none'}} type="file" ref={input} accept="image/png,image/jpeg,image/webp" aria-label="Imagen de referencia"
          onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void take(file);}}/>
        <div className="le-buttons">
          <button className="le-secondary" disabled={!allowed||busy} onClick={()=>input.current?.click()}>Elegir imagen</button>
          {sample&&<button disabled={!allowed||busy} onClick={()=>void take()}><img alt="" src={sample}/>Usar foto de Bruma</button>}
        </div>
        {warning&&<p role="alert">{warning}</p>}
        {draft.color&&<><div className="le-row le-tint-choice"><label className="le-row">Principal · {draft.color.toUpperCase()}
          <input type="color" disabled={busy} value={draft.color} aria-label="Corregir color" onChange={e=>edit({...draft,color:e.target.value,origin:'manual'})}/></label>
          <button disabled={busy} onClick={()=>edit({...draft,color:undefined,origin:undefined})}>Quitar color</button></div>
          <p>{draft.origin==='manual'?'Elegido manualmente.':'Sugerido a partir del grupo de tonos más frecuente de la imagen.'}</p></>}
      </section>
      <section {...context('preferences')}>
        <div className="le-row"><h3>{kept?'Decisiones de este proyecto':'Decisiones de esta sesión'}</h3><Learn topic="preferences" guide={guide}/></div>
        <label className="le-row">Esquinas<select value={draft.radius??''} onChange={e=>edit({...draft,radius:e.target.value===''?undefined:Number(e.target.value)})}>
          <option value="">Según el tono</option><option value={0}>Rectas</option><option value={8}>Suaves · 8 px</option><option value={24}>Redondas · 24 px</option>
        </select></label>
        <p>{kept?'Guardar o borrar reinicia las alternativas. Quedan cifradas en este proyecto, fuera de las descargas. Puedes revisarlas en Preferencias.':
          'Guardar o borrar reinicia las alternativas. Las preferencias se olvidan al abrir otro proyecto o cerrar el editor y quedan fuera de las descargas.'}</p>
        <div className="le-buttons"><button className="le-action" disabled={busy} onClick={()=>save(draft)}>Guardar preferencias</button>
          <button disabled={busy||!memory} onClick={()=>save()}>Borrar preferencias</button></div>
      </section>
    </div>
  </Modal11>;
}

function Live({prototype,brand,assets,preview,guide}:{prototype:Prototype;brand:BrandKit;assets:Record<string,string>;preview:string;guide:Shared['guide']}){
  const [page,go]=useState(prototype.startId),[run,restart]=useState(0);
  return <section className="le-option-live" {...context('tryOption')}>
    <div className="le-row"><h3>{preview} · {prototype.screens.find(s=>s.id===page)?.name}</h3>
      <div className="le-buttons"><button onClick={()=>{go(prototype.startId);restart(n=>n+1);}}>Reiniciar prueba</button><Learn topic="tryOption" guide={guide}/></div>
    </div>
    <div className="le-option-phone">
      <PrototypeSurface key={run} prototype={prototype} brand={brand} assets={assets} screenId={page} mobile editing={false}
        readOnly={false} selectedId={null} onSelect={()=>{}} onNavigate={go}/>
    </div>
    <p>Datos ficticios · ana@example.com y bosque26</p>
  </section>;
}

export function OptionsPanel({data,brand,assets,revision,memory,trials,setTrials,close,guide,review}:Shared&{
  data:Copy11;brand:BrandKit;revision:number;trials?:Trials;setTrials:(saved:Trials|undefined)=>void;review:(op:Operation)=>void;
}){
  const [initial]=useState(()=>options11(brand,data.design,memory));
  const {variants,selected}=trials?.revision===revision?trials:{variants:initial,selected:0};
  const [page,show]=useState(data.prototype.startId);
  const [peek,original]=useState(false);
  const option=variants[selected]!,design=option.design;
  const active=materialize(brand,design);
  const proto=resolveFlow(data.flow,data.prototype);
  const base=data.design??defaults(brand);
  const stats=summarize11(design,base,proto);
  const count=variants.filter(v=>!v.hidden).length;
  function choose(index:number,next=variants){original(false);setTrials({variants:next,selected:index,revision});}
  function discard(){
    const next=iterate11(variants,selected,'hide');
    choose(next.findIndex(v=>!v.hidden),next);
  }
  return <Modal11 title="Cinco alternativas" topic="alternatives" close={close} wide>
    <div className="le-variants">
      <div className="le-option-top">
        <div><h3>Copia {revision} · {count} de 5 visibles</h3>
          <p>Variaciones locales de la misma base · Sin consumo de modelos{memory?' · Tono '+voices[memory.voice]:''}</p></div>
        <label>Vista<select value={page} onChange={e=>show(e.target.value)}>
          {proto.screens.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <button {...context('iterate')} onClick={()=>{setTrials(undefined);close();}}>Descartar ronda</button>
        <Learn topic="alternatives" guide={guide}/>
      </div>
      <div className="le-options-grid">{variants.map((v,i)=>{
        const style=materialize(brand,v.design);
        if(v.hidden)return <div className="le-hidden-choice" key={i}><span>{v.name} descartada</span>
          <button onClick={()=>choose(i,iterate11(variants,i,'show'))}>Recuperar {v.name}</button></div>;
        return <article key={i} className={selected===i?'le-picked':''}>
          <div className="le-choice-demo"><Mini prototype={proto} brand={style} assets={assets} screenId={page} w={390} h={700} fold={false}/></div>
          <button aria-label={'Elegir '+v.name} aria-pressed={selected===i} onClick={()=>choose(i)}>
            <span style={{background:style.primary}}/>{v.name}{v.edits>0?' · Ajustada':''}</button>
        </article>;
      })}</div>
      <div className="le-experiment">
        <div className="le-option-edit" {...context('iterate')}>
          <div className="le-row"><h2>{option.name}</h2><Learn topic="iterate" guide={guide}/></div>
          <p>{option.benefit}</p><p><b>Para revisar</b> · {option.risk}</p>
          <div className="le-row">
            <label>Principal<input type="color" aria-label="Principal de alternativa" value={active.primary}
              onChange={e=>choose(selected,iterate11(variants,selected,{color:e.target.value}))}/></label>
            <label>Radio · {active.radius} px<input type="range" aria-label="Radio de alternativa" min="0" max="32" value={active.radius}
              onChange={e=>choose(selected,iterate11(variants,selected,{radius:Number(e.target.value)}))}/></label>
          </div>
          <p>Alcance · {stats.changed.length} propiedades de marca · {stats.inherited} botones vinculados · {stats.exceptions} excepciones</p>
          <div className="le-buttons">
            <button {...context('tryOption')} aria-pressed={peek} className="le-secondary" onClick={()=>original(!peek)}>{peek?'Volver a la alternativa':'Probar la base'}</button>
            <button disabled={count===1} onClick={discard}>Descartar {option.name}</button>
          </div>
          <button className="le-action" disabled={peek||!stats.changed.length} onClick={()=>review({after:{...data,design},
            title:'Aplicar '+option.name,topic:'alternatives',detail:stats.changed})}>Revisar {option.name}</button>
          <p>Solo cambia el estilo. Al editar la copia se inicia una nueva ronda.</p>
        </div>
        <Live key={peek?'base':selected} prototype={proto} brand={peek?materialize(brand,base):active} assets={assets}
          preview={peek?'Base':option.name} guide={guide}/>
      </div>
    </div>
  </Modal11>;
}
