import type {FreeDoc} from './lienzo-11-free.ts';
import {ease11,type Entrance11} from './lienzo-11-motion.ts';

// Plan de un vídeo: qué pantalla y qué instante corresponde a cada fotograma. Sin reloj ni dibujo.
export type Shot11={page:string;name:string;first:number;frames:number;settle:number;enter?:Entrance11};
export type Film11={shots:Shot11[];frames:number;fps:number;duration:number;w:number;h:number;scale:number};
export const rates11=[24,30,60] as const;
const maxTime=60000,maxSide=1920;

export function film11(doc:FreeDoc,pages:readonly string[],hold:number,fps:number):Film11{
  if(!rates11.some(r=>r===fps)||!Number.isInteger(hold)||hold<200||hold>10000)throw Error('Elige una pausa y una fluidez disponibles.');
  const list=pages.map(id=>doc.pages.find(p=>p.id===id));
  if(!list.length||list.some(p=>!p))throw Error('Elige al menos una pantalla para el vídeo.');
  let first=0;
  const shots=list.map(p=>{
    const moves=p!.layers.filter(l=>!l.hidden&&l.motion&&(l.motion.on==='enter'||l.motion.on==='scroll')).map(l=>l.motion!.delay+l.motion!.duration*l.motion!.repeat);
    const settle=Math.max(0,p!.enter?.duration??0,...moves),frames=Math.ceil((settle+hold)*fps/1000);
    const shot:Shot11={page:p!.id,name:p!.name,first,frames,settle,...(p!.enter?{enter:p!.enter}:{})};
    first+=frames;
    return shot;
  });
  const duration=Math.round(first*1000/fps);
  if(duration>maxTime)throw Error('El vídeo supera 60 segundos. Reduce la pausa o elige menos pantallas.');
  const scale=Math.min(1,maxSide/Math.max(doc.w,doc.h)),even=(n:number)=>2*Math.max(1,Math.round(n*scale/2));
  return {shots,frames:first,fps,duration,w:even(doc.w),h:even(doc.h),scale};
}
/** `still` indica que la pantalla ya está en reposo y se puede reutilizar el dibujo anterior. */
export function frame11(film:Film11,index:number){
  const shot=film.shots.findLast(s=>s.first<=index);
  if(!shot||index<0||index>=film.frames)throw Error('El fotograma no pertenece al vídeo.');
  const ms=(index-shot.first)*1000/film.fps;
  return {shot,ms,still:ms>=shot.settle,time:Math.round(index*1000/film.fps),opens:index===shot.first};
}
/** Postura de la pantalla completa, igual que la animación CSS del HTML. Desplazamiento en fracciones de la pantalla. */
export function entrancePose11(enter:Entrance11|undefined,ms:number){
  const rest={x:0,y:0,scale:1,opacity:1};
  if(!enter||ms>=enter.duration)return rest;
  const from={fade:{},slide:{x:.12},rise:{y:.04},zoom:{scale:.94}}[enter.kind];
  const k=ease11({curve:[.2,.7,.2,1]},ms/enter.duration),start={...rest,...from,opacity:0};
  const mix=(key:keyof typeof rest)=>start[key]+(rest[key]-start[key])*k;
  return {x:mix('x'),y:mix('y'),scale:mix('scale'),opacity:mix('opacity')};
}
