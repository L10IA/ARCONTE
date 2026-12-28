import {Activity,useEffect,useState} from 'react';
import type {StudioPort11} from '../../packages/core/src/lienzo-11-direct.ts';
import {loadRecovery} from '../../apps/desktop/src/renderer/lienzo-11/recovery-studio.ts';
import {FreeStudio} from '../../apps/desktop/src/renderer/lienzo-11/free-studio.tsx';
import {createRoot} from 'react-dom/client';
import type {PrototypeStudio} from '../../packages/contracts/src/lienzo-prototype.ts';
import {Lienzo11Editor, type Lienzo11Session} from '../../apps/desktop/src/renderer/lienzo-11/editor.tsx';
import {prototypeCode} from '../../apps/desktop/src/renderer/prototype-code.ts';

declare const SAVED_STUDIO:PrototypeStudio;
const bruma=SAVED_STUDIO;
declare const ORIGINALS:Record<string,string>;

// Browser-only by default. The isolated 1.1 desktop host supplies a narrow port for the unified editor.
async function start(){
  const assets:Record<string,string>={};
  const missing=new Map<string,{hash:string;label:string}>();
  const problems=()=>Array.from(missing.values(),m=>m.label+' · Falta el original o cambió su contenido.');
  const fingerprint=async(bytes:ArrayBuffer)=>{
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  };
  for (const [name,hash,label] of [
    [bruma.brand.logoPath,bruma.brand.logoSha256,'Logotipo'],
    ...bruma.prototypes.flatMap(p=>p.screens.flatMap(s=>s.elements.filter(e=>e.kind==='image').map(e=>[e.imagePath,e.imageSha256,e.text])))
  ]){
    const data=name && ORIGINALS[name];
    if(name && hash && data && data.startsWith('data:image/webp;base64,')){
      const bytes=Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),c=>c.charCodeAt(0));
      if(await fingerprint(bytes.buffer)===hash) {
        assets[name]=data;
        continue;
      }
    }
    if(!name||!hash)throw Error('Referencia incompleta');
    missing.set(name,{hash,label:label??'Imagen'});
  }
  const session:Lienzo11Session={
    brumaPractice:true,studio:bruma,prototypeId:'refugios',assets,issues:problems(),
    recover:async(file)=>{
      if(!file.size||file.size>8*1024*1024)return;
      const bytes=await file.arrayBuffer();
      const hash=await fingerprint(bytes);
      const match=Array.from(missing.entries()).find(([,ref])=>ref.hash===hash);
      if(!match)return;
      const [name]=match;
      const data=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result));
        reader.onerror=reader.onabort=()=>reject(new Error('Lectura incompleta.'));
        reader.readAsDataURL(new Blob([bytes],{type:'image/webp'}));
      });
      const image=new Image();
      image.src=data;
      await image.decode();
      assets[name]=data;
      missing.delete(name);
      return {assets:{...assets},issues:problems()};
    },
    publish:async(copy,light,brand)=>{
      if(!light&&missing.size)throw Error('Recurso no disponible');
      const html=prototypeCode(copy,brand,light?{}:assets);
      const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
      const a=document.createElement('a');
      a.href=url;
      a.download=light?'Bruma-sin-imagenes.html':'Bruma.html';
      document.body.append(a);
      try {a.click();} finally {a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
      return 'Descarga solicitada · '+a.download+'. Comprueba el archivo en Descargas.';
    }
  };
  const port=(window as Window&{lienzo11?:StudioPort11}).lienzo11;
  const template=bruma.prototypes.find(p=>p.id===session.prototypeId)!;
  const source={template,brand:bruma.brand,assets};
  const recovery=port&&document.documentElement.hasAttribute('data-united')?await loadRecovery(port,source):undefined;
  function Studio(){
    const [free,switchTo]=useState(document.documentElement.hasAttribute('data-free')||location.hash==='#libre');
    const [both,visit]=useState(false);
    const [dirty,guard]=useState(false);
    useEffect(()=>{
      if(!dirty)return;
      const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
      window.addEventListener('beforeunload',unload);
      return ()=>window.removeEventListener('beforeunload',unload);
    },[dirty]);
    if(document.documentElement.hasAttribute('data-united')){
      return <FreeStudio onDirty={guard} photo={assets['recursos/lago.webp']} bruma={()=>{}}
        studio={source} port={port} recovery={recovery}/>;
    }
    const go=(v:boolean)=>{visit(true);switchTo(v);};
    return <>
      {(free||both)&&<Activity mode={free?'visible':'hidden'}><FreeStudio onDirty={guard} photo={assets['recursos/lago.webp']} bruma={()=>go(false)}/></Activity>}
      {(!free||both)&&<Activity mode={free?'hidden':'visible'}><Lienzo11Editor session={session} free={()=>go(true)}/></Activity>}
    </>;
  }
  createRoot(document.getElementById('editor')!).render(<Studio/>);
}
void start().catch(()=>{document.getElementById('editor')!.textContent='No se pudo comprobar el ejemplo local. Usa un navegador con Web Crypto.';});
