import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxRequest } from '../../packages/contracts/src/chat-inbox.ts';
import { ChatInboxService } from '../../packages/core/src/chat-inbox-service.ts';
import type { ChatWorkTurn } from '../../packages/core/src/chat-work-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

function fixture(t: TestContext) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-inbox-'));
  t.after(() => rmSync(dataRoot, { recursive:true, force:true, maxRetries:3 }));
  const root = join(dataRoot, 'p');
  mkdirSync(root);
  const registered = { id:'p', name:'Atlas', root };
  const path = join(dataRoot, 'chat-inbox-v1.json');
  const source = join(root, 'nota.md');
  writeFileSync(source, 'Revisión verde');
  const queue = new WorkQueueService(dataRoot);
  const calls: { turn: ChatWorkTurn; standalone: boolean }[] = [];
  const hooks = {
    cipher: true, admitted: true, allowed:true,
    before: async (_turn: ChatWorkTurn) => {},
    received: async (_turn: ChatWorkTurn) => 'Respuesta de prueba',
  };
  const open = () => new ChatInboxService({
    dataRoot, queue,
    cipher: { isAvailable: () => hooks.cipher, encrypt: clear => Buffer.from(clear), decrypt: bytes => bytes.toString() },
    admission: () => () => assert.ok(hooks.admitted),
    project(id) {
      assert.equal(id, registered.id);
      return registered;
    },
    async execute(turn, standalone) {
      await hooks.before(turn);
      if (!hooks.allowed) throw new Error('No autorizado');
      await turn.ready(turn.signal);
      turn.sending();
      calls.push({turn,standalone});
      return await hooks.received(turn);
    },
  });
  const input: InboxRequest = {
    id: randomUUID(), dispatchId: randomUUID(), projectId: null, client: 'codex', text: 'Resume la propuesta.',
  };
  return { dataRoot, input, path, source, registered, hooks, queue, calls, service: open(), open };
}

test('Chat local · conserva el esfuerzo al reabrir y no reutiliza el identificador si cambia', async t => {
  const f = fixture(t);
  for (const effort of ['ultracode', 'High', '', 'high --tools', null, 1, ['low']]) {
    await assert.rejects(f.service.send({...f.input, effort} as InboxRequest), /esfuerzo/);
  }
  await assert.rejects(f.service.send({...f.input, client:'claude', model:'claude-haiku-4-5', effort:'high'}), /esfuerzo/);
  assert.equal(f.calls.length, 0);
  const input = {...f.input, effort:'high' as const};
  await f.service.send(input);
  const reopened = f.open();
  assert.equal((await reopened.send(input)).turns[0]?.effort, 'high');
  await assert.rejects(reopened.send({...input, effort:'low'}), /cambiaron/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]?.turn.item.effort, 'high');
  await reopened.send({...input, client:'claude', effort:'max', dispatchId:randomUUID()});
  assert.equal(f.calls[1]?.turn.item.effort, 'max');
  assert.match(f.calls[1]!.turn.prompt, /^Estás en ARCONTE, .*@menciones/);
  assert.ok(f.calls[1]!.turn.prompt.endsWith(f.calls[1]!.turn.item.instruction));
  assert.ok(!f.calls[1]?.turn.context.includes('"effort"'));
});

test('Chat local · una respuesta grande conserva líneas literales pertinentes sin rebasar la ventana ni cruzar proyectos', async t => {
  const f = fixture(t);
  const fact = 'El módulo orbital admite cinco informes.';
  f.hooks.received = async () => 'Material ajeno a la pregunta.\n'.repeat(510) + fact;
  await f.service.send(f.input);
  const follow = { ...f.input,text:'¿Cuántos informes admite el módulo orbital?',dispatchId:randomUUID() };
  await f.service.send(follow);
  const payload = f.calls[1]!.turn.context;
  assert.ok(Buffer.byteLength(payload) <= 12*1024);
  assert.match(payload,/contexto incompleto/);
  assert.ok(payload.includes(fact));
  assert.doesNotMatch(payload,/Material ajeno/);
  await f.service.move(f.input.id,'p');
  await f.service.send({...follow,projectId:'p',dispatchId:randomUUID()});
  assert.deepEqual(JSON.parse(f.calls[2]!.turn.context).conversation,[]);
});

