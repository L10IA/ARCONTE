import {contentRows,placeholders11,regions11,termChange11,textProblem11,type ContentChange11,type Region11} from './lienzo-11-content.ts';
import type {FreeDoc} from './lienzo-11-free.ts';
import type {Work11} from './lienzo-11-document.ts';

// Manual de voz, glosario y traducciones. Se guardan con el documento y solo contienen texto escrito por la persona.
export const tones11=['close','neutral','formal'] as const;
export const addresses11=['any','tu','usted'] as const;
export type Term11={use:string;avoid:string[]};
export type Guide11={
  audience:string;tone:typeof tones11[number];address:typeof addresses11[number];maxWords:number;
  terms:Term11[];translations:Record<string,Partial<Record<Region11,string>>>;
};
export const blankGuide11=():Guide11=>({audience:'',tone:'neutral',address:'any',maxWords:20,terms:[],translations:{}});
const invalid='El manual de voz contiene datos incompatibles.';
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const plain=(v:unknown,keys:string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const line=(v:unknown,max:number,empty=false):v is string=>typeof v==='string'&&v.length<=max&&v.isWellFormed()&&
  (empty||!!v.trim())&&!control.test(v)&&!/[\r\n\t]/.test(v);
const lower=(s:string)=>s.normalize('NFC').trim().toLocaleLowerCase('es');
function ensure(ok:unknown,message=invalid):asserts ok{if(!ok)throw Error(message);}

export function validateGuide11(value:unknown,doc:FreeDoc):asserts value is Guide11{
  ensure(plain(value,['audience','tone','address','maxWords','terms','translations']));
  const {maxWords,terms,translations}=value;
  ensure(line(value.audience,200,true)&&tones11.some(t=>t===value.tone)&&addresses11.some(a=>a===value.address)&&
    typeof maxWords==='number'&&Number.isInteger(maxWords)&&maxWords>=6&&maxWords<=60);
  ensure(Array.isArray(terms)&&terms.length<=100,'El glosario admite hasta 100 términos.');
  const avoided=new Set<string>();
  for(const term of terms as unknown[]){
    ensure(plain(term,['use','avoid'])&&line(term.use,80)&&Array.isArray(term.avoid)&&term.avoid.length>0&&term.avoid.length<=8&&
      term.avoid.every(v=>line(v,80)),'Escribe el término recomendado y al menos una palabra que deba evitarse.');
    for(const word of term.avoid as string[]){
      ensure(!avoided.has(lower(word)),'«'+word+'» aparece dos veces en el glosario.');
      avoided.add(lower(word));
    }
  }
  for(const term of terms as Term11[])ensure(!avoided.has(lower(term.use)),'«'+term.use+'» está recomendado y también figura entre las palabras que se evitan.');
  const layers=new Set(doc.pages.flatMap(p=>p.layers.map(l=>l.id)));
  ensure(record(translations));
  for(const [id,texts] of Object.entries(translations)){
    ensure(layers.has(id)&&record(texts)&&Object.keys(texts).length>0);
    for(const [region,text] of Object.entries(texts))ensure(Object.hasOwn(regions11,region)&&typeof text==='string'&&
      text.length<=2000&&text.trim()&&text.isWellFormed()&&!control.test(text));
  }
}
/** Al borrar una capa se retiran sus traducciones. */
export function pruneGuide11(guide:Guide11|undefined,doc:FreeDoc):Guide11|undefined{
  if(!guide)return undefined;
  const ids=new Set(doc.pages.flatMap(p=>p.layers.map(l=>l.id)));
  const all=Object.entries(guide.translations),kept=all.filter(([id])=>ids.has(id));
  return kept.length===all.length?guide:{...guide,translations:Object.fromEntries(kept)};
}

const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** Coincidencias de palabra completa, sin distinguir mayúsculas. */
const words=(text:string,term:string)=>
  [...text.matchAll(new RegExp('(?<![\\p{L}\\p{N}_])'+escape(term.trim())+'(?![\\p{L}\\p{N}_])','giu'))].map(m=>m[0]);
function keepCase(found:string,use:string){
  if(found.length>1&&found===found.toLocaleUpperCase('es')&&found!==found.toLocaleLowerCase('es'))return use.toLocaleUpperCase('es');
  return /^\p{Lu}/u.test(found)?use.charAt(0).toLocaleUpperCase('es')+use.slice(1):use;
}

export type Finding11={id:string;page:string;name:string;text:string;
  kind:'term'|'address'|'length'|'shout'|'mixed'|'error'|'action';detail:string;after?:string};
const informal=/(?<!\p{L})(?:tú|te|ti|tu|tus|contigo|puedes|quieres|tienes|eres|elige|escribe|introduce|revisa|prueba|inicia|confirma)(?!\p{L})/iu;
const polite=/(?<!\p{L})(?:usted|ustedes|puede|quiere|tiene|elija|escriba|introduzca|revise|pruebe|inicie|confirme)(?!\p{L})/iu;

/** Revisión local por reglas declaradas. Señala lo que una persona debe leer y no juzga el sentido. */
export function inspectVoice11(work:Work11,guide:Guide11):Finding11[]{
  const found:Finding11[]=[],rows=contentRows(work);
  let tu=false,usted=false;
  for(const {page,layer,reason} of rows){
    const base={id:layer.id,page,name:layer.name,text:layer.text};
    for(const term of guide.terms)for(const avoid of term.avoid){
      const hits=[...new Set(words(layer.text,avoid))];
      if(!hits.length)continue;
      let after=layer.text;
      for(const hit of hits){
        // Si la palabra también forma parte de otra más larga, queda para revisión manual.
        if(after.split(hit).length-1!==words(after,avoid).filter(w=>w===hit).length){after=layer.text;break;}
        const change=termChange11(after,hit,keepCase(hit,term.use));
        if(change&&!change.problem)after=change.after;
      }
      const fixable=!reason&&after!==layer.text&&!textProblem11(layer.text,after);
      found.push({...base,kind:'term',detail:'Usa «'+term.use+'» en lugar de «'+avoid+'».',...(fixable?{after}:{})});
    }
    const a=informal.test(layer.text),b=polite.test(layer.text);
    tu||=a;usted||=b;
    if(guide.address==='tu'&&b)found.push({...base,kind:'address',detail:'El manual pide tratar de tú.'});
    if(guide.address==='usted'&&a)found.push({...base,kind:'address',detail:'El manual pide tratar de usted.'});
    for(const sentence of layer.text.split(/[.!?…\n]+/)){
      const count=sentence.trim().split(/\s+/).filter(Boolean).length;
      if(count>guide.maxWords)found.push({...base,kind:'length',detail:'Una frase tiene '+count+' palabras. El manual admite '+guide.maxWords+'.'});
    }
    const letters=layer.text.replace(/[^\p{L}]/gu,'');
    if(letters.length>8&&letters===letters.toLocaleUpperCase('es')&&letters!==letters.toLocaleLowerCase('es')||/!{2,}/.test(layer.text))
      found.push({...base,kind:'shout',detail:'Evita las mayúsculas sostenidas y las exclamaciones seguidas.'});
    if(/(?<!\p{L})(?:error \d+|código \d+|null|undefined|exception|inválid[oa]|invalid)(?!\p{L})/iu.test(layer.text))
      found.push({...base,kind:'error',detail:'Explica qué ocurrió y qué puede hacer la persona.'});
    if(layer.kind==='button'&&/^(?:ok|aceptar|sí|si|no|clic aquí|haz clic|click here|submit|enviar)$/iu.test(layer.text.trim()))
      found.push({...base,kind:'action',detail:'Nombra la acción en el botón, por ejemplo «Guardar cambios».'});
  }
  if(guide.address==='any'&&tu&&usted){
    const {page,layer}=rows.find(r=>polite.test(r.layer.text))!;
    found.push({id:layer.id,page,name:layer.name,text:layer.text,kind:'mixed',detail:'El documento mezcla el trato de tú y de usted.'});
  }
  return found;
}
/** Una sustitución por capa. Las demás aparecen al repetir la revisión. */
export function voiceFixes11(findings:Finding11[]):ContentChange11[]{
  const fixes=new Map<string,ContentChange11>();
  for(const f of findings)if(f.after&&!fixes.has(f.id))fixes.set(f.id,{id:f.id,before:f.text,after:f.after});
  return [...fixes.values()];
}

// Plantillas locales por situación. La persona las adapta antes de usarlas.
export const snippets11={
  empty:{title:'Estado vacío',tu:['Todavía no tienes {cosa}.','Cuando añadas {cosa}, aparecerá aquí.'],
    usted:['Todavía no tiene {cosa}.','Cuando añada {cosa}, aparecerá aquí.']},
  error:{title:'Mensaje de error',tu:['No pudimos guardar {cosa}. Revisa la conexión y vuelve a intentarlo.','Falta un dato en {cosa}. Complétalo para continuar.'],
    usted:['No pudimos guardar {cosa}. Revise la conexión y vuelva a intentarlo.','Falta un dato en {cosa}. Complételo para continuar.']},
  confirm:{title:'Confirmación',tu:['Listo. Guardamos {cosa}.','Vas a eliminar {cosa}. Esta acción no se puede deshacer.'],
    usted:['Listo. Guardamos {cosa}.','Va a eliminar {cosa}. Esta acción no se puede deshacer.']},
  action:{title:'Llamada a la acción',tu:['Ver {cosa}','Guardar {cosa}'],usted:['Ver {cosa}','Guardar {cosa}']},
} as const;
export type Snippet11=keyof typeof snippets11;
export function snippet11(kind:Snippet11,subject:string,address:Guide11['address']):string[]{
  const word=subject.trim();
  ensure(line(word,80)&&!/[{}]/.test(word),'Escribe de qué se trata, por ejemplo «reservas».');
  return snippets11[kind][address==='usted'?'usted':'tu'].map(s=>s.replaceAll('{cosa}',word));
}

export function setTranslation11(guide:Guide11,id:string,region:Region11,text:string):Guide11{
  const row={...guide.translations[id]};
  if(text.trim())row[region]=text;else delete row[region];
  const translations={...guide.translations,[id]:row};
  if(!Object.keys(row).length)delete translations[id];
  return {...guide,translations};
}
/** Cambios para llevar al documento los textos guardados en un idioma. Informa de lo que falta. */
export function translationChanges11(work:Work11,guide:Guide11,region:Region11){
  const changes:ContentChange11[]=[],missing:string[]=[],blocked:string[]=[];
  for(const {page,layer,reason} of contentRows(work)){
    const text=guide.translations[layer.id]?.[region],label=page+' · '+layer.name;
    if(text===undefined){missing.push(label);continue;}
    if(text===layer.text)continue;
    if(reason||textProblem11(layer.text,text))blocked.push(label);
    else changes.push({id:layer.id,before:layer.text,after:text});
  }
  return {changes,missing,blocked};
}
/** Riesgos habituales al adaptar un texto. Son señales y no sustituyen una revisión lingüística. */
export function localeNotes11(text:string,region:Region11):string[]{
  const notes:string[]=[];
  if(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(text))notes.push('La fecha con barras puede leerse en otro orden. Usa el nombre del mes.');
  if(/[$€£]\s?\d|\d\s?[$€£]/.test(text))notes.push('El símbolo de moneda puede ser ambiguo. Indica la moneda con su código.');
  if(region!=='en-US'&&/\b\d+(?:[.,]\d+)?\s?(?:mi|millas|miles|ft|pies|feet|lb|libras|pounds|°F)(?!\p{L})/iu.test(text))notes.push('La unidad no es habitual en esta región.');
  if(/[👍👌🙏✌]/u.test(text))notes.push('El gesto del emoji cambia de sentido entre culturas.');
  if(region==='ar-EG'&&/[←→‹›]/.test(text))notes.push('La flecha debe apuntar al lado contrario en lectura de derecha a izquierda.');
  let variables=0;
  try{variables=placeholders11(text).length;}catch{/* La validación del texto explica el problema. */}
  if(variables&&/\b(?:un|una|one)\b/i.test(text))notes.push('El texto combina una cantidad fija con una variable. Comprueba el plural.');
  return notes;
}
