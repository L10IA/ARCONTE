import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {OrganizationStore} from '../../packages/storage/src/organization-store.ts';
import {OrganizationService} from '../../packages/core/src/organization-service.ts';
import {brumaWork,writeUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {projectBridge11} from '../../design/lienzo-11/projects.ts';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';

test('LIENZO 1.1 · el catálogo de escritorio es opcional, de lectura y se vuelve a comprobar al guardar',async t=>{
  const root=mkdtempSync(join(tmpdir(),'lienzo-catalog-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const external=mkdtempSync(join(root,'desktop-')),profile=mkdtempSync(join(root,'studio-'));
  const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
  const raw=writeUnited(brumaWork({prototype:source.template,groups:{},locks:[]},source),source);
  const content=()=>readdirSync(external).sort().map(name=>[name,
    createHash('sha256').update(readFileSync(join(external,name))).digest('hex')]);
  const setup=new OrganizationService(new OrganizationStore(external));
  const project=setup.create({kind:'project',name:'Anfitrión'}).entities[0]!;
  setup.create({kind:'product',name:'No es proyecto'});
  setup.close();
  const {id}=project,original=content();
  const studio=projectBridge11(profile,external,source);
  assert.deepEqual(studio.projects(false),[]);
  assert.throws(()=>studio.save(id,raw),/cambió/);
  assert.deepEqual(studio.projects(true),[{id,name:project.name,kind:'arconte'}]);
  const version=await studio.save(id,raw);
  assert.equal((await studio.open(id,version.documentId,1)).raw,raw);
  assert.deepEqual(content(),original);
  const owner=new OrganizationService(new OrganizationStore(external));
  try{
    const next=owner.update({id,name:'Nuevo nombre',expectedRevision:project.revision}).entities.find(v=>v.id===id)!;
    assert.throws(()=>studio.save(id,raw),/cambió/);
    assert.deepEqual(studio.projects(true),[{id,name:next.name,kind:'arconte'}]);
    assert.deepEqual(await studio.versions(id),[version]);
    owner.setArchived({id,archived:true,expectedRevision:next.revision});
    assert.throws(()=>studio.save(id,raw),/cambió/);
    assert.deepEqual(studio.projects(true),[]);
  }finally{owner.close();}
  assert.deepEqual(studio.projects(false),[]);
  assert.throws(()=>studio.open(id,version.documentId,1),/cambió/);
});
