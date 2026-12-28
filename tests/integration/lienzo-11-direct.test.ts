import test from 'node:test';
import assert from 'node:assert/strict';
import {DirectSession11,validateDispatch,type Client11,type Connection11,type Runner11,type Send11} from '../../packages/core/src/lienzo-11-direct.ts';
import {blankFree,freeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {agentBrief} from '../../packages/core/src/lienzo-11-chat.ts';
import {drawingBrief,visitExample} from '../../packages/core/src/lienzo-11-drawing.ts';

const clients:Client11[]=['claude','codex'].map(name=>({id:name as Client11['id'],name,available:true,models:[{id:'demo',name:'Demo'}]}));
const doc=blankFree(),page=doc.pages[0]!,button=freeLayer('button',page,doc);
page.layers.push(button);
const brief=agentBrief(doc,doc.start,button.id,'Cambiar la etiqueta.');
const ink=drawingBrief(visitExample(),'Haz un formulario.');
const request=(c:Connection11,prompt=brief):Send11=>({purpose:prompt===ink?'drawing':'chat',consent:true,prompt,scope:c.scope,ticket:c.ticket});
const choose=(bridge:DirectSession11)=>bridge.choose('claude','demo',crypto.randomUUID(),clients);
const account={key:'a'.repeat(64),label:'Ejemplo'};
const result={model:'demo',session:'private-thread',output:'{"changes":{"Texto 1":"Visita"}}'};
const authorize:Runner11=async input=>{
  const permit=await input.authorizeDispatch(account,input.signal,undefined,'demo');
  assert(permit);
  permit();permit();input.beforeSend();
  return result;
};
test('Directo · la revisión exacta solo permite los dos encargos aprobados y rechaza campos de transporte',()=>{
  const c=choose(new DirectSession11(authorize));
  validateDispatch(request(c,brief));
  validateDispatch(request(c,ink));
  const r=request(c);
  for(const bad of [{consent:false},{purpose:'drawing'},{prompt:brief.replace('Sin herramientas','Usa herramientas')},
    {prompt:brief.replace('"editables":','"archivo":"privado","editables":')},{session:'ajena'},{agent:'otro'},{cwd:'C:/'}])
    assert.throws(()=>validateDispatch({...r,...bad} as Send11));
});

test('Directo · el segundo turno usa la misma sesión y un permiso distinto sin revelar la cuenta ni el hilo',async()=>{
  const calls:(string|null)[]=[];
  const bridge=new DirectSession11(async input=>{calls.push(input.resume);return authorize(input);});
  const start=choose(bridge);
  const {connection}=await bridge.send(request(start,ink));
  await assert.rejects(bridge.send(request(start)));
  const again=await bridge.send(request(connection));
  assert.deepEqual(calls,[null,'private-thread']);
  assert.equal(again.connection.turns,2);
  assert.notEqual(connection.ticket,again.connection.ticket);
  assert(!JSON.stringify(again).includes(account.key));
  assert(!JSON.stringify(again).includes('private-thread'));
});
test('Directo · cambiar de proyecto o proveedor deja fuera las respuestas anteriores',async()=>{
  for(const provider of ['claude','codex'] as const){
    const bridge=new DirectSession11(authorize);
    const a=choose(bridge);
    const b=bridge.choose(provider,'demo',crypto.randomUUID(),clients);
    await assert.rejects(bridge.send(request(a)));
    await assert.rejects(bridge.send({...request(b),scope:a.scope}));
    assert.equal((await bridge.send(request(b))).connection.turns,1);
    assert.throws(()=>bridge.choose('codex','desconocido',crypto.randomUUID(),clients));
  }
});
test('Directo · una cuenta diferente o un cambio de modelo se rechazan antes del envío',async()=>{
  for(const kind of ['account','model']){
    let calls=0;
    const b=new DirectSession11(async input=>{
      if(!input.resume)return authorize(input);
      await input.authorizeDispatch(kind==='account'?{key:'b'.repeat(64),label:'Otra'}:account,input.signal,undefined,kind==='model'?'otro':'demo');
      input.beforeSend();calls++;
      return result;
    });
    const {connection}=await b.send(request(choose(b)));
    await assert.rejects(b.send(request(connection)),/cuenta o el modelo/);
    assert.equal(calls,0);
  }
});
test('Directo · ausencia de permiso, doble envío, respuesta vacía, desvío de modelo o hilo y sesión sin confirmar',async()=>{
  for(const mode of ['no permit','double','empty','reroute','no session','other thread']){
    const bridge=new DirectSession11(async input=>{
      if(!input.resume)return authorize(input);
      if(mode==='no permit')return result;
      await authorize(input);
      if(mode==='double')input.beforeSend();
      return {...result,model:mode==='reroute'?'otro':'demo',session:mode==='no session'?null:mode==='other thread'?'ajena':result.session,
        output:mode==='empty'?'':result.output};
    });
    const {connection}=await bridge.send(request(choose(bridge)));
    await assert.rejects(bridge.send(request(connection)));
    await assert.rejects(bridge.send(request(connection)));
  }
});
test('Directo · detener una espera cancela el turno, ignora la respuesta tardía y protege el hilo nuevo',async()=>{
  let ready!:()=>void;
  const pause=new Promise<void>(resolve=>{ready=resolve;});
  let first=true;
  const bridge=new DirectSession11(async input=>{
    const answer=await authorize(input);
    if(first){first=false;await pause;assert(input.signal.aborted);}
    return answer;
  });
  const c=choose(bridge);
  const a=bridge.send(request(c));
  await assert.rejects(bridge.send(request(c)));
  bridge.disconnect();
  const next=choose(bridge);
  ready();await assert.rejects(a);
  assert.equal((await bridge.send(request(next))).connection.turns,1);
});
