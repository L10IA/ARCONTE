import {layerBinding,type Work11} from './lienzo-11-document.ts';
import {parseFree,wordless11,type FreeLayer} from './lienzo-11-free.ts';

export type ContentRow11={page:string;layer:FreeLayer;reason:string};
export type ContentChange11={id:string;before:string;after:string};
const message='Conserva las variables del original, con sus signos y en el mismo orden.';
const allowedText=(text:string)=>text.length<=2000&&text.trim()&&text.isWellFormed()&&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text);

export function contentRows(work:Work11):ContentRow11[]{
  return work.doc.pages.flatMap(page=>page.layers.filter(layer=>
    !layer.hidden&&!wordless11(layer.kind)).map(layer=>({
    page:page.name,layer,reason:layer.locked?'Capa bloqueada':
      layerBinding(work.meta,layer.id)==='text'?'Vinculada a un escenario':''
  })));
}

// Group nested brace expressions as one opaque span. Also protect common
// positional printf and named interpolation syntax. Never evaluate a template.
function segments(text:string){
  const parts:string[]=[];
  const markers=/\$?\{|}|%(?:\([\w.]+\)|\d+\$)?[-+#]*\d*(?:\.\d+)?[sdif]|%%/g;
  let cursor=0,opening=0,depth=0;
  for(const match of text.matchAll(markers)){
    const index=match.index;
    const token=match[0];
    if(token.endsWith('{')){
      if(!depth)opening=index;
      depth++;continue;
    }
    if(token==='}'){
      if(!depth)throw Error(message);
      depth--;
    }
    if(depth)continue;
    const from=token==='}'?opening:index;
    const end=index+token.length;
    parts.push(text.slice(cursor,from),text.slice(from,end));
    cursor=end;
  }
  if(depth)throw Error(message);
  parts.push(text.slice(cursor));
  return parts;
}
export function placeholders11(text:string){return segments(text).filter((_,i)=>i%2===1);}

export function textProblem11(before:string,after:string){
  if(!allowedText(after))return 'Escribe un texto válido de hasta 2000 caracteres.';
  try{
    const prior=placeholders11(before),next=placeholders11(after);
    if(prior.length!==next.length||prior.some((token,i)=>next[i]!==token))return message;
  }catch{return message;}
  return '';
}

// Literal substitution outside variables, with an upper bound on expansion.
// The budget is applied before constructing repeated copies of the new word.
export function termChange11(text:string,term:string,replacement:string){
  if(!term.trim()||!text.includes(term))return;
  let parts:string[];
  try{parts=segments(text);}catch{return {after:text,problem:message};}
  let result='',count=0;
  for(const [index,part] of parts.entries()){
    if(index%2===1){result+=part;continue;}
    const fragments=part.split(term);
    count+=fragments.length-1;
    if(text.length+(replacement.length-term.length)*count>2000)return {after:text,problem:'El resultado supera 2000 caracteres.'};
    result+=fragments.join(replacement);
  }
  if(!count)return;
  const problem=!replacement.trim()?'Escribe el término nuevo.':textProblem11(text,result);
  return {after:result,problem:problem||(text===result?'El texto no cambia.':'')};
}

export function reviseContent11(work:Work11,changes:ContentChange11[]){
  if(!changes.length)throw Error('Elige al menos una capa que quieras cambiar.');
  const rows=new Map(contentRows(work).map(row=>[row.layer.id,row]));
  const edits=new Map<string,string>();
  const details:string[]=[];
  for(const {id,before,after} of changes){
    const row=rows.get(id);
    if(!row||edits.has(id)||before!==row.layer.text||before===after)
      throw Error('La selección cambió. Comprueba de nuevo los textos.');
    const issue=row.reason||textProblem11(before,after);
    if(issue)throw Error(issue);
    edits.set(id,after);
    details.push(row.page+' · '+row.layer.name+' — «'+before+'» → «'+after+'»');
  }
  const next={...work.doc,pages:work.doc.pages.map(page=>({...page,layers:page.layers.map(layer=>
    edits.has(layer.id)?{...layer,text:edits.get(layer.id)!}:layer)}))};
  parseFree(JSON.stringify(next));
  return {next,details};
}

export const regions11={'es-MX':'Español · México','en-US':'Inglés · EE. UU.','de-DE':'Alemán · Alemania','ar-EG':'Árabe · Egipto'};
export type Region11=keyof typeof regions11;
export function formatSample11(locale:Region11,n:number){
  const plural=new Intl.PluralRules(locale).select(n);
  const number=new Intl.NumberFormat(locale).format(n);
  const arabic={zero:'لا حجوزات',one:'حجز واحد',two:'حجزان',few:number+' حجوزات',many:number+' حجزًا',other:number+' حجز'};
  const terms={'es-MX':['reserva','reservas'],'en-US':['booking','bookings'],'de-DE':['Buchung','Buchungen']};
  const label=locale==='ar-EG'?arabic[plural]:number+' '+terms[locale][plural==='one'?0:1];
  return {
    label,rtl:locale==='ar-EG',
    date:new Intl.DateTimeFormat(locale,{dateStyle:'long',timeZone:'UTC'}).format(Date.UTC(2026,6,4)),
    money:new Intl.NumberFormat(locale,{style:'currency',currency:'MXN'}).format(1450.75),
    length:new Intl.NumberFormat(locale,{style:'unit',unit:'kilometer'}).format(12.5)
  };
}
