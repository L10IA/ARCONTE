import type { Prototype, ProtoElement } from '../../contracts/src/lienzo-prototype.ts';
import type { Lienzo11Box } from './lienzo-11-review.ts';
import {validateGroups, type LayerGroups} from './lienzo-11-layers.ts';

import {exampleIn,exampleOf} from './lienzo-11-example.ts';
import {withDetail,validateDesign,validateMap,type Design11} from './lienzo-11-design.ts';

import {validateLibrary,type Library11} from './lienzo-11-variables.ts';
import {validateFlow,flowEffects,type Flow11} from './lienzo-11-flow.ts';

export type Folders = Record<string,LayerGroups>;
export type Copy11 = {prototype:Prototype;groups:Folders;locks:string[];design?:Design11;library?:Library11;flow?:Flow11};
export const identity=(page:string,id:string)=>JSON.stringify([page,id]);
export function groupOf(groups:LayerGroups|undefined,id:string){
  return Object.entries(groups??{}).find(([,members])=>members.includes(id));
}
function requireValue(ok:unknown):asserts ok {
  if(!ok)throw Error('Copia incompatible. Abre un proyecto Bruma guardado en LIENZO 1.1.');
}
function object(value:unknown,keys?:readonly string[]):asserts value is Record<string,unknown>{
  requireValue(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype);
  if(keys)requireValue(Object.keys(value).every(k=>keys.includes(k)));
}
// A field restored after a deletion may have a different insertion order.
const stable=(value:unknown)=>JSON.stringify(value,(_,record)=>
  record&&typeof record==='object'&&!Array.isArray(record)?
    Object.fromEntries(Object.entries(record).sort(([a],[b])=>a<b?-1:a>b?1:0)):record);
