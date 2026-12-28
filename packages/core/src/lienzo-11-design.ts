import type {BrandKit,Prototype,ProtoElement} from '../../contracts/src/lienzo-prototype.ts';
import {computeWcagContrastRatio as contrast} from '../../contracts/src/visual-studio.ts';
import {exampleOf} from './lienzo-11-example.ts';

export const fontOptions=['Segoe UI','Georgia','Arial','Verdana','Trebuchet MS','Courier New'];
export const colors={primary:'Principal',accent:'Acento',ink:'Texto',background:'Fondo'};
export type Palette=Pick<BrandKit,keyof typeof colors>;
export type Design11={mode:'light'|'dark';light:Palette;dark:Palette;font:string;headingFont:string;radius:number};
export function defaults({primary,accent,ink,background,font,headingFont,radius}:BrandKit):Design11{
  return {mode:'light',light:{primary,accent,ink,background},
    dark:{primary:'#96dbc5',accent:'#f5b77f',ink:'#eff7ee',background:'#152b26'},font,headingFont,radius};
}
export function validateDesign(value:unknown):asserts value is Design11{
  function exact(o:unknown,fields:string[]):o is Record<string,unknown>{
    return !!o&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype&&
      Object.keys(o).length===fields.length&&fields.every(k=>Object.hasOwn(o,k));
  }
  if(!exact(value,['mode','light','dark','font','headingFont','radius'])||
    value.mode!=='light'&&value.mode!=='dark'||typeof value.radius!=='number'||!Number.isInteger(value.radius)||
    value.radius<0||value.radius>32||![value.font,value.headingFont].every(v=>typeof v==='string'&&fontOptions.includes(v)))
    throw Error('Revisa el tema, las fuentes y el radio de la marca.');
  for(const p of [value.light,value.dark]){
    if(!exact(p,Object.keys(colors))||!Object.values(p).every(c=>typeof c==='string'&&/^#[0-9a-f]{6}$/i.test(c)))
      throw Error('Se necesitan cuatro colores en cada tema.');
    if(!contrast(String(p.ink),String(p.background)).aaNormal)
      throw Error('Ajusta el texto y el fondo hasta alcanzar 4.5 a 1 en ambos temas.');
  }
}
export function materialize(base:BrandKit,d?:Design11):BrandKit{
  if(!d)return base;
  validateDesign(d);
  return {...base,...d[d.mode],font:d.font,headingFont:d.headingFont,radius:d.radius};
}
export function variables(base:BrandKit,d:Design11=defaults(base)){
  validateDesign(d);
  return JSON.stringify({schema:'lienzo-variables/1',...d,units:'px',compactMax:570},null,2)+'\n';
}

export function withDetail(p:Prototype):Prototype{
  const trips=p.screens.find(s=>s.id==='viajes');
  if(p.id!=='refugios'||p.screens.length!==2||!trips||trips.elements.some(e=>e.id==='reserva')||trips.elements.length>=64)
    throw Error('No se puede añadir el detalle a este mapa.');
  const {viajes,reserva}=exampleOf(p).screens;
  const text=(id:string)=>reserva.text[id]!;
  return {...p,screens:[...p.screens.map(s=>s!==trips?s:{...s,elements:[...s.elements,
    {id:'reserva',kind:'button' as const,text:viajes.text.reserva!,targetId:'reserva'}]}),
    {id:'reserva',name:reserva.name,kind:'dashboard',sourceDocumentId:'bruma',sourceFrameId:'reserva',sourceRevision:1,
      elements:[
        {id:'saludo',kind:'heading',text:text('saludo')},
        {id:'fechas',kind:'text',text:text('fechas')},
        {id:'llegada',kind:'text',text:text('llegada')},
        {id:'regresar',kind:'button',text:text('regresar'),targetId:'viajes'}
      ]}]};
}
export function routes(p:Prototype){
  return p.screens.flatMap(s=>s.elements.filter(e=>e.kind==='button').map(e=>({from:s.id,button:e,to:e.targetId})));
}
export function validateMap(p:Prototype){
  const ids=p.screens.map(s=>s.id),links=routes(p);
  if(!ids.includes(p.startId)||new Set(ids).size!==ids.length||
    links.some(l=>!l.to||l.to===l.from||!ids.includes(l.to)))throw Error('Elige otra pantalla del mapa como destino.');
  for(const start of ids){
    const reached=new Set([start]);
    for(const id of reached)for(const link of links)if(link.from===id)reached.add(link.to!);
    if(!reached.has(p.startId))throw Error('Falta un camino de vuelta al inicio desde '+p.screens.find(s=>s.id===start)!.name+'.');
    if(start===p.startId&&reached.size!==ids.length)
      throw Error('Sin acceso desde el inicio · '+p.screens.filter(s=>!reached.has(s.id)).map(s=>s.name).join(', ')+'.');
  }
}
export function reviseLayer(p:Prototype,page:string,id:string,edit:(e:ProtoElement)=>void){
  const result=structuredClone(p);
  const layer=result.screens.find(s=>s.id===page)?.elements.find(e=>e.id===id);
  if(!layer)throw Error('La capa ya no está en la copia.');
  edit(layer);
  return result;
}
export const props11={text:'Contenido',fill:'Fondo',fontSize:'Tamaño de texto'};
export type Property11=keyof typeof props11;
export function priorValues(past:{prototype:Prototype}[],page:string,current:ProtoElement){
  const found=new Map<Property11,string|number|undefined>();
  for(const {prototype} of past){
    const item=prototype.screens.find(s=>s.id===page)?.elements.find(e=>e.id===current.id);
    if(!item)break;
    for(const key of Object.keys(props11) as Property11[]){
      if(!found.has(key)&&item[key]!==current[key])found.set(key,item[key]);
    }
  }
  return found;
}
