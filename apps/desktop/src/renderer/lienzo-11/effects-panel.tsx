import {canFill11,canMask11,limit11,tidyFx11,type Amount11,type Fx11} from '../../../../../packages/core/src/lienzo-11-effects.ts';
import type {FreeLayer} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {Field,Slide,Tone} from './fields.tsx';

const amounts:[Amount11,string,string,number][]=[['opacity','Opacidad','%',100],['rotate','Giro','°',0],['brightness','Brillo','%',100],
  ['contrast','Contraste de imagen','%',100],['saturate','Saturación','%',100],['blur','Desenfoque',' px',0]];
const blends={multiply:'Multiplicar',screen:'Trama',overlay:'Superponer',darken:'Oscurecer',lighten:'Aclarar'};
const masks={circle:'Círculo',arch:'Arco',diamond:'Rombo',fade:'Desvanecer abajo'};
const whole=(v:string,lo:number,hi:number)=>Math.max(lo,Math.min(hi,Math.round(Number(v)||0)));
type Patch=(values:Partial<FreeLayer>,key?:string)=>void;

export function EffectsPanel({layer,patch}:{layer:FreeLayer;patch:Patch}){
  const fx=layer.fx??{},{shadow,gradient}=fx;
  const set=(values:Partial<Fx11>,key='')=>patch({fx:tidyFx11({...fx,...values})},key&&'fx-'+key);
  return <>
    <label className="fs-check"><input type="checkbox" checked={!!shadow} onChange={e=>set({shadow:e.target.checked?{x:0,y:8,blur:20,color:'#000000',alpha:25}:undefined})}/>Sombra</label>
    {shadow&&<>
      <div className="fs-two">
        <Field num label="Sombra X" value={shadow.x} onApply={v=>set({shadow:{...shadow,x:whole(v,-80,80)}})}/>
        <Field num label="Sombra Y" value={shadow.y} onApply={v=>set({shadow:{...shadow,y:whole(v,-80,80)}})}/>
      </div>
      <Slide label="Difusión" unit=" px" min={0} max={120} value={shadow.blur} change={blur=>set({shadow:{...shadow,blur}},'shadow')}/>
      <Slide label="Intensidad" unit="%" min={5} max={100} value={shadow.alpha} change={alpha=>set({shadow:{...shadow,alpha}},'shadow')}/>
      <Tone label="Color de sombra" value={shadow.color} change={color=>set({shadow:{...shadow,color}},'shadow')}/>
    </>}
    {canFill11(layer.kind)&&<>
      <label className="fs-check"><input type="checkbox" checked={!!gradient} onChange={e=>set({gradient:e.target.checked?{to:'#ffffff',angle:180}:undefined})}/>Degradado</label>
      {gradient&&<>
        <p>Empieza en el color de Fondo y termina en este.</p>
        <Tone label="Color final" value={gradient.to} change={to=>set({gradient:{...gradient,to}},'gradient')}/>
        <label className="fs-check"><input type="checkbox" checked={!!gradient.radial} onChange={e=>{
          const {radial:_,...rest}=gradient;set({gradient:e.target.checked?{...rest,radial:true}:rest});}}/>Desde el centro</label>
        {!gradient.radial&&<Slide label="Ángulo" unit="°" min={0} max={360} value={gradient.angle} change={angle=>set({gradient:{...gradient,angle}},'gradient')}/>}
      </>}
    </>}
    {amounts.filter(([k])=>k!=='blur'||canMask11(layer.kind)).map(([k,label,unit,rest])=>{
      const [min,max]=limit11(k);
      return <Slide key={k} label={label} unit={unit} min={min} max={max} value={fx[k]??rest} change={n=>set({[k]:n},k)}/>;
    })}
    <label>Fusión<select aria-label="Fusión" value={fx.blend??''} onChange={e=>set({blend:(e.target.value||undefined) as Fx11['blend']})}>
      <option value="">Normal</option>{Object.entries(blends).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>
    {canMask11(layer.kind)&&<label>Máscara<select aria-label="Máscara" value={fx.mask??''} onChange={e=>set({mask:(e.target.value||undefined) as Fx11['mask']})}>
      <option value="">Sin máscara</option>{Object.entries(masks).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>}
    {layer.fx&&<button className="fs-link" onClick={()=>patch({fx:undefined})}>Quitar efectos</button>}
  </>;
}

export function VectorPanel({layer,patch,node,pick}:{layer:FreeLayer;patch:Patch;node:number;pick:(n:number)=>void}){
  const points=layer.points??[],point=points[node];
  const move=(axis:0|1,v:string)=>patch({points:points.map((p,i)=>i===node?(axis?[p[0],whole(v,0,1000)]:[whole(v,0,1000),p[1]]):p)});
  function add(){
    const i=Math.min(node<0?points.length-2:node,points.length-2),a=points[i]!,b=points[i+1]!;
    patch({points:[...points.slice(0,i+1),[Math.round((a[0]+b[0])/2),Math.round((a[1]+b[1])/2)],...points.slice(i+1)]});pick(i+1);
  }
  return <>
    <Slide label="Grosor" unit=" px" min={layer.closed&&layer.fill!=='transparent'?0:1} max={40} value={layer.line??0} change={line=>patch({line},'line')}/>
    <label className="fs-check"><input type="checkbox" checked={!!layer.smooth} onChange={e=>patch({smooth:e.target.checked})}/>Suavizar</label>
    <label className="fs-check"><input type="checkbox" checked={!!layer.closed} onChange={e=>patch({closed:e.target.checked,...(!e.target.checked&&!layer.line?{line:1}:{})})}/>Cerrar forma</label>
    <p>Arrastra los puntos en el lienzo o escribe su posición de 0 a 1000 dentro de la caja.</p>
    <label>Punto<select aria-label="Punto" value={node} onChange={e=>pick(Number(e.target.value))}><option value={-1}>Elige un punto</option>
      {points.map((_,i)=><option key={i} value={i}>{i+1}</option>)}</select></label>
    {point&&<div className="fs-two"><Field num label="Punto X" value={point[0]} onApply={v=>move(0,v)}/><Field num label="Punto Y" value={point[1]} onApply={v=>move(1,v)}/></div>}
    <div className="fs-group"><button disabled={points.length>=200} onClick={add}>Añadir punto</button>
      <button disabled={!point||points.length<=2} onClick={()=>{patch({points:points.filter((_,i)=>i!==node)});pick(-1);}}>Quitar punto</button></div>
  </>;
}
