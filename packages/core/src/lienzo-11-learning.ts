import type {FreeDoc} from './lienzo-11-free.ts';
import {auditUX11} from './lienzo-11-audit.ts';

// Aprender con permiso: los registros se leen en memoria, se reducen a recuentos y no se guardan.
// En el documento solo quedan los experimentos que la persona escribe.
export type Event11={session:number;page:string;kind:'view'|'tap'|'goal';layer?:string;version?:string;x?:number;y?:number;order:number};
export type Data11={events:Event11[];sessions:number;ignored:number;versions:string[]};
export type Result11={date:string;a:{sessions:number;goals:number};b:{sessions:number;goals:number};decision:'keep'|'drop'|'repeat';note:string};
export type Experiment11={id:string;hypothesis:string;change:string;page:string;layer?:string;target:number;stop:number;sample:number;result?:Result11};

const maxBytes=8*1024*1024,maxRows=100000;
const columns=['session','screen','event','piece','version','x','y','time'];
const fold=(s:string)=>s.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const aliases:Record<string,string>={sesion:'session',pantalla:'screen',evento:'event',pieza:'piece',variante:'version',tiempo:'time'};
const kinds:Record<string,Event11['kind']>={view:'view',vista:'view',tap:'tap',toque:'tap',clic:'tap',click:'tap',goal:'goal',meta:'goal'};

/** CSV con comillas. Se acepta coma o punto y coma según la cabecera. */
export function readCSV11(raw:string):string[][]{
  const first=raw.slice(0,raw.search(/\r?\n|$/)),mark=first.split(';').length>first.split(',').length?';':',';
  const rows:string[][]=[];
  let row:string[]=[],cell='',quoted=false;
  for(let i=0;i<raw.length;i++){
    const c=raw[i]!;
    if(quoted){
      if(c!=='"')cell+=c;
      else if(raw[i+1]==='"'){cell+='"';i++;}
      else quoted=false;
    }else if(c==='"'&&!cell)quoted=true;
    else if(c===mark){row.push(cell);cell='';}
    else if(c==='\n'||c==='\r'){
      if(c==='\r'&&raw[i+1]==='\n')i++;
      row.push(cell);cell='';
      if(row.some(v=>v.trim()))rows.push(row);
      row=[];
      if(rows.length>maxRows+1)throw Error('El registro supera 100 000 filas. Divide el periodo.');
    }else cell+=c;
  }
  if(quoted)throw Error('El CSV tiene unas comillas sin cerrar.');
  row.push(cell);
  if(row.some(v=>v.trim()))rows.push(row);
  return rows;
}
/** Correos, teléfonos y direcciones de red no hacen falta para medir una pantalla. */
const personal=(s:string)=>/[^\s@]+@[^\s@]+\.[^\s@]+/.test(s)||/^\+?\d[\d\s().-]{8,}\d$/.test(s.trim())||/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s.trim());

export function readEvents11(raw:string,doc:FreeDoc,consent:boolean):Data11{
  if(!consent)throw Error('Confirma que tienes permiso para usar estos datos.');
  if(raw.length>maxBytes)throw Error('El registro supera 8 MiB. Divide el periodo.');
  const [head,...rows]=readCSV11(raw.replace(/^\ufeff/,''));
  if(!head||!rows.length)throw Error('El registro está vacío.');
  const names=head.map(h=>aliases[fold(h)]??fold(h));
  const extra=names.filter(n=>!columns.includes(n));
  if(extra.length)throw Error('Quita estas columnas antes de importar · '+extra.join(', '));
  if(new Set(names).size!==names.length||!['session','screen','event'].every(n=>names.includes(n)))throw Error('El registro necesita estas columnas · '+columns.slice(0,3).join(', '));
  const pages=new Map<string,string>(),layers=new Map<string,Map<string,string>>();
  for(const p of doc.pages){
    for(const key of [p.id,fold(p.name)])if(!pages.has(key))pages.set(key,p.id);
    const own=new Map<string,string>();
    for(const l of p.layers)for(const key of [l.id,fold(l.name),fold(l.text)])if(key&&!own.has(key))own.set(key,l.id);
    layers.set(p.id,own);
  }
  const sessions=new Map<string,number>(),versions=new Set<string>(),events:Event11[]=[];
  let ignored=0;
  const times=new Map<Event11,number>();
  for(const [order,row] of rows.entries()){
    const cell=(name:string)=>{const i=names.indexOf(name);return i<0?'':(row[i]??'').trim();};
    if(row.some(personal))throw Error('La fila '+(order+2)+' parece contener datos personales. Retíralos en el origen.');
    const kind=kinds[fold(cell('event'))],page=pages.get(cell('screen'))??pages.get(fold(cell('screen'))),who=cell('session');
    if(!kind||!page||!who){ignored++;continue;}
    const session=sessions.get(who)??sessions.size;
    sessions.set(who,session);
    const event:Event11={session,page,kind,order};
    const piece=cell('piece'),layer=piece?layers.get(page)!.get(piece)??layers.get(page)!.get(fold(piece)):undefined;
    if(layer)event.layer=layer;
    const version=cell('version');
    if(version){if(version.length>40)throw Error('El nombre de una versión es demasiado largo.');event.version=version;versions.add(version);}
    const x=Number(cell('x')),y=Number(cell('y'));
    if(cell('x')&&cell('y')&&x>=0&&x<=1&&y>=0&&y<=1){event.x=x;event.y=y;}
    const time=cell('time'),stamp=Number.isFinite(Number(time))?Number(time):Date.parse(time);
    if(time&&Number.isFinite(stamp))times.set(event,stamp);
    events.push(event);
  }
  if(!events.length)throw Error('Ninguna fila coincide con las pantallas de este documento.');
  if(versions.size>6)throw Error('Compara hasta seis versiones a la vez.');
  if(times.size===events.length)events.sort((a,b)=>times.get(a)!-times.get(b)!||a.order-b.order);
  return {events,sessions:sessions.size,ignored,versions:[...versions].sort()};
}

