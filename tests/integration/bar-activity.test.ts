import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BarActivityFeed, type BarActivity } from '../../apps/desktop/src/main/governance/bar-activity.ts';
import { desktopCheckpointAdmission } from '../../apps/desktop/src/main/quota-checkpoint-admission.ts';
import type { InboxRequest } from '../../packages/contracts/src/chat-inbox.ts';
import { ChatInboxService } from '../../packages/core/src/chat-inbox-service.ts';
import { ChatWorkService, type ChatWorkTurn } from '../../packages/core/src/chat-work-service.ts';
import { notifyProjectTurn } from '../../packages/core/src/project-provider-turn.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

function fixture(t: TestContext) {
  const dataRoot = mkdtempSync(join(tmpdir(),'arconte-bar-'));
  t.after(() => rmSync(dataRoot,{recursive:true,force:true,maxRetries:3}));
  const project = {id:'p',root:join(dataRoot,'atlas'),name:'Atlas'};
  mkdirSync(project.root);
  const queue = new WorkQueueService(dataRoot);
  const feed = new BarActivityFeed();
  const events: Array<BarActivity|null> = [];
  feed.subscribe(data => events.push(data));
  const calls: ChatWorkTurn[] = [];
  const hooks = {
    before: async () => {},
    answer: async () => 'La propuesta está lista.\n\n¿Cuál es tu color favorito?',
    review: async () => false,
  };
  const runtime = {
    dataRoot, queue,
    project() { return { ...project }; },
    admission: () => () => {},
    async execute(turn: ChatWorkTurn) {
      await hooks.before();
      await turn.ready(turn.signal);
      turn.sending();
      calls.push(turn);
      return hooks.answer();
    },
  };
  const chat = new ChatInboxService({
    ...runtime,
    cipher: {isAvailable:()=>true,encrypt:value=>Buffer.from(value),decrypt:b=>b.toString()},
    observe(id,projectId,turn) { feed.inbox(chat, id, projectId, turn, projectId ? project.name : undefined); },
  });
  const work = new ChatWorkService({
    ...runtime, review: () => hooks.review(),
    observe(snapshot, name) { feed.work(work, snapshot, name); },
  });
  const input: InboxRequest = {id:randomUUID(),projectId:null,client:'codex',dispatchId:randomUUID(),text:'Revisa el diseño.'};
  async function wait(status: BarActivity['status']) {
    for (let i=0;i<100;i++) {
      const current=feed.list()[0];
      if (current?.status===status) return current;
      await delay(5);
    }
    assert.fail('Missing status '+status);
  }
  return { project, feed, events, calls, hooks, chat, work, input, wait };
}

test('Barra · responde una sola vez al turno y modelo actuales del chat local', async t => {
  const f = fixture(t);
  f.feed.subscribe(() => { throw new Error('panel closed'); });
  await f.chat.send({...f.input,effort:'high'});
  assert.deepEqual(f.events.map(e => e?.status), ['running','question']);
  const event = f.feed.list()[0]!;
  assert.equal(event.canReply,true);
  assert.equal(event.text,'¿Cuál es tu color favorito?');
  assert.equal(event.threadId,f.input.id);
  assert.equal(event.projectId,null);
  assert.equal(event.agent,'codex');
  assert.notEqual(event.id,f.input.dispatchId);
  assert.equal(await f.feed.reply(event.id,'/plugins'),'refused');
  assert.equal(await f.feed.reply(event.id,'@all Contesta'),'refused');
  assert.equal(await f.feed.reply(event.id,'x'.repeat(8001)),'refused');
  desktopCheckpointAdmission.bind(() => true);
  try { assert.equal(await f.feed.reply(event.id,'Azul'),'refused'); }
  finally { desktopCheckpointAdmission.bind(() => false); }
  assert.equal(f.calls.length,1);
  f.hooks.answer=async ()=>'Anotado.';
  const reply=f.feed.reply(event.id,'Azul');
  assert.equal(await f.feed.reply(event.id,'Otra vez'),'refused');
  assert.equal(await reply,'completed');
  assert.equal(await f.feed.reply(event.id,'Otra vez'),'refused');
  const current = f.feed.list();
  assert.equal(current.length,1);
  assert.equal(current[0]?.status,'succeeded');
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1]!.item.effort,'high');
  assert.equal(f.calls[1]!.item.model,f.calls[0]!.item.model);
  assert.equal(JSON.parse(f.calls[1]!.context).conversation[0].output,'La propuesta está lista.\n\n¿Cuál es tu color favorito?');
  assert.equal((await f.chat.list())[0]?.turns[1]?.text,'Azul');
});

