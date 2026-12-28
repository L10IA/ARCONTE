import type {FreeLayer} from './lienzo-11-free.ts';

// Efectos editables de una capa. Se guardan como datos y se traducen a CSS o SVG al mostrar o entregar.
export const blends11=['multiply','screen','overlay','darken','lighten'] as const;
export const masks11=['circle','arch','diamond','fade'] as const;
export type Fx11={
  shadow?:{x:number;y:number;blur:number;color:string;alpha:number};
  gradient?:{to:string;angle:number;radial?:boolean};
  opacity?:number;rotate?:number;blur?:number;
  brightness?:number;contrast?:number;saturate?:number;
  blend?:typeof blends11[number];mask?:typeof masks11[number];
};
export type Point11=[number,number];
const limits={opacity:[10,100],rotate:[-180,180],blur:[0,40],brightness:[20,200],contrast:[20,200],saturate:[0,200]} as const;
export type Amount11=keyof typeof limits;
export const amounts11=Object.keys(limits) as Amount11[];
export const limit11=(key:Amount11)=>limits[key];
const whole=(n:unknown,lo:number,hi:number):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>=lo&&n<=hi;
const tint=(v:unknown):v is string=>typeof v==='string'&&/^#[a-f0-9]{6}$/i.test(v);
const plain=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&
  Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).every(k=>keys.includes(k));

/** Un botón o un campo siguen legibles y con su foco visible: no admiten máscara ni desenfoque. */
export const canMask11=(kind:FreeLayer['kind'])=>['image','rect','ellipse','card','path'].includes(kind);
export const canFill11=(kind:FreeLayer['kind'])=>kind!=='image'&&kind!=='path';

export function fxProblem11(fx:unknown,kind:FreeLayer['kind']):string{
  const bad='Hay un efecto con valores incompatibles.';
  if(!plain(fx,['shadow','gradient','blend','mask',...amounts11])||!Object.keys(fx).length)return bad;
  const {shadow:s,gradient:g}=fx;
  if(s!==undefined&&!(plain(s,['x','y','blur','color','alpha'])&&whole(s.x,-80,80)&&whole(s.y,-80,80)&&
    whole(s.blur,0,120)&&tint(s.color)&&whole(s.alpha,5,100)))return bad;
  if(g!==undefined&&!(canFill11(kind)&&plain(g,['to','angle','radial'])&&tint(g.to)&&whole(g.angle,0,360)&&
    (g.radial===undefined||typeof g.radial==='boolean')))return bad;
  for(const key of amounts11)if(fx[key]!==undefined&&!whole(fx[key],limits[key][0],limits[key][1]))return bad;
  if(fx.blend!==undefined&&!blends11.some(v=>v===fx.blend))return bad;
  if(fx.mask!==undefined&&!masks11.some(v=>v===fx.mask))return bad;
  if((fx.mask||fx.blur)&&!canMask11(kind))return 'La máscara y el desenfoque solo se aplican a imágenes, formas y tarjetas.';
  return '';
}

/** Quita los valores neutros para que una capa sin efectos no cambie de formato. */
export function tidyFx11(fx:Fx11):Fx11|undefined{
  const next={...fx};
  for(const [key,neutral] of [['opacity',100],['rotate',0],['blur',0],['brightness',100],['contrast',100],['saturate',100]] as const)
    if(next[key]===neutral)delete next[key];
  for(const key of Object.keys(next) as (keyof Fx11)[])if(next[key]===undefined)delete next[key];
  return Object.keys(next).length?next:undefined;
}