/** Modelo vacío de nombres: muestra las columnas y un recorrido mínimo. */
export const template11=()=>[columns.join(','),'s1,Home,view,,A,,,1','s1,Home,tap,Button,A,0.5,0.8,2','s1,Checkout,goal,,A,,,3',''].join('\n');
/** Registro inventado y repetible para practicar. No procede de ninguna persona. */
export function practice11(doc:FreeDoc):string{
  const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"',rows=[columns.join(',')];
  const first=doc.pages.find(p=>p.id===doc.start)??doc.pages[0]!,second=doc.pages.find(p=>p!==first);
  const pieces=first.layers.filter(l=>!l.hidden);
  let time=0;
  const add=(who:number,page:string,kind:string,piece='',x='',y='')=>rows.push(['e'+who,quote(page),kind,quote(piece),who%2?'A':'B',x,y,String(++time)].join(','));
  for(let i=0;i<240;i++){
    add(i,first.id,'view');
    const l=pieces[i*5%Math.max(1,pieces.length)],onward=i*7%10<(i%2?5:6);
    if(l)add(i,first.id,'tap',l.id,((l.x+l.w*(.3+i%5/10))/doc.w).toFixed(3),((l.y+l.h*(.3+i%3/5))/doc.h).toFixed(3));
    if(!onward)continue;
    if(second)add(i,second.id,'view');
    if(i*3%4)add(i,(second??first).id,'goal');
  }
  return rows.join('\n')+'\n';
}

/** Última pantalla de las sesiones que no alcanzan la meta. */
export function exits11(data:Data11,doc:FreeDoc){
  const last=new Map<number,string>(),done=new Set<number>();
  for(const e of data.events){last.set(e.session,e.page);if(e.kind==='goal')done.add(e.session);}
  const seen=(page:string)=>new Set(data.events.filter(e=>e.page===page).map(e=>e.session)).size;
  return doc.pages.map(p=>{
    const visits=seen(p.id),left=[...last].filter(([s,page])=>page===p.id&&!done.has(s)).length;
    return {page:p.id,name:p.name,visits,left,rate:visits?left/visits:0};
  }).filter(v=>v.visits).sort((a,b)=>b.left-a.left);
}
export function paths11(data:Data11,doc:FreeDoc,limit=6){
  const routes=new Map<number,string[]>(),names=new Map(doc.pages.map(p=>[p.id,p.name]));
  for(const e of data.events){
    const list=routes.get(e.session)??[];
    if(list.at(-1)!==e.page&&list.length<12)list.push(e.page);
    routes.set(e.session,list);
  }
  const count=new Map<string,number>();
  for(const r of routes.values()){const key=r.map(id=>names.get(id)).join(' → ');count.set(key,(count.get(key)??0)+1);}
  return [...count].sort((a,b)=>b[1]-a[1]).slice(0,limit).map(([route,sessions])=>({route,sessions}));
}
export function pieces11(data:Data11,doc:FreeDoc,page:string){
  const visits=new Set(data.events.filter(e=>e.page===page).map(e=>e.session)).size;
  return (doc.pages.find(p=>p.id===page)?.layers??[]).filter(l=>!l.hidden).map(l=>{
    const own=data.events.filter(e=>e.layer===l.id&&e.kind!=='view');
    const people=new Set(own.map(e=>e.session)).size;
    return {id:l.id,name:l.name,kind:l.kind,taps:own.length,people,share:visits?people/visits:0};
  }).filter(v=>v.taps||v.kind==='button').sort((a,b)=>b.taps-a.taps);
}
export const points11=(data:Data11,page:string)=>data.events.filter(e=>e.page===page&&e.x!==undefined).slice(0,4000).map(e=>({x:e.x!,y:e.y!}));

