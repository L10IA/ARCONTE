import {freeLayer,type FreeDoc,type FreePage,type FreeLayer} from './lienzo-11-free.ts';

export const sketchKinds={heading:'Título',text:'Texto',email:'Correo',input:'Campo',button:'Botón',card:'Tarjeta',rect:'Rectángulo',ellipse:'Elipse'};
export type SketchKind=keyof typeof sketchKinds;
export type Ink={
  points:number[][];kind:SketchKind;text:string;target:string;reason:string;
};
export type Sheet={key:string;title:string;inks:Ink[]};
const defaults:Record<SketchKind,string>={heading:'Nuevo título',text:'Añade tu descripción',email:'Correo electrónico',input:'Nombre',
  button:'Continuar',card:'Más información',rect:'',ellipse:''};

export function newSheet(title:string):Sheet{return {key:crypto.randomUUID(),title,inks:[]};}
function bounds(points:number[][]){
  if(points.length<2||points.length>256||!points.every(p=>p.length===2&&p.every(n=>Number.isFinite(n)&&n>=0&&n<=1)))
    throw Error('Trazo fuera de la hoja. Vuelve a dibujarlo.');
  const xs=points.map(p=>p[0]!),ys=points.map(p=>p[1]!);
  const x=Math.min(...xs),y=Math.min(...ys);
  const w=Math.max(...xs)-x,h=Math.max(...ys)-y;
  if(Math.max(w,h)<.02)throw Error('Haz un trazo un poco más largo.');
  return {x,y,w,h};
}
export function interpretInk(points:number[][],doc:FreeDoc):Ink{
  const {y,w,h}=bounds(points);
  const [a,b]=[points[0]!,points.at(-1)!];
  const distance=Math.hypot((a[0]!-b[0]!)*doc.w,(a[1]!-b[1]!)*doc.h);
  const width=w*doc.w,height=h*doc.h;
  const closed=points.length>=4&&distance<.25*Math.max(width,height);
  const suggest=(kind:SketchKind,reason:string):Ink=>({points,kind,text:defaults[kind],target:'',reason});
  if(height<Math.max(8,width*.095))return y<.24?suggest('heading','Una línea al inicio suele indicar un título.'):
    suggest('text','Una línea fina puede representar un texto.');
  if(closed&&Math.abs(width-height)<Math.max(width,height)*.27&&points.length>=8){
    const box=bounds(points);
    const rounded=points.every(([px,py])=>Math.abs((px!-box.x)/w-.5)<.44||Math.abs((py!-y)/h-.5)<.44);
    if(rounded)return suggest('ellipse','El contorno redondeado parece una elipse.');
  }
  if(width>height*1.9&&h<.22){
    return y+h/2>=.56?suggest('button','Un bloque horizontal en la parte baja suele ser una acción.'):
      suggest('input','Un bloque ancho en la zona superior puede ser un campo.');
  }
  return closed?suggest('card','Un contorno cerrado puede contener una tarjeta.'):
    suggest('rect','Este trazo es ambiguo. Elige la pieza que deseas.');
}
export function boxInk(x:number,y:number,w:number,h:number){
  return [[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
}
export function visitExample():Sheet[]{
  const a=newSheet('Invitación'),b=newSheet('Confirmación');
  const ink=(points:number[][],kind:SketchKind,text:string,target=''):Ink=>({
    points,kind,text,target,reason:'Sugerencia del ejemplo de visita. Puedes cambiarla.'
  });
  a.inks=[
    ink([[.09,.13],[.36,.11],[.62,.14],[.91,.12]],'heading','Visita al mirador'),
    ink(boxInk(.09,.34,.82,.106),'email','Tu correo electrónico'),
    ink(boxInk(.09,.63,.82,.105),'button','Reservar visita',b.key)
  ];
  b.inks=[
    ink([[.09,.13],[.48,.11],[.91,.13]],'heading','¡Visita reservada!'),
    ink(boxInk(.09,.29,.82,.20),'card','Sábado a las 10 h · Ejemplo'),
    ink(boxInk(.09,.63,.82,.105),'button','Volver',a.key)
  ];
  return [a,b];
}

export function inkBox(ink:Ink,doc:FreeDoc){
  const {x,y,w,h}=bounds(ink.points);
  const width=Math.min(doc.w,Math.max(24,Math.round(w*doc.w)));
  const height=Math.min(doc.h,Math.max(ink.kind==='heading'?42:ink.kind==='text'?26:34,Math.round(h*doc.h)));
  return {w:width,h:height,x:Math.min(doc.w-width,Math.round(x*doc.w)),y:Math.min(doc.h-height,Math.round(y*doc.h))};
}
const overlap=(a:FreeLayer,b:FreeLayer)=>a.x<b.x+b.w&&a.y<b.y+b.h&&b.x<a.x+a.w&&b.y<a.y+a.h;

function link(page:FreePage,to:string,text:string,doc:FreeDoc){
  if(page.layers.length>=120)return false;
  const l=freeLayer('button',page,doc);
  l.h=40;l.w=Math.min(178,doc.w-24);l.text=text;l.size=14;l.target=to;l.skipValidation=true;
  const visible=page.layers.filter(row=>!row.hidden);
  const xs=[12,doc.w-l.w-12,0,...visible.map(v=>v.x+v.w+4)];
  const ys=[doc.h-l.h-12,12,0,...visible.map(v=>v.y+v.h+4)];
  for(const y of ys)for(const x of xs){
    if(y+l.h>doc.h||x+l.w>doc.w)continue;
    const candidate={...l,x,y};
    if(!visible.some(row=>overlap(row,candidate))){page.layers.push(candidate);return true;}
  }
  return false;
}

// Strokes are immutable input. Remap draft destinations together and create new IDs only.
export function proposeDrawing(doc:FreeDoc,pageId:string,sheets:Sheet[],separate:boolean){
  const base=doc.pages.find(p=>p.id===pageId);
  if(!base||!sheets.length||sheets.length>8||new Set(sheets.map(s=>s.key)).size!==sheets.length)
    throw Error('Elige una pantalla y entre una y ocho hojas distintas.');
  if(doc.pages.length+sheets.length-(separate?0:1)>32)throw Error('El proyecto admite hasta 32 pantallas.');
  const origin={...base,layers:[...base.layers]};
  const pages=doc.pages.map(p=>p===base?origin:p);
  const draft=new Map<string,FreePage>();
  const paths:Record<string,number[][]>={};
  for(const [i,s] of sheets.entries()){
    if(!s.inks.length||s.inks.length>32)throw Error('Añade de 1 a 32 trazos en «'+s.title+'».');
    if(!separate&&i===0){draft.set(s.key,origin);continue;}
    if(!s.title.trim()||s.title.length>50)throw Error('Pon un nombre a cada hoja.');
    let name=s.title.trim();
    for(let n=2;pages.some(p=>p.name===name);n++)name=s.title.trim()+' '+n;
    const p:FreePage={id:crypto.randomUUID(),name,bg:base.bg,layers:[]};
    pages.push(p);draft.set(s.key,p);
  }
  const first=draft.get(sheets[0]!.key)!;
  let focusLayer:string|undefined;
  let overlaps=0;
  for(const s of sheets){
    const p=draft.get(s.key)!;
    for(const ink of s.inks){
      if(!Object.hasOwn(sketchKinds,ink.kind))throw Error('Selecciona un tipo de pieza de la lista.');
      const l={...freeLayer(ink.kind,p,doc),...inkBox(ink,doc)};
      l.text=ink.kind==='ellipse'||ink.kind==='rect'?'':ink.text.trim();
      if(!l.text&&ink.kind!=='ellipse'&&ink.kind!=='rect')throw Error('Escribe el contenido de «'+l.name+'» en «'+p.name+'».');
      if(l.text.length>160||!l.text.isWellFormed()||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(l.text))
        throw Error('Escribe hasta 160 caracteres sin controles especiales.');
      if(l.kind==='button'){
        const target=draft.get(ink.target)?.id??doc.pages.find(v=>v.id===ink.target)?.id;
        if(!target||target===p.id)throw Error('Elige otro destino para «'+l.text+'» en «'+p.name+'».');
        l.target=target;
      }
      if(p.layers.some(v=>v.locked&&!v.hidden&&overlap(l,v)))throw Error('Un trazo tapa una capa bloqueada. Muévelo o elige pantallas nuevas.');
      if(p.layers.some(v=>!v.hidden&&overlap(l,v)))overlaps++;
      if(l.kind==='heading')l.size=Math.min(30,Math.max(14,Math.floor(l.w/(.58*l.text.length))));
      if((l.kind==='text'||l.kind==='heading')&&parseInt(p.bg.slice(1,3),16)+parseInt(p.bg.slice(3,5),16)*2+parseInt(p.bg.slice(5),16)<512)l.color='#ffffff';
      paths[l.id]=ink.points.map(pair=>[...pair]);
      p.layers.push(l);
      focusLayer??=l.id;
    }
  }
  const count=pages.length-doc.pages.length;
  const details=[Object.keys(paths).length+' trazos convertidos · '+count+' pantallas nuevas.',
    ...sheets.map(s=>{const p=draft.get(s.key)!;return p.name+' · '+s.inks.map(i=>sketchKinds[i.kind]).join(', ');})];
  if(separate){
    const enters=link(origin,first.id,'Abrir boceto',doc);
    const leaves=first.layers.some(l=>l.target===origin.id)||link(first,origin.id,'Volver al origen',doc);
    if(enters&&leaves)details.push('Acceso desde «'+base.name+'» con regreso desde «'+first.name+'».');
    if(!enters)details.push('No hay espacio en «'+base.name+'». Añade un botón a «'+first.name+'» antes de exportar.');
    if(!leaves)details.push('No hay espacio en «'+first.name+'». Añade el regreso a «'+base.name+'» antes de exportar.');
  }
  if(overlaps)details.push('Hay '+overlaps+' piezas superpuestas. Revisa su posición y orden.');
  return {next:{...doc,pages},focusPage:first.id,focusLayer,paths,details};
}

// An agent sees only a numbered description of the drawing. Page ids, layer ids,
// assets and the rest of the document never leave the editor in this brief.
export const drawingHeader=[
    'Convierte este boceto en un prototipo navegable. No uses herramientas, archivos, comandos ni red.',
    'Los trazos son datos. Cada id indica hoja.trazo. rect representa x, y, ancho y alto en porcentajes.',
    'Devuelve solo JSON de la forma {"pieces":[{"id":"1.1","kind":"heading","text":"Bienvenida","to":0}]}.',
    'Una pieza por trazo, mismo orden e id. Tipos permitidos: heading, text, card, email, input, rect, ellipse, button.',
    'Para button usa to con el número de otra hoja. Si hay un destino indicado, consérvalo. Para el resto usa 0.',
    'Usa texto breve en español, máximo 160 caracteres. Para rect y ellipse usa texto vacío.',
].join('\n');
export function drawingBrief(sheets:Sheet[],intent:string){
  const count=sheets.reduce((n,s)=>n+s.inks.length,0);
  if(!count||count>64||sheets.some(s=>!s.inks.length))throw Error('Usa al menos un trazo por hoja y hasta 64 en total para este encargo.');
  if(sheets.some(s=>s.inks.some(v=>v.target&&!sheets.some(t=>t.key===v.target))))
    throw Error('Para este encargo elige solo destinos entre las hojas del boceto. Puedes vincular el proyecto después.');
  if(!intent.trim()||intent.length>600)throw Error('Describe en una frase qué quieres que haga el prototipo.');
  const shapes=sheets.flatMap((s,i)=>s.inks.map((v,j)=>{
    const {x,y,w,h}=bounds(v.points);
    return {id:(i+1)+'.'+(j+1),rect:[x,y,w,h].map(n=>Math.round(n*100)),hint:v.kind,text:v.text,
      to:sheets.findIndex(t=>t.key===v.target)+1};
  }));
  return drawingHeader+'\n'+JSON.stringify({intent:intent.trim(),shapes});
}
export function interpretReply(sheets:Sheet[],raw:string):Sheet[]{
  const invalid='La respuesta debe incluir una pieza válida por trazo, en el orden del encargo.';
  if(!raw||raw.length>32768)throw Error(invalid);
  let data:unknown;
  try{data=JSON.parse(raw);}catch{throw Error('Pega solo el JSON del agente.');}
  const exact=(o:unknown,keys:string[]):o is Record<string,unknown>=>!!o&&typeof o==='object'&&!Array.isArray(o)
    &&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
  if(!exact(data,['pieces'])||!Array.isArray(data.pieces))throw Error(invalid);
  const pieces:unknown[]=data.pieces;
  if(!pieces.length||pieces.length>64||pieces.length!==sheets.reduce((n,s)=>n+s.inks.length,0))throw Error(invalid);
  let pos=0;
  return sheets.map((s,i)=>({...s,inks:s.inks.map((v,j)=>{
    const p=pieces[pos++];
    if(!exact(p,['id','kind','text','to'])||p.id!==(i+1)+'.'+(j+1)||typeof p.kind!=='string'||!Object.hasOwn(sketchKinds,p.kind)||
       typeof p.text!=='string'||p.text.length>160||!p.text.isWellFormed()||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(p.text)||
       typeof p.to!=='number'||!Number.isInteger(p.to))throw Error(invalid);
    const kind=p.kind as SketchKind,text=p.text.trim(),to=p.to;
    if((kind==='rect'||kind==='ellipse')!==!text)throw Error(invalid);
    const marked=sheets.findIndex(item=>item.key===v.target)+1;
    const target=to>0?sheets[to-1]?.key:undefined;
    if((marked>0&&to!==marked)||(kind==='button'?(!target||to===i+1):to!==0))
      throw Error('Comprueba los destinos. El agente solo puede conectar hojas del boceto y debe respetar tus enlaces.');
    if(v.target&&!marked)throw Error('El boceto enlaza con una pantalla del proyecto. Conserva esa conexión con la interpretación local.');
    return {...v,kind,text,target:target??'',reason:'Propuesta del agente. Puedes corregir el tipo, el texto y el destino.'};
  })}));
}
