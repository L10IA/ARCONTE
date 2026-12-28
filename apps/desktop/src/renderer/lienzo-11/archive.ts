import type { BrandKit,Prototype } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import {packReact11,packLienzo11,unpackLienzo11,validateFolder11} from '../../../../../packages/core/src/lienzo-11-package.ts';
import {fingerprint11,parseCopy,serializeCopy,type Copy11} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import {exportLibrary} from '../../../../../packages/core/src/lienzo-11-variables.ts';
import {resolveFlow} from '../../../../../packages/core/src/lienzo-11-flow.ts';
import {reactFiles} from './react-export.ts';
import {materialize,variables} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {prototypeCode,prototypeStyles} from '../prototype-code.ts';

const utf=new TextEncoder();
const read=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export type Attachments=Record<string,Uint8Array>;
type Input={template:Prototype;brand:BrandKit;assets:Record<string,string>};
type Project={data:Copy11;extra:Attachments};
const reserved=['index.html','lienzo.json','estilos.css','recursos/marca.webp','recursos/lago.webp'];
const key='arconte.lienzo11.bruma.checkpoint.1';
function contents(data:Copy11,{template,brand,assets}:Input):Attachments{
  const json=serializeCopy(data);
  parseCopy(json,template);
  const files:Attachments={
    'lienzo.json':utf.encode(json),
    'index.html':utf.encode(prototypeCode(resolveFlow(data.flow,data.prototype),materialize(brand,data.design),assets)),
    'estilos.css':utf.encode(prototypeStyles)
  };
  for(const slot of reserved.slice(3)){
    const image=assets[slot];
    if(!image)throw Error('Recupera la imagen original antes de guardar el ZIP.');
    files[slot]=Uint8Array.from(atob(image.slice(image.indexOf(',')+1)),s=>s.charCodeAt(0));
  }
  return files;
}
export async function saveZip(project:Project,input:Input){
  const files=contents(project.data,input);
  const bytes=await packLienzo11({...project.extra,...files});
  download(bytes,'Bruma-LIENZO.zip');
}
export async function exportDevelopment(data:Copy11,{brand,assets}:Pick<Input,'brand'|'assets'>,react:boolean){
  if(!react)return download(new TextEncoder().encode(data.library&&data.design?exportLibrary(data.design,data.library):variables(brand,data.design)),'Bruma-variables.json','application/json');
  const files=reactFiles(resolveFlow(data.flow,data.prototype),materialize(brand,data.design),assets);
  download(await packReact11(files),'Bruma-React.zip');
}
function download(bytes:Uint8Array<ArrayBuffer>,name:string,type='application/zip'){
  const a=document.createElement('a');
  const href=URL.createObjectURL(new Blob([bytes],{type}));
  a.href=href;
  a.download=name;
  document.body.append(a);
  try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(href),60000);}
}
async function folderFiles(files:File[]){
  const total=files.reduce((s,f)=>s+f.size,0);
  if(files.length>65||total>33*1024*1024)throw Error('La carpeta supera los límites del proyecto.');
  const folder:Attachments=Object.create(null);
  const root=files[0]?.webkitRelativePath.split('/')[0];
  for(const f of files){
    const [head,...tail]=f.webkitRelativePath.split('/');
    const path=tail.join('/');
    if(!root||head!==root||!path||Object.hasOwn(folder,path)||f.size>16*1024*1024)throw Error('Elige la carpeta que contiene manifiesto.json.');
    folder[path]=new Uint8Array(await f.arrayBuffer());
  }
  return validateFolder11(folder);
}
export async function readProject(files:File[],folder:boolean,input:Input):Promise<Project>{
  if(!folder&&(files.length!==1||files[0]!.size>33*1024*1024))throw Error('Elige un solo ZIP de hasta 33 MiB.');
  const parts=folder?await folderFiles(files):await unpackLienzo11(new Uint8Array(await files[0]!.arrayBuffer()));
  if(!parts['lienzo.json']||parts['lienzo.json'].length>1_000_000)throw Error('El documento editable no es válido.');
  const data=parseCopy(read(parts['lienzo.json']),input.template);
  // A valid checksum alone cannot authorize markup. Never insert supplied HTML, styles or pictures.
  const expected=contents(data,input);
  for(const slot of reserved){
    const bytes=expected[slot]!,given=parts[slot];
    if(!given||bytes.length!==given.length||!bytes.every((v,i)=>given[i]===v))
      throw Error('El contenido de '+slot+' difiere de la copia compatible. Conserva el original.');
  }
  const extra=Object.fromEntries(Object.entries(parts).filter(([path])=>!reserved.includes(path)));
  return {data,extra};
}

type Record11={text:string;digest:string;time:string};
async function readSlot(slot:string,template:Prototype){
  const raw=localStorage.getItem(slot);
  if(!raw||raw.length>1_200_000)return;
  try{
    const record:Record11=JSON.parse(raw);
    if(typeof record.text!=='string'||typeof record.time!=='string'||
      await fingerprint11(record.time+'\n'+record.text)!==record.digest)return;
    return {data:parseCopy(record.text,template),time:record.time};
  }catch{return;}
}
export async function recoverPoint(template:Prototype){
  const point=await readSlot(key,template)??await readSlot(key+'.previous',template);
  if(!point)throw Error('No hay un punto válido para esta copia de LIENZO en este navegador.');
  return point;
}
export async function storePoint(data:Copy11,template:Prototype){
  const text=serializeCopy(data);
  parseCopy(text,template);
  const time=new Date().toISOString();
  const digest=await fingerprint11(time+'\n'+text);
  const old=localStorage.getItem(key);
  if(old&&await readSlot(key,template)&&localStorage.getItem(key)===old)localStorage.setItem(key+'.previous',old);
  if(localStorage.getItem(key)!==old)throw Error('Otra pestaña cambió el punto. Vuelve a comprobarlo.');
  localStorage.setItem(key,JSON.stringify({text,digest,time}));
  if((await readSlot(key,template))?.time!==time)throw Error('No se pudo comprobar el punto local.');
}
export function clearPoints(){
  localStorage.removeItem(key+'.previous');
  localStorage.removeItem(key);
}
