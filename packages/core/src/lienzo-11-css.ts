import {SourceError11,type Span} from './lienzo-11-tsx.ts';

// Lector de hojas de estilo. Conserva el rango de cada valor para cambiar solo esos caracteres.
export type Declaration11={name:string;value:string;span:Span};
export type Compound11={tag:string;classes:string[]};
export type Rule11Css={selector:string;start:number;
  /** Posición tras la llave de apertura, donde se añade una propiedad nueva. */
  body:Span;media:string;declarations:Declaration11[];
  /** Partes sencillas del selector, sin combinadores ni estados. */
  simple:Compound11[];
  /** Clases finales de las partes que dependen del contexto o de un estado. */
  depends:Compound11[];root:boolean;nested:boolean};
export type Css11={source:string;rules:Rule11Css[]};

function compound(text:string):Compound11|undefined{
  const m=/^([a-z][a-z\d]*|\*)?((?:\.[\w-]+)*)$/i.exec(text);
  return m&&text?{tag:m[1]==='*'?'':(m[1]??'').toLowerCase(),classes:m[2]!.split('.').filter(Boolean)}:undefined;
}
export function readCss11(source:string):Css11{
  const rules:Rule11Css[]=[];
  const fail=(i:number,message:string):never=>{throw new SourceError11(source,i,message);};
  // Se sustituyen los comentarios por espacios para conservar las posiciones.
  let text=source.replace(/\/\*[\s\S]*?\*\//g,m=>m.replace(/[^\n]/g,' '));
  const open=text.indexOf('/*');
  if(open>=0)fail(open,'Falta cerrar un comentario.');
  const mask=text.split('');
  for(let i=0;i<text.length;i++){
    const q=text[i];
    if(q!=='"'&&q!=="'")continue;
    let n=i+1;
    for(;text[n]!==q;n++){
      if(n>=text.length||text[n]==='\n')fail(i,'Falta cerrar una cadena de texto.');
      mask[n]='_';
      if(text[n]==='\\')mask[++n]='_';
    }
    i=n;
  }
  const plain=mask.join('');
  function block(i:number,media:string,root:boolean,level:number):number{
    if(level>12)fail(i,'La hoja anida demasiados niveles.');
    for(;;){
      while(i<plain.length&&/[\s;]/.test(plain[i]!))i++;
      if(i>=plain.length){if(!root)fail(i,'Falta cerrar «{».');return i;}
      if(plain[i]==='}'){if(root)fail(i,'Sobra un «}».');return i+1;}
      const stop=/[{};]/.exec(plain.slice(i));
      if(!stop||stop[0]==='}')fail(i,'No se reconoce esta regla.');
      const at=i+stop!.index,head=text.slice(i,at).trim();
      if(stop![0]===';'){
        if(head[0]!=='@')fail(i,'No se reconoce esta regla.');
        i=at+1;continue;
      }
      if(/^@(?:media|supports|layer|container)\b/i.test(head)){i=block(at+1,(media?media+' · ':'')+head.replace(/\s+/g,' '),false,level+1);continue;}
      if(head[0]==='@'){i=skip(at);continue;}
      i=rule(i,at,head,media);
    }
  }
  function skip(i:number):number{
    let depth=0;
    for(;i<plain.length;i++){
      if(plain[i]==='{')depth++;
      else if(plain[i]==='}'&&!--depth)return i+1;
    }
    return fail(i,'Falta cerrar «{».');
  }
  function rule(start:number,at:number,head:string,media:string):number{
    const parts=head.split(',').map(s=>s.trim());
    const simple:Compound11[]=[],depends:Compound11[]=[];
    for(const part of parts){
      const own=compound(part);
      if(own)simple.push(own);
      else{const last=compound(part.split(/[\s>+~]+/).at(-1)!.replace(/::?[\w-]+(?:\([^)]*\))?|\[[^\]]*\]|#[\w-]+/g,''));depends.push(last??{tag:'',classes:[]});}
    }
    const made:Rule11Css={selector:head.replace(/\s+/g,' '),start,body:[at+1,at+1],media,declarations:[],simple,depends,root:parts.includes(':root'),nested:false};
    rules.push(made);
    if(rules.length>6000)fail(start,'La hoja supera 6000 reglas.');
    let i=at+1;
    for(;;){
      while(i<plain.length&&/[\s;]/.test(plain[i]!))i++;
      if(i>=plain.length)fail(at,'Falta cerrar «{».');
      if(plain[i]==='}'){made.body=[at+1,i];return i+1;}
      let n=i,paren=0;
      for(;n<plain.length;n++){
        const c=plain[n]!;
        if(c==='(')paren++;else if(c===')')paren--;
        else if(c==='{'||c==='}'||c===';'&&!paren)break;
      }
      if(plain[n]==='{'){made.nested=true;i=skip(n);continue;}
      const colon=plain.indexOf(':',i);
      if(colon<0||colon>=n||!/^(?:--[\w-]+|-?[a-z][a-z-]*)$/i.test(text.slice(i,colon).trim()))fail(i,'No se reconoce esta propiedad.');
      const raw=text.slice(colon+1,n),value=raw.trim(),from=colon+1+raw.indexOf(value);
      const name=text.slice(i,colon).trim();
      made.declarations.push({name:name.slice(0,2)==='--'?name:name.toLowerCase(),value,span:[from,from+value.length]});
      i=n;
    }
  }
  block(0,'',true,0);
  return {source,rules};
}
export const matches11=(c:Compound11,tag:string,classes:readonly string[])=>(!c.tag||c.tag===tag)&&c.classes.every(k=>classes.includes(k))&&(!!c.tag||c.classes.length>0);
export const weight11=(c:Compound11)=>c.classes.length*10+(c.tag?1:0);
