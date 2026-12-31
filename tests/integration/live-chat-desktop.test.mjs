import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

/** El proceso principal del chat en vivo con Electron, la ventana de aprobación y los clientes sustituidos. */
test('Chat en vivo · Main comprueba quién llama y qué pide, y nada empieza sin aprobarlo en la ventana de ARCONTE', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-vivo-main-')), root = join(base, 'proyecto'), dataRoot = join(base, 'datos');
  mkdirSync(root);
  writeFileSync(join(root, 'a.txt'), 'uno\n');
  const module = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const client = (open, inspect) => module(`export const ${inspect}=(...a)=>globalThis.liveFixture.inspect(...a);export const ${open}=(...a)=>globalThis.liveFixture.open(...a)`);
  const hooks = registerHooks({ resolve(id, ctx, next) {
    // Un perfil de Windows sin su carpeta de datos no puede impedir que ARCONTE se abra ni que busque los clientes.
    if (id === 'electron') return module('export const powerSaveBlocker={start(kind){globalThis.liveFixture.awake.push(kind);return 7},stop(id){globalThis.liveFixture.awake.push(id)}}, ipcMain={}, app={isPackaged:false,getVersion:()=>"1.0",getPath(name){if(name==="appData")throw Error("Failed to get \'appData\' path");return ""},getAppPath:()=>""}, BrowserWindow={}, nativeImage={}');
    if (ctx.parentURL?.includes('/main/')) {
      if (id.endsWith('/quota-checkpoint-admission.ts')) return module(
        'export const desktopCheckpointAdmission={};export const handleDesktopIpc=(ipc,channel,guard,run)=>{const f=globalThis.liveFixture;f.channel=channel;f.invoke=(sender,...args)=>{guard(sender);return run({},...args)}}');
      if (id.endsWith('/chat-work-review.ts')) return module('export const reviewLiveChat=(...a)=>globalThis.liveFixture.review(...a),reviewChatWork=()=>false');
      if (id.endsWith('/api-workers.ts')) return module('export const electronSecretCipher={isAvailable:()=>true,encrypt:s=>Buffer.from(s),decrypt:b=>b.toString()}');
      if (id.endsWith('/cli-agent-project.ts')) return module('export const resolveCliExecutable=()=>process.execPath');
      if (id.endsWith('/live-acp.ts')) return client('openLiveAcp', 'inspectLiveAcp');
      if (id.endsWith('/live-claude.ts')) return client('openLiveClaude', 'inspectLiveClaude');
      if (id.endsWith('/live-codex.ts')) return client('openLiveCodex', 'inspectLiveCodex');
      if (id.endsWith('/security-primitives.ts') && ctx.parentURL.endsWith('/live-chat.ts')) return module(
        'export const resolveCodexExecutable=()=>process.execPath,resolveAgyExecutable=()=>process.execPath,validateNativeExecutable=()=>process.execPath');
    }
    return next(id, ctx);
  } });
  let service;
  t.after(async () => {
    await service?.close();
    hooks.deregister();
    delete globalThis.liveFixture;
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const reviews = [], decisions = [], opened = [];
  let approve = false, problem;
  const fixture = globalThis.liveFixture = {
    /** Cuándo se pidió a Windows que no suspenda el equipo, y cuándo se soltó. */
    awake: [],
    review(_parent, _agent, view) { reviews.push(view); return approve; },
    async inspect() { if (problem) throw problem; return { account: 'persona@example.invalid', models: [{ id: 'grande', name: 'Grande', isDefault: true }] }; },
    async open(options) {
      opened.push(options);
      let busy = false;
      return {
        model: 'grande', models: [], account: null, conversation: 'c', steers: true, get busy() { return busy; },
        async send() { busy = true; setImmediate(() => { busy = false; options.onEvent({ type: 'turn', status: 'completed' }); }); return 'started'; },
        answer() {}, async interrupt() {}, async close() {},
      };
    },
  };
  const parent = { isDestroyed: () => false, webContents: { mainFrame: {}, isDestroyed: () => false } };
  const { registerLiveChat } = await import('../../apps/desktop/src/main/governance/live-chat.ts');
  service = registerLiveChat({
    dataRoot, parent: () => parent, admission: () => () => {},
    assertSender: sender => assert.equal(sender, 'ventana', 'Otra página no puede llamar.'),
    project(id) { if (id !== 'p') throw new Error('No existe ' + dataRoot); return { id, name: 'Agenda', root }; },
    policy: { recordChatAction: (...entry) => decisions.push(entry) },
  }, () => {}, { tools: async () => [], apply: async () => ({ applied: [], skipped: 0 }) });
  assert.equal(fixture.channel, 'arconte:live-chat');
  const call = (...args) => fixture.invoke('ventana', ...args);
  assert.throws(() => fixture.invoke('otra', 'list', 'p'), /Otra página/);

  // Lo que no tiene la forma esperada no llega al servicio.
  const start = { projectId: 'p', agents: [{ provider: 'claude-code', model: '' }], check: null };
  for (const args of [
    [], ['constructor'], ['__proto__'], ['close'], ['session', 'c'], [{}], ['list'], ['list', 7], ['list', 'p', 'de más'], ['list', 'p'.repeat(257)],
    ['start', { ...start, root }], ['start', { ...start, agents: [{ ...start.agents[0], executable: 'C:/otro.exe' }] }], ['start', { ...start, agents: Array(9).fill(start.agents[0]) }],
    ['start', { ...start, check: 'x'.repeat(1001) }], ['start', { ...start, constructor: 1 }],
    ['send', 'c', 'hola', 'claude'], ['send', 'c', 'x'.repeat(200_001), []], ['send', 'c', 'hola', [], 'sí'],
    ['answer', 'c', 1, 'todo'], ['forget'], ['signIn'], ['answer', 'c', '1', 'once'], ['settle', 'c', 'claude', 'a.txt', 'both'], ['join', 'c', 'claude', 'sí'], ['undo', 'c', Array(2001).fill('j')],
  ]) await assert.rejects(call(...args), /Operación no válida en el chat en vivo|No se pudo completar la operación del chat en vivo/, JSON.stringify(args).slice(0, 120));
  assert.deepEqual([reviews, opened, existsSync(join(dataRoot, 'vivo')) ? readdirSync(join(dataRoot, 'vivo')) : []], [[], [], []]);

  assert.ok((await call('setup', 'p')).installed.includes('claude-code'));
  // Un error interno no cuenta rutas ni detalles de este equipo.
  await assert.rejects(call('setup', 'otro'), error => !error.message.includes(dataRoot) && /No se encontró la carpeta de este proyecto/.test(error.message));

  // Al decir que no, no queda nada. La decisión se registra igual.
  assert.equal(await call('start', { ...start, check: 'npm test' }), null);
  const [view] = reviews;
  assert.deepEqual(view.rows, [['Proyecto', 'Agenda'], ['Carpeta', root], ['Claude Code', 'Grande, con la cuenta persona@example.invalid'], ['Comprobación', 'npm test']]);
  for (const said of [
    'unir a tu carpeta lo que termine', 'LIENZO 1.1', 'órdenes que solo leen archivos de su copia', 'Ejecutar «npm test» en su copia antes de cada unión, con tu usuario de Windows',
    'Te preguntará antes de', 'Ejecutar cualquier otra orden',
  ]) assert.ok(view.content.includes(said), said);
  assert.ok(!/servidores MCP|Codex/.test(view.content), 'Claude Code no arranca los suyos, y solo Codex tiene un espacio protegido.');
  assert.deepEqual([opened.length, decisions.map(([who, what, , answer]) => [who, what, answer])], [0, [['claude-code', 'chat en vivo', false]]]);

  approve = true;
  const { id } = await call('start', { ...start, agents: [...start.agents, ...['opencode', 'codex', 'antigravity'].map(provider => ({ provider, model: '' }))] });
  for (const client of ['OpenCode', 'Antigravity']) assert.ok(reviews[1].content.includes(client + ' arranca además los servidores MCP que tengas configurados en él, y te preguntará antes de usarlos.'), client);
  assert.match(reviews[1].content, /Codex ejecuta además cualquier orden en su espacio protegido: .*pero sí leer otros archivos de este equipo/);
  assert.equal(decisions[1][3], true);
  await call('send', id, 'Hola', ['claude'], undefined);
  const limit = Date.now() + 60_000;
  // El título llega a la lista con el primer aviso de la conversación.
  while (!(await call('list', 'p'))[0].title && Date.now() < limit) await delay(20);
  assert.deepEqual((await call('list', 'p')).map(item => [item.id, item.title]), [[id, 'Hola']]);
  while (fixture.awake.at(-1) !== 7 && Date.now() < limit) await delay(20);
  assert.deepEqual(fixture.awake.slice(-2), ['prevent-app-suspension', 7], 'El equipo no se duerme mientras trabaja, y al terminar vuelve a poder.');

  // Una orden nueva se ejecutaría sola: también se aprueba, y la ventana lo dice.
  approve = false;
  await call('setCheck', id, 'npm run todo');
  assert.equal(reviews[2].title, '¿Ejecutar esta comprobación en cada unión?');
  assert.equal((await call('open', id)).check, null);

  // La ventana cambió mientras se decidía: esa aprobación ya no vale.
  approve = true;
  fixture.review = (_parent, _agent, next) => { reviews.push(next); parent.webContents.mainFrame = {}; return true; };
  await assert.rejects(call('setCheck', id, 'npm run todo'));
  assert.equal((await call('open', id)).check, null);
  await call('remove', id);
  assert.deepEqual(await call('list', 'p'), []);

  // «Siempre» no vuelve a preguntar en este proyecto, y al retirarlo sí.
  fixture.review = (_parent, _agent, next) => { reviews.push(next); return 'always'; };
  const before = reviews.length, plain = async () => call('remove', (await call('start', start)).id);
  await plain();
  await plain();
  assert.equal(reviews.length, before + 1);
  assert.match(reviews.at(-1).remember, /no se volverá a preguntar en este proyecto/);
  const [permit, ...rest] = await call('remembered', 'p');
  assert.deepEqual([permit.kind, permit.label, rest], ['agent', 'Claude Code · persona@example.invalid', []]);
  await call('forget', permit.id);
  await plain();
  assert.equal(reviews.length, before + 2);
});
