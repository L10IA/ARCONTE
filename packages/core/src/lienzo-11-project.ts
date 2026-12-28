import {createHash,randomUUID} from 'node:crypto';
import {reserve11} from './lienzo-11-recovery.ts';
import type {ArtifactRecord} from '../../contracts/src/artifact.ts';
import {ArtifactRegistryService} from './artifact-registry-service.ts';
import {parseUnited,type StudioSource} from './lienzo-11-document.ts';

export type Version11={
  projectId:string;documentId:string;revision:number;name:string;sha256:string;createdAt:string;pages:number;
};
export type Base11=Pick<Version11,'documentId'|'revision'>&{copy?:true};
type Row={artifactId:string;version:Version11;previous:string|null};
const tag='lienzo/1.1';
const invalid='El registro de versiones de LIENZO está incompleto o cambió.';
const digest=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const uuid=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const validRevision=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
function check(ok:unknown,message=invalid):asserts ok {if(!ok)throw Error(message);}
function project(id:string){
  check(typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(id)&&!id.includes('..')&&!(id in Object.prototype),
    'Selecciona un proyecto válido de ARCONTE.');
}
function fingerprint(v:Omit<Version11,'createdAt'>,previous:string|null){
  return digest(JSON.stringify([tag,v.projectId,v.documentId,v.revision,v.name,v.pages,v.sha256,previous]));
}
function row(a:ArtifactRecord,projectId:string):Row{
  const m=a.metadata;
  check(a.projectId===projectId&&a.kind==='document'&&a.mimeType==='application/json'&&a.sourceTag===tag&&m);
  const {documentId,revision,name,pages,previous}=m;
  check(uuid(documentId)&&validRevision(revision)&&typeof name==='string'&&name.trim()&&name.length<=120&&
    name.isWellFormed()&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)&&
    validRevision(pages)&&pages<=32&&(previous===null||typeof previous==='string'&&/^[a-f0-9]{64}$/.test(previous)));
  const version={projectId,documentId,revision,name,pages,sha256:a.sha256,createdAt:a.createdAt};
  check(m.fingerprint===fingerprint(version,previous));
  return {version,artifactId:a.id,previous};
}

// All windows share one main process. Serialize saves, including those from
// different store instances, then hold a crash-safe OS lock against other hosts.
let writes:Promise<void>=Promise.resolve();
function enqueue<T>(task:()=>Promise<T>):Promise<T>{
  const result=writes.then(task);
  writes=result.then(()=>{},()=>{});
  return result;
}

// The main process owns the dedicated 1.1 root and checks project membership.
// No path or artifact id comes from the renderer. The native atomic registry
// is the only commit point for a version, including its parent and content hash.
export class ProjectStore11{
  private readonly registry:ArtifactRegistryService;
  private readonly source:StudioSource;

  private readonly exclusiveDesktop:boolean;
  constructor(root:string,source:StudioSource,exclusiveDesktop=false){
    this.exclusiveDesktop=exclusiveDesktop;
    this.registry=new ArtifactRegistryService(root,{maxArtifactBytes:16*1024*1024});
    this.source=source;
  }
  private async rows(projectId:string){
    project(projectId);
    const rows=(await this.registry.listArtifacts({projectId}))
      .filter(a=>a.sourceTag===tag).map(a=>row(a,projectId))
      .sort((a,b)=>a.version.revision-b.version.revision);
    const latest=new Map<string,Version11>();
    for(const {version,previous} of rows){
      const parent=latest.get(version.documentId);
      check(version.revision===(parent?.revision??0)+1&&previous===(parent?.sha256??null));
      latest.set(version.documentId,version);
    }
    return rows.reverse();
  }
  async list(projectId:string):Promise<Version11[]>{
    return (await this.rows(projectId)).map(r=>r.version).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.revision-a.revision);
  }
  private async read({artifactId,version}:Row){
    const bytes=await this.registry.readArtifactBytes(artifactId);
    check(digest(bytes)===version.sha256);
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const {doc}=parseUnited(raw,this.source);
    check(doc.name===version.name&&doc.pages.length===version.pages);
    return {raw,version};
  }
  async open(projectId:string,documentId:string,revision:number):Promise<{raw:string;version:Version11}>{
    check(uuid(documentId)&&validRevision(revision),'Elige una versión válida.');
    const found=(await this.rows(projectId)).find(r=>r.version.documentId===documentId&&r.version.revision===revision);
    check(found,'Esta versión no pertenece al proyecto seleccionado.');
    return this.read(found);
  }
  async save(projectId:string,raw:string,base?:Base11):Promise<Version11>{
    project(projectId);
    if(base!==undefined)check(base&&uuid(base.documentId)&&validRevision(base.revision)&&(base.copy===undefined||base.copy===true),'Elige la versión de partida.');
    const documentId=base&&!base.copy?base.documentId:randomUUID(),revision=base?.copy?undefined:base?.revision;
    check(typeof raw==='string'&&raw.isWellFormed(),'El documento contiene caracteres no válidos.');
    const {doc}=parseUnited(raw,this.source);
    check(JSON.parse(raw).schema===tag,'Abre el archivo en LIENZO 1.1 y guarda el editable actualizado.');
    const sha256=digest(raw);
    return enqueue(async()=>{
      const release=reserve11(this.registry.artifactsRoot,this.exclusiveDesktop);
      try{
        const rows=await this.rows(projectId);
        const latest=rows.find(r=>r.version.documentId===documentId);
        if(revision!==undefined){
          check(latest,'Esta versión no pertenece al proyecto seleccionado.');
          const head=latest.version;
          const retry=revision+1===head.revision&&head.sha256===sha256;
          check(revision===head.revision||retry,'El documento cambió. Abre la versión más reciente o añade una copia.');
          await this.read(latest);
          if(head.sha256===sha256)return head;
        }else if(base?.copy){
          const source=rows.find(r=>r.version.documentId===base.documentId&&r.version.revision===base.revision);
          check(source,'Esta versión no pertenece al proyecto seleccionado.');
          await this.read(source);
        }else{
          // Retry a new attachment only against a current version. Historical
          // content must never send the user back into a conflict.
          const seen=new Set<string>();
          const copy=rows.find(({version})=>{
            if(seen.has(version.documentId))return false;
            seen.add(version.documentId);
            return version.sha256===sha256;
          });
          if(copy)return (await this.read(copy)).version;
        }
        const previous=latest?.version.sha256??null;
        const meta={documentId,revision:(revision??0)+1,name:doc.name,pages:doc.pages.length,previous};
        const fingerprintValue=fingerprint({...meta,projectId,sha256},previous);
        const {artifact}=await this.registry.storeFromBytes({
          bytes:Buffer.from(raw),kind:'document',mimeType:'application/json',projectId,sourceTag:tag,
          originalName:'LIENZO-'+documentId+'-v'+meta.revision+'.lienzo.json',
          metadata:{...meta,fingerprint:fingerprintValue}
        });
        check(artifact.sha256===sha256);
        return (await this.read(row(artifact,projectId))).version;
      }finally{release();}
    });
  }
}
