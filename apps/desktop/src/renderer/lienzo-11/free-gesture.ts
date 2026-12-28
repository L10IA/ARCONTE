import type {FreeLayer,FreePage} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {bounds11,gaps11,snap11,type Gap11,type Line11,type Rect11} from '../../../../../packages/core/src/lienzo-11-arrange.ts';

export type Drag11={
  base:FreeLayer;pointer:number;size:boolean;x:number;y:number;factor:number;
  node?:number;group?:string[];started?:boolean;
};
export type DragPreview11={
  moving?:FreeLayer;
  shift?:{x:number;y:number};
  aid?:{box:Rect11;lines:Line11[];gaps:Gap11[]};
};
type Sample={clientX:number;clientY:number;altKey:boolean;shiftKey:boolean};
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,Math.round(n)));

/** Cada muestra se calcula desde el inicio del gesto, incluso si al soltar aún no se pintó el último movimiento. */
export function projectDrag11(g:Drag11,e:Sample,page:FreePage,doc:{w:number;h:number},snap:boolean,smart:boolean):DragPreview11|undefined{
  const {base:l,factor}=g,dx=(e.clientX-g.x)/factor,dy=(e.clientY-g.y)/factor;
  if(!g.started&&Math.hypot(dx,dy)<2)return;
  if(g.node!==undefined){
    // El lienzo muestra el giro de la pieza: el puntero se lleva a sus ejes.
    const a=-(l.fx?.rotate??0)*Math.PI/180,u=dx*Math.cos(a)-dy*Math.sin(a),v=dx*Math.sin(a)+dy*Math.cos(a);
    return {moving:{...l,points:l.points!.map((p,i)=>i===g.node?[clamp(p[0]+u/l.w*1000,0,1000),clamp(p[1]+v/l.h*1000,0,1000)]:p)}};
  }
  const fit=(v:number,max:number,min=0)=>clamp(snap?Math.round(v/8)*8:v,min,max);
  if(g.size){
    let w=fit(l.w+dx,doc.w-l.x,12),h=fit(l.h+dy,doc.h-l.y,12);
    // Con Mayús se conserva la proporción de la pieza.
    if(e.shiftKey){const k=Math.min(Math.max(w/l.w,h/l.h),(doc.w-l.x)/l.w,(doc.h-l.y)/l.h);w=clamp(l.w*k,12,doc.w-l.x);h=clamp(l.h*k,12,doc.h-l.y);}
    return {moving:{...l,w,h}};
  }
  const ids=g.group??[l.id];
  const b=g.group?bounds11(page.layers.filter(p=>ids.includes(p.id)&&!p.locked)):l;
  const box={x:fit(b.x+dx,doc.w-b.w),y:fit(b.y+dy,doc.h-b.h),w:b.w,h:b.h};
  const others=page.layers.filter(p=>!p.hidden&&!ids.includes(p.id));
  const {x,y,lines}=smart&&!snap&&!e.altKey?snap11(box,others,doc,6/factor):{...box,lines:[]};
  const next={...box,x,y};
  const aid=smart?{box:next,lines,gaps:gaps11(next,others,doc)}:undefined;
  return g.group?{shift:{x:x-b.x,y:y-b.y},aid}:{moving:{...l,x,y},aid};
}
