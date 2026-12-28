import type {BrandKit,ProtoElement} from '../../contracts/src/lienzo-prototype.ts';
import {computeWcagContrastRatio as contrast} from '../../contracts/src/visual-studio.ts';
import {identity,type Copy11} from './lienzo-11-copy.ts';
import {materialize,validateMap} from './lienzo-11-design.ts';
import {exampleOf} from './lienzo-11-example.ts';
import {flowEffects,resolveFlow} from './lienzo-11-flow.ts';
import {parseFree,type FreeDoc,type FreeLayer,type FreePage} from './lienzo-11-free.ts';

// Source keys are local to a screen. Keep references even when the user removes
// a linked layer so a later style change cannot silently resurrect it.
export type BrumaOrigin={data:Copy11;pages:Record<string,string>;layers:Record<string,string>};
type Layer=FreeLayer&{font?:string;secret?:boolean};
type Assets=Record<string,string>;
type Result={doc:FreeDoc;origin:BrumaOrigin};

function ink(bg:string,preferred:string){
  if(contrast(bg,preferred).aaNormal)return preferred;
  return contrast(bg,'#000000').ratio>contrast(bg,'#ffffff').ratio?'#000000':'#ffffff';
}
const sameColor=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
const isField=(e:ProtoElement)=>['password','input','email'].includes(e.kind);
const baseSize=(e:ProtoElement)=>e.kind==='heading'?32:e.id==='detalle'?15:16;
const baseFill=(e:ProtoElement,primary:string)=>e.kind==='button'?primary:isField(e)?'#ffffff':'transparent';
const labels={heading:'Título',text:'Texto',button:'Botón',email:'Correo',input:'Campo',password:'Contraseña',
  image:'Imagen',shape:'Forma',card:'Tarjeta'};