test('El favorito de un chat sobrevive a un turno, un traslado y la reapertura, sin llamadas adicionales',async t=>{
  const f=fixture(t);
  const row=await f.service.send(f.input);
  await assert.rejects(f.service.favorite(row.id,1 as never));
  await assert.rejects(f.service.favorite(randomUUID(),true));
  const star=await f.service.favorite(row.id,true);
  assert.deepEqual(star,{...row,favorite:true});
  await f.service.send({...f.input,dispatchId:randomUUID(),text:'Continúa.'});
  await f.service.move(row.id,'p');
  const reopened=f.open();
  assert.equal((await reopened.list())[0]?.favorite,true);
  assert.equal((await reopened.favorite(row.id,false)).favorite,undefined);
  assert.equal(f.calls.length,2);
});

test('Chat libre · no registra proyectos, sella el directorio privado y recupera el historial cifrado sin repetir el envío', async t => {
  const f = fixture(t);
  f.hooks.before = async turn => { assert.deepEqual(readdirSync(turn.project.root), []); };
  const row = await f.service.send(f.input);
  assert.equal(row.turns[0]?.status, 'completed');
  assert.equal(row.projectId, null);
  assert.equal(row.title, f.input.text);
  assert.ok(f.calls[0]?.standalone);
  assert.ok(!existsSync(f.calls[0]!.turn.project.root));
  assert.ok(!existsSync(join(f.dataRoot, 'acp', 'workspace-v1.json')));
  assert.equal(JSON.parse(readFileSync(f.path,'utf8')).format, 'arconte-encrypted-store');
  assert.ok(!readFileSync(f.path,'utf8').includes(f.input.text));
  const restart = f.open();
  assert.deepEqual(await restart.list(), [row]);
  assert.deepEqual(await restart.send(f.input), row);
  await assert.rejects(restart.send({...f.input,text:'Otro mensaje'}));
  assert.equal(f.calls.length,1);
});

test('Chat libre · cuatro pares recientes, copia aislada y corte estricto de contexto en cada traslado', async t => {
  const f = fixture(t);
  for (let i=0;i<6;i++) {
    await f.service.send({...f.input,text:'Paso '+i,dispatchId:randomUUID()});
  }
  const context = JSON.parse(f.calls[5]!.turn.context);
  assert.equal(context.conversation.length,4);
  assert.equal(context.conversation[0].text,'Paso 1');
  const moved = await f.service.move(f.input.id,'p');
  assert.equal(moved.turns.length,6);
  assert.equal(moved.projectId,'p');
  assert.equal(f.calls.length,6);
  await assert.rejects(f.service.send({...f.input,dispatchId:randomUUID()}));
  const project = {...f.input,projectId:'p',dispatchId:randomUUID(),client:'claude' as const};
  await f.service.send({...project,file:'nota.md'});
  assert.deepEqual(JSON.parse(f.calls[6]!.turn.context), {conversation:[],document:{name:'nota.md',text:'Revisión verde'}});
  assert.equal(f.calls[6]!.standalone,false);
  assert.equal(f.calls[6]!.turn.item.agent,'claude-code');
  await f.service.send({...project,dispatchId:randomUUID()});
  assert.ok(!f.calls[7]!.turn.context.includes('Revisión verde'));
  assert.ok(!readFileSync(f.path,'utf8').includes('Revisión verde'));
  const restart = f.open();
  await restart.move(f.input.id,null);
  await restart.send({...f.input,dispatchId:randomUUID()});
  assert.equal(JSON.parse(f.calls[8]!.turn.context).conversation.length,0);
});

test('Chat libre · copia los mensajes locales sin sesión, envío ni contexto importado y rechaza copias parciales', async t => {
  const f = fixture(t);
  const row = { text:'Propuesta previa',client:'codex' as const,output:'Ejemplo anterior' };
  await assert.rejects(f.service.importThread(f.input.id,null,Array(21).fill(row)));
  await assert.rejects(f.service.importThread(f.input.id,'p',[row,{...row,output:'a'.repeat(32001)}]));
  assert.deepEqual(await f.service.list(),[]);
  const imported = await f.service.importThread(f.input.id,null,[{...row,...{sessionId:'no confiable',account:'prueba'}}]);
  assert.equal(imported.turns[0]?.imported,true);
  assert.ok(!('sessionId' in imported.turns[0]!) && !('account' in imported.turns[0]!));
  await assert.rejects(f.service.importThread(f.input.id,null,[row]));
  assert.equal(f.calls.length,0);
  await f.service.send(f.input);
  assert.ok(!f.calls[0]!.turn.context.includes(row.output));
});

