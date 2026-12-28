import type {FreeDoc,FreeLayer,FreePage} from './lienzo-11-free.ts';

// Componentes del documento: un nombre y las capas que forman cada copia. El contenido de cada copia es suyo.
export type Copy11Part={page:string;layers:string[]};
export type Part11={id:string;name:string;copies:Copy11Part[]};
export type Repeat11={name:string;copies:Copy11Part[];varies:string[]};
/** Aspecto y medidas que comparten las copias. Texto, destino, imagen, obligatoriedad y candado no se tocan. */
const look=['fill','color','size','radius','align','font','fx','motion','line','closed','smooth','points'] as const;
const maxParts=40,maxCopies=60;
const stable=(v:unknown)=>JSON.stringify(v)??'';
const editable=(l:FreeLayer)=>!l.hidden&&!l.locked;
const within=(a:FreeLayer,b:FreeLayer)=>b!==a&&b.x>=a.x&&b.y>=a.y&&b.x+b.w<=a.x+a.w&&b.y+b.h<=a.y+a.h;

/** Cada contenedor con lo que tiene dentro, y los botones sueltos. Una capa pertenece a un solo grupo. */
function groups(page:FreePage){
  const free=page.layers.filter(editable),used=new Set<FreeLayer>(),result:FreeLayer[][]=[];
  const holders=free.filter(l=>['card','rect','image'].includes(l.kind)).sort((a,b)=>a.w*a.h-b.w*b.h);
  for(const holder of holders){
    if(used.has(holder))continue;
    const inner=free.filter(l=>!used.has(l)&&within(holder,l));
    if(!inner.length||inner.length>12)continue;
    const all=[holder,...inner];
    all.forEach(l=>used.add(l));result.push(all);
  }
  for(const l of free)if(l.kind==='button'&&!used.has(l))result.push([l]);
  return result;
}
const signature=(list:FreeLayer[])=>list.map(l=>stable([l.kind,l.x-list[0]!.x,l.y-list[0]!.y,l.w,l.h,...look.map(k=>l[k]??null)])).join('|');

export function findRepeats11(doc:FreeDoc,parts:readonly Part11[]=[]):Repeat11[]{
  const taken=new Set(parts.flatMap(p=>p.copies.flatMap(c=>c.layers)));
  const found=new Map<string,{page:string;list:FreeLayer[]}[]>();
  for(const page of doc.pages)for(const list of groups(page)){
    if(list.some(l=>taken.has(l.id)))continue;
    const key=signature(list);
    found.set(key,[...found.get(key)??[],{page:page.id,list}]);
  }
  return [...found.values()].filter(v=>v.length>1).map(copies=>{
    const varies:string[]=[];
    for(const [key,label] of [['text','Texto'],['target','Destino'],['src','Imagen']] as const)
      if(copies.some(c=>c.list.some((l,i)=>l[key]!==copies[0]!.list[i]![key])))varies.push(label);
    const first=copies[0]!.list;
    return {name:first[0]!.name,varies,copies:copies.slice(0,maxCopies).map(c=>({page:c.page,layers:c.list.map(l=>l.id)}))};
  }).sort((a,b)=>b.copies.length*b.copies[0]!.layers.length-a.copies.length*a.copies[0]!.layers.length);
}