const channels=(hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const alpha=(hex:string,percent:number)=>'rgba('+channels(hex).join(',')+','+percent/100+')';
type Unit=(px:number)=>string;

/** Propiedades CSS de los efectos. `unit` convierte los píxeles del diseño a la medida de la salida. */
export function fxCSS11(l:FreeLayer,unit:Unit):Record<string,string>{
  const fx=l.fx,css:Record<string,string>={};
  if(!fx)return css;
  if(fx.gradient)css['background-image']=(fx.gradient.radial?'radial-gradient(circle':'linear-gradient('+fx.gradient.angle+'deg')+
    ','+l.fill+','+fx.gradient.to+')';
  const filters:string[]=[];
  for(const key of ['brightness','contrast','saturate'] as const)if(fx[key]!==undefined)filters.push(key+'('+fx[key]/100+')');
  if(fx.blur)filters.push('blur('+unit(fx.blur)+')');
  if(fx.shadow)filters.push('drop-shadow('+[fx.shadow.x,fx.shadow.y,fx.shadow.blur].map(unit).join(' ')+' '+alpha(fx.shadow.color,fx.shadow.alpha)+')');
  if(filters.length)css.filter=filters.join(' ');
  if(fx.opacity!==undefined)css.opacity=String(fx.opacity/100);
  if(fx.rotate)css.transform='rotate('+fx.rotate+'deg)';
  if(fx.blend)css['mix-blend-mode']=fx.blend;
  if(fx.mask==='circle')css['clip-path']='circle(closest-side)';
  if(fx.mask==='arch'){const r=unit(Math.min(l.w/2,l.h));css['clip-path']='inset(0 round '+r+' '+r+' 0 0)';}
  if(fx.mask==='diamond')css['clip-path']='polygon(50% 0,100% 50%,50% 100%,0 50%)';
  if(fx.mask==='fade')css['mask-image']='linear-gradient(#000 45%,transparent)';
  return css;
}
/** Mismo resultado para una propiedad `style` de React. */
export const reactStyle11=(css:Record<string,string>)=>Object.fromEntries(Object.entries(css).map(([k,v])=>
  [k.replace(/-([a-z])/g,(_,c:string)=>c.toUpperCase()),v]));

/** Trazado vectorial con puntos en milésimas de la caja. El suavizado pasa por todos los puntos. */
export function pathData11(points:readonly Point11[],w:number,h:number,closed=false,smooth=false):string{
  const at=points.map(([x,y])=>[x*w/1000,y*h/1000] as const);
  const n=at.length,show=(p:readonly [number,number])=>+p[0].toFixed(2)+' '+ +p[1].toFixed(2);
  if(!n)return '';
  let d='M'+show(at[0]!);
  const pick=(i:number)=>closed?at[(i+n)%n]!:at[Math.max(0,Math.min(n-1,i))]!;
  for(let i=0;i<(closed?n:n-1);i++){
    const a=pick(i),b=pick(i+1);
    if(!smooth){d+='L'+show(b);continue;}
    const before=pick(i-1),after=pick(i+2);
    d+='C'+show([a[0]+(b[0]-before[0])/6,a[1]+(b[1]-before[1])/6])+' '+
      show([b[0]-(after[0]-a[0])/6,b[1]-(after[1]-a[1])/6])+' '+show(b);
  }
  return d+(closed?'Z':'');
}
export const pointsOK11=(value:unknown):value is Point11[]=>Array.isArray(value)&&value.length>=2&&value.length<=200&&
  value.every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>whole(n,0,1000)));

/** Reduce un trazo a mano (Ramer-Douglas-Peucker) y lo encaja en su propia caja. */
export function strokeToPath11(stroke:readonly (readonly number[])[],tolerance=2){
  const list=stroke.map(p=>[p[0]!,p[1]!] as const);
  function reduce(from:number,to:number):number[]{
    const a=list[from]!,b=list[to]!,dx=b[0]-a[0],dy=b[1]-a[1],size=Math.hypot(dx,dy);
    let far=-1,best=tolerance;
    for(let i=from+1;i<to;i++){
      const p=list[i]!;
      const off=size?Math.abs(dy*(p[0]-a[0])-dx*(p[1]-a[1]))/size:Math.hypot(p[0]-a[0],p[1]-a[1]);
      if(off>best){best=off;far=i;}
    }
    return far<0?[]:[...reduce(from,far),far,...reduce(far,to)];
  }
  if(list.length<2)throw Error('Dibuja un trazo más largo.');
  const kept=[0,...reduce(0,list.length-1),list.length-1].map(i=>list[i]!);
  const xs=kept.map(p=>p[0]),ys=kept.map(p=>p[1]);
  const x=Math.round(Math.min(...xs)),y=Math.round(Math.min(...ys));
  const w=Math.max(12,Math.round(Math.max(...xs)-x)),h=Math.max(12,Math.round(Math.max(...ys)-y));
  const fit=(v:number,size:number)=>Math.max(0,Math.min(1000,Math.round(v*1000/size)));
  let points=kept.map(p=>[fit(p[0]-x,w),fit(p[1]-y,h)] as Point11);
  if(points.length>200)points=points.filter((_,i)=>i%Math.ceil(points.length/200)===0||i===points.length-1).slice(0,200);
  const first=list[0]!,last=list.at(-1)!;
  const closed=points.length>3&&Math.hypot(first[0]-last[0],first[1]-last[1])<Math.max(w,h)*.15;
  if(closed)points=points.slice(0,-1);
  return {x,y,w,h,points,closed};
}