test('Chat libre · rechaza adjuntos sin proyecto, proyectos inexistentes, rutas ajenas y datos privados antes del turno', async t => {
  const f = fixture(t);
  await assert.rejects(f.service.send({...f.input,file:'nota.md'}));
  await assert.rejects(f.service.send({...f.input,projectId:'desconocido'}));
  await assert.rejects(f.service.send({...f.input,projectId:'p',file:'../nota.md'}));
  await assert.rejects(f.service.send({...f.input,text:'ana'+'@'+'example.org'}));
  await assert.rejects(f.service.send({...f.input,model:'../otro'}));
  await assert.rejects(f.service.send({...f.input,client:'otro' as 'codex'}));
  assert.deepEqual(await f.service.list(),[]);
  assert.equal(f.calls.length,0);
});

test('Chat libre · vuelve a comprobar fuente, cuota y carpeta antes de transmitir', async t => {
  const f = fixture(t);
  f.hooks.before = async () => writeFileSync(f.source,'Cambio');
  const result = await f.service.send({...f.input,projectId:'p',file:'nota.md'});
  assert.equal(result.turns.at(-1)?.status,'failed');
  f.hooks.before = async () => { f.hooks.admitted=false; };
  assert.equal((await f.service.send({...f.input,projectId:'p',dispatchId:randomUUID()})).turns.at(-1)?.status,'failed');
  f.hooks.admitted=true;
  renameSync(f.registered.root,join(f.dataRoot,'antiguo'));
  mkdirSync(f.registered.root);
  await assert.rejects(f.service.send({...f.input,projectId:'p',dispatchId:randomUUID()}));
  assert.equal(f.calls.length,0);
});

test('Chat libre · no revela respuestas tras revocación, no repite ni sustituye el permiso', async t => {
  const f = fixture(t);
  f.hooks.received = async () => { f.hooks.admitted=false; return 'No divulgar'; };
  const result = await f.service.send(f.input);
  assert.equal(result.turns[0]?.status,'failed');
  assert.equal(result.turns[0]?.output,'');
  f.hooks.admitted=true;
  f.hooks.allowed=false;
  assert.deepEqual(await f.service.send(f.input), result);
  assert.equal((await f.service.send({...f.input,dispatchId:randomUUID()})).turns.at(-1)?.status,'failed');
  assert.equal(f.calls.length,1);
});

for (const via of ['cancelar','cuota']) test('Chat libre · detiene un turno por '+via+' sin moverlo ni repetirlo', async t => {
  const f = fixture(t);
  const wait = Promise.withResolvers<void>();
  f.hooks.before = async turn => {
    wait.resolve();
    await new Promise<void>(resolve => turn.signal.addEventListener('abort',()=>resolve(),{once:true}));
  };
  const task = f.service.send(f.input);
  await wait.promise;
  assert.equal(f.service.hasActiveWork,true);
  assert.equal((await f.service.list())[0]?.turns[0]?.status,'running');
  assert.equal((await f.service.send(f.input)).turns[0]?.status,'running');
  await assert.rejects(f.service.move(f.input.id,'p'));
  await assert.rejects(f.service.send({...f.input,dispatchId:randomUUID()}));
  if (via === 'cancelar') await f.service.cancel(f.input.id);
  else {
    assert.deepEqual(f.service.activeQuotaProviders(),['codex']);
    assert.equal((await f.service.stopQuotaWork())[0]?.outcome,'unconfirmed');
  }
  const result = await task;
  assert.equal(result.turns[0]?.status,'cancelled');
  assert.equal(f.service.hasActiveWork,false);
  assert.equal(f.calls.length,0);
  assert.deepEqual(await f.open().send(f.input),result);
});

test('Chat libre · una entrega interrumpida se conserva como incierta al volver a abrir', async t => {
  const f = fixture(t);
  f.hooks.before = async () => {
    const recovered = await f.open().send(f.input);
    if (recovered.turns.at(-1)?.status !== 'failed') throw new Error('repetido');
  };
  assert.equal((await f.service.send(f.input)).turns[0]?.status,'completed');
  assert.equal(f.calls.length,1);
});

