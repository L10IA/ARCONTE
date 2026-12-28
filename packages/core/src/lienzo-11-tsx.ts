// Lector de TSX/JSX. Separa el archivo en piezas con su rango exacto y nunca ejecuta el código.
// Es deliberadamente conservador: ante una sintaxis que no reconoce se detiene y señala dónde.
export type Span=readonly [number,number];
type At={s:number;e:number};
export type Token=At&(
  {k:'id'|'num'|'re'|'p';v:string}|
  {k:'str';v:string;quote:string}|
  {k:'tpl';parts:(string|Token[])[]}|
  {k:'g';v:'('|'['|'{';items:Token[]}|
  {k:'jsx';id:number});
export type Attr11=At&{name:string;value?:
  {kind:'text';v:string;s:number;e:number;quote:string}|{kind:'code';items:Token[];s:number;e:number}|{kind:'jsx';id:number}};
export type Child11=At&({kind:'text';v:string}|{kind:'code';items:Token[]}|{kind:'jsx';id:number});
export type Element11=At&{id:number;tag:string;open:Span;attrs:Attr11[];spread:Token[][];children:Child11[];parent:number};
export type Tsx11={source:string;items:Token[];elements:Element11[]};
export class SourceError11 extends Error{
  at:number;line:number;
  constructor(source:string,at:number,message:string){
    super(message);this.at=at;this.line=lineOf11(source,at);
  }
}
export function lineOf11(source:string,at:number){
  let n=1;
  for(let i=source.indexOf('\n');i>=0&&i<at;i=source.indexOf('\n',i+1))n++;
  return n;
}

