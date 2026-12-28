import assert from 'node:assert/strict';
import test from 'node:test';
import { guideKey, products, productSlots, readGuide, resumeIndex } from '../../apps/desktop/src/renderer/ui/product-catalog.ts';

test('Un producto adicional no desplaza LIENZO ni FORJA',()=>{
  const sample = {id:'third',label:'Prueba'};
  const actual = productSlots<{id:string;label:string}>([sample,...products].reverse());
  assert.deepEqual(actual.fixed.map(p=>p.id),['lienzo','forge']);
  assert.deepEqual(actual.extra,[sample]);
  assert.deepEqual(productSlots(products).extra,[]);
});

test('El avance local se separa por producto y tolera datos dañados',()=>{
  assert.notEqual(guideKey('forge'),guideKey('lienzo'));
  for (const value of [null,'{}','[]','{','{"state":"live","step":"check"}','{"state":"paused","step":2}']) {
    assert.deepEqual(readGuide(value),{state:'new',step:''});
  }
  assert.deepEqual(readGuide('{"state":"paused","step":"check","projectId":"test"}'),{state:'paused',step:'check'});
});

test('Retomar valida documento, selección y recursos. Un paso antiguo vuelve al inicio',()=>{
  const steps=['doc','check','frame','preview'].map(id=>({id,title:id,body:'',done:id==='doc',manual:id==='check'}));
  assert.equal(resumeIndex(steps,'preview'),2);
  assert.equal(resumeIndex(steps,'otro'),0);
  steps[0]!.done=false;
  assert.equal(resumeIndex(steps,'preview'),0);
  assert.equal(resumeIndex(steps.map(s=>({...s,done:true})),'preview'),3);
});
