import {createHash} from 'node:crypto';
import {lstatSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {StoreSecretCipher} from '../../storage/src/store-security.ts';
import {assertNoSymlinkSegments} from './security-primitives.ts';
import {parseUnited,type StudioSource} from './lienzo-11-document.ts';

export type Draft11={raw:string;page:string;time:number;fallback:boolean};
const digest=(data:string)=>createHash('sha256').update(data).digest('hex');
const unavailable='No se pudo proteger la copia local. Guarda el editable antes de salir.';
const damaged='No se pudo verificar la recuperación. Se conservan los datos para revisión.';
const busy='No se pudo reservar el registro de LIENZO. Comprueba que no haya otro guardado en curso.';
export function database11(root:string,name:string){
  assertNoSymlinkSegments(root);
  const file=join(root,name);
  for(const suffix of ['','-journal','-wal','-shm']){
    const s=lstatSync(file+suffix,{throwIfNoEntry:false});
    if(s&&(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>96*1024*1024))throw Error(unavailable);
  }
  const db=new DatabaseSync(file);
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; PRAGMA synchronous=FULL;');
    return db;
  }catch(error){db.close();throw error;}
}

// This database holds only an OS file lock. Closing the handle, even on a
// process crash, releases it. The artifact registry remains the commit point.
export function reserve11(root:string,exclusiveDesktop=false){
  let db:DatabaseSync|undefined;
  try{
    db=database11(root,'lienzo-11.guard.sqlite');
    db.exec('BEGIN IMMEDIATE');
    const legacy=join(root,'lienzo-11.lock');
    const old=lstatSync(legacy,{throwIfNoEntry:false});
    if(old){
      // Only the owner of Electron's per-profile single-instance lock can
      // retire the old empty sentinel. Never follow a link or remove contents.
      if(!exclusiveDesktop||!old.isDirectory()||old.isSymbolicLink())throw Error(busy);
      assertNoSymlinkSegments(legacy);
      rmdirSync(legacy);
    }
    return ()=>db!.close();
  }catch{db?.close();throw Error(busy);}
}

type Stored={seq:number;data:Uint8Array};
const cap=40*1024*1024;
export class Recovery11{
  private root:string;
  private source:StudioSource;
  private cipher:StoreSecretCipher;
  constructor(root:string,source:StudioSource,cipher:StoreSecretCipher){
    this.root=root;this.source=source;this.cipher=cipher;
  }
  private transaction<T>(action:(db:DatabaseSync)=>T):T{
    const db=database11(this.root,'lienzo-11.recovery.sqlite');
    try{
      db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS drafts(seq INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT;');
      const value=action(db);
      db.exec('COMMIT');
      return value;
    }finally{db.close();}
  }
  private decode(row:Stored){
    if(!Number.isSafeInteger(row.seq)||row.seq<1||!(row.data instanceof Uint8Array)||row.data.length>cap)throw Error(damaged);
    const {raw,page,time,seq,hash,format}=JSON.parse(this.cipher.decrypt(Buffer.from(row.data)));
    if(format!=='draft11'||row.seq!==seq||typeof raw!=='string'||typeof page!=='string'||
      !Number.isSafeInteger(time)||time<=0||hash!==digest(raw))throw Error(damaged);
    const {doc}=parseUnited(raw,this.source);
    if(!doc.pages.some(p=>p.id===page))throw Error(damaged);
    return {raw:raw as string,page:page as string,time:time as number};
  }
  private latest(db:DatabaseSync){
    const rows=db.prepare('SELECT seq,CASE WHEN length(data)<=? THEN data END AS data FROM drafts ORDER BY seq DESC LIMIT 2').all(cap);
    if(!rows.length)return null;
    if(!this.cipher.isAvailable())throw Error(unavailable);
    for(const [i,row] of rows.entries()){
      try{return {seq:row.seq as number,draft:{...this.decode(row as Stored),fallback:i>0}};}
      catch{/* Try the previous complete snapshot. */}
    }
    throw Error(damaged);
  }
  read():Draft11|null{
    return this.transaction(db=>this.latest(db)?.draft??null);
  }
  write(raw:string,page:string){
    if(!this.cipher.isAvailable())throw Error(unavailable);
    if(typeof raw!=='string'||typeof page!=='string'||!raw.isWellFormed())throw Error(damaged);
    const work=parseUnited(raw,this.source);
    if(JSON.parse(raw).schema!=='lienzo/1.1'||!work.doc.pages.some(p=>p.id===page))throw Error(damaged);
    return this.transaction(db=>{
      const previous=this.latest(db);
      const row=db.prepare('SELECT MAX(seq) AS n FROM drafts').get();
      const seq=Number(row?.n??0)+1,time=Date.now();
      const data=this.cipher.encrypt(JSON.stringify({format:'draft11',seq,time,hash:digest(raw),page,raw}));
      if(!Buffer.isBuffer(data)||!data.length||data.length>cap)throw Error(unavailable);
      db.prepare('INSERT INTO drafts(seq,data) VALUES(?,?)').run(seq,data);
      const saved=this.decode(db.prepare('SELECT seq,data FROM drafts WHERE seq=?').get(seq) as Stored);
      if(saved.raw!==raw||saved.page!==page)throw Error(damaged);
      // After fallback, the previous valid record may not be seq - 1.
      db.prepare('DELETE FROM drafts WHERE seq NOT IN (?,?)').run(seq,previous?.seq??seq);
      return time;
    });
  }
  clear(){
    this.transaction(db=>{db.exec('DELETE FROM drafts');});
  }
}
