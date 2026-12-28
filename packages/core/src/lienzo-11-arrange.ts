import {parseFree,wordless11,type FreeDoc,type FreeLayer,type FreePage} from './lienzo-11-free.ts';

// Trabajo con varias piezas de una pantalla. Todo es cálculo local y cada función devuelve una propuesta completa.
export type Rect11={x:number;y:number;w:number;h:number};
export type Line11={axis:'x'|'y';at:number;from:number;to:number};
export type Gap11={side:'left'|'right'|'top'|'bottom';value:number;x1:number;y1:number;x2:number;y2:number};
export type Action11='left'|'center'|'right'|'top'|'middle'|'bottom'|'row'|'column';
export type Style11={fill?:string;color?:string;size?:number;radius?:number};
export type Batch11={layers:FreeLayer[];changed:number;skipped:string[]};

export function bounds11(list:readonly Rect11[]):Rect11{
  if(!list.length)throw Error('Elige al menos una pieza.');
  const x=Math.min(...list.map(r=>r.x)),y=Math.min(...list.map(r=>r.y));
  return {x,y,w:Math.max(...list.map(r=>r.x+r.w))-x,h:Math.max(...list.map(r=>r.y+r.h))-y};
}
/** Piezas visibles que toca un recuadro dibujado en cualquier sentido. */
export function within11(page:FreePage,a:{x:number;y:number},b:{x:number;y:number}):string[]{
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y),r=Math.max(a.x,b.x),d=Math.max(a.y,b.y);
  return page.layers.filter(l=>!l.hidden&&l.x<r&&l.x+l.w>x&&l.y<d&&l.y+l.h>y).map(l=>l.id);
}

/** Ajuste magnético a bordes y centros de las demás piezas y de la pantalla. Devuelve medidas enteras. */
export function snap11(box:Rect11,others:readonly Rect11[],doc:{w:number;h:number},reach:number){
  const fit=(v:number,max:number)=>Math.max(0,Math.min(max,Math.round(v)));
  const lines:Line11[]=[],result={x:fit(box.x,doc.w-box.w),y:fit(box.y,doc.h-box.h)};
  for(const axis of ['x','y'] as const){
    const size=axis==='x'?'w':'h',cross=axis==='x'?'y':'x',depth=axis==='x'?'h':'w';
    const full:Rect11={x:0,y:0,w:doc.w,h:doc.h};
    let best:{move:number;at:number;other:Rect11}|undefined;
    for(const other of [...others,full])for(const at of [other[axis],other[axis]+other[size]/2,other[axis]+other[size]])
      for(const own of [box[axis],box[axis]+box[size]/2,box[axis]+box[size]]){
        const move=at-own,value=Math.round(box[axis]+move);
        if(value>=0&&value+box[size]<=doc[size]&&Math.abs(move)<=reach&&(!best||Math.abs(move)<Math.abs(best.move)-1e-6))best={move,at,other};
      }
    if(!best)continue;
    result[axis]=Math.round(box[axis]+best.move);
    const from=Math.min(box[cross],best.other[cross]),to=Math.max(box[cross]+box[depth],best.other[cross]+best.other[depth]);
    lines.push({axis,at:best.at,from,to});
  }
  return {...result,lines};
}
/** Distancia a la pieza más cercana de cada lado o, si no hay ninguna, al borde de la pantalla. */
export function gaps11(box:Rect11,others:readonly Rect11[],doc:{w:number;h:number}):Gap11[]{
  const mid=(a:number,b:number,c:number,d:number)=>(Math.max(a,c)+Math.min(b,d))/2;
  const rows=others.filter(o=>o.y<box.y+box.h&&o.y+o.h>box.y),columns=others.filter(o=>o.x<box.x+box.w&&o.x+o.w>box.x);
  const result:Gap11[]=[];
  const add=(side:Gap11['side'],near:Rect11|undefined,edge:number,start:number)=>{
    const flat=side==='left'||side==='right';
    const at=near?(flat?mid(box.y,box.y+box.h,near.y,near.y+near.h):mid(box.x,box.x+box.w,near.x,near.x+near.w)):flat?box.y+box.h/2:box.x+box.w/2;
    const value=Math.abs(edge-start);
    if(value>0)result.push({side,value,...(flat?{x1:start,x2:edge,y1:at,y2:at}:{x1:at,x2:at,y1:start,y2:edge})});
  };
  const last=(list:Rect11[],end:(r:Rect11)=>number)=>list.sort((a,b)=>end(b)-end(a))[0];
  const left=last(rows.filter(o=>o.x+o.w<=box.x),o=>o.x+o.w),right=last(rows.filter(o=>o.x>=box.x+box.w),o=>-o.x);
  const top=last(columns.filter(o=>o.y+o.h<=box.y),o=>o.y+o.h),bottom=last(columns.filter(o=>o.y>=box.y+box.h),o=>-o.y);
  add('left',left,left?left.x+left.w:0,box.x);add('right',right,right?right.x:doc.w,box.x+box.w);
  add('top',top,top?top.y+top.h:0,box.y);add('bottom',bottom,bottom?bottom.y:doc.h,box.y+box.h);
  return result;
}

