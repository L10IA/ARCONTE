import {voices,type Direction11,type Voice} from './lienzo-11-options.ts';

// Memoria de preferencias de un proyecto. Las reglas las escribe la persona. Las sugerencias se calculan
// cada vez a partir de sus decisiones, nombran las que las respaldan y nunca sustituyen a una regla.
export const ruleKinds11={brand:'Marca',tone:'Tono',visual:'Estilo visual',content:'Contenido'} as const;
export type RuleKind11=keyof typeof ruleKinds11;
export type Rule11={id:string;kind:RuleKind11;text:string;time:number;from?:string};
export type Traits11={color?:string;radius?:number;font?:string};
export type Decision11={id:string;time:number;title:string;outcome:'accepted'|'rejected';reason:string;origin:string;traits:Traits11};
export type Taste11={remember:boolean;direction?:Direction11;rules:Rule11[];decisions:Decision11[];forgotten:string[]};
export type Inference11={id:string;text:string;because:string[];direction:Partial<Direction11>;
  /** Regla explícita que ya decide lo mismo. La sugerencia queda sin efecto. */
  overruled?:string};
export const blankTaste11=():Taste11=>({remember:true,rules:[],decisions:[],forgotten:[]});

const invalid='Las preferencias contienen datos incompatibles.';
const control=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
function ensure(ok:unknown,message=invalid):asserts ok{if(!ok)throw Error(message);}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const only=(v:unknown,keys:string[],optional:string[]=[]):v is Record<string,unknown>=>record(v)&&
  keys.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>keys.includes(k)||optional.includes(k));
const line=(v:unknown,max:number,empty=false):v is string=>typeof v==='string'&&v.length<=max&&v.isWellFormed()&&(empty||!!v.trim())&&!control.test(v);
const id=(v:unknown)=>typeof v==='string'&&/^[0-9a-f-]{36}$/.test(v);
const time=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
const color=(v:unknown)=>v===undefined||typeof v==='string'&&/^#[a-f\d]{6}$/i.test(v);
const radius=(v:unknown)=>v===undefined||Number.isInteger(v)&&Number(v)>=0&&Number(v)<=32;

