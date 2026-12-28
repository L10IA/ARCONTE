import {useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode,type CSSProperties,type PointerEvent,type RefObject} from 'react';
import {blankFree,freeLayer,clonePage,wordless11,removePage,parseFree,issuesFree,
  type FreeKind,type FreeLayer,type FreePage,type FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import {freeHTML,freeSVG} from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import {freeHelp,type FreeTopic} from './free-guidance.ts';
import {styleAdditions,emptyContext,maintainPaths,layerBinding,parseUnited,writeUnited,brumaWork,type StudioSource,type Context11,type Work11,type Proposal11} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {led11,type Shot11,type Story11} from '../../../../../packages/core/src/lienzo-11-desk.ts';
import {DesignLog11,diff11} from '../../../../../packages/core/src/lienzo-11-live.ts';
import {HandMarks,HandsAway,person11,useHands11} from './live-hands.tsx';
import {openGuideEvent,takeGuideRequest} from '../ui/product-catalog.ts';
import {readProject} from './archive.ts';
import {cleanImage} from './photo.ts';
import type {StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import type {Binding11} from './connected-studio.tsx';
import {useRecovery11,type Resume11} from './recovery-studio.ts';
import {StudioTools} from './studio-tools.tsx';
import {OpenTrial,StaticPage,TrialHost,trialWidth,type Trial11} from './trial.tsx';
import {EffectsPanel,VectorPanel} from './effects-panel.tsx';
import {Field,Tone} from './fields.tsx';
import {PieceLook} from './piece-look.tsx';
import {AlignButtons,ArrangePanel,CopyTo,Guides} from './arrange-panel.tsx';
import {Overview} from './overview.tsx';
import {arrange11,copy11,drop11,restyle11,shift11,within11,type Action11,type Batch11} from '../../../../../packages/core/src/lienzo-11-arrange.ts';
import {projectDrag11,type Drag11,type DragPreview11} from './free-gesture.ts';
import './free-studio.css';
import './motion-studio.css';

const names={heading:'Título',text:'Texto',button:'Botón',email:'Correo',input:'Campo',card:'Tarjeta',rect:'Rectángulo',ellipse:'Elipse',image:'Imagen',path:'Trazo'};
const symbols={
  heading:'M4 5v14M20 5v14M4 12h16',text:'M4 7V4h16v3M12 4v16M9 20h6',
  button:'M12 17H5q-2 0-2-2V9q0-2 2-2h14q2 0 2 2v4M15 12l1 9 2-3 4-1Z',
  email:'M3 5h18v14H3zM3 6l9 7 9-7',input:'M9 7H3v10h6M15 7h6v10h-6M10 4h4M12 4v16M10 20h4',
  card:'M3 4h18v16H3zM3 9h18M7 14h4',rect:'M4 4h16v16H4z',ellipse:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  image:'M3 4h18v16H3zM3 16l5-5 4 4 4-5 5 6M7 8h1',path:'M3 17C7 4 11 4 13 12s5 7 8-5',undo:'M9 5 3 11l6 6M4 11h11q6 0 6 7',
  redo:'M15 5l6 6-6 6M20 11H9q-6 0-6 7',play:'M6 4v16l14-8Z',plus:'M4 12h16M12 4v16',
  copy:'M8 8h12v13H8zM5 16H3V3h12v2',remove:'M4 6h16M9 3h6M6 6l1 15h10l1-15M10 10v7M14 10v7',
  down:'M12 4v16m-6-6 6 6 6-6',up:'M12 20V4m-6 6 6-6 6 6',lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
  unlock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0',eye:'M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hidden:'M3 3l18 18M3 12q3 5 9 6M8 7q8-4 13 5M5 8l-3 4',
  export:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',pages:'M5 3h10l4 4v14H5Z M14 3v6h5',
  logo:'M6 3H2v18h4M18 3h4v18h-4M6 16l6-10 6 10M11 15h2v2h-2Z'
};
function Glyph({k}:{k:keyof typeof symbols}){
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={symbols[k]}/></svg>;
}
type Shot=Shot11;
const context=(topic:FreeTopic)=>({'data-free-help':topic});
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,Math.round(n)));
/** Lo que cambia un gesto. El resto de la pieza puede haberlo cambiado un agente mientras tanto. */
const shape=({x,y,w,h,points}:FreeLayer)=>({x,y,w,h,...(points&&{points})});
function example(photo?:string):FreeDoc{
  const doc=blankFree(390,740);
  doc.name='Refugio Norte';
  const a=doc.pages[0]!,b={...a,layers:[],id:crypto.randomUUID(),name:'Confirmación'};
  doc.pages.push(b);
  const add=(p:FreePage,k:FreeKind,x:number,y:number,w:number,h:number,text:string,style:Partial<FreeLayer>={})=>
    p.layers.push({...freeLayer(k,p,doc),x,y,w,h,text,...style});
  for(const p of doc.pages){
    p.bg='#fbf7ed';
    add(p,'ellipse',24,27,20,20,'',{fill:'#e2874d',name:'Sol'});
    add(p,'heading',54,20,286,34,'REFUGIO  /  NORTE',{size:14,color:'#235245',name:'Marca'});
    if(photo)add(p,'image',24,70,342,218,'Una cabaña junto a un lago entre montañas',{src:photo,name:'Paisaje',radius:18});
    else add(p,'rect',24,70,342,218,'',{fill:'#235245'});
  }
  add(a,'heading',24,306,342,89,'Escápate a la\nmontaña',{size:37});
  add(a,'text',24,407,338,55,'Dos noches frente al lago. Déjanos un correo de prueba para ver la confirmación.',{size:16});
  add(a,'email',24,493,342,51,'Correo electrónico',{required:true});
  add(a,'button',24,562,342,55,'Reservar una visita  →',{target:b.id});
  add(a,'text',24,636,342,48,'Ejercicio local · Usa un correo ficticio',{size:13,align:'center'});
  add(b,'heading',24,311,342,78,'¡Nos vemos en el lago!',{size:32});
  add(b,'card',24,405,342,92,'Tu visita de ejemplo\nSábado a las 10:30',{size:18});
  add(b,'button',24,562,342,55,'Volver al inicio',{target:a.id});
  return doc;
}
function saveFile(body:string,name:string,type:string){
  const a=document.createElement('a');
  a.download=name;a.href=URL.createObjectURL(new Blob([body],{type}));
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
function Popup({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=ref.current!,prev=document.activeElement;
    el.showModal();
    return ()=>{el.close();if(prev instanceof HTMLElement)prev.focus({preventScroll:true});};
  },[]);
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();close();}} aria-label={title}>
    <div className="fs-row"><h2>{title}</h2><button onClick={close} aria-label="Cerrar ventana">Cerrar ×</button></div>
    {children}
  </dialog>;
}
/** Versión del proyecto con la que empieza el estudio. */
export type Opened11={work:Work11;entry:Binding11};
/** Pantallas a las que llevar a la persona: vale la primera que exista. Se atiende una vez. */
export type GoTo11={pages:string[];done:()=>void};
type Panel='new'|'open'|'help'|'play'|'export'|'delete'|'overview';
type Band={pointer:number;x:number;y:number;keep:string[]};
export function FreeStudio({photo,bruma,onDirty,studio,request,port,recovery,opened,notice,leave,goTo}:{goTo?:GoTo11;opened?:Opened11;notice?:string;leave?:RefObject<(()=>Promise<boolean>)|undefined>;recovery?:Resume11;photo?:string;bruma:()=>void;onDirty:(dirty:boolean)=>void;studio?:StudioSource;port?:StudioPort11;request?:(s:string)=>Promise<string>}){
  const initialBruma=()=>brumaWork({prototype:studio!.template,locks:[],groups:{}},studio!);
  const [binding11,bind]=useState<Binding11|undefined>(opened?.entry);
  // `version` cuenta los cambios de la persona y `edits`, los de los agentes.
  const [version,advance]=useState(1),[edits,count]=useState(0);
  const [log]=useState(()=>new DesignLog11()),[untouched,touch]=useState(!recovery?.work&&!opened);
  const [session,resetSession]=useState(0);
  const [shot,setShot]=useState<Shot>(()=>{
    if(recovery?.work)return recovery.work;
    const work=opened?opened.work:studio?initialBruma():{doc:example(photo),meta:emptyContext()};
    return {...work,page:work.doc.start,pick:work.doc.pages[0]!.layers.find(l=>l.kind==='button')?.id};
  });
  const binding=layerBinding(shot.meta,shot.pick);
  const [incoming,loadMeta]=useState<Context11>();
  const {doc,page:pageId,pick}=shot;
  const page=doc.pages.find(p=>p.id===pageId)!;
  const layer=page.layers.find(l=>l.id===pick);
  // La selección múltiple pertenece a la pieza principal: al elegir otra deja de valer.
  const [extra,gather]=useState<{anchor?:string;ids:string[]}>({ids:[]});
  const group=useMemo(()=>layer&&extra.anchor===layer.id?page.layers.filter(l=>l===layer||extra.ids.includes(l.id)):layer?[layer]:[],[page,layer,extra]);
  const many=group.length>1;
  const [past,prev]=useState<Shot[]>([]),[future,next]=useState<Shot[]>([]);
  const [panel,show]=useState<Panel>(),[topic,guide]=useState<FreeTopic>('start'),[answer,respond]=useState<number>();
  const [section,tab]=useState<'insert'|'layers'>('insert');
  const [drawer,expand]=useState<'left'|'right'>();
  const [ready,candidate]=useState<FreeDoc>();
  const [status,tell]=useState(notice?notice:recovery?.work?'Se recuperó una copia independiente. Guarda el editable o elige el proyecto de destino.':opened?opened.entry.project.name+' · Versión '+opened.entry.version.revision+' abierta':studio?'Edita Bruma, dibuja un boceto o pulsa Nuevo para empezar en blanco.':'Edita el ejemplo o pulsa Nuevo para empezar en blanco.');
  const [smart,aim]=useState(true),[preview,showDrag]=useState<DragPreview11>();
  const {moving,shift,aid}=preview??{};
  const [band,frame]=useState<{x:number;y:number;w:number;h:number}>(),lasso=useRef<Band|undefined>(undefined),board=useRef<HTMLDivElement>(null);
  const [scale,zoom]=useState(0),[snap,grid]=useState(false),[run,repeat]=useState(0);
  const [space,measure]=useState({w:480,h:750,narrow:false});
  const [node,point]=useState(-1);
  const [loading,wait]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const drag=useRef<Drag11|undefined>(undefined),area=useRef<HTMLDivElement>(null);
  const opener=useRef<HTMLInputElement>(null),pictures=useRef<HTMLInputElement>(null),editor=useRef<HTMLTextAreaElement>(null);
  const [saved,mark]=useState<FreeDoc|undefined>(recovery?.work?undefined:doc);
  const dirty=doc!==saved;
  const protection=useRecovery11(port,studio,shot,dirty,session,recovery);
  useLayoutEffect(()=>{
    if(!leave)return;
    leave.current=protection.flush;
    return ()=>{leave.current=undefined;};
  });
  const trial=useMemo<Trial11|undefined>(()=>port?.preview&&studio?
    async(work,first,width)=>port.preview!(writeUnited({doc:{...work.doc,start:first},meta:work.meta},studio),width):undefined,[port,studio]);
  const issues=useMemo(()=>issuesFree(doc),[doc]);
  const factor=scale||Math.max(.1,Math.min((space.w-50)/doc.w,(space.h-78)/doc.h,1.35));
  const coalesce=useRef({key:'',time:0});
  const [message,error]=useState('');
  function fail(e:unknown){error(e instanceof Error?e.message:'No se pudo completar la operación.');}
  const close=()=>{show(undefined);error('');candidate(undefined);loadMeta(undefined);};
  const open=(id:Panel)=>{error('');show(id);};
  function ask(k:FreeTopic){guide(k);respond(undefined);open('help');}
  const info=(k:FreeTopic)=><button className="fs-help" title={freeHelp[k].hint} aria-label={'Guía · '+freeHelp[k].title} {...context(k)} onClick={()=>ask(k)}>?</button>;
  const icon=(k:keyof typeof symbols,label:string,fn:()=>void,disabled=false)=><button title={label} aria-label={label} disabled={disabled} onClick={fn}><Glyph k={k}/></button>;
  useLayoutEffect(()=>{
    const item=area.current!;
    // Oculto no mide nada: al volver a la vista se conserva el tamaño que tenía.
    const ro=new ResizeObserver(()=>{if(item.clientWidth)measure({w:item.clientWidth,h:item.clientHeight,narrow:root.current!.clientWidth<=980});});
    ro.observe(item);ro.observe(root.current!);return ()=>ro.disconnect();
  },[]);
  useEffect(()=>onDirty(dirty),[onDirty,dirty]);
  const [steps,coach]=useState(false);
  const starter=doc.pages.find(p=>p.id===doc.start)!;
  const visibleActions=(p:FreePage)=>p.layers.filter(l=>l.kind==='button'&&!l.hidden);
  const firstLink=visibleActions(starter).find(l=>l.target&&l.target!==starter.id);
  const destination=doc.pages.find(p=>p.id===firstLink?.target);
  const stepsList:[string,boolean,FreeTopic][]=[
    ['Añade un título en '+starter.name,starter.layers.some(l=>l.kind==='heading'&&!l.hidden),'insert'],
    ['Crea una segunda pantalla',doc.pages.length>1,'pages'],
    ['En '+starter.name+', conecta un botón a la otra pantalla',!!firstLink,'link'],
    ['Añade un botón de regreso',!!destination&&visibleActions(destination).some(l=>l.target===starter.id),'link']
  ];
  const current=stepsList.findIndex(([,done])=>!done);
  const chosen=useRef(false),inside=useRef(true);
  function replace(doc:FreeDoc,meta:Context11,version?:Binding11){
    bind(version);touch(false);log.reset();chosen.current=false;
    coalesce.current.key='';
    advance(1);resetSession(n=>n+1);setShot({doc,meta,page:doc.start});prev([]);next([]);mark(doc);zoom(0);
  }
  function start(value:FreeDoc,metadata=incoming,version?:Binding11){
    replace(value,metadata??emptyContext(),version);
    coach(value.pages.length===1&&!value.pages[0]!.layers.length);
    expand(undefined);tab('insert');close();
    tell(studio?'Elige una pieza y edítala aquí o en Chat. Con Boceto puedes añadir pantallas.':'Elige una pieza en Insertar. Usa F1 para consultar la guía.');
  }
  function commit(doc:FreeDoc,page=pageId,selection:string|null|undefined=pick,key='',meta=shot.meta){
    if(loading)return;
    const now=Date.now(),last=coalesce.current;
    chosen.current=true;
    if(doc.pages.some(p=>!p.name.trim()||p.name.includes('\n'))||!doc.name.trim()){error('Escribe un nombre de una sola línea.');return;}
    if(!key||last.key!==key||now-last.time>700)prev([shot,...past].slice(0,60));
    coalesce.current={key,time:now};
    advance(n=>n+1);
    const shown:Shot={doc,meta:maintainPaths(meta,doc),page,pick:selection??undefined};
    log.note(person11,diff11(shot,shown));touch(false);
    setShot(shown);next([]);error('');tell('Cambio local · Guarda el editable para retomarlo.');
  }
  function history(redo=false){
    const target=redo?future[0]:past[0];
    if(!target||loading)return;
    log.note(person11,diff11(shot,target));
    advance(n=>n+1);coalesce.current.key='';setShot(target);prev(redo?[shot,...past]:past.slice(1));next(redo?future.slice(1):[shot,...future]);
    error('');tell(redo?'Cambio recuperado.':'Cambio deshecho.');
  }
  /** El trabajo de un agente entra también en el historial: Deshacer quita solo lo de la persona. */
  function weave(story:Story11,said:string,at?:string){
    // Lo siguiente que haga la persona empieza un paso nuevo.
    coalesce.current.key='';touch(false);
    // Si la persona eligió la pantalla que ve o está usando el estudio, no se la cambia.
    const using=chosen.current||inside.current&&root.current?.checkVisibility();
    setShot(using?story.shot:led11(story.shot,at));prev(story.past);next(story.future);count(n=>n+1);tell(said);
  }
  const hands=useHands11(port?.live,studio,log,{
    story:{shot,past,future},busy:loading,weave,begin:(blank,said)=>{replace(blank,emptyContext());coach(false);tell(said);},
    unused:doc.pages.every(p=>!p.layers.length)?'empty':untouched&&!dirty?'example':undefined,
    held(id,key){
      const g=drag.current;
      if(g&&['x','y','w','h','points'].includes(key)&&(g.group??[g.base.id]).includes(id))return true;
      return key==='text'&&id===pick&&!!editor.current&&document.activeElement===editor.current;
    }
  });
  const visit=(page:string)=>{chosen.current=true;setShot({...shot,page,pick:undefined});expand(undefined);error('');};
  useEffect(()=>{
    if(!goTo)return;
    const next=goTo.pages.find(id=>doc.pages.some(p=>p.id===id));
    if(next&&next!==pageId)visit(next);
    goTo.done();
  },[goTo]);
  // «Guía de este producto», en Ayuda, abre la de este estudio. Puede pedirse antes de que el estudio se vea.
  useEffect(()=>{
    const help=()=>{if(root.current?.checkVisibility()&&takeGuideRequest('lienzo'))ask('start');};
    help();
    window.addEventListener(openGuideEvent,help);
    return ()=>window.removeEventListener(openGuideEvent,help);
  });
  function changePage(p:Partial<FreePage>,focus:string|null|undefined=pick,key='',meta=shot.meta){
    commit({...doc,pages:doc.pages.map(row=>row===page?{...row,...p}:row)},pageId,focus,key,meta);
  }
  function select(id?:string){if(id!==pick)point(-1);gather({ids:[]});setShot({...shot,pick:id});error('');coalesce.current.key='';}
  /** Añade o quita una pieza de la selección. La principal pasa a ser la última añadida. */
  function toggle(id:string){
    const ids=group.map(l=>l.id),next=ids.includes(id)?ids.filter(i=>i!==id):[...ids,id];
    choose(next,next.includes(id)?id:next.at(-1));
  }
  function choose(ids:string[],anchor=ids.at(-1)){
    point(-1);gather({anchor,ids});setShot({...shot,pick:anchor});error('');coalesce.current.key='';
  }
  /** Aplica un cambio conjunto como una sola entrada del historial. */
  function together(run:(ids:string[])=>Batch11,key=''){
    try{
      const result=run(group.map(l=>l.id));
      if(!result.changed){tell('Las piezas elegidas ya están así.');return;}
      const gone=!result.layers.some(l=>l.id===pick);
      changePage({layers:result.layers},gone?null:pick,key?'group-'+key:'');
      if(result.skipped.length)tell('Sin cambios en '+result.skipped.join(', ')+'.');
    }catch(e){fail(e);}
  }
  const arrange=(action:Action11)=>together(ids=>arrange11(page,ids,action,doc));
  function copyTo(target:string){
    try{
      const result=copy11(doc,pageId,group.map(l=>l.id),target),meta=maintainPaths(shot.meta,result.doc,result.copies);
      if(studio)writeUnited({doc:result.doc,meta},studio);
      const anchor=result.ids.at(-1)!;
      commit(result.doc,target,anchor,'',meta);gather({anchor,ids:result.ids});
      tell(result.unlinked.length?'Copiado. Elige un destino para '+result.unlinked.join(', ')+'.':'Copiado en «'+result.doc.pages.find(p=>p.id===target)!.name+'».');
    }catch(e){fail(e);}
  }
  function patch(values:Partial<FreeLayer>,key=''){
    if(!layer||layer.locked&&values.locked!==false)return;
    if(binding&&values[binding]!==undefined&&values[binding]!==layer[binding]){
      error('Edita este valor en Bruma → Flujos y estados.');return;
    }
    changePage({layers:page.layers.map(l=>l===layer?Object.fromEntries(Object.entries({...l,...values}).filter(([,v])=>v!==undefined)) as FreeLayer:l)},pick,key?pick+key:'');
  }
  function insert(k:FreeKind){
    try{
      const entry=freeLayer(k,page,doc);
      const layers=[...page.layers,entry];
      const next={...doc,pages:doc.pages.map(p=>p===page?{...p,layers}:p)};
      commit(studio?styleAdditions(shot,next,studio):next,pageId,entry.id);expand(undefined);
      if(k==='image')tell('En Propiedades, elige una imagen local y escribe su descripción.');
    }catch(e){fail(e);}
  }
  function duplicate(){
    if(!layer||layer.locked)return;
    try{
      const entry={...layer,id:crypto.randomUUID(),x:Math.min(layer.x+18,doc.w-layer.w),y:Math.min(layer.y+18,doc.h-layer.h),name:layer.name.slice(0,112).toWellFormed()+' copia'};
      const layers=[...page.layers,entry];
      parseFree(JSON.stringify({...doc,pages:doc.pages.map(p=>p===page?{...p,layers}:p)}));
      changePage({layers},entry.id,'',maintainPaths(shot.meta,{...doc,pages:doc.pages.map(p=>p===page?{...p,layers}:p)},{[entry.id]:layer.id}));
    }catch(e){fail(e);}
  }
  function remove(){if(layer&&!layer.locked)changePage({layers:page.layers.filter(l=>l!==layer)},null);}
  function order(n:number){
    if(!layer||layer.locked)return;
    const layers=[...page.layers],i=layers.indexOf(layer),j=i+n;
    if(!layers[j])return;
    if(layers[j]!.locked){error('Hay una capa bloqueada en esa posición. Desbloquéala para cambiar el orden.');return;}
    layers.splice(i,1);layers.splice(j,0,layer);changePage({layers});
  }
  function newPage(copy=false){
    try{
      if(doc.pages.length>=32)throw Error('El proyecto ya tiene 32 pantallas.');
      const p={name:'Pantalla '+(doc.pages.length+1),id:crypto.randomUUID(),bg:page.bg,layers:[]};
      const result=copy?clonePage(doc,pageId):{...doc,pages:[...doc.pages,p]};
      const added=result.pages.at(-1)!;
      const copies=copy?Object.fromEntries(added.layers.map((l,i)=>[l.id,page.layers[i]!.id])):{};
      const meta=maintainPaths(shot.meta,result,copies);
      if(studio)writeUnited({doc:result,meta},studio);else parseFree(JSON.stringify(result));
      commit(result,added.id,null,'',meta);tab('insert');expand(undefined);
    }catch(e){fail(e);}
  }
  function drop(){
    try{const result=removePage(doc,pageId);commit(result,result.start,null);close();expand(undefined);}catch(e){fail(e);}
  }
  function begin(e:PointerEvent,l:FreeLayer,size=false,at?:number){
    if(e.button!==0||drag.current||lasso.current||loading)return;
    e.stopPropagation();expand(undefined);
    if(!size&&at===undefined&&(e.shiftKey||e.ctrlKey||e.metaKey)){toggle(l.id);return;}
    const member=many&&!size&&at===undefined&&group.includes(l);
    if(!member)select(l.id);
    if(l.locked)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={base:l,x:e.clientX,y:e.clientY,factor,size,pointer:e.pointerId,node:at,...(member?{group:group.map(g=>g.id)}:{})};
    if(at!==undefined)point(at);
  }
  const boardPoint=(e:PointerEvent)=>{const r=board.current!.getBoundingClientRect();return {x:(e.clientX-r.x)/factor,y:(e.clientY-r.y)/factor};};
  function lassoStart(e:PointerEvent){
    if(e.button!==0||drag.current||lasso.current||loading||(e.target as HTMLElement).closest('.fs-piece'))return;
    // La barra de desplazamiento queda fuera del área de contenido.
    const r=area.current!.getBoundingClientRect();
    if(e.clientX-r.x>area.current!.clientWidth||e.clientY-r.y>area.current!.clientHeight)return;
    const keep=e.shiftKey||e.ctrlKey||e.metaKey?group.map(l=>l.id):[];
    if(!keep.length)select();
    e.currentTarget.setPointerCapture(e.pointerId);
    lasso.current={pointer:e.pointerId,keep,...boardPoint(e)};
  }
  function slide(e:PointerEvent){
    // Un movimiento sin el botón principal pulsado no pertenece al arrastre.
    if(!(e.buttons&1))return;
    const l0=lasso.current;
    if(l0?.pointer===e.pointerId){
      const p=boardPoint(e);
      if(band||Math.hypot(p.x-l0.x,p.y-l0.y)*factor>3)frame({x:Math.min(p.x,l0.x),y:Math.min(p.y,l0.y),w:Math.abs(p.x-l0.x),h:Math.abs(p.y-l0.y)});
      return;
    }
    const g=drag.current;
    if(!g||g.pointer!==e.pointerId)return;
    const next=projectDrag11(g,e,page,doc,snap,smart);
    if(next){g.started=true;showDrag(next);}
  }
  function finish(e:PointerEvent,abort=false){
    const l0=lasso.current;
    if(l0?.pointer===e.pointerId){
      lasso.current=undefined;frame(undefined);
      if(abort)return;
      const p=boardPoint(e);
      if(Math.hypot(p.x-l0.x,p.y-l0.y)*factor>3){
        const ids=[...new Set([...l0.keep,...within11(page,l0,p)])];
        if(ids.length)choose(ids);
      }
      return;
    }
    const g=drag.current;
    if(g?.pointer!==e.pointerId)return;
    // Se vacía antes de guardar: soltar la captura vuelve a avisar y no debe repetir el cambio.
    drag.current=undefined;showDrag(undefined);
    if(abort)return;
    // El último pointermove puede estar pendiente o no llegar. La vista previa solo sirve para pintar.
    const result=projectDrag11(g,e,page,doc,snap,smart);
    if(g.group){
      const delta=result?.shift,ids=g.group;
      if(delta)together(()=>shift11(page,ids,delta.x,delta.y,doc));
      else select(g.base.id);
    }else if(result?.moving&&result.moving.id===pick)patch(shape(result.moving));
  }
  async function imageFile(file:File){
    if(!layer||layer.locked||layer.kind!=='image')return;
    wait(true);
    try{
      const src=await cleanImage(file);
      const layers=page.layers.map(l=>l===layer?{...l,src}:l);
      parseFree(JSON.stringify({...doc,pages:doc.pages.map(p=>p===page?{...p,layers}:p)}));
      changePage({layers});tell('Foto incorporada. Describe la imagen antes de exportarla.');
    }catch(e){fail(e);}finally{wait(false);}
  }
  async function loadFile(file:File){
    wait(true);
    try{
      let value:FreeDoc;
      let metadata:Context11|undefined;
      if(studio&&file.name.toLowerCase().endsWith('.zip')){
        const backup=await readProject([file],false,studio);
        if(Object.keys(backup.extra).length)throw Error('El ZIP incluye adjuntos adicionales. Conserva el original y abre una copia de Bruma sin adjuntos.');
        const work=brumaWork(backup.data,studio);value=work.doc;metadata=work.meta;
      }else{
        if(file.size>(studio?16:12)*1024*1024)throw Error('El archivo supera el límite de tamaño del editor.');
        const raw=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
        if(studio){const work=parseUnited(raw,studio);value=work.doc;metadata=work.meta;}
        else value=parseFree(raw);
      }
      for(const p of value.pages)for(const l of p.layers)if(l.src){
        const img=new Image();img.src=l.src;
        try{await img.decode();}catch{throw Error('No se pudo leer una imagen del proyecto. La copia actual sigue intacta.');}
      }
      loadMeta(metadata);candidate(value);open('open');
    }catch(e){fail(e);}finally{wait(false);}
  }
  function save(type:'json'|'html'|'svg'){
    try{
      const filename=doc.name.replace(/[^\p{L}\p{N}_ -]/gu,'').slice(0,70).trim()||'Lienzo';
      if(type==='json'){
        const raw=studio?writeUnited(shot,studio):JSON.stringify(doc);
        if(!studio)parseFree(raw);
        saveFile(raw,filename+'.lienzo.json','application/json');if(!port)mark(doc);coalesce.current.key='';
      }else if(type==='html')saveFile(freeHTML(doc),filename+'.html','text/html;charset=utf-8');
      else saveFile(freeSVG(doc,pageId),filename+'-'+(doc.pages.indexOf(page)+1)+'.svg','image/svg+xml;charset=utf-8');
      tell('Descarga solicitada · Comprueba el archivo '+type.toUpperCase()+' en Descargas.');
      close();
    }catch(e){fail(e);}
  }
  // Al lado puede estar el chat del equipo: allí Supr, las flechas o Ctrl + Z no son del diseño.
  useEffect(()=>{
    const look=(e:Event)=>{
      const at=e.target as HTMLElement;
      if(root.current&&!at.contains(root.current))inside.current=root.current.contains(at)||!!at.closest('.us-portal');
    };
    window.addEventListener('pointerdown',look,true);window.addEventListener('focusin',look,true);
    return ()=>{window.removeEventListener('pointerdown',look,true);window.removeEventListener('focusin',look,true);};
  },[]);
  useEffect(()=>{
    const keys=(e:KeyboardEvent)=>{
      if(panel||loading||e.defaultPrevented||!root.current?.checkVisibility()||document.querySelector('dialog[open]'))return;
      if(e.key==='F1'){
        const control=(e.target as HTMLElement).closest<HTMLElement>('[data-free-help]');
        e.preventDefault();ask((control?.dataset.freeHelp as FreeTopic|undefined)??(layer?'style':'start'));return;
      }
      if(!inside.current)return;
      if(e.key==='Escape'){expand(undefined);drag.current=undefined;lasso.current=undefined;showDrag(undefined);frame(undefined);if(many)select(pick);return;}
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();save('json');return;}
      if((e.target as HTMLElement).closest('input,textarea,select')||drag.current)return;
      const k=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey;
      if(ctrl&&(k==='z'||k==='y')){e.preventDefault();history(k==='y'||e.shiftKey);return;}
      if(ctrl&&k==='a'){e.preventDefault();const ids=page.layers.filter(l=>!l.hidden).map(l=>l.id);if(ids.length)choose(ids);return;}
      if(many){
        const d=e.shiftKey?10:1,step=({arrowleft:[-d,0],arrowright:[d,0],arrowup:[0,-d],arrowdown:[0,d]} as Record<string,[number,number]>)[k];
        if(ctrl&&k==='d'){e.preventDefault();copyTo(pageId);}
        else if(k==='delete'){e.preventDefault();together(ids=>drop11(page,ids));}
        else if(step){e.preventDefault();together(ids=>shift11(page,ids,...step,doc),'arrows');}
        return;
      }
      if(!layer||layer.locked)return;
      if(ctrl&&k==='d'){e.preventDefault();duplicate();return;}
      if(k==='delete'){e.preventDefault();remove();return;}
      const d=e.shiftKey?10:1;
      if(['arrowleft','arrowright','arrowup','arrowdown'].includes(k)){
        e.preventDefault();patch({x:clamp(layer.x+(k==='arrowleft'?-d:k==='arrowright'?d:0),0,doc.w-layer.w),
          y:clamp(layer.y+(k==='arrowup'?-d:k==='arrowdown'?d:0),0,doc.h-layer.h)},'arrows');
      }
    };
    window.addEventListener('keydown',keys);return ()=>window.removeEventListener('keydown',keys);
  });
  const pageName=(p:FreePage)=>p.name+(doc.pages.some(other=>other!==p&&other.name===p.name)?' · '+(doc.pages.indexOf(p)+1):'');
  function place(l:FreeLayer){
    const picked=group.includes(l),active=l.id===pick&&!many;
    const a=active&&moving?{...l,...shape(moving)}:picked&&shift&&!l.locked?{...l,x:l.x+shift.x,y:l.y+shift.y}:l;
    const style:CSSProperties={left:a.x,top:a.y,width:a.w,height:a.h};
    return <div key={l.id} data-piece={l.id} className={'fs-piece'+(picked?' is-picked':'')+(a.locked?' is-locked':'')}
      style={style} onPointerDown={e=>begin(e,l)} onDoubleClick={()=>{
        if(a.locked)return;
        expand('right');requestAnimationFrame(()=>{editor.current?.focus();editor.current?.select();});
      }}>
        <PieceLook layer={a}/>
        {active&&!a.locked&&a.kind==='path'&&<span className="fs-nodes" style={{rotate:(a.fx?.rotate??0)+'deg'}}>{a.points!.map((p,i)=>
          <button key={i} className="fs-node" tabIndex={-1} aria-pressed={i===node} aria-label={'Punto '+(i+1)} style={{left:p[0]/10+'%',top:p[1]/10+'%'}} onPointerDown={e=>begin(e,l,false,i)}/>)}</span>}
        {active&&!a.locked&&<span className="fs-grip" title="Cambiar tamaño" onPointerDown={e=>begin(e,l,true)}/>}
      </div>;
  }
  const shown=moving??layer;
  const {title,hint,instructions,question,options,correct,explanation,exercise}=freeHelp[topic];
  const mode=section==='insert'?'insert':'layers';
  const value=useMemo(()=>{if(panel!=='play'||trial)return '';try{return freeHTML(doc);}catch{return '';}},[panel,doc,trial]);
  const block=(k:FreeTopic,label:string,children:ReactNode)=><section {...context(k)}>
    <div className="fs-row"><h3>{label}</h3>{info(k)}</div>{children}
  </section>;
  const warning=message&&<p className="fs-error" role="alert">{message}<button onClick={()=>error('')} aria-label="Cerrar aviso">×</button></p>;
  const alerts=issues.length?<details open={panel==='export'}><summary>{issues.length} avisos de revisión</summary><ul>{issues.map((s,i)=><li key={i}>{s}</li>)}</ul></details>:<p>Todos los botones tienen destino. Las pantallas son accesibles desde el inicio.</p>;
  const unsaved=dirty&&<div className="fs-notice">Tienes cambios locales. Si continúas, se reemplazan el proyecto y su historial. <button onClick={()=>save('json')}>Guardar antes</button></div>;
  const showPages=()=>{
    tab('layers');expand('left');
  };
  return <TrialHost value={trial}><div ref={root} className={'fs-app'+(studio?' fs-united':'')} {...context('start')}>
    <div className="fs-body" inert={loading}>
      <header className="fs-header">
        <div className="fs-group"><b className="fs-logo"><Glyph k="logo"/> LIENZO <small>1.1</small></b>
          {!studio&&<button className="fs-bruma" onClick={bruma} title="Abrir el ejemplo guiado de Bruma sin cerrar tu diseño">Bruma</button>}
          <button className="fs-primary" onClick={()=>open('new')}><Glyph k="plus"/>Nuevo</button>{info('start')}</div>
        <nav className="fs-group" {...context('repeat')}>
          {icon('undo','Deshacer',()=>history(),!past.length)}{icon('redo','Rehacer',()=>history(true),!future.length)}
          <button {...context('save')} data-united-help={studio?'archive':undefined} onClick={()=>opener.current?.click()}>Abrir archivo</button>
          <button {...context('save')} data-united-help={studio?'archive':undefined} onClick={()=>save('json')}>Guardar editable</button>
          <input hidden type="file" ref={opener} accept={studio?'.json,.zip,application/json,application/zip':'.json,application/json'} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void loadFile(f);}}/>
        </nav>
        <div className="fs-group">
          <button {...context('test')} onClick={()=>open('play')}><Glyph k="play"/>Probar</button>
          <button className="fs-primary" {...context('export')} onClick={()=>open('export')}><Glyph k="export"/>Exportar</button>
          <button onClick={()=>ask('shortcuts')} aria-label="Guías del estudio" title="Guías del estudio · F1">?</button>
        </div>
      </header>
      <nav className="fs-mobile">
        <button onClick={()=>{tab('insert');expand('left');}}>Insertar</button>
        <button onClick={showPages}>Capas</button>
        <button onClick={()=>expand('right')}>Propiedades</button>
      </nav>
      <div className="fs-layout">
        {drawer&&<button className="fs-scrim" onClick={()=>expand(undefined)} aria-label="Cerrar panel lateral"/>}
        <aside className={'fs-left'+(drawer==='left'?' fs-active':'')} inert={drawer==='right'&&space.narrow}>
          <button className="fs-close" onClick={()=>expand(undefined)}>Cerrar panel ×</button>
          {steps&&<section className="fs-steps" {...context('start')}>
            <div className="fs-row"><h3>Primer recorrido</h3><button aria-label="Ocultar pasos" onClick={()=>coach(false)}>×</button></div>
            <progress value={stepsList.filter(([,done])=>done).length} max={4} aria-label="Pasos completados"/>
            {current===-1?<p>¡Ya puedes probar la ida y la vuelta! Después guarda tu editable.</p>:<>
              <p>{current+1} de 4 · {stepsList[current]![0]}.</p>
              <button className="fs-link" onClick={()=>ask(stepsList[current]![2])}>Ver cómo hacerlo</button>
            </>}
          </section>}
          {block('pages','Pantallas',<>
            {doc.pages.map(p=><button key={p.id} className="fs-list" aria-pressed={p===page} onClick={()=>visit(p.id)}>
              <Glyph k="pages"/><span>{pageName(p)}</span>{hands.filter(h=>h.page===p.id).map(({agent})=>
                <i key={agent.id} className="fs-here" data-agent={agent.provider} title={agent.name}/>)}{p.id===doc.start&&<small>Inicio</small>}</button>)}
            <button className="fs-link" onClick={()=>newPage()}><Glyph k="plus"/>Añadir pantalla</button>
          </>)}
          <section {...context(mode)}>
            <div className="fs-row"><div className="fs-tabs">
              <button {...context('insert')} aria-pressed={mode==='insert'} onClick={()=>tab('insert')}>Insertar</button>
              <button {...context('layers')} aria-pressed={mode==='layers'} onClick={()=>tab('layers')}>Capas · {page.layers.length}</button>
            </div>{info(mode)}</div>
            {mode==='insert'?<>
              <div className="fs-library">{(Object.keys(names) as FreeKind[]).map(k=>
                <button key={k} onClick={()=>insert(k)} aria-label={'Insertar '+names[k]}><Glyph k={k}/>{names[k]}</button>)}</div>
              <p>Elige una pieza y muévela en el lienzo. Doble clic para editar su contenido.</p>
            </>:<>
              {!page.layers.length&&<p>Añade una pieza en Insertar para ver sus propiedades.</p>}
              {[...page.layers].reverse().map(l=><button key={l.id} className="fs-list" aria-pressed={group.includes(l)}
                onClick={e=>{if(e.shiftKey||e.ctrlKey||e.metaKey)toggle(l.id);else{select(l.id);expand(undefined);}}}>
                <Glyph k={l.kind}/><span>{l.name}</span>{l.locked&&<Glyph k="lock"/>}{l.hidden&&<Glyph k="hidden"/>}</button>)}
            </>}
          </section>
          <section {...context('shortcuts')}><button className="fs-link" onClick={()=>ask('shortcuts')}>Atajos y guías · F1</button>
            {!steps&&<div><button className="fs-link" {...context('start')} onClick={()=>coach(true)}>Mostrar primeros pasos</button></div>}
          </section>
        </aside>
        <main className="fs-stage" {...context('move')}>
          {studio&&<StudioTools key={session} protection={port?protection:undefined} source={studio} shot={shot} version={version} edits={edits} request={request}
            project={port?{port,source:studio,shot,dirty,binding:binding11,
              saved:entry=>{bind(entry);mark(doc);coalesce.current.key='';tell(entry.project.name+' · Versión '+entry.version.revision+' verificada');},
              restore:(work,entry)=>{start(work.doc,work.meta,entry);tell(entry.project.name+' · Versión '+entry.version.revision+' abierta');}
            }:undefined}
            choose={(page,pick)=>{setShot({...shot,page,pick});expand(undefined);}}
            apply={(proposal:Proposal11)=>{
              commit(proposal.doc,proposal.page,proposal.pick??null,'',proposal.meta);
              expand(undefined);tab('layers');tell(proposal.title+' · Aplicado. Deshacer revierte la propuesta completa.');
            }}/>}
          <div className="fs-strip">
            <button onClick={()=>{select();expand('right');}} title="Propiedades de la pantalla">{page.name}</button>
            <div className="fs-group">
              <button {...context('overview')} onClick={()=>open('overview')}>Panorama</button>
              <label className="fs-check" {...context('several')}><input type="checkbox" checked={smart} onChange={e=>aim(e.target.checked)}/>Guías</label>
              <label className="fs-check"><input type="checkbox" checked={snap} onChange={e=>grid(e.target.checked)}/>Cuadrícula</label>
              <select aria-label="Zoom" value={scale} onChange={e=>zoom(Number(e.target.value))}>
                <option value={0}>Ajustar · {Math.round(factor*100)}%</option>
                {[.25,.5,.75,1,1.5,2,4].map(k=><option key={k} value={k}>{k*100}%</option>)}
              </select>
            </div>
          </div>
          <div className="fs-workspace" ref={area} onPointerDown={lassoStart} onPointerMove={slide} onPointerUp={e=>finish(e)}
            onPointerCancel={e=>finish(e,true)} onLostPointerCapture={e=>finish(e,true)}>
            <div style={{width:doc.w*factor,height:doc.h*factor}} className="fs-holder">
              <div ref={board} className={'fs-board'+(snap?' fs-grid':'')} style={{width:doc.w,height:doc.h,backgroundColor:page.bg,
                transform:'scale('+factor+')','--fs-unit':1/factor+'px'} as CSSProperties}>
                {!page.layers.length&&<div className="fs-empty"><b>Primera pieza</b><span>Elige un título, una forma o un botón en Insertar.</span></div>}
                {page.layers.filter(l=>!l.hidden).map(place)}
                <HandMarks hands={hands} page={page}/>
                {aid&&<Guides {...aid} doc={doc} unit={1/factor}/>}
                {band&&<div className="fs-band" style={{left:band.x,top:band.y,width:band.w,height:band.h}}/>}
              </div>
            </div>
          </div>
          <HandsAway hands={hands} page={pageId} pages={doc.pages} go={visit}/>
          <div className="fs-strip fs-note"><span>{doc.w} × {doc.h} px</span><span>{many?'Selección · '+group.length+' piezas':shown?shown.name+' · '+shown.w+' × '+shown.h:doc.name}</span>
            <button {...context('test')} onClick={()=>open('export')}>{!issues.length?'Revisar salida':issues.length===1?'Un aviso':issues.length+' avisos'}</button></div>
        </main>
        <aside className={'fs-right'+(drawer==='right'?' fs-active':'')} inert={drawer==='left'&&space.narrow}>
          <button className="fs-close" onClick={()=>expand(undefined)}>Cerrar panel ×</button>
          <section {...context('start')}>
            <div className="fs-row"><h3>{studio?'Documento':'Estudio libre'}</h3><small>{dirty?'Sin guardar':'Local'}</small></div>
            <Field label="Proyecto" value={doc.name} onApply={name=>commit({...doc,name})}/>
            <button className="fs-link" onClick={()=>select()} {...context('pages')}>Editar pantalla</button>
          </section>
          {!layer?<>
            {block('pages','Pantalla',<>
              <Field label="Nombre de pantalla" value={page.name} onApply={name=>changePage({name})}/>
              <Tone label="Fondo de pantalla" value={page.bg} change={bg=>changePage({bg},null,'page-'+pageId)}/>
              <div className="fs-stack">
                <button {...context('link')} disabled={pageId===doc.start} onClick={()=>commit({...doc,start:pageId})}>{pageId===doc.start?'Pantalla inicial':'Marcar inicio'}</button>
                <button onClick={()=>newPage(true)}><Glyph k="copy"/>Duplicar pantalla</button>
                <button disabled={doc.pages.length===1} onClick={()=>open('delete')}><Glyph k="remove"/>Eliminar pantalla</button>
              </div>
            </>)}
            {block('link','Recorrido',<>
              <p>Para conectar dos pantallas, selecciona un botón y elige su destino.</p>
              {page.layers.filter(l=>l.kind==='button'&&!l.hidden).map(l=><button key={l.id} className="fs-list" onClick={()=>select(l.id)}>
                <span>{l.text} → {doc.pages.find(p=>p.id===l.target)?.name??'Falta destino'}</span></button>)}
            </>)}
          </>:many?block('several','Varias piezas',<ArrangePanel list={group} pages={doc.pages} page={pageId} run={arrange}
            style={(value,key)=>together(ids=>restyle11(page,ids,value),key)} duplicate={()=>copyTo(pageId)}
            remove={()=>together(ids=>drop11(page,ids))} copy={copyTo} single={select}/>):<div key={layer.id}>
            {block('layers',names[layer.kind],<>
              <div className="fs-group">
                {icon(layer.locked?'unlock':'lock',layer.locked?'Desbloquear capa':'Bloquear capa',()=>patch({locked:!layer.locked}))}
                {icon(layer.hidden?'hidden':'eye',layer.hidden?'Mostrar capa':'Ocultar capa',()=>patch({hidden:!layer.hidden}),layer.locked)}
                {icon('up','Traer adelante',()=>order(1),layer.locked||page.layers.at(-1)===layer)}
                {icon('down','Enviar atrás',()=>order(-1),layer.locked||page.layers[0]===layer)}
                <div className="fs-group" {...context('repeat')}>
                  {icon('copy','Duplicar capa',duplicate,layer.locked)}
                  {icon('remove','Eliminar capa',remove,layer.locked)}
                </div>
              </div>
              {layer.locked&&<p>Capa bloqueada. Pulsa el candado para editarla.</p>}
              {layer.hidden&&<p>Capa oculta. Se conserva en el archivo editable.</p>}
            </>)}
            <fieldset disabled={layer.locked}>
              {layer.kind==='button'&&block('link','Interacción',<>
                {binding==='target'&&<p>Destino vinculado. Edítalo en Bruma → Flujos y estados.</p>}
                <label>Destino<select disabled={binding==='target'} aria-label="Destino" value={layer.target??''} onChange={e=>patch({target:e.target.value})}>
                  <option value="">Sin enlace</option>
                  {doc.pages.map(p=><option value={p.id} key={p.id}>{pageName(p)}</option>)}
                </select></label>
                <label className="fs-check" data-united-help={studio?'navigation':undefined}><input type="checkbox" checked={!layer.skipValidation} onChange={e=>patch({skipValidation:!e.target.checked})}/>Validar campos antes de avanzar</label>
                {doc.pages.length===1&&<button className="fs-link" onClick={()=>newPage()}>Crear otra pantalla</button>}
              </>)}
              {layer.kind==='image'&&block('media','Imagen local',<>
                <input hidden type="file" ref={pictures} accept="image/webp,image/jpeg,image/png" onChange={e=>{
                  const file=e.target.files?.[0];e.target.value='';if(file)void imageFile(file);
                }}/>
                <button onClick={()=>pictures.current?.click()}>{layer.src?'Cambiar imagen':'Elegir imagen'}</button>
                <p>PNG, JPG o WebP · Hasta 1 MiB. Usa fotos que tengas permiso de incorporar.</p>
              </>)}
              {(layer.kind==='email'||layer.kind==='input')&&block('fields','Formulario',
                <label className="fs-check"><input type="checkbox" checked={!!layer.required} onChange={e=>patch({required:e.target.checked})}/>Obligatorio</label>)}
              {block('style','Contenido y estilo',<>
                {!['rect','ellipse'].includes(layer.kind)&&<label>{wordless11(layer.kind)?'Texto alternativo':'Texto'}
                  {binding==='text'&&<span>Datos vinculados. Edítalos en Bruma → Flujos y estados.</span>}
                  <textarea disabled={binding==='text'} ref={editor} aria-label={wordless11(layer.kind)?'Texto alternativo':'Texto de capa'} rows={2} maxLength={2000} value={layer.text}
                    onChange={e=>patch({text:e.target.value.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')},'text')}/></label>}
                {layer.kind==='path'&&<Tone label="Color del trazo" value={layer.color} change={color=>patch({color},'color')}/>}
                {!wordless11(layer.kind)&&<>
                  <div className="fs-two">
                    <Field label="Tamaño" num value={layer.size} onApply={s=>patch({size:clamp(+s,8,240)})}/>
                    <label>Alineación<select value={layer.align} onChange={e=>patch({align:e.target.value as FreeLayer['align']})}>
                      <option value="left">Izquierda</option><option value="center">Centro</option><option value="right">Derecha</option>
                    </select></label>
                  </div>
                  <Tone label="Color" value={layer.color} change={color=>patch({color},'color')}/>
                </>}
                {layer.kind!=='image'&&(layer.kind!=='path'||layer.closed)&&<>
                  <Tone label="Fondo" value={layer.fill} change={fill=>patch({fill},'fill')}/>
                  <button className="fs-link" onClick={()=>patch({fill:layer.fill==='transparent'?'#ffffff':'transparent',...(layer.kind==='path'&&!layer.line?{line:1}:{})})}>
                    {layer.fill==='transparent'?'Añadir fondo':'Quitar fondo'}</button>
                </>}
                {layer.kind!=='ellipse'&&layer.kind!=='path'&&<Field label="Radio" num value={layer.radius} onApply={v=>patch({radius:clamp(+v,0,2560)})}/>}
              </>)}
              {layer.kind==='path'&&block('path','Trazo',<VectorPanel layer={layer} patch={patch} node={node} pick={point}/>)}
              {block('effects','Efectos',<EffectsPanel layer={layer} patch={patch}/>)}
              {block('move','Posición y tamaño',<>
                <div className="fs-two">{(['x','y','w','h'] as const).map(k=>
                  <Field key={k} num label={{x:'X',y:'Y',w:'Ancho',h:'Alto'}[k]} value={shown![k]} onApply={v=>{
                    const max={x:doc.w-layer.w,y:doc.h-layer.h,w:doc.w-layer.x,h:doc.h-layer.y};
                    patch({[k]:clamp(+v,k==='w'||k==='h'?12:0,max[k])});
                  }}/>)}</div>
                <Field label="Nombre de capa" value={layer.name} onApply={name=>patch({name})}/>
                <details {...context('several')}><summary>Alinear con la pantalla</summary><AlignButtons run={arrange}/></details>
                <CopyTo pages={doc.pages} page={pageId} copy={copyTo}/>
              </>)}
            </fieldset>
          </div>}
        </aside>
      </div>
      <footer><span role="status">{protection.notice||status}</span><span>{doc.pages.length===1?'Una pantalla':doc.pages.length+' pantallas'} · {page.layers.length===1?'una capa':page.layers.length+' capas'}</span></footer>
      {!panel&&warning}
    </div>
    {loading&&<p className="fs-busy" role="status">Comprobando el archivo…</p>}
    {panel&&<Popup title={{new:'Nuevo proyecto',open:'Abrir proyecto',delete:'Eliminar pantalla',play:'Probar recorrido',help:'Guías del estudio',export:'Exportar diseño',overview:'Panorama'}[panel]} close={close}>
      {panel==='new'&&<>
        <p>{studio?'Elige un formato en blanco o parte de un ejemplo. El boceto, la marca y el chat editan este mismo documento.':'Empieza con una pantalla en blanco o explora el ejemplo editable. Tu trabajo en Bruma se conserva aparte.'}</p>
        {unsaved}
        <div className="fs-stack">{([['Móvil',390,780],['Tableta',768,1024],['Escritorio',1440,900]] as const).map(([name,w,h])=>
          <button key={name} onClick={()=>{loadMeta(undefined);candidate(blankFree(w,h));error('');}} aria-pressed={!incoming&&ready?.w===w&&ready?.h===h}>{name} · {w} × {h} px</button>)}
          <button aria-pressed={ready?.h===740} onClick={()=>{loadMeta(undefined);candidate(example(photo));}}>Abrir ejemplo</button>
          {studio&&<button aria-pressed={!!incoming?.origin} onClick={()=>{const work=initialBruma();loadMeta(work.meta);candidate(work.doc);}}>Plantilla Bruma</button>}
          <button className="fs-primary" disabled={!ready} onClick={()=>start(ready!)}>{dirty?'Reemplazar proyecto':'Empezar'}</button>
        </div>
      </>}
      {panel==='open'&&ready&&<>
        <h3>{ready.name}</h3>{studio&&<p>{incoming?.origin?'Conserva los vínculos de Bruma. ':''}{Object.keys(incoming?.paths??{}).length} trazos vinculados. El archivo elegido permanece intacto.</p>}<p>{ready.pages.length} pantallas · {ready.w} × {ready.h} px. La apertura comienza un historial nuevo.</p>
        {unsaved}<button className="fs-primary" onClick={()=>start(ready)}>Abrir en el estudio</button>
      </>}
      {panel==='delete'&&<>
        <p>Se eliminará «{page.name}» con sus {page.layers.length} capas. Podrás deshacerlo.</p>
        <button onClick={drop}>Confirmar eliminación</button>
      </>}
      {panel==='help'&&<>
        <label>Función<select value={topic} aria-label="Función" onChange={e=>ask(e.target.value as FreeTopic)}>
          {(Object.keys(freeHelp) as FreeTopic[]).map(k=><option key={k} value={k}>{freeHelp[k].title}</option>)}
        </select></label>
        <h3>{title}</h3><p>{hint}</p>
        <ol>{instructions.map(line=><li key={line}>{line}</li>)}</ol>
        <b>{question}</b><div className="fs-stack">{options.map((option,i)=>
          <button key={option} aria-pressed={i===answer} onClick={()=>respond(i)}>{option}</button>)}</div>
        {answer!==undefined&&<p role="status"><b>{answer===correct?'Correcto. ':'Inténtalo otra vez. '}</b>{explanation}</p>}
        <h3>Por tu cuenta</h3><p>{exercise}</p>
      </>}
      {panel==='overview'&&<Overview shot={shot} open={id=>{setShot({...shot,page:id,pick:undefined});close();}}/>}
      {panel==='play'&&<>
        <div className="fs-row">{trial?<OpenTrial work={shot} start={doc.start} width={trialWidth(doc.w)}/>:<button onClick={()=>repeat(n=>n+1)}>Reiniciar</button>}
          <small>Usa datos ficticios. Los campos se vacían al navegar.</small></div>
        {alerts}
        {trial?<StaticPage work={shot} page={doc.start}/>:value?<iframe key={run} style={{maxWidth:doc.w}} title="Prototipo interactivo" sandbox="allow-scripts" srcDoc={value}/>:<p role="alert">No se pudo generar la prueba. Revisa los textos y el tamaño del editable.</p>}
        <button onClick={close}>Volver a editar</button>
      </>}
      {panel==='export'&&<>
        {alerts}
        <div className="fs-stack">
          <button className="fs-primary" disabled={!!issues.length} onClick={()=>save('html')}>Descargar HTML</button>
          <small>Recorrido completo. Resuelve los avisos antes de entregar.</small>
          <button onClick={()=>save('svg')}>Descargar SVG</button>
          <small>Vista estática de «{page.name}». El ajuste de línea puede variar.</small>
          <button onClick={()=>save('json')}>Guardar editable</button>
          <small>JSON con todas las pantallas y capas, incluidas las ocultas. {studio?'Incluye trazos, estilos y vínculos. ':''}El historial solo dura esta sesión.</small>
        </div>
      </>}
      {warning}
    </Popup>}
  </div></TrialHost>;
}
