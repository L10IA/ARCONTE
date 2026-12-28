import {parseFree,type FreeDoc,type FreeLayer} from './lienzo-11-free.ts';
import {fxCSS11,fxSVG11,pathData11} from './lienzo-11-effects.ts';
import {motionCSS11,pose11} from './lienzo-11-motion.ts';

// This is the only executable part of the page. Keep it independent of the document.
const navigation = `(() => {
  'use strict';
  const pages = Array.from(document.querySelectorAll('[data-free-page]'));
  const status = document.getElementById('notice');
  const clear = page => {
    for (const field of page.querySelectorAll('input')) {
      field.value = '';
      field.removeAttribute('aria-invalid');
    }
    status.hidden = true;
    status.textContent = '';
  };
  for (const page of pages) {
    page.addEventListener('input', event => {
      if (event.target.validity?.valid) {
        event.target.removeAttribute('aria-invalid');
        if (!page.querySelector('[aria-invalid]')) status.hidden = true;
      }
    });
    page.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        page.querySelector('button[data-to]:not([data-skip])')?.click();
      }
    });
    page.addEventListener('click', event => {
      const button = event.target.closest('button[data-to]');
      if (!button || page.hidden) return;
      let first;
      for (const input of button.hasAttribute('data-skip') ? [] : page.querySelectorAll('input')) {
        if (input.validity.valid) continue;
        input.setAttribute('aria-invalid','true');
        first ??= input;
      }
      if (first) {
        status.textContent = first.validity.valueMissing ? status.dataset.required : status.dataset.format;
        status.hidden = false;
        first.focus();
        return;
      }
      const next = pages.find(p => p.dataset.freePage === button.dataset.to);
      if (!next) return;
      clear(page);
      page.hidden = true;
      next.hidden = false;
      next.focus({preventScroll:true});
      window.scrollTo(0,0);
    });
  }
  window.addEventListener('pagehide', () => pages.forEach(clear));
})();`;
export const freeScriptHash = '6EMJ5luwO48ygpCxDVWFz69qp/v964gvWVzHejybaN4=';

