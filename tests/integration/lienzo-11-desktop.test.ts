import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bruma } from '../fixtures/lienzo-11/bruma.ts';
import { createLienzo11, type Lienzo11Deps } from '../../apps/desktop/src/main/lienzo-11/service.ts';
import { ProjectEditorService } from '../../packages/core/src/project-editor-service.ts';
import { deviceBridge11 } from '../../apps/desktop/src/main/lienzo-11/devices.ts';
import { chatHeader } from '../../packages/core/src/lienzo-11-chat.ts';
import type { Connection11, Runner11 } from '../../packages/core/src/lienzo-11-direct.ts';
import { brumaWork, writeUnited } from '../../packages/core/src/lienzo-11-document.ts';
import type { ProjectDispatchRequest } from '../../packages/core/src/project-dispatch-broker.ts';
import type { Version11 } from '../../packages/core/src/lienzo-11-project.ts';
import { qrImage11, qrModules } from '../../packages/core/src/lienzo-11-qr.ts';

const { decodeQR } = createRequire(import.meta.url)('../../design/lienzo-11/qr-reader.cjs') as { decodeQR(modules: number[][]): string };
const read = (name: string) => 'data:image/webp;base64,' +
  readFileSync(new URL('../../apps/desktop/src/main/lienzo-11/recursos/' + name, import.meta.url)).toString('base64');
const source = { template: bruma.prototypes[0]!, brand: bruma.brand,
  assets: { 'recursos/marca.webp': read('marca.webp'), 'recursos/lago.webp': read('lago.webp') } };
const work = brumaWork({ prototype: source.template, groups: {}, locks: [] }, source);
const design = (name: string) => writeUnited({ ...work, doc: { ...work.doc, name } }, source);
const page = work.doc.start;
const prompt = chatHeader + '\n' + JSON.stringify({ editables: { 'Texto 1': 'Iniciar sesión' }, peticion: 'Cambia el texto del botón.' });

function setup(t: TestContext, options: Partial<Lienzo11Deps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-11-desktop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'proyecto');
  mkdirSync(folder);
  const dataRoot = join(root, 'state');
  mkdirSync(dataRoot);
  const projects = [{ id: 'uno', name: 'Uno', root: folder as string | null }, { id: 'dos', name: 'Dos', root: folder }];
  const requests: ProjectDispatchRequest[] = [];
  const seen = { allow: true, permits: 0, opened: 0, previews: [] as number[] };
  const run: Runner11 = async input => {
    const permit = await input.authorizeDispatch({ key: 'a'.repeat(64), label: 'cuenta' }, input.signal, undefined, input.model);
    if (!permit) throw Error('No se autorizó el envío.');
    input.beforeSend();
    permit();
    return { model: input.model, session: input.resume ?? 'hilo', output: '{"changes":{"Texto 1":"Entrar"}}' };
  };
  const service = createLienzo11({
    dataRoot, source, getProjects: () => projects,
    cipher: { isAvailable: () => true, encrypt: text => Buffer.from(text).reverse(), decrypt: data => Buffer.from(data).reverse().toString() },
    authorize: async request => { requests.push(request); return seen.allow ? () => { seen.permits++; } : null; },
    openClients: () => {
      seen.opened++;
      return { clients: () => [{ id: 'claude', name: 'Cliente', available: true, models: [{ id: 'modelo', name: 'Modelo' }] }], catalog: async () => [], run };
    },
    protectedProfile: async () => {},
    preview: async (_doc, width) => { seen.previews.push(width); },
    previewMarkup: async (_page, _picked, width) => { seen.previews.push(width); },
    devices: deviceBridge11(source, true),
    editor: new ProjectEditorService(dataRoot, { resolveProjectRoot: id => projects.find(p => p.id === id)?.root ?? null }),
    capture: async (_html, width) => ({ image: '', width, height: 1, boxes: [] }),
    ...options,
  });
  t.after(() => service.close());
  const open = (id = 'uno', owner = 1) => {
    const { session } = service.start(owner, id);
    return { session, call: <T = unknown>(method: string, ...args: unknown[]) => service.call(owner, session, method, args) as Promise<T> };
  };
  return { service, open, projects, requests, seen, dataRoot };
}

