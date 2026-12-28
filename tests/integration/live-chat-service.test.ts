import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveAgentError, type LiveAgent, type LiveAgentEvent, type LiveClientInfo } from '../../packages/agents/src/live-agent.ts';
import type { LiveNewAgent, LiveProvider, LiveSessionChange } from '../../packages/contracts/src/live-chat.ts';
import { LiveChatService, type LiveClientSource, type LiveConsent, type LiveDesignAccess } from '../../packages/core/src/live-chat-service.ts';
import { LiveCopies } from '../../packages/core/src/live-copies.ts';
import type { SkillEdition } from '../../packages/core/src/live-skills.ts';

type Given = Parameters<LiveClientSource['open']>[0];
type Play = (agent: Agent, text: string) => unknown;

class Agent implements LiveAgent {
  readonly models = [{ id: 'grande', name: 'Grande', isDefault: true }];
  readonly account = null;
  readonly steers = false;
  readonly sent: string[] = [];
  readonly given: Given;
  readonly play: Play;
  busy = false;
  closed = false;
  constructor(given: Given, play: Play) { this.given = given; this.play = play; }
  get model() { return this.given.model || 'grande'; }
  get conversation() { return this.given.resume ?? 'c-' + this.given.cwd.length; }
  async send(text: string) {
    this.sent.push(text);
    this.busy = true;
    setImmediate(() => void this.play(this, text));
    return 'started' as const;
  }
  answer() {}
  async interrupt() { this.end('interrupted'); }
  async close() { await delay(20); this.closed = true; this.busy = false; }
  tell(event: LiveAgentEvent) { this.given.onEvent(event); }
  end(status: 'completed' | 'interrupted' = 'completed') { if (this.busy) { this.busy = false; this.tell({ type: 'turn', status }); } }
  write(path: string, text: string) { writeFileSync(join(this.given.cwd, path), text); }
}

const cipher = {
  isAvailable: () => true,
  encrypt: (plain: string) => Buffer.from(Buffer.from(plain).map(byte => byte ^ 0x5a)),
  decrypt: (blob: Buffer) => Buffer.from(blob.map(byte => byte ^ 0x5a)).toString('utf8'),
};

async function until(what: string, ready: () => unknown) {
  for (const limit = Date.now() + 60_000; !await ready();) {
    if (Date.now() > limit) assert.fail('No llegó: ' + what);
    await delay(10);
  }
}

