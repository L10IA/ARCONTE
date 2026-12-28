import type {Change11,CodeView11,Detail11,Intent11} from './lienzo-11-code.ts';
import type {Problem11} from './lienzo-11-app.ts';

// Acuerdos y registro del trabajo sobre el código de un proyecto. Se guarda cifrado, sin el contenido de los archivos.
export type Lock11={component:string;kind:'content'|'style'};
export type Author11={kind:'person'|'agent';name:string};
export type Applied11={id:string;time:number;title:string;author:Author11;undone:boolean;
  files:{file:string;version:string;before:string;after:string}[]};
export type CodeBook11={locks:Lock11[];history:Applied11[]};
export type CodeState11={view:CodeView11;revision:string;
  /** Errores del código actual. Mientras existan se conserva la última vista válida, en lectura. */
  stale:Problem11[];omitted:number;locks:Lock11[];history:Applied11[]};
export type DiffLine11={kind:'same'|'add'|'remove';text:string;line:number|null};
export type Draft11={id:string;author:Author11;intents:Intent11[];changes:Change11[];files:{file:string;lines:DiffLine11[]}[]};
export type Shot11={image:string;width:number;height:number;boxes:{key:string;x:number;y:number;w:number;h:number}[]};
export type CodePort11={
  code(screen:string,states:Record<string,string|boolean|null>):Promise<CodeState11>;
  codeStamp():Promise<string>;
  codePiece(key:string,revision:string):Promise<Detail11>;
  /** Con `draft`, la pantalla como quedaría tras esa propuesta. */
  codeShot(width:number,revision:string,draft?:string):Promise<Shot11>;
  codePropose(intents:Intent11[],revision:string,original?:string):Promise<Draft11>;
  codeApply(id:string,accepted:number[]):Promise<Applied11>;
  codeDiscard(id:string):Promise<void>;
  codeUndo(id:string):Promise<Applied11>;
  codeLocks(locks:Lock11[]):Promise<Lock11[]>;
};
export const blankBook11=():CodeBook11=>({locks:[],history:[]});
const line=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max&&v.isWellFormed()&&!/[\u0000-\u001f\u007f]/.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f\d]{64}$/.test(v);
const keys=(v:unknown,names:string)=>!!v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).sort().join()===names;
export function parseLocks11(value:unknown):Lock11[]{
  if(!Array.isArray(value)||value.length>200||!value.every(l=>keys(l,'component,kind')&&line(l.component,120)&&(l.kind==='content'||l.kind==='style'))||
    new Set(value.map(l=>l.kind+l.component)).size!==value.length)throw Error('Los bloqueos contienen datos incompatibles.');
  return structuredClone(value) as Lock11[];
}
export function parseBook11(value:unknown):CodeBook11{
  const bad=()=>{throw Error('El registro de cambios contiene datos incompatibles.');};
  if(!keys(value,'history,locks'))bad();
  const {locks,history}=value as CodeBook11;
  if(!Array.isArray(history)||history.length>50)bad();
  for(const h of history)if(!keys(h,'author,files,id,time,title,undone')||!/^[\da-f-]{36}$/.test(h.id)||!Number.isSafeInteger(h.time)||!line(h.title,240)||typeof h.undone!=='boolean'||
    !keys(h.author,'kind,name')||!['person','agent'].includes(h.author.kind)||!line(h.author.name,120)||!Array.isArray(h.files)||!h.files.length||
    !h.files.every(f=>keys(f,'after,before,file,version')&&line(f.file,400)&&line(f.version,80)&&hash(f.before)&&hash(f.after)))bad();
  return {locks:parseLocks11(locks),history:structuredClone(history)};
}
/** Bloqueo que impide un cambio. El de todo el proyecto usa un componente vacío. */
export const lockFor11=(locks:Lock11[],kind:Lock11['kind'],components:Iterable<string>)=>{
  const names=new Set(['',...components]);
  return locks.find(l=>l.kind===kind&&names.has(l.component));
};
