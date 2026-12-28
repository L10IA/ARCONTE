import {assertResize} from './lienzo-11-resize.ts';
import type {BrandKit,Prototype} from '../../contracts/src/lienzo-prototype.ts';
import {parseFree,wordless11,type FreeDoc,type FreePage,type FreeLayer} from './lienzo-11-free.ts';
import {parseCopy,serializeCopy,identity,type Copy11} from './lienzo-11-copy.ts';
import {fromBruma,updateBruma,syncToBruma,type BrumaOrigin} from './lienzo-11-bruma.ts';
import {defaults,validateDesign,type Design11} from './lienzo-11-design.ts';
import {syncLibrary,validateLibrary,type Library11} from './lienzo-11-variables.ts';
import {computeWcagContrastRatio as contrast} from '../../contracts/src/visual-studio.ts';
import {flowEffects,resolveFlow} from './lienzo-11-flow.ts';
import {isBlankName} from './lienzo-11-example.ts';
import {pruneGuide11,validateGuide11,type Guide11} from './lienzo-11-voice.ts';
import {pruneParts11,validateParts11,type Part11} from './lienzo-11-parts.ts';
import {validateLibrary11,type SavedMotion11} from './lienzo-11-motion.ts';
import {validateExperiments11,type Experiment11} from './lienzo-11-learning.ts';

export type StudioSource={template:Prototype;brand:BrandKit;assets:Record<string,string>};
export type Paths11=Record<string,number[][]>;
export type Context11={origin?:BrumaOrigin;paths:Paths11;design?:Design11;library?:Library11}&Notes11;
/** Datos propios del documento que acompañan al diseño sin formar parte de él. */
type Notes11={guide?:Guide11;parts?:Part11[];motions?:SavedMotion11[];experiments?:Experiment11[]};
const notesOf=({guide,parts,motions,experiments}:Context11):Notes11=>
  Object.fromEntries(Object.entries({guide,parts,motions,experiments}).filter(([,v])=>v!==undefined));
export type Work11={doc:FreeDoc;meta:Context11};
export type Proposal11=Work11&{page:string;pick?:string;title:string;details:string[]};
export const emptyContext=():Context11=>({paths:{}});
const invalid='No se pudo comprobar la relación entre el documento, los trazos y sus capas.';
function check(ok:unknown,message=invalid):asserts ok {if(!ok)throw Error(message);}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const keys=(o:Record<string,unknown>,allowed:string[])=>Object.keys(o).every(k=>allowed.includes(k));
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const validId=(v:unknown)=>typeof v==='string'&&/^[a-zA-Z0-9-]{1,96}$/.test(v)&&!(v in Object.prototype);
const allLayers=(doc:FreeDoc)=>new Map(doc.pages.flatMap(p=>p.layers.map(l=>[l.id,l] as const)));

