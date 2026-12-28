import type {BrandKit,Prototype} from '../../contracts/src/lienzo-prototype.ts';
import type {Copy11} from './lienzo-11-copy.ts';
import {defaults,validateDesign,type Design11} from './lienzo-11-design.ts';

export type Voice='original'|'close'|'editorial'|'direct';
export type Direction11={voice:Voice;color?:string;origin?:'sample'|'manual';radius?:number};
export const voices={original:'Sin preferencia',close:'Cercana',editorial:'Editorial',direct:'Directa'};
export const voiceRules={
  original:'Respeta la tipografía de cada propuesta.',
  close:'Un título humanista y esquinas suaves acercan la marca.',
  editorial:'Títulos con remates y esquinas discretas dan protagonismo a la lectura.',
  direct:'Títulos sin remates y ángulos rectos simplifican los controles.'
};
export type Variant11={name:string;benefit:string;risk:string;design:Design11;edits:number;hidden:boolean};
const night='Noche';
const recipes=[
  ['Fiordo','Escoge tonos fríos para separar acción y paisaje.','Compara el azul con las fotografías del viaje.','#164b78','#e7b15c','#f1f7fb','#122c43','Segoe UI','Trebuchet MS',12],
  ['Arcilla','Destaca la reserva con una llamada cálida.','Los botones terrosos pueden parecer alertas.','#883a23','#e9a66d','#fff5e8','#45251c','Verdana','Georgia',22],
  [night,'Reduce la superficie luminosa en ambientes oscuros.','Comprueba el logotipo en fondos oscuros.','#c3dd8b','#f7c480','#162820','#ecfae8','Segoe UI','Georgia',14],
  ['Tinta','Refuerza el contraste con títulos de revista.','Los remates pueden perder definición en tamaños pequeños.','#232329','#b4bfeb','#fcfbf7','#1c1b20','Arial','Georgia',0],
  ['Lavanda','Suaviza la interfaz con acentos violetas.','Conviene revisar los estados de error junto al violeta.','#644696','#f2a8bc','#f8f5ff','#34224e','Trebuchet MS','Verdana',30],
] as const;
export function options11(brand:BrandKit,current:Design11|undefined,memory?:Direction11):Variant11[]{
  return recipes.map(([name,benefit,risk,primary,accent,background,ink,font,headingFont,radius])=>{
    const d=structuredClone(current??defaults(brand));
    d.mode=name===night?'dark':'light';
    d[d.mode]={primary:memory?.color??primary,accent,background,ink};
    d.font=font;
    const style=memory?.voice??'original';
    const rule={close:['Trebuchet MS',20],editorial:['Georgia',6],direct:['Arial',0],original:[headingFont,radius]} as const;
    d.headingFont=rule[style][0];
    d.radius=memory?.radius??rule[style][1];
    validateDesign(d);
    return {name,benefit,risk,design:d,edits:0,hidden:false};
  });
}
export function iterate11(variants:Variant11[],index:number,action:'hide'|'show'|{color?:string;radius?:number}){
  if(!variants[index])throw Error('Elige una propuesta existente.');
  if(action==='hide'&&variants.filter(v=>!v.hidden).length<=1)throw Error('Conserva al menos una alternativa.');
  return variants.map((v,i)=>{
    if(i!==index)return v;
    if(typeof action==='string')return {...v,hidden:action==='hide'};
    const design=structuredClone(v.design);
    if(action.color!==undefined)design[design.mode].primary=action.color;
    if(action.radius!==undefined)design.radius=action.radius;
    validateDesign(design);
    return {...v,design,edits:v.edits+1};
  });
}

export function sampleColor(pixels:Uint8ClampedArray){
  const totals=new Map<number,{n:number;r:number;g:number;b:number}>();
  for(let i=0;i+3<pixels.length;i+=4){
    if(pixels[i+3]!<180)continue;
    const r=pixels[i]!,g=pixels[i+1]!,b=pixels[i+2]!;
    const key=(r>>5)*64+(g>>5)*8+(b>>5);
    const bin=totals.get(key)??{n:0,r:0,g:0,b:0};
    bin.n++;bin.r+=r;bin.g+=g;bin.b+=b;
    totals.set(key,bin);
  }
  const main=[...totals.values()].sort((a,b)=>b.n-a.n)[0];
  if(!main)throw Error('Elige una imagen con áreas visibles.');
  return '#'+[main.r,main.g,main.b].map(v=>Math.round(v/main.n).toString(16).padStart(2,'0')).join('');
}
export function summarize11(d:Design11,base:Design11,p:Prototype){
  const a=d[d.mode],b=base[base.mode];
  const fields=[['Principal',a.primary,b.primary],['Acento',a.accent,b.accent],['Fondo',a.background,b.background],
    ['Texto',a.ink,b.ink],['Título',d.headingFont,base.headingFont],['Cuerpo',d.font,base.font],
    ['Radio',d.radius,base.radius],['Tema',d.mode==='light'?'Claro':'Oscuro',base.mode==='light'?'Claro':'Oscuro']];
  const changed=fields.filter(([,x,y])=>x!==y).map(([name,x,y])=>name+' · '+y+' → '+x);
  const buttons=p.screens.flatMap(s=>s.elements.filter(e=>e.kind==='button'));
  return {changed,inherited:buttons.filter(b=>!b.fill).length,exceptions:buttons.filter(b=>b.fill).length};
}

// Compare the entire behavioral payload, including links, fields and service scenarios.
// A style operation cannot smuggle new roles or paths through an extra property.
export function assertStyleOnly(before:Copy11,after:Copy11,scope:'theme'|'layers'|'library'){
  const locked=(copy:Copy11)=>{
    const {design,library,prototype,...other}=copy;
    const value=scope==='layers'?{...prototype,screens:prototype.screens.map(s=>({...s,
      elements:s.elements.map(({fill,fontSize,...el})=>el)}))}:prototype;
    return JSON.stringify([value,other,scope==='layers'?design:null,scope==='library'?null:library]);
  };
  if(locked(before)!==locked(after))throw Error('Una edición visual no puede cambiar rutas, datos, permisos ni contenido.');
}