test('LIENZO 1.1 en el escritorio · solo responde a la apertura vigente y a operaciones conocidas', async t => {
  const { service, open, projects } = setup(t);
  assert.throws(() => service.start(1, 'otro'), /no está registrado/);
  assert.throws(() => service.start(1, { id: 'uno' }), /no está registrado/);
  const first = open('uno');
  assert.deepEqual(await first.call('projects'), [{ id: 'uno', name: 'Uno', kind: 'arconte' }]);
  await assert.rejects(service.call(2, first.session, 'projects', []), /ya no está activo/);
  await assert.rejects(service.call(1, randomUUID(), 'projects', []), /ya no está activo/);
  for (const method of ['create', 'constructor', 'toString', '__proto__', 'start']) await assert.rejects(first.call(method), /Parámetros/);
  await assert.rejects(service.call(1, first.session, 'projects', 'x'), /Parámetros/);
  await assert.rejects(first.call('versions', 'a', 'b', 'c', 'd'), /Parámetros/);
  const second = open('dos');
  await assert.rejects(first.call('projects'), /ya no está activo/);
  service.stop(1, first.session);
  assert.equal((await second.call<{ id: string }[]>('projects'))[0]!.id, 'dos');
  projects.splice(1, 1);
  await assert.rejects(second.call('versions', 'dos'), /no está registrado/);
  service.release(1);
  await assert.rejects(second.call('projects'), /ya no está activo/);
});

test('LIENZO 1.1 en el escritorio · versiones y borradores quedan separados por proyecto', async t => {
  const { open, dataRoot } = setup(t);
  const one = open('uno');
  await assert.rejects(one.call('backup', design('Sin leer'), page), /copia local/);
  assert.equal(await one.call('recover'), null);
  await one.call('backup', design('Borrador de Uno'), page);
  const version = await one.call<Version11>('save', 'uno', design('Guardado'));
  assert.equal(version.revision, 1);
  await assert.rejects(one.call('save', 'dos', design('Ajeno')), /El proyecto cambió/);
  await assert.rejects(one.call('open', 'dos', version.documentId, 1), /El proyecto cambió/);

  const two = open('dos');
  assert.equal(await two.call('recover'), null);
  assert.deepEqual(await two.call('versions', 'dos'), []);

  const again = open('uno');
  assert.equal((await again.call<{ raw: string }>('recover')).raw, design('Borrador de Uno'));
  const next = await again.call<Version11>('save', 'uno', design('Segunda'), { documentId: version.documentId, revision: 1 });
  assert.equal(next.revision, 2);
  await assert.rejects(again.call('save', 'uno', design('Tercera'), { documentId: version.documentId, revision: 1 }), /versión más reciente/);
  assert.equal((await again.call<{ raw: string }>('open', 'uno', version.documentId, 1)).raw, design('Guardado'));
  await again.call('clearBackup');
  assert.equal(await again.call('recover'), null);
  // Las versiones usan el registro de artefactos del producto, que entra en la copia de seguridad.
  assert(existsSync(join(dataRoot, 'artifacts')));
});

test('LIENZO 1.1 en el escritorio · una copia que termina tarde no se guarda en otra apertura', async t => {
  const gate = Promise.withResolvers<void>();
  const { open } = setup(t, { protectedProfile: () => gate.promise });
  const first = open('uno');
  await first.call('recover');
  const late = first.call('backup', design('Tardía'), page);
  const again = open('uno');
  gate.resolve();
  await assert.rejects(late, /documento cambió/);
  assert.equal(await again.call('recover'), null);
});

