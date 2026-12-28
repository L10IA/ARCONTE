import {contentLanguage,exampleTexts} from './lienzo-11-example.ts';
import {fxProblem11,pointsOK11,type Fx11,type Point11} from './lienzo-11-effects.ts';
import {entranceOK11,motionProblem11,type Entrance11,type Motion11} from './lienzo-11-motion.ts';

// Editable documents are data only. Keep unfinished compositions recoverable even
// when the navigation or content still needs work before publishing a preview.
export type FreeKind='heading'|'text'|'button'|'email'|'input'|'card'|'rect'|'ellipse'|'image'|'path';
export type FreeLayer={
  id:string;kind:FreeKind;name:string;text:string;x:number;y:number;w:number;h:number;
  fill:string;color:string;size:number;radius:number;align:'left'|'center'|'right';
  locked:boolean;hidden:boolean;target?:string;src?:string;required?:boolean;secret?:boolean;font?:string;skipValidation?:boolean;
  fx?:Fx11;motion?:Motion11;points?:Point11[];line?:number;closed?:boolean;smooth?:boolean;
};
/** Piezas sin texto propio. Su descripción, si existe, es el texto alternativo. */
export const wordless11=(kind:FreeKind)=>kind==='rect'||kind==='ellipse'||kind==='image'||kind==='path';
export type FreePage={id:string;name:string;bg:string;layers:FreeLayer[];enter?:Entrance11};
export type FreeDoc={schema:'lienzo-free/1';name:string;w:number;h:number;start:string;pages:FreePage[]};

const maxPages=32, maxLayers=120, maxImage=1024*1024, maxDocument=12*1024*1024;
function ensure(ok:unknown,message='Abre un proyecto de creación libre de LIENZO 1.1.'): asserts ok {
  if(!ok)throw Error(message);
}
function strict(value:unknown,keys:string[]):asserts value is Record<string,unknown>{
  ensure(value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype&&
    Object.keys(value).every(k=>keys.includes(k)));
}
const integer=(n:unknown,lo:number,hi:number):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>=lo&&n<=hi;
const color=(n:unknown)=>typeof n==='string'&&/^#[a-f0-9]{6}$/i.test(n);
const readable=(s:unknown,max=2000):s is string=>typeof s==='string'&&s.length<=max&&s.isWellFormed()&&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s);
const title=(s:unknown)=>readable(s,120)&&s.trim().length>0&&!/[\r\n\t]/.test(s);
function id(v:unknown,seen:Set<string>):asserts v is string {
  ensure(typeof v==='string'&&/^[A-Za-z0-9-]{1,96}$/.test(v)&&!(v in Object.prototype)&&!seen.has(v),
    'Hay identificadores incompatibles o repetidos.');
  seen.add(v);
}
function imageOK(src:unknown){
  if(typeof src!=='string'||src.length>4*Math.ceil(maxImage/3)+32)return false;
  const match=/^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(src);
  if(!match)return false;
  const data=match[2]!;
  if(data.length%4)return false;
  const bytes=atob(data);
  if(bytes.length>maxImage||btoa(bytes)!==data)return false;
  if(match[1]==='png')return bytes.startsWith('\x89PNG\r\n\x1a\n');
  if(match[1]==='jpeg')return bytes.startsWith('\xff\xd8\xff');
  return bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP';
}
function dimensions(w:unknown,h:unknown){
  ensure(integer(w,280,1920)&&integer(h,320,2560),'Usa un ancho de 280 a 1920 px y un alto de 320 a 2560 px.');
}

export function blankFree(w=390,h=780):FreeDoc{
  dimensions(w,h);
  const start=crypto.randomUUID();
  return {schema:'lienzo-free/1',name:'Mi prototipo',w,h,start,pages:[{id:start,name:exampleTexts(contentLanguage).blank,bg:'#ffffff',layers:[]}]};
}

const presets:Record<FreeKind,Pick<FreeLayer,'name'|'text'|'h'|'fill'|'size'|'radius'>>={
  heading:{name:'Título',text:'Te damos la bienvenida',h:84,fill:'transparent',size:30,radius:0},
  text:{name:'Texto',text:'Escribe aquí una breve descripción.',h:54,fill:'transparent',size:16,radius:0},
  button:{name:'Botón',text:'Continuar',h:50,fill:'#235245',size:16,radius:12},
  email:{name:'Correo',text:'Correo electrónico',h:76,fill:'#ffffff',size:16,radius:10},
  input:{name:'Campo',text:'Nombre',h:76,fill:'#ffffff',size:16,radius:10},
  card:{name:'Tarjeta',text:'Detalles de tu visita',h:104,fill:'#e6f1ed',size:18,radius:16},
  rect:{name:'Rectángulo',text:'',h:100,fill:'#c6e2da',size:16,radius:8},
  ellipse:{name:'Elipse',text:'',h:96,fill:'#f1bc75',size:16,radius:48},
  image:{name:'Imagen',text:'',h:168,fill:'#e9eff1',size:16,radius:14},
  path:{name:'Trazo',text:'',h:72,fill:'transparent',size:16,radius:0}
};