test('Barra · una pregunta de grupo dirige la respuesta solo al autor seleccionado', async t => {
  const f=fixture(t);
  await f.chat.send({...f.input,text:'@all Revisen el encabezado.',members:[
    {client:'codex',model:'gpt-test'}, {client:'claude',model:'claude-test'},
  ]});
  assert.equal(f.feed.list().length,2);
  const one = f.feed.list().find(e=>e.agent==='claude-code')!;
  const two = f.feed.list().find(e=>e.agent==='codex')!;
  assert.equal(await f.feed.reply(one.id,'Turquesa'),'completed');
  assert.equal(await f.feed.reply(two.id,'Azul'),'refused');
  assert.equal(f.calls.length,3);
  assert.equal(f.calls[2]!.item.agent,'claude-code');
  assert.equal(f.calls[2]!.item.model,'claude-test');
});

test('Barra · mover, quitar o sustituir la carpeta invalida la respuesta antigua', async t => {
  const f = fixture(t);
  await f.chat.send({...f.input,projectId:'p'});
  const event = f.feed.list()[0]!;
  assert.equal(event.projectLabel,'Atlas');
  renameSync(f.project.root, f.project.root+'-otra');
  mkdirSync(f.project.root);
  assert.equal(await f.feed.reply(event.id,'Azul'),'refused');
  await f.chat.move(f.input.id,null);
  await f.chat.move(f.input.id,'p');
  assert.equal(f.feed.list().length,0);
  assert.equal(await f.chat.replyTo(f.input.id,'p',f.input.dispatchId,'Azul'),'refused');
  await f.chat.send({...f.input,projectId:'p',dispatchId:randomUUID()});
  f.feed.forgetProject('p');
  assert.equal(f.feed.list().length,0);
  assert.equal(f.calls.length,2);
});

test('Barra · distingue rechazo previo, pérdida de respuesta y cierre durante la ejecución', async t => {
  const f=fixture(t);
  await f.chat.send(f.input);
  f.hooks.before=async () => { throw new Error('private denial'); };
  assert.equal(await f.feed.reply(f.feed.list()[0]!.id,'Azul'),'refused');
  assert.equal(f.feed.list()[0]?.status,'failed');
  assert.equal(f.calls.length,1);
  f.hooks.before=async()=>{};
  await f.chat.send({...f.input,dispatchId:randomUUID()});
  f.hooks.answer=async()=>{ throw new Error('private trace'); };
  assert.equal(await f.feed.reply(f.feed.list()[0]!.id,'Morado'),'uncertain');
  assert.doesNotMatch(JSON.stringify(f.events), /private/);
  const running=f.chat.send({...f.input, dispatchId:randomUUID()});
  f.feed.clear();
  await running;
  assert.deepEqual(f.feed.list(),[]);
});

