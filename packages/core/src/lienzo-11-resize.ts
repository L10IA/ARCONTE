import {parseFree,wordless11,type FreeDoc,type FreeLayer,type FreePage} from './lienzo-11-free.ts';
import type {Proposal11,Work11} from './lienzo-11-document.ts';

export const resizeTargets={
  mobile:{name:'Móvil',w:390,h:844},tablet:{name:'Tableta',w:768,h:960},desktop:{name:'Escritorio',w:1120,h:720}
} as const;
export type ResizeTarget=keyof typeof resizeTargets;
const names={fit:'Ajuste proporcional',center:'Centrado',top:'Alineación superior',columns:'Dos columnas',stack:'Una columna'};
type Choice=keyof typeof names;
type Plan={choice:Choice;scale:number;page:FreePage};
type Box={x:number;y:number;w:number;h:number};
const bad='Elige uno de los ajustes disponibles para cada pantalla, sin añadir otros cambios.';
function check(ok:unknown,message=bad):asserts ok{if(!ok)throw Error(message);}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const control=(l:FreeLayer)=>['button','email','input'].includes(l.kind);
function bounds(layers:FreeLayer[]):Box{
  const x=Math.min(...layers.map(l=>l.x)),y=Math.min(...layers.map(l=>l.y));
  return {x,y,w:Math.max(...layers.map(l=>l.x+l.w))-x,h:Math.max(...layers.map(l=>l.y+l.h))-y};
}

// Only cut through unused space. Keep all fields and actions in one group.
// Original order is retained for keyboard navigation, drawing and undo.
function split(layers:FreeLayer[],columns:boolean){
  const axis=columns?'y':'x',extent=columns?'h':'w';
  const ordered=layers.slice().sort((a,b)=>a[axis]-b[axis]);
  const span=bounds(layers)[extent];
  let best=0,cut=0,end=0;
  for(let i=1;i<ordered.length;i++){
    const l=ordered[i-1]!;
    end=Math.max(end,l[axis]+l[extent]);
    const gap=ordered[i]![axis]-end;
    if(gap<4)continue;
    const a=ordered.slice(0,i),b=ordered.slice(i);
    if(!a.some(l=>!l.hidden)||!b.some(l=>!l.hidden)||a.some(control)&&b.some(control))continue;
    const min=Math.min(bounds(a)[extent],bounds(b)[extent]);
    if(min<span*.15)continue;
    const score=min+Math.min(48,gap);
    if(score>best){best=score;cut=i;}
  }
  return cut?[ordered.slice(0,cut),ordered.slice(cut)]:undefined;
}

function variants(page:FreePage,target:ResizeTarget):Plan[]{
  const {w,h}=resizeTargets[target],layers=page.layers;
  if(!layers.length||layers.some(l=>l.locked)){
    check(layers.every(l=>l.x+l.w<=w&&l.y+l.h<=h),
      'La pantalla «'+page.name+'» tiene capas bloqueadas y no cabe sin moverlas. Revisa los candados o elige otro tamaño.');
    return [{choice:'fit',scale:1,page}];
  }
  const plans:Plan[]=[];
  function add(choice:Choice,groups:FreeLayer[][]){
    const blocks=groups.map(bounds);
    const columns=choice==='columns',stack=choice==='stack';
    const gap=32;
    const width=columns?blocks[0]!.w+blocks[1]!.w:Math.max(...blocks.map(b=>b.w));
    const height=stack?blocks[0]!.h+blocks[1]!.h:Math.max(...blocks.map(b=>b.h));
    const scale=Math.min((w-48-(columns?gap:0))/width,(h-48-(stack?gap:0))/height,
      choice==='center'||choice==='top'?1:1.5);
    const result=new Map<string,FreeLayer>();
    for(const [i,group] of groups.entries()){
      const b=blocks[i]!;
      const left=columns?(w-width*scale-gap)/2+i*(blocks[0]!.w*scale+gap):(w-b.w*scale)/2;
      const top=stack?(h-height*scale-gap)/2+i*(blocks[0]!.h*scale+gap):choice==='top'?24:(h-b.h*scale)/2;
      // Use the same transform for adjacent edges to avoid creating overlaps by rounding.
      const X=(n:number)=>Math.round(left+(n-b.x)*scale),Y=(n:number)=>Math.round(top+(n-b.y)*scale);
      for(const l of group){
        const x=X(l.x),y=Y(l.y),w=X(l.x+l.w)-x,h=Y(l.y+l.h)-y;
        const text=!wordless11(l.kind);
        const size=text?Math.round(l.size*scale):l.size,radius=Math.round(l.radius*scale);
        if(w<12||h<12||size>240||size<Math.min(l.size,12)||radius>2560||
          control(l)&&(w<Math.min(44,l.w)||h<Math.min(44,l.h)))return;
        result.set(l.id,{...l,x,y,w,h,size,radius,...(l.line?{line:Math.max(1,Math.min(40,Math.round(l.line*scale)))}:{})});
      }
    }
    plans.push({choice,scale,page:{...page,layers:layers.map(l=>result.get(l.id)!)}});
  }
  const box=bounds(layers),wide=w>h;
  if(wide&&box.h>box.w*1.25||!wide&&box.w>box.h*1.25){
    const groups=split(layers,wide);
    if(groups)add(wide?'columns':'stack',groups);
  }
  for(const mode of ['fit','center','top'] as const)add(mode,[layers]);
  check(plans.length,'La pantalla «'+page.name+'» necesita más espacio para conservar textos, controles y capas. Prueba otro formato.');
  return plans;
}
function prepare(doc:FreeDoc,target:ResizeTarget){
  check(typeof target==='string'&&Object.hasOwn(resizeTargets,target));
  const {w,h}=resizeTargets[target];
  check(doc.w!==w||doc.h!==h,'El documento ya tiene ese tamaño. Elige otro formato.');
  parseFree(JSON.stringify(doc));
  return doc.pages.map(p=>variants(p,target));
}

