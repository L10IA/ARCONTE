import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { ChatWorkService, type ChatWorkTurn, type ActionReview } from '../../packages/core/src/chat-work-service.ts';
import type { ChatWorkRequest, ChatWorkSnapshot } from '../../packages/contracts/src/chat-work.ts';
import { ProjectDispatchBroker } from '../../packages/core/src/project-dispatch-broker.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

const individual: ChatWorkRequest = {projectId:'p',mode:'individual',agent:'codex',prompt:'Corrige el título.',files:['nota.md']};
const duo: ChatWorkRequest = {...individual, mode:'mentions', prompt:'Revisa el texto. @Codex Escribe el título @Claude Revisa la puntuación'};
const response = (actions: unknown[] = []) => JSON.stringify({summary:'Listo para revisar',actions});
const edit = {kind:'write',path:'nota.md',content:'Nueva versión'};

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'propuesta-'));
  const root = join(temp, 'proyecto');
  mkdirSync(root);
  const path = join(root, 'nota.md');
  writeFileSync(path, 'Original');
  t.after(() => rmSync(temp, {recursive:true, force:true, maxRetries:3}));
  const project = { id:'p', name:'Ejemplo', root };
  const pending: string[] = [];
  const calls: ChatWorkTurn[] = [];
  const reviews: ActionReview[] = [];
  const hooks = {
    admit() {},
    authorize: async (_turn: ChatWorkTurn) => {},
    send: async (_turn: ChatWorkTurn) => response([edit]),
    review: async (_input: ActionReview) => true,
  };
  const queue = new WorkQueueService(temp);
  const service = new ChatWorkService({
    queue,
    project: () => ({...project}), admission: () => () => hooks.admit(),
    execute: async turn => {
      pending.push(turn.item.agent);
      await hooks.authorize(turn);
      await turn.ready(turn.signal);
      turn.sending();
      calls.push(turn);
      return hooks.send(turn);
    },
    review: async input => { reviews.push(input); return hooks.review(input); },
  });
  async function wait(status: ChatWorkSnapshot['status']) {
    for (let i=0;i<200;i++) {
      const s = await service.snapshot('p');
      if (s?.status === status && !s.jobs.some(j => j.actions.some(a => ['reviewing','running'].includes(a.status)))) return s;
      await delay(5);
    }
    assert.fail('Falta ' + status + ', último estado ' + (await service.snapshot('p'))?.status);
  }
  async function launch(request = individual) {
    const plan = await service.prepare(request);
    return service.launch('p',plan.id,plan.jobs);
  }
  async function decide(view: ChatWorkSnapshot, allow = true, index = 0) {
    return service.decide('p', view.id,view.jobs[0]!.actions[index]!.id,allow);
  }
  return {service, hooks, calls, reviews, project, pending, root, path, wait, launch, decide, queue};
}

test('Chat · esfuerzo por agente en reparto editado, sin opciones inyectadas en los encargos', async t => {
  const f = fixture(t);
  for (const efforts of [[],null, {codex:'otro'}, {gemini:'low'}, {'claude-code':'ultra'}]) {
    await assert.rejects(f.service.prepare({...duo, efforts} as ChatWorkRequest));
  }
  assert.equal(f.pending.length,0);
  const view = await f.service.prepare({...duo,efforts:{codex:'low','claude-code':'max'}});
  assert.deepEqual(view.jobs.map(j=>j.effort),['low','max']);
  view.jobs[0]!.effort='high';
  const launched = await f.service.launch('p',view.id,view.jobs.reverse());
  assert.deepEqual(launched.jobs.map(j=>j.effort),['max','low']);
  await f.wait('review');
  assert.deepEqual(f.calls.map(c=>c.item.effort).sort(),['low','max']);
});