/** Definiciones y envoltura SVG equivalentes al CSS. Los filtros siguen la especificación SVG 1.1. */
export function fxSVG11(l:FreeLayer,id:string){
  const fx=l.fx,defs:string[]=[],attrs:string[]=[];
  let fill=l.fill;
  if(!fx)return {defs:'',attrs:'',fill,turn:''};
  if(fx.gradient){
    const {to,angle,radial}=fx.gradient;
    const stop=(offset:number,color:string)=>'<stop offset="'+offset+'" stop-color="'+(color==='transparent'?to:color)+'"'+(color==='transparent'?' stop-opacity="0"':'')+'/>';
    // El ángulo de CSS empieza arriba y la línea se alarga hasta cubrir las esquinas.
    const r=angle*Math.PI/180,sx=Math.sin(r),sy=-Math.cos(r),half=(Math.abs(l.w*sx)+Math.abs(l.h*sy))/2;
    const n=(v:number)=>+v.toFixed(2);
    defs.push(radial?'<radialGradient id="'+id+'g" gradientUnits="userSpaceOnUse" cx="'+l.w/2+'" cy="'+l.h/2+'" r="'+n(Math.hypot(l.w,l.h)/2)+'">'+stop(0,l.fill)+stop(1,to)+'</radialGradient>':
      '<linearGradient id="'+id+'g" gradientUnits="userSpaceOnUse" x1="'+n(l.w/2-sx*half)+'" y1="'+n(l.h/2-sy*half)+'" x2="'+n(l.w/2+sx*half)+'" y2="'+n(l.h/2+sy*half)+'">'+stop(0,l.fill)+stop(1,to)+'</linearGradient>');
    fill='url(#'+id+'g)';
  }
  const steps:string[]=[];
  const linear=(slope:number,intercept:number)=>'<feComponentTransfer>'+['R','G','B'].map(c=>'<feFunc'+c+' type="linear" slope="'+slope+'" intercept="'+intercept+'"/>').join('')+'</feComponentTransfer>';
  if(fx.brightness!==undefined)steps.push(linear(fx.brightness/100,0));
  if(fx.contrast!==undefined)steps.push(linear(fx.contrast/100,+(.5-fx.contrast/200).toFixed(4)));
  if(fx.saturate!==undefined)steps.push('<feColorMatrix type="saturate" values="'+fx.saturate/100+'"/>');
  if(fx.blur)steps.push('<feGaussianBlur stdDeviation="'+fx.blur+'"/>');
  if(fx.shadow){
    const s=fx.shadow;
    steps.push('<feOffset result="base" dx="0" dy="0"/><feGaussianBlur in="base" stdDeviation="'+s.blur/2+'"/><feOffset dx="'+s.x+'" dy="'+s.y+'" result="soft"/>'+
      '<feFlood flood-color="'+s.color+'" flood-opacity="'+s.alpha/100+'"/><feComposite in2="soft" operator="in"/><feMerge><feMergeNode/><feMergeNode in="base"/></feMerge>');
  }
  if(steps.length){
    const pad=3*(fx.blur??0)+(fx.shadow?2*fx.shadow.blur+Math.max(Math.abs(fx.shadow.x),Math.abs(fx.shadow.y)):0)+2;
    defs.push('<filter id="'+id+'f" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB" x="'+-pad+'" y="'+-pad+'" width="'+(l.w+2*pad)+'" height="'+(l.h+2*pad)+'">'+steps.join('')+'</filter>');
    attrs.push('filter="url(#'+id+'f)"');
  }
  if(fx.mask==='fade'){
    defs.push('<linearGradient id="'+id+'n" x2="0" y2="1"><stop offset=".45" stop-color="#ffffff"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient><mask id="'+id+'m" maskUnits="userSpaceOnUse" x="0" y="0" width="'+l.w+'" height="'+l.h+'"><rect width="'+l.w+'" height="'+l.h+'" fill="url(#'+id+'n)"/></mask>');
    attrs.push('mask="url(#'+id+'m)"');
  }else if(fx.mask){
    const r=Math.min(l.w/2,l.h);
    const shape=fx.mask==='circle'?'<circle cx="'+l.w/2+'" cy="'+l.h/2+'" r="'+Math.min(l.w,l.h)/2+'"/>':
      '<path d="'+(fx.mask==='diamond'?'M'+l.w/2+' 0L'+l.w+' '+l.h/2+'L'+l.w/2+' '+l.h+'L0 '+l.h/2+'Z':
        'M0 '+l.h+'V'+r+'A'+r+' '+r+' 0 0 1 '+r+' 0H'+(l.w-r)+'A'+r+' '+r+' 0 0 1 '+l.w+' '+r+'V'+l.h+'Z')+'"/>';
    defs.push('<clipPath id="'+id+'c">'+shape+'</clipPath>');
    attrs.push('clip-path="url(#'+id+'c)"');
  }
  if(fx.opacity!==undefined)attrs.push('opacity="'+fx.opacity/100+'"');
  if(fx.blend)attrs.push('style="mix-blend-mode:'+fx.blend+'"');
  return {defs:defs.length?'<defs>'+defs.join('')+'</defs>':'',attrs:attrs.length?' '+attrs.join(' '):'',fill,
    turn:fx.rotate?' rotate('+fx.rotate+' '+l.w/2+' '+l.h/2+')':''};
}

/** Lo que cambia al salir del estudio. Se muestra antes de entregar. */
export function fxNotes11(layers:readonly FreeLayer[]):string[]{
  const used=layers.filter(l=>!l.hidden&&(l.fx||l.kind==='path')),notes:string[]=[];
  if(!used.length)return notes;
  notes.push('En PNG, JPEG, WebP y PDF los efectos y los trazos quedan convertidos en píxeles. El editable los conserva.');
  if(used.some(l=>l.fx?.blend))notes.push('La fusión de capas en SVG depende del programa que abra el archivo.');
  if(used.some(l=>l.fx?.mask&&l.fx.shadow))notes.push('La máscara recorta también la sombra de su capa.');
  if(used.some(l=>l.fx?.blur||l.fx?.shadow&&l.fx.shadow.blur>60))notes.push('Los desenfoques amplios pueden restar fluidez en equipos modestos.');
  return notes;
}