export const resizeHeader=[
  'Elige una composición por pantalla en el orden indicado. No uses herramientas, archivos, comandos ni red.',
  'fit adapta proporcionalmente, center centra sin ampliar, top alinea arriba, columns reparte en dos columnas y stack apila.',
  'Cada opción incluye la escala en porcentaje. Prioriza legibilidad, controles accesibles y consistencia entre pantallas.',
  'Devuelve solo JSON como {"choices":["fit","center"]}. Usa únicamente las opciones disponibles en cada pantalla.'
].join('\n');
export function resizeBrief(shot:Work11,target:ResizeTarget){
  const pages=prepare(shot.doc,target).map(plans=>{
    const visible=plans[0]!.page.layers.filter(l=>!l.hidden);
    return {items:visible.length,controls:visible.filter(control).length,
      options:plans.map(p=>[p.choice,Math.round(p.scale*100)])};
  });
  return resizeHeader+'\n'+JSON.stringify({from:[shot.doc.w,shot.doc.h],target,pages});
}

// Only allow the fixed, anonymous schema to cross the desktop bridge.
export function validateResizeBrief(prompt:string):boolean{
  if(typeof prompt!=='string'||prompt.length>8192||!prompt.startsWith(resizeHeader+'\n'))return false;
  const json=prompt.slice(resizeHeader.length+1);
  let body:unknown;
  try{body=JSON.parse(json);}catch{return false;}
  if(JSON.stringify(body)!==json)return false;
  const object=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&
    Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max;
  return object(body,['from','target','pages'])&&Array.isArray(body.from)&&body.from.length===2&&
    integer(body.from[0],280,1920)&&integer(body.from[1],320,2560)&&
    typeof body.target==='string'&&Object.hasOwn(resizeTargets,body.target)&&
    Array.isArray(body.pages)&&body.pages.length>0&&body.pages.length<=32&&body.pages.every(p=>
      object(p,['items','controls','options'])&&integer(p.items,0,120)&&integer(p.controls,0,Number(p.items))&&
      Array.isArray(p.options)&&p.options.length>0&&p.options.length<=5&&p.options.every(v=>
        Array.isArray(v)&&v.length===2&&typeof v[0]==='string'&&Object.hasOwn(names,v[0])&&integer(v[1],1,150)));
}

export function resizeProposal(shot:Work11&{page:string;pick?:string},target:ResizeTarget,reply?:string):Proposal11{
  const options=prepare(shot.doc,target),{w,h,name}=resizeTargets[target];
  let choices:string[]|undefined;
  if(reply!==undefined){
    check(typeof reply==='string'&&reply.length<=2048);
    let data;
    try{data=JSON.parse(reply);}catch{throw Error(bad);}
    check(data&&Object.getPrototypeOf(data)===Object.prototype&&Object.keys(data).length===1&&
      Array.isArray(data.choices)&&data.choices.length===options.length&&
      data.choices.every((s:unknown)=>typeof s==='string'&&Object.hasOwn(names,s))&&
      reply.replace(/[ \t\r\n]/g,'')===JSON.stringify(data));
    choices=data.choices;
  }
  const details=[name+' · '+w+' × '+h+' px · '+(choices?'Selección del agente':'Ajuste local')];
  const pages=options.map((plans,i)=>{
    const plan=choices?plans.find(p=>p.choice===choices![i]):plans[0];
    check(plan);
    const kind=plan.page.layers.some(l=>l.locked)?'Sin cambios por candado':names[plan.choice];
    details.push(plan.page.name+' · '+kind+' · '+Math.round(plan.scale*100)+' %');
    return plan.page;
  });
  details.push('Revisa el ajuste de los textos y prueba los controles antes de entregar.');
  const doc={...shot.doc,w,h,pages};
  parseFree(JSON.stringify(doc));
  return {doc,meta:shot.meta,page:shot.page,pick:shot.pick,title:'Adaptar todas las pantallas',details};
}

export function assertResize(before:Work11,after:Work11){
  const target=(Object.keys(resizeTargets) as ResizeTarget[]).find(k=>
    resizeTargets[k].w===after.doc.w&&resizeTargets[k].h===after.doc.h);
  check(target&&same(before.meta,after.meta));
  const options=prepare(before.doc,target);
  check(same({...before.doc,w:after.doc.w,h:after.doc.h,pages:after.doc.pages},after.doc)&&
    options.length===after.doc.pages.length&&options.every((plans,i)=>plans.some(p=>same(p.page,after.doc.pages[i]))));
}
