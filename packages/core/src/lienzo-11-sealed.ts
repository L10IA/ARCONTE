import {createHash} from 'node:crypto';
import type {StoreSecretCipher} from '../../storage/src/store-security.ts';
import {database11} from './lienzo-11-recovery.ts';

const cap=8*1024*1024;
const digest=(data:string)=>createHash('sha256').update(data).digest('hex');
export type Sealed<T>={revision:number;value:T};

/**
 * Registro cifrado de un proyecto con control de revisión. Conserva las dos últimas copias: si la más
 * reciente no supera la comprobación se usa la anterior. Cada proyecto tiene su propia carpeta.
 */
export class Sealed11<T>{
  private root:string;
  private name:string;
  private cipher:StoreSecretCipher;
  private parse:(value:unknown)=>T;
  private blank:()=>T;
  constructor(root:string,name:string,cipher:StoreSecretCipher,parse:(value:unknown)=>T,blank:()=>T){
    this.root=root;this.name=name;this.cipher=cipher;this.parse=parse;this.blank=blank;
  }
  private transaction<R>(action:(latest:Sealed<T>,insert:(revision:number,value:T)=>Sealed<T>)=>R):R{
    const db=database11(this.root,'lienzo-11.'+this.name+'.sqlite');
    try{
      db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS copies(seq INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT;');
      const rows=db.prepare('SELECT seq,CASE WHEN length(data)<=? THEN data END AS data FROM copies ORDER BY seq DESC LIMIT 2').all(cap);
      if(!this.cipher.isAvailable())throw Error('No se pudo abrir el registro cifrado de este proyecto.');
      let latest:Sealed<T>|undefined;
      for(const row of rows){
        try{
          const body=JSON.parse(this.cipher.decrypt(Buffer.from(row.data as Uint8Array)));
          if(body.name!==this.name||body.seq!==row.seq||body.hash!==digest(body.raw))continue;
          latest={revision:body.seq,value:this.parse(JSON.parse(body.raw))};break;
        }catch{/* Se intenta la copia anterior. */}
      }
      if(!latest&&rows.length)throw Error('No se pudo comprobar el registro de este proyecto. Se conserva para revisión.');
      const highest=Number(rows[0]?.seq??0);
      const result=action(latest??{revision:0,value:this.blank()},(revision,value)=>{
        const raw=JSON.stringify(value),seq=highest+1;
        const body=JSON.stringify({name:this.name,seq,hash:digest(raw),raw});
        const data=this.cipher.encrypt(body);
        if(!data.length||data.length>cap)throw Error('El registro de este proyecto alcanzó su tamaño máximo. Borra lo que ya no necesites.');
        if(this.cipher.decrypt(data)!==body)throw Error('No se pudo comprobar el registro de este proyecto. Se conserva para revisión.');
        db.prepare('INSERT INTO copies(seq,data) VALUES(?,?)').run(seq,data);
        db.prepare('DELETE FROM copies WHERE seq NOT IN (?,?)').run(seq,revision||seq);
        return {revision:seq,value};
      });
      db.exec('COMMIT');
      return result;
    }finally{db.close();}
  }
  read():Sealed<T>{return this.transaction(latest=>latest);}
  /** `expected` es la revisión que la persona tenía a la vista. */
  write(value:unknown,expected:number):Sealed<T>{
    const next=this.parse(value);
    return this.transaction((latest,insert)=>{
      if(latest.revision!==expected)throw Error('El registro cambió mientras lo editabas. Vuelve a abrirlo.');
      return insert(latest.revision,next);
    });
  }
  /** Cambio hecho por el propio servicio a partir de la última copia. */
  update(change:(value:T)=>T):Sealed<T>{
    // El acuse procede de la propia transacción. Una lectura fallida tras COMMIT
    // no debe provocar una reversión de archivos cuyo historial ya se confirmó.
    return this.transaction((latest,insert)=>insert(latest.revision,this.parse(change(structuredClone(latest.value)))));
  }
  /** Olvida también la copia anterior. */
  erase(){
    const db=database11(this.root,'lienzo-11.'+this.name+'.sqlite');
    try{db.exec('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS copies(seq INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT; DELETE FROM copies;');}
    finally{db.close();}
  }
}