export type Arm11={sessions:number;goals:number};
export function arm11(data:Data11,version:string):Arm11{
  const own=data.events.filter(e=>e.version===version);
  return {sessions:new Set(own.map(e=>e.session)).size,goals:new Set(own.filter(e=>e.kind==='goal').map(e=>e.session)).size};
}
/** Una sesión que aparece en dos versiones rompe la comparación. */
export function mixed11(data:Data11){
  const seen=new Map<number,Set<string>>();
  for(const e of data.events)if(e.version)seen.set(e.session,(seen.get(e.session)??new Set()).add(e.version));
  return [...seen.values()].filter(v=>v.size>1).length;
}
/** Diferencia entre dos proporciones con intervalo de Newcombe al 95 %. No depende de una aproximación normal simple. */
export function compare11(a:Arm11,b:Arm11){
  for(const v of [a,b])if(!Number.isInteger(v.sessions)||!Number.isInteger(v.goals)||v.sessions<1||v.goals<0||v.goals>v.sessions)throw Error('Revisa los recuentos de las dos versiones.');
  const wilson=({sessions:n,goals:k}:Arm11)=>{
    const z=1.959964,p=k/n,c=p+z*z/(2*n),r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n)),d=1+z*z/n;
    return {p,lo:(c-r)/d,hi:(c+r)/d};
  };
  const x=wilson(a),y=wilson(b),diff=y.p-x.p;
  const lo=diff-Math.hypot(y.p-y.lo,x.hi-x.p),hi=diff+Math.hypot(y.hi-y.p,x.p-x.lo);
  const small=Math.min(a.sessions,b.sessions)<100||Math.min(a.goals+b.goals,a.sessions+b.sessions-a.goals-b.goals)<10;
  return {a:x.p,b:y.p,diff,lo,hi,small,clear:!small&&(lo>0||hi<0)};
}
/** Sesiones por versión para detectar esa diferencia con 80 % de potencia y 5 % de error. */
export function sample11(base:number,change:number){
  const other=base+change;
  if(!(base>0&&base<1&&other>0&&other<1)||!change)throw Error('Indica una tasa actual y un cambio posible.');
  return Math.ceil((1.959964+.841621)**2*(base*(1-base)+other*(1-other))/change**2);
}

export type Idea11={page:string;layer?:string;evidence:string;idea:string;weight:number};
/** Une recuentos observados con observaciones del diseño. La relación es una hipótesis, no una causa. */
export function ideas11(data:Data11,doc:FreeDoc):Idea11[]{
  const issues=auditUX11(doc),list:Idea11[]=[];
  for(const e of exits11(data,doc)){
    if(e.left<3||e.rate<.2)continue;
    const evidence=e.name+' · '+e.left+' de '+e.visits+' sesiones terminan aquí sin llegar a la meta.';
    const own=issues.filter(i=>i.pageId===e.page).slice(0,2);
    if(!own.length)list.push({page:e.page,evidence,idea:'Observa a varias personas en esta pantalla antes de cambiarla.',weight:e.left});
    for(const i of own)list.push({page:e.page,...(i.id?{layer:i.id}:{}),evidence,idea:i.advice,weight:e.left*i.level});
  }
  for(const p of doc.pages)for(const v of pieces11(data,doc,p.id)){
    const visits=new Set(data.events.filter(e=>e.page===p.id).map(e=>e.session)).size;
    if(v.kind==='button'&&visits>=20&&v.share<.05)list.push({page:p.id,layer:v.id,weight:visits/10,
      evidence:p.name+' · '+v.name+' recibe toques en '+v.people+' de '+visits+' sesiones.',idea:'Comprueba si se entiende y si hace falta en esta pantalla.'});
    if(v.kind!=='button'&&v.kind!=='email'&&v.kind!=='input'&&v.people>=5)list.push({page:p.id,layer:v.id,weight:v.people,
      evidence:p.name+' · '+v.people+' sesiones tocan '+v.name+', que no es un botón.',idea:'Conviértelo en un botón o cambia su aspecto para que no lo parezca.'});
  }
  return list.sort((a,b)=>b.weight-a.weight).slice(0,12);
}