const escape = (s:string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;');
const field = (k:FreeLayer['kind']) => k==='input'||k==='email';
const padded = (k:FreeLayer['kind']) => k==='button'||k==='card'||field(k);
const weight = (k:FreeLayer['kind']) => k==='heading'||k==='button'?700:400;
const ratio = (value:number,max:number) => +(100*value/max).toFixed(7);

export type Piece11={tag:string;attrs:Record<string,string|true>;style:Record<string,string>;text:string;
  /** Trazado de un elemento `svg`. */
  path?:string};
/** Descripción de una pieza, común al HTML, al proyecto React y a la comparación de fidelidad. */
export function piece11(l:FreeLayer,doc:FreeDoc):Piece11{
  const k=l.kind,{text}=l;
  const style:Record<string,string>={
    left:ratio(l.x,doc.w)+'%',top:ratio(l.y,doc.h)+'%',width:ratio(l.w,doc.w)+'%',height:ratio(l.h,doc.h)+'%',
    'font-family':(l.font??'Segoe UI')+',sans-serif','font-size':ratio(l.size,doc.w)+'cqw','font-weight':String(weight(k)),
    'padding-inline':(padded(k)?ratio(12,doc.w):0)+'cqw',
    'border-radius':k==='ellipse'?'50%':ratio(l.radius,doc.w)+'cqw',
    'justify-content':({left:'flex-start',center:'center',right:'flex-end'})[l.align],
    'text-align':l.align,background:l.fill,color:l.color,
  };
  const {'background-image':image,...effects}=fxCSS11(l,px=>ratio(px,doc.w)+'cqw');
  Object.assign(style,effects);
  if(image)style.background=image;
  const make=(tag:string,attrs:Piece11['attrs'],text='')=>({tag,attrs:{'data-free-layer':l.id,...attrs},style,text});
  if(k==='image'){
    const label=text||'Imagen ausente';
    return l.src?make('img',{src:l.src,alt:text}):make('div',{role:'img','aria-label':label},label);
  }
  if(k==='path'){
    Object.assign(style,{background:'transparent',overflow:'visible',fill:l.fill==='transparent'||!l.closed?'none':l.fill,stroke:l.line?'currentColor':'none',
      'stroke-width':String(l.line),'stroke-linecap':'round','stroke-linejoin':'round'});
    return {...make('svg',{viewBox:'0 0 '+l.w+' '+l.h,...(text.trim()?{role:'img','aria-label':text}:{'aria-hidden':'true'})}),path:pathData11(l.points!,l.w,l.h,l.closed,l.smooth)};
  }
  if(k==='ellipse'||k==='rect')return make('div',{'aria-hidden':'true'});
  if(field(k))return make('input',{type:k==='email'?'email':l.secret?'password':'text',placeholder:text,
    'aria-label':text||l.name,autocomplete:'off',spellcheck:'false',...(l.required?{required:true as const}:{})});
  if(k==='button')return make('button',{type:'button',...(l.target?{'data-to':l.target}:{disabled:true as const,title:'Sin destino'}),
    ...(l.skipValidation?{'data-skip':true as const}:{})},text);
  return make(k==='heading'?'h2':'p',{},text);
}
function element(l:FreeLayer,doc:FreeDoc){
  const {tag,attrs,style,text,path}=piece11(l,doc);
  const all:[string,string|true][]=Object.entries(attrs);
  all.splice(1,0,['style',Object.entries(style).map(p=>p.join(':')).join(';')]);
  const opening='<'+tag+all.map(([k,v])=>' '+k+(v===true?'':'="'+escape(v)+'"')).join('')+'>';
  if(path!==undefined)return opening+'<path d="'+path+'"/></svg>';
  return tag==='img'||tag==='input'?opening:opening+escape(text)+'</'+tag+'>';
}

export const freePolicy="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-"+freeScriptHash+"'";
/** Estilos comunes. Las medidas de cada pieza son relativas al ancho de la pantalla. */
export const freeStyles=(d:FreeDoc)=>`*{box-sizing:border-box;margin:0;padding:0}body{font:16px/1.2 "Segoe UI",sans-serif;background:#e8edf0}
main{max-width:${d.w}px;margin:auto;box-shadow:0 0 36px #142d3210}
section{position:relative;aspect-ratio:${d.w}/${d.h};container-type:inline-size;outline:none}
[data-free-layer]{position:absolute;font:inherit;display:flex;align-items:center;white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden;border:0;object-fit:cover}
input[data-free-layer]{display:block;border:1px solid #94a3b8;appearance:none;white-space:nowrap}
input::placeholder{color:inherit;opacity:1}
button{cursor:pointer;appearance:none}button:disabled{cursor:default}
button:active{filter:brightness(.92)}
[data-free-layer]:focus-visible{outline:2px solid #fff;outline-offset:-4px;box-shadow:inset 0 0 0 6px #2563eb}
input[aria-invalid]{border-color:#b42318;box-shadow:inset 0 0 0 2px #b42318}
#notice{position:fixed;bottom:8px;left:50%;transform:translateX(-50%);width:max-content;max-width:95%;padding:8px 14px;border-radius:10px;background:#761d22;color:white;font-size:14px;pointer-events:none}${movement(d)}`;
function movement(d:FreeDoc){
  const rules=motionCSS11(d,px=>ratio(px,d.w)+'cqw');
  return rules&&'\nsection{overflow:clip}\n'+rules;
}
export function freeHTML(doc:FreeDoc):string{
  const d=parseFree(JSON.stringify(doc));
  const pages=d.pages.map(p=>'<section data-free-page="'+escape(p.id)+'" tabindex="-1" aria-label="'+escape(p.name)
    +'" style="background:'+escape(p.bg)+'"'+(p.id===d.start?'':' hidden')+'>'
    +p.layers.filter(l=>!l.hidden).map(l=>element(l,d)).join('\n')+'</section>').join('\n');
  return '<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+freePolicy+'">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(d.name)+'</title><style>'+freeStyles(d)+'</style></head><body><main aria-label="'+escape(d.name)+'">'+pages+'</main><div id="notice" role="alert" data-required="Completa el campo obligatorio." data-format="Revisa el formato del correo." hidden></div>'+
    '<script>'+navigation+'</scr'+'ipt></body></html>';
}

// Static interchange only. Keep explicit lines and approximate wrapping when fonts differ.
// Never copy form values, commands or interactive destinations into the illustration.
function linesOf(l:FreeLayer){
  const text=l.text.replace(/\r\n?/g,'\n');
  if(field(l.kind))return [text.replaceAll('\n',' ')];
  const room=Math.max(1,l.w-(padded(l.kind)?24:0));
  const lines:string[]=[];
  for(const paragraph of text.split('\n')){
    let line='',used=0,lastBreak=0;
    for(const char of paragraph){
      const width=l.size*(/[ilI.,'!:\s]/.test(char)?.28:/[MW@]|[^\u0000-\u00ff]/.test(char)?.87:.54);
      if(line&&used+width>room){
        lines.push(lastBreak?line.slice(0,lastBreak).trimEnd():line);
        line=lastBreak?line.slice(lastBreak):'';
        used=line.length*l.size*.54;
        lastBreak=0;
      }
      line+=char;
      used+=width;
      if(char===' ')lastBreak=line.length;
    }
    lines.push(line);
  }
  return lines;
}
type Pose=ReturnType<typeof pose11>;
function svgLayer(l:FreeLayer,index:number,pose?:Pose){
  const k=l.kind,clip='area'+index;
  const frame='width="'+l.w+'" height="'+l.h+'"';
  const box='<rect '+frame+' rx="'+Math.min(l.radius,l.w/2,l.h/2)+'"/>';
  const fx=fxSVG11(l,'fx'+index);
  // El mismo centro y orden que las propiedades translate, rotate y scale del HTML.
  const moved=pose?'<g opacity="'+ +(pose.opacity/100).toFixed(4)+'" transform="translate('+ +(l.x+l.w/2+pose.x).toFixed(2)+' '+ +(l.y+l.h/2+pose.y).toFixed(2)+
    ') rotate('+ +pose.rotate.toFixed(3)+') scale('+ +(pose.scale/100).toFixed(4)+') translate('+-(l.x+l.w/2)+' '+-(l.y+l.h/2)+')">':'';
  const open=moved+'<g transform="translate('+l.x+' '+l.y+')'+fx.turn+'"'+fx.attrs+'>'+fx.defs,end='</g>'+(moved&&'</g>');
  if(k==='path')return open+'<title>'+escape(l.text||l.name)+'</title><path d="'+pathData11(l.points!,l.w,l.h,l.closed,l.smooth)+'" fill="'+
    (l.fill==='transparent'||!l.closed?'none':escape(l.fill))+'" stroke="'+(l.line?escape(l.color):'none')+'" stroke-width="'+l.line+'" stroke-linecap="round" stroke-linejoin="round"/>'+end;
  const shape=k==='ellipse'?'<ellipse cx="'+l.w/2+'" cy="'+l.h/2+'" rx="'+l.w/2+'" ry="'+l.h/2+'"/>':box;
  let body='';
  if(k==='image'&&l.src){
    body='<image '+frame+' preserveAspectRatio="xMidYMid slice" href="'+escape(l.src)+'"/>';
  }else if(k!=='ellipse'&&k!=='rect'){
    const inset=padded(k)?12:0;
    const x={left:inset,center:l.w/2,right:l.w-inset}[l.align];
    const anchor={left:'start',center:'middle',right:'end'}[l.align];
    const lines=linesOf(l);
    body='<text xml:space="preserve" font-family="'+escape(l.font??'Segoe UI')+', sans-serif" font-weight="'+weight(k)+'" text-anchor="'+anchor+
      '" font-size="'+l.size+'" fill="'+escape(l.color)+'">'+lines.map((line,i)=>{
        const y=l.h/2+(i-(lines.length-1)/2)*l.size*1.2+l.size*.35;
        return '<tspan x="'+x+'" y="'+y.toFixed(2)+'">'+escape(line)+'</tspan>';
      }).join('')+'</text>';
  }
  return open+'<title>'+escape(k==='image'?l.text:l.name)+'</title>'+
    '<clipPath id="'+clip+'">'+shape+'</clipPath><g fill="'+escape(fx.fill)+'"'+(field(k)?' stroke="#94a3b8"':'')+'>'+shape+'</g>'+
    '<g clip-path="url(#'+clip+')">'+body+'</g>'+end;
}

/** Con `ms` se dibuja el instante de las animaciones de entrada. Sin él, el diseño en reposo. */
export function freeSVG(doc:FreeDoc,pageId:string,ms?:number):string{
  const d=ms===undefined?parseFree(JSON.stringify(doc)):doc;
  const page=d.pages.find(p=>p.id===pageId);
  if(!page)throw Error('Elige una pantalla existente para exportar SVG.');
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+d.w+'" height="'+d.h+'" viewBox="0 0 '+d.w+' '+d.h+'">'+
    '<title>'+escape(page.name)+'</title><rect width="100%" height="100%" fill="'+escape(page.bg)+'"/>'+
    page.layers.filter(l=>!l.hidden).map((l,i)=>svgLayer(l,i,ms!==undefined&&l.motion&&(l.motion.on==='enter'||l.motion.on==='scroll')?pose11(l.motion,ms):undefined)).join('\n')+'</svg>';
}
