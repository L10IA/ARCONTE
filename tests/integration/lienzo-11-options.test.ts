import assert from 'node:assert/strict';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {defaultBrand} from '../../packages/contracts/src/lienzo-prototype.ts';
import {defaults,withDetail} from '../../packages/core/src/lienzo-11-design.ts';
import {assertStyleOnly,iterate11,options11,sampleColor,summarize11} from '../../packages/core/src/lienzo-11-options.ts';
import {bookingIds,resolveFlow,states} from '../../packages/core/src/lienzo-11-flow.ts';
import {describeChanges,identity,parseCopy,serializeCopy,type Copy11} from '../../packages/core/src/lienzo-11-copy.ts';

const base=bruma.prototypes[0]!;
const three=withDetail(base);
const design=defaults(defaultBrand);
const rules=[{page:'acceso',id:'entrar',alternate:'reserva',when:'confirmed' as const}];
const copy:Copy11={prototype:three,groups:{},locks:[],design,flow:{state:'ready',booking:'lago',rules}};

test('F2 · cada propuesta tiene estilo propio, se corrige en aislamiento y se descarta sin afectar a la base',()=>{
  const original=structuredClone(design);
  const set=options11(defaultBrand,design);
  assert.equal(new Set(set.map(v=>v.design[v.design.mode].primary)).size,5);
  const updated=iterate11(set,2,{color:'#abc123',radius:24});
  assert.equal(updated[2]!.edits,1);
  assert.equal(updated[2]!.design.dark.primary,'#abc123');
  assert.notEqual(set[2]!.design.dark.primary,'#abc123');
  for(const i of [0,1,3,4])assert.equal(updated[i],set[i]);
  let current=updated;
  for(const i of [1,2,3,4])current=iterate11(current,i,'hide');
  assert.throws(()=>iterate11(current,0,'hide'));
  assert.equal(iterate11(current,2,'show')[2]!.design.dark.primary,'#abc123');
  assert.throws(()=>iterate11(updated,7,'show'));
  assert.throws(()=>iterate11(updated,2,{color:'red'}));
  assert.deepEqual(design,original);
  const diff=summarize11(updated[2]!.design,design,three);
  assert.ok(diff.inherited>0);
  assert.ok(diff.changed.some(row=>row.includes('#abc123')));
});

test('F3 · cada copia mantiene su voz y el ajuste manual prevalece sobre el estilo sugerido',()=>{
  const a=options11(defaultBrand,undefined,{voice:'editorial',radius:0,color:'#123abc'});
  const b=options11(defaultBrand,undefined,{voice:'direct'});
  for(const {design:d} of a){
    assert.equal(d.headingFont,'Georgia');
    assert.equal(d.radius,0);
    assert.equal(d[d.mode].primary,'#123abc');
  }
  for(const {design:d} of b){
    assert.equal(d.headingFont,'Arial');
    assert.notEqual(d[d.mode].primary,'#123abc');
  }
  assert.deepEqual(options11(defaultBrand,undefined),options11(defaultBrand,undefined,{voice:'original'}));
});

test('F3 · la muestra de color ignora transparencia y promedia los píxeles del grupo dominante',()=>{
  const rgba=new Uint8ClampedArray([0,0,0,0,20,23,0,255,255,255,255,255,22,25,4,220]);
  assert.equal(sampleColor(rgba),'#151802');
  assert.throws(()=>sampleColor(new Uint8ClampedArray([0,0,0,35])),/visibles/);
});

test('F2 · una operación visual no puede modificar credenciales requeridas, rutas, datos, textos ni permisos',()=>{
  const edits:Array<(c:Copy11)=>void>=[
    c=>{c.prototype.screens[0]!.elements.find(e=>e.id==='entrar')!.targetId='reserva';},
    c=>{c.prototype.screens[0]!.elements.find(e=>e.kind==='password')!.required=false;},
    c=>{c.flow!.booking='bosque';},
    c=>{c.flow!.rules=[];},
    c=>{c.prototype.screens[0]!.elements[0]!.text='Otro';},
    c=>{c.locks.push(identity('acceso','entrar'));},
    c=>{Object.assign(c,{permissions:['write']});}
  ];
  for(const edit of edits){
    const after=structuredClone(copy);
    edit(after);
    for(const scope of ['theme','layers','library'] as const)assert.throws(()=>assertStyleOnly(copy,after,scope),/edición visual/);
  }
  const after={...copy,design:options11(defaultBrand,design)[0]!.design};
  assert.doesNotThrow(()=>assertStyleOnly(copy,after,'theme'));
  assert.throws(()=>assertStyleOnly(copy,after,'layers'));
});

test('D4 · importar la misma paleta con hexadecimales en mayúsculas respeta los candados',()=>{
  const first=structuredClone(copy);
  first.locks=[identity('acceso','entrar')];
  first.design!.light.primary='#ab12ef';
  const second=structuredClone(first);
  second.design!.light.primary='#AB12EF';
  assert.deepEqual(describeChanges(first,second),[]);
  second.design!.light.primary='#AB12E0';
  assert.ok(describeChanges(first,second).includes(first.locks[0]!));
});

test('E2 y G4 · 42 recorridos de guardado y lectura con dos y tres pantallas mantienen el escenario',()=>{
  let cases=0;
  for(const prototype of [base,three])for(const booking of bookingIds)for(const state of states){
    const data={...copy,prototype,flow:{booking,state,rules:prototype===base?[]:rules}};
    const text=serializeCopy(data);
    const restored=parseCopy(text,base);
    assert.deepEqual(restored,data);
    assert.deepEqual(resolveFlow(restored.flow,restored.prototype),resolveFlow(data.flow,prototype));
    cases++;
  }
  assert.equal(cases,42);
  const document=JSON.parse(serializeCopy(copy));
  assert.throws(()=>parseCopy(JSON.stringify({...document,schema:'bruma-1.1/2'}),base));
  assert.throws(()=>parseCopy(JSON.stringify({...document,preferences:{voice:'close'}}),base));
  document.flow.rules[0].alternate='https://example.invalid';
  assert.throws(()=>parseCopy(JSON.stringify(document),base));
});
