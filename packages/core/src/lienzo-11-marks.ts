import {freeLayer,parseFree,type FreeDoc,type FreeLayer,type FreePage} from './lienzo-11-free.ts';

// Dibujar sobre la interfaz para editarla: cada trazo se interpreta en local y la persona elige qué significa.
export type Mark11={points:[number,number][]};
export const markActions11=['hide','move','resize','card','ignore'] as const;
export type MarkAction11=typeof markActions11[number];
export type Reading11={options:MarkAction11[];layer?:string;label:string};
type Box={x:number;y:number;w:number;h:number};

export function markBox11({points}:Mark11):Box{
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}
const inside=(p:readonly [number,number],b:Box)=>p[0]>=b.x&&p[0]<=b.x+b.w&&p[1]>=b.y&&p[1]<=b.y+b.h;
const overlap=(a:Box,b:Box)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const free=(page:FreePage)=>page.layers.filter(l=>!l.hidden&&!l.locked);
const top=(page:FreePage,test:(l:FreeLayer)=>boolean)=>[...free(page)].reverse().find(test);

export function readMark11(page:FreePage,mark:Mark11):Reading11{
  const {points}=mark,box=markBox11(mark);
  if(points.length<2||Math.max(box.w,box.h)<10)return {options:['ignore'],label:'Trazo demasiado corto'};
  const first=points[0]!,last=points.at(-1)!;
  let length=0,turns=0,way=0;
  for(let i=1;i<points.length;i++){
    const dx=points[i]![0]-points[i-1]![0];
    length+=Math.hypot(dx,points[i]![1]-points[i-1]![1]);
    if(Math.abs(dx)<1)continue;
    if(way&&Math.sign(dx)!==way)turns++;
    way=Math.sign(dx);
  }
  const closed=Math.hypot(first[0]-last[0],first[1]-last[1])<length*.18;
  // Un contorno recorre como mucho el perímetro de su caja. Un tachado la cruza varias veces.
  if(turns>=3&&length>1.6*(box.w+box.h)){
    const target=free(page).map(l=>({l,part:overlap(box,l)/(l.w*l.h)})).filter(v=>v.part>.25).sort((a,b)=>b.part-a.part)[0]?.l;
    if(target)return {options:['hide','ignore'],layer:target.id,label:'Tachado sobre '+target.name};
    return {options:['ignore'],label:'Tachado sin pieza debajo'};
  }
  if(closed){
    const target=top(page,l=>inside([l.x+l.w/2,l.y+l.h/2],box));
    if(target)return {options:['resize','hide','card','ignore'],layer:target.id,label:'Contorno alrededor de '+target.name};
    return {options:['card','ignore'],label:'Contorno en un espacio libre'};
  }
  const target=top(page,l=>inside(first,l));
  if(target)return {options:['move','hide','ignore'],layer:target.id,label:'Flecha desde '+target.name};
  return {options:['ignore'],label:'La línea no empieza en una pieza editable'};
}

export function applyMarks11(doc:FreeDoc,pageId:string,marks:readonly Mark11[],choices:readonly MarkAction11[]){
  const page=doc.pages.find(p=>p.id===pageId);
  if(!page||marks.length!==choices.length||!marks.length||marks.length>20)throw Error('Dibuja de uno a veinte trazos sobre la pantalla.');
  let layers=[...page.layers];
  const details:string[]=[];
  const clamp=(n:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,Math.round(n)));
  for(const [i,mark] of marks.entries()){
    const action=choices[i]!;
    if(action==='ignore')continue;
    const current={...page,layers},reading=readMark11(page,mark);
    if(!reading.options.includes(action))throw Error('La acción elegida no corresponde a ese trazo.');
    const box=markBox11(mark);
    if(action==='card'){
      const w=clamp(box.w,24,doc.w),h=clamp(box.h,24,doc.h);
      const added={...freeLayer('card',current,doc),x:clamp(box.x,0,doc.w-w),y:clamp(box.y,0,doc.h-h),w,h};
      layers=[...layers,added];details.push('Añadir '+added.name+' en el contorno.');
      continue;
    }
    const target=layers.find(l=>l.id===reading.layer);
    if(!target)throw Error('La pieza ya no está en la pantalla.');
    let next:FreeLayer;
    if(action==='hide'){next={...target,hidden:true};details.push('Ocultar '+target.name+'.');}
    else if(action==='move'){
      const end=mark.points.at(-1)!,start=mark.points[0]!;
      next={...target,x:clamp(target.x+end[0]-start[0],0,doc.w-target.w),y:clamp(target.y+end[1]-start[1],0,doc.h-target.h)};
      details.push('Mover '+target.name+' a '+next.x+', '+next.y+'.');
    }else{
      const x=clamp(box.x,0,doc.w-12),y=clamp(box.y,0,doc.h-12);
      next={...target,x,y,w:clamp(box.w,12,doc.w-x),h:clamp(box.h,12,doc.h-y)};
      details.push('Ajustar '+target.name+' a '+next.w+' × '+next.h+' px.');
    }
    layers=layers.map(l=>l===target?next:l);
  }
  if(!details.length)throw Error('Elige al menos una acción para los trazos.');
  const next={...doc,pages:doc.pages.map(p=>p===page?{...p,layers}:p)};
  parseFree(JSON.stringify(next));
  return {next,details};
}
