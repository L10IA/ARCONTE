import {lineOf11,readTsx11,SourceError11,statements11,type Element11,type Span,type Token,type Tsx11} from './lienzo-11-tsx.ts';
import {matches11,readCss11,weight11,type Css11,type Rule11Css} from './lienzo-11-css.ts';

// Lectura estática de una aplicación React. Resuelve componentes, propiedades, listas escritas en el código y
// estados iniciales para saber qué pieza se ve, dónde está escrita y a cuántas más afecta. No ejecuta el programa:
// lo que depende de un servicio, de un cálculo o de una biblioteca queda como dato desconocido y en lectura.
export type Origin11={file:string;span:Span;form:'jsx'|'attribute'|'string';quote:string};
type Lit={k:'lit';v:string|number|boolean|null|undefined;at?:Origin11};
type Group=Extract<Token,{k:'g'}>;
type Fn={k:'fn';name:string;params:Token[];body:Token[]|Group;scope:Scope;file:string};
type HostName='map'|'filter'|'join'|'memo'|'state'|'fragment'|'classes';
type Value=Lit|{k:'list';items:Value[]}|{k:'obj';fields:Map<string,Value>}|Fn|{k:'nodes';nodes:View11[]}|{k:'styles';file:string}|
  {k:'host';name:HostName;on?:Value}|{k:'unknown';why:string};
type Scope={values:Map<string,Value>;up?:Scope};
export type Choice11=string|boolean|null;
export type State11={id:string;name:string;component:string;value:Choice11;choices:Choice11[]};
export type Text11={value:string;at?:Origin11;why:string};
export type View11={text:string}|Piece11;
export type Piece11={key:string;file:string;element:number;tag:string;component:string;classes:string[];
  /** Falso cuando las clases se calculan y no se sabe cuáles son. */
  clear:boolean;
  /** Estilos en línea con valor literal y su lugar en el código. */
  inline:Map<string,{value:string;at?:Origin11}>;styleSpan?:Span;styled:boolean;
  attrs:Map<string,Text11>;text?:Text11;children:View11[];
  /** Usos de componentes que llevan hasta esta pieza, del exterior al interior. */
  path:{tag:string;file:string;line:number;offset:number}[];repeated:boolean;sample:boolean};
export type Entry11={id:string;file:string;name:string;main:boolean};
export type Problem11={file:string;line:number;message:string};
export type AppFiles11=ReadonlyMap<string,string>;

const unknown=(why:string):Value=>({k:'unknown',why});
const lit=(v:Lit['v'],at?:Origin11):Lit=>at?{k:'lit',v,at}:{k:'lit',v};
class Unsupported extends Error{}
const no=(why='una expresión que no se interpreta'):never=>{throw new Unsupported(why);};
const is=(t:Token|undefined,v:string)=>!!t&&(t.k==='p'||t.k==='id'||t.k==='g')&&t.v===v;

