import {issuesFree,type FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {freeHTML,freeSVG} from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import {writeUnited,type StudioSource,type Work11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {reactProject11} from '../../../../../packages/core/src/lienzo-11-react.ts';
import {packLienzo11,packReact11} from '../../../../../packages/core/src/lienzo-11-package.ts';

const utf=new TextEncoder();
const MiB=1024*1024;
const ordinal=(index:number)=>String(index+1).padStart(2,'0');
export const formats={PNG:'image/png',JPEG:'image/jpeg',WebP:'image/webp',SVG:'image/svg+xml'};
export type Format=keyof typeof formats;
export type DeliveryTask={signal:AbortSignal;progress:(n:number)=>void};

export function illustration(doc:FreeDoc,id:string){
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(freeSVG(doc,id));
}

// Use the same passive SVG for the preview, individual images and the PDF.
// No DOM snapshot, external fonts, history, form values or embedded scripts.
export async function imageFile(doc:FreeDoc,id:string,format:Format,scale:number,signal:AbortSignal){
  signal.throwIfAborted();
  const type=formats[format];
  if(format==='SVG')return new Blob([freeSVG(doc,id)],{type});
  if(scale!==1&&scale!==2)throw Error('Elige una escala disponible.');
  const image=new Image();
  image.src=illustration(doc,id);
  try{await image.decode();}
  catch{throw Error('No se pudo dibujar la pantalla. Comprueba las imágenes del diseño.');}
  signal.throwIfAborted();
  const canvas=document.createElement('canvas');
  canvas.width=doc.w*scale;canvas.height=doc.h*scale;
  try{
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx)throw Error('Falta memoria para esta imagen. Usa la escala original.');
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await new Promise<Blob|null>(done=>canvas.toBlob(done,type,0.96));
    signal.throwIfAborted();
    if(!blob?.size||blob.type!==type)throw Error('Este navegador no pudo crear el formato elegido. Prueba con PNG a escala original.');
    return blob;
  }finally{canvas.width=canvas.height=0;}
}

// Fixed PDF 1.4 layout. Each page draws one browser-encoded RGB JPEG.
// All syntax is ASCII with numeric inputs. Byte lengths and xref offsets
// include the compressed image stream, so no user text enters the PDF syntax.
export async function pagePDF(doc:FreeDoc,task:DeliveryTask){
  const parts:BlobPart[]=[],offsets:number[]=[];
  const w=doc.w*0.75,h=doc.h*0.75;
  let cursor=0;
  function add(s:string|Blob){
    const bytes=typeof s==='string'?utf.encode(s):s;
    parts.push(bytes);cursor+=bytes instanceof Blob?bytes.size:bytes.byteLength;
  }
  function begin(){offsets.push(cursor);add(offsets.length+' 0 obj\n');}
  add('%PDF-1.4\n');add(new Blob([new Uint8Array([37,224,225,226,227,10])]));
  begin();add('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  const refs=doc.pages.map((_,i)=>(3+3*i)+' 0 R').join(' ');
  begin();add('<< /Type /Pages /Count '+doc.pages.length+' /Kids ['+refs+'] >>\nendobj\n');
  for(const [i,page] of doc.pages.entries()){
    task.signal.throwIfAborted();task.progress(i+1);
    const jpeg=await imageFile(doc,page.id,'JPEG',1,task.signal);
    if(cursor+jpeg.size>64*MiB)throw Error('El PDF supera 64 MiB. Reduce las imágenes o entrega pantallas sueltas.');
    const first=3+3*i;
    begin();add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+w+' '+h+'] /Resources << /XObject << /Screen '+
      (first+1)+' 0 R >> >> /Contents '+(first+2)+' 0 R >>\nendobj\n');
    begin();add('<< /Type /XObject /Subtype /Image /Width '+doc.w+' /Height '+doc.h+
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.size+' >>\nstream\n');
    add(jpeg);add('\nendstream\nendobj\n');
    const paint='q '+w+' 0 0 '+h+' 0 0 cm /Screen Do Q\n';
    begin();add('<< /Length '+paint.length+' >>\nstream\n'+paint+'endstream\nendobj\n');
  }
  const start=cursor;
  add('xref\n0 '+(offsets.length+1)+'\n0000000000 65535 f \n');
  for(const n of offsets)add(String(n).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Size '+(offsets.length+1)+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
  return new Blob(parts,{type:'application/pdf'});
}

export async function reactFile(doc:FreeDoc){
  return new Blob([await packReact11(reactProject11(doc,document.documentElement.lang||'es'),'document')],{type:'application/zip'});
}

export async function reviewFile(shot:Work11,source:StudioSource,editable:boolean,task:DeliveryTask){
  const {doc}=shot;
  const files:Record<string,Uint8Array>={};
  let size=0;
  function put(name:string,input:string|Uint8Array){
    const bytes=typeof input==='string'?utf.encode(input):input;
    size+=bytes.length;
    if(size>32*MiB||bytes.length>16*MiB)throw Error('El ZIP admite 16 MiB por archivo y 32 MiB en total. Reduce las imágenes o descarga el editable por separado.');
    files[name]=bytes;
  }
  const images=doc.pages.map((page,i)=>({name:page.name,image:'pantallas/'+ordinal(i)+'.png',start:page.id===doc.start}));
  put('index.html',freeHTML(doc));
  put('lienzo.json',JSON.stringify({schema:'lienzo-review/1',name:doc.name,width:doc.w,height:doc.h,
    editable,pages:images,warnings:issuesFree(doc)},null,2));
  put('LEEME.txt',[
    'LIENZO 1.1 · Paquete de revisión',
    'Abre index.html en tu navegador y usa solo datos ficticios. La interacción se simula localmente.',
    'En pantallas encontrarás una imagen por pantalla en orden de diseño. Las líneas pueden variar según las fuentes.',
    'lienzo.json describe las pantallas y los avisos de revisión. Las huellas de los archivos están en manifiesto.json.',
    editable?'Para editar, extrae Documento.lienzo.json y usa Abrir archivo en LIENZO 1.1. Puede contener capas ocultas y trazos.':
      'Este paquete de revisión omite el editable y las capas ocultas.'
  ].join('\n'));
  if(editable)put('Documento.lienzo.json',writeUnited(shot,source));
  for(const [i,page] of doc.pages.entries()){
    task.signal.throwIfAborted();task.progress(i+1);
    const png=await imageFile(doc,page.id,'PNG',1,task.signal);
    put(images[i]!.image,new Uint8Array(await png.arrayBuffer()));
  }
  task.signal.throwIfAborted();
  return new Blob([await packLienzo11(files)],{type:'application/zip'});
}