export function parseTaste11(value:unknown):Taste11{
  ensure(only(value,['remember','rules','decisions','forgotten'],['direction'])&&typeof value.remember==='boolean');
  const {direction:d,rules,decisions,forgotten}=value;
  if(d!==undefined)ensure(only(d,['voice'],['color','origin','radius'])&&Object.hasOwn(voices,String(d.voice))&&color(d.color)&&radius(d.radius)&&
    (d.origin===undefined||d.origin==='sample'||d.origin==='manual'));
  ensure(Array.isArray(rules)&&rules.length<=60,'Guarda hasta 60 reglas por proyecto.');
  for(const r of rules as unknown[])ensure(only(r,['id','kind','text','time'],['from'])&&id(r.id)&&Object.hasOwn(ruleKinds11,String(r.kind))&&line(r.text,240)&&
    time(r.time)&&(r.from===undefined||line(r.from,80)),'Escribe cada regla en una línea de hasta 240 caracteres.');
  ensure(Array.isArray(decisions)&&decisions.length<=200);
  for(const r of decisions as unknown[])ensure(only(r,['id','time','title','outcome','reason','origin','traits'])&&id(r.id)&&time(r.time)&&line(r.title,160)&&
    (r.outcome==='accepted'||r.outcome==='rejected')&&line(r.reason,240,true)&&line(r.origin,80)&&only(r.traits,[],['color','radius','font'])&&
    color(r.traits.color)&&radius(r.traits.radius)&&(r.traits.font===undefined||line(r.traits.font,60)),'Escribe el motivo en una línea de hasta 240 caracteres.');
  ensure(Array.isArray(forgotten)&&forgotten.length<=60&&forgotten.every(k=>typeof k==='string'&&/^[a-z]+:[\w #-]{1,60}$/.test(k)));
  const ids=[...rules,...decisions].map(r=>(r as {id:string}).id);
  ensure(new Set(ids).size===ids.length);
  return structuredClone(value) as Taste11;
}

/** Las 200 decisiones más recientes bastan para las sugerencias. Las anteriores se retiran. */
export function decide11(taste:Taste11,entry:Pick<Decision11,'title'|'outcome'|'origin'>&{reason?:string;traits?:Traits11}):Taste11{
  if(!taste.remember)return taste;
  const clean=(s:string,max:number)=>s.replace(/\s+/g,' ').trim().slice(0,max).toWellFormed();
  const made:Decision11={id:crypto.randomUUID(),time:Date.now(),title:clean(entry.title,160)||'Propuesta',outcome:entry.outcome,
    origin:clean(entry.origin,80),reason:clean(entry.reason??'',240),traits:entry.traits??{}};
  return {...taste,decisions:[...taste.decisions,made].slice(-200)};
}

const corners=[['rectas',0,4,0],['suaves',5,15,8],['redondas',16,32,24]] as const;
const corner=(n:number)=>corners.find(([,a,b])=>n>=a&&n<=b)!;
const fonts:Record<string,Voice>={'Trebuchet MS':'close',Georgia:'editorial',Arial:'direct'};
/**
 * Sugerencias con procedencia. Hacen falta dos decisiones aceptadas con el mismo rasgo, que sean mayoría
 * entre las seis últimas, y ninguna negativa posterior sobre ese rasgo.
 */
export function inferences11(taste:Taste11):Inference11[]{
  const list:Inference11[]=[];
  function study(prefix:string,read:(t:Traits11)=>string|undefined,build:(key:string)=>Pick<Inference11,'text'|'direction'>,rule?:string){
    const rows=taste.decisions.map(d=>({d,key:read(d.traits)})).filter(r=>r.key!==undefined).slice(-6);
    const keys=new Set(rows.map(r=>r.key!));
    for(const key of keys){
      const same=rows.filter(r=>r.key===key),yes=same.filter(r=>r.d.outcome==='accepted'),total=rows.filter(r=>r.d.outcome==='accepted').length;
      const id=prefix+':'+key;
      if(yes.length<2||yes.length*2<=total||same.at(-1)!.d.outcome==='rejected'||taste.forgotten.includes(id))continue;
      list.push({id,because:yes.map(r=>r.d.id),...build(key),...(rule?{overruled:rule}:{})});
    }
  }
  const d=taste.direction;
  study('radio',t=>t.radius===undefined?undefined:corner(t.radius)[0],key=>({text:
    key==='rectas'?'Sueles elegir esquinas rectas.':key==='suaves'?'Sueles elegir esquinas suaves.':'Sueles elegir esquinas redondas.',
    direction:{radius:corners.find(c=>c[0]===key)![3]}}),d?.radius===undefined?undefined:'Esquinas de '+d.radius+' px');
  study('letra',t=>t.font&&fonts[t.font]?t.font:undefined,key=>({text:'Sueles elegir títulos en '+key+'.',direction:{voice:fonts[key]!}}),
    d&&d.voice!=='original'?'Tono '+voices[d.voice].toLowerCase():undefined);
  study('color',t=>t.color?.toLowerCase(),key=>({text:'Sueles elegir '+key+' como color principal.',direction:{color:key}}),d?.color?'Principal '+d.color:undefined);
  return list;
}
export type Used11={direction?:Direction11;notes:string[]};
/** Dirección que reciben las alternativas, con el motivo de cada valor. La regla escrita va siempre primero. */
export function direction11(taste:Taste11):Used11{
  const own=taste.direction,found=taste.remember?inferences11(taste).filter(i=>!i.overruled):[];
  const notes:string[]=[];
  if(own){
    if(own.voice!=='original')notes.push('Tono '+voices[own.voice].toLowerCase()+' · Regla tuya');
    if(own.color)notes.push('Principal '+own.color+' · Regla tuya');
    if(own.radius!==undefined)notes.push('Esquinas de '+own.radius+' px · Regla tuya');
  }
  for(const i of found)notes.push(i.text+' · Deducido de '+i.because.length+' decisiones');
  if(!own&&!found.length)return {notes};
  const direction:Direction11={voice:'original'};
  for(const i of found)Object.assign(direction,i.direction);
  if(own)for(const [k,v] of Object.entries(own))if(v!==undefined&&!(k==='voice'&&v==='original'))Object.assign(direction,{[k]:v});
  return {direction,notes};
}
/** Olvidar una sugerencia conserva las decisiones que la originaron. */
export const forget11=(taste:Taste11,id:string):Taste11=>taste.forgotten.includes(id)?taste:{...taste,forgotten:[...taste.forgotten,id].slice(-60)};
/** Lo que lee un agente: reglas de la persona y motivos de rechazo recientes. Sin fechas ni identificadores. */
export function tasteBrief11(taste:Taste11):string[]{
  const rules=taste.rules.map(r=>ruleKinds11[r.kind]+': '+r.text);
  const avoid=taste.remember?taste.decisions.filter(d=>d.outcome==='rejected'&&d.reason).slice(-5).map(d=>'Se rechazó antes: '+d.reason):[];
  return [...direction11(taste).notes,...rules,...avoid].slice(0,30);
}
