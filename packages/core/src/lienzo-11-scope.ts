import {moduleCss11,resolve11,rules11,type App11,type Piece11} from './lienzo-11-app.ts';
import {lineOf11,type Element11} from './lienzo-11-tsx.ts';
import type {Rule11Css} from './lienzo-11-css.ts';

type Ref={file:string;el:Element11;owner?:string};
type Rule={file:string;rule:Rule11Css};
export type Impact11={components:string[];unknownOwner:boolean};
const key=(file:string,name:string|number)=>file+'#'+name;
const variables=(v:string)=>Array.from(v.matchAll(/var\(\s*(--[\w-]+)(?=\s*[,)])/g),m=>m[1]!);

/** Índice estático de etiquetas y llamadas. No se ejecuta el proyecto al buscar usos en otras pantallas. */
export class Scope11 {
  private app:App11;
  private list:Piece11[];
  private calls=new Map<string,Ref[]>();
  private hidden:Ref[]=[];
  constructor(app:App11,list:Piece11[],files:ReadonlyMap<string,string>){
    this.app=app;this.list=list;
    const visible=new Set(list.map(x=>key(x.file,x.element)));
    for(const m of app.modules.values())for(const el of m.tsx.elements){
      const owner=m.owners.find(o=>o.start<=el.s&&el.e<=o.end)?.name;
      const ref={file:m.file,el,owner};
      if(!visible.has(key(m.file,el.id)))this.hidden.push(ref);
      if(!/^[A-Z]/.test(el.tag))continue;
      // La importación puede usar otro nombre o pasar por una reexportación.
      let file=m.file,name=el.tag;
      const visited=new Set<string>();
      while(!visited.has(key(file,name))){
        visited.add(key(file,name));
        const link=app.modules.get(file)?.imports.get(name);
        if(!link)break;
        const path=resolve11(files,file,link.from);
        const target=path&&app.modules.get(path);
        if(!target)break;
        file=target.file;name=target.exports.get(link.name)??link.name;
        if(name==='default'){
          const fn=target.scope.values.get(name);
          if(fn?.k==='fn')name=fn.name;
        }
      }
      const id=key(file,name),refs=this.calls.get(id)??[];
      refs.push(ref);this.calls.set(id,refs);
    }
  }

  /** Sigue las llamadas externas de un componente y de sus envoltorios. El límite visual no recorta los bloqueos. */
  uses(visible:Piece11[],hidden:Ref[]=[]){
    const components=new Set<string>(),seen=new Set<string>(),pending=new Set<string>(),other=new Map<string,Ref>();
    const outside=new Set<string>();
    let unknownOwner=false;
    for(const p of visible){
      pending.add(key(p.file,p.component));
      for(const step of p.path)seen.add(key(step.file,step.offset));
    }
    const add=(r:Ref,show:boolean)=>{
      if(show)other.set(key(r.file,r.el.s),r);
      if(r.owner){
        components.add(r.owner);
        (show?outside:pending).add(key(r.file,r.owner));
      }else if(show)unknownOwner=true;
    };
    for(const r of hidden)add(r,true);
    for(const id of pending)for(const ref of this.calls.get(id)??[])add(ref,!seen.has(key(ref.file,ref.el.s)));
    // El componente escondido puede estar en otra pantalla bloqueada. No contar dos veces el mismo uso.
    for(const id of outside)for(const {file,owner} of this.calls.get(id)??[]){
      if(owner){components.add(owner);outside.add(key(file,owner));}
    }
    const elsewhere=Array.from(other.values()).slice(0,20).map(({file,el})=>({file,line:lineOf11(this.app.modules.get(file)!.tsx.source,el.s)}));
    return {pieces:visible.map(x=>x.key),elsewhere,impact:{components:[...components],unknownOwner}};
  }

  style(rules:Rule[],names=new Set<string>()){
    const selected=new Set(rules.map(r=>r.rule));
    const inline=(text:string)=>variables(text).some(n=>names.has(n));
    const visible=this.list.filter(x=>rules11(this.app,x).some(m=>selected.has(m.rule))||
      (names.size&&[...x.inline.values()].some(v=>inline(v.value))));
    const hidden=this.hidden.filter(({file,el})=>{
      const text=this.app.modules.get(file)!.tsx.source;
      if(names.size&&el.attrs.some(a=>a.name==='style'&&inline(text.slice(a.s,a.e))))return true;
      const value=el.attrs.find(a=>a.name==='className'||a.name==='class')?.value;
      const words=new Set(value&&value.kind!=='jsx'?text.slice(value.s,value.e).match(/[\w-]+/g):[]);
      return rules.some(r=>[...r.rule.simple,...r.rule.depends].some(c=>
        (!c.tag||c.tag===el.tag)&&(!!c.tag||c.classes.length>0)&&c.classes.every(k=>words.has(k))&&
        (!moduleCss11(r.file)||value?.kind==='code')));
    });
    return this.uses(visible,hidden);
  }

  /** Una variable puede alimentar muchas reglas y otras variables, aunque solo se vea una de ellas. */
  variable(name:string){
    const references=new Map<string,{row:Rule;property:string}[]>();
    for(const [file,css] of this.app.sheets)for(const rule of css.rules)for(const d of rule.declarations){
      for(const n of variables(d.value)){
        const refs=references.get(n)??[];
        refs.push({row:{file,rule},property:d.name});references.set(n,refs);
      }
    }
    const names=new Set([name]),rules:Rule[]=[];
    for(const n of names)for(const ref of references.get(n)??[]){
      if(ref.property.startsWith('--'))names.add(ref.property);
      else rules.push(ref.row);
    }
    return this.style(rules,names);
  }
}
