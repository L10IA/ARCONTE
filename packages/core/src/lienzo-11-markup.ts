import {computeWcagContrastRatio as contrast} from '../../contracts/src/visual-studio.ts';

// Adaptador de HTML/CSS. Trabaja sobre una copia en memoria, localiza cada pieza por su rango exacto
// y cambia solo esos caracteres. Ante una estructura dudosa o contenido dinámico queda en lectura.
const editable=['text','alt','placeholder','color','background','fontSize','borderRadius','padding'] as const;
export type MarkupKey11=typeof editable[number];
export type MarkupChange11=Partial<Record<MarkupKey11,string>>;
type Range=readonly [number,number];
type Attribute={value:string;range:Range;quote:string};
export type Node11={id:number;tag:string;parent:number;open:Range;text?:Range;attrs:Map<string,Attribute>;
  label:string;depth:number;reason:string;edits:MarkupKey11[]};
export type Markup11={source:string;title:string;nodes:Node11[];scripts:number;external:string[];warnings:string[];
  /** Texto visible de una pieza o valor de uno de sus atributos. */
  value(node:Node11,attribute?:string):string};

const voids=new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
const opaque=new Set('script style textarea title noscript template iframe svg math object xmp noembed noframes plaintext'.split(' '));
const optional=new Set('p li dt dd option optgroup tr td th thead tbody tfoot colgroup rt rp html head body'.split(' '));
const unseen=new Set('html head meta link base title script style br wbr source track col colgroup area'.split(' '));
const dynamic=/\{\{|\{%|<%|<\?|\$\{|\[\[/;
const names:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'};
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
function decode(text:string){
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi,(_,found:string)=>{
    const key=found.toLowerCase();
    if(key[0]!=='#')return names[key]!;
    const n=key[1]==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
    return n>0&&n<=0x10ffff&&(n<0xd800||n>0xdfff)?String.fromCodePoint(n):'\ufffd';
  });
}
const unknownEntity=/&(?!(?:amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});)[a-z\d#]+;/i;
const encode=(text:string)=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\u00a0','&nbsp;');
function broken():never{throw Error('La estructura del HTML es ambigua. Corrige las etiquetas antes de editarlo en copia.');}

export function readMarkup11(source:string):Markup11{
  if(typeof source!=='string'||!source.trim()||source.length>2*1024*1024||source.includes('\0')||!source.isWellFormed())
    throw Error('Elige un archivo HTML de texto de hasta 2 MiB.');
  if(!/<[a-z]/i.test(source))throw Error('El archivo no contiene HTML.');
  const nodes:Node11[]=[],stack:{node:Node11;end:number;children:number}[]=[],external=new Set<string>();
  let title='',scripts=0,at=0;
  const child=()=>{const top=stack.at(-1);if(top)top.children++;};
  const tagAt=/<(\/?)([a-z][a-z0-9-]*)/iy,space=/[\s/]*/y;
  const attribute=/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  for(;;){
    const lt=source.indexOf('<',at);
    if(lt<0)break;
    if(source.startsWith('<!--',lt)){
      const end=source.indexOf('-->',lt+4);
      if(end<0)broken();
      child();at=end+3;continue;
    }
    if(/^<!doctype/i.test(source.slice(lt,lt+9))){
      const end=source.indexOf('>',lt);
      if(end<0)broken();
      at=end+1;continue;
    }
    tagAt.lastIndex=lt;
    const match=tagAt.exec(source);
    if(!match){child();at=lt+1;continue;}
    const tag=match[2]!.toLowerCase();
    let cursor=tagAt.lastIndex;
    if(match[1]){
      const end=source.indexOf('>',cursor);
      if(end<0)broken();
      while(stack.length&&stack.at(-1)!.node.tag!==tag&&optional.has(stack.at(-1)!.node.tag))stack.pop();
      const current=stack.pop();
      if(!current||current.node.tag!==tag)broken();
      if(!current.children&&lt>current.end)current.node.text=[current.end,lt];
      at=end+1;continue;
    }
    const attrs=new Map<string,Attribute>();
    let repeated=false;
    for(;;){
      space.lastIndex=cursor;space.exec(source);cursor=space.lastIndex;
      if(source[cursor]==='>'){cursor++;break;}
      attribute.lastIndex=cursor;
      const found=attribute.exec(source);
      if(!found)broken();
      const name=found[1]!.toLowerCase(),value=found[2]??found[3]??found[4]??'';
      const quote=found[2]!==undefined?'"':found[3]!==undefined?"'":'';
      const end=attribute.lastIndex-quote.length;
      if(attrs.has(name))repeated=true;
      else attrs.set(name,{value,quote,range:[end-value.length,end]});
      cursor=attribute.lastIndex;
    }
    // Un elemento hermano cierra al anterior en listas, tablas y párrafos sin etiqueta de cierre.
    if(optional.has(tag)&&!['html','head','body'].includes(tag)&&stack.at(-1)?.node.tag===tag)stack.pop();
    child();
    const node:Node11={id:nodes.length,tag,parent:stack.at(-1)?.node.id??-1,open:[lt,cursor],attrs,label:'',depth:stack.length,
      reason:repeated?'Tiene un atributo repetido':'',edits:[]};
    nodes.push(node);
    if(nodes.length>5000)throw Error('La página supera 5000 elementos. Divide el documento antes de abrirlo.');
    if(tag!=='a')for(const key of ['src','href','srcset','poster']){
      const url=attrs.get(key)?.value.trim();
      if(url&&/^(?:https?:)?\/\//i.test(url))external.add(url.slice(0,200));
    }
    if(opaque.has(tag)){
      const close=new RegExp('</'+tag+'(?=[\\s>/])[^>]*>','ig');
      close.lastIndex=cursor;
      const end=close.exec(source);
      if(!end)broken();
      if(tag==='script')scripts++;
      if(tag==='title')title=decode(source.slice(cursor,end.index)).trim().slice(0,120);
      if(tag!=='textarea')node.reason||='El contenido se conserva sin interpretarlo';
      at=close.lastIndex;continue;
    }
    at=cursor;
    if(!voids.has(tag))stack.push({node,end:cursor,children:0});
  }
  if(stack.some(s=>!optional.has(s.node.tag)))broken();
  for(const node of nodes){
    const text=node.text?source.slice(...node.text):'',opening=source.slice(...node.open);
    const visible=decode(text).replace(/\s+/g,' ').trim();
    const name=visible||['alt','placeholder','aria-label','id'].map(k=>decode(node.attrs.get(k)?.value??'')).find(Boolean)||'';
    node.label=node.tag+(name?' · '+name.slice(0,60):'');
    if(unseen.has(node.tag))node.reason='No es una pieza visible';
    if(node.reason)continue;
    const style=node.attrs.get('style')?.value??'';
    if(dynamic.test(opening)||dynamic.test(text))node.reason='Su contenido depende de una plantilla';
    else if([...node.attrs.keys()].some(k=>/^(?:v-|:|@|ng-|x-|data-bind|\*|\[|\(|#)/.test(k)))node.reason='La controla un programa';
    else if(node.tag.includes('-'))node.reason='Es un componente del proyecto';
    else if(/[{}<>\\]|\/\*/.test(style)||unknownEntity.test(style)||!declarations(decode(style)))node.reason='Sus estilos no se pueden interpretar con seguridad';
    if(node.reason)continue;
    if(visible&&!unknownEntity.test(text))node.edits.push('text');
    if(node.tag==='img')node.edits.push('alt');
    if(node.attrs.has('placeholder'))node.edits.push('placeholder');
    node.edits.push('color','background','fontSize','borderRadius','padding');
  }
  const warnings:string[]=[];
  if(scripts)warnings.push('La vista no ejecuta programas. El aspecto puede cambiar en la aplicación real.');
  if(external.size)warnings.push('La vista no descarga recursos de internet.');
  if(dynamic.test(source))warnings.push('Las piezas que dependen de una plantilla quedan en lectura.');
  return {source,title,nodes,scripts,external:[...external],warnings,
    value:(node,attribute)=>attribute?decode(node.attrs.get(attribute)?.value??''):node.text?decode(source.slice(...node.text)):''};
}

export const cssName11={color:'color',background:'background-color',fontSize:'font-size',borderRadius:'border-radius',padding:'padding'} as const;
export type CssKey11=keyof typeof cssName11;
export const cssKey11=(key:MarkupKey11):key is CssKey11=>Object.hasOwn(cssName11,key);
export function cssValue11(key:CssKey11,value:string){
  if(key==='color'||key==='background'){
    if(!/^#[a-f0-9]{6}$/i.test(value))throw Error('Elige un color de la paleta.');
    return value;
  }
  const n=Number(value),max={fontSize:240,borderRadius:400,padding:200}[key];
  if(!/^\d{1,3}$/.test(value)||n>max||key==='fontSize'&&n<8)throw Error('Usa una medida entera dentro de los límites.');
  return n+'px';
}
/** Separa por punto y coma sin romper cadenas ni funciones. Devuelve vacío si la sintaxis es dudosa. */
function declarations(style:string):[string,string][]|undefined{
  const list:[string,string][]=[];
  let depth=0,quote='',from=0;
  for(let i=0;i<=style.length;i++){
    const c=style[i];
    if(quote){if(c===undefined)return undefined;if(c===quote)quote='';continue;}
    if(c==='"'||c==="'")quote=c;
    else if(c==='(')depth++;
    else if(c===')'){if(--depth<0)return undefined;}
    else if(c===undefined||c===';'&&!depth){
      const part=style.slice(from,i).trim();
      from=i+1;
      if(!part)continue;
      const colon=part.indexOf(':');
      if(colon<1||!/^[-a-z]+$/i.test(part.slice(0,colon).trim()))return undefined;
      list.push([part.slice(0,colon).trim().toLowerCase(),part.slice(colon+1).trim()]);
    }
  }
  return depth?undefined:list;
}
export function markupValue11(page:Markup11,node:Node11,key:MarkupKey11):string{
  if(key==='text')return node.text?decode(page.source.slice(...node.text)).trim():'';
  const value=(name:string)=>decode(node.attrs.get(name)?.value??'');
  if(!cssKey11(key))return value(key);
  return declarations(value('style'))?.filter(([name])=>name===cssName11[key]).at(-1)?.[1]??'';
}

/** Estilo en línea de una pieza. Vacío si su sintaxis es dudosa. */
export function styleOf11(node:Node11){
  const list=declarations(decode(node.attrs.get('style')?.value??''));
  return list&&new Map(list);
}
type Edit={range:Range;text:string};
function attributeEdit(node:Node11,name:string,value:string):Edit{
  const text='"'+encode(value).replaceAll('"','&quot;')+'"',old=node.attrs.get(name);
  const after=node.open[0]+1+node.tag.length;
  if(!old)return {range:[after,after],text:' '+name+'='+text};
  return old.quote?{range:[old.range[0]-1,old.range[1]+1],text}:{range:old.range,text:(old.value?'':'=')+text};
}
function apply(source:string,edits:Edit[]){
  for(const {range,text} of edits.sort((a,b)=>b.range[0]-a.range[0]))source=source.slice(0,range[0])+text+source.slice(range[1]);
  return source;
}
export type Rewrite11=Map<number,{text?:string;attrs:Record<string,string>;style:Record<string,string>}>;
/** Cambia valores de piezas ya comprobadas por quien llama y verifica que las demás queden idénticas. */
export function rewriteMarkup11(page:Markup11,changes:Rewrite11):string{
  const {source}=page,edits:Edit[]=[];
  for(const [id,change] of changes){
    const node=page.nodes[id];
    if(!node||change.text!==undefined&&!node.text)throw Error('Esta pieza es de solo lectura.');
    if(change.text!==undefined)edits.push({range:node.text!,text:encode(change.text)});
    for(const [name,value] of Object.entries(change.attrs))edits.push(attributeEdit(node,name,value));
    if(Object.keys(change.style).length){
      const style=styleOf11(node);
      if(!style)throw Error('Esta pieza es de solo lectura.');
      for(const [name,value] of Object.entries(change.style))style.set(name,value);
      edits.push(attributeEdit(node,'style',[...style].map(d=>d.join(':')).join(';')));
    }
  }
  const next=apply(source,edits);
  ensureSame(page,next,new Set(changes.keys()));
  return next;
}
/** Comprobación posterior: la misma estructura y todas las demás piezas idénticas. */
function ensureSame(page:Markup11,next:string,changed:Set<number>){
  const {source}=page,after=readMarkup11(next);
  const same=after.nodes.length===page.nodes.length&&after.nodes.every((n,i)=>{
    const prior=page.nodes[i]!;
    return n.tag===prior.tag&&n.parent===prior.parent&&(changed.has(i)||next.slice(...n.open)===source.slice(...prior.open)&&
      (n.text?next.slice(...n.text):'')===(prior.text?source.slice(...prior.text):''));
  });
  if(!same)throw Error('El cambio alteraría otras piezas. El original se conserva.');
}
export type MarkupResult11={next:string;details:string[];warnings:string[]};
/** Prepara el cambio de una única pieza. `expected` es el origen que la persona tenía a la vista. */
export function changeMarkup11(page:Markup11,expected:string,id:number,change:MarkupChange11):MarkupResult11{
  if(page.source!==expected)throw Error('El archivo cambió. Vuelve a elegir la pieza.');
  const node=page.nodes[id];
  if(!node||node.reason)throw Error('Esta pieza es de solo lectura.');
  const {source}=page,edits:Edit[]=[],details:string[]=[],warnings:string[]=[];
  let style=declarations(decode(node.attrs.get('style')?.value??''))??[],styled=false;
  for(const [name,value] of Object.entries(change)){
    const key=editable.find(k=>k===name);
    if(!key||!node.edits.includes(key))throw Error('El cambio incluye una propiedad que esta pieza no admite.');
    if(typeof value!=='string'||value.length>2000||!value.isWellFormed()||control.test(value))throw Error('Escribe un texto válido de hasta 2000 caracteres.');
    const old=markupValue11(page,node,key);
    if(cssKey11(key)){
      const clean=cssValue11(key,value);
      if(old===clean)continue;
      style=[...style.filter(([n])=>n!==cssName11[key]),[cssName11[key],clean]];styled=true;
      details.push({color:'Color',background:'Fondo',fontSize:'Tamaño',borderRadius:'Radio',padding:'Espaciado'}[key]+' · '+(old||'heredado')+' → '+clean);
      continue;
    }
    if(dynamic.test(value))throw Error('El texto parece una instrucción de plantilla. Cámbialo antes de continuar.');
    if(old===value.trim())continue;
    if(key==='text'){
      if(!value.trim())throw Error('Escribe un texto para esta pieza.');
      const range=node.text!,before=source.slice(...range);
      edits.push({range,text:/^\s*/.exec(before)![0]+encode(value.trim())+/\s*$/.exec(before)![0]});
    }else edits.push(attributeEdit(node,key,value.trim()));
    details.push({text:'Texto',alt:'Texto alternativo',placeholder:'Texto de ayuda'}[key]+' · «'+old+'» → «'+value.trim()+'»');
  }
  if(styled)edits.push(attributeEdit(node,'style',style.map(d=>d.join(':')).join(';')));
  if(!edits.length)throw Error('La propuesta no cambia ningún valor.');
  const next=apply(source,edits);
  ensureSame(page,next,new Set([id]));
  let inner=0;
  for(const n of page.nodes){
    let parent=n.parent;
    while(parent>id)parent=page.nodes[parent]!.parent;
    if(parent===id)inner++;
  }
  if(inner&&(change.color!==undefined||change.fontSize!==undefined))warnings.push(inner+' piezas interiores pueden heredar el color o el tamaño.');
  if(styled&&/!\s*important/i.test(source))warnings.push('La página usa reglas con prioridad. Comprueba el resultado en la vista.');
  if(change.color&&change.background&&!contrast(change.background,change.color).aaNormal)warnings.push('El contraste entre texto y fondo no alcanza 4,5 a 1.');
  return {next,details,warnings};
}

export const markupPolicy11="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
/** Documento para la vista aislada. La política va antes que cualquier contenido del archivo. */
export function viewMarkup11(page:Markup11,picked?:number):string{
  const node=picked===undefined?undefined:page.nodes[picked];
  let html=page.source;
  if(node){const at=node.open[0]+1+node.tag.length;html=html.slice(0,at)+' data-lienzo-pick'+html.slice(at);}
  const type=/^\s*<!doctype[^>]*>/i.exec(html)?.[0]??'';
  return (type||'<!doctype html>')+'<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+markupPolicy11+'">'+
    '<style>[data-lienzo-pick]{outline:3px solid #2563eb!important;outline-offset:2px!important}</style>'+html.slice(type.length);
}
