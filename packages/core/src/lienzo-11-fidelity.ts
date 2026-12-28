import {parseFree,type FreeDoc} from './lienzo-11-free.ts';
import {piece11} from './lienzo-11-free-export.ts';
import {readMarkup11,rewriteMarkup11,styleOf11,type Node11} from './lienzo-11-markup.ts';

// Compara el diseño aprobado con un HTML que partió de él. Cada pieza se reconoce por su identificador.
export const criteria11={
  present:{name:'Piezas presentes',weight:30,keys:[] as string[]},
  text:{name:'Textos',weight:20,keys:[] as string[]},
  place:{name:'Posición y tamaño',weight:20,keys:['left','top','width','height']},
  color:{name:'Colores',weight:15,keys:['background','color','fill']},
  type:{name:'Tipografía',weight:15,keys:['font-family','font-size','font-weight','text-align']},
};
export type Criterion11=keyof typeof criteria11;
export type Deviation11={id:string;page:string;name:string;criterion:Criterion11;detail:string;repairable:boolean};
export type Fidelity11={score:number;parts:Record<Criterion11,{matched:number;total:number}>;deviations:Deviation11[];extra:number};
const limit=2;
const normal=(s:string)=>s.trim().toLowerCase().replace(/\s*,\s*/g,',').replace(/["']/g,'');
function near(a:string,b:string){
  const x=/^(-?[\d.]+)(%|cqw|px)$/.exec(a),y=/^(-?[\d.]+)(%|cqw|px)$/.exec(b);
  return x&&y&&x[2]===y[2]?Math.abs(Number(x[1])-Number(y[1]))<=.25:a===b;
}
/** La etiqueta propia del texto visible cambia según la pieza. */
const spoken=(piece:ReturnType<typeof piece11>)=>piece.tag==='input'?String(piece.attrs.placeholder??''):piece.tag==='img'?String(piece.attrs.alt??''):piece.text;

function pairs(doc:FreeDoc,source:string){
  const page=readMarkup11(source),found=new Map<string,Node11[]>();
  for(const node of page.nodes){
    const id=node.attrs.get('data-free-layer')?.value;
    if(id)found.set(id,[...found.get(id)??[],node]);
  }
  return {page,found};
}
export function fidelity11(value:FreeDoc,source:string):Fidelity11{
  const doc=parseFree(JSON.stringify(value)),{page,found}=pairs(doc,source);
  if(!found.size)throw Error('El HTML no conserva los identificadores del diseño. Usa una página que partiera del HTML de LIENZO.');
  const parts=Object.fromEntries(Object.keys(criteria11).map(k=>[k,{matched:0,total:0}])) as Fidelity11['parts'];
  const deviations:Deviation11[]=[],known=new Set<string>();
  for(const p of doc.pages)for(const l of p.layers){
    known.add(l.id);
    if(l.hidden)continue;
    const nodes=found.get(l.id)??[],node=nodes[0],base={id:l.id,page:p.name,name:l.name};
    parts.present.total++;
    if(nodes.length!==1||!node){
      deviations.push({...base,criterion:'present',detail:node?'La pieza aparece '+nodes.length+' veces.':'Falta en la implementación.',repairable:false});
      for(const key of ['text','place','color','type'] as const)parts[key].total+=key==='text'?1:criteria11[key].keys.filter(k=>k in piece11(l,doc).style).length;
      continue;
    }
    parts.present.matched++;
    const expected=piece11(l,doc),actual=styleOf11(node),same=node.tag===expected.tag;
    parts.text.total++;
    const text=node.tag==='input'?'placeholder':node.tag==='img'?'alt':'text';
    const now=text==='text'?page.value(node):page.value(node,text);
    if(now.trim()===spoken(expected).trim())parts.text.matched++;
    else deviations.push({...base,criterion:'text',detail:'«'+now.trim().slice(0,80)+'» en lugar de «'+spoken(expected).trim().slice(0,80)+'».',repairable:same&&(text!=='text'||!!node.text)});
    for(const key of ['place','color','type'] as const){
      const wrong:string[]=[];
      for(const name of criteria11[key].keys){
        if(!(name in expected.style))continue;
        parts[key].total++;
        const want=normal(expected.style[name]??''),got=normal(actual?.get(name)??'');
        if(near(want,got))parts[key].matched++;else wrong.push(name+' '+(got||'sin valor')+' → '+want);
      }
      if(wrong.length)deviations.push({...base,criterion:key,detail:wrong.slice(0,limit+2).join(' · '),repairable:same&&!!actual});
    }
  }
  const total=Object.entries(criteria11).reduce((n,[k,c])=>{
    const part=parts[k as Criterion11];
    return n+c.weight*(part.total?part.matched/part.total:1);
  },0);
  return {score:Math.floor(total),parts,deviations,extra:[...found.keys()].filter(id=>!known.has(id)).length};
}
/** Devuelve una copia del HTML con las desviaciones elegidas corregidas. Todo lo demás queda igual. */
export function repairFidelity11(value:FreeDoc,source:string,chosen:Deviation11[]):string{
  const doc=parseFree(JSON.stringify(value)),{page,found}=pairs(doc,source);
  const current=new Set(fidelity11(doc,source).deviations.filter(d=>d.repairable).map(d=>d.id+' '+d.criterion));
  if(!chosen.length||chosen.some(d=>!current.has(d.id+' '+d.criterion)))throw Error('La implementación cambió. Vuelve a compararla.');
  const edits=new Map<number,{text?:string;attrs:Record<string,string>;style:Record<string,string>}>();
  for(const deviation of chosen){
    const layer=doc.pages.flatMap(p=>p.layers).find(l=>l.id===deviation.id)!,node=found.get(deviation.id)![0]!;
    const expected=piece11(layer,doc),edit=edits.get(node.id)??{attrs:{},style:{}};
    if(deviation.criterion==='text'){
      if(node.tag==='input')edit.attrs.placeholder=spoken(expected);
      else if(node.tag==='img')edit.attrs.alt=spoken(expected);
      else edit.text=expected.text;
    }else for(const name of criteria11[deviation.criterion].keys)if(name in expected.style)edit.style[name]=expected.style[name]!;
    edits.set(node.id,edit);
  }
  const next=rewriteMarkup11(page,edits),left=new Set(fidelity11(doc,next).deviations.map(d=>d.id+' '+d.criterion));
  if(chosen.some(d=>left.has(d.id+' '+d.criterion)))throw Error('La corrección no dejó la pieza como en el diseño. La copia se descarta.');
  return next;
}