function studio(t: TestContext, files: Record<string, string> = { 'a.txt': 'uno\n' }) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-servicio-')), project = join(base, 'proyecto'), root = join(base, 'vivo');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
  const state = {
    base, project, root,
    get service() { return service; },
    agents: [] as Agent[], asked: [] as LiveConsent[], changes: [] as LiveSessionChange[], inspected: [] as LiveProvider[],
    approve: true, installed: true, protect: true, stumbles: 0,
    info: { account: 'persona@example.invalid', models: [{ id: 'grande', name: 'Grande', isDefault: true }, { id: 'chico', name: 'Chico' }] } as LiveClientInfo | Error,
    play: ((agent: Agent) => agent.end()) as Play,
    design: undefined as LiveDesignAccess | undefined, skills: [] as SkillEdition[] | null, trimAfter: undefined as number | undefined,
    openings: 0, beforeOpen: undefined as (() => Promise<void>) | undefined,
  };
  const source = (provider: LiveProvider, name: string): LiveClientSource => ({
    name,
    executable: () => state.installed ? 'C:/' + provider + '.exe' : null,
    inspect: async () => { state.inspected.push(provider); if (state.stumbles-- > 0) throw new Error('No arrancó'); if (state.info instanceof Error) throw state.info; return state.info; },
    open: async given => {
      state.openings++;
      await state.beforeOpen?.();
      const agent = new Agent(given, (self, text) => state.play(self, text));
      state.agents.push(agent);
      return agent;
    },
  });
  const make = () => new LiveChatService({
    root, cipher: { ...cipher, isAvailable: () => state.protect },
    project(id) { if (id !== 'p') throw new Error('El proyecto ya no existe.'); return { id, name: 'proyecto', root: project }; },
    clients: { 'claude-code': source('claude-code', 'Claude Code'), codex: source('codex', 'Codex'), antigravity: source('antigravity', 'Antigravity'), opencode: source('opencode', 'OpenCode') },
    async consent(request) { state.asked.push(request); return state.approve; },
    changed(change) { state.changes.push(change); }, ...(state.design && { design: state.design }),
    skills(project) { assert.equal(project.root, state.project); if (!state.skills) throw new Error('No se pudo leer la biblioteca.'); return state.skills; }, ...(state.trimAfter !== undefined && { trimAfter: state.trimAfter }),
  });
  let service = make();
  t.after(async () => { await service.close(); rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return Object.assign(state, {
    async restart() { await service.close(); service = make(); },
    async begin(agents: LiveNewAgent[] = [{ provider: 'claude-code', model: '' }], check: string | null = null) {
      const view = await service.start({ projectId: 'p', agents, check });
      assert.ok(view);
      await until('que conecten', () => !service.working);
      return view.id;
    },
    quiet: () => until('que terminen', () => !service.working),
    read: (path: string) => readFileSync(join(project, path), 'utf8'),
    stored: (id: string) => readFileSync(join(root, id, 'conversacion.json'), 'utf8'),
  });
}

test('antes de empezar dice qué hay instalado, con qué cuenta y por qué no se puede', async t => {
  const s = studio(t, { 'package.json': '{"scripts":{"test":"node --test"}}' });
  const setup = await s.service.setup('p');
  assert.deepEqual([setup.installed, setup.check], [['claude-code', 'codex', 'antigravity', 'opencode'], 'npm test']);
  assert.ok(setup.freeMemory > 0);
  await assert.rejects(s.service.setup('otro'), /ya no existe/);

  const view = await s.service.client('codex');
  assert.deepEqual([view.account, view.models.length, view.problem], ['persona@example.invalid', 2, undefined]);
  await s.service.client('codex');
  assert.deepEqual(s.inspected, ['codex'], 'No se vuelve a preguntar lo que se acaba de saber.');

  s.info = { account: null, models: [] };
  assert.match((await s.service.client('claude-code')).problem!, /Inicia sesión en Claude Code/);
  assert.equal((await s.service.client('opencode')).problem, undefined, 'OpenCode no dice su cuenta: no es un problema.');
  s.info = new LiveAgentError('account', 'Falta iniciar sesión.');
  assert.equal((await s.service.client('claude-code')).problem, 'Falta iniciar sesión.', 'Un problema se vuelve a comprobar.');
  s.info = { account: 'persona@example.invalid', models: [] };
  s.stumbles = 1;
  assert.equal((await s.service.client('claude-code')).problem, undefined, 'Un arranque fallido se repite solo.');
  s.stumbles = 2;
  assert.match((await s.service.client('antigravity')).problem!, /^Antigravity no respondió/);
  s.installed = false;
  assert.match((await s.service.client('antigravity')).problem!, /no está instalado/);
  assert.deepEqual((await s.service.setup('p')).installed, []);
});

test('nada empieza sin aprobarlo, y se aprueba sabiendo quién, con qué cuenta y qué se ejecutará solo', async t => {
  const s = studio(t);
  s.approve = false;
  const input = { projectId: 'p', agents: [{ provider: 'claude-code', model: 'chico' }, { provider: 'opencode', model: '' }] as LiveNewAgent[], check: ' node --test ' };
  assert.equal(await s.service.start(input), null);
  assert.deepEqual([s.agents.length, existsSync(s.root)], [0, false], 'Sin aprobar no se crea nada.');
  assert.deepEqual(s.asked[0], {
    kind: 'start', project: { id: 'p', name: 'proyecto', root: s.project }, check: 'node --test',
    agents: [
      { provider: 'claude-code', client: 'Claude Code', model: 'Chico', account: 'persona@example.invalid' },
      { provider: 'opencode', client: 'OpenCode', model: 'Grande', account: 'persona@example.invalid' },
    ],
  });

  for (const [change, message] of [
    [{ agents: [] }, /entre uno y 8/], [{ agents: [{ provider: 'otro', model: '' }] }, /no puede participar/],
    [{ agents: [{ provider: 'codex', model: '--peligro' }] }, /Elige un modelo/], [{ check: 'a\nb' }, /una sola línea/], [{ projectId: 'x' }, /ya no existe/],
  ] as const) await assert.rejects(s.service.start({ ...input, ...change } as never), message);
  s.info = { account: null, models: [] };
  s.service.client('codex');
  await assert.rejects(s.service.start({ ...input, agents: [{ provider: 'codex', model: '' }] }), /Inicia sesión en Codex/);
  assert.equal(s.asked.length, 1, 'Lo que no puede empezar no se pregunta.');
});

test('cada agente trabaja en su copia con sus temporales, y la conversación se guarda cifrada y sigue al volver', async t => {
  const s = studio(t);
  s.play = (agent, text) => { if (text.includes('dos')) agent.write('a.txt', 'dos\n'); agent.tell({ type: 'message', text: 'Listo.' }); agent.end(); };
  const id = await s.begin();
  const first = s.agents[0]!;
  assert.ok(first.given.cwd.startsWith(join(s.root, id)) && first.given.temp.startsWith(join(s.root, id)) && existsSync(first.given.temp));
  (await s.service.session(id)).send('Escribe dos en secreto');
  await until('la unión', () => s.read('a.txt') === 'dos\n');
  await s.quiet();
  assert.deepEqual((await s.service.list('p')).map(({ title, agents, working }) => ({ title, agents, working })), [{ title: 'Escribe dos en secreto', agents: ['Claude'], working: false }]);
  assert.deepEqual(await s.service.list('otro'), []);

  await s.restart();
  assert.equal(first.closed, true);
  assert.equal(s.stored(id).includes('secreto'), false);
  assert.deepEqual((await s.service.list('p')).map(item => [item.id, item.title]), [[id, 'Escribe dos en secreto']]);
  const view = await s.service.open(id);
  assert.deepEqual(view.items.map(item => item.kind), ['person', 'text', 'join']);
  (await s.service.session(id)).send('Sigue');
  await until('que se vuelva a abrir', () => s.agents.length === 2);
  await s.quiet();
  assert.equal(s.agents[1]!.given.resume, first.conversation);
});

test('abrir una conversación mientras se cierra espera a que termine', async t => {
  const s = studio(t);
  s.play = agent => { agent.write('a.txt', 'a medias\n'); };
  const id = await s.begin();
  (await s.service.session(id)).send('Trabaja');
  await until('que edite', () => s.agents[0]!.busy && readFileSync(join(s.agents[0]!.given.cwd, 'a.txt'), 'utf8') === 'a medias\n');
  void s.service.suspend();
  const view = await s.service.open(id);
  assert.equal(s.agents[0]!.closed, true);
  assert.match(JSON.stringify(view.items), /ARCONTE se cerró mientras Claude trabajaba/);
  assert.equal(s.read('a.txt'), 'uno\n', 'Un trabajo a medias no se une solo.');
});

test('borrar detiene a los agentes y no deja nada, sin tocar lo ya unido', async t => {
  const s = studio(t);
  s.play = (agent, text) => { if (text.includes('Une')) { agent.write('a.txt', 'unido\n'); agent.end(); } };
  const id = await s.begin();
  const session = await s.service.session(id);
  session.send('Une');
  await until('la unión', () => s.read('a.txt') === 'unido\n');
  session.send('Trabaja mucho');
  await until('que trabaje', () => s.agents[0]!.busy);
  await s.service.remove(id);
  assert.deepEqual(await s.service.list('p'), []);
  await assert.rejects(s.service.open(id), /ya no existe/);
  await until('que se borre', () => !readdirSync(s.root).length);
  assert.deepEqual([s.agents[0]!.closed, s.read('a.txt')], [true, 'unido\n']);
  await delay(100);
  assert.deepEqual(readdirSync(s.root), [], 'Un guardado tardío no la resucita.');
});

test('borrar no espera a un agente que se está abriendo; cerrar ARCONTE espera a que suelte su copia, pero no a que se borre', async t => {
  const s = studio(t);
  const opening = Promise.withResolvers<void>();
  s.beforeOpen = () => opening.promise;
  const { id } = (await s.service.start({ projectId: 'p', agents: [{ provider: 'claude-code', model: '' }], check: null }))!;
  await until('que se abra', () => s.openings === 1);
  await s.service.remove(id);
  assert.deepEqual(await s.service.list('p'), [], 'La persona ya puede empezar otra.');
  let closed = false;
  const closing = s.service.close().then(() => { closed = true; });
  await delay(60);
  assert.deepEqual([closed, readdirSync(s.root)], [false, [id]], 'Nada se borra mientras un agente lo usa.');
  const discard = t.mock.method(LiveCopies, 'discard', () => new Promise<void>(() => {}));
  opening.resolve();
  await closing;
  assert.deepEqual([s.agents[0]!.closed, existsSync(join(s.root, id, 'conversacion.json')), discard.mock.callCount()], [true, false, 1]);
  discard.mock.restore();
  await s.restart();
  assert.deepEqual(await s.service.list('p'), [], 'Aunque se cierre a medias, no vuelve.');
  await until('que se termine de borrar', () => !readdirSync(s.root).length);
});

test('lo que se sumará después también se aprueba: un agente nuevo o una orden nueva', async t => {
  const s = studio(t);
  const id = await s.begin();
  s.approve = false;
  assert.equal(await s.service.addAgent(id, { provider: 'codex', model: 'chico' }), false);
  assert.equal(await s.service.setCheck(id, 'node --test'), false);
  assert.deepEqual(s.asked.slice(1).map(({ kind, agents, check }) => [kind, agents.length, check]), [['agent', 1, null], ['check', 0, 'node --test']]);
  let view = await s.service.open(id);
  assert.deepEqual([view.agents.length, view.check], [1, null]);
  s.approve = true;
  assert.equal(await s.service.addAgent(id, { provider: 'codex', model: 'chico' }), true);
  assert.equal(await s.service.setCheck(id, 'node --test'), true);
  assert.equal(await s.service.setCheck(id, 'node --test'), true);
  assert.equal(s.asked.length, 5, 'Lo que no cambia no se pregunta.');
  await s.quiet();
  view = await s.service.open(id);
  assert.deepEqual([view.agents.map(agent => agent.model), view.check], [['grande', 'chico'], 'node --test']);
  assert.equal(await s.service.setCheck(id, null), true, 'Quitar la comprobación no ejecuta nada: no se pregunta.');
  await s.restart();
  assert.equal((await s.service.open(id)).check, null);
});

test('la comprobación espera a las dependencias y un fallo vuelve al agente antes de llegar a la carpeta', async t => {
  const files: Record<string, string> = {
    'suma.mjs': 'export const suma = (a, b) => a + b;\n',
    'suma.test.mjs': 'import assert from "node:assert/strict"; import { test } from "node:test"; import { cuatro } from "cuatro"; import { suma } from "./suma.mjs"; test("suma", () => assert.equal(suma(2, 2), cuatro));\n',
    '.gitignore': 'node_modules\n',
    'node_modules/cuatro/package.json': '{"name":"cuatro","type":"module","main":"index.js"}', 'node_modules/cuatro/index.js': 'export const cuatro = 4;\n',
  };
  for (let i = 0; i < 300; i++) files[`node_modules/relleno-${i}/index.js`] = 'export {};\n';
  const s = studio(t, files);
  s.play = (agent, text) => {
    agent.write('suma.mjs', text.includes('esperaba') || text.includes('comprobación') ? 'export const suma = (a, b) => b + a;\n' : 'export const suma = (a, b) => a - b;\n');
    agent.end();
  };
  const view = await s.service.start({ projectId: 'p', agents: [{ provider: 'claude-code', model: '' }], check: 'node --test' });
  (await s.service.session(view!.id)).send('Rómpela');
  await until('la unión', () => s.read('suma.mjs').includes('b + a'));
  await s.quiet();
  const items = (await s.service.open(view!.id)).items;
  assert.deepEqual(items.flatMap(item => item.kind === 'join' ? [item.check] : []), ['passed']);
  assert.match(s.agents[0]!.sent[1]!, /node --test/);
  assert.equal(s.changes.some(change => change.agents.some(agent => agent.status === 'checking')), true);
});

test('las copias reciben sus dependencias de una en una: a la vez, todas las tendrían cuando la última', async t => {
  const files: Record<string, string> = { 'a.txt': 'uno\n', '.gitignore': 'node_modules\n' };
  for (let i = 0; i < 300; i++) files[`node_modules/relleno-${i}/index.js`] = 'export {};\n';
  const s = studio(t, files), team = ['claude-code', 'codex', 'opencode'] as const;
  const view = await s.service.start({ projectId: 'p', agents: team.map(provider => ({ provider, model: '' })), check: null });
  const folder = join(s.root, view!.id), copies = ['claude', 'codex', 'opencode'];
  const given = () => copies.filter(name => existsSync(join(folder, 'copias', name, 'proyecto/node_modules')));
  let together = 0;
  await until('todas las dependencias', () => {
    together = Math.max(together, copies.filter(name => existsSync(join(folder, 'paso', name, 'dependencias-0'))).length);
    return given().length === 3;
  });
  assert.equal(together, 1);
});

test('quitar a un agente mientras se copian sus dependencias no avisa de nada ni deja restos', async t => {
  const files: Record<string, string> = { 'a.txt': 'uno\n', '.gitignore': 'node_modules\n' };
  for (let i = 0; i < 1500; i++) files[`node_modules/relleno-${i}/index.js`] = 'export {};\n';
  const s = studio(t, files);
  const { id } = (await s.service.start({ projectId: 'p', agents: [{ provider: 'claude-code', model: '' }, { provider: 'codex', model: '' }], check: null }))!;
  const folder = join(s.root, id), halfway = join(folder, 'paso/claude/dependencias-0');
  await until('que empiecen las de Claude', () => existsSync(halfway));
  await (await s.service.session(id)).removeAgent('claude');
  await until('las de Codex', () => existsSync(join(folder, 'copias/codex/proyecto/node_modules')));
  assert.deepEqual((await s.service.open(id)).items.filter(item => item.kind === 'notice' && item.tone === 'warning'), []);
  assert.deepEqual([existsSync(halfway), existsSync(join(folder, 'copias/claude'))], [false, false]);
});

test('lo que dejó un borrado a medias se limpia al abrir ARCONTE, aunque la persona no entre al chat en vivo', async t => {
  const s = studio(t), rest = join(s.root, '0123456789');
  mkdirSync(join(rest, 'copias/claude/proyecto'), { recursive: true });
  s.trimAfter = 100;
  await s.restart();
  await until('que no quede nada', () => !existsSync(rest));
});

test('al volver a abrir ARCONTE, una conversación sin usar suelta sus dependencias y las tiene otra vez antes de comprobar', async t => {
  const s = studio(t, {
    'a.txt': 'uno\n', '.gitignore': 'node_modules\n', 'cuatro.test.mjs': "import { cuatro } from 'cuatro'; if (cuatro !== 4) throw new Error();\n",
    'node_modules/cuatro/package.json': '{"name":"cuatro","type":"module","main":"index.js"}', 'node_modules/cuatro/index.js': 'export const cuatro = 4;\n',
  });
  const first = await s.begin(undefined, 'node --test'), second = await s.begin();
  const folders = [first, second].map(id => join(s.root, id)), given = (folder: string) => existsSync(join(folder, 'copias/claude/proyecto/node_modules/cuatro/index.js'));
  await until('las dependencias', () => folders.every(given));
  // Lo que deja un cierre a mitad de una retirada.
  mkdirSync(join(folders[0]!, 'paso/claude/retiradas-0/x'), { recursive: true });

  s.trimAfter = 200;
  await s.restart();
  await s.service.open(second);
  await until('que las suelte', () => !given(folders[0]!));
  await until('que no queden restos', () => !existsSync(join(folders[0]!, 'paso/claude/retiradas-0')));
  assert.ok(given(folders[1]!), 'La que se abrió las conserva.');
  assert.ok(existsSync(join(s.project, 'node_modules/cuatro/index.js')));

  s.play = agent => { agent.write('a.txt', 'dos\n'); agent.end(); };
  await s.service.session(first).then(session => session.send('Cambia a.txt', []));
  await s.quiet();
  assert.equal(s.read('a.txt'), 'dos\n');
  assert.deepEqual((await s.service.open(first)).items.flatMap(item => item.kind === 'join' ? [item.check] : []), ['passed']);
});

test('la cuota baja detiene a todos y al volver se puede seguir', async t => {
  const s = studio(t);
  s.play = () => {};
  const id = await s.begin([{ provider: 'claude-code', model: '' }, { provider: 'opencode', model: '' }]);
  (await s.service.session(id)).send('Trabaja', ['claude']);
  await until('que trabaje', () => s.agents.some(agent => agent.busy));
  assert.deepEqual(s.service.activeQuotaProviders(), ['claude-code']);
  assert.deepEqual(s.service.collectQuotaWork(), [{ source: 'live-chat', id, state: 'running', outcome: 'pending', projectId: 'p' }]);
  const [item] = await s.service.stopQuotaWork();
  assert.deepEqual([item!.state, item!.outcome, s.agents.every(agent => agent.closed), s.service.working], ['interrupted', 'saved', true, false]);
  assert.equal((await s.service.open(id)).agents.length, 2);
});

test('sin el cifrado de Windows no se guarda nada legible y se avisa', async t => {
  const s = studio(t);
  s.play = agent => { agent.tell({ type: 'message', text: 'Hecho.' }); agent.end(); };
  s.protect = false;
  const id = await s.begin();
  (await s.service.session(id)).send('Cosas privadas');
  await s.quiet();
  s.service.flush();
  assert.equal(existsSync(join(s.root, id, 'conversacion.json')), false);
  const warnings = (await s.service.open(id)).items.filter(item => item.kind === 'notice' && /No se pudo guardar/.test(item.text));
  assert.equal(warnings.length, 1);
  s.protect = true;
  (await s.service.session(id)).send('Otra');
  await s.quiet();
  s.service.flush();
  assert.equal(s.stored(id).includes('privadas'), false);
});

test('una carpeta a medias se limpia y una conversación ilegible se puede borrar', async t => {
  const s = studio(t);
  mkdirSync(join(s.root, 'aaaaaaaaaa', 'git'), { recursive: true });
  mkdirSync(join(s.root, 'bbbbbbbbbb'));
  writeFileSync(join(s.root, 'bbbbbbbbbb', 'conversacion.json'), '{"format":"arconte-encrypted-store","version":1,"encoding":"enc:v1","ciphertext":"AAAA"}');
  mkdirSync(join(s.root, 'no es mía'));
  assert.deepEqual((await s.service.list('p')).map(item => [item.id, item.damaged]), [['bbbbbbbbbb', true]]);
  await until('la limpieza', () => !existsSync(join(s.root, 'aaaaaaaaaa')));
  await assert.rejects(s.service.open('bbbbbbbbbb'), /No se pudo leer/);
  await assert.rejects(s.service.open('../proyecto'), /ya no existe/);
  await s.service.remove('bbbbbbbbbb');
  await until('que se borre', () => readdirSync(s.root).length === 1);
  assert.deepEqual(readdirSync(s.root), ['no es mía']);
});

test('cada agente recibe las herramientas de LIENZO con su nombre, y dejan de valer al cerrar su cliente', async t => {
  const s = studio(t);
  const uses: Parameters<LiveDesignAccess['tools']>[0][] = [];
  const server = { name: 'arconte_live', command: 'C:/ArconteMcp.exe', args: [] as [], env: { ARCONTE_MCP_PORT: '1', ARCONTE_MCP_TOKEN: 'x' }, check: async () => {} };
  let available = true;
  const applied: unknown[] = [];
  s.design = {
    async tools(use) { uses.push(use); return available ? [server] : []; },
    async apply(projectId, changes) { applied.push([projectId, changes]); return { applied: changes, skipped: 0 }; },
  };
  await s.restart();
  const id = await s.begin([{ provider: 'claude-code', model: '' }, { provider: 'codex', model: '' }]);
  assert.deepEqual(uses.map(use => [use.projectId, use.conversation, use.agent.id, use.agent.name]), [['p', id, 'claude', 'Claude'], ['p', id, 'codex', 'Codex']]);
  assert.deepEqual(uses.map(use => use.folder), s.agents.map(agent => agent.given.cwd), 'Las imágenes salen de su copia.');
  for (const { given } of s.agents) {
    assert.deepEqual(given.mcp, [server]);
    assert.match(given.instructions, /^Eres \w+[\s\S]*lienzo_edit/);
  }

  const change = { on: 'doc' as const, key: 'name' as const, from: 'Uno', to: 'Dos' };
  uses[0]!.note({ changes: [change], pages: {} });
  const { items } = await s.service.open(id), card = items.find(item => item.kind === 'design')!;
  await (await s.service.session(id)).undoDesign(card.id);
  assert.deepEqual(applied, [['p', [{ ...change, from: 'Dos', to: 'Uno' }]]]);

  const session = await s.service.session(id);
  await session.removeAgent('claude');
  assert.deepEqual(uses.map(use => use.signal.aborted), [true, false]);
  await s.service.suspend();
  assert.ok(uses[1]!.signal.aborted);

  available = false;
  (await s.service.session(id)).send('Sigue', ['codex']);
  await until('que vuelva', () => s.agents.length === 3);
  assert.equal(s.agents[2]!.given.mcp, undefined);
  assert.doesNotMatch(s.agents[2]!.given.instructions, /lienzo/i, 'No se le habla de lo que no tiene.');
  await s.quiet();
});

test('cada agente lee solo las skills activas del proyecto, y a quien no recibe las herramientas no se le habla de ellas', async t => {
  const s = studio(t), uses: Parameters<LiveDesignAccess['tools']>[0][] = [], replies: string[] = [];
  const edition = (name: string): SkillEdition => ({ descriptor: { id: name, kind: 'skill', name, description: `Sirve para ${name}.` }, instructions: `## SKILL.md\nPasos de ${name}.` });
  const server = { name: 'arconte_live', command: 'C:/ArconteMcp.exe', args: [] as [], env: { ARCONTE_MCP_PORT: '1', ARCONTE_MCP_TOKEN: 'x' }, check: async () => {} };
  s.design = {
    async tools(use) { uses.push(use); return use.agent.id === 'claude' ? [server] : []; },
    apply: async (_project, changes) => ({ applied: changes, skipped: 0 }),
  };
  s.skills = [edition('pdf'), edition('Textos claros')];
  await s.restart();
  assert.deepEqual(await s.service.skills('p'), [{ command: 'pdf', name: 'pdf', about: 'Sirve para pdf.' }, { command: 'textos-claros', name: 'Textos claros', about: 'Sirve para Textos claros.' }]);
  await assert.rejects(s.service.skills('otro'), /ya no existe/);

  const read = async (name: string) => (await uses[0]!.more.find(tool => tool.name === 'skill_read')!.run({ name })).text;
  s.play = async (agent, text) => {
    if (text.includes('Antes de que nadie empiece')) agent.tell({ type: 'message', text: '{"mode":"each"}' });
    else if (agent === s.agents[0]) {
      replies.push(await read('textos-claros'));
      // La persona la quita a mitad del turno.
      s.skills = [edition('pdf')];
      replies.push(await read('textos-claros'));
      s.skills = null;
      await assert.rejects(read('pdf'), /biblioteca/);
    }
    agent.end();
  };
  const id = await s.begin([{ provider: 'claude-code', model: '' }, { provider: 'codex', model: '' }]);
  (await s.service.session(id)).send('Usa /textos-claros');
  await s.quiet();
  assert.match(replies[0]!, /^Skill «Textos claros»[\s\S]*\n\nPasos de Textos claros\.$/);
  assert.match(replies[1]!, /^Ninguna skill activa/);
  const { items } = await s.service.open(id);
  assert.deepEqual(items.flatMap(item => item.kind === 'activity' ? [[item.agent, item.action, item.title]] : []), [['claude', 'skill', 'Textos claros']]);
  const [split, own, ...more] = s.agents[0]!.sent;
  assert.match(split!, /- textos-claros: /);
  assert.match(own!, /pide usar la skill textos-claros/);
  assert.doesNotMatch(own!, /- textos-claros: /, 'La lista ya le llegó con el reparto: no se repite.');
  assert.equal(more.length, 0);
  assert.doesNotMatch(s.agents[1]!.sent.join('\n'), /skill/, 'Sin la herramienta no puede leerlas.');
});
