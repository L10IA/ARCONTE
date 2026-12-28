import {useEffect,useState} from 'react';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';

// Las vistas de LIENZO 1.1 solo pintan mapas de bits que pasan la guarda compartida del escritorio.
// Una ilustración generada aquí (el SVG pasivo de una pantalla o el QR temporal) se dibuja primero
// en un lienzo local y se entrega como PNG. Nunca llega al JSX como documento SVG.
export async function rasterize(src:string,scale=1){
  const image=new Image();
  image.src=src;
  await image.decode();
  const w=Math.round(image.naturalWidth*scale),h=Math.round(image.naturalHeight*scale);
  if(!w||!h||w>8192||h>8192)throw Error('No se pudo dibujar la vista.');
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  try{
    const ctx=canvas.getContext('2d');
    if(!ctx)throw Error('No se pudo dibujar la vista.');
    ctx.drawImage(image,0,0,w,h);
    return safeRasterDataUrl(canvas.toDataURL('image/png'));
  }finally{canvas.width=canvas.height=0;}
}

/** PNG comprobado de una ilustración local. `undefined` mientras se dibuja y `null` si no se pudo. */
export function useRaster(src:string,scale=1){
  const [done,keep]=useState<{src:string;png:string|null}>();
  useEffect(()=>{
    if(!src)return;
    let live=true;
    rasterize(src,scale).then(png=>{if(live)keep({src,png});},()=>{if(live)keep({src,png:null});});
    return ()=>{live=false;};
  },[src,scale]);
  return done?.src===src?done.png:undefined;
}
