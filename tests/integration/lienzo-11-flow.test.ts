import assert from 'node:assert/strict';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {validateMap,withDetail} from '../../packages/core/src/lienzo-11-design.ts';
import {bookingIds,flowEffects,resolveFlow,sampleFlow,states,validateFlow,type Flow11} from '../../packages/core/src/lienzo-11-flow.ts';

const base=bruma.prototypes[0]!;
const three=withDetail(base);
const rule={page:'acceso',id:'entrar',when:'confirmed',alternate:'reserva'} as const;
const example:Flow11={state:'ready',booking:'lago',rules:[rule]};
const text=(p:typeof base,page:string,id:string)=>p.screens.find(s=>s.id===page)!.elements.find(e=>e.id===id)!;

test('E2 · un parámetro dirige la condición y se puede revertir sin tocar el original',()=>{
  const original=structuredClone(three);
  const a=resolveFlow(example,three);
  assert.equal(text(a,'acceso','entrar').targetId,'reserva');
  assert.match(text(a,'reserva','fechas').text,/Cabaña/);
  const b=resolveFlow({...example,booking:'bosque'},three);
  assert.equal(text(b,'acceso','entrar').targetId,'viajes');
  assert.match(text(b,'reserva','fechas').text,/bosque/);
  assert.match(text(b,'reserva','llegada').text,/16:30/);
  assert.deepEqual(resolveFlow(undefined,three),original);
  assert.deepEqual(three,original);
  assert.deepEqual(resolveFlow({...example,rules:[]},base).screens[0],base.screens[0]);
});

test('E2 · el estilo conserva rutas, bindings, ids, orden, formularios y fotos',()=>{
  const styled=structuredClone(three);
  text(styled,'acceso','entrar').fill='#05678a';
  const result=resolveFlow(example,styled);
  const original=resolveFlow(example,three);
  assert.equal(text(result,'acceso','entrar').fill,'#05678a');
  delete text(result,'acceso','entrar').fill;
  assert.deepEqual(result,original);
  for(const s of result.screens){
    const before=three.screens.find(item=>item.id===s.id)!;
    assert.deepEqual(s.elements.map(e=>e.id),before.elements.map(e=>e.id));
    for(const e of s.elements)if(['email','password','image'].includes(e.kind))assert.deepEqual(e,text(three,s.id,e.id));
  }
  assert.deepEqual(flowEffects(undefined,three),[]);
  assert.deepEqual(flowEffects({...example,state:'empty'},three).map(e=>e.id),['detalle','fechas','llegada','entrar']);
});

test('E2 · deniega ramas que rompen el retorno o el acceso, aunque el caso actual funcione',()=>{
  const branch=(page:string,id:string,alternate:string)=>({...example,rules:[{page,id,alternate,when:'offline'}]});
  assert.throws(()=>validateFlow(branch('viajes','reserva','acceso'),three),/Sin conexión.*Sin acceso/);
  assert.throws(()=>validateFlow(branch('viajes','volver','reserva'),three),/camino de vuelta/);
  for(const alt of ['acceso','viajes','otro'])assert.throws(()=>validateFlow(branch('acceso','entrar',alt),three),/alterno/);
  assert.throws(()=>validateFlow(example,base),/alterno/);
  assert.throws(()=>validateFlow({...example,rules:[rule,rule]},three),/una sola/);
  assert.throws(()=>validateFlow(branch('acceso','correo','reserva'),three),/botón/);
});

test('E2 · los únicos parámetros admisibles son del ejemplo, sin rutas externas ni expresiones abiertas',()=>{
  for (const invalid of [null,{}, {...example,booking:'otra'},{...example,state:'__proto__'},{...example,url:'remoto'},
    {...example,rules:[{...rule,when:'a + b'}]},{...example,rules:[{...rule,auth:true}]},
    {...example,rules:Array(3)},{...example,rules:Object.assign([],{extra:true})}]){
    assert.throws(()=>validateFlow(invalid,three));
  }
  let ran=false;
  const trick={...example,get state(){ran=true;return 'ready';}};
  assert.throws(()=>validateFlow(trick,three));
  assert.equal(ran,false);
});

test('G4 · 21 combinaciones alcanzables sin datos de reserva en ausencia de respuesta',()=>{
  assert.equal(states.length*bookingIds.length,21);
  for(const state of states)for(const booking of bookingIds){
    const flow={...example,state,booking};
    const p=resolveFlow(flow,three);
    validateMap(p);
    const sample=sampleFlow(flow);
    assert.equal(sample.list.length,state==='ready'?3:state==='extreme'?12:0);
    assert.equal(text(p,'viajes','detalle').text,sample.summary);
    if(!sample.list.length){
      assert.equal(text(p,'acceso','entrar').targetId,'viajes');
      assert.doesNotMatch(text(p,'reserva','fechas').text+text(p,'reserva','llegada').text,/Cabaña|bosque|mirador|15:00/);
    }
  }
});
