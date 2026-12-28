import test from 'node:test';
import assert from 'node:assert/strict';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {brumaWork,writeUnited,parseUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {contentRows,formatSample11,placeholders11,reviseContent11,termChange11,textProblem11}
  from '../../packages/core/src/lienzo-11-content.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
const make=(flow=false)=>brumaWork({prototype:source.template,groups:{},locks:[],
  flow:flow?{state:'ready',booking:'lago',rules:[]}:undefined},source);

test('LIENZO 1.1 · el glosario cambia solo la capa elegida y conserva el destino y la excepción',()=>{
  const work=make();
  const snapshot=JSON.stringify(work);
  const matches=contentRows(work).filter(({layer})=>layer.text.includes('sesión'));
  assert.equal(matches.length,2);
  const {layer}=matches[0]!;
  const {after,problem}=termChange11(layer.text,'sesión','cuenta')!;
  assert.equal(problem,'');
  const {next,details}=reviseContent11(work,[{id:layer.id,before:layer.text,after}]);
  assert.equal(details.length,1);
  assert.equal(JSON.stringify(work),snapshot);
  const expected=structuredClone(work.doc);
  expected.pages[0]!.layers.find(l=>l.id===layer.id)!.text='Iniciar cuenta';
  assert.deepEqual(next,expected);
  const saved=writeUnited({doc:next,meta:work.meta},source);
  assert.deepEqual(parseUnited(saved,source).doc,expected);
});

test('LIENZO 1.1 · los nombres interpolados y expresiones anidadas son opacos, la sustitución es literal',()=>{
  const tokens=['{usuario}','{{cuenta}}','$'+'{cuenta}','{n, plural, one {cuenta} other {cuentas}}','%1$s','%d'];
  const before='cuenta '+tokens.join(' ')+' cuenta';
  assert.deepEqual(placeholders11(before),tokens);
  assert.deepEqual(termChange11(before,'cuenta','$&'),{after:'$& '+tokens.join(' ')+' $&',problem:''});
  assert.equal(termChange11('{{cuenta}}','cuenta','viaje'),undefined);
  assert.equal(textProblem11('100% descuento','100% discount'),'');
  for(const after of ['Adiós','{otro}','{usuario} {usuario}','{usuario','{usuario} %s'])
    assert.match(textProblem11('Hola {usuario}',after),/variables/);
  assert.equal(textProblem11('Hola {usuario}','مرحبًا {usuario}'),'');
  assert.match(termChange11('a'.repeat(2000),'a','b'.repeat(2000))!.problem,/2000/);
});

test('LIENZO 1.1 · validación completa ante capas protegidas, ocultas o vinculadas, cambios obsoletos y duplicados',()=>{
  const work=make(true);
  const rows=contentRows(work);
  const linked=rows.find(row=>row.reason.includes('escenario'))!.layer;
  const layer=rows.find(row=>!row.reason)!.layer;
  const change={id:layer.id,before:layer.text,after:'Nuevo texto'};
  const pending={id:linked.id,before:linked.text,after:'Ignorar vínculo'};
  assert.throws(()=>reviseContent11(work,[change,pending]),/escenario/);
  assert.equal(layer.text,change.before);
  assert.throws(()=>reviseContent11(work,[change,change]));
  assert.throws(()=>reviseContent11(work,[{...change,before:'Antes'}]));
  assert.throws(()=>reviseContent11(work,[{...change,after:'{secreto}'}]),/variables/);
  layer.locked=true;
  assert.throws(()=>reviseContent11(work,[change]),/bloqueada/);
  layer.locked=false;layer.hidden=true;
  assert.throws(()=>reviseContent11(work,[change]));
  assert.throws(()=>reviseContent11(work,[]));
});

test('LIENZO 1.1 · plurales, escritura árabe y formatos locales con muestras independientes del diseño',()=>{
  assert.equal(formatSample11('es-MX',1).label,'1 reserva');
  assert.equal(formatSample11('en-US',0).label,'0 bookings');
  assert.equal(formatSample11('de-DE',2).label,'2 Buchungen');
  assert.equal(formatSample11('ar-EG',2).label,'حجزان');
  assert.equal(formatSample11('ar-EG',0).rtl,true);
  assert.notEqual(formatSample11('es-MX',1).date,formatSample11('en-US',1).date);
  assert.notEqual(formatSample11('de-DE',1).money,formatSample11('en-US',1).money);
  assert.notEqual(formatSample11('de-DE',1).length,formatSample11('en-US',1).length);
});
