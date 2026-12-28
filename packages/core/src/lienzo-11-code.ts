import {App11,className11,pieces11,rules11,viewApp11,type AppFiles11,type Choice11,type Entry11,type Origin11,type Piece11,type Problem11,type State11,type View11} from './lienzo-11-app.ts';
import {Scope11,type Impact11} from './lienzo-11-scope.ts';
import {lineOf11,type Span} from './lienzo-11-tsx.ts';
import {changeMarkup11,cssKey11,cssName11,cssValue11,markupValue11,readMarkup11,viewMarkup11,type CssKey11,type MarkupKey11} from './lienzo-11-markup.ts';

// Cambios sobre el código de un proyecto. Cada intención apunta a un valor concreto, se aplica en memoria y se
// vuelve a leer la aplicación para comprobar que cambió ese valor y que las demás piezas siguen iguales.
export type Tech11='react'|'html';
export const adapters11:{tech:Tech11;name:string;reads:string;selects:string;edits:string;runs:string;exports:string}[]=[
  {tech:'react',name:'React · TSX, JSX y CSS',reads:'Componentes, propiedades, listas y estados escritos en el código',selects:'La pieza, su uso y su archivo',
    edits:'Textos y estilos con un valor literal',runs:'No ejecuta la aplicación',exports:'Escribe en los archivos del proyecto'},
  {tech:'html',name:'HTML y CSS',reads:'Etiquetas, textos y estilos en línea',selects:'La etiqueta y su línea',edits:'Textos y estilos en línea',
    runs:'No ejecuta los programas de la página',exports:'Escribe en el archivo HTML'}];
export const keyNames11:Record<MarkupKey11,string>={text:'Texto',alt:'Texto alternativo',placeholder:'Texto de ayuda',color:'Color',background:'Fondo',fontSize:'Tamaño',borderRadius:'Radio',padding:'Espaciado'};
export const contentKey11=(key:MarkupKey11)=>!cssKey11(key);

export type Place11={file:string;line:number};
export type Target11=Place11&{id:string;label:string;value:string;
  /** Piezas de esta pantalla que cambian a la vez. */
  pieces:string[];
  /** Otros lugares del código que usan lo mismo y no están a la vista. */
  elsewhere:Place11[]};
export type Field11={key:MarkupKey11;value:string;targets:Target11[];reason:string};
export type CodePiece11=Place11&{key:string;label:string;tag:string;component:string;depth:number;note:string;path:(Place11&{tag:string})[]};
export type Detail11=CodePiece11&{fields:Field11[];span:Span};
export type Intent11={piece:string;key:MarkupKey11;value:string;target:string;
  /** Decisión expresa de cambiar también las demás piezas afectadas. */
  all:boolean};
export type Change11=Place11&{detail:string;warnings:string[];pieces:string[];impact?:Impact11};
export type CodeView11={tech:Tech11;screen:string;screens:Entry11[];states:State11[];pieces:CodePiece11[];problems:Problem11[];warnings:string[]};
export type Plan11={files:Map<string,string>;changes:Change11[];result:Code11};

type Edit={file:string;span:Span;text:string};
type Site=Target11&{edit:(value:string)=>Edit;impact?:Impact11};
const same=(a:Origin11|undefined,b:Origin11)=>a?.file===b.file&&a.span[0]===b.span[0]&&a.span[1]===b.span[1];
const inlineNames:Record<CssKey11,string[]>={color:['color'],background:['background','backgroundColor'],fontSize:['fontSize'],borderRadius:['borderRadius'],padding:['padding']};
const cssNames:Record<CssKey11,string[]>={color:['color'],background:['background','background-color'],fontSize:['font-size'],borderRadius:['border-radius'],padding:['padding']};