export function freeLayer(kind:FreeKind,page:FreePage,doc:FreeDoc):FreeLayer{
  ensure(Object.hasOwn(presets,kind));
  ensure(page.layers.length<maxLayers,'Esta pantalla ya tiene 120 capas. Crea otra pantalla o retira alguna capa.');
  const preset=presets[kind],h=preset.h;
  const pad=doc.w<360?16:24;
  const w=Math.min(doc.w-2*pad,kind==='ellipse'?96:kind==='rect'||kind==='path'?176:480);
  const visible=page.layers.filter(l=>!l.hidden);
  // First free space in reading order. If full, stagger the new item so it can be selected.
  const xs=[pad,...visible.map(l=>l.x+l.w+12)].sort((a,b)=>a-b);
  const ys=[pad,...visible.map(l=>l.y+l.h+16)].sort((a,b)=>a-b);
  let x=pad,y=pad+(visible.length*20)%(doc.h-h-2*pad+1);
  search:for(const top of ys){
    if(top+h>doc.h-pad)break;
    for(const left of xs){
      if(left+w>doc.w-pad)break;
      if(!visible.some(l=>left<l.x+l.w&&left+w>l.x&&top<l.y+l.h&&top+h>l.y)){
        x=left;y=top;break search;
      }
    }
  }
  let name=preset.name;
  for(let n=2;page.layers.some(l=>l.name===name);n++)name=preset.name+' '+n;
  return {id:crypto.randomUUID(),kind,...preset,name,x,y,w,color:kind==='button'?'#ffffff':'#142d32',
    align:kind==='button'?'center':'left',locked:false,hidden:false,...(kind==='email'||kind==='input'?{required:kind==='email'}:{}),
    ...(kind==='path'?{points:[[0,650],[250,100],[500,650],[750,100],[1000,650]] as Point11[],line:4,smooth:true}:{})};
}

const layerKeys=['id','kind','name','text','x','y','w','h','fill','color','size','radius','align','locked','hidden','target','src','required','font','secret','skipValidation','fx','motion','points','line','closed','smooth'];
export function parseFree(raw:string):FreeDoc{
  ensure(typeof raw==='string'&&raw.length<=maxDocument&&new TextEncoder().encode(raw).length<=maxDocument,
    'El proyecto supera el límite de 12 MiB. Reduce el tamaño de las imágenes.');
  let value:unknown;
  try{value=JSON.parse(raw);}catch{throw Error('El archivo JSON está incompleto o dañado.');}
  strict(value,['schema','name','w','h','start','pages']);
  ensure(value.schema==='lienzo-free/1'&&title(value.name)&&typeof value.start==='string');
  dimensions(value.w,value.h);
  const width=value.w as number,height=value.h as number;
  ensure(Array.isArray(value.pages)&&value.pages.length>0&&value.pages.length<=maxPages,
    'El proyecto debe tener entre 1 y 32 pantallas.');
  const seen=new Set<string>(),pages=new Set<string>(),links=new Set<string>();
  for(const page of value.pages){
    strict(page,['id','name','bg','layers','enter']);
    ensure(page.enter===undefined||entranceOK11(page.enter),'Revisa la entrada de la pantalla.');
    id(page.id,seen);pages.add(page.id);
    ensure(title(page.name)&&color(page.bg)&&Array.isArray(page.layers)&&page.layers.length<=maxLayers,
      'Revisa el nombre, el fondo y el límite de 120 capas por pantalla.');
    for(const layer of page.layers){
      strict(layer,layerKeys);
      id(layer.id,seen);
      ensure(typeof layer.kind==='string'&&Object.hasOwn(presets,layer.kind)&&title(layer.name)&&readable(layer.text),
        'Hay una capa con un tipo, un nombre o un texto incompatible.');
      ensure(integer(layer.w,12,width)&&integer(layer.h,12,height)&&integer(layer.x,0,width-layer.w)&&integer(layer.y,0,height-layer.h),
        'Revisa el tamaño y la posición de las capas. Deben caber en la pantalla.');
      ensure((color(layer.fill)||layer.fill==='transparent')&&color(layer.color)&&integer(layer.size,8,240)&&
        integer(layer.radius,0,2560)&&['left','center','right'].some(a=>a===layer.align)&&
        typeof layer.locked==='boolean'&&typeof layer.hidden==='boolean','Hay una capa con propiedades incompatibles.');
      if(layer.target!==undefined){
        ensure(layer.kind==='button'&&typeof layer.target==='string','Solo los botones pueden enlazar pantallas.');
        if(layer.target)links.add(layer.target);
      }
      if(layer.font!==undefined)ensure(typeof layer.font==='string'&&['Segoe UI','Georgia','Arial','Verdana','Trebuchet MS','Courier New'].includes(layer.font));
      if(layer.skipValidation!==undefined)ensure(layer.kind==='button'&&typeof layer.skipValidation==='boolean');
      if(layer.secret!==undefined)ensure(layer.kind==='input'&&typeof layer.secret==='boolean');
      if(layer.required!==undefined)ensure((layer.kind==='email'||layer.kind==='input')&&typeof layer.required==='boolean');
      if(layer.kind==='path')ensure(pointsOK11(layer.points)&&integer(layer.line,0,40)&&[layer.closed,layer.smooth].every(v=>v===undefined||typeof v==='boolean')&&
        (layer.line!==0||layer.closed===true&&layer.fill!=='transparent'),'Hay un trazo con puntos o grosor incompatibles.');
      else ensure([layer.points,layer.line,layer.closed,layer.smooth].every(v=>v===undefined));
      const trouble=(layer.fx===undefined?'':fxProblem11(layer.fx,layer.kind as FreeKind))||(layer.motion===undefined?'':motionProblem11(layer.motion));
      ensure(!trouble,trouble);
      if(layer.src!==undefined)ensure(layer.kind==='image'&&imageOK(layer.src),
        'Elige una imagen local PNG, JPEG o WebP de hasta 1 MiB.');
    }
  }
  ensure(pages.has(value.start),'La pantalla inicial ya no existe.');
  for(const target of links)ensure(pages.has(target),'Un enlace apunta fuera del proyecto.');
  return value as FreeDoc;
}