test('Chat libre · nunca recurre a texto plano y preserva un historial alterado o enlazado', async t => {
  const f=fixture(t);
  f.hooks.cipher=false;
  await assert.rejects(f.service.send(f.input),/cifrado/);
  assert.ok(!existsSync(f.path));
  f.hooks.cipher=true;
  writeFileSync(f.path,'{}');
  await assert.rejects(f.open().send(f.input));
  assert.equal(readFileSync(f.path,'utf8'),'{}');
  linkSync(f.path,join(f.dataRoot,'doble'));
  await assert.rejects(f.open().list());
  assert.equal(f.calls.length,0);
});

const members: NonNullable<InboxRequest['members']> = [
  {client:'codex',model:'gpt-6.3-astra'}, {client:'claude',model:'claude-opus-5-5'}, {client:'claude',model:'claude-haiku-4-5'},
];
test('Chat de grupo · conserva el rechazo total y distingue los resultados inciertos sin reintentar',async t=>{
  const {service,hooks,input,calls,open}=fixture(t);
  hooks.allowed=false;
  const request={...input,text:'@all Revisen el plan',members};
  const blocked=await service.send(request);
  assert.equal(blocked.turns.length,members.length);
  assert.ok(blocked.turns.every(x=>x.status==='failed' && x.notSent));
  assert.deepEqual(await open().send(request),blocked);
  assert.equal(calls.length,0);
  hooks.allowed=true;
  hooks.received=async()=>{throw new Error('Sin respuesta');};
  const uncertain=await service.send({...request,dispatchId:randomUUID()});
  assert.ok(uncertain.turns.slice(-members.length).every(x=>x.status==='failed' && !x.notSent));
  assert.equal(calls.length,members.length);
});
test('Chat de grupo · envío concurrente, contexto común, acuse individual y cambio de modelo', async t => {
  const { service, input, hooks, open, calls } = fixture(t);
  const barrier = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  hooks.received = async turn=>{
    assert.equal(turn.textConsent, true, 'Un grupo también respeta «Permitir siempre».');
    if (calls.length===3) started.resolve();
    await barrier.promise;
    return 'Respuesta de '+turn.item.model;
  };
  const r = {...input,text:'@ALL Explica el proceso.',members};
  const result = service.send(r);
  await Promise.race([started.promise,result]);
  assert.equal(calls.length,3);
  assert.ok(calls.every(c=>c.turn.item.instruction==='Explica el proceso.' && c.turn.context===calls[0]!.turn.context));
  const active=(await service.list())[0]!;
  assert.ok(active.turns.every(x=>x.groupId===r.dispatchId && x.status==='running'));
  await assert.rejects(service.move(input.id,'p'));
  barrier.resolve();
  const completed=await result;
  assert.deepEqual(completed.turns.map(x=>x.status),['completed','completed','completed']);
  assert.deepEqual(await open().send(r),completed);
  await assert.rejects(service.send({...r,members:members.slice(1)}));
  assert.equal(calls.length,3);
  hooks.received=async()=> 'Resumen';
  const next=await service.send({...input,text:'Ahora compara.',dispatchId:randomUUID(),model:'gpt-6.2-astra'});
  assert.deepEqual(next.members,members);
  assert.deepEqual(JSON.parse(calls[3]!.turn.context).conversation.map((c:InboxRequest)=>c.model),members.map(m=>m.model));
});
test('Chat de grupo · selección explícita, sin repetición de entregas parciales',async t=>{
  const {service,hooks,input,calls}=fixture(t);
  const r={...input,text:'@all dame ideas'};
  for (const bad of [[],members.slice(0,1),[...members,...members],Array(7).fill(members[0])]) {
    await assert.rejects(service.send({...r,members:bad}));
  }
  await assert.rejects(service.send({...r,text:'@all',members}));
  assert.equal(calls.length,0);
  hooks.before=async turn=>{if(turn.item.agent==='codex') throw new Error('No disponible');};
  const next=await service.send({...r,members});
  assert.deepEqual(next.turns.map(x=>x.status),['failed','completed','completed']);
  assert.deepEqual(next.turns.map(x=>x.notSent),[true,undefined,undefined]);
  assert.deepEqual(await service.send({...r,members}),next);
  assert.equal(calls.length,2);
});
