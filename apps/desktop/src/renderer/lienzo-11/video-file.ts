import {freeSVG} from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {entrancePose11,frame11,type Film11} from '../../../../../packages/core/src/lienzo-11-video.ts';
import {webm11,type Chunk11} from '../../../../../packages/core/src/lienzo-11-webm.ts';

const pause=()=>new Promise<void>(done=>setTimeout(done,4));
/** Vuelve a leer el vídeo codificado: deben salir todos los fotogramas, en orden y con su tamaño. */
async function verify(chunks:readonly Chunk11[],film:Film11,signal:AbortSignal){
  let frames=0,last=-1,failure:unknown,wrong=false;
  const decoder=new VideoDecoder({error:e=>{failure=e;},output:frame=>{
    if(frame.timestamp<=last||frame.displayWidth!==film.w||frame.displayHeight!==film.h)wrong=true;
    last=frame.timestamp;frames++;frame.close();
  }});
  try{
    decoder.configure({codec:'vp8',codedWidth:film.w,codedHeight:film.h});
    for(const c of chunks){
      while(decoder.decodeQueueSize>12&&!failure)await pause();
      if(failure||signal.aborted)break;
      decoder.decode(new EncodedVideoChunk({type:c.key?'key':'delta',timestamp:c.time*1000,data:c.data as Uint8Array<ArrayBuffer>}));
    }
    if(!failure&&!signal.aborted)await decoder.flush();
  }catch(e){failure??=e;}
  finally{if(decoder.state!=='closed')decoder.close();}
  signal.throwIfAborted();
  if(failure||wrong||frames!==film.frames)throw Error('El vídeo no superó la comprobación. Prueba con menos fluidez.');
}

// Cada fotograma sale del mismo SVG pasivo que las imágenes. No se graba la ventana ni el escritorio.
export async function videoFile(doc:FreeDoc,film:Film11,signal:AbortSignal,progress:(frame:number)=>void):Promise<Blob>{
  const unable='Este equipo no puede crear el vídeo. Entrega el HTML o las imágenes.';
  if(typeof VideoEncoder==='undefined'||typeof VideoDecoder==='undefined')throw Error(unable);
  const config:VideoEncoderConfig={codec:'vp8',width:film.w,height:film.h,framerate:film.fps,
    bitrate:Math.round(Math.max(1e6,Math.min(8e6,film.w*film.h*film.fps*.12)))};
  if(!(await VideoEncoder.isConfigSupported(config)).supported)throw Error(unable);
  const chunks:Chunk11[]=[];
  let failure:unknown;
  const encoder=new VideoEncoder({error:e=>{failure=e;},output:c=>{
    const data=new Uint8Array(c.byteLength);
    c.copyTo(data);chunks.push({data,time:Math.round(c.timestamp/1000),key:c.type==='key'});
  }});
  const canvas=document.createElement('canvas');
  canvas.width=film.w;canvas.height=film.h;
  try{
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx)throw Error('Falta memoria para este vídeo.');
    encoder.configure(config);
    let settled='';
    for(let i=0;i<film.frames;i++){
      signal.throwIfAborted();
      if(failure)throw failure;
      const {shot,ms,still,time,opens}=frame11(film,i);
      if(!still||settled!==shot.page){
        const image=new Image();
        image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(freeSVG(doc,shot.page,ms));
        try{await image.decode();}catch{throw Error('No se pudo dibujar la pantalla. Comprueba las imágenes del diseño.');}
        const p=entrancePose11(shot.enter,ms),w=film.w*p.scale,h=film.h*p.scale;
        ctx.globalAlpha=1;ctx.fillStyle='#e8edf0';ctx.fillRect(0,0,film.w,film.h);
        ctx.globalAlpha=p.opacity;
        ctx.drawImage(image,(film.w-w)/2+p.x*film.w,(film.h-h)/2+p.y*film.h,w,h);
        settled=still?shot.page:'';
      }
      const frame=new VideoFrame(canvas,{timestamp:time*1000});
      try{encoder.encode(frame,{keyFrame:opens||i%(film.fps*2)===0});}finally{frame.close();}
      while(encoder.encodeQueueSize>6&&!failure)await pause();
      if(i%10===0)progress(i+1);
    }
    await encoder.flush();
    if(failure)throw failure;
    signal.throwIfAborted();
    await verify(chunks,film,signal);
    return new Blob([webm11(chunks,film.w,film.h,film.duration) as Uint8Array<ArrayBuffer>],{type:'video/webm'});
  }finally{
    if(encoder.state!=='closed')encoder.close();
    canvas.width=canvas.height=0;
  }
}
