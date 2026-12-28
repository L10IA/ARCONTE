import {hardLinks11} from '../fixtures/lienzo-11/hard-links.ts';
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {brumaWork,writeUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {Recovery11,reserve11} from '../../packages/core/src/lienzo-11-recovery.ts';
import {ProjectStore11} from '../../packages/core/src/lienzo-11-project.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
const base=brumaWork({prototype:source.template,groups:{},locks:[]},source);
const page=base.doc.start;
const design=(name:string)=>writeUnited({...base,doc:{...base.doc,name}},source);
function setup(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'lienzo-11-restore-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  // Reversible stand-in for the host cipher. Electron tests use native safeStorage.
  const cipher={isAvailable:()=>true,encrypt:(s:string)=>Buffer.from(s).reverse(),decrypt:(b:Buffer)=>Buffer.from(b).reverse().toString()};
  const drafts=new Recovery11(root,source,cipher);
  const file=join(root,'lienzo-11.recovery.sqlite');
  return {root,file,cipher,drafts};
}
test('LIENZO 1.1 · dos últimas copias, reapertura y descarte sin recuperar datos ajenos',t=>{
  const {root,drafts,cipher,file}=setup(t);
  assert.equal(drafts.read(),null);
  for(const name of ['Primera','Segunda','Última versión'])drafts.write(design(name),page);
  const reopened=new Recovery11(root,source,cipher);
  assert.equal(reopened.read()?.raw,design('Última versión'));
  assert.equal(reopened.read()?.page,page);
  assert(!readFileSync(file).includes('Última versión'));
  const db=new DatabaseSync(file);
  try{
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drafts').get()?.n,2);
    db.prepare('UPDATE drafts SET data=? WHERE seq=3').run(Buffer.from('truncado'));
    const restored=reopened.read();
    assert(restored?.fallback);
    assert.equal(restored.raw,design('Segunda'));
    reopened.write(design('Corrección'),page);
    db.prepare('UPDATE drafts SET data=? WHERE seq=4').run(Buffer.from('otro fallo'));
    assert.equal(reopened.read()?.raw,design('Segunda'));
    db.exec('UPDATE drafts SET seq=seq+4');
    assert.throws(()=>reopened.write(design('No sustituir'),page),/verificar/);
    assert.throws(()=>reopened.read(),/verificar/);
  }finally{db.close();}
  reopened.clear();
  assert.equal(drafts.read(),null);
});
test('LIENZO 1.1 · sin cifrado o con copia inválida, no se pisa el último trabajo verificado',t=>{
  const {drafts,cipher}=setup(t);
  const a=design('Comprobada');
  drafts.write(a,page);
  assert.throws(()=>drafts.write(a,'otra'));
  assert.throws(()=>drafts.write(JSON.stringify({...JSON.parse(a),sessionId:'no guardar'}),page));
  cipher.isAvailable=()=>false;
  assert.throws(()=>drafts.write(a,page));
  assert.throws(()=>drafts.read());
  cipher.isAvailable=()=>true;
  cipher.encrypt=()=>Buffer.from('no se puede descifrar');
  assert.throws(()=>drafts.write(design('Error de escritura'),page));
  assert.equal(drafts.read()?.raw,a);
});
test('LIENZO 1.1 · el cierre inesperado libera la reserva y revierte una transacción incompleta',t=>{
  const {drafts,file,root}=setup(t);
  drafts.write(design('Confirmada'),page);
  const release=reserve11(root);
  assert.throws(()=>reserve11(root,true),/reservar/);
  release();
  const crash=spawnSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    import {reserve11} from ${JSON.stringify(new URL('../../packages/core/src/lienzo-11-recovery.ts',import.meta.url).href)};
    const lock=reserve11(process.argv[1]);
    const db=new DatabaseSync(process.argv[2]);
    db.exec('BEGIN IMMEDIATE; DELETE FROM drafts');
    process.exit(53);
  `,root,file],{windowsHide:true,timeout:15000});
  assert.equal(crash.status,53,crash.stderr.toString());
  reserve11(root)();
  assert.equal(drafts.read()?.raw,design('Confirmada'));
});
test('LIENZO 1.1 · solo el dueño del perfil retira un bloqueo antiguo y nunca borra su contenido',async t=>{
  const {root}=setup(t);
  const owner=new ProjectStore11(root,source,true);
  const lock=join(root,'artifacts','lienzo-11.lock');
  const id=randomUUID(),a=design('Recuperada');
  mkdirSync(lock);
  await assert.rejects(new ProjectStore11(root,source).save(id,a),/reservar/);
  const saved=await owner.save(id,a);
  assert.equal(existsSync(lock),false);
  mkdirSync(lock);
  writeFileSync(join(lock,'otro'),'intacto');
  await assert.rejects(owner.save(id,a),/reservar/);
  assert.equal(readFileSync(join(lock,'otro'),'utf8'),'intacto');
  assert.equal((await owner.open(id,saved.documentId,1)).raw,a);
});
test('LIENZO 1.1 · no se sustituye un archivo enlazado a otro destino',t=>{
  if(!hardLinks11(t))return;
  const {root,drafts,file}=setup(t);
  const other=join(root,'otro');
  writeFileSync(other,'original');
  linkSync(other,file);
  assert.throws(()=>drafts.write(design('Edición'),page));
  assert.throws(()=>drafts.clear());
  assert.equal(readFileSync(other,'utf8'),'original');
});
