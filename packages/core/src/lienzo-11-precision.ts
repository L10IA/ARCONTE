import {identity,type Copy11} from './lienzo-11-copy.ts';
import type {Lienzo11Box} from './lienzo-11-review.ts';

export type Point11={x:number;y:number};
export type BatchStyle11={fontSize?:number;fill?:string};
type Rect=Pick<Lienzo11Box,'x'|'y'|'width'|'height'>;

function coordinates(...values:number[]){
  if(!values.every(Number.isFinite))throw Error('No se pudo medir la selección.');
}
function box(r:Rect){
  coordinates(r.x,r.y,r.width,r.height,r.x+r.width,r.y+r.height);
  if(r.width<=0||r.height<=0)throw Error('La capa no tiene área.');
}

// Coordenadas del documento. El rectángulo de pantalla ya incluye el desplazamiento y el zoom.
export function localPoint11(pointer:Point11,origin:Point11,zoom:number):Point11 {
  coordinates(pointer.x,pointer.y,origin.x,origin.y,zoom);
  if(zoom<0.25||zoom>4)throw Error('Usa un zoom de 25 a 400 %.');
  return {x:(pointer.x-origin.x)/zoom,y:(pointer.y-origin.y)/zoom};
}

// Intervalo del segmento dentro de las dos bandas. Conserva los cruces entre eventos distantes.
function crosses(a:Point11,b:Point11,r:Rect){
  let first=0,last=1;
  for(const dim of ['x','y'] as const){
    const delta=b[dim]-a[dim],lo=r[dim],hi=lo+(dim==='x'?r.width:r.height);
    if(!delta){if(a[dim]<lo||a[dim]>hi)return false;continue;}
    const from=(lo-a[dim])/delta,to=(hi-a[dim])/delta;
    first=Math.max(first,Math.min(from,to));
    last=Math.min(last,Math.max(from,to));
    if(first>last)return false;
  }
  return true;
}
function inside(path:readonly Point11[],r:Rect){
  const x=r.x+r.width/2,y=r.y+r.height/2;
  let hit=false;
  for(let i=0,j=path.length-1;i<path.length;j=i++){
    const a=path[i]!,b=path[j]!;
    if((a.y>y)!==(b.y>y)&&x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x)hit=!hit;
  }
  return hit;
}
export function trace11(boxes:readonly Lienzo11Box[],path:readonly Point11[],closure:number){
  if(!path.length)return [];
  if(!Number.isFinite(closure)||closure<0||path.length>2048)throw Error('Usa un trazo más corto.');
  for(const p of path)coordinates(p.x,p.y);
  const a=path[0]!,b=path.at(-1)!;
  const closed=path.length>=4&&Math.hypot(a.x-b.x,a.y-b.y)<=closure;
  return boxes.filter(r=>{
    box(r);
    return path.some((p,i)=>crosses(i?path[i-1]!:p,p,r))||(closed&&inside(path,r));
  }).map(r=>r.elementId);
}

// Distancia mínima entre bordes. Si los intervalos se solapan, la guía cruza el centro común.
export function gap11(a:Rect,b:Rect){
  box(a);box(b);
  function axis(start:number,end:number,other:number,limit:number):[number,number]{
    if(end<other)return [end,other];
    if(limit<start)return [start,limit];
    const center=(Math.max(start,other)+Math.min(end,limit))/2;
    return [center,center];
  }
  const [x1,x2]=axis(a.x,a.x+a.width,b.x,b.x+b.width);
  const [y1,y2]=axis(a.y,a.y+a.height,b.y,b.y+b.height);
  return {x1,x2,y1,y2,distance:Math.hypot(x2-x1,y2-y1)};
}

// Solo genera la propuesta. El editor comprueba desplazamientos indirectos y candados
// en todos los anchos antes de aprobar la operación completa como una sola entrada de historial.
export function batchStyle11(data:Copy11,page:string,selection:readonly string[],input:BatchStyle11){
  const screen=data.prototype.screens.find(s=>s.id===page);
  if(!screen||!selection.length||selection.length>64||new Set(selection).size!==selection.length||
    !selection.every(id=>screen.elements.some(e=>e.id===id)))throw Error('Vuelve a elegir las capas de esta pantalla.');
  if(!input||Object.getPrototypeOf(input)!==Object.prototype)throw Error('Revisa las propiedades.');
  const keys=Reflect.ownKeys(input);
  if(!keys.length||keys.some(k=>{
    const d=Object.getOwnPropertyDescriptor(input,k);
    if(!d?.enumerable||!('value' in d))return true;
    return k==='fill'?typeof d.value!=='string'||!/^#[0-9a-f]{6}$/i.test(d.value):
      k!=='fontSize'||!Number.isInteger(d.value)||d.value<12||d.value>120;
  }))throw Error('Elige un fondo o un tamaño entero de 12 a 120 px.');
  const {fontSize,fill}=input;
  const prototype=structuredClone(data.prototype);
  const changed:{id:string;detail:string}[]=[], skipped:{id:string;reason:string}[]=[];
  for(const e of prototype.screens.find(s=>s.id===page)!.elements){
    if(!selection.includes(e.id))continue;
    const reason=data.locks.includes(identity(page,e.id))?'Con candado':e.kind==='image'?'Imagen':
      e.kind==='shape'&&fontSize!==undefined?'Sin texto':'';
    if(reason){skipped.push({id:e.id,reason});continue;}
    const diff=[];
    if(fontSize!==undefined&&fontSize!==e.fontSize){
      diff.push('Texto '+(e.fontSize===undefined?'heredado':e.fontSize+' px')+' → '+fontSize+' px');
      e.fontSize=fontSize;
    }
    if(fill!==undefined&&e.fill?.toLowerCase()!==fill.toLowerCase()){
      diff.push('Fondo '+(e.fill??'heredado')+' → '+fill);
      e.fill=fill;
    }
    if(diff.length)changed.push({id:e.id,detail:diff.join(' · ')});
    else skipped.push({id:e.id,reason:'Sin cambios'});
  }
  return {prototype,changed,skipped};
}