// Reserve enough room for actual line breaks. In a browser the family used by
// the current editor matters, particularly for monospaced and fallback fonts.
function textHeight(layer:Layer){
  const ctx=typeof document==='undefined'?null:document.createElement('canvas').getContext('2d');
  if(ctx)ctx.font=layer.size+'px "'+layer.font+'", "Segoe UI", sans-serif';
  const width=(s:string)=>ctx?ctx.measureText(s).width:s.length*layer.size*.53;
  let count=0;
  for(const paragraph of layer.text.split(/\r?\n/)){
    let line='';
    count++;
    for(const word of paragraph.split(/\s+/)){
      const candidate=line?line+' '+word:word;
      if(width(candidate)<=layer.w-4){line=candidate;continue;}
      if(line)count++;
      line='';
      for(const c of word){
        if(width(line+c)>layer.w-4){count++;line='';}
        line+=c;
      }
    }
  }
  return Math.ceil(count*layer.size*1.2)+8;
}
function project(data:Copy11,brand:BrandKit,assets:Assets,prior?:BrumaOrigin,current?:FreeDoc):Result{
  const source=resolveFlow(data.flow,data.prototype);
  const kit=materialize(brand,data.design);
  const names=exampleOf(data.prototype).art;
  const pages:Record<string,string>={},layers:Record<string,string>={};
  const used=new Set([...Object.values(prior?.pages??{}),...Object.values(prior?.layers??{}),
    ...current?.pages.flatMap(p=>[p.id,...p.layers.map(l=>l.id)])??[]]);
  function reserve(key:string){
    const base=key.replace(/[^a-zA-Z0-9-]/g,'-').slice(0,80);
    let id=base;
    for(let n=2;used.has(id);n++)id=base+'-'+n;
    used.add(id);
    return id;
  }
  for(const screen of source.screens)pages[screen.id]=prior?.pages[screen.id]??reserve('bruma-'+screen.id);
  const doc:FreeDoc={schema:'lienzo-free/1',name:source.name,w:390,h:780,start:pages[source.startId]!,pages:[]};
  for(const screen of source.screens){
    const id=pages[screen.id]!;
    const page:FreePage={id,name:screen.name,bg:kit.background,layers:[]};
    doc.pages.push(page);
    const common={x:24,w:342,y:20,h:36,fill:'transparent',color:kit.ink,size:16,radius:0,
      align:'left' as const,locked:false,hidden:false,font:kit.font};
    const art=(suffix:string,props:Pick<Layer,'name'|'text'|'kind'>&Partial<Layer>)=>{
      const token='bruma-deco-'+id+'-'+suffix;
      const layer:Layer={...common,...props,id:token};
      page.layers.push(layer);
    };
    const logo=kit.logoPath&&assets[kit.logoPath];
    if(logo)art('logo',{name:names.logo,kind:'image',text:kit.name,w:36,src:logo});
    else art('logo',{name:names.mark,kind:'ellipse',text:'',w:24,h:24,y:26,fill:kit.accent});
    art('brand',{name:names.brand,kind:'heading',text:kit.name,x:70,w:290,font:kit.headingFont,
      size:24,color:ink(kit.background,kit.primary)});
    const photo=assets['recursos/lago.webp'];
    const lead=screen.kind==='login'&&photo;
    if(lead)art('cover',{kind:'image',name:names.cover,text:names.photo,
      y:78,h:200,radius:18,src:lead});
    const first=lead?300:78;
    let y=first;
    const standard=screen.id==='viajes'&&screen.elements.every(e=>['saludo','detalle','lago','volver','reserva'].includes(e.id));
    const effects=data.flow&&screen.id==='viajes';
    for(const el of screen.elements){
      const key=identity(screen.id,el.id);
      const linked=prior?.layers[key]??reserve('bruma-layer-'+screen.id+'-'+el.id);
      layers[key]=linked;
      const kind=el.kind==='password'?'input':el.kind==='shape'?'rect':el.kind;
      const fill=el.fill??baseFill(el,kit.primary);
      const size=Math.round(el.fontSize??baseSize(el));
      const lines=Math.max(1,Math.ceil(el.text.length*size*.51/342));
      const h=kind==='image'?210:isField(el)||kind==='button'?54:
        Math.max(kind==='heading'?54:effects&&el.id==='detalle'?106:58,Math.ceil(1.24*size*lines)+8);
      const src=el.imagePath&&assets[el.imagePath];
      const layer:Layer={...common,kind,id:linked,name:labels[el.kind]+' · '+el.id,text:el.text,y,h,size,fill,
        radius:kind==='heading'||kind==='text'?0:kit.radius,
        font:kind==='heading'?kit.headingFont:kit.font,
        color:ink(fill==='transparent'?kit.background:fill,kind==='button'?'#ffffff':kit.ink),
        align:kind==='button'?'center':'left',locked:data.locks.includes(key),
        ...(isField(el)?{required:!!el.required}:{}),...(el.kind==='password'?{secret:true}:{}),
        ...(src?{src}:{}),...(el.targetId?{target:pages[el.targetId]}:{})};
      if(standard){
        // Keep a clear column for the long list. Reserve the second action slot
        // from the beginning so adding the detail does not displace existing nodes.
        if(el.id==='lago')Object.assign(layer,{y:136,h:140});
        else if(el.id==='saludo')Object.assign(layer,{y:75,h:54});
        else if(el.id==='volver')Object.assign(layer,{x:24,y:704,w:165,h:52});
        else if(el.id==='reserva')Object.assign(layer,{x:201,y:704,w:165,h:52});
        else if(el.id==='detalle')Object.assign(layer,{y:292,h:Math.max(112,textHeight(layer))});
        if(el.id==='detalle'&&layer.h>404)throw Error('La lista de Mis viajes no cabe. Reduce el tamaño del texto o prueba una lista más corta.');
      }
      page.layers.push(layer);
      if(!standard)y+=h+(kind==='heading'?4:18);
    }
    if(y+24>2560)throw Error('Reduce el contenido de «'+page.name+'» para que quepa en 2560 px de alto.');
    doc.h=Math.max(doc.h,y+24);
  }
  return {doc,origin:{data:structuredClone(data),pages,layers}};
}

export function fromBruma(data:Copy11,brand:BrandKit,assets:Assets):Result{
  return project(data,brand,assets);
}

function effects(data:Copy11){
  return new Map(flowEffects(data.flow,data.prototype).map(e=>[identity(e.page,e.id),JSON.stringify(e.value)]));
}

// Copy11 only represents a subset of a free layer. Keep the original template
// and its rules when manual routing leaves that subset.
export function syncToBruma(doc:FreeDoc,origin:BrumaOrigin,brand?:BrandKit):Copy11{
  const data=structuredClone(origin.data);
  const bound=effects(data);
  const locks=new Set(data.locks);
  const pages=new Map(Object.entries(origin.pages).map(([k,v])=>[v,k]));
  const primary=data.design?.[data.design.mode].primary??brand?.primary??'#21594C';
  const routes:{element:ProtoElement;previous:string}[]=[];
  for(const screen of data.prototype.screens){
    const page=doc.pages.find(item=>item.id===origin.pages[screen.id]);
    if(!page)continue;
    for(const el of screen.elements){
      const key=identity(screen.id,el.id);
      const layer=page.layers.find(l=>l.id===origin.layers[key]);
      if(!layer)continue;
      if(layer.locked)locks.add(key);else locks.delete(key);
      if(!bound.has(key)&&layer.text.trim()&&layer.text!==el.text)el.text=layer.text;
      if(el.kind!=='image'){
        if(layer.size>=12&&layer.size<=120&&layer.size!==Math.round(el.fontSize??baseSize(el)))el.fontSize=layer.size;
        if(layer.fill==='transparent')delete el.fill;
        else if(!sameColor(layer.fill,el.fill??baseFill(el,primary)))el.fill=layer.fill;
      }
      if(el.targetId&&layer.target&&!bound.has(key)){
        const target=pages.get(layer.target);
        if(target&&target!==screen.id&&target!==el.targetId){
          routes.push({element:el,previous:el.targetId});
          el.targetId=target;
        }
      }
    }
  }
  if(routes.length){
    try{validateMap(data.prototype);resolveFlow(data.flow,data.prototype);}
    catch{for(const {element,previous} of routes)element.targetId=previous;}
  }
  data.locks=[...locks];
  return data;
}

