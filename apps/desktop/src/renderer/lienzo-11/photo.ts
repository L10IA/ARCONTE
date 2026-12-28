/** Comprueba una foto y la deja lista para el documento, reducida y sin sus datos originales. */
export async function cleanImage(file:Blob,limit=1048576){
  if(!['image/webp','image/jpeg','image/png'].includes(file.type)||file.size>limit)
    throw Error('Elige una imagen PNG, JPG o WebP de hasta 1 MiB.');
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if(!((bytes[0]===255&&bytes[1]===216)||(bytes[0]===137&&bytes[1]===80)||
    (new TextDecoder().decode(bytes.slice(8))==='WEBP')))throw Error('No se reconoce el archivo de imagen.');
  const pic=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');
    const k=Math.min(1,1600/Math.max(pic.width,pic.height));
    canvas.width=Math.max(1,Math.round(pic.width*k));canvas.height=Math.max(1,Math.round(pic.height*k));
    canvas.getContext('2d')!.drawImage(pic,0,0,canvas.width,canvas.height);
    const src=canvas.toDataURL('image/webp',.86);
    if(src.length>1398120)throw Error('Reduce las dimensiones de la imagen.');
    return src;
  }finally{pic.close();}
}