test('Barra · pregunta final o formulario verificado, sin citas, ejemplos, enlaces ni credenciales', async t => {
  const f=fixture(t);
  const form='~~~arconte-form\n'+JSON.stringify({
    version:1,id:'form',title:'Decisión',fields:[{id:'description',label:'Descripción',type:'text'}],
  })+'\n~~~';
  const cases: [string,'question'|'succeeded'][]=[
    ['¿Hay una duda?\nY otra cosa.','succeeded'],['> ¿Qué sigue?','succeeded'],
    ['~~~\n¿Esto es un ejemplo?\n~~~','succeeded'],['¿Esto **sí**?','succeeded'],
    ['¿Abro [el enlace](https://example.invalid)?','succeeded'],['¿Continuamos?','question'],
    ['Can we continue?','question'],[form,'question'],
  ];
  for(const [output,status] of cases){
    const id=randomUUID();
    const turn={id,provider:'antigravity' as const, projectId:'p', model:'test-model', output};
    notifyProjectTurn(n => f.feed.project(n), {...turn,status:'running'});
    notifyProjectTurn(n => f.feed.project(n), {...turn,status:'completed'});
    const result=f.feed.list()[0]!;
    assert.equal(result.status,status,output);
    assert.equal(result.canReply,false);
    if(output===form) assert.equal(result.text,'Decisión\nDescripción');
  }
  const structured={id:randomUUID(),provider:'codex' as const,projectId:'p',model:'test',output:form};
  notifyProjectTurn(n=>f.feed.project(n),{...structured,status:'running'});
  notifyProjectTurn(n=>f.feed.project(n),{...structured,status:'completed'},true,async()=> 'completed' as const);
  assert.equal(f.feed.list()[0]?.status,'question');
  assert.equal(f.feed.list()[0]?.canReply,false);
  const n={id:randomUUID(),provider:'claude' as const,projectId:'p',model:'test',output:['password','test-value'].join('=')};
  notifyProjectTurn(x=>f.feed.project(x),{...n,status:'running'});
  notifyProjectTurn(x=>f.feed.project(x),{...n,status:'completed'});
  assert.equal(f.feed.list()[0]?.text,'');
});

test('Barra · descartar la tarea y el reparto por menciones libera el cierre sin enviar nada', async t => {
  const { work, calls, feed, project } = fixture(t);
  const request = { projectId: project.id, agent: 'codex' as const, files: [] };
  const first = await work.prepare({ ...request, mode: 'individual',
    prompt: 'Revisa el formulario de acceso y propón un cambio para que el error sea claro.' });
  assert.equal(first.status, 'ready');
  assert.equal(work.hasActiveWork, true);
  assert.equal((await work.cancel(project.id, first.id)).status, 'cancelled');
  assert.equal(work.hasActiveWork, false);

  const next = await work.prepare({ ...request, mode: 'mentions',
    prompt: 'Revisa el acceso en móvil. @Codex revisa el foco del teclado. @Claude comprueba los mensajes de error.' });
  assert.notEqual(next.id, first.id);
  assert.equal(next.status, 'ready');
  assert.deepEqual(next.jobs.map(job => [job.agent, job.instruction]), [
    ['codex', 'Revisa el acceso en móvil.\n\nrevisa el foco del teclado.'],
    ['claude-code', 'Revisa el acceso en móvil.\n\ncomprueba los mensajes de error.'],
  ]);
  await assert.rejects(work.cancel(project.id, first.id));
  assert.deepEqual(await work.snapshot(project.id), next);
  assert.equal(work.hasActiveWork, true);
  assert.deepEqual(work.activeQuotaProviders(), []);
  assert.equal((await work.cancel(project.id, next.id)).status, 'cancelled');
  assert.equal(work.hasActiveWork, false);
  assert.deepEqual(work.collectQuotaWork(), []);
  assert.deepEqual(calls, []);
  assert.deepEqual(feed.list(), []);
});

test('Barra · revisión ligada a la acción, una denegación no autoriza la siguiente', async t => {
  const f=fixture(t);
  const path=join(f.project.root,'a.txt');
  writeFileSync(path,'Original');
  f.hooks.answer=async()=>JSON.stringify({summary:'Revisa los dos archivos.',actions:[
    {kind:'write',path:'a.txt',content:'A'}, {kind:'write',path:'b.txt',content:'B'},
  ]});
  let requests=0;
  f.hooks.review=async()=>{requests++;return false;};
  const plan=await f.work.prepare({projectId:'p',mode:'individual',agent:'codex',files:['a.txt'],prompt:'Revisa los textos.'});
  await f.work.launch('p',plan.id,plan.jobs);
  const first=await f.wait('review');
  assert.equal(first.canReview,true);
  assert.equal(await f.feed.review(first.id),true);
  const second=await f.wait('review');
  assert.notEqual(first.id,second.id);
  assert.equal(await f.feed.review(first.id),false);
  assert.equal(requests,1);
  assert.equal(readFileSync(path,'utf8'),'Original');
  await f.work.cancel('p',plan.id);
  assert.equal(await f.feed.review(second.id),false);
  assert.equal(requests,1);
  assert.equal(f.feed.list()[0]?.status,'cancelled');
});
