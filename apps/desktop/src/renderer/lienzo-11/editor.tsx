import {useEffect, useLayoutEffect, useRef, useState, type CSSProperties} from 'react';
import type { ProtoElement, Prototype, PrototypeStudio } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import {createLienzo11Session} from '../../../../../packages/core/src/lienzo-11-session.ts';
import type {Lienzo11Proposal,Lienzo11Changes} from '../../../../../packages/core/src/lienzo-11-review.ts';
import {PrototypeSurface} from '../prototype-surface.tsx';
import {LienzoIcon as Icon} from '../lienzo-icons.tsx';
import {guidance,type Function11} from './guidance.ts';
import {Guide11} from './help.tsx';
import {measureCopy,decodeAssets,pageHeightRule,viewportHeight} from './geometry.ts';
import {currentMilestone,initialPractice,progress} from '../lienzo-learning.ts';
import {FilePanel,ComparePanel,context,type Saved} from './panels.tsx';
import {exportDevelopment,type Attachments} from './archive.ts';
import {OptionsPanel,DirectionPanel,type Trials} from './options.tsx';
import {VariablesPanel} from './variables.tsx';
import {FlowPanel} from './flujo.tsx';
import {PrecisionPanel} from './precision.tsx';
import {assertStyleOnly,type Direction11} from '../../../../../packages/core/src/lienzo-11-options.ts';
import {resolveFlow,flowEffects,serviceStates,type Flow11} from '../../../../../packages/core/src/lienzo-11-flow.ts';
import {label11,syncLibrary,validateLibrary,type Library11} from '../../../../../packages/core/src/lienzo-11-variables.ts';
import {AssignmentPanel} from './assignment.tsx';
import {AuditPanel,BrandPanel,MapPanel,type Operation} from './professional.tsx';
import {Learn} from './panels.tsx';
import {defaults,materialize,reviseLayer,props11,priorValues,validateMap,type Property11,type Design11} from '../../../../../packages/core/src/lienzo-11-design.ts';
import {changeLayers} from '../../../../../packages/core/src/lienzo-11-layers.ts';
import {checkImpact,groupOf,fingerprint11,type Copy11,type Folders} from '../../../../../packages/core/src/lienzo-11-copy.ts';
import './editor.css';

export type Lienzo11Session = {
  studio: PrototypeStudio;
  prototypeId: string;
  // Preview resources are supplied by the host. The renderer does not open paths.
  assets:Record<string,string>;
  issues:readonly string[];
  recover?:(file:File)=>Promise<{assets:Record<string,string>;issues:readonly string[]}|undefined>;
  brumaPractice?: boolean;
  publish:(copy:Prototype, light:boolean,brand:PrototypeStudio['brand'])=> Promise<string>;
};

const layerActions={'group-next':'Agrupar con la siguiente',ungroup:'Desagrupar',up:'Subir',down:'Bajar',duplicate:'Duplicar'} as const;
type Action=keyof typeof layerActions;
type Layout={action:Action;digest:string;labels:string[];selected:string};
type Approval={copy:Prototype;proposal?:Lienzo11Proposal;digests?:string[];layout?:Layout;operation?:Operation & {digest:string;count:number}};
type Snapshot={prototype:Prototype;screen:string;item:string;key:string;groups:Folders;design?:Design11;flow?:Flow11;library?:Library11};
const tips = {
  edit:['1 de 3','En Acceso, haz doble clic en Iniciar sesión. Cambia el texto y pulsa Enter.','direct'],
  try:['2 de 3','Elige Probar en Acceso y usa el botón que acabas de cambiar.','test'],
  export:['3 de 3','Elige Exportar y descarga el HTML para probarlo fuera del editor.','export'],
  finish:['Práctica completa','Abre el HTML descargado y comprueba que puedes ir y volver.','practice']
} as const;
const devices = [[1120,'Escritorio'],[768,'Tableta'],[390,'Móvil']] as const;
const reviewSizes=[...devices,[1440,'Pantalla amplia']] as const;
const labels = {heading:'Título',button:'Botón',email:'Correo',password:'Contraseña',text:'Texto',input:'Campo',shape:'Forma',card:'Tarjeta',image:'Imagen'};
const fields = {text:'Contenido',fill:'Fondo',color:'Color',fontSize:'Texto en px',x:'X',y:'Y',width:'Ancho',height:'Alto'};
const keyOf=(screen:string,id:string)=>JSON.stringify([screen,id]);
const home=(p:Prototype)=>p.screens.find(s=>s.id===p.startId);
const first=(items:ProtoElement[])=>items.find(i=>i.kind==='button')?.id??items[0]?.id??'';

// Remount all transient state when the host changes project, revision or prototype.
export function Lienzo11Editor({session,free}:{session:Lienzo11Session;free?:()=>void}) {
  const {studio,prototypeId}=session;
  const proto=studio.prototypes.find(x=>x.id===prototypeId);
  if(!proto || !home(proto) || !proto.screens.every(s=>s.elements.length)) return <p>Elige un prototipo guardado con pantallas y elementos.</p>;
  return <Editor key={JSON.stringify([studio.projectId,studio.revision,prototypeId])} initial={proto} session={session} free={free}/>;
}