test('Chat · el coordinador y el ejecutor conservan niveles independientes', async t => {
  const f = fixture(t);
  f.hooks.send = async turn => turn.item.agent==='claude-code'
    ? JSON.stringify({jobs:[{agent:'codex',instruction:'Revisar'}]}) : response();
  await f.service.prepare({...individual,mode:'auto',agent:'claude-code',efforts:{codex:'high','claude-code':'low'}});
  const plan = await f.wait('ready');
  await f.service.launch('p',plan.id,plan.jobs);
  await f.wait('done');
  assert.deepEqual(f.calls.map(c=>c.item.effort),['low','high']);
});

test('Chat · un documento compacto no se puede sustituir ni copiar sus marcadores a un archivo nuevo', async t => {
  const f = fixture(t);
  for (const proposal of [edit, {...edit, path:'nuevo.md',content:'⟦ARCONTE igual a la línea original 1⟧'}]) {
    f.hooks.send = async turn => {
      turn.compacted!(['nota.md']);
      return response([proposal]);
    };
    await f.launch();
    const failed = await f.wait('failed');
    assert.match(failed.jobs[0]!.summary!,/archivo original/);
    assert.equal(failed.jobs[0]!.actions.length, 0);
    assert.equal(readFileSync(f.path,'utf8'),'Original');
    assert.equal(existsSync(join(f.root,'nuevo.md')),false);
  }
});

test('Chat · examina la fuente real antes de codificarla, incluidas las rutas UNC', async t => {
  const f = fixture(t);
  writeFileSync(f.path, 'Texto de prueba\n\\\\equipo\\recurso\\dato.txt\n');
  await assert.rejects(f.service.prepare(individual), /privad/);
  assert.equal(f.pending.length, 0);
  writeFileSync(f.path, 'Texto de prueba\n');
  await f.launch();
  await f.wait('review');
  assert.equal(JSON.parse(f.calls[0]!.context)[0].text, 'Texto de prueba\n');
});

test('Chat · muestra el motivo seguro de una acción fallida sin incluir el contenido', async t => {
  const f = fixture(t);
  f.hooks.send = async () => response([{kind:'json', path:'nota.md'}]);
  await f.launch();
  await f.decide(await f.wait('review'));
  assert.equal((await f.wait('failed')).jobs[0]!.actions[0]!.result, 'Selecciona un archivo JSON.');
  assert.equal(f.reviews.length, 0);
});

test('Chat individual · el agente solo propone, una decisión revisa el texto exacto una vez', async t => {
  const {service,calls,reviews,path,wait,decide} = fixture(t);
  const plan = await service.prepare(individual);
  assert.equal(calls.length,0);
  plan.files.length=0;
  await service.launch('p',plan.id,[{agent:'claude-code',instruction:'Cambia el título'}]);
  const r = await wait('review');
  assert.equal(calls.length,1);
  assert.match(calls[0]!.prompt,/Cambia el título/);
  assert.match(calls[0]!.context,/Original/);
  assert.equal(calls[0]!.item.agent,'claude-code');
  assert.equal(readFileSync(path,'utf8'),'Original');
  assert.equal('content' in r.jobs[0]!.actions[0]!,false);
  r.jobs[0]!.actions[0]!.path='otro.md';
  await decide(r);
  await assert.rejects(decide(r));
  const end = await wait('done');
  assert.equal(end.jobs[0]!.actions[0]!.status,'done');
  assert.equal(reviews.length,1);
  assert.deepEqual([reviews[0]?.path,reviews[0]?.before,reviews[0]?.content],['nota.md','Original',edit.content]);
  assert.equal(readFileSync(path,'utf8'),edit.content);
  assert.equal(service.hasActiveWork,false);
});