// Merge only the properties that changed in the Bruma projection. Literal layer
// positions, stacking order, hidden state and independent user layers belong to doc.
export function updateBruma(doc:FreeDoc,origin:BrumaOrigin,next:Copy11,brand:BrandKit,assets:Assets):Result{
  const before=project(origin.data,brand,assets,origin).doc;
  const after=project(next,brand,assets,origin,doc);
  const oldEffects=effects(origin.data),newEffects=effects(next);
  const keys=new Map(Object.entries(after.origin.layers).map(([key,id])=>[id,key]));
  const pages=doc.pages.map(p=>({...p,layers:[...p.layers]}));
  const ids=new Set(pages.flatMap(p=>[p.id,...p.layers.map(l=>l.id)]));
  function addId(id:string){
    if(ids.has(id))throw Error('Hay un identificador duplicado. Revisa la copia antes de incorporar la pantalla.');
    ids.add(id);
  }
  for(const incoming of after.doc.pages){
    const base=before.pages.find(p=>p.id===incoming.id);
    const page=pages.find(p=>p.id===incoming.id);
    if(!base){
      addId(incoming.id);
      for(const l of incoming.layers)addId(l.id);
      pages.push(incoming);
      continue;
    }
    if(!page)continue;
    if(!sameColor(base.bg,incoming.bg)&&sameColor(page.bg,base.bg))page.bg=incoming.bg;
    for(const item of incoming.layers as Layer[]){
      const old:Layer|undefined=base.layers.find(l=>l.id===item.id);
      if(!old){
        addId(item.id);
        const occupied=page.layers.filter(l=>!l.hidden);
        const y=[item.y,...occupied.map(l=>l.y+l.h+12).sort((a,b)=>a-b),0].find(top=>
          top+item.h<=doc.h&&!occupied.some(l=>l.x<item.x+item.w&&item.x<l.x+l.w&&top<l.y+l.h&&l.y<top+item.h));
        if(y===undefined)throw Error('Deja espacio para «'+item.name+'» en «'+page.name+'».');
        page.layers.push({...item,y});
        continue;
      }
      const index=page.layers.findIndex(l=>l.id===item.id);
      const layer:Layer|undefined=page.layers[index];
      // Never bring back a removed layer or overwrite an unrelated piece.
      if(!layer)continue;
      if(layer.kind!==old.kind||item.kind!==old.kind)throw Error('Cambió el tipo de la capa vinculada «'+layer.name+'».');
      const key=keys.get(item.id);
      const ruleChanged=key!==undefined&&oldEffects.get(key)!==newEffects.get(key);
      const merged={...layer};
      let changed=ruleChanged;
      const assign=<K extends 'text'|'target'|'fill'|'color'|'size'|'font'|'radius'>(property:K)=>{
        const previous=old[property],replacement=item[property],local=layer[property];
        if(previous===replacement||local===replacement)return;
        if(local!==previous){
          if(property==='text'||property==='target')
            throw Error('Hay un cambio local en «'+layer.name+'» de «'+page.name+'». Revisa el vínculo antes de aplicar.');
          return;
        }
        merged[property]=replacement;
        changed=true;
      };
      assign('text');assign('target');assign('fill');assign('color');assign('size');assign('font');assign('radius');
      if(key===identity('viajes','detalle')&&changed&&(next.flow||origin.data.flow)){
        const need=textHeight(merged);
        if(need>layer.h){
          if(merged.y+need>doc.h||page.layers.some(l=>l!==layer&&!l.hidden&&l.x<merged.x+merged.w&&
            l.x+l.w>merged.x&&l.y<merged.y+need&&l.y+l.h>merged.y+merged.h))
            throw Error('Falta espacio para la lista de Mis viajes. Deja '+need+' px de alto o reduce el texto.');
          merged.h=need;
        }else if(layer.h===old.h&&item.h<layer.h)merged.h=Math.max(item.h,need);
      }
      if(changed&&layer.locked)throw Error('Desbloquea «'+layer.name+'» en «'+page.name+'» antes de aplicar este cambio.');
      if(old.locked!==item.locked)merged.locked=item.locked;
      if(changed||merged.locked!==layer.locked)page.layers[index]=merged;
    }
  }
  const result={...doc,pages};
  parseFree(JSON.stringify(result));
  return {doc:result,origin:after.origin};
}
