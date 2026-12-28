import assert from 'node:assert/strict';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {checkImpact,describeChanges,identity,parseCopy,serializeCopy,type Copy11} from '../../packages/core/src/lienzo-11-copy.ts';
import {changeLayers} from '../../packages/core/src/lienzo-11-layers.ts';

const template=bruma.prototypes[0]!;
const create=():Copy11=>({prototype:structuredClone(template),groups:{},locks:[]});
const measure=(data:Copy11)=>new Map([390,768,1120,1440].map(w=>[w,data.prototype.screens.flatMap(s=>
  s.elements.map((el,i)=>({screenId:s.id,elementId:el.id,x:0,y:i*42,width:w-16,height:40})))]));

test('D2 reabre la copia completa sin migrar el origen ni reconstruir vínculos por etiqueta',()=>{
  const data=create();
  const page=data.prototype.screens[0]!;
  data.locks.push(identity('viajes','saludo'));
  const a=changeLayers(page,{},new Set(),'saludo','group-next');
  const b=changeLayers(a.screen,a.groups,new Set(),'saludo','duplicate');
  data.prototype.screens[0]=b.screen;
  data.groups.acceso=b.groups;
  const json=serializeCopy(data);
  const restored=parseCopy(json,template);
  assert.deepEqual(restored,data);
  restored.prototype.screens[0]!.elements[0]!.text='Cambio humano';
  assert.equal(template.screens[0]!.elements[0]!.text,'Hola de nuevo');
  assert.deepEqual(describeChanges(data,restored),[identity('acceso','saludo')]);
});

test('D2 rechaza propuestas con campos desconocidos, destinos, procedencia, recursos o grupos alterados',()=>{
  const changes=[
    (v:Copy11)=>{v.prototype.startId='viajes';},
    (v:Copy11)=>{v.prototype.screens[0]!.sourceRevision++;},
    (v:Copy11)=>{v.prototype.screens[0]!.elements.pop();},
    (v:Copy11)=>{v.prototype.screens[0]!.elements[4]!.targetId='acceso';},
    (v:Copy11)=>{v.prototype.screens[0]!.elements[4]!.text='';},
    (v:Copy11)=>{v.prototype.screens[0]!.elements[0]!.fill='red';},
    (v:Copy11)=>{v.prototype.screens[0]!.elements[0]!.fontSize=11;},
    (v:Copy11)=>{v.prototype.screens[1]!.elements[2]!.imageSha256='a'.repeat(64);},
    (v:Copy11)=>{v.prototype.screens[1]!.elements[2]!.imagePath='sin-foto';},
    (v:Copy11)=>{v.groups.acceso={par:['saludo','entrar']};},
    (v:Copy11)=>{v.groups.ajena={};},
    (v:Copy11)=>{v.locks=['inexistente'];},
    (v:Copy11)=>{v.locks=Array(2).fill(identity('acceso','saludo'));},
    (v:Copy11)=>{v.prototype.screens[0]!.elements.push({kind:'email',id:'nuevo',text:'Campo',required:true});},
    (v:Copy11)=>{Object.assign(v.prototype.screens[0]!.elements[0]!,{script:'dato ajeno'});},
  ];
  for(const change of changes){
    const data=create();
    change(data);
    assert.throws(()=>parseCopy(serializeCopy(data),template));
  }
  assert.throws(()=>parseCopy(' '.repeat(1_000_001),template));
});

test('C1 el historial y la apertura tampoco pueden mover ni desproteger una capa con candado',()=>{
  const before=create();
  before.locks=[identity('acceso','entrar')];
  const after=structuredClone(before);
  const unchanged=measure(before), measured=measure(after);
  assert.deepEqual(checkImpact(before,after,unchanged,measured),[]);
  measured.get(390)![4]!.y+=12;
  assert.throws(()=>checkImpact(before,after,unchanged,measured),/protegida/);
  after.locks=[];
  assert.throws(()=>checkImpact(before,after,unchanged,measure(after)),/protegida/);
  after.locks=before.locks;
  after.prototype.screens[0]!.elements[4]!.text='Otra etiqueta';
  assert.throws(()=>checkImpact(before,after,unchanged,measure(after)),/protegida/);
});

test('G1 falla ante capturas incompletas, solape nuevo y desbordamiento',()=>{
  const data=create(),ref=measure(data);
  const next=measure(data);
  next.delete(768);
  assert.throws(()=>checkImpact(data,data,ref,next),/medidas/);
  const missing=measure(data);
  missing.get(1440)!.pop();
  assert.throws(()=>checkImpact(data,data,ref,missing),/incompleta/);
  const hidden=measure(data);
  hidden.get(1120)![1]!.y=12;
  assert.throws(()=>checkImpact(data,data,ref,hidden),/superpuestas/);
  const outside=measure(data);
  outside.get(768)![1]!.x=18;
  assert.throws(()=>checkImpact(data,data,ref,outside),/rebasa/);
});