test('LIENZO 1.1 en el escritorio · cada envío pide el permiso del producto con la huella exacta', async t => {
  const { open, requests, seen, service } = setup(t);
  const studio = open('uno');
  assert.equal(seen.opened, 0, 'abrir el estudio no toca los clientes');
  const scope = randomUUID();
  const choose = () => studio.call<Connection11>('choose', 'claude', 'modelo', scope);
  const send = (c: Connection11) => studio.call<{ output: string; connection: Connection11 }>('send',
    { scope, ticket: c.ticket, prompt, purpose: 'chat', consent: true });
  const answer = await send(await choose());
  assert.match(answer.output, /Entrar/);
  assert.equal(answer.connection.turns, 1);
  assert.equal(seen.permits, 1);
  const [request] = requests;
  assert.equal(request!.operation, 'team-step');
  assert.equal(request!.projectId, 'uno');
  assert.equal(request!.agentId, 'claude-code');
  assert.deepEqual(request!.bundle, { sha256: createHash('sha256').update(prompt).digest('hex'), bytes: Buffer.byteLength(prompt), label: 'Encargo de LIENZO 1.1' });
  await send(answer.connection);
  assert.equal(requests[1]!.sessionId, 'hilo');

  seen.allow = false;
  await assert.rejects(send(await choose()), /No se autorizó/);
  assert.equal(seen.permits, 2, 'sin permiso no se envía');
  assert.equal(service.hasActiveWork, false);
});

test('LIENZO 1.1 en el escritorio · la pausa de cuota detiene un envío y cambiar de proyecto lo invalida', async t => {
  const started = Promise.withResolvers<void>();
  const run: Runner11 = ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('Detenido.')), { once: true });
    started.resolve();
  });
  const { open, service } = setup(t, { openClients: () => ({ run, catalog: async () => [],
    clients: () => [{ id: 'claude', name: 'Cliente', available: true, models: [{ id: 'modelo', name: 'Modelo' }] }] }) });
  const studio = open('uno');
  const scope = randomUUID();
  const { ticket } = await studio.call<Connection11>('choose', 'claude', 'modelo', scope);
  const pending = assert.rejects(studio.call('send', { scope, ticket, prompt, purpose: 'chat', consent: true }));
  await started.promise;
  assert.equal(service.hasActiveWork, true);
  assert.deepEqual(service.quotaWork.activeQuotaProviders(), ['claude-code']);
  const [item] = await service.quotaWork.stopQuotaWork();
  assert.equal(item!.outcome, 'unconfirmed');
  await pending;
  assert.equal(service.hasActiveWork, false);
});

test('LIENZO 1.1 en el escritorio · la vista aislada valida documento y tamaño, y el QR caduca al salir', async t => {
  const { open, seen, service } = setup(t);
  const studio = open('uno');
  await studio.call('preview', design('Vista'), 390);
  await assert.rejects(studio.call('preview', design('Vista'), 5000), /tamaño/);
  await assert.rejects(studio.call('preview', '{"html":"<script>"}', 390));
  assert.deepEqual(seen.previews, [390]);
  const [net] = await studio.call<{ id: string; label: string }[]>('networks');
  assert.equal(net!.label, 'Prueba local en este equipo');
  await assert.rejects(studio.call('shareQR', net!.id, design('Vista'), false), /confirma/);
  const shared = await studio.call<{ image: string }>('shareQR', net!.id, design('Vista'), true);
  assert.match(shared.image, /^data:image\/svg\+xml;base64,/);
  assert.equal((await studio.call<{ active: boolean }>('qrStatus')).active, true);
  service.release(1);
  const next = open('uno');
  assert.equal(await next.call('qrStatus'), null);
});

test('LIENZO 1.1 · el código QR propio se lee con un lector independiente', () => {
  for (let length = 1; length <= 106; length++) {
    const text = 'http://192.168.0.24:49152/#Az09-_~'.repeat(4).slice(0, length);
    assert.equal(decodeQR(qrModules(text)), text);
  }
  assert.throws(() => qrModules('a'.repeat(107)), /no cabe/);
  assert.throws(() => qrModules(''), /no cabe/);
  assert.match(qrImage11('http://10.0.0.2/'), /^data:image\/svg\+xml;base64,/);
});