function Editor({initial,session,free}:{initial:Prototype;session:Lienzo11Session;free?:()=>void}) {
  const {studio}=session;
  const [{assets,issues},resources]=useState({assets:session.assets,issues:session.issues});
  const fileChoice=useRef<HTMLInputElement>(null);
  const [copy,update]=useState(()=>structuredClone(initial));
  const [groups,group]=useState<Folders>({});
  const [extra,attach]=useState<Attachments>({});
  const [overlay,panel]=useState<'archive'|'multi'|'brand'|'map'|'audit'|'assignment'|'options'|'direction'|'variables'|'flow'|'precision'>();
  const [design,theme]=useState<Design11>();
  const brand=materialize(studio.brand,design);
  const [flow,setFlow]=useState<Flow11>();
  const [library,setLibrary]=useState<Library11>();
  const [memory,saveRules]=useState<Direction11>();
  const [trials,setTrials]=useState<Trials>();
  const resolved=flow?resolveFlow(flow,copy):copy;
  const [baseline,setBaseline]=useState<{data:Copy11;revision:number}>();
  const [screenId,screenTo]=useState(copy.startId);
  const screen=copy.screens.find(s=>s.id===screenId)!;
  const [id,pick]=useState(first(screen.elements));
  const item=screen.elements.find(i=>i.id===id)!;
  const key=keyOf(screenId,id);
  const [width,resize]=useState<number>(()=>innerWidth<680?390:devices[0][0]);
  const [test,play]=useState('');
  const [trace,record]=useState<string[]>([]);
  const [changes,patch]=useState<Lienzo11Changes>({});
  const [approval,review]=useState<Approval>();
  const [original,peek]=useState(false);
  const [coaching,coach]=useState(!!session.brumaPractice);
  const [practice,track]=useState(initialPractice);
  const label=copy.screens.find(s=>s.id==='acceso')?.elements.find(e=>e.id==='entrar')?.text??'';
  useLayoutEffect(()=>{
    if(session.brumaPractice)track(p=>progress(p,{type:'edit',label}));
  },[label,session.brumaPractice]);
  const step=currentMilestone(practice);
  const [count,tip,nextHelp]=tips[step];
  const missingStep=step==='export'&&issues.length>0;
  const [revision,version]=useState(0);
  const [locks,protect]=useState<Set<string>>(new Set());
  const [past,undoStack]=useState<Snapshot[]>([]);
  const [future,redoStack]=useState<Snapshot[]>([]);
  const [direct,anchor]=useState<CSSProperties>();
  const [topic,explain]=useState<Function11>('open');
  const [help,guide]=useState<Function11>();
  const [exporting,showOutput]=useState(false);
  const [notice,tell]=useState('');
  const [busy,wait]=useState(false);
  const [drawer,open]=useState<'left'|'right'>();
  const [compact,shrink]=useState(()=>matchMedia('(max-width:1030px)').matches);
  const stageMenu=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  const visiblePanel=compact&&drawer;
  useLayoutEffect(()=>{
    const media=matchMedia('(max-width:1030px)');
    const respond=()=>{shrink(media.matches);if(!media.matches)open(undefined);};
    media.addEventListener('change',respond);
    return ()=>media.removeEventListener('change',respond);
  },[]);
  useLayoutEffect(()=>{
    if(visiblePanel){
      stageMenu.current?.querySelector<HTMLElement>('.le-shown .le-dismiss')?.focus({preventScroll:true});
    }else if(trigger.current){
      trigger.current.focus({preventScroll:true});trigger.current=null;
    }
  },[visiblePanel]);
  const [mode,toggle]=useState<'dark'|'light'>('dark');
  const [fit,scale]=useState(1);
  const [height,setHeight]=useState(590);
  const stage=useRef<HTMLDivElement>(null);
  const inline=useRef<HTMLInputElement>(null);
  const epoch=useRef(0);
  const focus=useRef(false);
  const locked=locks.has(key);
  const dirty=Object.keys(changes).length>0;
  const live=resolved.screens.find(s=>s.id===screenId)!.elements.find(el=>el.id===id)!;
  const isBound=(el:string)=>flow&&flowEffects(flow,copy).some(e=>e.id===el&&e.page===screenId&&
    screen.elements.find(layer=>layer.id===el)?.kind==='text');
  const bound=isBound(id);
  const shownFlow=original||!approval?.operation?flow:approval.operation.after.flow;
  const shown=original||!approval?resolved:resolveFlow(shownFlow,approval.copy);
  const title=shown.screens.find(x=>x.id===(test||screenId))!.name;
  const inReview=!!approval;
  const disabled=busy||!!test||inReview||exporting||!!overlay;
  const current={...item,...changes};

  function root(){return stage.current?.querySelector('[data-testid="prototype-surface"]')?.shadowRoot;}
  function target(itemId:string){
    return Array.from(root()?.querySelectorAll<HTMLElement>('[data-proto-element]')??[]).find(e=>e.dataset.protoElement===itemId);
  }
  useLayoutEffect(()=>{
    const shadow=root();
    if(!shadow||!test)return;
    const pageHeight=new CSSStyleSheet();
    pageHeight.replaceSync(pageHeightRule(width));
    shadow.adoptedStyleSheets=[...shadow.adoptedStyleSheets,pageHeight];
    return ()=>{shadow.adoptedStyleSheets=shadow.adoptedStyleSheets.filter(sheet=>sheet!==pageHeight);};
  },[test,width]);
  useLayoutEffect(()=>{
    const frame=stage.current!, surface=frame.querySelector<HTMLElement>('.prototype-surface')!;
    const obs=new ResizeObserver(()=>{
      scale(Math.min(1,Math.max(.1,(frame.clientWidth-32)/width)));
      setHeight(surface.offsetHeight);
    });
    obs.observe(frame);
    obs.observe(surface);
    return ()=>obs.disconnect();
  },[width]);
  useLayoutEffect(()=>{
    if(direct) {inline.current?.focus();inline.current?.select();}
  },[!!direct]);
  useLayoutEffect(()=>{
    if(!focus.current || test || direct || approval) return;
    focus.current=false;
    target(id)?.focus({preventScroll:true});
    target(id)?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[id,screenId,test,direct,approval,revision,exporting]);
  useEffect(()=>()=>{epoch.current++;},[]);

  function discard(message=''){
    epoch.current++;peek(false);wait(false);anchor(undefined);review(undefined);patch({});tell(message);
  }
  function choose(screen:string,el:string){
    if(test||approval||exporting||busy||direct)return;
    if(screen!==screenId || el!==id){
      if(dirty){tell('Antes de cambiar de capa, revisa o descarta tu edición.');open('right');return;}
      discard();screenTo(screen);pick(el);
    }
    explain('select');open(undefined);
  }
  function startDirect(el:string){
    if(disabled||direct)return;
    if(isBound(el)){tell('Este texto procede de una reserva. Edita los datos en Flujos y estados.');explain('binding');open('right');return;}
    if(locks.has(keyOf(screenId,el))){tell('Desbloquea la capa para editarla.');explain('lock');return;}
    if(dirty&&el!==id)return;
    const node=target(el);
    if(!node)return;
    const box=node.getBoundingClientRect();
    const w=Math.min(innerWidth-24,Math.max(242,box.width));
    pick(el);tell('');open(undefined);explain('direct');
    anchor({top:Math.max(8,Math.min(innerHeight-54,box.top+box.height/2-22)),left:Math.max(12,Math.min(innerWidth-w-12,box.left+(box.width-w)/2)),width:w});
  }
  function set(ch:Lienzo11Changes,kind:Function11){
    if(locked||disabled)return;
    const next={...changes,...ch};
    for(const k of Object.keys(next) as (keyof Lienzo11Changes)[])if(next[k]===item[k])delete next[k];
    patch(next);tell('');explain(kind);
  }
  function lock(){
    if(test||exporting)return;
    const updated=new Set(locks);
    if(locked)updated.delete(key);else updated.add(key);
    protect(updated);version(v=>v+1);
    discard(locked?'Capa desbloqueada.':'Capa protegida. Se retiró cualquier edición pendiente.');
    explain('lock');
  }
  const state:Copy11={prototype:copy,groups,design,library,flow,locks:[...locks].sort()};
  const previous=priorValues(past,screenId,item);
  if(bound)previous.delete('text');
  const family=groupOf(groups[screenId],id);
  const point=useRef('');
  const pageKey=(a:Action)=>a==='group-next'||a==='ungroup'?'groups':a==='duplicate'?'duplicate':'arrange';
  async function impacts(after:Copy11,page=screenId,element=id){
    await document.fonts.ready;
    const sizes=await decodeAssets(assets);
    const boxes=(value:Copy11)=>{
      const view=resolveFlow(value.flow,value.prototype);
      return new Map(reviewSizes.map(([w])=>[w,measureCopy(view,materialize(studio.brand,value.design),assets,sizes,w)]));
    };
    const before=boxes(state),next=boxes(after);
    const effective=(data:Copy11)=>data.design?data:{...data,design:defaults(studio.brand)};
    const affected=checkImpact(effective(state),effective(after),before,next);
    const digest=await fingerprint11(JSON.stringify([revision,page,element,state,after,[...before],[...next]]));
    return {affected,digest};
  }
  async function adopt(project:Saved){
    const ticket=++epoch.current;
    await impacts(project.data);
    if(ticket!==epoch.current)throw Error('La sesión cambió. Vuelve a abrir el archivo.');
    const {data,extra}=project;
    saveRules(undefined);setTrials(undefined);setFlow(data.flow);setLibrary(data.library);
    record([]);update(data.prototype);theme(data.design);group(data.groups);protect(new Set(data.locks));attach(extra);
    undoStack([]);redoStack([]);setBaseline(undefined);version(n=>n+1);
    const start=home(data.prototype)!;
    screenTo(start.id);pick(first(start.elements));panel(undefined);open(undefined);coach(false);
    const restoredLabel=start.elements.find(el=>el.id==='entrar')?.text??'';
    track(progress(initialPractice,{type:'edit',label:restoredLabel}));
    focus.current=true;discard('Copia verificada y abierta. Tu archivo sigue intacto.');
  }
  function remember(prototype:Prototype,page:string,el:string,changed:string):Snapshot{
    return {prototype,screen:page,item:el,key:changed,groups,design,library,flow};
  }
  function history(redo=false){
    const next=(redo?future:past)[0];
    if(!next||disabled||dirty||direct)return;
    const go=()=>{
      const saved=remember(copy,screenId,id,next.key);
      undoStack(redo?[saved,...past]:past.slice(1));
      redoStack(redo?future.slice(1):[saved,...future]);
      update(next.prototype);theme(next.design);setFlow(next.flow);setLibrary(next.library);group(next.groups);pick(next.item);screenTo(next.screen);
      focus.current=true;version(v=>v+1);discard(redo?'Cambio recuperado.':'Cambio deshecho.');explain('undo');
    };
    if(!locks.size){go();return;}
    const ticket=++epoch.current;
    wait(true);
    void impacts({...state,prototype:next.prototype,groups:next.groups,design:next.design,library:next.library,flow:next.flow}).then(()=>{
      if(ticket===epoch.current)go();
    }).catch(e=>{
      if(ticket!==epoch.current)return;
      tell(e.message);explain('lock');open('right');
    }).finally(()=>{if(ticket===epoch.current)wait(false);});
  }
  async function arrange(action:Action,expected?:string){
    if(busy||test||dirty||locked||exporting||direct||overlay||(!expected&&approval))return;
    const ticket=++epoch.current;
    wait(true);explain(pageKey(action));open('right');tell('Comprobando la distribución…');
    try{
      const protectedIds=new Set(screen.elements.filter(el=>locks.has(keyOf(screenId,el.id))).map(el=>el.id));
      const next=changeLayers(screen,groups[screenId]??{},protectedIds,id,action);
      const prototype={...copy,screens:copy.screens.map(p=>p.id===screenId?next.screen:p)};
      const folders={...groups,[screenId]:next.groups};
      const {digest,affected}=await impacts({...state,prototype,groups:folders});
      if(ticket!==epoch.current)return;
      if(!expected){
        const labels=next.screen.elements.filter(el=>affected.includes(keyOf(screenId,el.id))).map(el=>el.text||el.id);
        review({copy:prototype,layout:{action,digest,labels,selected:next.selected}});
        tell('Se comprobó la distribución en cuatro anchos.');return;
      }
      if(expected!==digest)throw Error('Cambió la distribución. Vuelve a revisar el alcance.');
      undoStack([remember(copy,screenId,id,key),...past].slice(0,50));
      redoStack([]);update(prototype);group(folders);pick(next.selected);version(v=>v+1);
      focus.current=true;discard('Organización aplicada en la copia.');open(undefined);
    }catch(e){
      if(ticket===epoch.current){review(undefined);tell(e instanceof Error?e.message:'No se pudo aplicar el cambio.');}
    }finally{if(ticket===epoch.current)wait(false);}
  }
  async function inspect(operation:Operation,expected?:string){
    if(busy||test||dirty||direct||exporting||(!expected&&approval))return;
    const ticket=++epoch.current;
    let {after}=operation;
    panel(undefined);wait(true);open('right');explain(operation.topic);tell('Revisando las pantallas…');
    try{
      if(!expected){
        if(['brand','alternatives'].includes(operation.topic)){
          assertStyleOnly(state,after,'theme');
          if(library&&after.design){
            const updated=syncLibrary(library,after.design);
            const lost=Object.entries(library.aliases).filter(([from])=>!updated.aliases[from]);
            if(lost.length)operation={...operation,detail:[...operation.detail,
              ...lost.map(([from,to])=>'Se desvincula el alias de '+label11(from)+' → '+label11(to)+'. Se guarda el color resultante.')]};
            after={...after,library:updated};
          }
        }
        if(operation.topic==='batch')assertStyleOnly(state,after,'layers');
        if(['importDesign','aliases','conflicts','resources'].includes(operation.topic))assertStyleOnly(state,after,'library');
      }
      if(after.library&&after.design)validateLibrary(after.library,after.design);
      validateMap(after.prototype);
      const page=operation.source?.page??screenId,element=operation.source?.id??id;
      const {digest,affected}=await impacts(after,page,element);
      if(ticket!==epoch.current)return;
      if(!expected){
        screenTo(page);pick(element);
        review({copy:after.prototype,operation:{...operation,after,digest,count:affected.length}});
        tell('Revisión lista. La copia sigue intacta.');return;
      }
      if(expected!==digest)throw Error('La propuesta cambió. Revisa el alcance de nuevo.');
      undoStack([remember(copy,screenId,id,key),...past].slice(0,50));redoStack([]);
      update(after.prototype);theme(after.design);setFlow(after.flow);setLibrary(after.library);version(v=>v+1);
      if(operation.topic==='detail'){screenTo('reserva');pick('regresar');}
      focus.current=true;discard(operation.title+' · Cambio aplicado en la copia.');open(undefined);
    }catch(e){
      if(ticket===epoch.current){review(undefined);peek(false);tell(e instanceof Error?e.message:'No se pudo revisar la copia.');}
    }finally{if(ticket===epoch.current)wait(false);}
  }
  function recoverProperty(prop:Property11,inherit=false){
    if(locked||disabled||dirty||(!inherit&&!previous.has(prop)))return;
    const value=inherit?undefined:previous.get(prop);
    const prototype=reviseLayer(copy,screenId,id,layer=>{
      if(prop==='text')layer.text=String(value);
      else if(value===undefined)delete layer[prop];
      else if(prop==='fill')layer.fill=String(value);
      else layer.fontSize=Number(value);
    });
    void inspect({after:{...state,prototype},topic:inherit?'override':'restore',title:inherit?'Usar fondo heredado':'Recuperar propiedad',
      detail:[screen.name+' · '+props11[prop],(item[prop]??'Heredado')+' → '+(value??'Heredado'),'Las demás propiedades se conservan.']});
  }
  const tools={data:state,close:()=>panel(undefined),guide,
    review:(operation:Operation)=>void inspect(operation),select:(page:string,el:string)=>{
      panel(undefined);choose(page,el);focus.current=true;
      if(page===screenId&&el===id)requestAnimationFrame(()=>target(el)?.focus());
    }};
  function subset(k:keyof Lienzo11Changes,include:boolean){
    if(!approval?.proposal||busy)return;
    const selected=Object.fromEntries(Object.entries(changes).filter(([field])=>
      field===k?include:Object.hasOwn(approval.proposal!.changes,field)));
    if(!Object.keys(selected).length){
      peek(false);review({copy,proposal:{...approval.proposal,changes:{}}});tell('Elige al menos una propiedad para aplicar.');return;
    }
    // Reflect the choice immediately and retire the previous approval before measuring again.
    review({copy,proposal:{...approval.proposal,changes:selected}});
    void compare(false,selected);
  }
  async function compare(apply=false,partial?:Lienzo11Changes){
    if(apply&&approval?.operation)return inspect(approval.operation,approval.operation.digest);
    if(apply&&approval?.layout)return arrange(approval.layout.action,approval.layout.digest);
    if(busy||locked||!dirty||test||exporting||(apply&&!approval?.digests))return;
    const turn=++epoch.current;
    const selection={projectId:studio.projectId,revision:studio.revision+revision,prototypeId:copy.id,screenId,elementId:id};
    const proposal=apply?approval!.proposal!:{selection,changes:partial??{...changes}};
    const source={kind:'prototype' as const,projectId:studio.projectId,revision:selection.revision,prototype:copy};
    peek(false);wait(true);anchor(undefined);tell('Comprobando las demás capas…');explain('review');open('right');
    try{
      await document.fonts.ready;
      const sizes=await decodeAssets(assets);
      if(turn!==epoch.current)return;
      const gate=createLienzo11Session({
        source, current:()=>epoch.current===turn,
        permit:{selection,active:true,locked,version:revision,canPreview:true,canApplyCopy:true,
          allowed:screen.kind==='custom'?['text','fill','fontSize','x','y','width','height']:['text','fill','fontSize']},
        protectedProperties:item.kind==='image'?['fontSize','fill']:item.kind==='shape'?['fontSize']:[],
        views:reviewSizes.map(([size,name])=>({name,measure:proto=>measureCopy(resolveFlow(flow,proto),brand,assets,sizes,size)})),
      });
      const checked=apply?await gate.approveCopy(proposal,approval!.digests!):await gate.preview(proposal);
      if(turn!==epoch.current)return;
      if(!checked.ok){review(undefined);tell(checked.message);return;}
      const {copy:result,digests}=checked;
      if(!apply){
        review({copy:result,proposal,digests});
        tell('Sin desplazamientos en las otras capas en los cuatro anchos.');
      }else{
        undoStack([remember(copy,screenId,id,key),...past].slice(0,50));
        redoStack([]);update(result);version(v=>v+1);
        focus.current=true;discard('Cambio aplicado en la copia.');open(undefined);
      }
    }catch{if(turn===epoch.current){review(undefined);tell('No se pudo medir la propuesta. La copia se conserva.');}}
    finally{if(turn===epoch.current)wait(false);}
  }

  function toggleTest(){
    if(test){focus.current=true;play('');tell('');return;}
    if(approval||dirty||busy||exporting||direct){tell('Termina la edición antes de probar.');return;}
    record(['Copia '+revision+' · Inicio en '+screen.name+' · '+width+' px']);
    play(screen.id);explain('test');tell('');open(undefined);
  }
  async function restore(file?:File){
    if(!file||!session.recover||busy||!exporting)return;
    const ticket=++epoch.current;
    wait(true);tell('Verificando el archivo…');
    try{
      const next=await session.recover(file);
      if(ticket!==epoch.current)return;
      if(!next){tell('El archivo no coincide. Selecciona el original de hasta 8 MB.');return;}
      resources(next);tell('Imagen verificada y recuperada en la copia.');
    }catch{if(ticket===epoch.current)tell('No se pudo leer el archivo. Vuelve a elegir el original.');}
    finally{if(ticket===epoch.current)wait(false);}
  }
  async function develop(react:boolean){
    if(busy||dirty||approval||test||!exporting||(react&&issues.length))return;
    const ticket=++epoch.current;
    wait(true);explain(react?'react':'variables');
    try{
      await exportDevelopment(state,{assets,brand:studio.brand},react);
      if(ticket===epoch.current)tell(react?'Código listo. Descomprime el ZIP y sigue el README.':'Variables guardadas en JSON.');
    }catch{if(ticket===epoch.current)tell('No se pudo preparar la descarga. Comprueba los recursos.');}
    finally{if(ticket===epoch.current)wait(false);}
  }
  async function publish(light:boolean){
    if(busy||dirty||approval||test||!exporting||(!light&&issues.length))return;
    const ticket=++epoch.current;
    wait(true);
    try{
      const message=await session.publish(structuredClone(resolved),light,brand);
      if(ticket===epoch.current){
        tell(message);
        if(session.brumaPractice&&!light)track(p=>progress(p,{type:'download',label,format:'html',start:copy.startId}));
      }
    }catch{if(ticket===epoch.current)tell('No se guardó el HTML. Revisa el destino y vuelve a intentarlo.');}
    finally{if(ticket===epoch.current)wait(false);}
  }
  function cancelDraft(){
    focus.current=true;discard();open(undefined);
  }
  function back(){
    if(help){guide(undefined);return;}
    if(direct){cancelDraft();return;}
    if(drawer&&!approval&&!exporting&&!dirty&&matchMedia('(max-width:1030px)').matches){open(undefined);return;}
    if(test){toggleTest();return;}
    if(exporting){if(!busy){focus.current=true;showOutput(false);open(undefined);tell('');}return;}
    cancelDraft();
  }
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if(help||e.defaultPrevented)return;
      if(e.key==='F1'){
        e.preventDefault();
        const control=e.composedPath().find((v):v is HTMLElement=>v instanceof HTMLElement&&!!v.dataset.help);
        guide((control?.dataset.help as Function11|undefined)??topic);
        return;
      }
      if(overlay)return;
      if(visiblePanel&&e.key==='Tab'){
        const region=stageMenu.current?.querySelector<HTMLElement>('.le-shown');
        const steps=Array.from(region?.querySelectorAll<HTMLElement>('button:enabled,summary,input:enabled,textarea:enabled')??[])
          .filter(el=>el.getClientRects().length>0);
        const first=steps[0],last=steps.at(-1);
        if(!first||!last)return;
        if(!region?.contains(document.activeElement)||document.activeElement===(e.shiftKey?first:last)){
          e.preventDefault();(e.shiftKey?last:first).focus();
        }
        return;
      }
      if(e.key==='Escape'){e.preventDefault();back();return;}
      if(e.composedPath().some(x=>x instanceof HTMLInputElement||x instanceof HTMLTextAreaElement))return;
      if(e.key==='F2'){e.preventDefault();startDirect(id);}
      if(e.metaKey||e.ctrlKey){
        const k=e.key.toLowerCase();
        if(k==='z'||k==='y'){e.preventDefault();history(k==='y'||e.shiftKey);}
        if(k==='enter'){e.preventDefault();toggleTest();}
      }
    }
    window.addEventListener('keydown',keys);return()=>window.removeEventListener('keydown',keys);
  });
  const hint=(k:Function11)=> <button {...context(k)} type="button" className="le-hint" title="Abrir guía y ejercicio" onClick={()=>guide(k)}>
    <span>{guidance[k].hint}</span><strong>Ver guía y ejercicio →</strong></button>;

  return <div className={'le-app le-'+mode}>
    <header className="le-top" inert={!!direct||!!visiblePanel}>
      <div className="le-name">
        <svg width="25" height="25" viewBox="0 0 100 100" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="9" strokeLinecap="square" d="M19 15H8v70h11M81 15h11v70H81M29 68l21-36 21 36"/><path fill="var(--le-blue)" d="M43 61h14v14H43z"/></svg>
        <strong>LIENZO <small>1.1</small></strong><span>{copy.name}</span>
      </div>
      <nav><button {...context(test?'test':'open')} aria-pressed={!test&&!approval} disabled={!!approval||exporting} onClick={()=>{if(test)toggleTest();}}>
        <Icon name="canvas"/>Diseñar</button>
        <button {...context('test')} disabled={busy||!!approval||exporting||dirty} onClick={toggleTest} aria-pressed={!!test}>
        <span aria-hidden="true">{test?'←':'▷'}</span>{test?'Volver a editar':'Probar'}</button>
        <button {...context('review')} disabled={!dirty||busy||!!approval} aria-pressed={!!approval} onClick={()=>void compare()}>Revisar</button>
      </nav>
      <div className="le-tools"><button {...context('package')} className="le-file" disabled={disabled||dirty} onClick={()=>{open(undefined);panel('archive');}}>Archivo</button>
        <button {...context('theme')} title="Cambiar tema" aria-label="Cambiar tema" onClick={()=>{toggle(mode==='dark'?'light':'dark');explain('theme');}}>{mode==='dark'?'☼':'◐'}</button>
        <button {...context('help')} onClick={()=>guide(test?'test':exporting?(issues.length?'assets':'export'):approval?'review':topic)} title="Guías de uso · F1" aria-label="Guías de uso">?</button>
        <button {...context('export')} className="le-action" onClick={()=>{explain(issues.length?'assets':'export');showOutput(true);open('right');tell('');}} disabled={disabled||dirty}>Exportar</button>
      </div>
    </header>
    <div className="le-layout" ref={stageMenu} inert={!!direct}>
      {drawer&&<button {...context(drawer==='left'?'select':'style')} tabIndex={-1} aria-label="Cerrar fondo del panel" className="le-scrim" onClick={()=>open(undefined)}/>}
      {!test&&<aside {...context('select')} className={'le-left '+(drawer==='left'?'le-shown':'')}>
        {compact&&<button className="le-dismiss" onClick={()=>open(undefined)}>Cerrar capas ×</button>}
        <div className="le-scroll">
          <section><div className="le-row le-map-title"><h3>Pantallas</h3>
            <button {...context('map')} className="le-link" disabled={disabled||dirty} onClick={()=>{open(undefined);panel('map');}}>
              <Icon name="connectors" size={15}/>Mapa</button></div>
            {copy.screens.map(s=><button key={s.id} disabled={disabled} className="le-line" aria-pressed={s===screen} onClick={()=>choose(s.id,first(s.elements))}><Icon name="frame" size={16}/>{s.name}</button>)}
          </section>
          <section className="le-project">
            {free&&<button {...context('open')} disabled={disabled||dirty} onClick={()=>{open(undefined);free();}}>＋ Estudio libre</button>}
            <button {...context('brand')} disabled={disabled||dirty} onClick={()=>{open(undefined);panel('brand');}}>
              <i style={{backgroundColor:brand.primary,boxShadow:'5px 0 '+brand.accent}}/>Marca</button>
            <button {...context('audit')} disabled={disabled||dirty} onClick={()=>{open(undefined);panel('audit');}}>Accesibilidad</button>
          </section>
          <section className="le-layers"><div className="le-row le-map-title"><h3>Capas <span className="le-count">{screen.elements.length}</span></h3>
            <button {...context('precision')} className="le-link" disabled={disabled||dirty} onClick={()=>{open(undefined);panel('precision');}}><Icon name="fit" size={15}/>Precisión</button></div>
            {screen.elements.map(e=><button key={e.id} disabled={disabled} className={'le-line'+(groupOf(groups[screenId],e.id)?' le-nested':'')} aria-pressed={e===item} onClick={()=>choose(screen.id,e.id)}>
              <Icon name={e.kind==='button'?'button':e.kind==='image'?'image':e.kind==='shape'?'rect':'text'} size={16}/>
              <span>{resolved.screens.find(s=>s.id===screen.id)?.elements.find(x=>x.id===e.id)?.text||labels[e.kind]}</span>
              {groupOf(groups[screenId],e.id)&&<small title="Grupo">{'G'+(Object.keys(groups[screenId]!).indexOf(groupOf(groups[screenId],e.id)![0])+1)}</small>}{locks.has(keyOf(screen.id,e.id))&&<Icon name="lock" size={14}/>}</button>)}
          </section>
          <section className="le-workspace">
            <button {...context('alternatives')} disabled={disabled||dirty} onClick={()=>{open(undefined);panel('options');}}><Icon name="canvas" size={16}/>Alternativas</button>
            <button {...context('flow')} disabled={disabled||dirty} onClick={()=>{open(undefined);panel('flow');}}><Icon name="connectors" size={16}/>Flujos y estados</button>
            <button {...context('direction')} disabled={disabled||dirty} onClick={()=>{open(undefined);panel('direction');}}><Icon name="image" size={16}/>Dirección visual</button>
            <button {...context('importDesign')} disabled={disabled||dirty} onClick={()=>{open(undefined);panel('variables');}}><Icon name="layers" size={16}/>Importar estilos</button>
          </section>
          <section {...context('groups')} className="le-organize">
            <div className="le-row"><h3>{family?'Grupo · '+family[1].length+' capas':'Organizar'}</h3>
              <button onClick={()=>guide('groups')} aria-label="Guía para organizar">?</button></div>
            <div className="le-arrange">
              {([family?'ungroup':'group-next','up','down','duplicate'] as Action[]).map(a=>
                <button key={a} {...context(pageKey(a))} disabled={disabled||dirty||locked}
                  onClick={()=>void arrange(a)} title={guidance[pageKey(a)].hint}>
                  {a==='up'?'↑ ':a==='down'?'↓ ':''}{layerActions[a]}</button>)}
            </div>
          </section>
        </div>
        <button {...context('assignment')} className="le-simulate" disabled={disabled||dirty} onClick={()=>{open(undefined);panel('assignment');}}>Simular encargo</button>
        <button {...context('help')} className="le-library-link" onClick={()=>guide('help')}>Guías de uso <kbd>F1</kbd></button>
      </aside>}
      <main inert={!!visiblePanel}>
        <div className="le-controls">
          {!test&&<div><button className="le-compact" {...context('select')} aria-label="Mostrar capas" onClick={e=>{trigger.current=e.currentTarget;open('left');}}><Icon name="layers"/></button>
            <button {...context('undo')} aria-label="Deshacer" title="Deshacer · Ctrl Z" onClick={()=>history()} disabled={!past.length||disabled||dirty}><Icon name="undo"/></button>
            <button {...context('undo')} aria-label="Rehacer" title="Rehacer · Ctrl Y" onClick={()=>history(true)} disabled={!future.length||disabled||dirty}><Icon name="redo"/></button></div>}
          <nav {...context('size')} aria-label="Tamaño simulado">{devices.map(([w,n])=><button key={w} title={n+' · '+w+' px'} aria-pressed={w===width} onClick={()=>{resize(w);explain('size');}}>{n}</button>)}</nav>
          {!test&&<div><button {...context('multi')} className="le-compare-btn" disabled={busy||dirty||!!approval||exporting} onClick={()=>{panel('multi');open(undefined);}}>Comparar</button>
            <span>{Math.round(fit*100)}%</span><button className="le-compact" {...context(approval?'review':exporting?'export':'style')} aria-label="Mostrar propiedades" onClick={e=>{trigger.current=e.currentTarget;open('right');}}>☷</button></div>}
        </div>
        {coaching&&!test&&!approval&&(!dirty||!!direct)&&!exporting&&<div {...context('practice')} className="le-info le-lesson">
          <span role="status"><b>{count}</b>{missingStep?'En Exportar, recupera la imagen para completar la práctica con el HTML completo.':tip}</span>
          <button onClick={()=>guide(missingStep?'assets':nextHelp)}>Guía</button>
          <button onClick={()=>coach(false)} aria-label="Ocultar práctica">×</button>
        </div>}
        {test&&<div {...context('test')} className="le-info">Prueba local · Usa ana@example.com y bosque26 <button onClick={()=>guide('test')}>Ver guía</button></div>}
        <div onClickCapture={e=>{
          const button=e.nativeEvent.composedPath().find(v=>v instanceof HTMLButtonElement&&v.dataset.protoElement);
          if(button instanceof HTMLButtonElement){
            point.current=button.dataset.protoElement??'';
            if(test){
              const shadow=root();
              const index=Array.from(shadow?.querySelectorAll('button[data-proto-target]')??[]).indexOf(button)+1;
              const invalid=Array.from(shadow?.querySelectorAll('input')??[]).findIndex(el=>!el.validity.valid);
              const to=copy.screens.find(s=>s.id===button.dataset.protoTarget)?.name;
              // Keep only structural metadata, never values, field names or user text.
              const result=invalid>=0?'Revisar campo '+(invalid+1):to?'→ '+to:'Falta destino';
              record(list=>[list[0]!,...list.slice(1).slice(-19),title+' · '+width+' px · Botón '+index+' · '+result]);
            }
          }
        }} {...context(test?'test':approval?'review':'select')} className="le-board" ref={stage} onDoubleClick={e=>{
          const picked=e.nativeEvent.composedPath().find(el=>el instanceof HTMLElement && el.dataset.protoElement);
          if(picked instanceof HTMLElement&&picked.dataset.protoElement)startDirect(picked.dataset.protoElement);
        }}>
          <div className="le-view" style={{width:width*fit,height:height*fit+30}}>
            <div className="le-caption"><span>{title}{shownFlow?' · '+serviceStates[shownFlow.state]:''}</span><span>{width}{test?' × '+viewportHeight(width):''} px</span></div>
            <div style={{width,transform:'scale('+fit+')',transformOrigin:'0 0'}}>
              <PrototypeSurface prototype={shown} brand={!original&&approval?.operation?materialize(studio.brand,approval.operation.after.design):brand} assets={assets} screenId={test||screen.id}
                mobile={width===390} editing={!test} readOnly={false}
                selectedId={original?id:approval?.layout?.selected??id} onSelect={el=>choose(screen.id,el)} onNavigate={s=>{
                  const from=resolved.screens.find(row=>row.id===test);
                  const links=from?.elements.filter(e=>e.kind==='button'&&e.targetId===s);
                  if(session.brumaPractice&&links?.length){
                    const button=links.length===1?links[0]!.id:point.current;
                    point.current='';
                    track(p=>progress(p,{type:'navigate',label,from:test,button,to:s}));
                  }
                  play(s);
                }}/>
            </div>
          </div>
        </div>
        {!test&&<div className="le-dock">
          {approval?<button {...context('review')} onClick={()=>peek(!original)}>{original?'Ver propuesta':'Ver original'}</button>
            :exporting?<button {...context('export')} onClick={back} disabled={busy}>Cerrar entrega</button>:<>
            <button {...context('direct')} onClick={()=>startDirect(id)} disabled={disabled||locked||bound}><Icon name="text"/>{item.kind==='image'?'Texto alternativo':'Editar texto'} <kbd>F2</kbd></button>
            <button {...context('lock')} onClick={lock} title={locked?'Desbloquear capa':'Bloquear capa'}><Icon name="lock" size={16}/>{locked?'Desbloquear':'Bloquear'}</button>
          </>}
        </div>}
      </main>
      {!test&&<aside {...context(exporting?(issues.length?'assets':'export'):approval?'review':'direct')} className={'le-right '+(drawer==='right'?'le-shown':'')}>
        {compact&&<button className="le-dismiss" onClick={()=>open(undefined)}>Ver diseño ×</button>}
        <div className="le-scroll">
        {exporting?<section>
          <h2>Exportar proyecto</h2><p>Desde {home(copy)?.name} · {copy.screens.length} pantallas · Copia {revision}</p>
          {issues.length?<div className="le-warning">{issues.map(t=><p key={t}>{t}</p>)}</div>:<p>Recursos verificados. El archivo incluye el diseño y la navegación. Usa las fuentes disponibles en el dispositivo.</p>}
          {!!issues.length&&session.recover&&<div {...context('assets')}>
            <input ref={fileChoice} style={{display:'none'}} type="file" accept="image/webp" aria-label="Imagen original"
              onChange={e=>{void restore(e.target.files?.[0]);e.target.value='';}}/>
            <button className="le-wide le-recover" disabled={busy} onClick={()=>fileChoice.current?.click()}>Buscar imagen original</button>
          </div>}
          <button className="le-action le-wide" disabled={busy||!!issues.length} onClick={()=>void publish(false)}>Descargar HTML</button>
          <button {...context('package')} className="le-wide le-secondary" disabled={busy} onClick={()=>{showOutput(false);open(undefined);panel('archive');}}>Proyecto editable · ZIP</button>
          <div {...context('react')} className="le-row"><button className="le-wide le-secondary" disabled={busy||!!issues.length} onClick={()=>void develop(true)}>Descargar React</button>
            <Learn topic="react" guide={guide}/></div>
          <p>El código React requiere compilación. Para seguir en LIENZO guarda el proyecto editable.</p>
          <div {...context('variables')} className="le-row"><button className="le-wide le-secondary" disabled={busy} onClick={()=>void develop(false)}>Variables de marca</button>
            <Learn topic="variables" guide={guide}/></div>
          <details {...context('assets')}><summary>Otras opciones</summary><p>La copia ligera omite el logotipo y todas las imágenes. Conserva el texto y la navegación.{coaching&&step==='export'?' Para completar la práctica, descarga la versión con imágenes.':''}</p>
            <button className="le-secondary le-wide" disabled={busy} onClick={()=>void publish(true)}>Descargar sin imágenes</button>
          </details>
          <button className="le-wide" disabled={busy} onClick={back}>Volver al editor</button>
          {hint(issues.length?'assets':'export')}
        </section>:approval?<section>
          <h2>Revisar cambio</h2>
          {approval.operation?<div className="le-impact" {...context(approval.operation.topic)}>
            <h3>{approval.operation.title}</h3>
            <ol>{approval.operation.detail.map((text,i)=><li key={i}>{text}</li>)}</ol>
            <p>{approval.operation.count} capas afectadas en el proyecto.</p>
            {hint(approval.operation.topic)}
          </div>:approval.layout?<div {...context('impact')} className="le-impact">
            <h3>{layerActions[approval.layout.action]} · {screen.name}</h3>
            <p>La operación incluye el nuevo orden y los desplazamientos de estas capas.</p>
            <ol>{approval.layout.labels.map((label,i)=><li key={i}>{label}</li>)}</ol>
            {hint('impact')}
          </div>:<p>{screen.name} / {labels[item.kind]} · Solo esta pieza</p>}
          {Object.keys(changes).length>1&&<div {...context('subset')} className="le-row">
            <p>Elige qué aplicar. Al confirmar se descarta lo que dejes sin marcar.</p><Learn topic="subset" guide={guide}/></div>}
          {(Object.keys(changes) as (keyof Lienzo11Changes)[]).map(k=>{
            const include=!!approval.proposal&&Object.hasOwn(approval.proposal.changes,k);
            return <div className={'le-diff'+(include?'':' le-excluded')} key={k}>
              {Object.keys(changes).length>1?<label {...context('subset')}><input type="checkbox" checked={include} disabled={busy}
                onChange={e=>subset(k,e.target.checked)}/>{fields[k]}</label>:<b>{fields[k]}</b>}
              <small>Antes</small><div>{item[k]??'Heredado'}</div>
              <small>{include?'Propuesta':'Queda fuera'}</small><div>{changes[k]}</div></div>;
          })}
          <p>{approval.operation?'Se comprobó la ida y la vuelta.':'Se conserva la navegación.'} Se midieron las capas a 390, 768, 1120 y 1440 px.</p>
          <button {...context(approval.layout?'impact':'review')} className="le-action le-wide" disabled={busy||!!approval.proposal&&!approval.digests} onClick={()=>void compare(true)}>Aplicar en copia</button>
          {approval.proposal&&<button className="le-wide" disabled={busy} onClick={()=>{peek(false);review(undefined);tell('');}}>Seguir editando</button>}
          <button className="le-wide" disabled={busy} onClick={back}>Descartar cambio</button>
          <button {...context('lock')} className="le-wide" disabled={locked} onClick={lock}><Icon name="lock"/>{locked?'Capa protegida':'Bloquear capa'}</button>
          {approval.proposal&&hint('review')}
        </section>:<>
          <section><div className="le-row"><h2>{labels[item.kind]}</h2>
            <button {...context('lock')} onClick={lock} title={locked?'Desbloquear capa':'Bloquear capa'} aria-label={locked?'Desbloquear capa':'Bloquear capa'} aria-pressed={locked}><Icon name="lock"/></button></div>
            <label>{item.kind==='image'?'Texto alternativo':'Contenido'}
              <textarea rows={2} value={bound?live.text:current.text} disabled={locked||busy||bound} onChange={e=>set({text:e.target.value},'direct')} maxLength={2000}/>
            </label>
            {bound&&<button {...context('binding')} className="le-link" disabled={busy||dirty} onClick={()=>{open(undefined);panel('flow');}}>Reserva vinculada · Editar datos</button>}
            {item.targetId&&<button {...context('test')} className="le-link" onClick={()=>guide('test')}><Icon name="connectors" size={15}/>Al pulsar → {copy.screens.find(s=>s.id===live.targetId)?.name}</button>}
          </section>
          {item.kind!=='image'&&<section {...context('style')}>
            <h3>Apariencia</h3>
            {item.kind!=='shape'&&<label className="le-row">Tamaño de texto <input type="number" disabled={locked||busy} aria-label="Tamaño de texto" min={12} max={120} placeholder="Auto" value={current.fontSize??''} onChange={e=>set({fontSize:Number(e.target.value)},'style')}/></label>}
            <label className="le-row">Fondo<input type="color" disabled={locked||busy} value={current.fill??(item.kind==='button'?brand.primary:brand.background)} onChange={e=>set({fill:e.target.value},'style')}/></label>
            <div {...context('override')} className="le-row le-source">
              {item.fill?<button className="le-link" disabled={locked||busy||dirty} onClick={()=>recoverProperty('fill',true)}>Usar fondo heredado</button>:
                <small>{item.kind==='button'?'Marca · Principal':'Fondo de la plantilla'}</small>}
              <Learn topic="override" guide={guide}/>
            </div>
            {screen.kind==='custom'&&(['x','y','width','height'] as const).every(k=>item[k]!=null)&&(['x','y','width','height'] as const).map(k=><label key={k} className="le-row">{fields[k]} (%)<input type="number" min={k==='x'||k==='y'?0:1} max={100} value={current[k]} disabled={locked||busy} onChange={e=>set({[k]:Number(e.target.value)},'style')}/></label>)}
          </section>}
          <section>
            <button {...context('review')} className="le-action le-wide" disabled={!dirty||busy||locked} onClick={()=>void compare()}>Revisar cambio</button>
            {dirty&&<button {...context('review')} className="le-wide" onClick={cancelDraft}>Descartar edición</button>}
            {!!previous.size&&<details {...context('restore')}><summary>Recuperar propiedad</summary>
              <p>Último valor distinto de esta capa en la sesión.</p>
              {[...previous].map(([k,value])=><button key={k} className="le-restore" disabled={dirty||locked||busy}
                aria-label={'Recuperar '+props11[k]} onClick={()=>recoverProperty(k)}>{props11[k]}<small>{value??'Heredado'}</small></button>)}
              <button className="le-link" onClick={()=>guide('restore')}>Guía de recuperación</button></details>}
            <details {...context('select')}><summary>Origen</summary><p>{screen.name} / {id}</p><p>Documento {screen.sourceDocumentId} · Marco {screen.sourceFrameId} · Versión {screen.sourceRevision}</p></details>
            {hint(locked?'lock':topic)}
          </section></>}
        {notice&&<p className="le-msg" role="status">{notice}</p>}
        </div>
      </aside>}
    </div>
    <footer><span>Original v{studio.revision} · Copia local {revision}</span><span>{test?'Prueba con datos ficticios':dirty?'Cambio pendiente de revisión':'Sin escritura en el original'}</span></footer>
    {direct&&<div {...context('direct')} className="le-inline" style={direct}>
      <input ref={inline} aria-label="Editar en el lienzo" value={current.text} onChange={e=>set({text:e.target.value},'direct')} maxLength={2000}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();if(dirty)void compare();else back();}}}/>
      <button className="le-action" disabled={!dirty} aria-label="Revisar texto" onClick={()=>void compare()}>✓</button>
      <button aria-label="Cancelar texto" onClick={back}>×</button>
    </div>}
    {overlay==='options'&&<OptionsPanel {...tools} {...{memory,trials,setTrials,assets,revision}} brand={studio.brand}/>}
    {overlay==='direction'&&<DirectionPanel {...tools} memory={memory} assets={assets} save={rules=>{
      saveRules(rules);setTrials(undefined);panel(undefined);explain('preferences');
      tell(rules?'Preferencias guardadas para esta copia. Abre Alternativas para probarlas.':'Preferencias y propuestas de esta sesión borradas.');
    }}/>}
    {overlay==='variables'&&<VariablesPanel {...tools} {...{brand,assets}}/>}
    {overlay==='flow'&&<FlowPanel {...tools} {...{brand,assets,page:screenId,item:id}}/>}
    {overlay==='precision'&&<PrecisionPanel {...tools} {...{brand,assets,page:screenId,item:id}}/>}
    {overlay==='assignment'&&<AssignmentPanel guide={guide} close={()=>panel(undefined)}/>}
    {overlay==='brand'&&<BrandPanel {...tools} brand={studio.brand}/>}
    {overlay==='map'&&<MapPanel {...tools} page={screenId} item={id}/>}
    {overlay==='audit'&&<AuditPanel {...tools} data={{...state,prototype:resolved}} brand={studio.brand} assets={assets} trace={trace} clear={()=>record([])}/>}
    {overlay==='archive'&&<FilePanel {...{data:state,brand:studio.brand,assets,template:initial,extra,adopt,revision,guide}}
      missing={!!issues.length} close={()=>panel(undefined)}/>}
    {overlay==='multi'&&<ComparePanel {...{data:state,brand:studio.brand,assets,screenId,revision,guide,baseline}}
      approve={()=>setBaseline({data:structuredClone(state),revision})} close={()=>panel(undefined)}/>}
    {help&&<Guide11 deferred={!!overlay||!!test||!!approval||!!direct||exporting||dirty} resume={session.brumaPractice?()=>{
      coach(true);if(!test&&!approval&&!exporting&&!dirty)open(undefined);guide(undefined);
    }:undefined} topic={help} close={()=>guide(undefined)}/>}
  </div>;
}
