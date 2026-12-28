import {validateResizeBrief} from './lienzo-11-resize.ts';
import type {PreviewStatus11} from './lienzo-11-preview.ts';
import {chatHeader} from './lienzo-11-chat.ts';
import {reviewHeader,validateReviewBrief} from './lienzo-11-specialists.ts';
import {drawingHeader} from './lienzo-11-drawing.ts';
import type {CodePort11} from './lienzo-11-code-book.ts';
import type {Sealed} from './lienzo-11-sealed.ts';
import type {Taste11} from './lienzo-11-taste.ts';
import type {Version11,Base11} from './lienzo-11-project.ts';
import type {AuthorizeProviderDispatch} from '../../agents/src/provider-account.ts';
import type {Lienzo11Ask} from '../../contracts/src/lienzo-11.ts';

export type Provider11='claude'|'codex';
export type Model11={id:string;name:string};
export type Client11={id:Provider11;name:string;available:boolean;models:Model11[]};
export type Project11={id:string;name:string;kind:'local'|'arconte'};
export type Connection11={provider:Provider11;model:string;scope:string;ticket:string;turns:number};
export type Send11={scope:string;ticket:string;prompt:string;purpose:'chat'|'drawing'|'resize'|'review';consent:true};
/** Los agentes del chat en vivo, que trabajan en el diseño abierto. */
export interface LivePort11 {
  /** El estudio ya puede atenderlos. */
  ready():Promise<void>;
  onAsk(listener:(ask:Exclude<Lienzo11Ask,{kind:'open'}>)=>void):()=>void;
  /** Un agente no está trabajando. Puede repetirse. */
  onRest(listener:(agent:string)=>void):()=>void;
  reply(id:string,json:string):Promise<void>;
}
export interface StudioPort11 {
  /** El anfitrión ya fijó el proyecto: no se eligen ni se crean destinos desde el estudio. */
  fixed?:true;
  team?:import('./lienzo-11-team.ts').TeamPort11;
  live?:LivePort11;
  /** Prueba interactiva en una ventana aislada del anfitrión. */
  preview?(raw:string,width:number):Promise<void>;
  /** Vista sin programas ni red de un HTML abierto en copia. */
  previewMarkup?(source:string,picked:number|null,width:number):Promise<void>;
  /** Preferencias cifradas de este proyecto. */
  taste?():Promise<Sealed<Taste11>>;
  saveTaste?(value:Taste11,revision:number):Promise<Sealed<Taste11>>;
  clearTaste?():Promise<void>;
  /** Código del proyecto. Solo en ARCONTE Desktop. */
  project?:CodePort11;
  networks():Promise<Array<{id:string;label:string}>>;
  shareQR(id:string,raw:string,consent:true):Promise<{image:string;state:PreviewStatus11}>;
  qrStatus():Promise<PreviewStatus11|null>;
  revokeQR():Promise<void>;
  recover():Promise<import('./lienzo-11-recovery.ts').Draft11|null>;
  backup(raw:string,page:string):Promise<number>;
  clearBackup():Promise<void>;
  clients():Promise<Client11[]>;
  models():Promise<Model11[]>;
  choose(provider:Provider11,model:string,scope:string):Promise<Connection11>;
  disconnect():Promise<void>;
  send(input:Send11):Promise<{output:string;connection:Connection11}>;
  projects(includeDesktop:boolean):Promise<Project11[]>;
  create(name:string):Promise<Project11>;
  versions(id:string):Promise<Version11[]>;
  save(id:string,raw:string,base?:Base11):Promise<Version11>;
  open(id:string,doc:string,revision:number):Promise<{raw:string;version:Version11}>;
}
export type Direct11={identity:string;label:string;turns:number;send:(prompt:string,purpose:Send11['purpose'])=>Promise<string>;stop:()=>void};