test('Chat @ · ambos llegan al permiso antes de entregar, trabajan en paralelo y no pisan un cambio', async t => {
  const {service, hooks, calls, pending, wait, launch, decide, reviews, path} = fixture(t);
  const permit = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  hooks.authorize = async turn => { if(turn.item.agent === 'claude-code') await permit.promise; };
  hooks.send = async turn => {
    if(calls.length === 2) started.resolve();
    await finish.promise;
    return response([{...edit,content:turn.item.agent}]);
  };
  const run = await launch(duo);
  assert.equal(pending.length,2);
  assert.equal(calls.length,0);
  await assert.rejects(launch(duo));
  await assert.rejects(service.launch('p',run.id,run.jobs));
  permit.resolve();
  await started.promise;
  assert.equal((await service.snapshot('p'))!.jobs.filter(j => j.status==='running').length,2);
  assert.equal(calls.length,2);
  assert.ok(calls.every(c => c.context === calls[0]!.context));
  assert.ok(calls.every(c => c.item.instruction.startsWith('Revisa el texto.')));
  finish.resolve();
  const r = await wait('review');
  await decide(r);
  const end = await wait('done');
  assert.deepEqual(end.jobs.map(j => j.actions[0]?.status),['done','rejected']);
  assert.equal(readFileSync(path,'utf8'),'codex');
  assert.equal(reviews.length,1);
});

test('Chat @ · denegar un cliente antes de la barrera impide ambos envíos',async t=>{
  const f = fixture(t);
  f.hooks.authorize = async turn => { if (turn.item.agent === 'claude-code') throw new Error('no'); };
  await f.launch(duo);
  await f.wait('failed');
  assert.equal(f.calls.length,0);
  assert.equal(f.reviews.length,0);
});

test('Chat automático · una consulta de planificación, reparto editable, ningún lanzamiento implícito', async t => {
  const f = fixture(t);
  f.hooks.send = async turn => turn.prompt.includes('"jobs"')
    ? JSON.stringify({jobs:[{agent:'codex',instruction:'Revisar'}]}) : response();
  await f.service.prepare({...individual,mode:'auto',agent:'claude-code'});
  const r = await f.wait('ready');
  assert.equal(f.calls.length,1);
  assert.equal(r.jobs.length,1);
  assert.equal(f.calls[0]!.item.agent,'claude-code');
  await f.service.launch('p',r.id,[{agent:'codex',instruction:'Revisión corregida'}]);
  await f.wait('done');
  assert.equal(f.calls.length,2);
  assert.match(f.calls[1]!.prompt,/Revisión corregida/);
});

test('Chat · una edición externa al revisar invalida la autorización pendiente',async t=>{
  const f = fixture(t);
  await f.launch();
  const r = await f.wait('review');
  f.hooks.review = async () => {writeFileSync(f.path,'Mi edición');return true;};
  await f.decide(r);
  await f.wait('failed');
  assert.equal(readFileSync(f.path,'utf8'),'Mi edición');
});

test('Chat · denegar en el panel o cerrar el diálogo conserva los originales',async t=>{
  const f=fixture(t);
  f.hooks.review=async()=>false;
  for (const allow of [false,true]) {
    await f.launch();
    await f.decide(await f.wait('review'),allow);
    const r=await f.wait('done');
    assert.equal(r.jobs[0]!.actions[0]!.status,'rejected');
    assert.equal(readFileSync(f.path,'utf8'),'Original');
  }
  assert.equal(f.reviews.length,1);
});

test('Chat · cancelación durante revisión, confirmación tardía y cierre sin aplicación',async t=>{
  const f=fixture(t);
  const close=Promise.withResolvers<boolean>();
  f.hooks.review=()=>close.promise;
  await f.launch();
  const r=await f.wait('review');
  await f.decide(r);
  assert.equal(f.reviews.length,1);
  assert.equal((await f.service.cancel('p',r.id)).status,'cancelling');
  close.resolve(true);
  await f.wait('cancelled');
  assert.equal(readFileSync(f.path,'utf8'),'Original');
  await assert.rejects(f.decide(r));
});

test('Chat · el checkpoint de cuota detiene los encargos sin reproducirlos',async t=>{
  const f=fixture(t);
  f.hooks.send=async ({signal}) => { await delay(5000, null, {signal});return response([edit]); };
  await f.launch(duo);
  await delay(10);
  assert.deepEqual(new Set(f.service.activeQuotaProviders()),new Set(['codex','claude-code']));
  const stopped = await f.service.stopQuotaWork();
  assert.equal(stopped[0]?.outcome,'unconfirmed');
  assert.match((await f.wait('cancelled')).error!,/pudo llegar/);
  assert.equal(f.service.hasActiveWork,false);
});