/** Escribe un valor con las reglas de cada lugar del código. */
function encode(at:Origin11,value:string):string{
  if(at.form==='jsx')return value.replace(/[&<>{}]/g,c=>'&#'+c.charCodeAt(0)+';');
  if(at.form==='attribute')return value.replaceAll('&','&amp;').replaceAll(at.quote,at.quote==='"'?'&quot;':'&#39;');
  if(!at.quote){
    const n=value.replace(/px$/,'');
    if(!/^\d+(?:\.\d+)?$/.test(n))throw Error('El código guarda aquí un número. Escribe solo cifras.');
    return n;
  }
  const text=value.replaceAll('\\','\\\\').replaceAll(at.quote,'\\'+at.quote).replaceAll('\n','\\n').replaceAll('\r','\\r').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029');
  return at.quote==='`'?text.replaceAll('${','\\${'):text;
}
const apply=(source:string,{span,text}:Edit)=>source.slice(0,span[0])+text+source.slice(span[1]);
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
function clean(key:MarkupKey11,value:string){
  if(typeof value!=='string'||value.length>2000||!value.isWellFormed()||control.test(value))throw Error('Escribe un texto válido de hasta 2000 caracteres.');
  if(cssKey11(key))return cssValue11(key,value);
  const text=value.replace(/\s+/g,' ').trim();
  if(key==='text'&&!text)throw Error('Escribe un texto para esta pieza.');
  return text;
}

/** Proyecto abierto en una pantalla concreta. Los archivos son una copia en memoria. */
export class Code11{
  readonly tech:Tech11;
  readonly screen:string;
  readonly files:AppFiles11;
  private states:Readonly<Record<string,Choice11>>;
  private app?:App11;
  private nodes:View11[]=[];
  private list:Piece11[]=[];
  private entries:Entry11[];
  private usage?:Scope11;
  private get scope(){return this.usage??=new Scope11(this.app!,this.list,this.files);}

  constructor(files:AppFiles11,screen='',states:Readonly<Record<string,Choice11>>={},base?:Code11){
    this.files=files;this.states=states;
    const app=new App11(files,states,base?.app);
    // Una página que solo monta la aplicación no es otra pantalla.
    const pages=[...files.keys()].filter(f=>/\.html?$/i.test(f)&&!(app.entries.length&&/<script\b[^>]*\bsrc=["'][^"']+\.[jt]sx?["']/i.test(files.get(f)!)))
      .map(file=>({id:file,file,name:file.split('/').at(-1)!,main:false}));
    this.entries=[...app.entries,...pages];
    const entry=this.entries.find(e=>e.id===screen)??(screen?undefined:this.entries[0]);
    if(!entry)throw Error(screen?'Esa pantalla ya no está en el proyecto. Elige otra.':app.problems.length?'No se pudo leer el código del proyecto.':'No se encontraron pantallas de React ni páginas HTML en este proyecto.');
    this.screen=entry.id;this.tech=pages.some(p=>p.id===entry.id)?'html':'react';this.app=app;
    if(this.tech==='react'){this.nodes=app.render(entry.id);this.list=pieces11(this.nodes);}
  }
  private page(){return readMarkup11(this.files.get(this.screen)!);}
  view():CodeView11{
    const shared={tech:this.tech,screen:this.screen,screens:this.entries,problems:[...this.app!.problems]};
    if(this.tech==='html'){
      const page=this.page();
      return {...shared,states:[],warnings:page.warnings,pieces:page.nodes.filter(n=>n.reason!=='No es una pieza visible').map(n=>({key:this.screen+'#'+n.id+'@1',label:n.label,tag:n.tag,
        component:'',depth:n.depth,note:n.reason,path:[],file:this.screen,line:lineOf11(page.source,n.open[0])}))};
    }
    const warnings=['La vista se calcula leyendo el código, sin ejecutarlo. Puede diferir de la aplicación en marcha.'];
    if(this.list.some(p=>p.sample))warnings.push('Los datos que llegan de un servicio se muestran como una muestra.');
    const pieces:CodePiece11[]=[];
    const walk=(nodes:View11[],depth:number)=>{for(const n of nodes)if('key' in n){pieces.push(this.describe(n,depth));walk(n.children,depth+1);}};
    walk(this.nodes,0);
    return {...shared,states:[...this.app!.states.values()],warnings,pieces};
  }
  private describe(p:Piece11,depth=0):CodePiece11{
    const el=this.app!.modules.get(p.file)!.tsx.elements[p.element]!,name=p.text?.value||p.attrs.get('alt')?.value||p.attrs.get('placeholder')?.value||p.attrs.get('aria-label')?.value||'';
    const n=Number(p.key.slice(p.key.lastIndexOf('@')+1));
    return {key:p.key,label:p.tag+(name?' · '+name.slice(0,60):''),tag:p.tag,component:p.component,depth,
      note:p.sample?'Muestra de una lista con datos externos':p.repeated||n>1?'Elemento '+n+' de una pieza repetida':'',path:p.path.map(({offset:_,...step})=>step),file:p.file,line:lineOf11(this.source(p.file),el.s)};
  }
  private source(file:string){const s=this.files.get(file);if(s===undefined)throw Error('El archivo ya no está en el proyecto.');return s;}
  html():string{return this.tech==='html'?viewMarkup11(this.page()):viewApp11(this.app!,this.nodes);}

