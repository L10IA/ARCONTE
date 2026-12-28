import {hardLinks11} from '../fixtures/lienzo-11/hard-links.ts';
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,rmdirSync,writeFileSync} from 'node:fs';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {ArtifactRegistryService} from '../../packages/core/src/artifact-registry-service.ts';
import {ProjectStore11} from '../../packages/core/src/lienzo-11-project.ts';
import {brumaWork,writeUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {proposeDrawing,visitExample} from '../../packages/core/src/lienzo-11-drawing.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'lienzo-11-project-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const registry=new ArtifactRegistryService(root);
  const work=brumaWork({prototype:source.template,groups:{},locks:[]},source);
  const {next,paths}=proposeDrawing(work.doc,work.doc.start,visitExample(),true);
  const raw=(name:string)=>writeUnited({doc:{...next,name},meta:{...work.meta,paths}},source);
  return {root,registry,store:new ProjectStore11(root,source),raw,id:randomUUID()};
}

test('LIENZO 1.1 · las versiones se conservan en el registro nativo y el editable se relee con su huella',async t=>{
  const {root,registry,store,id,raw}=fixture(t);
  const original=raw('Tres días'),updated=raw('Cuatro días');
  const first=await store.save(id,original);
  assert.equal(first.projectId,id);
  assert.equal(first.revision,1);
  assert.equal(first.pages,4);
  assert.equal(first.sha256,createHash('sha256').update(original).digest('hex'));
  const second=await store.save(id,updated,first);
  assert.equal(second.revision,2);
  assert.equal(second.documentId,first.documentId);
  const reopened=new ProjectStore11(root,source);
  assert.deepEqual(await reopened.list(id),[second,first]);
  assert.deepEqual(await reopened.open(id,first.documentId,1),{version:first,raw:original});
  assert.deepEqual(await reopened.open(id,first.documentId,2),{version:second,raw:updated});
  const records=await registry.listArtifacts({projectId:id,kind:'document'});
  assert.equal(records.length,2);
  assert.equal(records[0]!.sourceTag,'lienzo/1.1');
  for(const artifact of records)assert((await registry.verifyArtifact(artifact.id)).valid);
});

test('LIENZO 1.1 · la misma copia en otro proyecto no comparte la identidad ni los permisos',async t=>{
  const {registry,store,id,raw}=fixture(t);
  const other=randomUUID(),original=raw('Invitación');
  const first=await store.save(id,original);
  assert.deepEqual(await store.list(other),[]);
  await assert.rejects(store.open(other,first.documentId,1),/no pertenece/);
  await assert.rejects(store.save(other,original,first),/no pertenece/);
  const copy=await store.save(other,original);
  assert.equal(copy.revision,1);
  assert.notEqual(copy.documentId,first.documentId);
  await store.save(other,raw('Oferta'),copy);
  assert.deepEqual(await store.list(id),[first]);
  const snapshot=await registry.getSnapshot();
  assert.equal(snapshot.totalRecords,3);
  assert.equal(snapshot.uniqueBlobs,2);
  await registry.storeFromBytes({projectId:id,kind:'document',bytes:Buffer.from(original),originalName:'externo.json'});
  assert.deepEqual(await store.list(id),[first]);
});

