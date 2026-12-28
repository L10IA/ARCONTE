import { ModelLabel } from '../ui/model-identity.tsx';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import type {Lienzo11Agent,Lienzo11Reply} from '../../../../../packages/contracts/src/lienzo-11.ts';
import type {DesignWorld} from '../../../../../packages/core/src/lienzo-11-agent.ts';
import {restore11,serve11,type Story11} from '../../../../../packages/core/src/lienzo-11-desk.ts';
import type {LivePort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import type {StudioSource} from '../../../../../packages/core/src/lienzo-11-document.ts';
import type {FreeDoc,FreePage} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {tally11,type Change11,type DesignLog11} from '../../../../../packages/core/src/lienzo-11-live.ts';
import {cleanImage} from './photo.ts';

export const person11={id:'persona',name:'La persona'};
/** Dónde trabaja un agente. `turn` cambia con cada petición suya. */
export type Hand11={agent:Lienzo11Agent;page:string;layers:string[];turn:string};
type Desk={
  story:Story11;
  /** El estudio está leyendo un archivo y su documento todavía no se puede cambiar. */
  busy:boolean;
  unused:DesignWorld['unused'];
  held:(layer:string,key:string)=>boolean;
  /** `page` es dónde trabajó el agente. */
  weave:(story:Story11,said:string,page?:string)=>void;
  begin:(doc:FreeDoc,said:string)=>void;
};
/** Cuánto se muestra a un agente tras su último paso: mientras trabaja y cuando ya terminó. */
const around=45_000,after=3_000,maxPhoto=8*1024*1024;

function said(name:string,changes:readonly Change11[],pages:string[]){
  const {added,changed,removed}=tally11(changes),n=added+changed+removed;
  if(!pages.length)return `${name} cambió el diseño.`;
  const where=pages.length===1?`«${pages[0]}»`:`${pages.length} pantallas`;
  if(!n)return `${name} cambió ${where}.`;
  if(n===added)return n===1?`${name} añadió una pieza en ${where}.`:`${name} añadió ${n} piezas en ${where}.`;
  if(n===removed)return n===1?`${name} quitó una pieza de ${where}.`:`${name} quitó ${n} piezas de ${where}.`;
  return n===1?`${name} cambió una pieza en ${where}.`:`${name} cambió ${n} piezas en ${where}.`;
}

/** Atiende a los agentes del chat en vivo, de uno en uno, sobre lo que la persona tiene delante. */
export function useHands11(live:LivePort11|undefined,source:StudioSource|undefined,log:DesignLog11,desk:Desk){
  const latest=useRef(desk),waiting=useRef<(()=>void)[]>([]);
  const [hands,show]=useState<Hand11[]>([]);
  useLayoutEffect(()=>{
    latest.current=desk;
    if(!desk.busy)for(const go of waiting.current.splice(0))go();
  });
  useEffect(()=>{
    if(!live||!source)return;
    const timers=new Map<string,number>(),resting=new Set<string>();
    let started:{by:string;name:string;page:string}|undefined;
    const leave=(id:string,delay:number)=>{
      clearTimeout(timers.get(id));
      timers.set(id,window.setTimeout(()=>{timers.delete(id);show(list=>list.filter(hand=>hand.agent.id!==id));},delay));
    };
    const free=async()=>{while(latest.current.busy)await new Promise<void>(go=>{waiting.current.push(go);});};
    async function attend(ask:Parameters<Parameters<LivePort11['onAsk']>[0]>[0]):Promise<Lienzo11Reply>{
      const photos=new Map<string,string|Error>();
      if(ask.kind==='tool')for(const [file,photo] of ask.photos){
        photos.set(file,'problem' in photo?Error(photo.problem):
          await cleanImage(new Blob([photo.data as Uint8Array<ArrayBuffer>],{type:photo.type}),maxPhoto).catch(()=>Error('LIENZO no pudo leer esa imagen. Prueba con otra o redúcela.')));
      }
      await free();
      // Desde aquí hasta que se pinta no hay pausas: nadie más puede cambiar el documento.
      const {story,unused,held,weave,begin}=latest.current;
      if(ask.kind==='apply'){
        const {reply,story:next}=restore11(story,ask.changes,source!);
        if(next){log.note(person11,reply.changes!);flushSync(()=>weave(next,'Cambio aplicado desde el chat.'));}
        return reply;
      }
      const {agent,id}=ask;
      // El turno de quien empezó el diseño dura lo que se le ve en él.
      const begun=started&&started.by!==agent.id&&timers.has(started.by)&&story.shot.doc.pages.some(p=>p.id===started!.page)?started.name:undefined;
      const {reply,story:next,blank,page,layers}=serve11(story,agent,ask.tool,ask.input,{source:source!,log,held,unused,begun,photo:file=>{
        const photo=photos.get(file);
        if(typeof photo==='string')return photo;
        throw photo??Error('No se pudo leer esa imagen.');
      }});
      if(blank){flushSync(()=>begin(blank,`${agent.name} empezó «${blank.name}».`));log.saw(agent.id);started={by:agent.id,name:agent.name,page:blank.start};}
      if(next)flushSync(()=>weave(next,said(agent.name,reply.changes!,Object.values(reply.pages!)),page));
      if(page??blank){
        show(list=>[...list.filter(hand=>hand.agent.id!==agent.id),{agent,page:page??blank!.start,layers,turn:id}]);
        resting.delete(agent.id);
        leave(agent.id,around);
      }
      return reply;
    }
    let queue=Promise.resolve();
    const off=live.onAsk(ask=>{
      queue=queue.then(()=>attend(ask)).catch(():Lienzo11Reply=>({text:'LIENZO no pudo completar la petición. Vuelve a leer el diseño.',isError:true}))
        .then(reply=>live.reply(ask.id,JSON.stringify(reply))).catch(()=>{});
    });
    const rest=live.onRest(id=>{if(timers.has(id)&&!resting.has(id)){resting.add(id);leave(id,after);}});
    void live.ready().catch(()=>{});
    return ()=>{off();rest();for(const timer of timers.values())clearTimeout(timer);};
  },[live,source,log]);
  return hands;
}

/** Contorno y nombre sobre lo que cada agente acaba de tocar. */
export function HandMarks({hands,page}:{hands:readonly Hand11[];page:FreePage}){
  return hands.filter(hand=>hand.page===page.id).map(({agent,layers,turn})=>{
    const list=page.layers.filter(l=>!l.hidden&&layers.includes(l.id)).slice(0,40);
    const first=list.reduce((a,l)=>!a||l.y<a.y?l:a,list[0]);
    return list.map(l=><div key={turn+l.id} className="fs-hand" data-agent={agent.provider} aria-hidden="true"
      style={{left:l.x,top:l.y,width:l.w,height:l.h}}>{l===first&&<b><ModelLabel id={agent.provider}>{agent.name}</ModelLabel></b>}</div>);
  });
}
/** Quién trabaja en otra pantalla, con un salto hasta ella. */
export function HandsAway({hands,page,pages,go}:{hands:readonly Hand11[];page:string;pages:readonly FreePage[];go:(page:string)=>void}){
  const away=hands.flatMap(hand=>{const place=pages.find(p=>p.id===hand.page);return place&&place.id!==page?[{hand,place}]:[];});
  return away.length>0&&<div className="fs-away">{away.map(({hand:{agent},place})=>
    <button key={agent.id} data-agent={agent.provider} onClick={()=>go(place.id)}><span><ModelLabel id={agent.provider}>{agent.name}</ModelLabel> está en «{place.name}»</span></button>)}</div>;
}
