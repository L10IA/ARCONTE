import type {CSSProperties,ReactNode} from 'react';
import {fxCSS11,pathData11,reactStyle11} from '../../../../../packages/core/src/lienzo-11-effects.ts';
import type {FreeDoc,FreeLayer,FreePage} from '../../../../../packages/core/src/lienzo-11-free.ts';
import type {pose11} from '../../../../../packages/core/src/lienzo-11-motion.ts';
import {safeRasterDataUrl} from '../ui/safe-raster-data-url.ts';

const pixels=(n:number)=>n+'px';
/** Aspecto de una pieza en el estudio, con los mismos efectos que la entrega. */
export function PieceLook({layer:a}:{layer:FreeLayer}){
  const field=a.kind==='email'||a.kind==='input';
  const effects=reactStyle11(fxCSS11(a,pixels)) as CSSProperties;
  if(a.kind==='path')return <svg className="fs-vector" viewBox={'0 0 '+a.w+' '+a.h} aria-hidden="true" style={effects}>
    <path d={pathData11(a.points??[],a.w,a.h,a.closed,a.smooth)} fill={a.closed&&a.fill!=='transparent'?a.fill:'none'}
      stroke={a.line?a.color:'none'} strokeWidth={a.line} strokeLinecap="round" strokeLinejoin="round"/></svg>;
  const picture = safeRasterDataUrl(a.src);
  return <div style={{fontFamily:a.font,backgroundColor:a.fill,color:a.color,fontSize:a.size,fontWeight:a.kind==='button'||a.kind==='heading'?700:400,
    textAlign:a.align,justifyContent:a.align==='center'?'center':a.align==='right'?'end':'start',
    paddingInline:field||a.kind==='card'||a.kind==='button'?12:0,
    borderRadius:a.kind==='ellipse'?'50%':a.radius,border:field?'1px solid #94a3b8':undefined,...effects}}>
    {a.kind==='image'?(picture?<img draggable={false} src={picture} alt={a.text}/>:<span>Elegir imagen</span>):a.text}</div>;
}
/** Pantalla completa a escala para las ventanas de trabajo. No responde al puntero. */
export function PageView({doc,page,width,height=440,poses={},children}:{doc:FreeDoc;page:FreePage;width:number;height?:number;
  poses?:Record<string,ReturnType<typeof pose11>>;children?:ReactNode}){
  const scale=Math.min(width/doc.w,height/doc.h);
  return <div className="pl-view" style={{width:doc.w*scale,height:doc.h*scale}}>
    <div className="pl-board" aria-hidden="true" style={{width:doc.w,height:doc.h,background:page.bg,transform:'scale('+scale+')'}}>
      {page.layers.filter(l=>!l.hidden).map(l=>{
        const p=poses[l.id];
        return <div key={l.id} className="fs-piece" style={{left:l.x,top:l.y,width:l.w,height:l.h,
          ...(p?{translate:p.x+'px '+p.y+'px',scale:String(p.scale/100),rotate:p.rotate+'deg',opacity:p.opacity/100}:{})}}><PieceLook layer={l}/></div>;
      })}
    </div>{children}
  </div>;
}
