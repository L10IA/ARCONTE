import type { BrandKit, Prototype } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import type { Lienzo11Box } from '../../../../../packages/core/src/lienzo-11-review.ts';
import { prototypePage, prototypeStyles, type SurfaceNode } from '../prototype-code.ts';

// In the standalone HTML every page fills at least the viewport height.
// A shadow tree has no body ancestor. Simulate that rule in the test and measurement surfaces.
export const viewportHeight=(width:number)=>width===390?844:width===768?960:width===1440?900:720;
export const pageHeightRule=(width:number)=>'.pt-root > .pt-page{min-height:'+viewportHeight(width)+'px}';

// The measurement tree uses the same closed set of tags as the 1.0 viewer.
// No imported markup or user script runs here.
function build(node: SurfaceNode | string): Node {
  if(typeof node === 'string') return document.createTextNode(node);
  const el = document.createElement(node.tag);
  for(const [key,value] of Object.entries(node.attrs)) {
    if(value !== false) el.setAttribute(key,value===true?'':String(value));
  }
  for(const [key,value] of Object.entries(node.vars ?? {})) el.style.setProperty('--pt-'+key,value);
  for(const child of node.children) el.append(build(child));
  return el;
}

export async function decodeAssets(resources:Record<string,string>) {
  const sizes = new Map<string,number>();
  for(const src of new Set(Object.values(resources))) {
    if(!/^data:image\/(png|jpeg|webp);base64,[\da-z+/]+={0,2}$/i.test(src)) throw Error('Formato de imagen no admitido.');
    const img = new Image();
    img.src=src;
    await img.decode();
    if(!img.naturalHeight || !img.naturalWidth) throw Error('No hay dimensiones de imagen.');
    sizes.set(src,img.naturalWidth/img.naturalHeight);
  }
  return sizes;
}

export function measureCopy(prototype:Prototype,brand:BrandKit,resources:Record<string,string>,
  sizes:Map<string,number>,width:number,inspect?:(root:HTMLElement,page:string)=>void):Lienzo11Box[] {
  const probe=document.createElement('div');
  probe.setAttribute('aria-hidden','true');
  probe.inert=true;
  probe.style.cssText='position:fixed;visibility:hidden;pointer-events:none;left:0;top:0;height:1px;overflow:hidden;contain:strict';
  probe.style.width=width+'px';
  const shadow=probe.attachShadow({mode:'open'});
  const style=new CSSStyleSheet();
  style.replaceSync(prototypeStyles+pageHeightRule(width));
  shadow.adoptedStyleSheets=[style];
  const root=document.createElement('div');
  root.className='pt-root';
  shadow.append(root);
  const boxes:Lienzo11Box[]=[];
  document.body.append(probe);
  try {
    for(const screen of prototype.screens) {
      root.replaceChildren(build(prototypePage(prototype,screen,brand,resources)));
      for(const img of root.querySelectorAll('img')) {
        const ratio=sizes.get(img.getAttribute('src')??'');
        if(!ratio) throw Error('No se pudo verificar la imagen.');
        img.style.aspectRatio=String(ratio);
      }
      inspect?.(root,screen.id);
      const origin=root.getBoundingClientRect();
      for (const el of root.querySelectorAll<HTMLElement>('[data-proto-element]')) {
        const r=el.getBoundingClientRect();
        if(!r.width || !r.height) throw Error('Falta la geometría de la pieza.');
        if(el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1)
          throw Error('El contenido de una pieza rebasa su espacio a '+width+' px.');
        boxes.push({screenId:screen.id,elementId:el.dataset.protoElement!,x:r.x-origin.x,y:r.y-origin.y,width:r.width,height:r.height});
      }
    }
    return boxes;
  } finally { probe.remove(); }
}
