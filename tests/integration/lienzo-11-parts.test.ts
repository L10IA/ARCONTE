import test from 'node:test';
import assert from 'node:assert/strict';
import {createPart11,drift11,findRepeats11,placePart11,pruneParts11,syncPart11,validateParts11} from '../../packages/core/src/lienzo-11-parts.ts';
import {blankFree,freeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {applyBrandOperation,brumaData,checkProposal,emptyContext,maintainPaths,parseUnited,writeUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
function cards(){
  const doc=blankFree(390,740),page=doc.pages[0]!;
  for(const [i,y] of [40,240].entries())page.layers.push({...freeLayer('card',page,doc),x:20,y,w:300,h:150,text:'Plan '+i},
    {...freeLayer('button',page,doc),x:40,y:y+90,w:200,h:44,text:'Elegir '+i});
  return {doc,page};
}
test('LIENZO 1.1 · detecta piezas repetidas, explica qué varía y no repite las ya agrupadas',()=>{
  const {doc,page}=cards(),found=findRepeats11(doc);
  assert.equal(found.length,1);
  assert.deepEqual([found[0]!.copies.length,found[0]!.varies],[2,['Texto']]);
  const parts=createPart11(undefined,found[0]!,'Plan');
  validateParts11(parts,doc);
  assert.deepEqual(findRepeats11(doc,parts),[]);
  page.layers[0]!.fill='#112233';
  assert.deepEqual(findRepeats11(doc),[]);
  assert.throws(()=>createPart11(undefined,found[0]!,' '),/nombre/);
});
test('LIENZO 1.1 · actualizar copias conserva contenido y respeta las protegidas',()=>{
  const {doc,page}=cards(),part=createPart11(undefined,findRepeats11(doc)[0]!,'Plan')[0]!;
  const before={doc:structuredClone(doc),meta:{...emptyContext(),parts:[part]}};
  before.doc.pages[0]!.layers[0]!.fill='#112233';before.doc.pages[0]!.layers[1]!.x=60;
  assert.deepEqual(drift11(before.doc,part),[1]);
  const {doc:next,details}=syncPart11(before.doc,part,0),copy=next.pages[0]!.layers;
  assert.deepEqual([copy[2]!.fill,copy[2]!.text,copy[3]!.x,copy[3]!.text,details.length],['#112233','Plan 1',60,'Elegir 1',1]);
  checkProposal(before,{doc:next,meta:before.meta,page:page.id,title:'',details},'parts');
  const altered=structuredClone(next);altered.pages[0]!.layers[2]!.text='Otro';
  assert.throws(()=>checkProposal(before,{doc:altered,meta:before.meta,page:page.id,title:'',details},'parts'),/excede/);
  before.doc.pages[0]!.layers[3]!.locked=true;
  assert.throws(()=>syncPart11(before.doc,part,0),/protegida/);
});
test('LIENZO 1.1 · las copias se añaden, se conservan al cambiar la marca y se retiran con sus capas',()=>{
  const {doc,page}=cards(),part=createPart11(undefined,findRepeats11(doc)[0]!,'Plan')[0]!;
  const placed=placePart11(doc,part,page.id),meta={...emptyContext(),parts:[placed.part]},work={doc:placed.doc,meta};
  assert.equal(placed.part.copies.length,3);assert.deepEqual(drift11(placed.doc,placed.part),[]);
  checkProposal({doc,meta:{...emptyContext(),parts:[part]}},{...work,page:page.id,title:'',details:[]},'parts');
  assert.deepEqual(parseUnited(writeUnited(work,source),source).meta.parts,meta.parts);
  assert.deepEqual(applyBrandOperation(work,brumaData(work,source),source).meta.parts,meta.parts);
  const fewer={...placed.doc,pages:[{...placed.doc.pages[0]!,layers:placed.doc.pages[0]!.layers.slice(0,-1)}]};
  assert.equal(maintainPaths(meta,fewer).parts![0]!.copies.length,2);
  assert.equal(pruneParts11(meta.parts,blankFree()),undefined);
  assert.throws(()=>validateParts11([part,part],doc));
  assert.throws(()=>validateParts11([{...part,copies:[{page:page.id,layers:[page.layers[0]!.id]},{page:page.id,layers:[page.layers[1]!.id]}]}],doc));
});