export type Runner11=(opts:{
  provider:Provider11;model:string;prompt:string;resume:string|null;signal:AbortSignal;
  authorizeDispatch:AuthorizeProviderDispatch;beforeSend:()=>void;
})=>Promise<{model:string|null;session:string|null;output:string}>;
function ensure(ok:unknown,message='Este permiso ya no está vigente. Vuelve a elegir al agente.'):asserts ok{
  if(!ok)throw Error(message);
}
const uuid=(value:unknown)=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);
const record=(o:unknown):o is Record<string,unknown>=>!!o&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype;
const allowed=(o:Record<string,unknown>,keys:string[])=>Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
export function validateDispatch(input:Send11){
  ensure(record(input)&&allowed(input,['scope','ticket','purpose','prompt','consent'])&&input.consent===true&&uuid(input.scope)&&uuid(input.ticket));
  const {purpose,prompt}=input;
  const bad='Vuelve a preparar el encargo de esta selección.';
  ensure(typeof prompt==='string'&&prompt.isWellFormed()&&prompt.length<=16000&&prompt.length>100,bad);
  if(purpose==='resize'){ensure(validateResizeBrief(prompt),bad);return;}
  const lines=prompt.split('\n');
  let body:unknown;
  try{body=JSON.parse(lines.at(-1)!);}catch{throw Error(bad);}
  ensure(record(body)&&JSON.stringify(body)===lines.at(-1)&&lines.slice(0,-1).join('\n')===({chat:chatHeader,drawing:drawingHeader,review:reviewHeader} as Record<string,string>)[purpose],bad);
  if(purpose==='review'){ensure(validateReviewBrief(body),bad);return;}
  if(purpose==='chat'){
    ensure(allowed(body,['editables','peticion'])&&typeof body.peticion==='string'&&body.peticion.trim()&&body.peticion.length<=2000&&record(body.editables),bad);
    const values=Object.entries(body.editables);
    ensure(values.length>0&&values.every(([k,v])=>k==='Tamaño 1'?Number.isInteger(v):
      typeof v==='string'&&(k==='Texto 1'?v.length<=2000:['Color 1','Fondo 1'].includes(k)&&/^(transparent|#[a-fA-F0-9]{6})$/.test(v))),bad);
  }else{
    ensure(purpose==='drawing'&&
      allowed(body,['intent','shapes'])&&typeof body.intent==='string'&&body.intent.trim()&&body.intent.length<=600&&
      Array.isArray(body.shapes)&&body.shapes.length>0&&body.shapes.length<=64,bad);
    for(const s of body.shapes)ensure(record(s)&&allowed(s,['id','rect','hint','text','to'])&&
      typeof s.id==='string'&&/^[1-8]\.\d{1,2}$/.test(s.id)&&Array.isArray(s.rect)&&s.rect.length===4&&s.rect.every((v:unknown)=>
        typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=100)&&typeof s.text==='string'&&s.text.length<=160&&
      typeof s.hint==='string'&&/^(heading|email|input|button|text|card|rect|ellipse)$/.test(s.hint)&&
      typeof s.to==='number'&&Number.isInteger(s.to)&&s.to>=0&&s.to<=8,bad);
  }
}

type PrivateThread={current:Connection11;key?:string;session:string|null};
export class DirectSession11{
  private active?:PrivateThread;
  private work?:AbortController;
  private run:Runner11;
  constructor(run:Runner11){this.run=run;}
  choose(provider:Provider11,model:string,scope:string,clients:Client11[]){
    ensure(uuid(scope)&&clients.some(c=>c.id===provider&&c.available&&c.models.some(m=>m.id===model)),
      'El cliente o el modelo ya no está disponible.');
    this.disconnect();
    const current={provider,model,scope,ticket:crypto.randomUUID(),turns:0};
    this.active={current,session:null};
    return {...current};
  }
  disconnect(){
    this.active=undefined;
    this.work?.abort();this.work=undefined;
  }
  async send(input:Send11){
    validateDispatch(input);
    return this.dispatch(input);
  }
  /** La coordinación construye la petición en Main. No se expone al puerto del documento. */
  async teamTurn(connection:Connection11,prompt:string){
    ensure(prompt.length<=16000&&prompt.isWellFormed());
    return this.dispatch({...connection,prompt,purpose:'review',consent:true});
  }
  private async dispatch(input:Send11){
    const thread=this.active;
    ensure(thread&&!this.work&&thread.current.scope===input.scope&&thread.current.ticket===input.ticket);
    const {provider,model}=thread.current;
    const control=this.work=new AbortController();
    // La revisión del permiso la hace una persona: el plazo de respuesta empieza al enviar.
    let timer=setTimeout(()=>control.abort(),600000);
    let dispatched=false,key='';
    const valid=()=>ensure(this.active===thread&&this.work===control&&!control.signal.aborted);
    try{
      const result=await this.run({
        provider,model,prompt:input.prompt,resume:thread.session,signal:control.signal,
        authorizeDispatch:async(account,signal,_destination,effective)=>{
          valid();
          ensure(!signal.aborted&&account?.key&&(!effective||effective===model)&&!key&&(!thread.key||thread.key===account.key),
            'Cambió la cuenta o el modelo. Inicia una conversación nueva.');
          key=account.key;
          return ()=>{valid();ensure(!signal.aborted&&account.key===key);};
        },
        beforeSend:()=>{
          valid();ensure(key&&!dispatched);dispatched=true;
          clearTimeout(timer);timer=setTimeout(()=>control.abort(),150000);
        }
      });
      valid();
      ensure(dispatched&&key&&result.model===model&&result.session&&(!thread.session||thread.session===result.session),
        'El cliente no confirmó el mismo modelo y conversación. Revisa la conexión antes de volver a enviar.');
      ensure(typeof result.output==='string'&&result.output.trim()&&result.output.length<=(input.purpose==='resize'?2048:input.purpose==='chat'?16384:input.purpose==='review'?8192:32768),
        'El cliente devolvió una respuesta incompleta.');
      thread.key=key;thread.session=result.session;
      thread.current={...thread.current,turns:thread.current.turns+1,ticket:crypto.randomUUID()};
      return {output:result.output,connection:{...thread.current}};
    }catch(error){
      if(this.active===thread)this.active=undefined;
      if(control.signal.aborted)throw Error('Se detuvo la espera. La respuesta ya no se usará.');
      throw error;
    }finally{clearTimeout(timer);if(this.work===control)this.work=undefined;}
  }
}