  inspect(key:string):Detail11{
    if(this.tech==='html'){
      const {page,node}=this.node(key),at=this.view().pieces.find(p=>p.key===key)!;
      return {...at,span:node.open,fields:node.edits.map(k=>({key:k,value:markupValue11(page,node,k),reason:'',
        targets:[{id:'own',label:'Esta pieza',value:markupValue11(page,node,k),file:this.screen,line:at.line,pieces:[key],elsewhere:[]}]}))};
    }
    const p=this.piece(key),el=this.app!.modules.get(p.file)!.tsx.elements[p.element]!;
    const keys:MarkupKey11[]=[...(p.text?['text'] as const:[]),...(p.tag==='img'?['alt'] as const:[]),...(p.attrs.has('placeholder')?['placeholder'] as const:[]),
      'color','background','fontSize','borderRadius','padding'];
    return {...this.describe(p),span:[el.s,el.e],fields:keys.map(k=>{
      const {value,reason,sites}=this.sites(p,k);
      return {key:k,value,reason,targets:sites.map(({edit:_,impact:__,...t})=>t)};
    })};
  }
  private piece(key:string){
    const p=this.list.find(x=>x.key===key);
    if(!p)throw Error('Esa pieza ya no está en la pantalla. Vuelve a elegirla.');
    return p;
  }
  private node(key:string){
    const page=this.page(),node=page.nodes[Number(/#(\d+)@1$/.exec(key)?.[1]??-1)];
    if(!node||!key.startsWith(this.screen+'#')||node.reason==='No es una pieza visible')throw Error('Esa pieza ya no está en la pantalla. Vuelve a elegirla.');
    return {page,node};
  }
  private place(file:string,at:number):Place11{return {file,line:lineOf11(this.source(file),at)};}
  private origin(p:Piece11,at:Origin11,value:string,label:string):Site{
    const pieces=this.list.filter(x=>same(x.text?.at,at)||[...x.attrs.values(),...x.inline.values()].some(v=>same(v.at,at)));
    // Un dato escrito en otro lugar pertenece a esa instancia. Un texto fijo se repite en cada uso del componente.
    const fixed=at.file===p.file&&(({s,e})=>at.span[0]>=s&&at.span[1]<=e)(this.app!.modules.get(p.file)!.tsx.elements[p.element]!);
    const uses=fixed?this.scope.uses(pieces):{pieces:pieces.map(x=>x.key),elsewhere:[]};
    return {id:'own',label,value,...this.place(at.file,at.span[0]),...uses,edit:v=>({file:at.file,span:at.span,text:encode(at,v)})};
  }
  private sites(p:Piece11,key:MarkupKey11):{value:string;reason:string;sites:Site[]}{
    const app=this.app!,el=app.modules.get(p.file)!.tsx.elements[p.element]!,after=el.s+1+el.tag.length;
    const siblings=()=>this.scope.uses(this.list.filter(x=>x.file===p.file&&x.element===p.element));
    if(!cssKey11(key)){
      const found=key==='text'?p.text:p.attrs.get(key);
      if(found?.at)return {value:found.value,reason:'',sites:[this.origin(p,found.at,found.value,'Su texto en el código')]};
      if(found||key!=='alt'||p.styled&&!p.styleSpan)return {value:found?.value??'',reason:found?.why||'No se puede localizar en el código',sites:[]};
      if(el.attrs.some(a=>a.name==='alt'))return {value:'',reason:'Se calcula en el código',sites:[]};
      return {value:'',reason:'',sites:[{id:'add',label:'Añadir a la imagen',value:'',...this.place(p.file,el.s),...siblings(),
        edit:v=>({file:p.file,span:[after,after],text:' alt="'+v.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"'})}]};
    }
    const own=inlineNames[key].map(n=>p.inline.get(n)).filter(v=>v!==undefined).at(-1);
    if(own)return own.at?{value:own.value,reason:'',sites:[this.origin(p,own.at,own.value,'Estilo de esta pieza')]}:{value:own.value,reason:'Se calcula en el código',sites:[]};
    if(!p.clear)return {value:'',reason:'Sus clases o sus estilos se calculan en el código',sites:[]};
    const sites:Site[]=[],all=rules11(app,p),base=all.filter(m=>!m.conditional&&!m.rule.media);
    const declared=base.map(m=>({...m,d:m.rule.declarations.filter(d=>cssNames[key].includes(d.name)).at(-1)})).filter(m=>m.d!==undefined);
    const won=declared.at(-1),rival=won&&declared.some(m=>m!==won&&m.weight===won.weight&&m.file!==won.file);
    const value=won?.d?.value??'';
    const ruleSite=(m:typeof base[number],id:string,label:string,now:string,edit:Site['edit']):Site=>{
      return {id,label,value:now,...this.place(m.file,m.rule.start),...this.scope.style([m]),edit};
    };
    if(won&&!rival){
      const d=won.d!,important=/\s*!\s*important$/i.exec(d.value)?.[0]??'',plain=d.value.slice(0,d.value.length-important.length);
      const name=/^var\(\s*(--[\w-]+)\s*\)$/.exec(plain)?.[1];
      if(key==='background'&&/gradient\(|url\(/i.test(plain))return {value:plain,reason:'El fondo usa una imagen o un degradado',sites:[]};
      sites.push(ruleSite(won,'rule','Regla '+won.rule.selector,plain,v=>({file:won.file,span:d.span,text:v+important})));
      if(name){
        const defs=[...app.sheets].flatMap(([file,css])=>css.rules.flatMap(rule=>rule.declarations.filter(x=>x.name===name).map(x=>({file,rule,x}))));
        const [def]=defs;
        if(defs.length===1&&!def!.rule.media&&!/var\(/.test(def!.x.value)){
          sites.push({id:'variable',label:'Estilo compartido '+name,value:def!.x.value,...this.place(def!.file,def!.x.span[0]),
            ...this.scope.variable(name),edit:v=>({file:def!.file,span:def!.x.span,text:v})});
        }
      }
    }else if(!won){
      const last=base.filter(m=>m.weight>=10&&m.rule.declarations.length>0).at(-1);
      if(last){
        const d=last.rule.declarations.at(-1)!,source=this.source(last.file),start=source.lastIndexOf(d.name,d.span[0]);
        const gap=/\s*$/.exec(source.slice(last.rule.body[0],start))![0]||' ',closed=/^\s*;/.exec(source.slice(d.span[1]))?.[0];
        const at=d.span[1]+(closed?.length??0);
        sites.push(ruleSite(last,'rule','Añadir a la regla '+last.rule.selector,'',v=>({file:last.file,span:[at,at],text:(closed?'':';')+gap+cssName11[key]+': '+v+';'})));
      }
    }
    // Estilo propio: se escribe en la etiqueta y solo afecta a lo que esa etiqueta produce.
    if((p.styleSpan||!p.styled)&&!/!\s*important/i.test(value)){
      const span=p.styleSpan,name=inlineNames[key].at(-1)!;
      sites.push({id:'inline',label:'Solo esta etiqueta',value:'',...this.place(p.file,el.s),...siblings(),edit:v=>span?
        {file:p.file,span:[span[0],span[0]],text:' '+name+": '"+v+"'"+(this.source(p.file).slice(...span).trim()?',':' ')}:
        {file:p.file,span:[after,after],text:' style={{ '+name+": '"+v+"' }}"}});
    }
    const shown=/^var\(/.test(value)?sites.find(s=>s.id==='variable')?.value??value:value;
    return {value:shown,reason:sites.length?'':'No se puede localizar en el código',sites};
  }

  /** Aplica una intención en memoria y devuelve el proyecto resultante, ya comprobado. */
  change(intent:Intent11):{next:Code11;change:Change11}{
    const {key,piece:id}=intent;
    if(!Object.hasOwn(keyNames11,key))throw Error('El cambio incluye una propiedad que esta pieza no admite.');
    if(this.tech==='html'){
      const {page,node}=this.node(id),made=changeMarkup11(page,page.source,node.id,{[key]:intent.value});
      const at=this.place(this.screen,node.open[0]);
      return {next:new Code11(new Map(this.files).set(this.screen,made.next),this.screen,this.states,this),change:{...at,detail:made.details.join(' · '),warnings:made.warnings,pieces:[id]}};
    }
    const p=this.piece(id),{sites,reason,value:old}=this.sites(p,key),site=sites.find(s=>s.id===intent.target);
    if(!site)throw Error(reason?'Esta propiedad es de solo lectura: '+reason+'.':'Elige dónde escribir el cambio.');
    if((site.pieces.length>1||site.elsewhere.length>0)&&intent.all!==true)throw Error('Este cambio afecta a más piezas. Decide si quieres cambiarlas todas.');
    const value=clean(key,intent.value);
    if(value===site.value)throw Error('La propuesta no cambia ningún valor.');
    const edit=site.edit(value),files=new Map(this.files).set(edit.file,apply(this.source(edit.file),edit));
    const next=new Code11(files,this.screen,this.states,this);
    this.verify(next,new Set(site.pieces),id,key,value,edit.file);
    const warnings=[...next.contrast(id)];
    if(rules11(this.app!,p).some(m=>(m.conditional||m.rule.media)&&cssKey11(key)&&m.rule.declarations.some(d=>cssNames[key].includes(d.name))))
      warnings.push('Otra regla cambia esta propiedad en algunos estados o tamaños.');
    return {next,change:{file:site.file,line:site.line,detail:keyNames11[key]+' · '+(contentKey11(key)?'«'+old+'» → «'+value+'»':(site.value||old||'heredado')+' → '+value)+' · '+site.label,warnings,pieces:site.pieces,impact:site.impact}};
  }
  private verify(next:Code11,affected:Set<string>,id:string,key:MarkupKey11,value:string,file:string){
    const fail=():never=>{throw Error('El cambio alteraría otras piezas. El original se conserva.');};
    if(next.app!.problems.length!==this.app!.problems.length||next.list.length!==this.list.length)fail();
    const before=this.app!.modules.get(file)?.tsx,after=next.app!.modules.get(file)?.tsx;
    if(before?.elements.length!==after?.elements.length||before?.items.length!==after?.items.length)fail();
    const mark=(code:Code11,p:Piece11)=>JSON.stringify([p.key,p.tag,p.classes,p.text?.value,[...p.attrs].map(([k,v])=>[k,v.value]),[...p.inline].map(([k,v])=>[k,v.value]),
      rules11(code.app!,p).map(m=>[m.rule.selector,m.rule.declarations.map(d=>[d.name,d.value])])]);
    for(const [i,p] of this.list.entries())if(!affected.has(p.key)&&mark(this,p)!==mark(next,next.list[i]!))fail();
    const read=next.sites(next.piece(id),key).value;
    if(read!==value&&read.replace(/px$/,'')!==value.replace(/px$/,''))throw Error('Otro estilo tiene prioridad sobre este lugar. Elige otro destino.');
  }
  private contrast(id:string):string[]{
    const p=this.piece(id),[ink,paper]=(['color','background'] as const).map(k=>this.sites(p,k).value);
    const hex=/^#[a-f\d]{6}$/i;
    if(!ink||!paper||!hex.test(ink)||!hex.test(paper))return [];
    const light=(c:string)=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i]!,0);
    const [a,b]=[light(ink),light(paper)].sort((x,y)=>y-x) as [number,number];
    return (a+.05)/(b+.05)<4.5?['El contraste entre texto y fondo no alcanza 4,5 a 1.']:[];
  }
  /** Aplica varias intenciones en orden. Si una falla no se entrega ningún archivo. */
  plan(intents:readonly Intent11[]):Plan11{
    if(!intents.length||intents.length>40)throw Error('Prepara entre 1 y 40 cambios.');
    let now:Code11=this;
    const changes:Change11[]=[];
    for(const intent of intents){const {next,change}=now.change(intent);now=next;changes.push(change);}
    const files=new Map([...now.files].filter(([file,source])=>source!==this.files.get(file)));
    if(!files.size)throw Error('La propuesta no cambia ningún valor.');
    return {files,changes,result:now};
  }
}
/** Clases que usa una pieza, sin la marca interna de los módulos CSS. */
export const classNames11=(p:Pick<Piece11,'classes'>)=>p.classes.map(c=>className11(c).name);
