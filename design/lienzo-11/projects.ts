import {existsSync,lstatSync,mkdirSync,mkdtempSync,copyFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AcpWorkspaceStore,assertPlainDirectory,readAcpWorkspaceSources} from '../../packages/storage/src/acp-workspace-store.ts';
import type {StoreSecretCipher} from '../../packages/storage/src/store-security.ts';
import {assertCompatibleOrganizationDatabase} from '../../packages/storage/src/organization-store.ts';
import {AcpWorkspaceService} from '../../packages/core/src/acp-workspace-service.ts';
import {ProjectStore11,type Base11} from '../../packages/core/src/lienzo-11-project.ts';
import type {StudioSource} from '../../packages/core/src/lienzo-11-document.ts';
import type {Project11} from '../../packages/core/src/lienzo-11-direct.ts';

// SQLite may create auxiliary files even on read. Inspect a private, stable copy.
// The original catalog is never opened as a writable store or migrated.
function organization(desktop:string,root:string,entries:Map<string,Project11>){
  const source=join(desktop,'organization.sqlite');
  if(!existsSync(source))return;
  function stamp(file:string){
    const st=lstatSync(file,{throwIfNoEntry:false,bigint:true});
    if(!st)return null;
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>134217728n)throw Error('Catálogo incompatible.');
    return [st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
  }
  const files=['','-wal','-journal'];
  const stamps=files.map(s=>stamp(source+s));
  if(stamps[2])throw Error('Catálogo ocupado.');
  const temp=mkdtempSync(join(root,'catalogo-'));
  const target=join(temp,'catalog.sqlite');
  try{
    for(const [i,s] of files.entries())if(stamps[i])copyFileSync(source+s,target+s);
    if(files.some((s,i)=>stamp(source+s)!==stamps[i]))throw Error('El catálogo cambió.');
    const db=new DatabaseSync(target);
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
      assertCompatibleOrganizationDatabase(db);
      for(const row of db.prepare("SELECT id,name,archivedAt,sourceProvider,nativeId FROM entities WHERE kind='project'").all()){
        const id=row.sourceProvider==='acp-v1'?row.nativeId:row.id;
        if(typeof id!=='string'||typeof row.name!=='string')throw Error('Proyecto inválido.');
        if(row.archivedAt)entries.delete(id);
        else entries.set(id,{id,name:row.name,kind:'arconte'});
      }
    }finally{db.close();}
  }finally{
    for(const s of [...files,'-shm'])if(existsSync(target+s))unlinkSync(target+s);
    rmdirSync(temp);
  }
}

export function projectBridge11(root:string,desktop:string,source:StudioSource,cipher?:StoreSecretCipher,exclusiveDesktop=false){
  assertPlainDirectory(root);
  const workspace=new AcpWorkspaceStore(root,{cipher});
  const native=new AcpWorkspaceService(workspace,()=>'',()=>{throw Error('Sin ejecución de tareas.');},async()=>{throw Error('Sin ejecución de tareas.');});
  const versions=new ProjectStore11(root,source,exclusiveDesktop);
  const local=()=>workspace.state.projects.filter(p=>!p.removedAt).map(({id,name}):Project11=>({id,name,kind:'local'}));
  function external(){
    const entries=new Map<string,Project11>();
    if(existsSync(desktop)){
      assertPlainDirectory(desktop);
      const acp=readAcpWorkspaceSources(desktop,{cipher});
      for(const {id,name} of acp.projects)entries.set(id,{id,name,kind:'arconte'});
      organization(desktop,root,entries);
    }
    return [...entries.values()];
  }
  const authorized=new Map<string,Project11>();
  function check(id:string){
    const project=authorized.get(id);
    const available=project?.kind==='arconte'?external():local();
    if(!project||!available.some(p=>p.id===id&&p.name===project.name))throw Error('El proyecto cambió. Actualiza los destinos.');
  }
  return {
    projects(includeDesktop:boolean){
      if(typeof includeDesktop!=='boolean')throw Error('Destino incorrecto.');
      const projects=local();
      if(includeDesktop)projects.push(...external());
      if(new Set(projects.map(p=>p.id)).size!==projects.length)throw Error('Hay proyectos con la misma identidad.');
      authorized.clear();
      for(const project of projects)authorized.set(project.id,project);
      return projects;
    },
    create(name:string):Project11{
      if(typeof name!=='string'||!name.trim()||name.length>100||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)||
        local().some(p=>p.name.toLowerCase()===name.trim().toLowerCase()))throw Error('Elige otro nombre para este proyecto.');
      const parent=join(root,'proyectos');
      if(!existsSync(parent))mkdirSync(parent);
      assertPlainDirectory(parent);
      const folder=mkdtempSync(join(parent,'proyecto-'));
      try{
        const p=native.createProject(name,folder);
        const entry:Project11={id:p.id,name:p.name,kind:'local'};
        authorized.set(entry.id,entry);
        return entry;
      }catch(err){rmdirSync(folder);throw err;}
    },
    versions(id:string){check(id);return versions.list(id);},
    save(id:string,raw:string,base?:Base11){
      check(id);
      if(typeof raw!=='string'||raw.length>16777216)throw Error('El editable es demasiado grande.');
      return versions.save(id,raw,base);
    },
    open(id:string,doc:string,revision:number){check(id);return versions.open(id,doc,revision);}
  };
}