export function brumaWork(data:Copy11,input:StudioSource):Work11{
  const {doc,origin}=fromBruma(data,input.brand,input.assets);
  return {doc,meta:{origin,paths:{}}};
}
export function layerBinding(meta:Context11,id?:string){
  const source=meta.origin;
  if(!source?.data.flow||!id)return undefined;
  const data=source.data;
  const effect=flowEffects(data.flow,data.prototype).find(e=>source.layers[identity(e.page,e.id)]===id);
  if(!effect)return undefined;
  return data.prototype.screens.find(s=>s.id===effect.page)?.elements.find(e=>e.id===effect.id)?.kind==='button'?'target':'text';
}
export function maintainPaths(meta:Context11,doc:FreeDoc,duplicates:Record<string,string>={}):Context11{
  const ids=allLayers(doc);
  const paths=Object.fromEntries(Object.entries(meta.paths).filter(([id])=>ids.has(id)));
  for(const [to,from] of Object.entries(duplicates))if(ids.has(to)&&meta.paths[from])paths[to]=meta.paths[from]!;
  const guide=pruneGuide11(meta.guide,doc),parts=pruneParts11(meta.parts,doc),{parts:_,...rest}=meta;
  return {...rest,paths,...(guide?{guide}:{}),...(parts?{parts}:{})};
}
export function brumaData(work:Work11,source:StudioSource):Copy11{
  const {doc,meta}=work;
  if(meta.origin)return syncToBruma(doc,meta.origin,source.brand);
  return {prototype:source.template,groups:{},locks:[],design:meta.design,library:meta.library};
}
export function parseUnited(raw:string,input:StudioSource):Work11{
  check(raw.length<=16*1024*1024&&new TextEncoder().encode(raw).length<=16*1024*1024,'El proyecto supera los 16 MiB.');
  let root:unknown;
  try{root=JSON.parse(raw);}catch{throw Error('El archivo está dañado o incompleto.');}
  check(record(root));
  if(root.schema==='lienzo-free/1')return {doc:parseFree(raw),meta:emptyContext()};
  check(root.schema==='lienzo/1.1'&&keys(root,['schema','doc','meta'])&&record(root.meta),'Elige un editable de LIENZO 1.1.');
  const doc=parseFree(JSON.stringify(root.doc)),m=root.meta;
  check(record(m.paths)&&keys(m,['paths','origin','design','library','guide','parts','motions','experiments']));
  const layers=allLayers(doc),meta=emptyContext();
  let total=0;
  if(m.guide!==undefined){validateGuide11(m.guide,doc);meta.guide=m.guide;}
  if(m.parts!==undefined){validateParts11(m.parts,doc);meta.parts=m.parts;}
  if(m.motions!==undefined){validateLibrary11(m.motions);meta.motions=m.motions;}
  if(m.experiments!==undefined){validateExperiments11(m.experiments);meta.experiments=m.experiments;}
  for(const [id,points] of Object.entries(m.paths)){
    check(layers.has(id)&&Array.isArray(points)&&points.length>=2&&points.length<=256);
    check(points.every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&n>=0&&n<=1)));
    total+=points.length;check(total<=100000);
    meta.paths[id]=points;
  }
  if(m.origin!==undefined){
    const o=m.origin;
    check(m.design===undefined&&m.library===undefined&&record(o)&&keys(o,['data','layers','pages'])&&record(o.pages)&&record(o.layers)&&record(o.data));
    const data=parseCopy(JSON.stringify(o.data),input.template);
    const pages:Record<string,string>={},links:Record<string,string>={};
    const used=new Set<string>();
    for(const s of data.prototype.screens){
      const page=o.pages[s.id];
      check(typeof page==='string'&&validId(page)&&!used.has(page)&&!layers.has(page));
      used.add(page);pages[s.id]=page;
      const frame=doc.pages.find(p=>p.id===page);
      for(const l of s.elements){
        const key=identity(s.id,l.id),id=o.layers[key];
        check(typeof id==='string'&&validId(id)&&!used.has(id)&&!doc.pages.some(p=>p.id===id));
        const layer=layers.get(id);
        if(layer){
          check(frame?.layers.includes(layer));
          check(l.kind===layer.kind||(l.kind==='shape'&&layer.kind==='rect')||(l.kind==='password'&&layer.kind==='input'&&layer.secret));
        }
        used.add(id);links[key]=id;
      }
    }
    check(Object.keys(o.pages).length===Object.keys(pages).length&&Object.keys(o.layers).length===Object.keys(links).length);
    const resolved=resolveFlow(data.flow,data.prototype);
    for(const effect of flowEffects(data.flow,data.prototype)){
      const layer=layers.get(links[identity(effect.page,effect.id)]!);
      if(!layer)continue;
      const el=resolved.screens.find(s=>s.id===effect.page)!.elements.find(l=>l.id===effect.id)!;
      check(el.kind==='button'?layer.target===pages[el.targetId!]:layer.text===el.text,
        'El contenido de una capa vinculada no coincide con el escenario de Bruma.');
    }
    meta.origin={data,pages,layers:links};
  }else if(m.design!==undefined){
    validateDesign(m.design);meta.design=m.design;
    if(m.library!==undefined){validateLibrary(m.library,m.design);meta.library=m.library;}
  }else check(m.library===undefined);
  return {doc,meta};
}
export function writeUnited(work:Work11,input:StudioSource){
  const {doc,meta}=work;
  const origin=meta.origin&&{...meta.origin,data:JSON.parse(serializeCopy(brumaData(work,input)))};
  const raw=JSON.stringify({schema:'lienzo/1.1',doc,meta:{paths:meta.paths,origin,design:meta.design,library:meta.library,...notesOf(meta)}});
  parseUnited(raw,input);
  return raw;
}