const designTask = {
  rules: ['Usa frases breves'], goal: 'Acorta el texto', mode: 'propose', total: 3, each: 2,
  focus: {surface:'design',fields:{'Texto 1':'Iniciar sesión'}},
  members: ['direccion','creacion','direccion'].map(model=>({provider:'claude',model})),
};
function teamFixture(t: TestContext, replies: object[]) {
  const prompts:string[]=[];
  const run: Runner11 = async input => {
    const permit=await input.authorizeDispatch({key:'b'.repeat(64),label:'Prueba'},input.signal,undefined,input.model);
    assert(permit); permit(); input.beforeSend();
    assert.equal(input.resume,null);
    prompts.push(input.prompt);
    return {model:input.model,session:randomUUID(),output:JSON.stringify(replies.shift())};
  };
  const fixture=setup(t,{openClients:()=>({
    clients:()=>[{id:'claude',name:'Prueba',available:true,models:['direccion','creacion'].map(id=>({id,name:id}))}],
    catalog:async()=>[],run
  })});
  return {...fixture,prompts};
}

test('LIENZO · Equipo pide tres permisos y comparte solo las reglas elegidas, sin escribir en la capa', async t=>{
  const {open,prompts,requests,seen}=teamFixture(t,[{plan:'Simplificar'},{changes:{'Texto 1':'Entrar'}},{accepted:true,review:'Claro'}]);
  const {call}=open();
  const id=await call<string>('teamBegin',designTask);
  await assert.rejects(call('teamTurn',id,0,false));
  await assert.rejects(call('teamTurn',id,1,true));
  assert.equal(prompts.length,0);
  await call('teamTurn',id,0,true);
  await call('teamTurn',id,1,true);
  const result=await call('teamTurn',id,2,true);
  assert.deepEqual(result,{plan:'Simplificar',changes:{'Texto 1':'Entrar'},accepted:true,review:'Claro'});
  assert.equal(requests.length,3);
  assert.equal(seen.permits,3);
  for(const prompt of prompts)assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)!).rules,designTask.rules);
  const ledger=await call<{counts:{calls:number}[]}>('teamLedger');
  assert.deepEqual(ledger.counts.map(row=>row.calls),[2,1]);
  assert.doesNotMatch(JSON.stringify(ledger),/Entrar|frases breves|Simplificar/);
  await assert.rejects(call('teamBegin',designTask));
  assert.deepEqual(await open('dos').call('teamLedger'),{total:30,each:20,counts:[],events:[]});
});

test('LIENZO · Equipo valida el revisor, devuelve una reserva sin envío y rechaza un campo ajeno',async t=>{
  const {open,prompts,seen}=teamFixture(t,[{plan:'Cambiar'},{changes:{'Fondo 1':'#123456'}}]);
  const {call}=open();
  await assert.rejects(call('teamBegin',{...designTask,members:Array(3).fill(designTask.members[0])}));
  await assert.rejects(call('teamBegin',{...designTask,total:2}));
  const first=await call('teamBegin',designTask);
  seen.allow=false;
  await assert.rejects(call('teamTurn',first,0,true));
  assert.equal(prompts.length,0);
  seen.allow=true;
  const next=await call('teamBegin',designTask);
  await call('teamTurn',next,0,true);
  await assert.rejects(call('teamTurn',next,1,true));
  await assert.rejects(call('teamTurn',next,2,true));
  assert.equal(prompts.length,2);
});

test('LIENZO · salir impide nuevas escrituras y cancelar la salida devuelve el control',async t=>{
  const {open,service}=setup(t);
  const {call}=open();
  const pending=call('codeUndo','inexistente');
  assert.equal(service.prepareExit(),false);
  await assert.rejects(pending);
  assert.equal(service.prepareExit(),true);
  assert.throws(()=>open('dos'));
  await assert.rejects(call('codeApply','sin-ticket',[0]));
  service.cancelExit();
  assert.ok(open('dos').session);
});