export function validateParts11(value:unknown,doc:FreeDoc):asserts value is Part11[]{
  const bad=()=>Error('Los componentes del documento contienen datos incompatibles.');
  const plain=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&
    Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  if(!Array.isArray(value)||!value.length||value.length>maxParts)throw bad();
  const seen=new Set<unknown>(),pages=new Map(doc.pages.map(p=>[p.id,new Map(p.layers.map(l=>[l.id,l]))]));
  for(const p of value){
    if(!plain(p,['id','name','copies'])||typeof p.id!=='string'||!/^[a-zA-Z0-9-]{1,96}$/.test(p.id)||seen.has(p.id)||
      typeof p.name!=='string'||!p.name.trim()||p.name.length>120||/[\r\n\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(p.name)||
      !Array.isArray(p.copies)||!p.copies.length||p.copies.length>maxCopies)throw bad();
    seen.add(p.id);
    let kinds:string|undefined;
    for(const c of p.copies){
      if(!plain(c,['page','layers'])||!Array.isArray(c.layers)||!c.layers.length||c.layers.length>13)throw bad();
      const layers=pages.get(c.page as string),list=c.layers.map(id=>layers?.get(id as string));
      if(list.some(l=>!l)||c.layers.some(id=>seen.has(id)))throw bad();
      c.layers.forEach(id=>seen.add(id));
      const own=list.map(l=>l!.kind).join();
      if((kinds??=own)!==own)throw bad();
    }
  }
}
/** Una copia deja de serlo si pierde una capa. El resto del componente se conserva. */
export function pruneParts11(parts:readonly Part11[]|undefined,doc:FreeDoc):Part11[]|undefined{
  if(!parts)return undefined;
  const pages=new Map(doc.pages.map(p=>[p.id,new Set(p.layers.map(l=>l.id))]));
  const kept=parts.map(p=>({...p,copies:p.copies.filter(c=>c.layers.every(id=>pages.get(c.page)?.has(id)))})).filter(p=>p.copies.length);
  return kept.length?kept:undefined;
}
export function createPart11(parts:readonly Part11[]|undefined,repeat:Repeat11,name:string):Part11[]{
  if((parts?.length??0)>=maxParts)throw Error('El documento admite 40 componentes.');
  if(!name.trim())throw Error('Escribe un nombre para el componente.');
  return [...parts??[],{id:crypto.randomUUID(),name:name.trim(),copies:repeat.copies}];
}

const find=(doc:FreeDoc,c:Copy11Part)=>{
  const page=doc.pages.find(p=>p.id===c.page);
  return c.layers.map(id=>page?.layers.find(l=>l.id===id)).filter(l=>l!==undefined);
};
/** Copias cuyo aspecto ya no coincide con la primera de la lista. */
export function drift11(doc:FreeDoc,part:Part11,from=0):number[]{
  const base=signature(find(doc,part.copies[from]!));
  return part.copies.flatMap((c,i)=>i!==from&&signature(find(doc,c))!==base?[i]:[]);
}
export function syncPart11(doc:FreeDoc,part:Part11,from:number){
  const source=find(doc,part.copies[from]!),names=new Map(doc.pages.map(p=>[p.id,p.name]));
  const changed=new Map<string,FreeLayer>(),details:string[]=[],skipped:string[]=[];
  for(const i of drift11(doc,part,from)){
    const copy=part.copies[i]!,list=find(doc,copy),origin=list[0]!,label=names.get(copy.page)+' · '+origin.name;
    if(list.some(l=>!editable(l))){skipped.push(label+' está protegida u oculta.');continue;}
    const next=list.map((l,n)=>{
      const s=source[n]!,own:FreeLayer={...l,x:origin.x+s.x-source[0]!.x,y:origin.y+s.y-source[0]!.y,w:s.w,h:s.h};
      for(const key of look){if(s[key]===undefined)delete own[key];else Object.assign(own,{[key]:structuredClone(s[key])});}
      return own;
    });
    if(next.some(l=>l.x<0||l.y<0||l.x+l.w>doc.w||l.y+l.h>doc.h)){skipped.push(label+' no tiene espacio para el nuevo tamaño.');continue;}
    next.forEach(l=>changed.set(l.id,l));details.push('Actualizar '+label+'.');
  }
  if(!changed.size)throw Error(skipped[0]??'Todas las copias coinciden.');
  return {doc:{...doc,pages:doc.pages.map(p=>({...p,layers:p.layers.map(l=>changed.get(l.id)??l)}))},details:[...details,...skipped]};
}
/** Copia nueva con el contenido de la primera. */
export function placePart11(doc:FreeDoc,part:Part11,pageId:string){
  const list=find(doc,part.copies[0]!),page=doc.pages.find(p=>p.id===pageId);
  if(!page||!list.length)throw Error('Elige una pantalla para la copia.');
  if(page.layers.length+list.length>120)throw Error('La pantalla no tiene sitio para más capas.');
  if(part.copies.length>=maxCopies)throw Error('El componente ya tiene 60 copias.');
  const x=Math.min(...list.map(l=>l.x)),y=Math.min(...list.map(l=>l.y));
  const h=Math.max(...list.map(l=>l.y+l.h))-y;
  const end=Math.max(16,...page.layers.filter(l=>!l.hidden).map(l=>l.y+l.h+16));
  const top=Math.min(end,doc.h-h);
  const added=list.map(l=>({...structuredClone(l),id:crypto.randomUUID(),x:l.x,y:l.y-y+top}));
  const next={...doc,pages:doc.pages.map(p=>p===page?{...p,layers:[...p.layers,...added]}:p)};
  return {doc:next,part:{...part,copies:[...part.copies,{page:pageId,layers:added.map(l=>l.id)}]},pick:added[0]!.id,x};
}