const eq=(a:unknown,b:unknown)=>stable(a)===stable(b);
function verifyElement(el:ProtoElement, originals:ProtoElement[],map:boolean){
  object(el,['id','kind','text','sourceNodeId','required','targetId','fill','fontSize','imagePath','imageSha256']);
  requireValue(typeof el.id==='string'&&/^[a-zA-Z0-9._:-]{1,96}$/.test(el.id)&&!(el.id in Object.prototype));
  requireValue(typeof el.text==='string'&&el.text.trim()&&el.text.length<=2000&&el.text.isWellFormed()&&
    !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(el.text));
  if(el.fill!==undefined)requireValue(typeof el.fill==='string'&&/^#[a-f0-9]{6}$/i.test(el.fill)&&el.kind!=='image');
  if(el.fontSize!==undefined)requireValue(Number.isFinite(el.fontSize)&&el.fontSize>=12&&el.fontSize<=120&&el.kind!=='image');
  const byId=originals.find(e=>e.id===el.id);
  if(!byId)requireValue(!['email','input','password'].includes(el.kind)&&el.sourceNodeId===undefined);
  const fixed=['kind','imagePath','imageSha256','required'] as const;
  if(map&&el.kind==='button')requireValue(typeof el.targetId==='string');
  else requireValue((byId?[byId]:originals.filter(x=>x.kind===el.kind)).some(x=>x.targetId===el.targetId));
  requireValue((byId?[byId]:originals).some(e=>fixed.every(k=>e[k]===el[k])));
  requireValue(el.sourceNodeId===byId?.sourceNodeId);
}

// Only a bounded data document from this template can be restored, never code from an archive.
export function parseCopy(text:string,template:Prototype):Copy11{
  requireValue(text.length<1_000_000);
  const data=JSON.parse(text);
  const interactive=data?.schema==='bruma-1.1/3';
  const current=interactive||data?.schema==='bruma-1.1/2';
  object(data,['schema','prototype','groups','locks',...(current?['design']:[]),...(interactive?['library','flow']:[])]);
  requireValue(current||data.schema==='bruma-1.1/1');
  if(data.design!==undefined)validateDesign(data.design);
  if(data.library!==undefined){
    requireValue(data.design!==undefined);
    validateLibrary(data.library,data.design);
  }
  const {prototype:p,groups,locks}=data;
  object(p,['id','name','startId','screens']);
  requireValue(typeof p.name==='string');
  template=exampleIn(template,exampleOf({name:p.name}));
  requireValue(p.id===template.id&&p.name===template.name&&p.startId===template.startId);
  const extended=current&&Array.isArray(p.screens)&&p.screens.length===3;
  if(extended)template=withDetail(template);
  requireValue(Array.isArray(p.screens)&&p.screens.length===template.screens.length);
  object(groups,template.screens.map(s=>s.id));
  const keys=new Set<string>();
  for(const [i,expected] of template.screens.entries()){
    const screen=p.screens[i];
    object(screen,['id','name','kind','sourceDocumentId','sourceFrameId','sourceRevision','elements']);
    for(const k of ['id','name','kind','sourceDocumentId','sourceFrameId','sourceRevision'] as const)
      requireValue(screen[k]===expected[k]);
    requireValue(Array.isArray(screen.elements)&&screen.elements.length<=64);
    for(const el of screen.elements){
      verifyElement(el,expected.elements,extended);
      const key=identity(expected.id,el.id);
      requireValue(!keys.has(key));
      keys.add(key);
    }
    requireValue(expected.elements.every(el=>keys.has(identity(expected.id,el.id))));
    const list=groups[expected.id];
    if(list!==undefined){
      object(list);
      validateGroups(screen as unknown as typeof expected,list as LayerGroups);
    }
  }
  requireValue(Array.isArray(locks)&&locks.length<=keys.size&&locks.length===new Set(locks).size&&locks.every(k=>keys.has(k)));
  validateMap(p as unknown as Prototype);
  if(data.flow!==undefined)validateFlow(data.flow,p as unknown as Prototype);
  return {prototype:p as unknown as Prototype,groups:groups as Folders,locks,...(data.design?{design:data.design}:{}),
    ...(data.library?{library:data.library}:{}),...(data.flow?{flow:data.flow}:{})};
}
export function serializeCopy(copy:Copy11){
  return JSON.stringify({schema:copy.library||copy.flow?'bruma-1.1/3':copy.design||copy.prototype.screens.length===3?'bruma-1.1/2':'bruma-1.1/1',
    prototype:copy.prototype,groups:copy.groups,locks:copy.locks,design:copy.design,library:copy.library,flow:copy.flow});
}
export async function fingerprint11(text:string){
  const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
export function describeChanges(before:Copy11,after:Copy11){
  const rows=new Map<string,string>();
  for(const data of [before,after]){
    const effects=new Map(flowEffects(data.flow,data.prototype).map(({page,id,value})=>[identity(page,id),value]));
    for(const page of data.prototype.screens)for(const [i,el] of page.elements.entries()){
      const key=identity(page.id,el.id);
      const theme=data.design;
      const visible=theme&&[Object.fromEntries(Object.entries(theme[theme.mode]).map(([k,v])=>[k,v.toLowerCase()])),theme.font,theme.headingFont,theme.radius];
      const value=stable([el,i,visible,effects.get(key),groupOf(data.groups[page.id],el.id),data.locks.includes(key)]);
      if(rows.get(key)===value)rows.delete(key);
      else rows.set(key,value);
    }
  }
  return [...rows.keys()];
}

export type Measurements=Map<number,Lienzo11Box[]>;
export function checkImpact(before:Copy11,after:Copy11,left:Measurements,right:Measurements){
  const affected=new Set(describeChanges(before,after));
  if(left.size!==right.size||!left.size)throw Error('Faltan medidas para comparar las vistas.');
  const boxes=(items:Lienzo11Box[]|undefined,state:Copy11)=>{
    const table=new Map<string,Lienzo11Box>();
    for(const box of items??[]){
      if(![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.width<=0||box.height<=0)
        throw Error('No se pudo medir la pantalla.');
      table.set(identity(box.screenId,box.elementId),box);
    }
    if(table.size!==items?.length||state.prototype.screens.some(p=>p.elements.some(el=>!table.has(identity(p.id,el.id)))))
      throw Error('La medición está incompleta.');
    return table;
  };
  for(const [w,initial] of left){
    const a=boxes(initial,before),b=boxes(right.get(w),after);
    for(const [key,box] of a)if(!eq(box,b.get(key)))affected.add(key);
    for(const [key,box] of b){
      if(!a.has(key))affected.add(key);
      if(box.x<0||box.x+box.width>w+.5)throw Error('Una pieza rebasa la pantalla de '+w+' px.');
      for(const [other,sibling] of b){
        if(key===other||box.screenId!==sibling.screenId)continue;
        const overlap=(x:Lienzo11Box,y:Lienzo11Box)=>Math.min(x.x+x.width,y.x+y.width)>Math.max(x.x,y.x)+.5&&
          Math.min(x.y+x.height,y.y+y.height)>Math.max(x.y,y.y)+.5;
        if(overlap(box,sibling)&&(!a.has(key)||!a.has(other)||!overlap(a.get(key)!,a.get(other)!)))
          throw Error('Hay dos piezas superpuestas en '+w+' px.');
      }
    }
  }
  if(before.locks.some(k=>affected.has(k)))throw Error('Se modificaría una capa protegida. Revisa los candados antes de continuar.');
  return [...affected];
}
