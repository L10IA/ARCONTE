import {
  applyLienzo11Copy, previewLienzo11, type Lienzo11Permit, type Lienzo11Property,
  type Lienzo11Result, type Lienzo11Source,
} from './lienzo-11-review.ts';

// The owner constructs this object. No renderer message may supply a source, policy, or approval.
export type Lienzo11Authority = {
  source: Lienzo11Source;
  permit: Omit<Lienzo11Permit,'measure'>;
  protectedProperties: readonly Lienzo11Property[];
  views: readonly {name:string; measure:Lienzo11Permit['measure']}[];
  // Checked after asynchronous work too. Invalidated on document, selection or permission change.
  current: ()=>boolean;
};
type SessionResult = Extract<Lienzo11Result,{ok:false}> |
  (Omit<Extract<Lienzo11Result,{ok:true}>,'digest'> & {digests:string[]});
const invalid = (message:string):SessionResult=>({ok:false,code:'permission',message});

// C1.1. The only output is a reviewed copy. No generic patch, batch or file-writing method.
export function createLienzo11Session(authority:Lienzo11Authority) {
  async function run(proposal:unknown, decision?:readonly string[]):Promise<SessionResult>{
    const stale=()=>invalid('El permiso cambió o caducó. Selecciona la pieza y revisa de nuevo.');
    try {
      const {current,permit,views,protectedProperties}=authority;
      if(!current()||!views.length||new Set(views.map(v=>v.name)).size!==views.length)return stale();
      const policy=()=>JSON.stringify([authority.permit,authority.protectedProperties,authority.views.map(v=>v.name)]);
      const initial=policy();
      const allowed=permit.allowed.filter(k=>!protectedProperties.includes(k));
      const digests:string[]=[];
      const approval=decision&&[...decision];
      if(approval&&approval.length!==views.length)return stale();
      let final:Extract<Lienzo11Result,{ok:true}>|undefined;
      // Each validator snapshots plain data synchronously, before yielding for its digest.
      const verify=(view:typeof views[number],index:number)=>approval
        ? applyLienzo11Copy(authority.source,{...permit,allowed,measure:view.measure},proposal,
            {approve:true,digest:approval[index]!})
        : previewLienzo11(authority.source,{...permit,allowed,measure:view.measure},proposal);
      const checks=views.map(verify);
      const results=await Promise.all(checks);
      if(!authority.current()||policy()!==initial)return stale();
      for(const [i,value] of results.entries()){
        if(!value.ok)return {...value,message:views[i]!.name+' · '+value.message};
        digests.push(value.digest);
        final=value;
      }
      if(!final)return stale();
      return {ok:true,origin:final.origin,copy:final.copy,digests};
    }catch{return stale();}
  }
  return Object.freeze({
    preview:(proposal:unknown)=>run(proposal),
    approveCopy:(proposal:unknown,digests:readonly string[])=>Array.isArray(digests)
      ?run(proposal,digests):Promise.resolve(invalid('Hace falta aprobar todas las vistas.')),
  });
}