function isBlank(doc:FreeDoc){
  const page=doc.pages[0];
  return doc.pages.length===1&&!!page&&isBlankName(page.name)&&page.bg==='#ffffff'&&!page.layers.length;
}

export type Scope11='chat'|'sketch'|'bruma'|'content'|'resize'|'enhance'|'voice'|'audit'|'motion'|'parts'|'marks'|'learn';
export function checkProposal(before:Work11,after:Proposal11,scope:Scope11,id?:string){
  const {doc}=after;
  parseFree(JSON.stringify(doc));
  const frame=doc.pages.find(p=>p.id===after.page);
  check(frame&&(!after.pick||frame.layers.some(l=>l.id===after.pick)),'Vuelve a seleccionar la pantalla o la capa.');
  const layers=allLayers(doc);
  for(const page of before.doc.pages){
    const target=doc.pages.find(p=>p.id===page.id);
    if(scope==='bruma'&&!before.meta.origin&&after.meta.origin&&isBlank(before.doc)&&!target)continue;
    check(target,'La propuesta quitaría una pantalla.');
    for(const original of page.layers){
      const next=layers.get(original.id);
      check(next&&target.layers.includes(next),'La propuesta quitaría una capa o cambiaría su pantalla.');
      if(original.locked)check(equal(next,original),'La propuesta cambiaría la capa protegida «'+original.name+'».');
      if(scope==='sketch')check(equal(next,original),'El boceto solo puede añadir piezas.');
      if(scope==='chat'){
        if(id!==original.id)check(equal(next,original),'El chat solo puede editar la pieza elegida.');
        else{
          check(!original.locked&&!original.hidden,'Selecciona una pieza visible y desbloqueada.');
          const binding=layerBinding(before.meta,id);
          if(binding)check(original[binding]===next[binding],'Cambia los datos vinculados en Bruma → Flujos y estados.');
          for(const k of ['id','kind','src','locked','hidden','secret','required','skipValidation'] as const)check(original[k]===next[k]);
        }
      }
    }
  }
  if(scope==='sketch'){
    check(before.doc.name===doc.name&&before.doc.start===doc.start&&before.doc.w===doc.w&&before.doc.h===doc.h);
    for(const [index,p] of before.doc.pages.entries()){
      const updated=doc.pages[index];
      check(updated&&updated.id===p.id&&p.bg===updated.bg&&p.name===updated.name&&
        p.layers.every((layer,i)=>updated.layers[i]?.id===layer.id),'Conserva el orden y las propiedades de las piezas existentes.');
    }
    check(equal({...before.meta,paths:undefined},{...after.meta,paths:undefined}));
    for(const [id,pts] of Object.entries(before.meta.paths))check(equal(after.meta.paths[id],pts));
  }
  if(scope==='voice')check(equal(doc,before.doc)&&!equal(after.meta,before.meta)&&equal({...before.meta,guide:undefined},{...after.meta,guide:undefined}),
    'El manual de voz no puede cambiar el diseño.');
  if(scope==='learn')check(equal(doc,before.doc)&&!equal(after.meta,before.meta)&&equal({...before.meta,experiments:undefined},{...after.meta,experiments:undefined}),
    'El registro de experimentos no puede cambiar el diseño.');
  if(scope==='motion'){
    const still=(d:FreeDoc)=>({...d,pages:d.pages.map(({enter:_,...page})=>({...page,layers:page.layers.map(({motion:__,...l})=>l)}))});
    check(equal(still(doc),still(before.doc))&&equal({...before.meta,motions:undefined},{...after.meta,motions:undefined}),'El movimiento no puede cambiar la composición.');
  }
  if(scope==='marks'||scope==='parts'){
    const allowed:(keyof FreeLayer)[]=scope==='marks'?['x','y','w','h','hidden']:
      ['x','y','w','h','fill','color','size','radius','align','font','fx','motion','line','closed','smooth','points'];
    check(equal({...before.meta,parts:undefined},{...after.meta,parts:undefined})&&(scope==='parts'||equal(before.meta,after.meta)));
    check(before.doc.name===doc.name&&before.doc.start===doc.start&&before.doc.w===doc.w&&before.doc.h===doc.h&&before.doc.pages.length===doc.pages.length);
    for(const [i,p] of before.doc.pages.entries()){
      const {layers:next,...page}=doc.pages[i]!,{layers:prior,...same}=p;
      check(equal(page,same)&&prior.every((l,n)=>next[n]?.id===l.id),'Conserva el orden y las propiedades de las piezas existentes.');
      for(const l of prior){
        const now=layers.get(l.id)!;
        check(equal(now,l)||!l.hidden&&Object.keys({...l,...now}).every(k=>allowed.includes(k as keyof FreeLayer)||equal(l[k as keyof FreeLayer],now[k as keyof FreeLayer])),
          'El cambio excede lo que admite esta herramienta.');
      }
    }
  }
  if(scope==='audit'){
    const pages=before.doc.pages.map(page=>({...page,layers:page.layers.map(original=>{
      const {color,size,h}=layers.get(original.id)!;
      if(original.color===color&&original.size===size&&original.h===h)return original;
      check(!original.locked&&!original.hidden&&!layerBinding(before.meta,original.id),'Esta capa no admite arreglos automáticos.');
      return {...original,color,size,h};
    })}));
    check(!equal(doc,before.doc)&&equal(doc,{...before.doc,pages})&&equal(after.meta,before.meta),'El arreglo solo puede cambiar color, letra o alto.');
  }
  if(scope==='resize')assertResize(before,after);
  if(scope==='enhance'){
    const target=after.pick&&allLayers(before.doc).get(after.pick);
    check(target&&target.kind==='image'&&!target.hidden&&!target.locked&&target.src,'Elige una imagen visible sin candado.');
    const next=layers.get(target.id);
    check(next?.src&&next.src!==target.src,'La imagen ya coincide con el resultado.');
    const pages=before.doc.pages.map(p=>({...p,layers:p.layers.map(l=>l.id===target.id?{...l,src:next.src}:l)}));
    check(equal(doc,{...before.doc,pages})&&equal(before.meta,after.meta),'Solo se puede sustituir la imagen elegida.');
  }
  if(scope==='content'){
    const pages=before.doc.pages.map(page=>({...page,layers:page.layers.map(original=>{
      const layer=layers.get(original.id)!;
      if(original.text===layer.text)return original;
      check(!original.hidden&&layerBinding(before.meta,original.id)!=='text'&&
        !wordless11(original.kind),'Esta capa no permite sustituir texto.');
      return {...original,text:layer.text};
    })}));
    check(!equal(doc,before.doc)&&equal(doc,{...before.doc,pages})&&equal(after.meta,before.meta),
      'La propuesta debe limitarse al texto del documento.');
  }
  if(scope==='chat'){
    check(id&&allLayers(before.doc).has(id)&&!equal(doc,before.doc),'Selecciona una capa y propón un cambio nuevo.');
    const only={...before.doc,pages:before.doc.pages.map(p=>({...p,layers:p.layers.map(l=>l.id===id?layers.get(id):l)}))};
    check(equal(doc,only)&&equal(after.meta,before.meta),'La respuesta excede la selección.');
  }
}