/** Separa las piezas elegidas que se pueden cambiar de las que tienen candado. */
function split(page:FreePage,ids:readonly string[]){
  const list=page.layers.filter(l=>ids.includes(l.id));
  if(!list.length||list.length!==new Set(ids).size)throw Error('Vuelve a elegir las piezas de esta pantalla.');
  return {free:list.filter(l=>!l.locked),skipped:list.filter(l=>l.locked).map(l=>l.name)};
}
function batch(page:FreePage,ids:readonly string[],edit:(free:FreeLayer[])=>Map<string,Partial<FreeLayer>>):Batch11{
  const {free,skipped}=split(page,ids);
  if(!free.length)throw Error('Las piezas elegidas tienen candado.');
  const edits=edit(free);
  let changed=0;
  const layers=page.layers.map(l=>{
    const next=edits.get(l.id);
    if(!next||Object.entries(next).every(([k,v])=>l[k as keyof FreeLayer]===v))return l;
    changed++;return {...l,...next};
  });
  return {layers,changed,skipped};
}
/** El conjunto se desplaza entero y se detiene en el borde sin deformar las distancias. */
export function shift11(page:FreePage,ids:readonly string[],dx:number,dy:number,doc:{w:number;h:number}):Batch11{
  return batch(page,ids,free=>{
    const b=bounds11(free),keep=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,Math.round(v)));
    const x=keep(dx,-b.x,doc.w-b.x-b.w),y=keep(dy,-b.y,doc.h-b.y-b.h);
    return new Map(free.map(l=>[l.id,{x:l.x+x,y:l.y+y}]));
  });
}
/** Alinea con el contorno de la selección. Una sola pieza se alinea con la pantalla. Repartir exige tres. */
export function arrange11(page:FreePage,ids:readonly string[],action:Action11,doc:{w:number;h:number}):Batch11{
  return batch(page,ids,free=>{
    const b=free.length>1?bounds11(free):{x:0,y:0,w:doc.w,h:doc.h};
    if(action==='row'||action==='column'){
      const [at,size]=action==='row'?['x','w'] as const:['y','h'] as const;
      if(free.length<3)throw Error('Elige al menos tres piezas sin candado para repartirlas.');
      const order=[...free].sort((m,n)=>m[at]-n[at]||m[size]-n[size]);
      const space=(b[size]-order.reduce((n,l)=>n+l[size],0))/(order.length-1);
      if(space<0)throw Error('Las piezas no caben en ese espacio sin superponerse. Sepáralas primero.');
      let cursor:number=b[at];
      return new Map(order.map(l=>{const value=Math.round(cursor);cursor+=l[size]+space;return [l.id,{[at]:value}];}));
    }
    return new Map(free.map(l=>[l.id,{
      left:{x:b.x},center:{x:Math.round(b.x+(b.w-l.w)/2)},right:{x:b.x+b.w-l.w},
      top:{y:b.y},middle:{y:Math.round(b.y+(b.h-l.h)/2)},bottom:{y:b.y+b.h-l.h},
    }[action]]));
  });
}
/** Aplica el mismo valor a las piezas que lo admiten. Las demás se conservan. */
export function restyle11(page:FreePage,ids:readonly string[],style:Style11):Batch11{
  const keys=Object.keys(style) as (keyof Style11)[];
  if(!keys.length||keys.some(k=>k==='fill'||k==='color'?!/^#[0-9a-f]{6}$/i.test(String(style[k])):
    !(k==='size'||k==='radius')||!Number.isInteger(style[k])||style[k]!<(k==='size'?8:0)||style[k]!>(k==='size'?240:2560)))
    throw Error('Revisa el color, el tamaño o el radio.');
  const fits=(l:FreeLayer,k:keyof Style11)=>k==='fill'?l.kind!=='image'&&(l.kind!=='path'||!!l.closed):
    k==='radius'?l.kind!=='ellipse'&&l.kind!=='path':k==='color'?l.kind==='path'||!wordless11(l.kind):!wordless11(l.kind);
  const result=batch(page,ids,free=>new Map(free.map(l=>[l.id,Object.fromEntries(keys.filter(k=>fits(l,k)).map(k=>[k,style[k]]))])));
  return {...result,skipped:[...result.skipped,...page.layers.filter(l=>ids.includes(l.id)&&!l.locked&&!keys.some(k=>fits(l,k))).map(l=>l.name)]};
}
export function drop11(page:FreePage,ids:readonly string[]):Batch11{
  const {free,skipped}=split(page,ids);
  if(!free.length)throw Error('Las piezas elegidas tienen candado.');
  return {layers:page.layers.filter(l=>!free.includes(l)),changed:free.length,skipped};
}
/** Copias con claves nuevas en la misma pantalla o en otra. Un botón que apuntaría a su propia pantalla queda sin destino. */
export function copy11(doc:FreeDoc,pageId:string,ids:readonly string[],targetId:string){
  const page=doc.pages.find(p=>p.id===pageId),target=doc.pages.find(p=>p.id===targetId);
  if(!page||!target)throw Error('Elige una pantalla de destino.');
  const {free,skipped}=split(page,ids);
  if(!free.length)throw Error('Las piezas elegidas tienen candado.');
  if(target.layers.length+free.length>120)throw Error('La pantalla de destino no tiene sitio para más capas.');
  const b=bounds11(free),same=page===target;
  const dx=same?Math.min(18,doc.w-b.x-b.w):0,dy=same?Math.min(18,doc.h-b.y-b.h):0;
  const names=new Set(target.layers.map(l=>l.name)),copies:Record<string,string>={},unlinked:string[]=[];
  const added=free.map(l=>{
    const id=crypto.randomUUID(),base=l.name.slice(0,108).toWellFormed();
    let name=l.name;
    for(let n=1;names.has(name);n++)name=base+' copia'+(n>1?' '+n:'');
    names.add(name);copies[id]=l.id;
    const own:FreeLayer={...structuredClone(l),id,name,x:l.x+dx,y:l.y+dy};
    if(own.target===targetId&&!same){delete own.target;unlinked.push(name);}
    return own;
  });
  const next={...doc,pages:doc.pages.map(p=>p===target?{...p,layers:[...p.layers,...added]}:p)};
  parseFree(JSON.stringify(next));
  return {doc:next,ids:added.map(l=>l.id),copies,skipped,unlinked};
}