export function resolve11(files:AppFiles11,from:string,target:string):string|undefined{
  const candidates:string[]=[];
  if(/^\.{1,2}(?:\/|$)/.test(target))candidates.push(join(from.split('/').slice(0,-1),target));
  // Alias habituales de las plantillas de React.
  else if(/^[@~]\//.test(target))candidates.push('src/'+target.slice(2),target.slice(2));
  else if(/^(?:src|app|components)\//.test(target))candidates.push(target,'src/'+target);
  for(const base of candidates)for(const end of ['','.tsx','.jsx','.ts','.js','/index.tsx','/index.jsx','/index.ts','/index.js'])
    if(files.has(base+end))return base+end;
  return undefined;
}
function join(folder:string[],target:string){
  const out=[...folder];
  for(const part of target.split('/'))if(part==='..')out.pop();else if(part!=='.'&&part)out.push(part);
  return out.join('/');
}

type Module={file:string;tsx:Tsx11;scope:Scope;lazy:Map<string,()=>Value>;imports:Map<string,{from:string;name:string}>;exports:Map<string,string>;deps:string[];mounted?:string;
  owners:{start:number;end:number;name:string}[]};
const mount='→montaje';
export class App11{
  readonly modules=new Map<string,Module>();
  readonly sheets=new Map<string,Css11>();
  readonly states=new Map<string,State11>();
  /** Archivos que no se pudieron leer. El resto de la aplicación sigue disponible. */
  readonly problems:Problem11[]=[];
  readonly entries:Entry11[];
  private parsed=new Map<string,{source:string;tsx?:Tsx11;css?:Css11}>();
  private files:AppFiles11;
  private chosen:Readonly<Record<string,Choice11>>;
  private counts=new Map<string,number>();
  private steps=0;
  private depth=0;
  private trail:Piece11['path']=[];
  private loops=0;
  private samples=0;
  private component='';

  constructor(files:AppFiles11,chosen:Readonly<Record<string,Choice11>>={},base?:App11){
    this.files=files;this.chosen=chosen;
    const sheets=new Map<string,Css11>();
    for(const [file,source] of files){
      // Los archivos que no cambiaron conservan su lectura anterior.
      const known=base?.parsed.get(file),prior=known?.source===source?known:undefined;
      try{
        if(/\.css$/i.test(file)){const css=prior?.css??readCss11(source);sheets.set(file,css);this.parsed.set(file,{source,css});}
        else if(/\.[jt]sx?$/i.test(file)){const tsx=prior?.tsx??readTsx11(source);this.modules.set(file,this.load(file,tsx));this.parsed.set(file,{source,tsx});}
      }catch(e){
        if(!(e instanceof SourceError11))throw e;
        this.problems.push({file,line:e.line,message:e.message});
      }
    }
    for(const file of this.order())if(sheets.has(file))this.sheets.set(file,sheets.get(file)!);
    this.entries=this.findEntries();
  }
  /** Hojas que la aplicación usa de verdad, en el orden en que se cargan. */
  private order():string[]{
    const list=new Set<string>(),seen=new Set<string>();
    const sheet=(file:string)=>{
      if(seen.has(file))return;
      seen.add(file);
      for(const m of (this.files.get(file)??'').matchAll(/@import\s+(?:url\(\s*)?["']([^"']+\.css)["']/gi)){const p=resolve11(this.files,file,/^[./@~]/.test(m[1]!)?m[1]!:'./'+m[1]!);if(p)sheet(p);}
      list.add(file);
    };
    const visit=(m:Module)=>{
      if(seen.has(m.file))return;
      seen.add(m.file);
      for(const target of m.deps){
        const path=resolve11(this.files,m.file,target),inner=path&&this.modules.get(path);
        if(inner)visit(inner);else if(path&&/\.css$/i.test(path))sheet(path);
      }
    };
    for(const [file,text] of this.files)if(/\.html?$/i.test(file)&&this.modules.size)for(const m of text.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.css)["']/gi)){
      const p=m[1]![0]==='/'?m[1]!.slice(1):resolve11(this.files,file,/^\.{1,2}\//.test(m[1]!)?m[1]!:'./'+m[1]!);
      for(const c of p?[p,'public/'+p]:[])if(this.files.has(c)){sheet(c);break;}
    }
    const modules=[...this.modules.values()];
    for(const m of modules.filter(m=>m.mounted))visit(m);
    for(const m of modules)visit(m);
    return [...list];
  }
  private load(file:string,tsx:Tsx11):Module{
    const scope:Scope={values:new Map()},m:Module={file,tsx,scope,lazy:new Map(),imports:new Map(),exports:new Map(),deps:[],owners:[]};
    const own=file.split('/').at(-1)!.replace(/\.\w+$/,'');
    // Los bloqueos también se aplican a las ramas de JSX que no se pintaron.
    const owner=(name:string,tokens:Token[])=>{
      if(tokens.length&&/^[A-Z]/.test(name))m.owners.push({name,start:tokens[0]!.s,end:tokens.at(-1)!.e});
    };
    for(let st of statements11(tsx.items,tsx.source)){
      if(is(st[0],'import')){this.readImport(m,st);continue;}
      let exported=false,main=false;
      if(is(st[0],'export')){
        exported=true;st=st.slice(1);
        if(is(st[0],'default')){main=true;st=st.slice(1);}
        else if(st[0]?.k==='g'){
          const from=st.at(-1);
          for(const part of commas(st[0].items)){
            const a=part[0],b=part.at(-1);
            if(a?.k!=='id'||b?.k!=='id')continue;
            if(from?.k==='str'){m.imports.set('→'+b.v,{from:from.v,name:a.v});m.exports.set(b.v,'→'+b.v);}
            else m.exports.set(b.v,a.v);
          }
          continue;
        }
      }
      if(is(st[0],'async'))st=st.slice(1);
      if(is(st[0],'function')){
        const fn=this.functionFrom(st,scope,file);
        if(!fn)continue;
        const named=fn.name||'default';
        if(!fn.name)fn.name=own;
        owner(fn.name,st);
        m.lazy.set(named,()=>fn);
        if(exported)m.exports.set(main?'default':named,named);
        continue;
      }
      if(is(st[0],'const')||is(st[0],'let')||is(st[0],'var')){
        for(const part of commas(st.slice(1))){
          const name=part[0],init=initial(part);
          if(name?.k!=='id'||!init)continue;
          owner(name.v,init);
          m.lazy.set(name.v,()=>this.safe(init,scope,file,name.v));
          if(exported)m.exports.set(name.v,name.v);
        }
        continue;
      }
      if(main){
        const only=st[0];
        if(st.length===1&&only?.k==='id')m.exports.set('default',only.v);
        else{const items=st;owner(own,st);m.lazy.set('default',()=>this.safe(items,scope,file,own));m.exports.set('default','default');}
        continue;
      }
      // Punto de montaje: createRoot(...).render(<App/>) o render(<App/>, ...).
      const at=st.findIndex((t,i)=>is(t,'render')&&st[i+1]?.k==='g');
      if(at>=0){
        const body=commas((st[at+1] as Group).items)[0]??[];
        m.mounted=mount;m.lazy.set(mount,()=>({k:'fn',name:'',params:[],body,scope,file}));
      }
    }
    return m;
  }
  private readImport(m:Module,st:Token[]){
    const from=st.at(-1);
    if(from?.k!=='str'||is(st[1],'type')&&!is(st[2],'from'))return;
    m.deps.push(from.v);
    if(/\.css$/i.test(from.v)){
      const path=resolve11(this.files,m.file,from.v),name=st[1];
      if(path&&name?.k==='id')m.lazy.set(name.v,()=>({k:'styles',file:path}));
      return;
    }
    for(const part of commas(st.slice(1,-1).filter(t=>!is(t,'from')))){
      const [a]=part,last=part.at(-1);
      if(a?.k==='id')m.imports.set(a.v,{from:from.v,name:'default'});
      else if(is(a,'*')&&last?.k==='id')m.imports.set(last.v,{from:from.v,name:'*'});
      else if(a?.k==='g')for(const item of commas(a.items)){
        const names=item.filter(t=>t.k==='id'&&t.v!=='type'&&t.v!=='as') as {v:string}[];
        if(names.length)m.imports.set(names.at(-1)!.v,{from:from.v,name:names[0]!.v});
      }
    }
  }
  private functionFrom(st:Token[],scope:Scope,file:string):Fn|undefined{
    const params=st.find(t=>t.k==='g'&&t.v==='('),body=st.at(-1);
    if(params?.k!=='g'||body?.k!=='g'||body.v!=='{')return undefined;
    return {k:'fn',name:st[1]?.k==='id'?st[1].v:'',params:params.items,body,scope,file};
  }
  private findEntries():Entry11[]{
    const list:Entry11[]=[],seen=new Set<string>();
    const add=(file:string,name:string,local:string,main:boolean)=>{
      const id=file+'#'+local;
      if(!seen.has(id)){seen.add(id);list.push({id,file,name,main});}
    };
    for(const m of this.modules.values())if(m.mounted)add(m.file,'Aplicación principal',m.mounted,true);
    for(const m of this.modules.values())for(const [name,local] of m.exports){
      if(local[0]==='→'||!m.tsx.elements.length)continue;
      const value=this.lookup(m.scope,local,m.file);
      if(value.k!=='fn')continue;
      const shown=value.name||name;
      if(/^[A-Z]/.test(shown)||name==='default')add(m.file,shown,local,shown==='App');
    }
    return list.sort((a,b)=>Number(b.main)-Number(a.main)).slice(0,300);
  }

  private lookup(scope:Scope,name:string,file:string):Value{
    for(let s:Scope|undefined=scope;s;s=s.up){const v=s.values.get(name);if(v)return v;}
    const m=this.modules.get(file);
    if(!m)return unknown(name);
    const make=m.lazy.get(name);
    if(make){
      m.scope.values.set(name,unknown(name));
      const value=make();
      m.scope.values.set(name,value);return value;
    }
    const link=m.imports.get(name);
    if(!link)return unknown(name);
    if(link.from==='react'||link.from==='react-dom'){
      const known=({useState:'state',Fragment:'fragment',StrictMode:'fragment',Suspense:'fragment',memo:'memo',forwardRef:'memo'} as Record<string,HostName>)[link.name];
      return known?{k:'host',name:known}:unknown(name);
    }
    if(link.from==='clsx'||link.from==='classnames')return {k:'host',name:'classes'};
    const path=resolve11(this.files,file,link.from),target=path&&this.modules.get(path);
    if(!target)return unknown(name);
    const local=target.exports.get(link.name);
    return local?this.lookup(target.scope,local,path):unknown(name);
  }
  evaluate(items:Token[],scope:Scope,file:string){return this.safe(items,scope,file);}
  private safe(items:Token[],scope:Scope,file:string,name=''):Value{
    try{
      const value=new Reader(this,items,scope,file).all();
      if(value.k==='fn'&&name&&!value.name)value.name=name;
      return value;
    }catch(e){if(e instanceof Unsupported)return unknown(e.message);throw e;}
  }
  find(scope:Scope,name:string,file:string){return this.lookup(scope,name,file);}
  tick(){if(++this.steps>400000)throw Error('La pantalla es demasiado grande para leerla. Elige un componente más pequeño.');}

  call(fn:Fn,args:Value[]):Value{
    this.tick();
    if(this.depth>60)return unknown('un componente que se contiene a sí mismo');
    this.depth++;
    const component=this.component;
    if(/^[A-Z]/.test(fn.name))this.component=fn.name;
    try{
      const scope:Scope={values:new Map(),up:fn.scope};
      for(const [i,part] of commas(fn.params).entries())this.bind(part,args[i]??lit(undefined),scope,fn.file);
      if(!Array.isArray(fn.body))return this.run(fn.body.items,scope,fn.file)??lit(undefined);
      return this.safe(fn.body,scope,fn.file);
    }finally{this.depth--;this.component=component;}
  }
  private bind(part:Token[],value:Value,scope:Scope,file:string){
    const [a]=part;
    if(!a||is(a,'...'))return;
    const eq=part.findIndex(t=>is(t,'='));
    if(eq>0&&value.k==='lit'&&value.v===undefined)value=this.safe(part.slice(eq+1),scope,file);
    if(a.k==='id')scope.values.set(a.v,value);
    else if(a.k==='g'&&a.v==='{'){
      const parts=commas(a.items);
      for(const item of parts){
        const [key]=item;
        if(is(key,'...')){
          const rest=item[1],taken=new Set(parts.map(i=>(i[0] as {v?:string}).v));
          if(rest?.k==='id')scope.values.set(rest.v,value.k==='obj'?{k:'obj',fields:new Map([...value.fields].filter(([k])=>!taken.has(k)))}:unknown(rest.v));
          continue;
        }
        if(key?.k!=='id'&&key?.k!=='str')continue;
        const inner=value.k==='obj'?value.fields.get(key.v)??lit(undefined):value.k==='unknown'?unknown(key.v):lit(undefined);
        this.bind(is(item[1],':')?item.slice(2):item,inner,scope,file);
      }
    }
    else if(a.k==='g'&&a.v==='[')for(const [i,item] of commas(a.items).entries())
      this.bind(item,value.k==='list'?value.items[i]??lit(undefined):unknown('un dato'),scope,file);
  }
  private run(items:Token[],scope:Scope,file:string):Value|undefined{
    const list=statements11(items,this.modules.get(file)!.tsx.source);
    for(const st of list)if(is(st[0],'function')){const fn=this.functionFrom(st,scope,file);if(fn)scope.values.set(fn.name,fn);}
    for(const st of list){
      this.tick();
      if(is(st[0],'return'))return st.length>1?this.safe(st.slice(1),scope,file):lit(null);
      if(is(st[0],'const')||is(st[0],'let')||is(st[0],'var')){
        for(const part of commas(st.slice(1))){
          const init=initial(part),name=part[0];
          if(!init||!name)continue;
          const state=name.k==='g'&&name.v==='['?this.state(name,init,items,scope,file):undefined;
          this.bind([name],state??this.safe(init,scope,file,name.k==='id'?name.v:''),scope,file);
        }
      }else if(is(st[0],'if')&&st[1]?.k==='g'){
        const test=truth(this.safe(st[1].items,scope,file)),rest=st.slice(2),other=rest.findIndex(t=>is(t,'else'));
        const branch=test?other<0?rest:rest.slice(0,other):other<0?[]:rest.slice(other+1),inner=branch[0];
        if(!inner)continue;
        const out=inner.k==='g'&&inner.v==='{'?this.run(inner.items,{values:new Map(),up:scope},file):this.run(branch,scope,file);
        if(out)return out;
      }
    }
    return undefined;
  }
  /** Un estado escrito con un valor sencillo se puede cambiar en la vista para ver sus otras pantallas. */
  private state(name:Group,init:Token[],body:Token[],scope:Scope,file:string):Value|undefined{
    const call=init.find((t):t is Group=>t.k==='g'&&t.v==='('),own=init[0];
    if(own?.k!=='id'||!call)return undefined;
    const hook=own.v==='React'?is(init[2],'useState'):((v:Value)=>v.k==='host'&&v.name==='state')(this.lookup(scope,own.v,file));
    if(!hook)return undefined;
    let first=call.items.length?this.safe(call.items,scope,file):lit(undefined);
    if(first.k==='fn')first=this.call(first,[]);
    const setter=unknown('un cambio de estado'),[label,set]=commas(name.items).map(p=>p[0]);
    const v=first.k==='lit'?first.v??null:undefined;
    if(first.k!=='lit'||label?.k!=='id'||typeof v==='number'||v===undefined)return {k:'list',items:[first,setter]};
    const id=file+'#'+this.component+'.'+label.v,found=new Map<Choice11,Origin11|undefined>([[v,first.at]]);
    if(typeof v==='boolean')found.set(!v,undefined);
    else{
      for(const t of init)if(t.k==='str'&&!found.has(t.v))found.set(t.v,undefined);
      this.scan(body,label.v,set?.k==='id'?set.v:'',found,file);
    }
    const choices=[...found.keys()].slice(0,12),wanted=this.chosen[id];
    const value=wanted!==undefined&&choices.includes(wanted)?wanted:v;
    if(choices.length>1)this.states.set(id,{id,name:label.v,component:this.component,value,choices});
    return {k:'list',items:[value===v?first:lit(value,found.get(value)),setter]};
  }
  /** Valores con los que el propio componente compara o cambia un estado. */
  private scan(items:Token[],name:string,setter:string,found:Map<Choice11,Origin11|undefined>,file:string){
    const add=(t:Token,own:boolean)=>{
      if(t.k!=='str'||found.get(t.v)||found.has(t.v)&&!own)return;
      found.set(t.v,own?{file,span:[t.s+1,t.e-1],form:'string',quote:t.quote}:undefined);
    };
    const elements=this.modules.get(file)!.tsx.elements;
    for(const [i,t] of items.entries()){
      const p=items[i-1];
      if(t.k==='str'&&p?.k==='p'&&['===','!==','==','!='].includes(p.v)&&is(items[i-2],name))add(t,false);
      else if(t.k==='g'){
        if(setter&&is(p,setter))for(const x of t.items)add(x,true);
        else this.scan(t.items,name,setter,found,file);
      }else if(t.k==='tpl'){for(const part of t.parts)if(typeof part!=='string')this.scan(part,name,setter,found,file);}
      else if(t.k==='jsx'){
        const el=elements[t.id]!,inner=(id:number):Token=>({k:'jsx',id,s:0,e:0});
        for(const a of el.attrs)if(a.value?.kind==='code')this.scan(a.value.items,name,setter,found,file);else if(a.value?.kind==='jsx')this.scan([inner(a.value.id)],name,setter,found,file);
        for(const c of el.children)if(c.kind==='code')this.scan(c.items,name,setter,found,file);else if(c.kind==='jsx')this.scan([inner(c.id)],name,setter,found,file);
      }
    }
  }

  render(id:string):View11[]{
    const entry=this.entries.find(e=>e.id===id);
    if(!entry)throw Error('Elige una pantalla de la aplicación.');
    this.counts.clear();this.states.clear();this.steps=0;this.trail=[];
    const value=this.lookup(this.modules.get(entry.file)!.scope,id.slice(entry.file.length+1),entry.file);
    return flat(value.k==='fn'?this.call(value,[{k:'obj',fields:new Map()}]):value);
  }
  mapped(fn:Value,list:Value):Value{
    if(fn.k!=='fn')return unknown('una lista');
    this.loops++;
    try{
      if(list.k==='list')return {k:'list',items:list.items.slice(0,200).map((v,i)=>this.call(fn,[v,lit(i)]))};
      // Se muestra una sola vez, como muestra, lo que se repetirá con datos del servicio.
      this.samples++;
      try{return this.call(fn,[unknown('un dato del servicio'),lit(0)]);}finally{this.samples--;}
    }finally{this.loops--;}
  }
  element(id:number,scope:Scope,file:string):Value{
    this.tick();
    const m=this.modules.get(file)!,el=m.tsx.elements[id]!;
    const kids=()=>el.children.map(c=>c.kind==='text'?lit(c.v,c.v.trim()?{file,span:trimmed(m.tsx.source,c.s,c.e),form:'jsx',quote:''}:undefined):
      c.kind==='jsx'?this.element(c.id,scope,file):this.safe(c.items,scope,file)).filter(v=>!(v.k==='lit'&&v.v===''));
    if(!el.tag)return {k:'list',items:kids()};
    const fields=new Map<string,Value>();
    let open=false;
    for(const items of el.spread){
      const v=this.safe(items,scope,file);
      if(v.k==='obj')for(const [k,x] of v.fields)fields.set(k,x);else open=true;
    }
    for(const a of el.attrs)fields.set(a.name,!a.value?lit(true):a.value.kind==='text'?lit(a.value.v,{file,span:[a.value.s,a.value.e],form:'attribute',quote:a.value.quote}):
      a.value.kind==='jsx'?this.element(a.value.id,scope,file):this.safe(a.value.items,scope,file));
    if(!/^[a-z][a-z\d-]*$/.test(el.tag)){
      const parts=el.tag.split('.');
      const target:Value=parts[0]==='React'&&['Fragment','StrictMode','Suspense'].includes(parts[1]!)?{k:'host',name:'fragment'}:this.lookup(scope,parts[0]!,file);
      if(target.k==='host'&&target.name==='fragment')return {k:'list',items:kids()};
      if(target.k==='fn'&&parts.length===1){
        if(el.children.length){const inner=kids();fields.set('children',inner.length===1?inner[0]!:{k:'list',items:inner});}
        this.trail.push({tag:el.tag,file,line:lineOf11(m.tsx.source,el.s),offset:el.s});
        try{return this.call(target,[{k:'obj',fields}]);}finally{this.trail.pop();}
      }
      // Un componente externo se muestra como un recuadro con su contenido.
      return {k:'nodes',nodes:[this.piece(m,el,'div',new Map(),kids(),'Es un componente de una biblioteca',true)]};
    }
    const inner=kids();
    if(!el.children.length&&fields.has('children'))inner.push(fields.get('children')!);
    return {k:'nodes',nodes:[this.piece(m,el,el.tag,fields,inner,'',open)]};
  }
  private piece(m:Module,el:Element11,tag:string,fields:Map<string,Value>,inner:Value[],reason:string,open:boolean):Piece11{
    const {file}=m,base=file+'#'+el.id,n=(this.counts.get(base)??0)+1;
    this.counts.set(base,n);
    const attrs=new Map<string,Text11>(),inline:Piece11['inline']=new Map();
    for(const [name,v] of fields){
      if(v.k!=='lit'||v.v===undefined||v.v===null||v.v===false||['className','class','style','key','children'].includes(name))continue;
      attrs.set(name,{value:String(v.v),...(v.at?{at:v.at}:{}),why:v.at?'':'Se calcula en el código'});
    }
    const own=fields.get('className')??fields.get('class');
    const classes=own?.k==='lit'&&typeof own.v==='string'?own.v.split(/\s+/).filter(c=>c&&c!=='undefined'&&c!=='false'):[];
    const style=fields.get('style');
    if(style?.k==='obj')for(const [k,v] of style.fields)if(v.k==='lit'&&(typeof v.v==='string'||typeof v.v==='number'))
      inline.set(k,{value:typeof v.v==='number'&&v.v&&!['opacity','zIndex','fontWeight','lineHeight','flex','order'].includes(k)?v.v+'px':String(v.v),...(v.at?{at:v.at}:{})});
    if(style&&(style.k!=='obj'||style.fields.has('...')))open=true;
    const direct=el.attrs.find(a=>a.name==='style'),body=direct?.value?.kind==='code'&&direct.value.items.length===1?direct.value.items[0]:undefined;
    const visible=inner.filter(v=>!(v.k==='lit'&&(v.v===null||v.v===undefined||typeof v.v==='boolean'))),[first]=visible;
    let text:Text11|undefined;
    if(visible.length===1&&first?.k==='lit')text={value:String(first.v).trim(),...(first.at&&!reason?{at:first.at}:{}),why:reason||(first.at?'':'Su texto se calcula en el código')};
    else if(visible.length===1&&first?.k==='unknown')text={value:'',why:'Su texto llega como dato'};
    else if(visible.length>1&&visible.every(v=>v.k==='lit'||v.k==='unknown'))text={value:visible.map(v=>v.k==='lit'?String(v.v):'…').join('').trim(),why:'Su texto une varias partes'};
    // Los bloqueos se guardan con este identificador, incluso al cambiar el idioma.
    return {key:base+'@'+n,file,element:el.id,tag,component:this.component||'Aplicación',classes,
      clear:!open&&(!own||own.k==='lit'),inline,...(body?.k==='g'&&body.v==='{'&&!open?{styleSpan:[body.s+1,body.e-1] as const}:{}),
      styled:!!style||open,attrs,...(text?{text}:{}),children:inner.flatMap(flat),path:[...this.trail],repeated:this.loops>0,sample:this.samples>0};
  }
}
function trimmed(source:string,s:number,e:number):Span{
  while(s<e&&/\s/.test(source[s]!))s++;
  while(e>s&&/\s/.test(source[e-1]!))e--;
  return [s,e];
}
function flat(v:Value):View11[]{
  if(v.k==='nodes')return v.nodes;
  if(v.k==='list')return v.items.flatMap(flat);
  if(v.k==='lit'&&v.v!==null&&v.v!==undefined&&typeof v.v!=='boolean'&&v.v!=='')return [{text:String(v.v)}];
  return v.k==='unknown'?[{text:'…'}]:[];
}
const truth=(v:Value)=>v.k==='lit'?!!v.v:v.k!=='unknown';
function commas(items:Token[]):Token[][]{
  const list:Token[][]=[[]];
  let until=-1;
  for(const [i,t] of items.entries()){
    // La coma de «Record<string, number>» pertenece al tipo.
    if(i>until&&is(t,'<')&&items[i-1]?.k==='id'){const n=closing(items,i);if(n)until=n;}
    if(is(t,',')&&i>until)list.push([]);else list.at(-1)!.push(t);
  }
  return list.filter(l=>l.length);
}
/** Cierre de «<Tipo>», si lo que hay en medio solo puede ser un tipo. */
function closing(items:Token[],at:number){
  let open=0;
  for(let n=at;n<items.length;n++){
    const t=items[n]!;
    if(is(t,'<'))open++;
    else if(is(t,'>')){if(!--open)return n;}
    else if(t.k==='jsx'||t.k==='tpl'||t.k==='re'||t.k==='p'&&!['|','&',',','.'].includes(t.v))return 0;
  }
  return 0;
}
/** Valor inicial de una declaración, sin su anotación de tipo. */
function initial(part:Token[]):Token[]|undefined{
  const at=part.findIndex((t,i)=>i>0&&is(t,'='));
  return at>0?part.slice(at+1):undefined;
}

const levels:Record<string,number>={'??':1,'||':1,'&&':2,'===':3,'!==':3,'==':3,'!=':3,'<':4,'>':4,'<=':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
class Reader{
  private i=0;
  private app:App11;
  private items:Token[];
  private scope:Scope;
  private file:string;
  constructor(app:App11,items:Token[],scope:Scope,file:string){this.app=app;this.items=items;this.scope=scope;this.file=file;}
  all():Value{
    if(!this.items.length)return lit(undefined);
    const v=this.expression(0);
    if(this.i<this.items.length)no();
    return v;
  }
  private get t(){return this.items[this.i];}
  private sub(items:Token[]){return this.app.evaluate(items,this.scope,this.file);}
  private expression(min:number):Value{
    this.app.tick();
    let left=this.unary();
    for(;;){
      const t=this.t;
      if(t?.k==='id'&&(t.v==='as'||t.v==='satisfies')){this.i++;this.type();continue;}
      if(t?.k!=='p')return left;
      if(t.v==='?'&&min===0){
        this.i++;
        let n=this.i,open=0;
        for(;n<this.items.length;n++){if(is(this.items[n],'?'))open++;else if(is(this.items[n],':')&&!open--)break;}
        if(n>=this.items.length)no();
        const a=this.items.slice(this.i,n),b=this.items.slice(n+1);
        this.i=this.items.length;
        return this.sub(truth(left)?a:b);
      }
      const level=levels[t.v];
      if(!level||level<=min)return left;
      this.i++;
      // La parte que no se muestra tampoco se lee: sus piezas y estados no existen en esta vista.
      if(t.v==='&&'&&!truth(left)){this.skip(level);if(left.k==='unknown')left=lit(null);}
      else if((t.v==='||'&&truth(left))||t.v==='??'&&left.k!=='unknown'&&!(left.k==='lit'&&(left.v===null||left.v===undefined)))this.skip(level);
      else if(level<3)left=this.expression(level);
      else left=operate(t.v,left,this.expression(level));
    }
  }
  private skip(level:number){
    for(;this.i<this.items.length;this.i++){
      const t=this.t!;
      if(t.k==='p'&&(t.v==='?'||(levels[t.v]??9)<=level))return;
    }
  }
  private type(){
    for(;this.i<this.items.length;this.i++){
      const t=this.t!;
      if(t.k==='p'&&!['<','>','|','&','.',','].includes(t.v))return;
    }
  }
  private unary():Value{
    const t=this.t;
    if(t?.k==='p'&&(t.v==='!'||t.v==='-'||t.v==='+')){
      this.i++;const v=this.unary();
      if(t.v==='!')return v.k==='unknown'?v:lit(!truth(v));
      return v.k==='lit'&&typeof v.v==='number'?lit(t.v==='-'?-v.v:v.v):unknown('un cálculo');
    }
    return this.postfix(this.primary());
  }
  private arrow(params:Token[]):Value{
    this.i++;
    const body=this.t,block=body?.k==='g'&&body.v==='{';
    const rest=block?body:this.items.slice(this.i);
    this.i=block?this.i+1:this.items.length;
    return {k:'fn',name:'',params,body:rest,scope:this.scope,file:this.file};
  }
  private primary():Value{
    const t=this.t;
    if(!t)return no();
    this.i++;
    const here=(s:number,e:number,quote:string):Origin11=>({file:this.file,span:[s,e],form:'string',quote});
    if(t.k==='str')return lit(t.v,here(t.s+1,t.e-1,t.quote));
    if(t.k==='num'){const n=Number(t.v.replaceAll('_',''));return Number.isFinite(n)?lit(n,here(t.s,t.e,'')):no();}
    if(t.k==='tpl'){
      if(t.parts.length===1)return lit(t.parts[0] as string,here(t.s+1,t.e-1,'`'));
      let text='';
      for(const p of t.parts){
        if(typeof p==='string'){text+=p;continue;}
        const v=this.sub(p);
        if(v.k!=='lit')return unknown('un texto que se calcula');
        text+=String(v.v??'');
      }
      return lit(text);
    }
    if(t.k==='jsx')return this.app.element(t.id,this.scope,this.file);
    if(t.k==='id'){
      if(t.v==='async')return this.primary();
      if(t.v==='function'){
        const rest=this.items.slice(this.i),params=rest.find(x=>x.k==='g'&&x.v==='('),at=rest.findIndex(x=>x.k==='g'&&x.v==='{'),body=rest[at];
        if(params?.k!=='g'||body?.k!=='g')return no();
        this.i+=at+1;
        return {k:'fn',name:rest[0]?.k==='id'?rest[0].v:'',params:params.items,body,scope:this.scope,file:this.file};
      }
      if(is(this.t,'=>'))return this.arrow([t]);
      if(t.v==='true'||t.v==='false')return lit(t.v==='true');
      if(t.v==='null')return lit(null);
      if(t.v==='undefined')return lit(undefined);
      if(['new','await','typeof','void','delete','yield','class'].includes(t.v))return no();
      return this.app.find(this.scope,t.v,this.file);
    }
    if(t.k!=='g')return no();
    if(t.v==='('){
      let n=this.i;
      if(is(this.items[n],':'))while(n<this.items.length&&!is(this.items[n],'=>'))n++;
      if(is(this.items[n],'=>')){this.i=n;return this.arrow(t.items);}
      return this.sub(t.items);
    }
    if(t.v==='['){
      const items:Value[]=[];
      for(const part of commas(t.items)){
        if(!is(part[0],'...')){items.push(this.sub(part));continue;}
        const v=this.sub(part.slice(1));
        if(v.k!=='list')return unknown('una lista');
        items.push(...v.items);
      }
      return {k:'list',items};
    }
    const fields=new Map<string,Value>();
    for(const part of commas(t.items)){
      const [key,next]=part;
      if(is(key,'...')){const v=this.sub(part.slice(1));if(v.k==='obj')for(const [k,x] of v.fields)fields.set(k,x);else fields.set('...',unknown('un dato'));continue;}
      if(key?.k==='id'||key?.k==='str'||key?.k==='num'){
        if(is(next,':'))fields.set(key.v,this.sub(part.slice(2)));
        else if(!next&&key.k==='id')fields.set(key.v,this.app.find(this.scope,key.v,this.file));
      }
    }
    return {k:'obj',fields};
  }
  private postfix(v:Value):Value{
    for(;;){
      const t=this.t;
      if(is(t,'!')){this.i++;continue;}
      if(is(t,'.')||is(t,'?.')){
        this.i++;
        const key=this.t;
        if(key?.k==='id'){this.i++;v=member(v,key.v);continue;}
        if(key?.k!=='g')return no();
        continue;
      }
      if(is(t,'<')){const n=closing(this.items,this.i);if(n&&is(this.items[n+1],'(')){this.i=n+1;continue;}}
      if(t?.k==='g'&&t.v==='['){
        this.i++;
        const key=this.sub(t.items);
        v=key.k==='lit'&&(typeof key.v==='string'||typeof key.v==='number')?member(v,String(key.v)):unknown('un dato');continue;
      }
      if(t?.k==='g'&&t.v==='('){
        this.i++;
        v=this.invoke(v,commas(t.items));continue;
      }
      if(t?.k==='tpl')return no();
      return v;
    }
  }
  private invoke(v:Value,args:Token[][]):Value{
    if(v.k==='fn')return this.app.call(v,args.map(a=>this.sub(a)));
    if(v.k!=='host')return unknown(v.k==='unknown'?v.why:'un cálculo');
    if(v.name==='classes'){
      const list:string[]=[];
      for(const a of args){
        const x=this.sub(a);
        if(x.k==='lit'){if(x.v)list.push(String(x.v));}
        else if(x.k==='obj'){for(const [k,y] of x.fields)if(y.k==='unknown')return y;else if(truth(y))list.push(k);}
        else return unknown('unas clases que se calculan');
      }
      return lit(list.join(' '));
    }
    const first=args[0]?this.sub(args[0]):lit(undefined);
    if(v.name==='memo')return first;
    if(v.name==='map')return this.app.mapped(first,v.on!);
    if(v.on?.k==='list'){
      const {items}=v.on;
      if(v.name==='filter'&&first.k==='fn')return {k:'list',items:items.filter(x=>truth(this.app.call(first,[x])))};
      if(v.name==='join'&&first.k==='lit'&&items.every(x=>x.k==='lit'))return lit(items.map(x=>String((x as Lit).v??'')).join(first.v===undefined?',':String(first.v)));
    }
    return unknown('un cálculo');
  }
}
function member(v:Value,key:string):Value{
  if(v.k==='obj')return v.fields.get(key)??lit(undefined);
  if(v.k==='styles')return lit(encodeURI(v.file)+'|'+key);
  if(key==='map'||key==='filter')return {k:'host',name:key,on:v};
  if(v.k==='list'){
    if(key==='length')return lit(v.items.length);
    if(key==='join')return {k:'host',name:key,on:v};
    return /^\d+$/.test(key)?v.items[Number(key)]??lit(undefined):unknown('un dato');
  }
  if(v.k==='lit'&&typeof v.v==='string'&&key==='length')return lit(v.v.length);
  return unknown(key);
}
function operate(op:string,a:Value,b:Value):Value{
  if(a.k!=='lit'||b.k!=='lit')return unknown('un cálculo');
  const x=a.v,y=b.v;
  if(op==='==='||op==='==')return lit(x===y);
  if(op==='!=='||op==='!=')return lit(x!==y);
  if(op==='+'&&(typeof x==='string'||typeof y==='string'))return lit(String(x)+String(y));
  if(typeof x!=='number'||typeof y!=='number')return unknown('un cálculo');
  return lit(op==='+'?x+y:op==='<'?x<y:op==='>'?x>y:op==='<='?x<=y:op==='>='?x>=y:op==='-'?x-y:op==='*'?x*y:op==='/'?x/y:x%y);
}

export const isPiece11=(v:View11):v is Piece11=>'key' in v;
export const pieces11=(nodes:View11[]):Piece11[]=>nodes.flatMap(n=>isPiece11(n)?[n,...pieces11(n.children)]:[]);
/** Clase tal como aparece en la hoja. Las de un módulo CSS llevan delante su archivo. */
export const className11=(name:string)=>{const at=name.lastIndexOf('|');return at<0?{name,file:''}:{name:name.slice(at+1),file:decodeURI(name.slice(0,at))};};
export const moduleCss11=(file:string)=>/\.module\.css$/i.test(file);
export type Match11={file:string;rule:Rule11Css;weight:number;conditional:boolean};
/** Reglas que dan estilo a una pieza, de menor a mayor prioridad. */
export function rules11(app:App11,piece:Pick<Piece11,'classes'|'tag'>):Match11[]{
  const list:Match11[]=[];
  for(const [file,css] of app.sheets){
    const classes=piece.classes.map(className11).filter(c=>moduleCss11(file)?c.file===file:!c.file).map(c=>c.name);
    for(const rule of css.rules){
      const own=rule.simple.filter(c=>matches11(c,piece.tag,classes)).map(weight11);
      if(own.length)list.push({file,rule,weight:Math.max(...own),conditional:false});
      else if(rule.depends.some(c=>c.classes.length>0&&matches11(c,piece.tag,classes)))list.push({file,rule,weight:0,conditional:true});
    }
  }
  return list.sort((a,b)=>a.weight-b.weight);
}

const safeTags=new Set(('a abbr address article aside b blockquote button caption cite code dd del details dfn div dl dt em fieldset figcaption figure footer form '+
  'h1 h2 h3 h4 h5 h6 header hr i img input ins kbd label legend li main mark menu nav ol optgroup option output p pre progress q s samp section select small span strong sub '+
  'summary sup table tbody td textarea tfoot th thead time tr u ul var br').split(' '));
const empties=new Set(['img','input','br','hr']);
const shown=new Set(['alt','placeholder','title','type','value','defaultValue','disabled','checked','defaultChecked','rows','cols','role','colSpan','rowSpan','max','min','lang','dir','open']);
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
/** Documento estático de la pantalla. Se genera aquí: no incluye programas, direcciones ni controladores. */
export function viewApp11(app:App11,nodes:View11[]):string{
  const files=[...app.sheets.keys()],scoped=(file:string)=>'m'+files.indexOf(file)+'_';
  const paint=(list:View11[]):string=>list.map(n=>{
    if(!isPiece11(n))return escape(n.text);
    const tag=safeTags.has(n.tag)?n.tag:n.tag==='svg'?'span':'div';
    const classes=n.classes.map(className11).map(c=>c.file?scoped(c.file)+c.name:c.name).join(' ');
    const style=[...n.inline].map(([k,v])=>k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())+':'+v.value).filter(s=>!/url\s*\(|[<>{};\\]/i.test(s)).join(';');
    const attrs=[...n.attrs].filter(([k])=>shown.has(k)||/^aria-[a-z]+$/.test(k))
      .map(([k,v])=>' '+({defaultValue:'value',defaultChecked:'checked'}[k]??k.toLowerCase())+'="'+escape(v.value)+'"').join('');
    const open='<'+tag+' data-lienzo-piece="'+escape(n.key)+'"'+(classes?' class="'+escape(classes)+'"':'')+(style?' style="'+escape(style)+'"':'')+attrs+'>';
    return empties.has(tag)?open:open+(n.tag==='svg'?'':paint(n.children))+'</'+tag+'>';
  }).join('');
  const css=files.map(file=>{
    const sheet=app.sheets.get(file)!;
    let text=sheet.source;
    if(moduleCss11(file)){
      const edits:number[]=[];
      for(const r of sheet.rules)for(const m of text.slice(r.start,r.body[0]-1).matchAll(/\.(?=[a-z_-])/gi))edits.push(r.start+m.index+1);
      for(const i of edits.sort((a,b)=>b-a))text=text.slice(0,i)+scoped(file)+text.slice(i);
    }
    return text.replace(/@import[^;]*;/gi,'').replace(/<\//g,'<\\/');
  }).join('\n');
  return '<!doctype html><html><head><meta charset="utf-8"><style>'+css+'</style><style>img:not([src]){background:#d9dee5;min-height:48px;min-width:48px;display:inline-block}'+
    '*{animation:none!important;transition:none!important}</style></head><body><div id="root">'+paint(nodes)+'</div></body></html>';
}
