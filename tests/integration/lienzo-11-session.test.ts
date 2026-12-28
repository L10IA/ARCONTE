import assert from 'node:assert/strict';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {createLienzo11Session, type Lienzo11Authority} from '../../packages/core/src/lienzo-11-session.ts';

function example() {
  const {projectId,revision,prototypes}=structuredClone(bruma);
  const prototype=prototypes[0]!;
  const selection={projectId,revision,prototypeId:prototype.id,screenId:'acceso',elementId:'entrar'};
  const request={selection:{...selection},changes:{text:'Entrar a Bruma'}};
  const authority:Lienzo11Authority={
    source:{kind:'prototype',projectId,revision,prototype},
    permit:{selection,active:true,version:1,locked:false,canPreview:true,canApplyCopy:true,allowed:['text','fill']},
    protectedProperties:[],current:()=>true,
    views:[390,768,1120].map(w=>({name:String(w),measure:p=>p.screens.flatMap(s=>s.elements.map((e,i)=>({
      screenId:s.id,elementId:e.id,x:0,y:50*i,width:w,height:40,
    })))})),
  };
  return {authority,request,gate:createLienzo11Session(authority)};
}

test('C1.1 la protección de texto del servicio prevalece aunque el solicitante omita toda validación',async()=>{
  const {authority,request,gate}=example();
  const original=structuredClone(authority.source);
  const before=await gate.preview(request);
  assert.equal(before.ok,true);
  authority.protectedProperties=['text'];
  for(const message of [
    request,{...request,changes:{text:'Cambio',fill:'#338855'}},
    {...request,protectedProperties:[]},{...request,changes:{delete:true}},
    {delete:request.selection.screenId},[request],{batch:[request]}, {restore:original},
    {...request,changes:{targetId:'acceso'}},
  ]){
    assert.equal((await gate.preview(message)).ok,false);
    assert.equal((await gate.approveCopy(message,before.digests)).ok,false);
  }
  const permitted={...request,changes:{fill:'#338855'}};
  const preview=await gate.preview(permitted);
  assert.equal(preview.ok,true);
  const accepted=await gate.approveCopy(permitted,preview.digests);
  assert.equal(accepted.ok,true);
  const button=accepted.copy.screens[0]!.elements.at(-1)!;
  assert.equal(button.fill,'#338855');
  assert.equal(button.text,'Iniciar sesión');
  assert.deepEqual(authority.source,original);
});

test('C1.1 rechaza confirmación parcial, cambio de orden, vista ausente o permiso caducado durante la operación',async()=>{
  const {authority,request,gate}=example();
  const original=structuredClone(authority.source);
  const before=await gate.preview(request);
  assert.equal(before.ok,true);
  assert.equal((await gate.approveCopy(request,before.digests.slice(1))).ok,false);
  assert.equal((await gate.approveCopy(request,before.digests.toReversed())).ok,false);
  let active=true;
  authority.current=()=>active;
  const pending=gate.approveCopy(request,before.digests);
  active=false;
  assert.equal((await pending).ok,false);
  assert.equal((await gate.preview(request)).ok,false);
  active=true;
  const interrupted=gate.approveCopy(request,before.digests);
  authority.protectedProperties=['text'];
  assert.equal((await interrupted).ok,false);
  authority.protectedProperties=[];
  authority.views=[];
  assert.equal((await gate.approveCopy(request,[])).ok,false);
  assert.deepEqual(authority.source,original);
});