test('Chat · protege otros proyectos, cambios de raíz, versión previa y envíos revocados',async t=>{
  const f=fixture(t);
  const plan=await f.service.prepare(individual);
  await assert.rejects(f.service.launch('otro',plan.id,plan.jobs));
  writeFileSync(f.path,'Otro texto');
  await assert.rejects(f.service.launch('p',plan.id,plan.jobs));
  f.project.root=tmpdir();
  assert.equal(await f.service.snapshot('p'),null);
  await assert.rejects(f.service.cancel('p',plan.id));
  f.project.root=f.root;
  const next=await f.service.prepare(individual);
  f.hooks.admit=()=>{throw new Error('pausa');};
  await assert.rejects(f.service.launch('p',next.id,next.jobs));
  assert.equal(f.calls.length,0);
});

test('Chat · archivos nuevos y comprobación JSON requieren decisiones distintas',async t=>{
  const f=fixture(t);
  f.hooks.send=async()=>response([{kind:'write',path:'lista.json',content:'[1,2]'}, {kind:'json',path:'lista.json'}]);
  await f.launch();
  const r=await f.wait('review');
  assert.equal(existsSync(join(f.root,'lista.json')),false);
  await f.decide(r);
  await f.decide(await f.wait('review'),true,1);
  assert.equal((await f.wait('done')).jobs[0]?.actions[1]?.result,'JSON válido.');
  assert.equal(f.reviews.length,2);
});

test('Chat · bloquea entradas no seleccionadas, comandos arbitrarios y datos privados',async t=>{
  const f=fixture(t);
  await assert.rejects(f.service.prepare({...individual,files:['../nota.md']}));
  await assert.rejects(f.service.prepare({...individual,prompt:'@Gemini hola',mode:'mentions'}));
  await assert.rejects(f.service.prepare({...individual,prompt:'contacto'+'@'+'example.org'}));
  f.hooks.send=async()=>response([{kind:'shell',path:'nota.md'}]);
  await f.launch();
  await f.wait('failed');
  await f.launch({...individual,files:[]});
  await f.wait('failed');
  f.hooks.send=async()=>response([edit]);
  await f.launch({...individual,files:[]});
  await f.decide(await f.wait('review'));
  await f.wait('failed');
  assert.equal(f.reviews.length,0);
  assert.equal(readFileSync(f.path,'utf8'),'Original');
});

test('Chat · el permiso de un solo uso ignora una concesión persistente del mismo cliente', async t=>{
  const f=fixture(t);
  let asked=0;
  const broker = new ProjectDispatchBroker({
    useDelegationGrant:()=>{throw new Error('No debe reutilizarse');},delegationGrantId:()=>null,
    recordDelegationDecision:(_scope,decision)=>assert.equal(decision,'deny'),
  },async()=>{asked++;return 'deny';});
  const permit=await broker.authorize({
    projectId:'p',projectRoot:f.root,signal:new AbortController().signal,file:'',
    agentId:'codex',model:'modelo',operation:'team-step',account:{key:'a'.repeat(64),label:'Ejemplo'},
    bundle:{sha256:'b'.repeat(64),bytes:48,label:'Ensayo'},
  },{onceOnly:true});
  assert.equal(permit,null);
  assert.equal(asked,1);
});

test('Chat · reserva compartida con Directo incluso con otro identificador para la misma carpeta', async t => {
  const f = fixture(t);
  const acquire = () => f.queue.acquireLease({workspaceId:'otro', projectRoot:f.root, agentId:'desktop:codex',
    runId:'otro-id',ttlMs:15000});
  const lease = acquire();
  await f.launch();
  assert.match((await f.wait('failed')).error!, /reservar/);
  assert.equal(f.pending.length,0);
  f.queue.releaseLease(lease);
  f.hooks.review = async () => {
    assert.throws(acquire);
    return true;
  };
  await f.launch();
  await f.decide(await f.wait('review'));
  await f.wait('done');
  f.queue.releaseLease(acquire());
});
