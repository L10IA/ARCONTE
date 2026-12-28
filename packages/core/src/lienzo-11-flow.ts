import type {Prototype} from '../../contracts/src/lienzo-prototype.ts';
import {validateMap} from './lienzo-11-design.ts';
import {exampleOf,exampleTexts,contentLanguage} from './lienzo-11-example.ts';

// Escenarios cerrados de Bruma. Ningún dato de los campos de acceso llega al simulador.
export const serviceStates={
  ready:'Con reservas',empty:'Sin reservas',extreme:'Lista extensa',loading:'Cargando',
  denied:'Acceso denegado',error:'Error del servicio',offline:'Sin conexión',
} as const;
export const conditions={
  available:'Hay una reserva',confirmed:'La reserva está confirmada',empty:'La lista está vacía',
  denied:'Se denegó el acceso',offline:'No hay conexión',error:'Falló el servicio',loading:'Los datos están cargando',
} as const;
export const bookings={
  lago:{arrival:'15:00',nights:2,confirmed:true},
  bosque:{arrival:'16:30',nights:4,confirmed:false},
  mirador:{arrival:'14:00',nights:3,confirmed:true},
} as const;
export type ServiceState=keyof typeof serviceStates;
export type FlowRule={page:string;id:string;when:keyof typeof conditions;alternate:string};
export type Flow11={state:ServiceState;booking:keyof typeof bookings;rules:FlowRule[]};
export const states=Object.keys(serviceStates) as ServiceState[];
export const bookingIds=Object.keys(bookings) as Flow11['booking'][];

export function sampleFlow({state,booking}:Flow11,words=exampleTexts(contentLanguage)){
  if(state!=='ready'&&state!=='extreme'){
    const [title,info]=words.messages[state];
    return {list:[] as string[],title,info,summary:title+' · '+info,confirmed:false};
  }
  const chosen=bookings[booking];
  const list:string[]=[words.bookings[booking],...bookingIds.filter(id=>id!==booking).map(id=>words.bookings[id])];
  if(state==='extreme')for(let i=1;i<=9;i++)list.push(words.long(i));
  const title=words.bookings[booking]+' · '+chosen.nights+words.nights;
  const info=(chosen.confirmed?words.confirmed:words.pending)+words.arrival+chosen.arrival;
  return {list,title,info,confirmed:chosen.confirmed,summary:list.length+words.trips+list.join(' / ')+' · '+info};
}
export function matchesFlow(when:FlowRule['when'],flow:Flow11):boolean{
  if(when==='available')return flow.state==='ready'||flow.state==='extreme';
  if(when==='confirmed')return matchesFlow('available',flow)&&bookings[flow.booking].confirmed;
  return flow.state===when;
}

function assert(ok:unknown,reason:string):asserts ok{
  if(!ok)throw Error(reason);
}
function fields(x:unknown,keys:string[]):x is Record<string,unknown>{
  return !!x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
    Reflect.ownKeys(x).length===keys.length&&keys.every(k=>{
      const d=Object.getOwnPropertyDescriptor(x,k);
      return d?.enumerable&&'value' in d;
    });
}
const keyOf=(x:unknown,table:object)=>typeof x==='string'&&Object.hasOwn(table,x);
function routesFor(flow:Flow11,p:Prototype){
  const result=structuredClone(p);
  for(const rule of flow.rules){
    if(!matchesFlow(rule.when,flow))continue;
    const screen=result.screens.find(s=>s.id===rule.page)!;
    screen.elements.find(e=>e.id===rule.id)!.targetId=rule.alternate;
  }
  return result;
}
function bindings(flow:Flow11,p:Prototype){
  const sample=sampleFlow(flow,exampleOf(p));
  const list=[{page:'viajes',id:'detalle',text:sample.summary}];
  if(p.screens.some(s=>s.id==='reserva'))list.push({page:'reserva',id:'fechas',text:sample.title},
    {page:'reserva',id:'llegada',text:sample.info});
  return list;
}

export function validateFlow(flow:unknown,p:Prototype):asserts flow is Flow11{
  const bad='Revisa el escenario de Bruma, la reserva y las condiciones de los botones.';
  assert(fields(flow,['state','booking','rules'])&&keyOf(flow.state,serviceStates)&&keyOf(flow.booking,bookings)&&
    Array.isArray(flow.rules)&&Object.getPrototypeOf(flow.rules)===Array.prototype&&flow.rules.length<=64&&
    Reflect.ownKeys(flow.rules).length===flow.rules.length+1,bad);
  assert(p.id==='refugios','Las reservas de ejemplo solo están disponibles en Bruma.');
  validateMap(p);
  const seen=new Set<string>();
  for(let i=0;i<flow.rules.length;i++){
    const descriptor=Object.getOwnPropertyDescriptor(flow.rules,i);
    const rule:unknown=descriptor?.value;
    assert(descriptor?.enumerable&&fields(rule,['page','id','when','alternate'])&&keyOf(rule.when,conditions)&&
      typeof rule.page==='string'&&typeof rule.id==='string'&&typeof rule.alternate==='string',bad);
    const el=p.screens.find(s=>s.id===rule.page)?.elements.find(e=>e.id===rule.id);
    const key=JSON.stringify([rule.page,rule.id]);
    assert(el?.kind==='button'&&!seen.has(key),'Elige un botón del mapa y usa una sola condición por botón.');
    seen.add(key);
    assert(rule.alternate!==rule.page&&rule.alternate!==el.targetId&&p.screens.some(s=>s.id===rule.alternate),
      'Elige un destino alterno distinto de la pantalla actual y del destino habitual.');
  }
  const draft=flow as Flow11;
  for(const {page,id} of bindings(draft,p)){
    assert(p.screens.find(s=>s.id===page)?.elements.find(e=>e.id===id)?.kind==='text',
      'Falta un texto del ejemplo de reservas. Revisa las capas de Bruma.');
  }
  // Probar también las ramas que no están activas hoy, incluidas reservas aún sin confirmar.
  if(draft.rules.length)for(const state of states)for(const booking of bookingIds){
    try {validateMap(routesFor({...draft,state,booking},p));}
    catch(e){throw Error(serviceStates[state]+' · '+exampleOf(p).bookings[booking]+' · '+(e as Error).message+' Cambia la condición o el botón.');}
  }
}

// Para historial y candados, una regla inactiva también es un cambio del botón.
export function flowEffects(flow:Flow11|undefined,p:Prototype):{page:string;id:string;value:unknown}[]{
  if(flow===undefined)return [];
  return [
    ...bindings(flow,p).map(({page,id,text})=>({page,id,value:[flow.state,flow.booking,text]})),
    ...flow.rules.map(({page,id,when,alternate})=>({page,id,value:[when,alternate,matchesFlow(when,flow)]})),
  ];
}

// La entrega es una instantánea navegable. Las reglas editables quedan en la copia.
export function resolveFlow(flow:Flow11|undefined,p:Prototype):Prototype{
  if(flow===undefined)return structuredClone(p);
  validateFlow(flow,p);
  const result=routesFor(flow,p);
  for(const {page,id,text} of bindings(flow,p)){
    const s=result.screens.find(s=>s.id===page)!;
    s.elements.find(e=>e.id===id)!.text=text;
  }
  return result;
}