export function issuesFree(doc:FreeDoc):string[]{
  const issues:string[]=[];
  const ids=new Set(doc.pages.map(p=>p.id));
  const edges=new Map<string,string[]>(),back=new Map<string,string[]>();
  const begin=ids.has(doc.start);
  if(!begin)issues.push('Elige la pantalla de inicio.');
  for(const p of doc.pages){
    const visible=p.layers.filter(l=>!l.hidden);
    if(!visible.length)issues.push(p.name+' · Añade una capa visible.');
    const links:string[]=[];
    for(const l of visible){
      const label=p.name+' · '+l.name+' · ';
      if(l.kind==='image'){
        if(!l.src)issues.push(label+'Elige una imagen.');
        if(!l.text.trim())issues.push(label+'Escribe el texto alternativo.');
      }else if(!wordless11(l.kind)&&!l.text.trim())issues.push(label+'Escribe un texto.');
      if(l.kind!=='button')continue;
      if(!l.target||!ids.has(l.target)){issues.push(label+'Elige un destino.');continue;}
      links.push(l.target);
      const sources=back.get(l.target)??[];
      sources.push(p.id);back.set(l.target,sources);
    }
    edges.set(p.id,links);
  }
  if(begin){
    const walk=(graph:Map<string,string[]>)=>{
      const reached=new Set([doc.start]);
      for(const id of reached)for(const next of graph.get(id)??[])reached.add(next);
      return reached;
    };
    const reachable=walk(edges),returns=walk(back);
    for(const p of doc.pages){
      if(!reachable.has(p.id))issues.push(p.name+' · No hay un camino desde el inicio. Enlaza un botón a esta pantalla.');
      else if(!returns.has(p.id))issues.push(p.name+' · Añade un camino de vuelta al inicio.');
    }
  }
  return issues;
}

export function clonePage(doc:FreeDoc,pageId:string):FreeDoc{
  const source=doc.pages.find(p=>p.id===pageId);
  ensure(source,'Selecciona una pantalla para duplicarla.');
  ensure(doc.pages.length<maxPages,'El proyecto ya tiene 32 pantallas.');
  let name=[...source.name].slice(0,48).join('').trimEnd()+' · copia';
  for(let n=2;doc.pages.some(p=>p.name===name);n++)name=[...source.name].slice(0,48).join('').trimEnd()+' · copia '+n;
  const id=crypto.randomUUID();
  const copy={...source,id,name,layers:source.layers.map(l=>({...l,id:crypto.randomUUID(),
    ...(l.target===pageId?{target:id}:{})}))};
  return {...doc,pages:[...doc.pages,copy]};
}

export function removePage(doc:FreeDoc,pageId:string):FreeDoc{
  const page=doc.pages.find(p=>p.id===pageId);
  ensure(page,'Selecciona una pantalla para eliminarla.');
  ensure(doc.pages.length>1,'Conserva al menos una pantalla.');
  ensure(!page.layers.some(l=>l.locked),'Desbloquea las capas protegidas antes de eliminar la pantalla.');
  const pages=doc.pages.filter(p=>p.id!==pageId);
  for(const origin of pages){
    const link=origin.layers.find(l=>l.target===pageId);
    if(link)throw Error('Cambia el destino de «'+link.name+'» en «'+origin.name+'» antes de eliminar la pantalla.');
  }
  return {...doc,pages,start:pageId===doc.start?pages[0]!.id:doc.start};
}