const line=(v:unknown,max:number,empty=false):v is string=>typeof v==='string'&&v.length<=max&&v.isWellFormed()&&(empty||!!v.trim())&&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v);
export function validateExperiments11(value:unknown,doc?:FreeDoc):asserts value is Experiment11[]{
  const bad=()=>Error('El registro de experimentos contiene datos incompatibles.');
  const plain=(v:unknown,keys:string[],optional:string[]=[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&
    Object.getPrototypeOf(v)===Object.prototype&&keys.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>keys.includes(k)||optional.includes(k));
  const within=(n:unknown,lo:number,hi:number)=>typeof n==='number'&&Number.isFinite(n)&&n>=lo&&n<=hi;
  if(!Array.isArray(value)||!value.length||value.length>100)throw bad();
  const ids=new Set<unknown>();
  for(const e of value){
    if(!plain(e,['id','hypothesis','change','page','target','stop','sample'],['layer','result'])||typeof e.id!=='string'||
      !/^[a-zA-Z0-9-]{1,96}$/.test(e.id)||ids.has(e.id)||!line(e.hypothesis,400)||!line(e.change,400)||!line(e.page,120)||
      !within(e.target,-100,100)||!within(e.stop,-100,100)||!within(e.sample,1,1e7)||!Number.isInteger(e.sample)||
      e.layer!==undefined&&!line(e.layer,120))throw bad();
    ids.add(e.id);
    if(e.result===undefined)continue;
    const r=e.result;
    if(!plain(r,['date','a','b','decision','note'])||typeof r.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||
      !['keep','drop','repeat'].includes(r.decision as string)||!line(r.note,600,true))throw bad();
    for(const arm of [r.a,r.b]){
      if(!plain(arm,['sessions','goals']))throw bad();
      try{compare11(arm as Arm11,arm as Arm11);}catch{throw bad();}
    }
  }
  if(doc&&JSON.stringify(value).length>200000)throw bad();
}

/** Aprendizajes para otros proyectos: sin nombre del proyecto, pantallas, piezas ni recuentos de personas. */
export type Lesson11={hypothesis:string;change:string;decision:Result11['decision'];diff:number;clear:boolean};
export function lessons11(list:readonly Experiment11[]):Lesson11[]{
  return list.flatMap(e=>{
    if(!e.result)return [];
    const {diff,clear}=compare11(e.result.a,e.result.b);
    return [{hypothesis:e.hypothesis,change:e.change,decision:e.result.decision,diff:+(diff*100).toFixed(1),clear}];
  });
}
export const writeLessons11=(list:readonly Lesson11[])=>JSON.stringify({schema:'lienzo-aprendizajes/1',lessons:list},null,2);
export function readLessons11(raw:string):Lesson11[]{
  const bad=()=>Error('Elige un archivo de aprendizajes de LIENZO 1.1.');
  if(raw.length>400000)throw bad();
  let v:unknown;
  try{v=JSON.parse(raw);}catch{throw bad();}
  const root=v as {schema?:unknown;lessons?:unknown};
  if(root?.schema!=='lienzo-aprendizajes/1'||!Array.isArray(root.lessons)||root.lessons.length>200)throw bad();
  for(const l of root.lessons as Lesson11[])if(!l||typeof l!=='object'||Object.keys(l).length!==5||!line(l.hypothesis,400)||!line(l.change,400)||
    !['keep','drop','repeat'].includes(l.decision)||typeof l.clear!=='boolean'||typeof l.diff!=='number'||Math.abs(l.diff)>100)throw bad();
  return root.lessons as Lesson11[];
}
/** Resultado económico estimado con el valor que indica la persona. Los extremos salen del intervalo. */
export function impact11(a:Arm11,b:Arm11,visits:number,value:number){
  if(!(visits>=0&&visits<=1e9&&value>=0&&value<=1e9))throw Error('Indica visitas y valor con números positivos.');
  const c=compare11(a,b),money=(d:number)=>Math.round(d*visits*value);
  return {expected:money(c.diff),low:money(c.lo),high:money(c.hi),clear:c.clear};
}