test('LIENZO 1.1 · doble clic y reintentos son idempotentes, las dos escrituras concurrentes no se pisan',async t=>{
  const {root,store,id,raw}=fixture(t);
  const other=new ProjectStore11(root,source);
  const a=raw('Inicial'),b=raw('B'),c=raw('C');
  const [one,doubled]=await Promise.all([store.save(id,a),other.save(id,a)]);
  assert.deepEqual(one,doubled);
  const results=await Promise.allSettled([store.save(id,b,one),other.save(id,c,one)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected').length,1);
  const [current]=await store.list(id);
  assert.equal(current?.revision,2);
  const latest=await store.open(id,one.documentId,2);
  assert.deepEqual(await store.save(id,latest.raw,one),current);
  assert.deepEqual(await store.save(id,latest.raw,current),current);
  await assert.rejects(store.save(id,a,one),/cambió/);
  assert.equal((await store.list(id)).length,2);
  const restored=await store.save(id,a,current);
  assert.equal(restored.revision,3);
  assert.deepEqual((await store.open(id,one.documentId,2)).version,current);
});

test('LIENZO 1.1 · una versión antigua permite crear una rama editable sin modificar el original',async t=>{
  const {store,id,raw}=fixture(t);
  const a=raw('A'),b=raw('B'),c=raw('C');
  const first=await store.save(id,a);
  const head=await store.save(id,b,first);
  const copy=await store.save(id,a,{...first,copy:true});
  assert.equal(copy.revision,1);
  assert.notEqual(copy.documentId,first.documentId);
  assert.deepEqual(await store.save(id,a),copy);
  const next=await store.save(id,c,copy);
  assert.equal(next.documentId,copy.documentId);
  assert.equal(next.revision,2);
  assert.equal((await store.open(id,first.documentId,head.revision)).raw,b);
  const fresh=await store.save(id,a);
  assert.notEqual(fresh.documentId,first.documentId);
  assert.notEqual(fresh.documentId,copy.documentId);
  await assert.rejects(store.save(randomUUID(),a,{...first,copy:true}),/no pertenece/);
});

test('LIENZO 1.1 · se rechazan rutas, revisiones falsas, JSON dañado y un guardado ya en curso',async t=>{
  const {root,registry,store,id,raw}=fixture(t);
  const original=raw('Visita');
  assert.throws(()=>new ProjectStore11('../escape',source));
  for(const bad of ['','../otro','C:\\test','x/y','x\0','__proto__','constructor']){
    await assert.rejects(store.save(bad,original));
    await assert.rejects(store.list(bad));
  }
  await assert.rejects(store.save(id,original.slice(0,-2)));
  await assert.rejects(store.save(id,JSON.stringify({...JSON.parse(original),sessionId:'ajeno'})));
  await assert.rejects(store.save(id,original,{documentId:randomUUID(),revision:0}));
  await assert.rejects(store.open(id,'../artifacts',1));
  await assert.rejects(store.open(id,randomUUID(),NaN));
  const lock=join(root,'artifacts','lienzo-11.lock');
  mkdirSync(lock);
  await assert.rejects(store.save(id,original),/reservar/);
  assert.equal((await registry.getSnapshot()).totalRecords,0);
  rmdirSync(lock);
  assert.equal((await store.save(id,original)).revision,1);
});

test('LIENZO 1.1 · una copia dañada no se abre ni se convierte en base de otro guardado',async t=>{
  const {registry,store,id,raw}=fixture(t);
  const original=raw('Primer viaje');
  const first=await store.save(id,original);
  const [record]=await registry.listArtifacts({projectId:id});
  const file=join(registry.blobsDir,record!.blobRelativePath);
  const bytes=readFileSync(file);
  bytes[0]=0;
  writeFileSync(file,bytes);
  await assert.rejects(store.open(id,first.documentId,1));
  await assert.rejects(store.save(id,original));
  await assert.rejects(store.save(id,raw('Nuevo'),first));
  assert.equal((await registry.getSnapshot()).totalRecords,1);
});

test('LIENZO 1.1 · los enlaces físicos se rechazan',async t=>{
  if(!hardLinks11(t))return;
  const {root,registry,store,id,raw}=fixture(t);
  const first=await store.save(id,raw('Seis piezas'));
  const [record]=await registry.listArtifacts({projectId:id});
  linkSync(join(registry.blobsDir,record!.blobRelativePath),join(root,'second-link'));
  await assert.rejects(store.open(id,first.documentId,1));
});

test('LIENZO 1.1 · los cambios de atribución se rechazan',async t=>{
  const {registry,store,id,raw}=fixture(t);
  await store.save(id,raw('Seis piezas'));
  const data=JSON.parse(readFileSync(registry.registryPath,'utf8'));
  data.artifacts[0].projectId='ajeno';
  writeFileSync(registry.registryPath,JSON.stringify(data));
  await assert.rejects(store.list('ajeno'),/registro/);
});
