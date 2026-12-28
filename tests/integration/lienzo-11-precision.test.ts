import assert from 'node:assert/strict';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {checkImpact,describeChanges,identity,parseCopy,serializeCopy,type Copy11} from '../../packages/core/src/lienzo-11-copy.ts';
import {batchStyle11,gap11,localPoint11,trace11,type BatchStyle11} from '../../packages/core/src/lienzo-11-precision.ts';

const make=():Copy11=>({prototype:structuredClone(bruma.prototypes[0]!),groups:{},locks:[]});
const boxes=['saludo','intro','correo','clave','entrar'].map((elementId,i)=>({
  screenId:'acceso',elementId,x:20,y:i*60+10,width:140,height:40,
}));

test('A4 · El zoom y el desplazamiento mantienen los aciertos y las distancias en píxeles del documento',()=>{
  for(const z of [.25,1,4]){
    const origin={x:-150.5,y:32};
    const local=(x:number,y:number)=>localPoint11({x:origin.x+x*z,y:origin.y+y*z},origin,z);
    assert.deepEqual(trace11(boxes,[local(48,30)],12/z),['saludo']);
    assert.deepEqual(trace11(boxes,[local(50,60)],12/z),[]);
    assert.deepEqual(trace11(boxes,[local(90,5),local(90,185)],12/z),['saludo','intro','correo']);
    assert.deepEqual(trace11(boxes,[local(90,185),local(90,5)],12/z),['saludo','intro','correo']);
    assert.deepEqual(gap11(boxes[0]!,boxes[1]!),{x1:90,x2:90,y1:50,y2:70,distance:20});
  }
  assert.throws(()=>localPoint11({x:0,y:0},{x:0,y:0},0));
});

test('A4 · El trazo abierto selecciona cruces y el cerrado incluye el centro rodeado',()=>{
  const path=[{x:12,y:4},{x:168,y:4},{x:168,y:55},{x:12,y:55}];
  assert.deepEqual(trace11(boxes,path,6),[]);
  assert.deepEqual(trace11(boxes,[...path,{x:12,y:7}],6),['saludo']);
  assert.deepEqual(trace11(boxes,[{x:0,y:0},{x:21,y:11},{x:40,y:20}],0),['saludo']);
  assert.deepEqual(trace11(boxes,[{x:0,y:0},{x:21,y:8}],0),[]);
  assert.throws(()=>trace11(boxes,[{x:NaN,y:0}],0));
  assert.throws(()=>trace11(boxes,Array(2049).fill({x:0,y:0}),0));
});

test('A4 · La guía mide bordes, solapes y la diagonal mínima en ambos sentidos',()=>{
  const a={x:1,y:2,width:10,height:20};
  const b={...a,x:14,y:26};
  assert.equal(gap11(a,b).distance,5);
  assert.equal(gap11(b,a).distance,5);
  assert.equal(gap11(a,a).distance,0);
  assert.equal(gap11({...a,x:6},b).distance,4);
  assert.equal(gap11({...a,y:25},b).distance,3);
  assert.throws(()=>gap11({...a,width:0},b));
});

test('A4 · El lote no toca la otra pantalla, grupos, candados, imágenes, enlaces ni contenido',()=>{
  const data=make();
  data.groups={viajes:{par:['saludo','detalle']}};
  data.locks=[identity('viajes','detalle'),identity('acceso','saludo')];
  const pristine=structuredClone(data);
  const result=batchStyle11(data,'viajes',['saludo','detalle','lago','volver'],{fill:'#335577',fontSize:22});
  assert.deepEqual(result.skipped,[{id:'detalle',reason:'Con candado'},{id:'lago',reason:'Imagen'}]);
  assert.deepEqual(result.changed.map(x=>x.id),['saludo','volver']);
  const next={...data,prototype:result.prototype};
  assert.deepEqual(describeChanges(data,next),[identity('viajes','saludo'),identity('viajes','volver')]);
  assert.deepEqual(result.prototype.screens[0],data.prototype.screens[0]);
  for(const i of [0,3])assert.deepEqual(result.prototype.screens[1]!.elements[i],{
    ...data.prototype.screens[1]!.elements[i],fill:'#335577',fontSize:22,
  });
  assert.deepEqual(parseCopy(serializeCopy(next),bruma.prototypes[0]!),next);
  assert.deepEqual(data,pristine);
  assert.equal(batchStyle11(next,'viajes',['saludo'],{fill:'#335577',fontSize:22}).changed.length,0);
  assert.equal(batchStyle11(next,'viajes',['detalle','lago'],{fontSize:12}).changed.length,0);
});

test('A4/C1 · Omitir un candado no autoriza desplazarlo indirectamente',()=>{
  const before=make();
  before.locks=[identity('acceso','intro')];
  const {prototype}=batchStyle11(before,'acceso',['saludo','intro'],{fontSize:26});
  const views=()=>new Map([390,768,1120,1440].map(w=>[w,before.prototype.screens.flatMap(s=>
    s.elements.map((e,i)=>({screenId:s.id,elementId:e.id,x:0,y:i*60,width:w,height:40}))) ]));
  const right=views();
  assert.deepEqual(checkImpact(before,{...before,prototype},views(),right),[identity('acceso','saludo')]);
  right.get(768)![1]!.y+=5;
  assert.throws(()=>checkImpact(before,{...before,prototype},views(),right),/candados|protegida/);
});

test('A4 · No se aceptan propiedades arbitrarias, tamaños fuera de rango ni capas inexistentes',()=>{
  const data=make();
  for(const bad of [{},{text:'Otro'},{fill:'red'},{fill:'#fff'},{fontSize:0},{fontSize:12.5},{fontSize:121},
    {fontSize:NaN},{fontSize:15,x:4},{targetId:'reserva',fill:'#222222'},{fontSize:undefined}]){
    assert.throws(()=>batchStyle11(data,'acceso',['entrar'],bad as BatchStyle11));
  }
  for(const ids of [[],['saludo','saludo'],['saludo','volver']]){
    assert.throws(()=>batchStyle11(data,'acceso',ids,{fontSize:23}));
  }
  for(const fontSize of [12,120]){
    assert.equal(batchStyle11(data,'acceso',['entrar'],{fontSize}).changed.length,1);
  }
  assert.deepEqual(data,make());
});