const names:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0',copy:'©',middot:'·',hellip:'…',mdash:'—',ndash:'–',laquo:'«',raquo:'»',rarr:'→',larr:'←',times:'×',euro:'€'};
export function entities11(text:string){
  return text.replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,8});/gi,(whole,key:string)=>{
    if(key[0]!=='#')return names[key]??whole;
    const n=/^#x/i.test(key)?parseInt(key.slice(2),16):Number(key.slice(1));
    return n>0&&n<=0x10ffff&&(n<0xd800||n>0xdfff)?String.fromCodePoint(n):whole;
  });
}
/** Texto JSX como lo muestra React: las líneas se recortan y se unen con un espacio. */
export function jsxText11(raw:string){
  const lines=raw.split(/\r?\n/);
  return entities11(lines.map((l,i)=>{
    let s=l.replaceAll('\t',' ');
    if(i)s=s.replace(/^ +/,'');
    if(i<lines.length-1)s=s.replace(/ +$/,'');
    return s;
  }).filter(Boolean).join(' '));
}
const escapes:Record<string,string>={n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v','0':'\0'};
function unescape(text:string){
  return text.replace(/\\(?:u\{([\da-f]{1,6})\}|u([\da-f]{4})|x([\da-f]{2})|\r\n|([\s\S]))/gi,(_,a?:string,b?:string,c?:string,d?:string)=>{
    const hex=a??b??c;
    if(hex)return String.fromCodePoint(Math.min(parseInt(hex,16),0x10ffff));
    return d===undefined||d==='\n'?'':escapes[d]??d;
  });
}
const before=new Set('return typeof case in of delete void do else default await yield new throw instanceof extends as satisfies keyof'.split(' '));
const marks=['>>>=','<<','===','!==','**=','<<=','&&=','||=','??=','...','=>','==','!=','<=','>=','&&','||','??','?.','++','--','+=','-=','*=','/=','%=','|=','&=','^=','**'];
const word=/[\p{L}_$][\p{L}\p{N}_$]*/uy,number=/(?:0[xob][\da-f_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:e[+-]?\d+)?|\d[\d_]*\.)n?/iy,tagName=/[\p{L}_$][\p{L}\p{N}_$.:-]*/uy,attrName=/[\p{L}_$][\p{L}\p{N}_$:.-]*/uy;
function at(pattern:RegExp,source:string,i:number){pattern.lastIndex=i;return pattern.exec(source)?.[0];}

export function readTsx11(source:string):Tsx11{
  const elements:Element11[]=[];
  const fail=(i:number,message:string):never=>{throw new SourceError11(source,Math.min(i,source.length),message);};
  let depth=0;
  function blank(i:number){
    for(;;){
      while(i<source.length&&/\s/.test(source[i]!))i++;
      if(source.startsWith('//',i)){const n=source.indexOf('\n',i);i=n<0?source.length:n;}
      else if(source.startsWith('/*',i)){const n=source.indexOf('*/',i+2);if(n<0)fail(i,'Falta cerrar un comentario.');i=n+2;}
      else return i;
    }
  }
  /** Lee hasta el cierre indicado. Devuelve las piezas y la posición del cierre. */
  function code(i:number,close:string):[Token[],number]{
    if(++depth>400)fail(i,'El archivo anida demasiados niveles.');
    const start=i,items:Token[]=[];
    // Dice si lo anterior ya es un valor. De ello depende que «<» abra una etiqueta y «/» una expresión regular.
    const valued=()=>{
      const t=items.at(-1);
      return !!t&&(t.k==='p'?t.v==='++'||t.v==='--'||t.v==='!'&&valuedAt(items.length-2):t.k!=='id'||!before.has(t.v)||items.at(-2)?.k==='p'&&['.','?.'].includes((items.at(-2) as {v:string}).v));
    };
    const valuedAt=(n:number)=>{const t=items[n];return !!t&&(t.k!=='p'&&(t.k!=='id'||!before.has(t.v)));};
    for(;;){
      i=blank(i);
      if(i>=source.length){
        if(close)fail(start-1,'Falta cerrar «'+({')':'(',']':'[','}':'{'} as Record<string,string>)[close]+'».');
        depth--;return [items,i];
      }
      const c=source[i]!;
      if(c===close){depth--;return [items,i];}
      if(c==='('||c==='['||c==='{'){
        const [inner,end]=code(i+1,{'(':')','[':']','{':'}'}[c]);
        items.push({k:'g',v:c,s:i,e:end+1,items:inner});i=end+1;continue;
      }
      if(c===')'||c===']'||c==='}')fail(i,'Sobra un «'+c+'».');
      if(c==='"'||c==="'"){
        let n=i+1;
        for(;source[n]!==c;n++){
          if(n>=source.length||source[n]==='\n')fail(i,'Falta cerrar una cadena de texto.');
          if(source[n]==='\\')n++;
        }
        items.push({k:'str',s:i,e:n+1,v:unescape(source.slice(i+1,n)),quote:c});i=n+1;continue;
      }
      if(c==='`'){
        const parts:(string|Token[])[]=[];
        let n=i+1,from=n;
        for(;;n++){
          if(n>=source.length)fail(i,'Falta cerrar una plantilla de texto.');
          if(source[n]==='\\'){n++;continue;}
          if(source[n]==='`')break;
          if(source.startsWith('${',n)){
            parts.push(unescape(source.slice(from,n)));
            const [inner,end]=code(n+2,'}');
            parts.push(inner);n=end;from=n+1;
          }
        }
        parts.push(unescape(source.slice(from,n)));
        items.push({k:'tpl',s:i,e:n+1,parts});i=n+1;continue;
      }
      if(c==='/'&&!valued()){
        let n=i+1,set=false;
        for(;;n++){
          const r=source[n];
          if(r===undefined||r==='\n')fail(i,'No se reconoce una expresión regular.');
          if(r==='\\')n++;
          else if(r==='[')set=true;
          else if(r===']')set=false;
          else if(r==='/'&&!set)break;
        }
        n+=1+at(/[a-z]*/y,source,n+1)!.length;
        items.push({k:'re',s:i,e:n,v:source.slice(i,n)});i=n;continue;
      }
      if(c==='<'&&!valued()&&/[\p{L}_$>]/u.test(source[i+1]??'')&&!/^<\s*[\w$]+\s*(?:,|extends\s|=)/.test(source.slice(i,i+90))){
        const count=elements.length;
        try{
          const el=element(i,-1);
          items.push({k:'jsx',s:i,e:el.e,id:el.id});i=el.e;continue;
        }catch(error){
          // «type F = <T>(valor: T) => T» comparte el principio con una etiqueta.
          if(!/^<[A-Z]\w*>\s*\(/.test(source.slice(i,i+90)))throw error;
          elements.length=count;
        }
      }
      const id=at(word,source,i);
      if(id){items.push({k:'id',s:i,e:i+id.length,v:id});i+=id.length;continue;}
      if(/\d/.test(c)||c==='.'&&/\d/.test(source[i+1]??'')){
        const n=at(number,source,i)!;
        items.push({k:'num',s:i,e:i+n.length,v:n});i+=n.length;continue;
      }
      if(!/[-+*/%=<>!&|^~?:;,.@#]/.test(c))fail(i,'No se reconoce «'+c+'».');
      const mark=marks.find(m=>source.startsWith(m,i)&&!(m==='?.'&&/\d/.test(source[i+2]??'')))??c;
      items.push({k:'p',s:i,e:i+mark.length,v:mark});i+=mark.length;
    }
  }
  function element(s:number,parent:number):Element11{
    if(++depth>400)fail(s,'El archivo anida demasiados niveles.');
    let i=s+1;
    const tag=at(tagName,source,i)??'';
    i+=tag.length;
    const el:Element11={id:elements.length,tag,s,e:s,open:[s,s],attrs:[],spread:[],children:[],parent};
    elements.push(el);
    if(elements.length>6000)fail(s,'El archivo supera 6000 etiquetas.');
    for(;;){
      i=blank(i);
      if(source.startsWith('/>',i)){el.e=i+2;el.open=[s,el.e];depth--;return el;}
      if(source[i]==='>'){i++;break;}
      if(source[i]==='{'){
        const [items,end]=code(i+1,'}');
        const dots=items[0];
        if(dots?.k!=='p'||dots.v!=='...')fail(i,'La etiqueta «'+tag+'» tiene un atributo que no se reconoce.');
        el.spread.push(items.slice(1));i=end+1;continue;
      }
      const name=at(attrName,source,i);
      if(!name)fail(i,'La etiqueta «'+(tag||'<>')+'» no está bien cerrada.');
      const attr:Attr11={name:name!,s:i,e:i+name!.length};
      i=blank(attr.e);
      if(source[i]==='='){
        i=blank(i+1);
        const q=source[i]!;
        if(q==='"'||q==="'"){
          const end=source.indexOf(q,i+1);
          if(end<0)fail(i,'Falta cerrar el valor de «'+name+'».');
          attr.value={kind:'text',v:entities11(source.slice(i+1,end)),s:i+1,e:end,quote:q};i=end+1;
        }else if(q==='{'){
          const [items,end]=code(i+1,'}');
          attr.value={kind:'code',items,s:i+1,e:end};i=end+1;
        }else if(q==='<'){
          const inner=element(i,el.id);
          attr.value={kind:'jsx',id:inner.id};i=inner.e;
        }else fail(i,'Falta el valor de «'+name+'».');
        attr.e=i;
      }
      el.attrs.push(attr);
    }
    el.open=[s,i];
    for(;;){
      if(i>=source.length)fail(s,'Falta cerrar la etiqueta «'+(tag||'<>')+'».');
      if(source.startsWith('</',i)){
        const n=blank(i+2),name=at(tagName,source,n)??'',end=blank(n+name.length);
        if(name!==tag)fail(i,'Se esperaba el cierre de «'+(tag||'<>')+'» y aparece «'+(name||'<>')+'».');
        if(source[end]!=='>')fail(i,'La etiqueta de cierre «'+tag+'» está incompleta.');
        el.e=end+1;depth--;return el;
      }
      if(source[i]==='<'){
        const inner=element(i,el.id);
        el.children.push({kind:'jsx',id:inner.id,s:i,e:inner.e});i=inner.e;continue;
      }
      if(source[i]==='{'){
        const [items,end]=code(i+1,'}');
        el.children.push({kind:'code',items,s:i,e:end+1});i=end+1;continue;
      }
      const n=/[<{]/.exec(source.slice(i));
      const end=n?i+n.index:source.length,text=source.slice(i,end),bad=/[}>]/.exec(text);
      if(bad)fail(i+bad.index,'Sobra un «'+bad[0]+'» en el texto.');
      el.children.push({kind:'text',v:jsxText11(text),s:i,e:end});i=end;
    }
  }
  const [items]=code(0,'');
  return {source,items,elements};
}

const starts=new Set('const let var function return if for while do switch export import type interface class try throw async enum declare break continue'.split(' '));
const joins=new Set('in of instanceof as satisfies else catch finally from'.split(' '));
/** Separa instrucciones por punto y coma o por salto de línea, con las reglas de inserción automática más habituales. */
export function statements11(items:Token[],source:string):Token[][]{
  const list:Token[][]=[];
  let now:Token[]=[];
  const end=()=>{if(now.length)list.push(now);now=[];};
  for(const t of items){
    if(t.k==='p'&&t.v===';'){end();continue;}
    const p=now.at(-1);
    if(p){
      const line=source.slice(p.e,t.s).includes('\n'),first=now[0]!;
      // «if (…)» y «else» continúan en la línea siguiente.
      const pending=p.k==='id'&&p.v==='else'||p.k==='g'&&p.v==='('&&now.length===2&&first.k==='id'&&['if','for','while'].includes(first.v);
      const value=!pending&&p.k!=='p'&&!(p.k==='id'&&before.has(p.v)&&p.v!=='return');
      if(t.k==='id'&&!joins.has(t.v)&&value&&(line||p.k==='g'&&p.v==='{'&&starts.has(t.v)))end();
      else if(line&&value&&(t.k==='jsx'||t.k==='num'||t.k==='str')&&!(p.k==='id'&&p.v==='from'))end();
    }
    now.push(t);
  }
  end();
  return list;
}