// A brand can be used on the whole canvas, even in a project created without a template.
// Local overrides and locked layers are kept. Only inherited properties are updated.
function readableInk(bg:string,preferred:string){
  if(contrast(bg,preferred).aaNormal)return preferred;
  return contrast(bg,'#000000').ratio>contrast(bg,'#ffffff').ratio?'#000000':'#ffffff';
}
function restyle(page:FreePage,old:Design11,d:Design11,excluded:Set<string>):FreePage{
  const a=old[old.mode],b=d[d.mode];
  const matches=(original:string,...options:string[])=>options.some(v=>v.toLowerCase()===original.toLowerCase());
  const bg=matches(page.bg,a.background,'#ffffff')?b.background:page.bg;
  const layers=page.layers.map(l=>{
    if(excluded.has(l.id)||l.locked||l.hidden||l.kind==='image')return l;
    const layer={...l};
    const heading=l.kind==='heading',button=l.kind==='button';
    const font=heading?'headingFont':'font';
    if(!l.font||l.font===old[font])layer.font=d[font];
    if(button&&matches(l.fill,a.primary,'#235245')){
      layer.fill=b.primary;
      if(matches(l.color,'#ffffff','#000000',a.background,a.ink))layer.color=readableInk(b.primary,b.background);
    }else if(l.fill==='transparent'&&matches(l.color,a.ink,'#142d32'))layer.color=readableInk(bg,b.ink);
    if(button&&(l.radius===12||l.radius===old.radius))layer.radius=d.radius;
    return layer;
  });
  return {...page,bg,layers};
}
export function styleAdditions(work:Work11,doc:FreeDoc,input:StudioSource):FreeDoc{
  const design=work.meta.origin?.data.design??work.meta.design??(work.meta.origin?defaults(input.brand):undefined);
  if(!design)return doc;
  const previous=new Set(allLayers(work.doc).keys());
  return {...doc,pages:doc.pages.map(page=>{
    if(!page.layers.some(l=>!previous.has(l.id)))return page;
    const styled=restyle(page,defaults(input.brand),design,previous);
    return {...styled,bg:page.bg};
  })};
}
export function applyBrandOperation(work:Work11,change:Copy11,input:StudioSource):Work11{
  const base=brumaData(work,input);
  const prior=base.design??defaults(input.brand);
  const after={...change};
  if(after.library&&after.design)after.library=syncLibrary(after.library,after.design);
  const {meta}=work;
  const old=meta.origin;
  let doc=work.doc,origin:BrumaOrigin|undefined;
  const excluded=new Set<string>();
  if(old){
    const result=updateBruma(doc,{...old,data:base},after,input.brand,input.assets);
    doc=result.doc;origin=result.origin;
    Object.values(origin.layers).forEach(id=>excluded.add(id));
    for(const p of doc.pages)for(const l of p.layers)if(l.id.startsWith('bruma-deco-'))excluded.add(l.id);
  }
  const design=after.design;
  if(design&&!equal(prior,design))doc={...doc,pages:doc.pages.map(p=>restyle(p,prior,design,excluded))};
  // A change of palette can carry aliases even if the active canvas looks the same.
  if(doc===work.doc)doc={...doc};
  const kept={paths:meta.paths,...notesOf(meta)};
  return {doc,meta:origin?{...kept,origin}:{...kept,design,library:after.library}};
}
export function addBruma(work:Work11,input:StudioSource):Proposal11{
  check(!work.meta.origin,'La plantilla ya forma parte del documento.');
  const base=brumaWork(brumaData(work,input),input);
  const doc=work.doc,occupied=!isBlank(doc);
  const ids=new Set(doc.pages.flatMap(p=>[p.id,...p.layers.map(l=>l.id)]));
  for(const p of base.doc.pages)check(!ids.has(p.id)&&p.layers.every(l=>!ids.has(l.id)),'El proyecto ya usa esos identificadores de Bruma.');
  // Keep every existing frame. Replace only a single empty starting page.
  const w=Math.max(base.doc.w,doc.w),h=Math.max(base.doc.h,doc.h);
  const pages=occupied?[...doc.pages,...base.doc.pages]:base.doc.pages;
  const next={...doc,w,h,pages,start:occupied?doc.start:base.doc.start};
  return {doc:next,meta:{...base.meta,paths:work.meta.paths,...notesOf(work.meta)},page:base.doc.start,
    pick:base.doc.pages[0]!.layers.find(l=>l.kind==='button')?.id,
    title:'Incorporar Bruma',details:['Añadir las pantallas Acceso y Mis viajes.',
      occupied?'Las pantallas actuales se conservan. Conecta un botón hacia Acceso y otro de vuelta.':'La hoja inicial en blanco se sustituye por Acceso.',
      ...((doc.w!==w||doc.h!==h)?['El formato común pasará a '+w+' × '+h+' px. Las piezas actuales mantienen su posición.']:[])]};
}
