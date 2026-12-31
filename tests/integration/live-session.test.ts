import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveAgentError, type LiveAgent, type LiveAgentEvent } from '../../packages/agents/src/live-agent.ts';
import type { LiveAgentSpec, LiveItem, LiveProvider, LiveSessionView } from '../../packages/contracts/src/live-chat.ts';
import { emptyContext, type Work11 } from '../../packages/core/src/lienzo-11-document.ts';
import { blankFree, freeLayer } from '../../packages/core/src/lienzo-11-free.ts';
import { diff11, merge11, touched11, type Change11 } from '../../packages/core/src/lienzo-11-live.ts';
import { LiveCopies, LiveCopiesError } from '../../packages/core/src/live-copies.ts';
import { parseSplit, projectOutline, takeComplete, takePending } from '../../packages/core/src/live-prompts.ts';
import { permissionKeys } from '../../packages/core/src/live-permissions.ts';
import { LiveSession, type LiveCheck, type LiveConnection, type LiveSessionOptions, type LiveSessionState } from '../../packages/core/src/live-session.ts';
import { activeSkills, type ActiveSkill } from '../../packages/core/src/live-skills.ts';

/** Un agente simulado que edita archivos de verdad en su copia. */
class Agent implements LiveAgent {
  readonly model: string;
  readonly models = [];
  readonly account = null;
  readonly steers: boolean;
  readonly conversation: string;
  readonly folder: string;
  readonly sent: string[] = [];
  readonly answers: [string, boolean][] = [];
  busy = false;
  closed = false;
  private readonly connection: LiveConnection;
  private readonly play: Play;
  constructor(spec: LiveAgentSpec, connection: LiveConnection, play: Play, number: number) {
    this.model = spec.model;
    this.steers = spec.provider === 'claude-code' || spec.provider === 'codex';
    this.conversation = connection.resume ?? `${spec.id}-${number}`;
    this.connection = connection;
    this.folder = connection.folder;
    this.play = play;
  }
  async send(text: string) {
    this.sent.push(text);
    if (this.busy) { assert.ok(this.steers); return 'steered' as const; }
    this.busy = true;
    setImmediate(() => void this.play(this, text));
    return 'started' as const;
  }
  answer(id: string, allow: boolean) { this.answers.push([id, allow]); }
  async interrupt() { this.done('interrupted'); }
  async close() { this.closed = true; this.busy = false; }
  tell(event: LiveAgentEvent) { this.connection.onEvent(event); }
  done(status: 'completed' | 'interrupted' = 'completed') {
    if (!this.busy) return;
    this.busy = false;
    this.tell({ type: 'turn', status });
  }
  say(text: string) { this.tell({ type: 'message', text }); }
  read(path: string) { return readFileSync(join(this.folder, path), 'utf8'); }
  edit(path: string, text: string) { put(this.folder, { [path]: text }); }
  swap(path: string, from: string, to: string) {
    const text = this.read(path);
    assert.ok(text.includes(from), from);
    this.edit(path, text.replace(from, to));
  }
}
type Play = (agent: Agent, text: string) => unknown;

function put(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
const lines = (count: number) => Array.from({ length: count }, (_, i) => `línea ${i + 1}`).join('\n') + '\n';

async function until(what: string, ready: () => unknown) {
  // Cada unión lanza entre doce y veinte órdenes de Git: con el equipo saturado, las de una prueba pasan de 20 segundos.
  for (const limit = Date.now() + 60_000; !ready();) {
    if (Date.now() > limit) assert.fail('No llegó: ' + what);
    await delay(5);
  }
}

/** Un programa que deja un archivo abierto, como un servidor con su registro: se puede leer, pero no quitar ni cambiar por otro. Devuelve cómo cerrarlo. */
async function serve(path: string, text: string): Promise<() => Promise<void>> {
  writeFileSync(path, text);
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"(echo listo>&2&findstr "^") >> "${path}""`], { windowsVerbatimArguments: true, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  // Avisa cuando ya lo tiene: abrir el archivo antes para mirarlo podría impedírselo.
  let ready = false;
  child.stderr.once('data', () => { ready = true; });
  child.unref();
  for (const pipe of [child.stdin, child.stderr]) (pipe as Socket).unref();
  await until('que lo abra', () => ready);
  return async () => { child.stdin.end(); await until('que lo cierre', () => child.exitCode !== null); };
}

async function studio(t: TestContext, files: Record<string, string>, plays: Record<string, Play>, extra: Pick<LiveSessionOptions, 'remembered' | 'remember'> & { check?: LiveCheck; skills?: LiveSessionOptions['skills']; open?: (spec: LiveAgentSpec, connection: LiveConnection) => unknown; design?: LiveSessionOptions['design']; prepare?: LiveSessionOptions['prepare'] } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-sesion-'));
  t.after(async () => {
    await session.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const project = join(base, 'proyecto');
  mkdirSync(project);
  put(project, files);
  const opened: Record<string, Agent[]> = {};
  let saved: LiveSessionState | undefined;
  // Lo que vería la pantalla aplicando solo los cambios.
  let seen: LiveSessionView;
  const start = async () => {
    const created = new LiveSession({
      id: 's', projectId: 'p', project: 'proyecto', copies: await LiveCopies.open({ projectRoot: project, storeRoot: join(base, 'vivo') }),
      ...(extra.check && { check: extra.check }), ...(extra.design && { design: extra.design }), ...(extra.prepare && { prepare: extra.prepare }), ...(extra.skills && { skills: extra.skills }), ...(extra.remembered && { remembered: extra.remembered }), ...(extra.remember && { remember: extra.remember }), ...(saved && { saved }), retryDelay: 5,
      async open(spec, connection) {
        await extra.open?.(spec, connection);
        const list = opened[spec.id] ??= [];
        const agent = new Agent(spec, connection, plays[spec.id] ?? (self => self.done()), list.length + 1);
        list.push(agent);
        return agent;
      },
      changed(change) {
        assert.equal(change.seq, seen.seq + 1);
        const items = new Map(seen.items.map(item => [item.id, item]));
        for (const item of change.items) items.set(item.id, item);
        seen = { ...seen, ...change, items: [...items.values()].sort((a, b) => a.id - b.id) };
      },
      save(state) { saved = structuredClone(state); },
    });
    seen = created.view();
    return created;
  };
  let session = await start();
  const add = (...list: LiveProvider[]) => list.map(provider => session.addAgent(provider, 'modelo').id);
  return {
    project, opened, add,
    get session() { return session; },
    get saved() { return saved; },
    agent: (id: string) => opened[id]!.at(-1)!,
    view: (id: string) => session.view().agents.find(agent => agent.id === id)!,
    items: <K extends LiveItem['kind']>(kind: K) => session.view().items.filter((item): item is Extract<LiveItem, { kind: K }> => item.kind === kind),
    read: (path: string) => readFileSync(join(project, path), 'utf8'),
    quiet: () => until('que todos terminen', () => !session.working),
    async mirror() { await until('la pantalla al día', () => { const { seq: _, ...now } = session.view(), { seq: __, ...shown } = seen; return JSON.stringify(now) === JSON.stringify(shown); }); },
    /** Con `from`, lo último que se guardó antes de apagarse el equipo. */
    async restart(from?: LiveSessionState) { await session.close(); saved = from ?? saved; session = await start(); },
  };
}

test('un mensaje al equipo se reparte, los tres trabajan a la vez y todo acaba unido', async t => {
  let together = 0;
  const splitting: boolean[][] = [], seen = () => void splitting.push(work.session.view().agents.map(agent => !!agent.splitting));
  const part = (from: string, to: string): Play => async (agent, text) => {
    if (text.includes('Antes de que nadie empiece')) {
      seen();
      agent.say('```json\n' + JSON.stringify({ mode: 'split', parts: [{ agent: 'claude', task: 'La línea 1' }, { agent: 'codex', task: 'La línea 6' }, { agent: 'opencode', task: 'La línea 12' }] }) + '\n```');
      return agent.done();
    }
    together++;
    await until('los tres a la vez', () => together === 3);
    seen();
    agent.tell({ type: 'text', text: 'Cam' });
    agent.tell({ type: 'text', text: 'bio' });
    agent.say('Cambio la línea.');
    agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'a.txt', state: 'running' });
    agent.swap('a.txt', from + '\n', to + '\n');
    agent.done();
  };
  const work = await studio(t, { 'a.txt': lines(12) }, {
    claude: part('línea 1', 'línea 1 de Claude'), codex: part('línea 6', 'línea 6 de Codex'), opencode: part('línea 12', 'línea 12 de OpenCode'),
  });
  assert.deepEqual(work.add('claude-code', 'codex', 'opencode'), ['claude', 'codex', 'opencode']);
  await work.quiet();
  work.session.send('Cambien el archivo');
  await work.quiet();

  assert.equal(work.read('a.txt'), lines(12).replace('línea 1\n', 'línea 1 de Claude\n').replace('línea 6\n', 'línea 6 de Codex\n').replace('línea 12\n', 'línea 12 de OpenCode\n'));
  assert.deepEqual(work.items('join').map(item => item.agent).sort(), ['claude', 'codex', 'opencode']);
  assert.deepEqual(work.items('split').map(item => item.parts.length), [3]);
  assert.deepEqual(splitting, [[true, false, false], ...Array(3).fill([false, false, false])], 'Se ve quién reparte, y solo mientras lo hace.');
  assert.deepEqual(work.items('person').map(item => [item.to, item.waiting]), [[[], []]]);
  assert.deepEqual(work.items('text').map(item => [item.text, item.open]), Array(3).fill(['Cambio la línea.', undefined]), 'El reparto no se muestra como un mensaje.');
  assert.deepEqual(work.items('activity').map(item => item.state), ['done', 'done', 'done']);
  const codex = work.agent('codex').sent.at(-1)!;
  assert.ok(codex.includes('Tu parte:\nLa línea 6') && codex.includes('- OpenCode: La línea 12') && codex.startsWith('<equipo>'), codex);
  assert.equal(work.session.view().title, 'Cambien el archivo');
  await work.mirror();

  // Quitar lo de uno conserva lo de los demás, y el siguiente turno lo cuenta.
  const claude = work.items('join').find(item => item.agent === 'claude')!.join.id;
  assert.equal((await work.session.undo([claude])).kind, 'undone');
  assert.equal(work.read('a.txt'), lines(12).replace('línea 6\n', 'línea 6 de Codex\n').replace('línea 12\n', 'línea 12 de OpenCode\n'));
  assert.ok(work.items('join').find(item => item.join.id === claude)!.join.undoneBy);
  await work.mirror();
});

test('cada agente sabe qué archivos de reglas tiene el proyecto, sin tener que buscarlos', async t => {
  const told = async (files: Record<string, string>) => {
    let instructions = '';
    const work = await studio(t, { 'a.txt': 'a\n', ...files }, {}, { open: (_, connection) => { instructions = connection.instructions; } });
    work.add('opencode');
    await until('que conecte', () => instructions);
    return instructions;
  };
  assert.match(await told({ 'AGENTS.md': 'x', 'CLAUDE.md': 'x' }), /\n- Sigue las reglas del proyecto, que están en AGENTS\.md y CLAUDE\.md\. .+\n- Guarda/);
  assert.match(await told({ 'CLAUDE.md': 'x' }), /que están en CLAUDE\.md\. /);
  // Mandarlos buscar cuesta un paso y, en PowerShell, una pregunta a la persona nada más empezar.
  assert.doesNotMatch(await told({ 'AGENTS.md/nota.txt': 'x' }), /reglas|AGENTS|CLAUDE/);
});

test('mientras se copian sus dependencias, cada agente lo sabe y no da por perdido lo que las necesita', async t => {
  const ready: Record<string, () => void> = {}, copying = /dependencias del proyecto aún se están copiando/;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: (agent, text) => {
      if (text.includes('Agentes libres:')) agent.say('{"mode":"split","parts":[{"agent":"claude","task":"Una"},{"agent":"codex","task":"Otra"}]}');
      agent.done();
    },
  }, { prepare: id => new Promise<void>(done => { ready[id] = done; }) });
  work.add('claude-code', 'codex');
  await work.quiet();
  ready.codex!();
  work.session.send('Trabajad');
  await work.quiet();
  assert.deepEqual(work.agent('claude').sent.map(text => copying.test(text)), [false, true], 'Para repartir no le hacen falta.');
  assert.deepEqual(work.agent('codex').sent.map(text => copying.test(text)), [false], 'Las suyas ya habían llegado.');
  ready.claude!();
  await delay(0);
  work.session.send('Sigue', ['claude']);
  await work.quiet();
  assert.doesNotMatch(work.agent('claude').sent.at(-1)!, copying);
});

test('al quitar a un agente se deja de preparar su copia, y la de los demás sigue', async t => {
  const signals: Record<string, AbortSignal> = {};
  const work = await studio(t, { 'a.txt': 'a\n' }, {}, { prepare: async (id, _folder, signal) => { signals[id] = signal; } });
  work.add('claude-code', 'codex');
  await work.quiet();
  await work.session.removeAgent('claude');
  assert.deepEqual([signals.claude!.aborted, signals.codex!.aborted], [true, false]);
  await work.session.close();
  assert.equal(signals.codex!.aborted, true);
});

test('escribir a uno o detenerlo no toca a los demás', async t => {
  const work = await studio(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, {
    claude: agent => agent.edit('a.txt', 'a de Claude\n'), codex: agent => agent.edit('b.txt', 'a medias\n'), antigravity: () => {},
  });
  work.add('claude-code', 'codex', 'antigravity');
  work.session.send('Trabaja', ['claude']);
  work.session.send('Trabaja', ['codex']);
  work.session.send('Trabaja', ['antigravity']);
  await until('los tres trabajando', () => ['claude', 'codex', 'antigravity'].every(id => work.view(id).status === 'working' && work.agent(id).busy));
  work.session.send('Una cosa más', ['claude']);
  work.session.send('Otra', ['antigravity']);
  await until('que Claude la lea', () => work.agent('claude').sent.at(-1) === 'Una cosa más' && !work.items('person')[3]!.waiting.length);
  assert.deepEqual([work.agent('antigravity').sent.length, work.view('antigravity').queued, work.items('person')[4]!.waiting], [1, 1, ['antigravity']], 'Quien no admite mensajes a mitad de turno los deja en cola.');

  await work.session.stop('codex');
  await until('que Codex pare', () => work.view('codex').status === 'idle' && work.view('codex').pending.length);
  assert.deepEqual([work.view('claude').status, work.view('antigravity').status], ['working', 'working']);
  assert.equal(work.read('b.txt'), 'b\n', 'Un trabajo a medias no se une solo.');
  assert.deepEqual(work.items('notice').map(({ agent, text }) => [agent, text]), [['codex', 'Lo detuviste. Lo que haya cambiado sigue en su copia, sin unir.']]);
  work.agent('claude').done();
  await until('la unión de Claude', () => work.items('join').length === 1);
  assert.equal(work.read('a.txt'), 'a de Claude\n');

  work.session.joinNow('codex');
  await until('la unión de Codex', () => work.items('join').length === 2);
  assert.deepEqual([work.read('b.txt'), work.view('codex').pending], ['a medias\n', []]);
  work.agent('antigravity').done();
  await until('el mensaje en cola', () => work.agent('antigravity').sent.length === 2);
  assert.match(work.agent('antigravity').sent[1]!, /Cambió en tu copia[^\n]*a\.txt \(Claude\)[^\n]*\n<\/equipo>\n\nOtra$/);
  await work.session.removeAgent('antigravity');
  await work.quiet();
  assert.equal(work.items('notice').length, 1, 'Quitar a un agente no se anuncia como una parada.');
  await work.mirror();
});

test('un agente que se detiene por su cuenta lo dice, y lo que dejó a medias no se une solo', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: agent => { agent.edit('a.txt', 'a medias\n'); agent.done('interrupted'); } });
  work.add('claude-code');
  work.session.send('Trabaja', ['claude']);
  await until('que pare', () => work.view('claude').status === 'idle' && work.view('claude').pending.length === 1);
  assert.deepEqual(work.items('notice').map(({ tone, text }) => [tone, text]), [['warning', 'Claude detuvo su turno sin terminar. Lo que hizo sigue en su copia: escríbele cómo seguir.']]);
  assert.deepEqual([work.read('a.txt'), work.items('join')], ['a\n', []]);
});

test('unir un paquete nuevo avisa de que hay que instalarlo; cambiar un guion, no', async t => {
  const manifest = (scripts: string, more = '') => `{\n  "scripts": {\n    "test": "${scripts}"\n  }${more}\n}\n`;
  const work = await studio(t, { 'package.json': manifest('node --test') }, {
    claude: (agent, text) => {
      agent.edit('package.json', text.endsWith('guion') ? manifest('node --test tests') : manifest('node --test tests', ',\n  "dependencies": {\n    "zod": "^4.0.0"\n  }'));
      agent.done();
    },
  });
  work.add('claude-code');
  work.session.send('El guion', ['claude']);
  await until('la primera unión', () => work.items('join').length === 1);
  await work.quiet();
  assert.deepEqual(work.items('notice'), []);
  work.session.send('El paquete', ['claude']);
  await until('la segunda unión', () => work.items('join').length === 2);
  await work.quiet();
  assert.deepEqual(work.items('notice').map(item => item.text), ['Claude cambió las dependencias del proyecto. Instálalas en tu carpeta para usar lo que unió.']);
});

test('lo que se escribe desde LIENZO avisa de que habla del diseño, al empezar, a mitad de turno y en la cola', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: () => {}, antigravity: () => {} });
  work.add('claude-code', 'antigravity');
  await work.quiet();
  const claude = () => work.agent('claude'), antigravity = () => work.agent('antigravity');
  work.session.send('Más cálido', ['claude'], true);
  work.session.send('Traduce el léeme', ['antigravity']);
  await until('los dos trabajando', () => claude().busy && antigravity().busy);
  assert.match(claude().sent[0]!, /<equipo>[^]*La persona escribe desde LIENZO[^]*lienzo_read[^]*<\/equipo>\n\nMás cálido$/);
  assert.doesNotMatch(antigravity().sent[0]!, /LIENZO/);

  work.session.send('Y más aire', ['claude'], true);
  work.session.send('Corre las pruebas', ['claude']);
  await until('que Claude lea los dos', () => claude().sent.length === 3);
  assert.match(claude().sent[1]!, /desde LIENZO[^]*\n\nY más aire$/);
  assert.equal(claude().sent[2], 'Corre las pruebas');

  work.session.send('Avisa al acabar', ['antigravity']);
  work.session.send('El botón, más grande', ['antigravity'], true);
  antigravity().done();
  await until('la cola de Antigravity', () => antigravity().sent.length === 2);
  const queued = antigravity().sent[1]!;
  assert.equal(queued.split('desde LIENZO').length, 2, 'Se dice una vez aunque haya varios mensajes.');
  assert.ok(queued.includes('Avisa al acabar') && queued.includes('El botón, más grande'), queued);
  claude().done();
  antigravity().done();
  await work.quiet();
});

test('cada paso queda con el mensaje al que responde, aunque la persona escriba antes de que termine', async t => {
  const slow: Play = (agent, text) => { if (text.endsWith('Uno')) agent.say('Voy.'); else { agent.say('Hecho: ' + text.at(-1)); agent.done(); } };
  const work = await studio(t, { 'a.txt': 'a\n' }, { opencode: slow, antigravity: slow });
  work.add('opencode', 'antigravity');
  work.session.send('Uno', ['opencode', 'antigravity']);
  await until('los dos a la vez', () => work.items('text').length === 2);
  const [first] = work.items('person');
  assert.equal(first!.round, first!.id);

  // A uno, mientras trabajan: es parte de lo mismo. A todos, abre otra ronda que nadie ha leído todavía.
  work.session.send('Dos', ['opencode']);
  work.session.send('Tres', []);
  const [, aside, next] = work.items('person');
  assert.deepEqual([aside!.round, next!.round], [first!.id, next!.id]);
  work.agent('antigravity').say('Sigo con lo primero.');
  assert.equal(work.items('text').at(-1)!.round, first!.id);

  for (const id of ['opencode', 'antigravity']) work.agent(id).done();
  await work.quiet();
  assert.deepEqual(work.items('text').slice(3).map(item => item.round), work.items('text').slice(3).map(() => next!.id));
  assert.ok(work.items('text').length > 3);

  // Sin nadie trabajando, escribir a uno es empezar otra cosa.
  work.session.send('Cuatro', ['opencode']);
  const last = work.items('person').at(-1)!;
  assert.equal(last.round, last.id);
  await work.quiet();
  await work.mirror();

  // Al volver a abrirla se sigue en la misma ronda.
  await work.restart();
  work.session.warn('Aviso');
  assert.equal(work.items('notice').at(-1)!.round, last.id);
});

test('un mensaje que llega justo al acabar el turno no deja unir a medias', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: () => {} });
  work.add('claude-code');
  work.session.send('Uno');
  await until('el turno', () => work.view('claude').status === 'working' && work.agent('claude').busy);
  const agent = work.agent('claude');
  agent.edit('a.txt', 'primer turno\n');
  // El cliente acaba antes de leerlo y lo toma como un turno nuevo.
  agent.done();
  agent.send = async text => { agent.sent.push(text); agent.busy = true; return 'started'; };
  work.session.send('Dos');
  await delay(300);
  assert.equal(work.read('a.txt'), 'a\n');
  agent.edit('a.txt', 'segundo turno\n');
  agent.done();
  await work.quiet();
  assert.equal(work.read('a.txt'), 'segundo turno\n');
  assert.equal(work.items('join').length, 1);
});

test('un choque lo integra el agente y, si no puede, decide la persona', async t => {
  let fixes = 0;
  const work = await studio(t, { 'a.txt': 'original\n' }, {
    claude: agent => { agent.edit('a.txt', 'de Claude\n'); agent.done(); },
    codex: (agent, text) => {
      if (text.includes('choca') || text.includes('Todavía quedan')) {
        fixes++;
        assert.match(agent.read('a.txt'), /<<<<<<< tu-carpeta\nde Claude\n[\s\S]*=======\nde Codex/);
        if (fixes === 2) agent.edit('a.txt', 'de Claude y de Codex\n');
      } else agent.edit('a.txt', 'de Codex\n');
      if (!text.includes('despacio')) agent.done();
    },
  });
  work.add('claude-code', 'codex');
  work.session.send('despacio', ['codex']);
  await until('Codex trabajando', () => work.opened.codex?.[0]?.busy && existsSync(join(work.agent('codex').folder, 'a.txt')) && work.agent('codex').read('a.txt') === 'de Codex\n');
  work.session.send('Hazlo', ['claude']);
  await until('la unión de Claude', () => work.items('join').length === 1);
  work.agent('codex').done();
  await work.quiet();
  assert.deepEqual([fixes, work.read('a.txt')], [2, 'de Claude y de Codex\n']);
  assert.match(work.items('notice')[0]!.text, /^Codex integra su trabajo con el de Claude/);

  // Dos intentos sin quitar las marcas: decide la persona, y su carpeta no cambia entretanto.
  fixes = 10;
  work.session.send('despacio', ['codex']);
  await until('Codex otra vez', () => work.agent('codex').busy && work.agent('codex').read('a.txt') === 'de Codex\n');
  work.session.send('Hazlo', ['claude']);
  await until('la unión de Claude', () => work.items('join').length === 3);
  work.agent('codex').done();
  for (const when of ['al ocurrir', 'al volver']) {
    if (when === 'al volver') await work.restart();
    await until('la pausa ' + when, () => work.view('codex').pause);
    assert.deepEqual([fixes, work.view('codex').pause!.reason, work.view('codex').pause!.files, work.read('a.txt')], [12, 'clash', ['a.txt'], 'de Claude\n']);
  }
  assert.deepEqual(await work.session.clashSides('codex'), [{ path: 'a.txt', folder: 'de Claude\n', agent: 'de Codex\n' }]);
  await work.session.settle('codex', 'a.txt', 'agent');
  await until('la unión elegida', () => work.items('join').length === 4);
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.view('codex').status], ['de Codex\n', 'idle']);
  await work.mirror();
});

test('si al chocar vuelve un archivo que el agente había movido, se le dice qué hacer con él', async t => {
  const text = (at: number, line: string) => lines(24).replace(`línea ${at}\n`, line + '\n');
  const work = await studio(t, { 'utils.py': lines(24) }, {
    claude: (agent, request) => {
      if (request.includes('las dos versiones')) { agent.edit('utils/__init__.py', 'las dos cosas\n'); agent.done(); return; }
      rmSync(join(agent.folder, 'utils.py'));
      agent.edit('utils/__init__.py', text(5, 'retoque'));
    },
  });
  work.add('claude-code');
  work.session.send('Conviértelo en un paquete');
  await until('Claude trabajando', () => work.opened.claude?.[0]?.busy && existsSync(join(work.agent('claude').folder, 'utils/__init__.py')));
  put(work.project, { 'utils.py': text(15, 'corrección'), 'utils/__init__.py': 'otra cosa\n' });
  work.agent('claude').done();
  await work.quiet();
  assert.match(work.agent('claude').sent.at(-1)!, /Sigue en tu copia, porque uno lo borró o lo movió y otro lo cambió: utils\.py\. Si su contenido está ahora en otro archivo/);
  assert.deepEqual(work.items('join').map(item => item.join.kept), [[{ path: 'utils.py', reason: 'edited' }]]);
});

test('en un choque, a cada uno se le dice lo que le toca y con su nombre de ahora', async t => {
  const text = lines(12).replaceAll('línea', 'nota'), work = await studio(t, { 'a.txt': lines(12), 'foto.png': '\0uno', notas: text }, {
    claude: (agent, asked) => {
      if (asked.includes('las dos versiones')) { agent.edit('c.txt', 'las dos cosas\n'); agent.done(); return; }
      rmSync(join(agent.folder, 'a.txt'));
      agent.edit('c.txt', lines(12).replace('línea 1\n', 'de Claude\n'));
      agent.edit('foto.png', '\0dos');
      agent.edit('notas', 'cambiado\n' + text);
      agent.edit('nuevo/x.md', text);
    },
  });
  work.add('claude-code');
  work.session.send('Cámbialos');
  await until('Claude trabajando', () => work.opened.claude?.[0]?.busy && existsSync(join(work.agent('claude').folder, 'nuevo/x.md')));
  rmSync(join(work.project, 'notas'));
  put(work.project, { 'a.txt': lines(12).replace('línea 1\n', 'de la persona\n'), 'foto.png': '\0tres', 'nuevo/x.md': text, 'notas/uno.md': 'otra cosa\n' });
  work.agent('claude').done();
  await work.quiet();
  assert.equal(work.items('notice')[0]!.text, 'Claude integra su trabajo con el de los demás: cambiaron las mismas líneas en c.txt.');
  // Al agente, solo lo que puede arreglar él.
  assert.match(work.agent('claude').sent.at(-1)!, /Sigue en tu copia, porque uno lo borró o lo movió y otro lo cambió: notas \(2\)\. Si/);
  assert.deepEqual(work.items('join').map(item => item.join.kept), [[{ path: 'foto.png', reason: 'binary', beside: 'foto (Claude).png' }, { path: 'notas', reason: 'edited', beside: 'notas (2)' }]]);
});

test('si quien cambió las mismas líneas fue la persona, el aviso le habla de lo suyo', async t => {
  const work = await studio(t, { 'a.txt': 'uno\n' }, {
    codex: (agent, text) => {
      agent.edit('a.txt', text.includes('choca con el de la persona') ? 'mío y de Codex\n' : 'de Codex\n');
      if (!text.includes('despacio')) agent.done();
    },
  });
  work.add('codex');
  work.session.send('despacio');
  await until('Codex trabajando', () => work.opened.codex?.[0]?.busy && work.agent('codex').read('a.txt') === 'de Codex\n');
  put(work.project, { 'a.txt': 'mío\n' });
  work.agent('codex').done();
  await work.quiet();
  assert.equal(work.read('a.txt'), 'mío y de Codex\n');
  assert.equal(work.items('notice')[0]!.text, 'Codex integra su trabajo con el tuyo: cambiaron las mismas líneas en a.txt.');
});

test('lo que rompe la comprobación vuelve al agente antes de llegar a la carpeta', async t => {
  let runs = 0;
  const check: LiveCheck = {
    command: 'npm test',
    async run(folder) {
      runs++;
      writeFileSync(join(folder, 'informe.txt'), 'x');
      const bad = ['a.txt', 'b.txt'].find(file => readFileSync(join(folder, file), 'utf8').includes('roto'));
      return bad ? { state: 'failed', output: `falla ${bad}` } : { state: 'passed' };
    },
  };
  let stubborn = false;
  const work = await studio(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, {
    claude: (agent, text) => { agent.edit('a.txt', text.includes('falla a.txt') && !stubborn ? 'arreglado\n' : 'roto\n'); agent.done(); },
    codex: agent => { agent.edit('c.txt', 'c\n'); agent.done(); },
  }, { check });
  work.add('claude-code', 'codex');
  work.session.send('Hazlo', ['claude']);
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.items('join')[0]!.check, existsSync(join(work.project, 'informe.txt'))], ['arreglado\n', 'passed', false]);
  assert.equal(runs, 3, 'Falla, se mira cómo estaba antes y pasa la corrección.');

  stubborn = true;
  work.session.send('Otra vez', ['claude']);
  await work.quiet();
  assert.deepEqual([work.view('claude').pause?.reason, work.read('a.txt'), work.items('join').length], ['check', 'arreglado\n', 1]);
  assert.equal(runs, 6, 'Ya se sabía que la carpeta pasaba.');
  await work.restart();
  await work.quiet();
  assert.deepEqual([work.view('claude').pause?.reason, work.view('claude').status, work.agent('claude').sent.length], ['check', 'paused', 5], 'Al volver, la decisión sigue ahí y nadie gasta un turno.');
  work.session.joinNow('claude', true);
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.items('join')[1]!.check, work.view('claude').status], ['roto\n', 'skipped', 'idle']);

  work.session.send('Añade c', ['codex']);
  await work.quiet();
  assert.deepEqual([work.read('c.txt'), work.items('join')[2]!.check], ['c\n', 'failing'], 'No se culpa al agente de lo que ya fallaba.');
  work.session.send('Descarta', ['claude']);
  await work.quiet();
});

for (const whose of ['la comprobación', 'el propio agente']) test('el agente sabe qué falla aunque ' + whose + ' deje un programa con un archivo abierto', { skip: process.platform !== 'win32' }, async t => {
  const programs = new Map<string, () => Promise<void>>();
  const keep = async (path: string, text: string) => { if (!programs.has(path)) programs.set(path, await serve(path, text)); };
  const check: LiveCheck = {
    command: 'npm test',
    async run(folder) {
      if (whose === 'la comprobación') await keep(join(folder, 'informe.txt'), 'x');
      return readFileSync(join(folder, 'a.txt'), 'utf8').includes('roto') ? { state: 'failed', output: 'falla a.txt' } : { state: 'passed' };
    },
  };
  const work = await studio(t, { 'a.txt': 'a\n', 'datos.txt': 'uno\n' }, {
    async claude(agent, text) {
      if (whose === 'el propio agente') await keep(join(agent.folder, 'datos.txt'), 'dos\n');
      agent.edit('a.txt', text.includes('falla a.txt') ? 'arreglado\n' : 'roto\n');
      agent.done();
    },
  }, { check });
  work.add('claude-code');
  try {
    work.session.send('Hazlo', ['claude']);
    await work.quiet();
    assert.equal(work.view('claude').pause, undefined);
    assert.deepEqual([work.read('a.txt'), work.items('join').map(item => item.check), existsSync(join(work.project, 'informe.txt'))], ['arreglado\n', ['passed'], false]);
    assert.equal(work.read('datos.txt'), whose === 'la comprobación' ? 'uno\n' : 'dos\n');
  } finally { for (const close of programs.values()) await close(); }
});

for (const closes of [true, false]) test('si un programa abierto no deja ver si la comprobación ya fallaba, no se culpa al agente' + (closes ? '' : ', y si no lo cierra decide la persona'), { skip: process.platform !== 'win32' }, async t => {
  let close: (() => Promise<void>) | undefined;
  const work = await studio(t, { 'a.txt': 'a\n', 'datos.txt': 'uno\n' }, {
    async claude(agent) {
      if (!close) {
        agent.edit('a.txt', 'b\n');
        close = await serve(join(agent.folder, 'datos.txt'), 'dos\n');
      } else if (closes) await close();
      agent.done();
    },
  }, { check: { command: 'npm test', run: async () => ({ state: 'failed', output: 'una prueba de antes' }) } });
  work.add('claude-code');
  try {
    work.session.send('Hazlo', ['claude']);
    await work.quiet();
    const told = work.agent('claude').sent[1]!;
    assert.match(told, /no pasa la comprobación del proyecto\. No se pudo mirar si ya fallaba antes[^]*una prueba de antes/);
    assert.doesNotMatch(told, /sí pasaba/);
    if (!closes) {
      assert.deepEqual(work.view('claude').pause, { reason: 'check', message: 'El trabajo de Claude no pasa la comprobación. Quizá ya fallaba antes: no se pudo mirar, porque un programa tiene abierto un archivo de su copia. Tu carpeta no cambió.' });
      assert.deepEqual([work.items('join').length, work.read('a.txt')], [0, 'a\n']);
      work.session.joinNow('claude', true);
      await work.quiet();
    }
    assert.deepEqual([work.view('claude').pause, work.items('join').map(item => item.check), work.read('a.txt'), work.read('datos.txt')], [undefined, [closes ? 'failing' : 'skipped'], 'b\n', 'dos\n']);
  } finally { await close?.(); }
});

test('si un programa no deja descartar un archivo, lo saben la persona y el agente', { skip: process.platform !== 'win32' }, async t => {
  let close: (() => Promise<void>) | undefined;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent) {
      if (close) return agent.done();
      agent.edit('a.txt', 'b\n');
      close = await serve(join(agent.folder, 'app.db-wal'), 'suyo');
      agent.edit('app.db', 'suyo');
      agent.done('interrupted');
    },
  });
  const told = () => /<equipo>[^]*<\/equipo>/.exec(work.agent('claude').sent.at(-1)!)?.[0] ?? '';
  work.add('claude-code');
  try {
    work.session.send('Hazlo', ['claude']);
    await work.quiet();
    await work.session.discard('claude');
    assert.match(work.items('notice').at(-1)!.text, /^No se pudo descartar todo: un programa tiene abierto app\.db-wal en la copia de Claude\./);
    work.session.send('Otra cosa', ['claude']);
    await work.quiet();
    assert.match(told(), /ya no cuenta como trabajo tuyo: app\.db-wal\./);
    await close!();
    work.session.send('Otra más', ['claude']);
    await work.quiet();
    assert.deepEqual([told(), work.view('claude').pending, ['app.db', 'app.db-wal'].filter(name => existsSync(join(work.agent('claude').folder, name)))], ['', [], []]);
  } finally { await close?.(); }
});

test('a quien espera la parte de otro se le dice si no ha llegado a su copia', { skip: process.platform !== 'win32' }, async t => {
  let close: (() => Promise<void>) | undefined;
  const work = await studio(t, { 'datos.txt': 'uno\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"split","parts":[{"agent":"claude","task":"La pantalla"},{"agent":"codex","task":"La API"}]}');
      else if (text.includes('Tu parte:')) {
        agent.edit('pantalla.js', 'pantalla\n');
        close = await serve(join(agent.folder, 'datos.txt'), 'uno\n');
        agent.say('Hecha. <pendiente>llamar a la API, que irá en api.js</pendiente>');
      }
      agent.done();
    },
    async codex(agent) {
      await until('la unión de Claude', () => work.items('join').length);
      agent.edit('api.js', 'api\n');
      agent.edit('datos.txt', 'dos\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex');
  try {
    work.session.send('Hagan la pantalla y su API');
    await work.quiet();
    const last = work.agent('claude').sent.at(-1)!;
    assert.match(last, /Tu copia todavía no tiene lo último de los demás[^]*Completa ahora lo que dejaste pendiente: «llamar a la API, que irá en api\.js»/);
    assert.doesNotMatch(last, /a tu alcance/);
    await close!();
    work.session.send('¿Y ahora?', ['claude']);
    await work.quiet();
    assert.match(work.agent('claude').sent.at(-1)!, /^<equipo>\nCodex está libre\.\nCambió en tu copia desde tu último turno: api\.js \(Codex\), datos\.txt \(Codex\)\n<\/equipo>/);
    assert.equal(work.agent('claude').read('api.js'), 'api\n');
  } finally { await close?.(); }
});

for (const then of ['lo une', 'la persona lo detiene']) test('a quien no puede unir por un programa suyo se le dice que lo cierre, y una sola vez aunque ' + (then === 'lo une' ? 'siga después' : then), { skip: process.platform !== 'win32' }, async t => {
  let close: (() => Promise<void>) | undefined, closed = false;
  const work = await studio(t, { 'datos.txt': 'uno\n' }, {
    async claude(agent, text) {
      if (text.includes('Pon un botón')) {
        agent.edit('boton.js', 'botón\n');
        close = await serve(join(agent.folder, 'datos.txt'), 'uno\n');
        await until('la unión de Codex', () => work.items('join').length);
      } else if (/Si ese programa es tuyo y sigue abierto, ciérralo/.test(text) && !closed) {
        await close!();
        closed = true;
        if (then !== 'lo une') return;
      }
      agent.done();
    },
    async codex(agent) { agent.edit('datos.txt', 'dos\n'); agent.done(); },
  });
  work.add('claude-code', 'codex');
  try {
    work.session.send('Pon un botón', ['claude']);
    await until('el servidor de Claude', () => close);
    work.session.send('Cambia los datos', ['codex']);
    await work.quiet();
    assert.equal(work.agent('claude').read('datos.txt'), 'uno\n');
    work.session.send('Sigue', ['claude']);
    await until('el servidor cerrado', () => closed);
    if (then !== 'lo une') await work.session.stop('claude');
    await work.quiet();
    work.session.send('¿Y ahora?', ['claude']);
    await work.quiet();
    const [, second, third] = work.agent('claude').sent.slice(-3);
    assert.match(second!, /Tu copia todavía no tiene lo último de los demás/);
    assert.doesNotMatch(third!, /todavía no tiene lo último/);
    // Lo que la persona detuvo a medias espera a que ella decida.
    if (then === 'lo une') assert.deepEqual(['boton.js', 'datos.txt'].map(work.read), ['botón\n', 'dos\n']);
  } finally { await close?.(); }
});

for (const how of ['no sale', 'se queda sin cuota']) test('si el mensaje que le dice a un agente que a su copia le falta algo ' + how + ', se le repite', { skip: process.platform !== 'win32' }, async t => {
  let close: (() => Promise<void>) | undefined, failed = false;
  const work = await studio(t, { 'datos.txt': 'uno\n' }, {
    async claude(agent, text) {
      if (text.includes('Pon un botón')) {
        agent.edit('boton.js', 'botón\n');
        close = await serve(join(agent.folder, 'datos.txt'), 'uno\n');
        await until('la unión de Codex', () => work.items('join').length);
      } else if (!failed) {
        failed = true;
        agent.busy = false;
        return agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' });
      } else if (/Si ese programa es tuyo y sigue abierto, ciérralo/.test(text)) await close!();
      agent.done();
    },
    async codex(agent) { agent.edit('datos.txt', 'dos\n'); agent.done(); },
  });
  work.add('claude-code', 'codex');
  try {
    work.session.send('Pon un botón', ['claude']);
    await until('el programa de Claude', () => close);
    work.session.send('Cambia los datos', ['codex']);
    await work.quiet();
    if (how === 'no sale') work.agent('claude').send = async () => { failed = true; throw new LiveAgentError('client', 'Se cerró'); };
    work.session.send('Usa los datos nuevos', ['claude']);
    await work.quiet();
    assert.deepEqual([failed, work.view('claude').status], [true, 'paused']);
    work.session.retry('claude');
    await work.quiet();
    assert.match(work.agent('claude').sent.at(-1)!, /Tu copia todavía no tiene lo último de los demás/);
    assert.deepEqual(['boton.js', 'datos.txt'].map(work.read), ['botón\n', 'dos\n']);
  } finally { await close?.(); }
});

test('a quien suelta a tiempo lo que le impedía unir no se le dice que le falta algo', { skip: process.platform !== 'win32' }, async t => {
  let close: (() => Promise<void>) | undefined, failed = 0;
  const work = await studio(t, { 'datos.txt': 'uno\n' }, {
    async claude(agent, text) {
      if (text.includes('Pon un botón')) {
        agent.edit('boton.js', 'botón\n');
        close = await serve(join(agent.folder, 'datos.txt'), 'uno\n');
        await until('el cambio de la persona', () => work.read('datos.txt') === 'dos\n');
      }
      agent.done();
    },
  });
  work.add('claude-code');
  // El programa se cierra justo después del primer intento.
  const copies = work.session['copies'], plan = copies.plan.bind(copies);
  copies.plan = (...all: Parameters<typeof plan>) => plan(...all).catch(async error => { failed++; await close!(); throw error; });
  try {
    work.session.send('Pon un botón', ['claude']);
    await until('el programa', () => close);
    put(work.project, { 'datos.txt': 'dos\n' });
    await work.quiet();
    assert.deepEqual([failed, ...['boton.js', 'datos.txt'].map(work.read)], [1, 'botón\n', 'dos\n']);
    work.session.send('¿Y ahora?', ['claude']);
    await work.quiet();
    assert.doesNotMatch(work.agent('claude').sent.at(-1)!, /todavía no tiene lo último/);
  } finally { await close?.(); }
});

test('si reparte quien no puede unir por un programa suyo, se le dice al empezar su parte', { skip: process.platform !== 'win32' }, async t => {
  const closes: (() => Promise<void>)[] = [], asked: string[] = [], late = /Tu copia todavía no tiene lo último de los demás/;
  const play = (name: string): Play => async (agent, text) => {
    if (text.includes('Antes de que nadie empiece')) {
      asked.push(text);
      agent.say('{"mode":"split","parts":[{"agent":"claude","task":"Todo"}]}');
    } else if (text.includes('Empiecen')) {
      agent.edit(name + '.txt', name + '\n');
      closes.push(await serve(join(agent.folder, 'datos.txt'), 'uno\n'));
      await until('el cambio de la persona', () => work.read('datos.txt') === 'dos\n');
    } else if (text.includes('Tu parte:')) asked.push(text);
    agent.done();
  };
  const work = await studio(t, { 'datos.txt': 'uno\n' }, { claude: play('claude'), codex: play('codex') });
  work.add('claude-code', 'codex');
  try {
    for (const name of ['claude', 'codex']) work.session.send('Empiecen', [name]);
    await until('los dos programas', () => closes.length === 2);
    put(work.project, { 'datos.txt': 'dos\n' });
    await work.quiet();
    assert.deepEqual(['claude', 'codex'].map(id => work.view(id).pause?.reason), ['folder', 'folder']);
    work.session.send('Sigan');
    await work.quiet();
    assert.deepEqual(asked.map(text => late.test(text)), [false, true]);
  } finally { for (const close of closes) await close(); }
});

test('dos añadidos en el mismo punto se unen solos si la comprobación los respalda, y vuelven al agente si la rompen', async t => {
  const check: LiveCheck = { command: 'npm test', run: async folder => /sin par[^]*sin par/.test(readFileSync(join(folder, 'a.txt'), 'utf8')) ? { state: 'failed', output: 'hay dos sin par' } : { state: 'passed' } };
  const started = new Set<string>();
  const add = (name: string): Play => async (agent, text) => {
    if (text.includes('hay dos sin par')) agent.swap('a.txt', `sin par de ${name}`, `con par de ${name}`);
    else {
      const kind = text.includes('Otra') ? 'sin par' : 'línea', before = agent.read('a.txt');
      started.add(kind + name);
      await until('que empiecen los dos', () => started.has(kind + 'Claude') && started.has(kind + 'Codex'));
      agent.edit('a.txt', `${before}${kind} de ${name}\n`);
    }
    agent.done();
  };
  const work = await studio(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, { claude: add('Claude'), codex: add('Codex'), opencode: agent => { agent.edit('b.txt', 'c\n'); agent.done(); } }, { check });
  work.add('claude-code', 'codex', 'opencode');
  // Una unión comprobada dice que la carpeta está bien: desde ahí, si algo falla es por lo nuevo.
  work.session.send('Prepara', ['opencode']);
  await work.quiet();
  work.session.send('Una', ['claude', 'codex']);
  await work.quiet();
  assert.deepEqual([work.read('a.txt').split('\n').sort(), work.items('notice')], [['', 'a', 'línea de Claude', 'línea de Codex'], []]);
  assert.deepEqual(['claude', 'codex'].map(id => work.agent(id).sent.length), [1, 1], 'Nadie gasta un turno en integrar.');

  work.session.send('Otra', ['claude', 'codex']);
  await work.quiet();
  assert.equal(work.items('join').length, 5);
  assert.match(work.read('a.txt'), /^a\nlínea[^]*\nsin par de (?:Claude\ncon par de Codex|Codex\ncon par de Claude)\n$/);
  assert.match(work.items('notice').map(item => item.text).join(), /^La comprobación falla al unir el trabajo de \w+\. Lo corrige/);
});

test('la persona pasa delante de una unión que espera o se comprueba', async t => {
  let checking = 0;
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: (agent, text) => { agent.edit('a.txt', text.includes('Dos') ? 'dos\n' : 'uno\n'); agent.done(); } }, {
    check: { command: 'x', async run(_folder, signal) { if (++checking === 1) await delay(60_000, undefined, { signal }).catch(() => {}); return { state: 'passed' }; } },
  });
  work.add('claude-code');
  work.session.send('Uno');
  await until('la comprobación', () => work.view('claude').status === 'checking');
  assert.deepEqual(work.view('claude').doing, { action: 'command', title: 'x' });
  work.session.send('Dos');
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.items('join').length, checking], ['dos\n', 1, 2]);
});

test('si la persona cambia lo mismo mientras se comprueba, también se comprueba lo suyo', async t => {
  let saves = 1;
  const seen: string[] = [];
  const check: LiveCheck = {
    command: 'npm test',
    async run(folder) {
      const text = readFileSync(join(folder, 'a.txt'), 'utf8');
      seen.push(text);
      if (saves-- > 0) put(work.project, { 'a.txt': work.read('a.txt').replace(/línea 9.*/, `línea 9 mía ${saves}`) });
      return /línea 1 de Claude[^]*línea 9 mía/.test(text) ? { state: 'failed', output: 'no casan' } : { state: 'passed' };
    },
  };
  const work = await studio(t, { 'a.txt': lines(9) }, {
    claude: (agent, text) => {
      if (text.includes('no casan')) agent.swap('a.txt', 'línea 1 de Claude', 'línea 1 corregida');
      else agent.edit('a.txt', agent.read('a.txt').replace(/línea 1( .*)?\n/, text.includes('Dos') ? 'línea 1 dos\n' : 'línea 1 de Claude\n'));
      agent.done();
    },
  }, { check });
  work.add('claude-code');
  work.session.send('Uno');
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.items('join').map(item => item.check)], [lines(9).replace('línea 1\n', 'línea 1 corregida\n').replace('línea 9', 'línea 9 mía 0'), ['passed']]);
  assert.equal(seen.length, 4, 'Lo suyo, con lo de la persona, cómo estaba antes y la corrección.');

  // Quien guarda sin parar no deja la unión esperando para siempre, y ARCONTE no dice que comprobó lo que no comprobó.
  saves = 99;
  work.session.send('Dos');
  await work.quiet();
  assert.deepEqual([seen.length, work.items('join').map(item => item.check), work.read('a.txt').includes('línea 1 dos'), work.read('a.txt').includes('línea 9 mía 96')], [7, ['passed', undefined], true, true]);
});

test('una carpeta que no deja de cambiar pausa a ese agente y no bloquea a los demás', async t => {
  const apply = t.mock.method(LiveCopies.prototype, 'apply', async () => null);
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: agent => { agent.edit('a.txt', 'b\n'); agent.done(); }, codex: agent => { agent.edit('c.txt', 'c\n'); agent.done(); } });
  work.add('claude-code', 'codex');
  work.session.send('Hazlo', ['claude']);
  await work.quiet();
  assert.deepEqual([work.view('claude').pause?.reason, work.read('a.txt')], ['folder', 'a\n']);
  apply.mock.restore();
  work.session.send('Hazlo', ['codex']);
  await work.quiet();
  assert.equal(work.read('c.txt'), 'c\n');
  work.session.retry('claude');
  await work.quiet();
  assert.deepEqual([work.view('claude').pause, work.read('a.txt')], [undefined, 'b\n']);
});

for (const what of ['plan', 'apply', 'tidy', 'before'] as const) test('un archivo de la copia que está ocupado un momento no pausa al agente ni lo despierta otra vez: ' + what, async t => {
  const method = LiveCopies.prototype[what] as (...args: unknown[]) => Promise<unknown>;
  let busy = 2, turns = 0;
  t.mock.method(LiveCopies.prototype as unknown as Record<string, typeof method>, what, function (this: LiveCopies, ...args: unknown[]) {
    if (busy-- > 0) throw new LiveCopiesError('file-busy', 'Ocupado.');
    return method.apply(this, args);
  });
  // La comprobación falla, y ya fallaba antes de su cambio.
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: agent => { turns++; agent.edit('a.txt', 'b\n'); agent.done(); } }, { check: { command: 'x', run: async () => ({ state: 'failed', output: 'no' }) } });
  work.add('claude-code');
  work.session.send('Hazlo');
  await work.quiet();
  assert.ok(busy < 0);
  assert.deepEqual([work.view('claude').pause, work.read('a.txt'), work.items('join').map(item => item.check), turns], [undefined, 'b\n', ['failing'], 1]);
});

test('quien deja de esperar su turno para unir sigue contando lo que cambia', async t => {
  let release = () => {};
  const held = new Promise<void>(done => { release = done; });
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: agent => { agent.edit('a.txt', 'b\n'); agent.done(); },
    codex: async (agent, text) => {
      agent.edit(text.includes('Más') ? 'dos.txt' : 'uno.txt', 'x\n');
      if (text.includes('Más')) {
        agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'dos.txt', state: 'done' });
        await held;
      }
      agent.done();
    },
  }, { check: { command: 'x', async run() { await held; return { state: 'passed' }; } } });
  work.add('claude-code', 'codex');
  work.session.send('Hazlo', ['claude']);
  await until('la comprobación', () => work.view('claude').status === 'checking');
  work.session.send('Hazlo', ['codex']);
  await until('que espere', () => work.view('codex').status === 'joining');
  work.session.send('Más', ['codex']);
  await until('lo nuevo', () => work.view('codex').pending.some(file => file.path === 'dos.txt'));
  release();
  await work.quiet();
  assert.deepEqual([work.read('uno.txt'), work.read('dos.txt')], ['x\n', 'x\n']);
});

test('descartar mientras se mira cómo estaba la carpeta no devuelve lo descartado', async t => {
  let runs = 0;
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: (agent, text) => { agent.edit(text.includes('Otra') ? 'b.txt' : 'a.txt', 'nuevo\n'); agent.done(); } }, {
    check: {
      command: 'x',
      async run(_folder, signal) {
        if (++runs > 2) return { state: 'passed' };
        if (runs === 2) await delay(60_000, undefined, { signal }).catch(() => {});
        return { state: 'failed', output: 'no' };
      },
    },
  });
  work.add('claude-code');
  work.session.send('Una');
  await until('que se mire cómo estaba antes', () => runs === 2);
  await work.session.discard('claude');
  await work.quiet();
  assert.deepEqual([work.agent('claude').read('a.txt'), work.view('claude').pending], ['a\n', []]);
  work.session.send('Otra');
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.read('b.txt'), work.items('join').map(item => item.join.files.map(file => file.path))], ['a\n', 'nuevo\n', [['b.txt']]]);
});

for (const when of ['se comprueba', 'se abre su programa']) test(`descartar lo que hizo un agente mientras ${when} no lo une con el encargo que lo espera`, async t => {
  let runs = 0, hold = false, free!: () => void;
  const held = new Promise<void>(done => { free = done; }), checks = when === 'se comprueba';
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      const invoice = text.includes('Factura');
      agent.edit(invoice ? 'factura.txt' : 'a.txt', 'nuevo\n');
      if (invoice || checks) agent.done();
    },
    codex(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' })); else agent.edit('suma.txt', 'suma\n');
      agent.done();
    },
  }, {
    ...(checks && { check: { command: 'x', async run(_folder, signal) { if (++runs === 1) await delay(60_000, undefined, { signal }).catch(() => {}); return { state: 'passed' }; } } }),
    open: () => hold && held,
  });
  work.add('claude-code', 'codex');
  work.session.send('Una', ['claude']);
  if (checks) {
    await until('la comprobación', () => work.view('claude').status === 'checking');
    work.session.send('Factura y suma');
    await until('su parte en cola', () => work.view('claude').queued);
  } else {
    await until('que empiece', () => work.opened.claude?.[0] && work.agent('claude').read('a.txt') === 'nuevo\n');
    await work.session.stop('claude');
    await work.quiet();
    await work.restart();
    hold = true;
    work.session.send('Factura', ['claude']);
    await until('que se abra', () => work.view('claude').status === 'starting');
  }
  const discarded = work.session.discard('claude');
  free();
  await discarded;
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.read('factura.txt')], ['a\n', 'nuevo\n']);
  assert.deepEqual(work.items('join').filter(item => item.agent === 'claude').map(item => item.join.files.map(file => file.path)), [['factura.txt']]);
});

test('sin cuota se pausa solo ese agente y al reintentar retoma lo que hacía', async t => {
  let quota = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    codex: agent => {
      if (quota) return agent.done();
      agent.tell({ type: 'text', text: 'Empiezo' });
      agent.busy = false;
      agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota', resetsAt: '2026-12-22T00:00:00.000Z' });
    },
    claude: agent => { agent.edit('a.txt', 'listo\n'); agent.done(); },
  });
  work.add('codex', 'claude-code');
  work.session.send('Haz A', ['codex']);
  await work.quiet();
  assert.deepEqual(work.view('codex').pause, { reason: 'quota', message: 'Sin cuota', resetsAt: '2026-12-22T00:00:00.000Z' });
  assert.deepEqual(work.items('text').map(item => [item.text, item.open]), [['Empiezo', undefined]]);
  work.session.send('Haz B');
  await work.quiet();
  assert.equal(work.read('a.txt'), 'listo\n', 'Un mensaje al equipo no espera a quien está en pausa.');
  work.session.send('Y esto', ['codex']);
  assert.deepEqual([work.view('codex').status, work.view('codex').queued, work.agent('codex').sent.length], ['paused', 1, 1]);

  quota = true;
  work.session.retry('codex');
  await work.quiet();
  assert.equal(work.opened.codex!.length, 2);
  assert.equal(work.agent('codex').conversation, 'codex-1', 'Retoma la misma conversación.');
  assert.match(work.agent('codex').sent[0]!, /se cortó[\s\S]*Haz A[\s\S]*Y esto$/);
  await work.mirror();
});

test('si el cliente cuenta por qué se para como si fuera su respuesta, no se repite', async t => {
  const says = '⚠ Individual quota reached.\nResets in 48h.', message = '⚠ Individual quota reached. Resets in 48h.';
  for (const [said, told] of [[says, []], ['Empiezo por la lista.', [message]]] as const) {
    const work = await studio(t, { 'a.txt': 'a\n' }, {
      claude: agent => {
        agent.tell({ type: 'text', text: said });
        agent.busy = false;
        agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message });
      },
    });
    work.add('claude-code');
    work.session.send('Haz A');
    await work.quiet();
    assert.deepEqual([work.items('text').map(item => item.text), work.items('notice').map(item => item.text), work.view('claude').pause?.message], [[said], told, message]);
  }
});

test('un programa que falla una vez al abrirse se vuelve a abrir solo; a la segunda, ese agente queda en pausa', async t => {
  for (const [fails, status] of [[1, 'idle'], [2, 'paused']] as const) {
    let left = fails;
    const work = await studio(t, { 'a.txt': 'a\n' }, { codex: agent => { agent.edit('a.txt', 'b\n'); agent.done(); } }, {
      open() { if (left-- > 0) throw new LiveAgentError('client', 'Codex tardó demasiado en responder.'); },
    });
    work.add('codex');
    work.session.send('Haz esto');
    await work.quiet();
    assert.deepEqual([work.view('codex').status, work.items('notice').length, work.read('a.txt')], [status, fails - 1, fails === 1 ? 'b\n' : 'a\n']);
    if (fails === 1) assert.equal(work.agent('codex').sent[0], 'Haz esto', 'Sin conversación anterior no hay nada que recordarle.');
  }
});

test('el primer mensaje se reparte aunque el equipo se esté abriendo, y si quien reparte no puede seguir lo reparte otro', async t => {
  const divide: Play = (agent, text) => {
    if (text.includes('Antes de que nadie empiece')) agent.say(JSON.stringify({ mode: 'split', parts: [...text.matchAll(/\("([\w-]+)"\)/g)].map(([, id]) => ({ agent: id, task: 'Parte de ' + id })) }));
    agent.done();
  };
  const spent: Play = agent => { agent.busy = false; agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' }); };
  for (const [plays, open, pieces] of [
    [{ claude: divide }, undefined, ['claude', ['claude', 'codex', 'opencode']]],
    [{ claude: spent }, undefined, ['codex', ['codex', 'opencode']]],
    [{ claude: divide }, (spec: LiveAgentSpec) => { if (spec.id === 'claude') throw new LiveAgentError('client', 'No se pudo abrir'); }, ['codex', ['codex', 'opencode']]],
  ] as const) {
    const work = await studio(t, { 'a.txt': 'a\n' }, { codex: divide, opencode: divide, ...plays }, open && { open });
    work.add('claude-code', 'codex', 'opencode');
    work.session.send('Hagan esto');
    await work.quiet();
    assert.deepEqual(work.items('split').map(item => [item.agent, item.parts.map(part => part.agent)]), [pieces]);
    assert.deepEqual(work.items('person').map(item => [item.waiting, item.missed]), [[[], undefined]]);
    assert.equal(work.view('claude').queued, 0);
    assert.match(work.agent('opencode').sent.join(), /Tu parte:\nParte de opencode/);
    await work.mirror();
  }

  // Sin nadie más que pueda, el mensaje espera a quien está en pausa.
  const alone = await studio(t, { 'a.txt': 'a\n' }, { claude: spent, codex: spent });
  alone.add('claude-code', 'codex');
  alone.session.send('Hagan esto');
  await alone.quiet();
  assert.deepEqual([alone.view('claude').pause?.reason, alone.view('codex').pause?.reason, alone.items('split').length, alone.items('person')[0]!.waiting.length], ['quota', 'quota', 0, 2]);
});

test('lo que un agente deja a la espera de otro se le devuelve una vez, cuando los demás acaban', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"split","parts":[{"agent":"claude","task":"Portada"},{"agent":"codex","task":"Detalle"}]}');
      else if (text.includes('Completa ahora')) { agent.say(`Enlazado con ${agent.read('b.txt').trim()}. <pendiente>otra cosa</pendiente>`); }
      else { agent.say('Portada lista.\n\n<pendiente>enlazar con el detalle</pendiente>'); free = true; }
      agent.done();
    },
    async codex(agent) { await until('que Claude acabe', () => free && work.view('claude').status === 'idle'); agent.edit('b.txt', 'detalle\n'); agent.say('Hecho'); agent.done(); },
  });
  work.add('claude-code', 'codex');
  work.session.send('Portada y detalle');
  await until('la vuelta', () => work.opened.claude?.[0]?.sent.length === 3 && !work.session.working);
  assert.deepEqual(work.items('text').map(item => [item.agent, item.text, item.round]), [
    ['claude', 'Portada lista.\n\n**Pendiente:** enlazar con el detalle', 1], ['codex', 'Hecho', 1], ['claude', 'Enlazado con detalle. **Pendiente:** otra cosa', 1]]);
  assert.match(work.agent('claude').sent[1]!, /<pendiente>/);
  assert.match(work.agent('claude').sent[2]!, /«enlazar con el detalle»/);
  await delay(50);
  assert.equal(work.agent('claude').sent.length, 3, 'Una sola vez por ronda.');
  await work.mirror();
  for (const [given, expected] of [
    ['Listo', { text: 'Listo' }], ['Listo <pending>a\nb</pending>', { text: 'Listo **Pendiente:** a\nb', pending: 'a\nb' }], ['Listo <pendiente>sin cerrar', { text: 'Listo **Pendiente:** sin cerrar', pending: 'sin cerrar' }], ['Listo <pendiente> </pendiente>', { text: 'Listo' }],
    ['Listo <pendiente>Nada de lo mío. $&</pendiente> Fin', { text: 'Listo Nada de lo mío. $& Fin' }], ['<pendiente>No me falta nada</pendiente>', { text: 'No me falta nada' }],
    ['<pendiente>No hay pantalla de destino</pendiente>', { text: '**Pendiente:** No hay pantalla de destino', pending: 'No hay pantalla de destino' }],
  ] as const) assert.deepEqual(takePending(given), expected);
  for (const [given, expected] of [['Listo', undefined], ['Son las cinco.\n', undefined], ['Estaba hecho. <completo/>\n', 'Estaba hecho.'], ['Done <complete />', 'Done'], ['Listo <completo> </completo> Fin', 'Listo  Fin'], ['<completo>', 'Ya estaba completo.']] as const) assert.equal(takeComplete(given), expected);
});

test('si otro no puede seguir, lo pendiente se devuelve con lo que haya, y otra vez cuando siga o lo quiten', async t => {
  for (const ending of ['sigue', 'quitado'] as const) {
    let spent = true;
    const work = await studio(t, { 'a.txt': 'a\n' }, {
      async claude(agent, text) {
        if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"split","parts":[{"agent":"claude","task":"Portada"},{"agent":"codex","task":"Detalle"},{"agent":"opencode","task":"Índice"}]}');
        else if (text.includes('está en pausa sin terminar')) agent.say('Índice enlazado. <pendiente>enlazar con el detalle</pendiente>');
        else if (text.includes('Completa ahora')) agent.say('Todo enlazado. <pendiente>otra cosa</pendiente>');
        else { await until('que Codex se pare', () => work.view('codex').status === 'paused'); agent.say('Portada lista. <pendiente>enlazar con el detalle y el índice</pendiente>'); }
        agent.done();
      },
      codex(agent) {
        agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'detalle.txt', state: 'running' });
        if (!spent) { agent.edit('detalle.txt', 'detalle\n'); return agent.done(); }
        agent.busy = false;
        agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' });
      },
    });
    work.add('claude-code', 'codex', 'opencode');
    work.session.send('Portada, detalle e índice');
    const sent = () => work.opened.claude?.[0]?.sent ?? [];
    await until('la primera vuelta', () => sent().length === 3 && !work.session.working);
    assert.match(sent()[2]!, /^<equipo>\nCodex está en pausa y ahora no puede trabajar\.\nOpenCode está libre\.[\s\S]*«enlazar con el detalle y el índice»/);
    await delay(50);
    assert.equal(sent().length, 3, 'Mientras siga en pausa no se repite.');

    spent = false;
    if (ending === 'sigue') work.session.retry('codex'); else await work.session.removeAgent('codex');
    await until('la segunda vuelta', () => sent().length === 4 && !work.session.working);
    assert.match(sent()[3]!, /Completa ahora lo que dejaste pendiente: «enlazar con el detalle»\. Si ya está hecho, dilo en una frase\.$/);
    await delay(50);
    assert.equal(sent().length, 4, 'Con todo terminado, una sola vez.');
    await work.mirror();
  }
});

test('una pausa por cuota sigue al volver a abrir ARCONTE, con lo que ese agente tenía entre manos y lo que otros esperan de él', async t => {
  let spent = true;
  const resetsAt = '2026-12-24T20:01:00.000Z', work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"split","parts":[{"agent":"claude","task":"Portada"},{"agent":"codex","task":"Detalle"}]}');
      else agent.say(text.includes('Completa ahora') ? 'Enlazado.' : 'Portada lista. <pendiente>enlazar con el detalle</pendiente>');
      agent.done();
    },
    codex(agent) {
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'detalle.txt', state: 'running' });
      if (!spent) { agent.edit('detalle.txt', 'detalle\n'); return agent.done(); }
      agent.busy = false;
      agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota', resetsAt });
    },
  });
  work.add('claude-code', 'codex');
  work.session.send('Portada y detalle');
  await until('que se quede esperando', () => work.items('text').length === 1 && !work.session.working);
  await delay(50);
  assert.equal(work.agent('claude').sent.length, 2, 'Con el otro en pausa no hay nada nuevo que completar.');
  work.session.send('Con letra grande', ['codex']);
  await work.restart();
  assert.deepEqual([work.view('codex').status, work.view('codex').pause], ['paused', { reason: 'quota', message: 'Sin cuota', resetsAt }]);
  assert.deepEqual(work.items('person').map(item => [item.waiting, item.missed]), [[[], undefined], [['codex'], undefined]], 'Lo que se le escribió en pausa lo leerá al volver.');
  await delay(50);
  assert.deepEqual([work.opened.claude!.length, work.opened.codex!.length], [1, 1], 'Abrir la conversación no pone a nadie a trabajar.');

  spent = false;
  work.session.retry('codex');
  await until('lo que Claude dejó pendiente', () => work.opened.claude!.length === 2 && !work.session.working);
  assert.match(work.agent('codex').sent[0]!, /se cortó[\s\S]*Tu parte:\nDetalle[\s\S]*Con letra grande$/);
  assert.match(work.agent('claude').sent[0]!, /«enlazar con el detalle»/);
  assert.deepEqual([work.read('detalle.txt'), work.items('person').at(-1)!.waiting], ['detalle\n', []]);
  await work.mirror();
});

test('lo pendiente no se pierde al cerrar ARCONTE con otro trabajando, ni cuando la persona sigue con otra cosa', async t => {
  const divide = (agent: Agent, parts: Record<string, string>) => agent.say(JSON.stringify({ mode: 'split', parts: Object.entries(parts).map(([id, task]) => ({ agent: id, task })) }));
  let halfway = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) divide(agent, { claude: 'Portada', [text.includes('Segundo') ? 'opencode' : 'codex']: 'Detalle' });
      else if (text.includes('Completa ahora')) agent.say('Enlazado.');
      else agent.say(`Lista. <pendiente>${text.includes('Segundo') ? 'lo segundo' : 'lo primero'}</pendiente>`);
      agent.done();
    },
    codex(agent) { if (!halfway) agent.done(); },
    opencode: agent => agent.done(),
  });
  work.add('claude-code', 'codex', 'opencode');
  const told = () => (work.opened.claude ?? []).flatMap(agent => agent.sent).flatMap(text => /pendiente: «([^»]+)»/.exec(text)?.[1] ?? []);
  work.session.send('Primero');
  await until('que solo trabaje Codex', () => work.view('claude').status === 'idle' && work.items('text').length === 1 && work.view('codex').status === 'working');
  await work.restart();
  assert.deepEqual(told(), []);
  work.session.send('Segundo');
  await until('lo segundo', () => told().length > 0 && !work.session.working);
  halfway = false;
  work.session.send('Sigue', ['codex']);
  await until('todo', () => told().length > 1 && !work.session.working);
  assert.deepEqual(told().sort(), ['lo primero', 'lo segundo']);
});

test('al volver, lo pendiente se devuelve cuando el otro acaba aunque a su agente no se le escriba', async t => {
  let halfway = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Portada', codex: 'Detalle' }));
      else if (!text.includes('Completa ahora')) agent.say('Lista. <pendiente>enlazar el detalle</pendiente>');
      agent.done();
    },
    codex(agent) { if (!halfway) agent.done(); },
  });
  work.add('claude-code', 'codex');
  work.session.send('Portada y detalle');
  await until('que solo trabaje Codex', () => work.view('claude').status === 'idle' && work.items('text').length === 1 && work.view('codex').status === 'working');
  await work.restart();
  halfway = false;
  work.session.send('Sigue', ['codex']);
  await until('lo pendiente', () => work.opened.claude!.flatMap(agent => agent.sent).some(text => text.includes('«enlazar el detalle»')) && !work.session.working);
});

/** Pasa si no hay factura o si la suma que usa también está. */
const invoices: LiveCheck = {
  command: 'npm test',
  run: async folder => existsSync(join(folder, 'factura.txt')) && !existsSync(join(folder, 'suma.txt')) ? { state: 'failed', output: 'falta suma.txt' } : { state: 'passed' },
};
const shares = (parts: Record<string, string>) => JSON.stringify({ mode: 'split', parts: Object.entries(parts).map(([agent, task]) => ({ agent, task })) });

test('si la comprobación falla porque falta la parte de otro, nadie tiene que corregirla: se une sola cuando esté', async t => {
  for (const says of ['al terminar', 'cuando falla'] as const) {
    let free = false, ready: unknown;
    const work = await studio(t, { 'a.txt': 'a\n' }, {
      claude(agent, text) {
        const waits = 'Falta probarla. <pendiente>probarla con la suma</pendiente>';
        if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
        else if (text.includes('Completa ahora')) { ready = [existsSync(join(agent.folder, 'suma.txt')), existsSync(join(work.project, 'factura.txt'))]; agent.say('Probada.'); }
        else if (text.includes('falta suma.txt')) { assert.match(text, /falta la parte de otro[\s\S]*<pendiente>/); agent.say(waits); }
        else { agent.edit('factura.txt', 'usa suma\n'); agent.say(says === 'al terminar' ? waits : 'Factura lista.'); }
        agent.done();
      },
      async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
    }, { check: invoices });
    work.add('claude-code', 'codex');
    work.session.send('Factura y suma');
    const turns = says === 'al terminar' ? 2 : 3;
    await until('que Claude espere', () => work.view('claude').status === 'idle' && work.view('claude').waits && work.view('claude').pending.length);
    assert.deepEqual([work.view('claude').waits, work.view('claude').pause, existsSync(join(work.project, 'factura.txt'))], [['Codex'], undefined, false]);
    assert.equal(work.agent('claude').sent.length, turns);
    await work.mirror();
    free = true;
    await until('todo unido', () => work.items('join').length === 2 && !work.session.working);
    assert.deepEqual(work.items('join').map(item => [item.agent, item.check]), [['codex', 'passed'], ['claude', 'passed']]);
    await until('lo pendiente', () => ready && !work.session.working);
    assert.deepEqual(ready, [true, true], 'Lo suyo ya está en la carpeta, y en su copia lo que le faltaba.');
    assert.deepEqual([work.agent('claude').sent.length, work.view('claude').waits, work.view('claude').status], [turns + 1, undefined, 'idle']);
    assert.match(work.items('notice').at(-1)!.text, /sin la parte de Codex/);
    await work.mirror();
  }
});

for (const decides of ['esperar', 'cerrar ARCONTE', 'descartarlo']) test(`si quien falta se paró con su parte a medias, la persona lo sabe y puede ${decides}`, async t => {
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Completa ahora')) agent.say('Probada.');
      else { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    codex(agent) {
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'suma.txt', state: 'running' });
      if (!spent) { agent.edit('suma.txt', 'suma\n'); return agent.done(); }
      agent.busy = false;
      agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' });
    },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('el aviso', () => work.view('claude').pause && !work.session.working);
  assert.deepEqual([work.view('claude').pause!.reason, work.view('codex').pause!.reason, work.agent('claude').sent.length], ['check', 'quota', 2]);
  assert.match(work.view('claude').pause!.message, /sin la parte de Codex/);
  await delay(50);
  assert.equal(work.items('notice').filter(item => item.text === work.view('claude').pause!.message).length, 1);
  spent = false;
  if (decides === 'descartarlo') await work.session.discard('claude');
  if (decides === 'cerrar ARCONTE') {
    const { message } = work.view('claude').pause!;
    await work.restart();
    assert.equal(work.view('claude').pause?.message, message);
    assert.equal(work.items('notice').filter(item => item.text === message).length, 1, 'Al volver no se repite.');
  }
  work.session.retry('codex');
  const joined = decides === 'descartarlo' ? 1 : 2;
  await until('todo unido', () => work.items('join').length === joined && !work.session.working);
  await delay(50);
  assert.deepEqual([work.view('claude').status, work.view('codex').status, work.opened.claude!.flatMap(agent => agent.sent).length, work.items('join').length], ['idle', 'idle', 1 + joined, joined]);
  await work.mirror();
});

test('si un agente no puede empezar su parte, la hace otro, y nadie la repite después', async t => {
  const suma: Play = agent => { agent.edit('suma.txt', 'suma\n'); agent.done(); };
  for (const taker of ['opencode', 'claude'] as const) {
    let spent = true;
    const third = taker === 'opencode', work = await studio(t, { 'a.txt': 'a\n' }, {
      async claude(agent, text) {
        if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
        else if (text.includes('Tu parte:\nFactura')) {
          await until('que Codex se pare', () => work.view('codex').pause);
          agent.edit('factura.txt', 'usa suma\n');
          agent.say('Lista. <pendiente>probarla con la suma</pendiente>');
        } else if (text.includes('Codex no puede seguir')) agent.edit('suma.txt', 'suma\n');
        agent.done();
      },
      async codex(agent, text) {
        if (!spent) return suma(agent, text);
        await until('que Claude esté en lo suyo', () => work.opened.claude?.[0]?.sent.length === 2);
        agent.tell({ type: 'activity', id: 'l', action: 'read', title: 'a.txt', state: 'done' });
        agent.busy = false;
        agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' });
      },
      opencode: suma,
    }, { check: invoices });
    work.add('claude-code', 'codex', ...third ? ['opencode' as const] : []);
    work.session.send('Factura y suma');
    await until('todo unido', () => work.items('join').length === (third ? 2 : 1) && !work.session.working);
    await delay(50);
    assert.deepEqual(work.items('split')[0]!.parts, [{ agent: 'claude', task: 'Factura' }, { agent: taker, task: 'Suma' }]);
    assert.match(work.agent(taker).sent.join(), /Codex no puede seguir[\s\S]*Suma/);
    assert.deepEqual([work.read('suma.txt'), work.read('factura.txt'), work.view('claude').pause], ['suma\n', 'usa suma\n', undefined]);
    assert.equal(work.agent('claude').sent.length, 3, 'Se le avisa cuando otro acaba; si la hace él, no hace falta.');
    assert.deepEqual([work.view('codex').pause?.reason, work.items('person')[0]!.waiting], ['quota', []]);
    assert.equal(work.items('notice').filter(item => /hace lo que Codex no había empezado: «Suma»/.test(item.text)).length, 1);
    await work.mirror();
    spent = false;
    work.session.retry('codex');
    await work.quiet();
    assert.deepEqual([work.opened.codex!.flatMap(agent => agent.sent).length, work.view('codex').status], [1, 'idle'], 'Lo que ya hace otro no se empieza al volver.');
  }
});

test('dos que se esperan entre sí no gastan turnos: decide la persona, y con uno unido el otro sigue solo', async t => {
  const half = (file: string): Play => (agent, text) => {
    if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
    else if (!text.includes('Completa ahora')) { agent.edit(file, 'hecho\n'); agent.say('Lista. <pendiente>la otra mitad</pendiente>'); }
    agent.done();
  };
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: half('factura.txt'), codex: half('suma.txt') }, {
    check: { command: 'npm test', run: async folder => existsSync(join(folder, 'factura.txt')) === existsSync(join(folder, 'suma.txt')) ? { state: 'passed' } : { state: 'failed', output: 'falta la otra' } },
  });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('los dos avisos', () => work.view('claude').pause && work.view('codex').pause && !work.session.working);
  await delay(50);
  assert.deepEqual([work.agent('claude').sent.length, work.agent('codex').sent.length, work.items('join').length], [2, 1, 0]);
  for (const id of ['claude', 'codex']) {
    assert.match(work.view(id).pause!.message, /se necesitan entre sí/);
    assert.doesNotMatch(work.view(id).pause!.message, /cuando esté/, 'Nadie va a traer lo que falta.');
  }
  work.session.joinNow('claude', true);
  await until('los dos unidos', () => work.items('join').length === 2 && !work.session.working);
  assert.deepEqual(work.items('join').map(item => [item.agent, item.check]), [['claude', 'skipped'], ['codex', 'passed']]);
  assert.deepEqual([work.view('claude').status, work.view('codex').status, work.agent('claude').sent.length, work.agent('codex').sent.length], ['idle', 'idle', 3, 2]);
});

test('si ARCONTE se cierra mientras uno espera a otro, al volver se dice y nadie gasta cuota hasta que la persona siga', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (!text.includes('Completa ahora')) { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    codex(agent) { if (free) { agent.edit('suma.txt', 'suma\n'); agent.done(); } },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.view('claude').waits && work.view('claude').status === 'idle' && work.view('claude').pending.length);
  await work.restart();
  await work.quiet();
  assert.match(work.view('claude').pause!.message, /sin la parte de Codex/);
  assert.equal(work.opened.claude!.length, 1);
  free = true;
  work.session.send('Sigue', ['codex']);
  await until('todo unido', () => work.items('join').length === 2 && !work.session.working);
  assert.deepEqual([work.view('claude').status, work.view('codex').status, work.read('factura.txt')], ['idle', 'idle', 'usa suma\n']);
});

for (const checks of [false, true]) test(`al volver, a quien ARCONTE cortó a mitad de su parte se le sigue esperando${checks ? ' aunque la comprobación falle' : ''}`, async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Una nota')) agent.edit('nota.txt', 'nota\n');
      else if (!text.includes('Completa ahora')) { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    codex(agent) { if (free) { agent.edit('suma.txt', 'suma\n'); agent.done(); } },
  }, checks ? { check: invoices } : {});
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la factura', () => work.view('claude').waits && (checks || work.items('join').length));
  // Cerrarlo dos veces no cambia nada: sigue siendo él quien falta.
  await work.restart();
  await work.restart();
  assert.equal(work.items('notice').filter(item => /ARCONTE se cerró mientras Codex/.test(item.text)).length, 1);
  work.session.send('Una nota', ['claude']);
  await work.quiet();
  const told = () => work.opened.claude!.flatMap(agent => agent.sent).slice(2);
  assert.deepEqual([told().length, work.items('join').length], [1, checks ? 0 : 2], 'Ni se le pide completar lo que no puede ni corregir lo que no es suyo.');
  if (checks) assert.match(work.view('claude').pause!.message, /sin la parte de Codex/);
  free = true;
  work.session.send('Sigue', ['codex']);
  await until('todo unido', () => existsSync(join(work.project, 'suma.txt')) && existsSync(join(work.project, 'nota.txt')) && told().length === 2 && !work.session.working);
  assert.match(told()[1]!, /Completa ahora/);
  assert.deepEqual([work.view('claude').status, work.view('codex').status], ['idle', 'idle']);
});

for (const joined of ['solo la suma', 'todo']) test(`si el equipo se apaga justo después de unir ${joined}, al volver quien esperaba no queda parado`, async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (!text.includes('Completa ahora')) { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.view('claude').waits);
  work.session.flush();
  const before = structuredClone(work.saved);
  const cut = joined === 'todo' ? undefined : t.mock.method(LiveSession.prototype as unknown as { remind(): void }, 'remind', () => {});
  free = true;
  await until('lo unido', () => work.items('join').length === (cut ? 1 : 2) && !work.session.working);
  cut?.mock.restore();
  await work.restart(before);
  await until('todo unido', () => work.items('join').length === 2 && !work.session.working);
  assert.deepEqual([work.view('claude').pause, work.view('codex').status, work.read('factura.txt')], [undefined, 'idle', 'usa suma\n']);
  assert.deepEqual(work.items('notice').filter(item => /no pasa la comprobación|se cerró mientras/.test(item.text)), []);
  await delay(50);
  assert.deepEqual([work.opened.claude!.length, work.opened.codex!.length], [1, 1], 'Unir no gasta cuota. Lo que sí la gasta espera a que la persona siga.');
  work.session.send('Gracias', ['codex']);
  await until('lo pendiente', () => work.opened.claude!.length === 2 && !work.session.working);
  assert.match(work.agent('claude').sent.join(), /Completa ahora/);
});

test('tras un apagón, lo que estaba a medias no se une aunque antes hubiera terminado otra cosa', async t => {
  let turns = 0;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    opencode(agent) {
      const [path, text] = ([['uno.txt', 'uno\n'], ['dos.txt', 'do'], ['dos.txt', 'dos\n']] as const)[turns++]!;
      agent.tell({ type: 'activity', id: `e${turns}`, action: 'edit', title: path, state: 'running' });
      agent.edit(path, text);
      if (turns === 3) agent.done();
    },
  });
  work.add('opencode');
  work.session.send('Uno');
  await until('lo primero', () => work.items('activity').length === 1);
  work.session.send('Dos', ['opencode']);
  work.agent('opencode').done();
  await until('lo segundo', () => work.items('activity').length === 2);
  work.session.flush();
  await work.restart(structuredClone(work.saved));
  await work.quiet();
  assert.equal(existsSync(join(work.project, 'dos.txt')), false);
  assert.match(work.items('notice').at(-1)!.text, /ARCONTE se cerró mientras OpenCode trabajaba/);
  work.session.send('Sigue');
  await until('las dos cosas', () => work.items('join').length && !work.session.working);
  assert.deepEqual([work.read('uno.txt'), work.read('dos.txt')], ['uno\n', 'dos\n']);
});

for (const asked of ['al equipo', 'a él']) for (const cut of ['la persona lo detuvo', 'se cortó']) test(`contestar una pregunta ${asked} no une lo que quien contesta tenía a medias porque ${cut}`, async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('hora')) {
        agent.tell({ type: 'activity', id: 'r', action: 'read', title: 'a.txt', state: 'done' });
        agent.say('Son las cinco.');
        agent.done();
        return;
      }
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'suma.txt', state: 'running' });
      agent.edit('suma.txt', 'su');
      if (cut === 'se cortó') agent.done('interrupted');
    },
  });
  work.add('claude-code', 'codex');
  work.session.send('Suma', ['claude']);
  await until('que empiece', () => work.items('activity').length);
  if (cut !== 'se cortó') await work.session.stop('claude');
  await work.quiet();
  work.session.send('¿Qué hora es?', asked === 'a él' ? ['claude'] : []);
  await until('la respuesta', () => work.items('text').length && !work.session.working);
  assert.deepEqual([work.items('join').length, existsSync(join(work.project, 'suma.txt'))], [0, false]);
  await until('que se vea lo que tiene sin unir', () => work.view('claude').pending.length);
  work.session.joinNow('claude');
  await until('la suma', () => work.items('join').length && !work.session.working);
  assert.equal(work.read('suma.txt'), 'su');
});

test('contestar una pregunta tras un apagón no une lo que ARCONTE no llegó a anotar', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('hora')) { agent.say('Son las cinco.'); agent.done(); } else agent.edit('suma.txt', 'su');
    },
  });
  work.add('claude-code');
  await work.quiet();
  work.session.flush();
  const before = structuredClone(work.saved);
  work.session.send('Suma');
  await until('que empiece', () => existsSync(join(work.agent('claude').folder, 'suma.txt')));
  await work.restart(before);
  work.session.send('¿Qué hora es?');
  await until('la respuesta', () => work.items('text').length && !work.session.working);
  assert.deepEqual([work.items('join').length, existsSync(join(work.project, 'suma.txt'))], [0, false]);
});

test('detener a un agente vale aunque termine en ese instante, y un mensaje posterior abre otro turno', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      agent.tell({ type: 'activity', id: text, action: 'edit', title: 'suma.txt', state: 'running' });
      agent.edit('suma.txt', text.includes('Sigue') ? 'suma\n' : 'su');
      if (text.includes('Sigue')) agent.done();
    },
  });
  work.add('claude-code');
  work.session.send('Suma');
  await until('que empiece', () => work.items('activity').length);
  const agent = work.agent('claude');
  let ended!: () => void;
  agent.interrupt = () => new Promise(done => { ended = () => { agent.done('completed'); done(); }; });
  const stopped = work.session.stop('claude');
  work.session.send('Sigue', ['claude']);
  assert.equal(agent.sent.length, 1);
  ended();
  await stopped;
  await until('la suma', () => work.items('join').length && !work.session.working);
  assert.deepEqual([work.read('suma.txt'), agent.sent.length, work.items('join').length], ['suma\n', 2, 1]);
  assert.match(work.items('notice')[0]!.text, /Lo detuviste/);
  assert.match(agent.sent[1]!, /sin unir, lo que cambiaste en un turno que no terminó/);
});

test('quien retoma lo que dejó a medias y dice que solo espera a otro lo une, y lo completa con la parte del otro', async t => {
  let ready: unknown;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Tu parte')) { agent.edit('factura.txt', 'factura\n'); return; }
      else if (text.includes('Completa ahora')) ready = existsSync(join(agent.folder, 'suma.txt'));
      else agent.say('Lista. <pendiente>usar la suma</pendiente>');
      agent.done();
    },
    codex() { /* Termina cuando lo pide la prueba. */ },
  });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la factura a medias', () => work.opened.codex && existsSync(join(work.agent('claude').folder, 'factura.txt')));
  await work.session.stop('claude');
  await until('que pare', () => work.view('claude').status === 'idle');
  work.session.send('Sigue', ['claude']);
  await until('la factura', () => work.items('join').length === 1 && work.view('claude').status === 'idle');
  await until('que Codex empiece', () => work.agent('codex').sent.length);
  work.agent('codex').edit('suma.txt', 'suma\n');
  work.agent('codex').done();
  await until('todo', () => ready !== undefined && !work.session.working);
  assert.equal(ready, true);
});

test('al volver, a quien no llegó a empezar su parte se le espera aunque se una lo que ya había terminado', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares(text.includes('Título') ? { claude: 'Título', opencode: 'Índice' } : { claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Tu parte:\nTítulo')) return; // ARCONTE se cierra antes de que empiece.
      else if (text.endsWith('Sigue')) agent.edit('titulo.txt', 'título\n');
      else { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>usar la suma</pendiente>'); }
      agent.done();
    },
    codex(agent, text) { if (text.includes('hora')) agent.done(); },
    opencode(agent) { agent.say('Listo. <pendiente>enlazar con el título</pendiente>'); agent.done(); },
  }, { check: invoices });
  const told = () => work.opened.opencode!.flatMap(agent => agent.sent).filter(text => text.includes('«enlazar con el título»')).length;
  work.add('claude-code', 'codex', 'opencode');
  work.session.send('Factura y suma');
  await until('que Claude espere a Codex', () => work.items('notice').some(({ text }) => text.includes('falla sin la parte de Codex')) && work.view('claude').status === 'idle');
  work.session.send('Título e índice');
  await until('que Claude reciba el título', () => work.agent('claude').sent.at(-1)!.includes('Tu parte:\nTítulo') && work.items('text').some(item => item.agent === 'opencode') && work.view('opencode').status === 'idle');
  work.agent('codex').edit('suma.txt', 'suma\n');
  work.agent('codex').done();
  await until('la suma', () => work.items('join').length === 1 && work.view('codex').status === 'idle');
  await work.restart();
  await until('la factura', () => work.items('join').length === 2 && !work.session.working);
  work.session.send('¿Qué hora es?', ['codex']);
  await delay(20);
  await work.quiet();
  assert.equal(told(), 0, 'Claude no ha hecho el título.');
  work.session.send('Sigue', ['claude']);
  await until('el título', () => told() === 1 && !work.session.working);
});

test('al volver, reintentar une a quien esperaba la parte de otro si la persona ya la puso', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>usar la suma</pendiente>'); }
      agent.done();
    },
    codex() { /* ARCONTE se cierra antes de que termine. */ },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.items('notice').some(({ text }) => text.includes('falla sin la parte de Codex')) && work.view('claude').status === 'idle');
  await work.restart();
  await until('la tarjeta', () => work.view('claude').pause?.reason === 'check');
  put(work.project, { 'suma.txt': 'suma\n' });
  work.session.retry('claude');
  await until('la factura', () => work.items('join').length === 1 && !work.session.working);
  assert.equal(work.read('factura.txt'), 'factura\n');
});

for (const then of ['reintenta', 'vuelve a abrir ARCONTE']) test(`si la carpeta falla al escribir a quien se detuvo y la persona ${then}, lo que tenía a medias no se une`, async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude(agent) { if (agent.sent.length > 1) agent.say('Sin novedad.'); else return agent.edit('a.txt', 'a medias\n'); agent.done(); } });
  work.add('claude-code');
  work.session.send('Suma');
  await until('que empiece', () => work.opened.claude?.[0]?.sent.length && work.agent('claude').read('a.txt') === 'a medias\n');
  await work.session.stop('claude');
  await until('que pare', () => work.view('claude').status === 'idle');
  const refresh = t.mock.method(LiveCopies.prototype, 'refresh', async () => { throw new LiveCopiesError('folder-missing', 'La carpeta no está.'); });
  work.session.send('¿Qué hora es?');
  await until('la pausa', () => work.view('claude').pause?.reason === 'folder');
  refresh.mock.restore();
  if (then === 'reintenta') work.session.retry('claude'); else await work.restart();
  await delay(20);
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.view('claude').pause, work.items('join')], ['a\n', undefined, []]);
});

test('a quien no dejó nada en su copia no se le habla de un turno sin terminar', async t => {
  let turns = 0;
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude(agent) { if (++turns > 1) agent.done(); } });
  work.add('claude-code');
  work.session.send('Suma');
  await until('que empiece', () => turns === 1);
  await work.session.stop('claude');
  work.session.send('Sigue');
  await until('que siga', () => turns === 2 && !work.session.working);
  assert.doesNotMatch(work.agent('claude').sent[1]!, /un turno que no terminó/);
});

test('quien retoma lo que cortó la cuota lo une aunque ya no le quedara nada por cambiar', async t => {
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent) {
      if (!spent) return agent.done();
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'suma.txt', state: 'running' });
      agent.edit('suma.txt', 'suma\n');
      spend(agent);
    },
  });
  work.add('claude-code');
  work.session.send('Suma');
  await until('la pausa', () => work.view('claude').pause);
  spent = false;
  await work.restart();
  work.session.retry('claude');
  await until('la suma', () => work.items('join').length && !work.session.working);
  assert.equal(work.read('suma.txt'), 'suma\n');
});

test('si el equipo se apaga mientras se quita a quien esperaba a otro, la conversación se vuelve a abrir', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    codex: () => {},
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.view('claude').waits && work.view('claude').status === 'idle');
  work.session.flush();
  const before = structuredClone(work.saved);
  await work.session.removeAgent('claude');
  await work.restart(before);
  await work.quiet();
  assert.deepEqual([work.view('claude').status, work.view('claude').pause, work.view('claude').pending], ['idle', undefined, []]);
  await work.session.removeAgent('claude');
  assert.equal(work.view('claude').status, 'removed');
});

test('quien espera a otro puede repartir un mensaje nuevo sin perder lo que esperaba', async t => {
  let free = false, ready: boolean | undefined;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(text.includes('Título') ? '{"mode":"one","agent":"opencode"}' : shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Completa ahora')) ready = existsSync(join(agent.folder, 'suma.txt'));
      else { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
    opencode(agent) { agent.edit('titulo.txt', 'título\n'); agent.done(); },
  }, { check: invoices });
  work.add('claude-code', 'codex', 'opencode');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.view('claude').waits && work.view('claude').status === 'idle');
  work.session.send('Título');
  await until('el título', () => work.items('join').length === 1 && work.view('claude').status === 'idle');
  assert.deepEqual(work.view('claude').waits, ['Codex']);
  free = true;
  await until('lo pendiente', () => ready !== undefined && !work.session.working);
  assert.deepEqual([ready, work.items('join').map(item => item.agent), work.agent('claude').sent.length], [true, ['opencode', 'codex', 'claude'], 4]);
});

for (const then of ['reparte otro mensaje', 'se queda sin cuota antes de empezar otra']) test(`una parte a medias sigue faltando aunque quien la hacía ${then}`, async t => {
  const splits = then === 'reparte otro mensaje', told: string[] = [];
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    codex(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(text.includes('Título') ? splits ? '{"mode":"one","agent":"claude"}' : shares({ codex: 'Subtítulo', claude: 'Título' }) : shares({ codex: 'Suma', claude: 'Factura' }));
      else if (text.includes('Subtítulo') && spent) return spend(agent);
      else if (text === 'Sigue' || text.endsWith('\nSigue')) agent.edit('suma.txt', 'suma\n');
      else {
        agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'suma.txt', state: 'running' });
        agent.edit('suma.txt', 'su');
        return agent.done('interrupted');
      }
      agent.done();
    },
    claude(agent, text) {
      if (text.includes('Completa ahora')) told.push(existsSync(join(agent.folder, 'suma.txt')) ? agent.read('suma.txt') : '');
      else if (text.includes('ítulo')) agent.edit(text.includes('no puede seguir') ? 'subtitulo.txt' : 'titulo.txt', 'título\n');
      else { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
  });
  work.add('codex', 'claude-code');
  work.session.send('Factura y suma');
  await until('la factura', () => work.items('join').length === 1 && !work.session.working);
  work.session.send('Título');
  await until('el título', () => work.items('join').length === (splits ? 2 : 3) && !work.session.working);
  spent = false;
  if (!splits) work.session.retry('codex');
  await work.quiet();
  await delay(50);
  assert.deepEqual([told, work.view('codex').status, work.view('codex').pending.length], [[], 'idle', 1], 'Nadie le dice que ya está lo que sigue a medias.');
  work.session.send('Sigue', ['codex']);
  await until('lo pendiente', () => told.length && !work.session.working);
  assert.deepEqual(told, ['suma\n']);
});

test('a quien se paró a medias no se le encarga lo pendiente hasta que la persona le diga que siga', async t => {
  let free = false;
  const told: boolean[] = [], work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Completa ahora')) told.push(existsSync(join(agent.folder, 'suma.txt')));
      else if (text.includes('Título')) { agent.edit('titulo.txt', 'tí'); return agent.done('interrupted'); }
      else if (text.includes('Sigue')) agent.edit('titulo.txt', 'título\n');
      else { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
  });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la factura', () => work.items('join').length === 1 && work.view('claude').status === 'idle');
  work.session.send('Título', ['claude']);
  await until('que se pare', () => work.items('notice').some(item => /detuvo su turno sin terminar/.test(item.text)));
  free = true;
  await until('la suma', () => work.items('join').length === 2 && !work.session.working);
  await delay(50);
  assert.deepEqual(told, []);
  work.session.send('Sigue', ['claude']);
  await until('lo pendiente', () => told.length && !work.session.working);
  assert.deepEqual([told, work.read('titulo.txt')], [[true], 'título\n']);
});

for (const other of ['ocupado', 'en pausa']) test(`un mensaje al equipo no se queda con quien está en pausa: con el otro ${other}, lo reparte en cuanto puede`, async t => {
  let free = false, spent = other === 'en pausa';
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: spend,
    async codex(agent, text) {
      if (spent) return spend(agent);
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"codex"}');
      else if (text.includes('Una nota')) await until('que termine', () => free);
      else agent.edit(text.includes('Título') ? 'titulo.txt' : 'otro.txt', 'hecho\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex');
  if (spent) work.session.send('Otra cosa'); else work.session.send('Una nota', ['codex']);
  await until('que Codex no pueda', () => work.view('codex').status === (spent ? 'paused' : 'working') && (!spent || work.view('claude').pause));
  work.session.send('Título');
  await until('que Claude tampoco', () => work.view('claude').pause && work.view('claude').queued + Number(!spent));
  assert.deepEqual(work.items('person').at(-1)!.waiting, ['claude', 'codex']);
  await work.restart();
  assert.deepEqual([work.items('person').at(-1)!.waiting, work.items('person').at(-1)!.missed], [['claude', 'codex'], undefined], 'Cerrar ARCONTE no cambia quién lo espera.');
  await delay(50);
  assert.equal(work.opened.codex!.length, 1);
  free = true;
  const again = spent;
  spent = false;
  if (again) work.session.retry('codex'); else work.session.send('Sigue', ['codex']);
  await until('el título', () => existsSync(join(work.project, 'titulo.txt')) && !work.session.working);
  assert.deepEqual(work.items('person').map(item => item.waiting), [[], [], ...(again ? [] : [[]])]);
  assert.deepEqual([work.view('claude').queued, work.items('split').map(item => item.agent)], [0, again ? ['codex', 'codex'] : ['codex']]);
  const { length } = work.opened.claude!;
  work.session.retry('claude');
  await work.quiet();
  assert.deepEqual([work.view('claude').status, work.opened.claude!.slice(length).flatMap(agent => agent.sent)], ['idle', []], 'Al volver no repite lo que ya hizo otro.');
});

for (const moment of ['mientras lo reparte', 'cuando todos están en pausa']) test(`si quitas ${moment} a quien iba a repartir un mensaje, lo reparte otro`, async t => {
  const paused = moment === 'cuando todos están en pausa';
  let spent = paused;
  const does: Play = (agent, text) => {
    if (spent) return spend(agent);
    if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"claude"}'); else agent.edit('titulo.txt', 'título\n');
    agent.done();
  };
  const work = await studio(t, { 'a.txt': 'a\n' }, { codex: paused ? does : () => {}, claude: does });
  work.add(...(paused ? ['claude-code', 'codex'] : ['codex', 'claude-code']) as LiveProvider[]);
  await work.quiet();
  work.session.send('Título');
  await until('que lo tenga Codex', () => work.view('codex').status === (paused ? 'paused' : 'working'));
  await work.session.removeAgent('codex');
  if (paused) {
    await work.quiet();
    assert.deepEqual(work.items('person').map(item => [item.waiting, item.missed]), [[['claude'], undefined]]);
    spent = false;
    work.session.retry('claude');
  }
  await until('el título', () => work.items('join').length && !work.session.working);
  assert.deepEqual([work.read('titulo.txt'), work.items('split').map(item => item.agent)], ['título\n', ['claude']]);
  assert.deepEqual(work.items('person').map(item => [item.waiting, item.missed]), [[[], undefined]]);
  await work.mirror();
});

test('si quitas a quien iba a repartir mientras recibe el mensaje, lo reparte otro', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"claude"}'); else agent.edit('titulo.txt', 'título\n');
      agent.done();
    },
  });
  work.add('codex', 'claude-code');
  await work.quiet();
  const codex = work.agent('codex');
  let receiving = false;
  codex.send = () => new Promise((_, fail) => {
    receiving = true;
    codex.close = async () => { fail(new LiveAgentError('client', 'Se cerró.')); };
  });
  work.session.send('Título');
  await until('que lo esté recibiendo', () => receiving);
  await work.session.removeAgent('codex');
  await until('el título', () => work.items('join').length && !work.session.working);
  assert.deepEqual([work.read('titulo.txt'), work.items('split').map(item => item.agent)], ['título\n', ['claude']]);
  assert.deepEqual(work.items('person').map(item => [item.waiting, item.missed]), [[[], undefined]]);
});

test('quitar a un agente termina aunque un mensaje le estuviera abriendo otro turno', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: () => {} });
  work.add('claude-code');
  work.session.send('Una nota');
  await until('que trabaje', () => work.view('claude').status === 'working' && work.opened.claude?.[0]?.sent.length);
  let answer!: (result: 'started') => void;
  work.agent('claude').send = () => new Promise(done => { answer = done; });
  work.session.send('Otra', ['claude']);
  const removed = work.session.removeAgent('claude');
  await delay(50);
  answer('started');
  await delay(1000);
  assert.equal(work.session.working, false);
  await removed;
});

test('detener a quien aún no ha empezado a repartir no le gasta un turno', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: agent => agent.done(), codex: agent => agent.done() });
  work.add('claude-code', 'codex');
  await work.quiet();
  const { files } = LiveCopies.prototype;
  let looking = false, free!: () => void;
  const held = new Promise<void>(done => { free = done; });
  t.mock.method(LiveCopies.prototype, 'files', async function (this: LiveCopies) { looking = true; await held; return files.call(this); });
  work.session.send('Hagan esto');
  await until('que mire el proyecto', () => looking);
  const stopped = work.session.stop('claude');
  free();
  await stopped;
  await work.quiet();
  assert.deepEqual([work.agent('claude').sent, work.items('person')[0]!.missed], [[], ['claude', 'codex']]);
});

test('al volver, lo que no pudo empezar quien sigue sin cuota lo hace otro en cuanto la persona escribe', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: spend, codex: spend,
    opencode(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"opencode"}'); else agent.edit('titulo.txt', 'título\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex');
  work.session.send('Título');
  await until('que nadie pueda', () => work.view('claude').pause && work.view('codex').pause);
  await work.restart();
  work.add('opencode');
  await work.quiet();
  await delay(50);
  assert.deepEqual(work.agent('opencode').sent, []);
  work.session.send('Cuando puedas', ['claude']);
  await until('el título', () => existsSync(join(work.project, 'titulo.txt')) && !work.session.working);
  assert.deepEqual(work.items('person').map(item => item.waiting), [[], ['claude']]);
});

for (const to of ['a todos', 'solo a él']) test(`escribir ${to} mientras alguien hace su parte no le cambia a quién espera`, async t => {
  let wrote = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (!text.includes('Completa ahora')) {
        await until('el otro mensaje', () => wrote);
        agent.edit('factura.txt', 'factura\n');
        agent.say('Lista. <pendiente>usar la suma</pendiente>');
      }
      agent.done();
    },
    codex(agent, text) { if (text.includes('Completa ahora')) agent.done(); },
    opencode(agent, text) { if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"opencode"}'); agent.done(); },
  });
  work.add('claude-code', 'codex', ...to === 'solo a él' ? ['opencode' as const] : []);
  work.session.send('Factura y suma');
  await until('que trabajen los dos', () => work.items('split').length && ['claude', 'codex'].every(id => work.agent(id).sent.at(-1)!.includes('Tu parte')));
  work.session.send('Un título');
  if (to === 'solo a él') {
    await until('el título', () => work.items('split').length === 2 && work.view('opencode').status === 'idle');
    work.session.send('En azul', ['claude']);
  }
  await until('que lo lea', () => work.items('person').every(item => !item.waiting.includes('claude')));
  wrote = true;
  await until('la factura', () => work.items('join').length === 1 && work.view('claude').status === 'idle');
  await delay(20);
  assert.deepEqual([work.view('claude').status, work.view('claude').queued], ['idle', 0], 'Codex sigue con la suma.');
  work.agent('codex').done();
  await until('la suma', () => work.agent('claude').sent.at(-1)!.includes('«usar la suma»') && !work.session.working);
});

test('si ARCONTE se cierra justo después de reintentar, se dice que quedó a medias', async t => {
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    codex(agent) {
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'suma.txt', state: 'running' });
      agent.edit('suma.txt', spent ? 'su' : 'suma\n');
      if (spent) spend(agent); else agent.done();
    },
  }, { open: async () => { if (!spent) await delay(200); } });
  work.add('codex');
  work.session.send('Suma');
  await until('la pausa', () => work.view('codex').pause);
  spent = false;
  work.session.retry('codex');
  await work.restart();
  assert.deepEqual([work.items('notice').at(-1)!.text.includes('ARCONTE se cerró mientras Codex trabajaba'), work.view('codex').status], [true, 'idle']);
  work.session.send('Sigue');
  await until('la suma', () => work.items('join').length && !work.session.working);
  assert.equal(work.read('suma.txt'), 'suma\n');
});

test('si alguien no se puede abrir mientras se reparte, su parte la hace quien reparte', async t => {
  let splitting = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) {
        splitting = true;
        await until('que Codex no se abra', () => work.view('codex').pause);
        agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      } else for (const name of ['Factura', 'Suma']) if (text.includes(name)) agent.edit(name.toLowerCase() + '.txt', 'x\n');
      agent.done();
    },
  }, { open: async spec => { if (spec.id === 'codex') { await until('que se reparta', () => splitting); throw new LiveAgentError('client', 'No se pudo abrir'); } } });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('todo unido', () => work.items('join').length && !work.session.working);
  assert.deepEqual([work.items('split').map(item => item.parts), work.items('text')], [[[{ agent: 'claude', task: 'Factura\n\nSuma' }]], []]);
  assert.deepEqual(['factura.txt', 'suma.txt'].map(path => existsSync(join(work.project, path))), [true, true]);
});

test('una parte no pasa a quien la persona está quitando', async t => {
  let spent = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Codex no puede seguir')) agent.edit('suma.txt', 'suma\n');
      else await until('que Codex se pare', () => work.view('codex').pause);
      agent.done();
    },
    async codex(agent) { await until('que se quite a OpenCode', () => spent); spend(agent); },
    async opencode(agent) { agent.interrupt = async () => { spent = true; await until('que Codex se pare', () => work.view('codex').pause); await delay(50); agent.done('interrupted'); }; },
  });
  work.add('opencode', 'claude-code', 'codex');
  work.session.send('Mira esto', ['opencode']);
  await until('que OpenCode trabaje', () => work.opened.opencode?.[0]?.sent.length);
  work.session.send('Factura y suma');
  await until('que Codex empiece', () => work.opened.codex?.[0]?.sent.length);
  await work.session.removeAgent('opencode');
  await work.quiet();
  assert.deepEqual(work.items('split')[0]!.parts.map(({ agent }) => agent), ['claude', 'claude']);
  assert.equal(work.read('suma.txt'), 'suma\n');
});

test('si descartas el trabajo de uno, quien lo esperaba sigue solo', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>la suma</pendiente>'); }
      agent.done();
    },
    codex(agent, text) {
      agent.edit('suma.txt', text.includes('Completa ahora') ? 'suma completa\n' : 'suma\n');
      if (!text.includes('Completa ahora')) agent.say('Lista. <pendiente>la factura</pendiente>');
      agent.done();
    },
  }, { check: { command: 'npm test', run: async folder => existsSync(join(folder, 'factura.txt')) || readFileSync(join(folder, 'suma.txt'), 'utf8') === 'suma\n' ? { state: 'failed', output: 'incompleta' } : { state: 'passed' } } });
  put(work.project, { 'suma.txt': 'antes\n' });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('los dos avisos', () => work.view('claude').pause && work.view('codex').pause && !work.session.working);
  await work.session.discard('claude');
  await until('la suma unida', () => work.items('join').length === 1 && !work.session.working);
  assert.deepEqual([work.read('suma.txt'), work.view('codex').pause, work.view('claude').status], ['suma completa\n', undefined, 'idle']);
});

for (const waits of [false, true]) test(`si lo que faltaba ${waits ? 'llega' : 'ya está'} y la comprobación falla, se completa y se corrige en un solo turno`, async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Corrígelo')) agent.edit('factura.txt', 'usa suma\n');
      else {
        if (!waits) await until('la suma unida', () => work.items('join').length === 1 && work.view('codex').status === 'idle');
        agent.edit('factura.txt', 'usa sumaa\n');
        agent.say('Lista. <pendiente>probarla con la suma</pendiente>');
      }
      agent.done();
    },
    async codex(agent) { if (waits) await until('que Claude espere', () => work.view('claude').waits); agent.edit('suma.txt', 'suma\n'); agent.done(); },
  }, { check: { command: 'npm test', run: async folder => existsSync(join(folder, 'factura.txt')) && readFileSync(join(folder, 'factura.txt'), 'utf8') !== 'usa suma\n' ? { state: 'failed', output: 'no existe sumaa' } : { state: 'passed' } } });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('todo unido', () => work.items('join').length === 2 && !work.session.working);
  await delay(50);
  assert.equal(work.agent('claude').sent.length, 3);
  assert.match(work.agent('claude').sent[2]!, /«probarla con la suma»[\s\S]*no existe sumaa[\s\S]*Corrígelo/);
});

test('lo que esperaba a otro llega a la carpeta aunque a su agente ya no le quede cuota', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Completa ahora')) return spend(agent);
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.view('claude').waits);
  free = true;
  await until('la pausa', () => work.view('claude').pause && !work.session.working);
  assert.deepEqual([work.view('claude').pause!.reason, work.items('join').map(item => item.agent)], ['quota', ['codex', 'claude']]);
  assert.equal(work.read('factura.txt'), 'usa suma\n');
});

test('con uno parado, quien espera recibe lo que sí llegó, y todo se une cuando vuelve', async t => {
  let spent = true;
  const seen: unknown[] = [], needs = ['suma.txt', 'resta.txt'];
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma', opencode: 'Resta' }));
      else if (text.includes('Completa ahora')) { seen.push(needs.map(file => existsSync(join(agent.folder, file)))); agent.say('Sin la resta no puedo. <pendiente>probarla con la resta</pendiente>'); }
      else { agent.edit('factura.txt', 'usa las dos\n'); agent.say('Lista. <pendiente>probarla con las dos</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que Claude espere', () => work.view('claude').waits); agent.edit('suma.txt', 'suma\n'); agent.done(); },
    opencode(agent) {
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'resta.txt', state: 'running' });
      if (spent) return spend(agent);
      agent.edit('resta.txt', 'resta\n');
      agent.done();
    },
  }, { check: { command: 'npm test', run: async folder => existsSync(join(folder, 'factura.txt')) && needs.some(file => !existsSync(join(folder, file))) ? { state: 'failed', output: 'falta una' } : { state: 'passed' } } });
  work.add('claude-code', 'codex', 'opencode');
  work.session.send('Factura, suma y resta');
  await until('el aviso', () => work.view('claude').pause && !work.session.working);
  assert.deepEqual([seen, work.items('join').map(item => item.agent)], [[[true, false]], ['codex']]);
  assert.match(work.view('claude').pause!.message, /sin la parte de OpenCode/);
  spent = false;
  work.session.retry('opencode');
  await until('todo unido', () => work.items('join').length === 3 && !work.session.working);
  assert.deepEqual([work.items('join').map(item => item.agent), work.view('claude').pause], [['codex', 'opencode', 'claude'], undefined]);
});

const spend = (agent: Agent) => { agent.busy = false; agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' }); };

test('si la parte que alguien tomó de otro ya estaba hecha, lo suyo no se queda parado', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (!text.includes('Antes de que nadie empiece')) return spend(agent);
      agent.say(shares({ claude: 'Suma', codex: 'Factura' }));
      agent.done();
    },
    async codex(agent, text) {
      if (text.includes('Corrígelo')) agent.edit('factura.txt', 'bien\n');
      else if (text.includes('Hazla tú')) agent.say('Ya la había hecho.');
      else {
        agent.edit('factura.txt', 'mal\n');
        await until('la parte de Claude', () => work.view('codex').queued);
      }
      agent.done();
    },
  }, { check: { command: 'npm test', run: async folder => existsSync(join(folder, 'factura.txt')) && readFileSync(join(folder, 'factura.txt'), 'utf8') === 'mal\n' ? { state: 'failed', output: 'factura mal' } : { state: 'passed' } } });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la parte de Claude', () => work.opened.codex?.[0]?.sent.some(text => text.includes('Hazla tú')));
  await work.quiet();
  assert.equal(work.read('factura.txt'), 'bien\n');
});

test('lo que esperaba una decisión de la persona no se olvida si ese agente se queda sin cuota al repartir', async t => {
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (spent) return spend(agent);
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"claude"}'); else agent.edit('titulo.txt', 'título\n');
      agent.done();
    },
    codex(agent, text) {
      if (text.includes('Antes de que nadie empiece')) return spend(agent);
      agent.edit('factura.txt', 'mal\n');
      agent.done();
    },
  }, { check: { command: 'npm test', run: async folder => existsSync(join(folder, 'factura.txt')) ? { state: 'failed', output: 'factura mal' } : { state: 'passed' } } });
  work.add('claude-code', 'codex');
  work.session.send('Factura', ['codex']);
  work.session.send('Nada', ['claude']);
  await until('las dos tarjetas', () => work.view('codex').pause?.reason === 'check' && work.view('claude').pause?.reason === 'quota');
  work.session.send('Título');
  await until('que se quede sin cuota', () => work.view('codex').pause?.reason === 'quota');
  spent = false;
  work.session.retry('claude');
  await until('el título', () => existsSync(join(work.project, 'titulo.txt')) && !work.session.working);
  work.session.retry('codex');
  await work.quiet();
  assert.equal(work.view('codex').pause?.reason, 'check');
});

test('si quien iba a repartir ya había cambiado algo al quedarse sin cuota, eso no se une solo', async t => {
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent) {
      if (!spent) return agent.done();
      agent.edit('a.txt', 'a medias\n');
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'a.txt', state: 'done' });
      spend(agent);
    },
    codex(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"codex"}'); else agent.edit('b.txt', 'b\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex');
  work.session.send('Hagan esto');
  await until('que lo haga Codex', () => existsSync(join(work.project, 'b.txt')) && !work.session.working);
  spent = false;
  work.session.retry('claude');
  await work.quiet();
  await until('que se vea lo que no se ha unido', () => work.view('claude').pending.some(file => file.path === 'a.txt'));
  assert.equal(work.read('a.txt'), 'a\n');
});

test('a quien trabajó en vez de repartir no se le encarga lo pendiente hasta que la persona decida sobre lo que cambió', async t => {
  let free = false;
  const asked: boolean[] = [];
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Hagan esto')) {
        agent.edit('a.txt', 'a medias\n');
        agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'a.txt', state: 'done' });
        return spend(agent);
      }
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Completa ahora')) asked.push(existsSync(join(agent.folder, 'suma.txt')));
      else { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>enlazar la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent, text) {
      if (text.includes('Antes de que nadie empiece')) { agent.say('{"mode":"one","agent":"codex"}'); return agent.done(); }
      await until('que pueda seguir', () => free);
      agent.edit(text.includes('Suma') ? 'suma.txt' : 'esto.txt', 'hecho\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la factura', () => existsSync(join(work.project, 'factura.txt')) && work.view('claude').status === 'idle' && work.view('codex').status === 'working');
  work.session.send('Hagan esto');
  await until('la pausa', () => work.view('claude').pause && work.view('claude').pending.length);
  free = true;
  await until('lo demás', () => existsSync(join(work.project, 'esto.txt')) && !work.session.working);
  work.session.retry('claude');
  await work.quiet();
  assert.deepEqual([asked, work.view('claude').pending.map(file => file.path)], [[], ['a.txt']]);
  await work.session.discard('claude');
  await until('lo pendiente', () => asked.length && !work.session.working);
  assert.deepEqual([asked, work.read('a.txt')], [[true], 'a\n']);
});

test('si quien tenía su parte sin unir se pone a trabajar en vez de repartir, quien la espera sigue esperando', async t => {
  let free = false;
  const asked: boolean[] = [];
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Hagan esto')) {
        agent.edit('a.txt', 'a medias\n');
        agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'a.txt', state: 'done' });
        return spend(agent);
      }
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"codex"}');
      else if (text.includes('Completa ahora')) asked.push(existsSync(join(agent.folder, 'factura.txt')));
      else if (text.includes('Suma')) {
        await until('que pueda seguir', () => free);
        agent.edit('suma.txt', 'suma\n');
        agent.say('Lista. <pendiente>enlazar la factura</pendiente>');
      } else agent.edit('esto.txt', 'hecho\n');
      agent.done();
    },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que la factura espere', () => work.view('claude').waits?.length && work.view('claude').status === 'idle' && work.view('codex').status === 'working');
  work.session.send('Hagan esto');
  await until('la pausa', () => work.view('claude').pause && work.view('claude').pending.length > 1);
  free = true;
  await until('lo demás', () => existsSync(join(work.project, 'esto.txt')) && !work.session.working);
  work.session.retry('claude');
  await work.quiet();
  assert.deepEqual([asked, existsSync(join(work.project, 'factura.txt'))], [[], false]);
  work.session.joinNow('claude');
  await until('lo pendiente', () => asked.length && !work.session.working);
  assert.deepEqual(asked, [true]);
});

test('a quien la persona detuvo no le llega la parte de otro mientras su copia guarde algo a medias', async t => {
  let spent = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('no había empezado')) agent.edit('suma.txt', 'suma\n');
      else return agent.edit('factura.txt', 'mal\n');
      agent.done();
    },
    async codex(agent) { await until('que se quede sin cuota', () => spent); spend(agent); },
  });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que trabajen los dos', () => work.opened.claude?.[0] && existsSync(join(work.opened.claude[0].folder, 'factura.txt')) && work.view('codex').status === 'working');
  await work.session.stop('claude');
  await until('lo que dejó', () => work.view('claude').pending.length && work.view('claude').status === 'idle');
  spent = true;
  await until('la pausa', () => work.view('codex').pause && !work.session.working);
  assert.equal(work.agent('claude').sent.length, 2, 'El reparto y su parte.');
  await work.session.discard('claude');
  await until('la suma', () => existsSync(join(work.project, 'suma.txt')) && !work.session.working);
  assert.equal(existsSync(join(work.project, 'factura.txt')), false);
});

for (const then of ['le escribe', 'lo detiene', 'lo descarta']) test(`si la persona ${then} mientras se comprueba y el equipo se apaga en ese instante, al volver no se une`, async t => {
  let slow = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      agent.edit('a.txt', text.includes('Dos') ? 'a medias\n' : 'terminado\n');
      if (!text.includes('Dos')) agent.done();
    },
  }, { check: { command: 'x', async run(_folder, signal) { if (slow) await delay(60_000, undefined, { signal }).catch(() => {}); return { state: 'passed' }; } } });
  work.add('claude-code');
  work.session.send('Uno');
  await until('la comprobación', () => work.view('claude').status === 'checking');
  work.session.flush();
  slow = false;
  let done: unknown;
  if (then === 'le escribe') {
    work.session.send('Dos');
    await until('que empiece', () => work.agent('claude').sent.length > 1);
  } else if (then === 'lo detiene') await work.session.stop('claude');
  else done = work.session.discard('claude');
  const off = structuredClone(work.saved)!;
  await done;
  assert.equal(off.agents[0]!.busy || !off.agents[0]!.finished, true);
  await work.restart(off);
  await work.quiet();
  assert.equal(work.read('a.txt'), 'a\n');
});

test('si el programa falla al recibir una parte que ya había empezado, no la repite otro', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' })); else agent.edit('factura.txt', 'factura\n');
      agent.done();
    },
    codex(agent) { agent.edit('suma.txt', 'suma\n'); agent.done(); },
  });
  work.add('claude-code', 'codex');
  await until('que Codex se abra', () => work.opened.codex?.[0] && !work.session.working);
  const codex = work.agent('codex');
  codex.send = async () => {
    codex.edit('suma.txt', 'a medias\n');
    codex.tell({ type: 'activity', id: 'e', action: 'edit', title: 'suma.txt', state: 'done' });
    throw new LiveAgentError('client', 'No respondió a tiempo.');
  };
  work.session.send('Factura y suma');
  await until('la factura', () => existsSync(join(work.project, 'factura.txt')) && work.view('codex').pause && !work.session.working);
  assert.deepEqual([work.items('split')[0]!.parts.map(({ agent }) => agent), existsSync(join(work.project, 'suma.txt'))], [['claude', 'codex'], false]);
  work.session.retry('codex');
  await until('la suma', () => existsSync(join(work.project, 'suma.txt')) && !work.session.working);
  assert.equal(work.read('suma.txt'), 'suma\n');
});

test('si el equipo se apaga al quitar a quien no tenía cuota, al volver se puede reintentar', async t => {
  let spent = true;
  const title: Play = (agent, text) => {
    if (spent) return spend(agent);
    if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"one","agent":"claude"}'); else agent.edit('titulo.txt', 'título\n');
    agent.done();
  };
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: title, codex: title });
  work.add('claude-code', 'codex');
  work.session.send('Título');
  await until('que nadie pueda', () => work.view('claude').pause && work.view('codex').pause && !work.session.working);
  work.session.flush();
  const before = work.saved!;
  assert.deepEqual(before.agents.map(({ halted }) => halted!.cut.length), [0, 1], 'Lo retiene el último que lo intentó.');
  await work.session.removeAgent('codex');
  await work.restart(before);
  spent = false;
  work.session.retry('claude');
  await until('el título', () => existsSync(join(work.project, 'titulo.txt')) && !work.session.working);
  work.session.retry('codex');
  await work.quiet();
  assert.equal(work.view('codex').pause, undefined);
});

test('quien hacía también la parte de otro pasa la que no empezó y conserva la suya', async t => {
  let spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) { agent.say(shares({ claude: 'Factura', codex: 'Suma', opencode: 'Resta' })); return agent.done(); }
      agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'factura.txt', state: 'running' });
      if (!spent) { agent.edit('factura.txt', 'factura\n'); return agent.done(); }
      await until('la parte de Codex en su cola', () => work.view('claude').queued);
      spend(agent);
    },
    async codex(agent) { await until('que todos trabajen', () => work.opened.claude?.[0]?.sent.length === 2 && work.opened.opencode?.[0]?.sent.length); spend(agent); },
    async opencode(agent, text) {
      if (text.includes('Tu parte:\nResta')) { await until('que Claude se pare', () => work.view('claude').pause); agent.edit('resta.txt', 'resta\n'); }
      if (/Claude no puede seguir[\s\S]*Suma/.test(text)) agent.edit('suma.txt', 'suma\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex', 'opencode');
  work.session.send('Factura, suma y resta');
  await until('lo que se puede hacer', () => work.view('claude').pause && work.items('join').length && !work.session.working);
  assert.deepEqual(work.items('split')[0]!.parts, [{ agent: 'claude', task: 'Factura' }, { agent: 'opencode', task: 'Suma' }, { agent: 'opencode', task: 'Resta' }]);
  assert.deepEqual([work.read('suma.txt'), work.read('resta.txt'), existsSync(join(work.project, 'factura.txt'))], ['suma\n', 'resta\n', false]);
  spent = false;
  work.session.retry('claude');
  await work.quiet();
  assert.equal(work.read('factura.txt'), 'factura\n');
  assert.doesNotMatch(work.agent('claude').sent.at(-1)!, /no puede seguir/, 'Al volver sigue con lo suyo, no con lo que ya hizo otro.');
});

for (const second of ['otra parte', 'algo dicho a todos']) test(`sin cuota al empezar y con ${second} en cola, no se pierde nada`, async t => {
  let ready = false, free = second === 'otra parte', spent = true;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Nada', codex: text.includes('Primero') ? 'Suma' : 'Resta' }));
      else await until('que siga', () => free);
      agent.done();
    },
    codex(agent) { if (spent) spend(agent); else agent.done(); },
  }, { open: async spec => { if (spec.id === 'codex') await until('que haya dos encargos', () => ready); } });
  work.add('claude-code', 'codex');
  work.session.send('Primero');
  await until('el primero', () => work.view('codex').queued === 1 && work.view('claude').status === (free ? 'idle' : 'working'));
  work.session.send('Segundo');
  await until('el segundo', () => work.view('codex').queued === 2);
  ready = true;
  await until('la pausa', () => work.view('codex').pause);
  const both = free;
  free = true;
  await work.quiet();
  assert.deepEqual(work.items('split').map(({ parts }) => parts.map(({ agent }) => agent)), both ? [['claude', 'claude'], ['claude', 'claude']] : [['claude', 'codex']]);
  spent = false;
  work.session.retry('codex');
  await work.quiet();
  if (both) assert.deepEqual([...work.agent('claude').sent.join().matchAll(/Codex no puede seguir[^:]*:\s*(\w+)/g)].map(([, task]) => task), ['Resta', 'Suma']);
  else assert.match(work.agent('codex').sent.at(-1)!, /Suma[\s\S]*Segundo/);
});

test('si ARCONTE se cierra antes de que alguien empiece la parte que tomó de otro, se dice', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) { if (text.includes('Antes de que nadie empiece')) { agent.say(shares({ claude: 'Factura', codex: 'Suma' })); agent.done(); } },
    codex: spend,
  });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la parte de Codex en cola', () => work.view('codex').pause && work.opened.claude?.[0]?.sent.length === 2 && work.view('claude').queued);
  assert.deepEqual(work.items('person')[0]!.waiting, ['claude']);
  await work.restart();
  assert.deepEqual([work.items('person')[0]!.waiting, work.items('person')[0]!.missed], [[], ['claude']]);
});

test('si ARCONTE se cierra antes de que empiece su parte quien llegó después del mensaje, se dice', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: () => {}, codex: () => {}, opencode: () => {} });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude lo reparta', () => work.opened.claude?.[0]?.sent.length);
  work.add('opencode');
  work.session.send('Índice', ['opencode']);
  await until('que OpenCode trabaje', () => work.opened.opencode?.[0]?.sent.length);
  work.agent('claude').say(shares({ claude: 'Factura', opencode: 'Suma' }));
  work.agent('claude').done();
  await until('que Claude empiece', () => work.agent('claude').sent.length === 2 && !work.items('person')[0]!.waiting.includes('claude'));
  assert.deepEqual([work.view('opencode').queued, work.items('person')[0]!.waiting], [1, ['opencode']]);
  await work.restart();
  assert.deepEqual([work.items('person')[0]!.waiting, work.items('person')[0]!.missed], [[], ['opencode']]);
});

test('una conversación cerrada ya no avisa ni guarda, aunque algo terminara tarde', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude(agent) { agent.edit('b.txt', 'b\n'); agent.tell({ type: 'activity', id: 'e', action: 'edit', title: 'b.txt', state: 'done' }); } });
  work.add('claude-code');
  const { pending } = LiveCopies.prototype;
  let counting = false, free!: () => void;
  const held = new Promise<void>(done => { free = done; });
  t.mock.method(LiveCopies.prototype, 'pending', async function (this: LiveCopies, ...args: Parameters<typeof pending>) { counting = true; await held; return pending.apply(this, args); });
  work.session.send('Hola', ['claude']);
  await until('que se cuente lo que lleva hecho', () => counting);
  await work.session.close();
  const { saved } = work, { seq } = work.session.view();
  free();
  // Lo que se guardara ahora pisaría lo de la conversación si ya se hubiera vuelto a abrir.
  await delay(2300);
  assert.deepEqual([work.saved === saved, work.session.view().seq], [true, seq]);
});

for (const spent of [false, true]) test(`antes de empezar otra parte une la que terminó${spent ? ', aunque ya no le quede cuota para la siguiente' : ', y cada una se quita por separado'}`, async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma', opencode: 'Resta' }));
      else if (!text.includes('Codex no puede seguir')) { await until('la parte de Codex en su cola', () => work.view('claude').queued); agent.edit('factura.txt', 'factura\n'); }
      else if (spent) return spend(agent);
      else agent.edit('suma.txt', 'suma\n');
      agent.done();
    },
    async codex(agent) { await until('que todos trabajen', () => work.opened.claude?.[0]?.sent.length === 2 && work.opened.opencode?.[0]?.sent.length); spend(agent); },
    async opencode(agent, text) {
      if (text.includes('Tu parte:\nResta')) { await until('la factura unida', () => work.items('join').length); agent.edit('resta.txt', 'resta\n'); }
      else agent.edit('suma.txt', 'suma\n');
      agent.done();
    },
  });
  work.add('claude-code', 'codex', 'opencode');
  work.session.send('Factura, suma y resta');
  await until('todo unido', () => work.items('join').length === 3 && !work.session.working);
  const files = work.items('join').map(({ agent, join }) => [agent, ...join.files.map(({ path }) => path)].join(' ')).sort();
  assert.deepEqual(files, ['claude factura.txt', 'opencode resta.txt', spent ? 'opencode suma.txt' : 'claude suma.txt'].sort());
  await work.session.undo([work.items('join').find(({ join }) => join.files[0]!.path === 'suma.txt')!.join.id]);
  assert.deepEqual(['factura.txt', 'suma.txt', 'resta.txt'].map(path => existsSync(join(work.project, path))), [true, false, true]);
});

test('lo que espera a otro desde un mensaje anterior no se corrige en el siguiente', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(text.includes('Título') ? '{"mode":"one","agent":"claude"}' : shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Completa ahora')) agent.say('Probada.');
      else if (text.includes('Título')) { agent.edit('titulo.txt', 'título\n'); agent.say('Hecho.'); }
      else { agent.edit('factura.txt', 'usa suma\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
  }, { check: invoices });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('que Claude espere', () => work.view('claude').waits && work.view('claude').status === 'idle');
  work.session.send('Título');
  await until('el segundo encargo', () => work.items('text').some(item => item.text === 'Hecho.') && work.view('claude').status === 'idle');
  await delay(50);
  assert.deepEqual([work.agent('claude').sent.length, work.view('claude').waits, work.view('claude').pause, work.items('join').length], [4, ['Codex'], undefined, 0]);
  free = true;
  await until('todo unido', () => work.items('join').length === 2 && !work.session.working);
  assert.deepEqual([work.read('titulo.txt'), work.read('factura.txt'), work.agent('claude').sent.length], ['título\n', 'usa suma\n', 5]);
});

test('si lo que hizo ya estaba unido, un fallo posterior sí es suyo aunque espere a otro', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent, text) {
      if (text.includes('Antes de que nadie empiece')) agent.say(shares({ claude: 'Factura', codex: 'Suma' }));
      else if (text.includes('Corrígelo')) agent.edit('titulo.txt', 'bien\n');
      else if (text.includes('Título')) agent.edit('titulo.txt', 'mal\n');
      else if (!text.includes('Completa ahora')) { agent.edit('factura.txt', 'factura\n'); agent.say('Lista. <pendiente>probarla con la suma</pendiente>'); }
      agent.done();
    },
    async codex(agent) { await until('que se le espere', () => free); agent.edit('suma.txt', 'suma\n'); agent.done(); },
  }, { check: { command: 'npm test', run: async folder => existsSync(join(folder, 'titulo.txt')) && readFileSync(join(folder, 'titulo.txt'), 'utf8') === 'mal\n' ? { state: 'failed', output: 'título mal' } : { state: 'passed' } } });
  work.add('claude-code', 'codex');
  work.session.send('Factura y suma');
  await until('la factura unida', () => work.items('join').length === 1 && work.view('claude').status === 'idle');
  work.session.send('Título', ['claude']);
  await until('el título unido', () => work.items('join').length === 2);
  assert.deepEqual([work.read('titulo.txt'), work.view('codex').status, work.view('claude').waits], ['bien\n', 'working', ['Codex']]);
  free = true;
  await until('todo unido', () => work.items('join').length === 3 && !work.session.working);
  assert.match(work.agent('claude').sent.at(-1)!, /Completa ahora/);
});

test('un permiso para la sesión vale para todos y no se extiende a otras órdenes', async t => {
  const ask = (title: string): Play => agent => agent.tell({ type: 'permission', id: 'p-' + title, action: 'command', title, detail: '' });
  const work = await studio(t, { 'a.txt': 'a' }, { claude: ask('npm run build'), codex: ask('npm run build -- --prod'), opencode: ask('npm run deploy') });
  const ids = work.add('claude-code', 'codex', 'opencode');
  for (const id of ids) work.session.send('Hazlo', [id]);
  await until('las tres preguntas', () => work.items('permission').length === 3);
  assert.deepEqual([work.session.working, work.session.advancing], [true, false], 'Los tres esperan a la persona: el equipo puede suspenderse.');
  assert.deepEqual(work.items('permission').map(item => [item.agent, item.covers]).sort(), [['claude', ['npm run build']], ['codex', ['npm run build']], ['opencode', ['npm run deploy']]]);
  const [first] = work.items('permission').filter(item => item.agent === 'claude');
  work.session.answer(first!.id, 'session');
  assert.equal(work.session.advancing, true);
  assert.deepEqual(Object.fromEntries(work.items('permission').map(item => [item.agent, item.state])), { claude: 'session', codex: 'once', opencode: 'waiting' });
  assert.deepEqual(work.agent('codex').answers, [['p-npm run build -- --prod', true]]);
  work.agent('claude').tell({ type: 'permission', id: 'otra', action: 'command', title: 'npm run build', detail: '' });
  assert.deepEqual(work.agent('claude').answers, [['p-npm run build', true], ['otra', true]]);
  await work.session.stop('opencode');
  await until('que pare', () => work.items('permission').find(item => item.agent === 'opencode')!.state === 'withdrawn');
  for (const id of ['claude', 'codex']) work.agent(id).done();
  await work.quiet();
  assert.equal(work.session.advancing, false);

  for (const [title, key] of [
    ['npm test', 'npm test'], ['pnpm run lint -- --fix', 'pnpm run lint'], ['node --test tests/a.test.js', 'node --test'], ['git status -s', 'git status'], ['npx.cmd tsc --noEmit', 'npx tsc'],
    ['python -m pytest -q', 'python -m pytest'],
    // Lo que solo recorta la salida no cambia lo que se permite.
    ['npm test 2>&1 | tail -n 25', 'npm test'], ['cd "C:/copia/src" && npm test; echo "salida: $?"', 'npm test'], ['cat a.txt; npx tsc --noEmit | head -5', 'npx tsc'],
    ['npx tsc -p C:/copia/tsconfig.json', 'npx tsc'], ['git diff HEAD~1 -- src/a.js', 'git diff'], ['npx eslint "src/**/*.ts" --ext .ts,.tsx', 'npx eslint'],
  ] as const) assert.deepEqual(permissionKeys('command', title, 'C:\\copia'), ['tool ' + key], title);
  assert.deepEqual(permissionKeys('command', 'npm run lint && npm test -- --watch=false | tail -5'), ['tool npm run lint', 'tool npm test']);
  // Lo demás, y siempre instalar, publicar y descargar, se recuerda solo tal cual.
  for (const title of [
    'rm -rf build', 'node borrar.js', 'git -c alias.x=!cmd x', 'npm test && rm -rf /', 'npm run $X', 'npm test\nborrar', 'cd src && rm -rf a', 'npm test | sh',
    'npm install lodash', 'npm publish', 'git push', 'pip install x', 'python -m pip install x', 'cargo add x', 'go run x@latest',
    // Una opción que lee o escribe fuera de la copia no entra en el permiso de su herramienta.
    'git diff --output=C:/Users/x/a.txt', 'git diff --no-index NUL C:/Users/x/b', 'git log --output=../a', 'npx tsc --outFile /tmp/a.js', 'npx vitest --config="C:\\otra\\a.js"', 'npm test --prefix ~/otro',
    // Las comillas partidas y `~` también salen de la copia, aunque otro signo impida leer la línea entera.
    'prettier --write "."."" a@b', 'prettier --write ".""." a@b', 'prettier --write ~', 'eslint --fix ~/otro', 'npx tsc --outDir=~/x', 'npm test -- a@b "C:"/x', 'npm test -- @a “.”.',
    'npm test -- --registry=https://ejemplo.com', 'npx jest --outputFile=.\\./.\\./a', 'npm test && git diff --output=/a',
  ]) assert.deepEqual(permissionKeys('command', title, 'C:\\copia'), ['command: ' + title]);
  assert.deepEqual(permissionKeys('edit', 'C:/otra/a.txt'), ['edit: C:/otra/a.txt']);
});

test('lo permitido siempre deja de valer al retirarlo, y la red de una orden no se guarda', async t => {
  const saved = new Set<string>();
  const ask = (id: string, title = 'npm test') => ({ type: 'permission', id, action: 'command', title, detail: '' }) as const;
  const web = (id: string, network = true) => ({ type: 'permission', id, action: 'web', title: 'ejemplo.com', detail: '', ...(network && { network: true as const }) }) as const;
  const work = await studio(t, { 'a.txt': 'a' }, { claude: agent => agent.tell(ask('uno')) }, {
    remembered: key => saved.has(key), remember: keys => { for (const key of keys) saved.add(key); return true; },
  });
  work.add('claude-code');
  work.session.send('Hazlo');
  await until('la pregunta', () => work.items('permission').length === 1);
  const claude = work.agent('claude'), last = () => work.items('permission').at(-1)!;
  work.session.answer(last().id, 'always');
  claude.tell(ask('dos'));
  assert.deepEqual([[...saved], claude.answers], [['tool npm test'], [['uno', true], ['dos', true]]]);
  saved.clear();
  claude.tell(ask('tres'));
  assert.deepEqual([last().state, claude.answers.length], ['waiting', 2], 'Tras retirarlo se vuelve a preguntar, también aquí.');
  work.session.answer(last().id, 'deny');

  // Consultar un sitio se puede guardar; que una orden use la red hacia él, no, ni aprovecha lo guardado.
  claude.tell(web('cuatro', false));
  work.session.answer(last().id, 'always');
  assert.deepEqual([...saved], ['tool web ejemplo.com']);
  claude.tell(web('cinco'));
  assert.deepEqual([last().state, last().network], ['waiting', true]);
  saved.clear();
  work.session.answer(last().id, 'always');
  assert.deepEqual([...saved], []);
  claude.done();
  await work.quiet();
});

test('lo que permite la comprobación se retira con ella', async t => {
  const ask = (id: string) => ({ type: 'permission', id, action: 'command', title: 'npm test', detail: '' }) as const;
  const check: LiveCheck = { command: 'npm test', run: async () => ({ state: 'passed' }) };
  let asked = false;
  const work = await studio(t, { 'a.txt': 'a' }, { claude: agent => { agent.tell(ask('con')); asked = true; } }, { check });
  work.add('claude-code');
  work.session.send('Hazlo');
  await until('la respuesta', () => asked);
  assert.deepEqual([work.agent('claude').answers, work.items('permission')], [[['con', true]], []]);
  work.session.setCheck(null);
  work.agent('claude').tell(ask('sin'));
  assert.deepEqual([work.agent('claude').answers.length, work.items('permission').map(item => item.state)], [1, ['waiting']]);
  work.agent('claude').done();
  await work.quiet();
});

test('solo se dejan de preguntar las órdenes que leen dentro de la copia', () => {
  for (const command of [
    'ls', 'ls -la src', 'cat package.json 2>/dev/null; echo "---"; cat AGENTS.md CLAUDE.md 2>/dev/null', 'Get-Content src\\saludo.js; echo "---"; Get-Content total.test.js',
    'Get-ChildItem -Force', 'rg --files -g AGENTS.md -g "*.md"', 'grep -rn "a | b" src | head -n 5', 'find . -name "*.ts" -type f', 'node --version && npm -v', 'tail -n 20 a.log 2>&1', 'pwd\nls',
    'cd src && ls', 'cd "C:\\Mis cosas\\copia (1)" && cat a.txt', 'cat "/c/Mis cosas/copia (1)/src/a.ts" | head -3', 'Get-Content "c:\\mis cosas\\COPIA (1)\\a.ts"',
    'Get-Content .\\src\\a.ts', 'cat ./src/a.ts src/', 'rg -l total src', 'rg -n --files-with-matches a', 'ls -R -l', 'ls -Force', 'grep -rl a .', 'grep -rn "api/v1: a" src', 'Get-ChildItem -Recurse -File | Select-Object -ExpandProperty FullName', 'ls src | cat', 'cat a.txt || ls', 'findstr total a.txt', 'rg -.n total', 'cat *.md', 'rg total src/*.ts', 'rg "a*" -g "*.ts"', 'ls *.ts', 'Select-String -Path src\\*.js -Pattern total', 'ls src/*.ts .github',
  ]) assert.deepEqual(permissionKeys('command', command, 'C:\\Mis cosas\\copia (1)'), [], command);
  for (const command of [
    '', 'rm a.txt', 'ls; rm a.txt', 'ls & rm a.txt', 'ls && rm a.txt', 'ls\nrm a.txt', 'cat a > b', 'cat a >> b', 'cat < a', 'ls $(rm a)', 'ls `rm a`', 'echo $HOME', 'echo %USERPROFILE%', 'cat ~/.ssh/id',
    'cat /etc/passwd', 'cat C:/a', 'cat "C:\\a"', 'cat \\\\servidor\\a', 'cat ../a', 'cat src/../../a', 'cat src\\..\\..\\a', 'grep x --file=/etc/passwd', 'grep x -f/etc/passwd', 'grep x -f../a', 'grep x -fC:/a', 'cat C:', 'Get-Content -Path:C:\\a', 'Get-Content -Wait a',
    'find . -delete', 'find . -exec rm x', 'rg --pre node x', 'tail -f a',
    // Seguir los enlaces lleva fuera de la copia, y esperar a que un archivo cambie no termina nunca.
    'rg -L x', 'rg -nL x', 'rg --follow x', 'grep -R x .', 'grep -rnR x .', 'grep --dereference-recursive x .', 'find -L . -name a', 'Get-ChildItem -Recurse -FollowSymlink', 'ls -Fol', 'cat a -Wait', 'type a -w', 'constructor a', 'git status', 'git diff', "echo 'a & del b'", 'echo "a\\" ; rm b ; echo "c"', 'echo "a', 'node a.js', 'node -e x', 'node --version a.js', './ls', 'src/ls a', 'sort -o a b', 'dir /s C:', 'ls {a,b}', 'type a | Out-File b',
    // Cada intérprete lee estas de otra forma: subir de carpeta, unidades de PowerShell, comillas que no cierran donde parece, listas y comodines.
    'cat .\\./.\\./a', 'cat src/.\\./.\\./a', 'rg --pr\\e=node x', 'Get-ChildItem env:', 'gc Env:PATH', 'gc env:\\PATH', 'dir HKCU:', 'ls Registry::HKEY_CURRENT_USER', 'cd env: ; ls', `echo 'a"' "x & calc"`,
    'echo "a\u201d ; calc ; \u201cb"', 'echo \u2018a\u2019', 'Get-Content a,/Users/x/b', 'type a,C:\\b', 'cat .*/a', 'cat ..*/a', 'cat src/.?/a', 'cat a\u0085b', 'cat \u202ea',
    // Un archivo de la copia puede nombrar otros de fuera: ni como lista ni por una tubería.
    'findstr -f:lista.txt .', 'findstr x -g:lista.txt', 'wc --files0-from=lista', 'cat lista.txt | Get-Item | Get-Content', 'gc lista.txt | Get-ChildItem', 'gc lista.txt |\nls', 'type lista.txt | dir', 'gc lista.txt | Test-Path', 'gc a | Select-Object -First 1 | gi',
    'rg -.z x', 'rg -.L x', 'tail --fo a',
    // El intérprete cambia el comodín por nombres de archivo, y uno puede llamarse `--pre=bash` o `-delete`.
    'rg x *', 'rg x -*', 'rg x ?-pre=bash', 'rg x [-]*', 'rg x "-"*', 'ls && rg x *', 'grep x *', 'find *', 'tail *', 'cd *',
    // Estas cargan un programa que puede haber escrito el agente en su copia.
    'yarn --version', 'pnpm -v', 'cargo --version',
    'cd', 'cd && cat .ssh/id', 'cd - && cat a', 'cd .. && cat a', 'cat "C:/Mis cosas/copia (1)/../a"', 'cat "C:/Mis cosas/copia (1)2/a"', 'cat "C:/Mis cosas/copia"', 'cat "D:/Mis cosas/copia (1)/a"', 'cat "C:/Mis cosas/copia (1)""2/a"', 'cat C:/Mis cosas/copia (1)/a',
  ]) assert.notDeepEqual(permissionKeys('command', command, 'C:\\Mis cosas\\copia (1)'), [], command);
});

test('la copia de un agente quitado se borra al volver si antes no dio tiempo', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { codex: agent => agent.done() });
  work.add('claude-code', 'codex');
  work.session.send('Una nota', ['codex']);
  await work.quiet();
  // La ventana se recarga mientras su programa se cierra.
  const { remove } = LiveCopies.prototype, folder = work.agent('codex').folder, removed: string[] = [];
  t.mock.method(LiveCopies.prototype, 'remove', async () => {}, { times: 1 });
  await work.session.removeAgent('codex');
  assert.ok(existsSync(folder));
  t.mock.method(LiveCopies.prototype, 'remove', async function (this: LiveCopies, id: string) { await remove.call(this, id); removed.push(id); });
  await work.restart();
  await until('que se borre', () => removed.length);
  assert.deepEqual([removed, existsSync(folder), work.view('codex').status], [['codex'], false, 'removed']);
});

test('la conversación continúa tras cerrar ARCONTE, aunque el cliente la haya perdido', async t => {
  let lost = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: (agent, text) => { if (text.endsWith('larga')) { agent.say('Voy por la mitad.'); agent.edit('a.txt', 'a medias\n'); } else { agent.say('Ya estaba. <completo/>'); agent.done(); } },
  }, { open(_spec, connection) { if (lost && connection.resume) throw new LiveAgentError('client', 'No se encontró la conversación.'); } });
  work.add('claude-code', 'codex');
  work.session.send('Una tarea larga', ['claude']);
  await until('el turno', () => work.items('text').length === 1 && work.agent('claude').read('a.txt') === 'a medias\n');
  await work.session.removeAgent('codex');
  await work.restart();
  assert.ok(work.opened.claude![0]!.closed);
  assert.deepEqual([work.view('claude').status, work.view('codex').status, work.opened.claude!.length], ['idle', 'removed', 1], 'No se abre ningún cliente hasta que hace falta.');
  assert.match(work.items('notice').at(-1)!.text, /se cerró mientras Claude trabajaba/);
  await until('su trabajo sin unir', () => work.view('claude').pending.length === 1);
  assert.equal(work.read('a.txt'), 'a\n');

  lost = true;
  work.session.send('Continúa');
  await work.quiet();
  assert.deepEqual([work.read('a.txt'), work.items('text').at(-1)!.text], ['a medias\n', 'Ya estaba.'], 'Se une aunque no le quedara nada por cambiar.');
  const message = work.agent('claude').sent[0]!;
  assert.ok(message.includes('Persona: Una tarea larga\nTú: Voy por la mitad.') && message.endsWith('Mensaje nuevo:\nContinúa'), message);
  assert.throws(() => work.session.send('Hola', ['codex']), /ya no participa/);
  assert.equal(work.session.addAgent('codex', 'modelo').id, 'codex-2');
  await work.quiet();
});

test('un turno terminado se une al volver si ARCONTE se cerró antes, y dos conversaciones comparten carpeta', async t => {
  let slow = true;
  const work = await studio(t, { 'a.txt': lines(9) }, {
    claude: agent => { agent.swap('a.txt', 'línea 1\n', 'línea 1 de Claude\n'); agent.done(); },
  }, { check: { command: 'x', async run(_folder, signal) { if (slow) await delay(60_000, undefined, { signal }).catch(() => {}); return { state: 'passed' }; } } });
  work.add('claude-code');
  work.session.send('Hazlo');
  await until('la comprobación', () => work.view('claude').status === 'checking');
  slow = false;
  await work.restart();
  await until('la unión', () => work.items('join').length === 1);
  assert.equal(work.items('notice').length, 0, 'El turno no se cortó.');

  const other = await LiveCopies.open({ projectRoot: work.project, storeRoot: join(work.project, '..', 'otra') });
  const folder = await other.create('codex');
  put(folder, { 'a.txt': readFileSync(join(folder, 'a.txt'), 'utf8').replace('línea 9\n', 'línea 9 de Codex\n') });
  work.agent('claude').swap('a.txt', 'línea 5\n', 'línea 5 de Claude\n');
  const plan = await other.plan('codex', 'Codex');
  work.session.joinNow('claude');
  await work.quiet();
  assert.ok(plan.kind === 'ready');
  assert.equal(await other.apply('codex', plan), null, 'La otra conversación movió la carpeta.');
  const again = await other.plan('codex', 'Codex');
  assert.ok(again.kind === 'ready' && await other.apply('codex', again));
  assert.equal(work.read('a.txt'), lines(9).replace('línea 1\n', 'línea 1 de Claude\n').replace('línea 5\n', 'línea 5 de Claude\n').replace('línea 9\n', 'línea 9 de Codex\n'));
});

/** Un diseño con dos textos que cualquiera puede cambiar. */
function board() {
  const doc = blankFree(), page = doc.pages[0]!;
  const [title, note] = [{ ...freeLayer('heading', page, doc), text: 'Hola' }, { ...freeLayer('text', page, doc), text: 'Uno' }];
  page.layers.push(title, note);
  let work: Work11 = { doc, meta: emptyContext() };
  const layers = () => work.doc.pages[0]!.layers;
  return {
    page, title, note, layers,
    text: (id: string) => layers().find(layer => layer.id === id)?.text,
    /** Cambia el diseño como lo haría el estudio y devuelve lo que anota. */
    change(set: (list: ReturnType<typeof layers>) => ReturnType<typeof layers>) {
      const next = { ...work, doc: { ...work.doc, pages: [{ ...work.doc.pages[0]!, layers: set(layers()) }] } }, changes = diff11(work, next);
      work = next;
      return { changes, pages: { [page.id]: page.name } };
    },
    write(id: string, text: string) { return this.change(list => list.map(layer => layer.id === id ? { ...layer, text } : layer)); },
    async apply(changes: Change11[]) {
      const { work: next, applied, skipped } = merge11(work, changes);
      work = next;
      return { applied, skipped: touched11(skipped) };
    },
  };
}

test('lo unido o quitado justo antes de apagarse el equipo se cuenta al volver', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: agent => { agent.edit('a.txt', 'b\n'); agent.done(); } });
  work.add('claude-code');
  await work.quiet();
  work.session.flush();
  const working = { ...work.saved!, agents: work.saved!.agents.map(agent => ({ ...agent, busy: true })) };
  work.session.send('Cambia a.txt');
  await work.quiet();
  await work.restart(working);
  const told = () => work.items('join').map(item => [item.agent, item.join.id, item.files, item.join.undoneBy]);
  assert.deepEqual(told(), [['claude', 'u1', 1, undefined]]);
  assert.deepEqual(work.items('notice'), [], 'Su turno acabó: no quedó nada a medias.');

  work.session.flush();
  const joined = work.saved!;
  assert.equal((await work.session.undo(['u1'])).kind, 'undone');
  await work.restart(joined);
  assert.deepEqual(told(), [['claude', 'u1', 1, 'u2'], ['arconte', 'u2', 1, undefined]]);
  assert.equal(work.read('a.txt'), 'a\n');
  await work.restart();
  assert.equal(told().length, 2, 'Una sola vez.');
});

test('lo que un agente hace en LIENZO se cuenta en una tarjeta por turno y se puede quitar y volver a poner', async t => {
  const design = board(), extra = freeLayer('button', design.page, blankFree());
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent) {
      for (const [id, title] of [['l1', 'lienzo_read'], ['l2', 'arconte_live_lienzo_edit'], ['l3', 'mi_lienzo_edit_viejo']] as const) agent.tell({ type: 'activity', id, action: 'tool', title, state: 'running' });
      agent.tell({ type: 'activity', id: 'l2', action: 'tool', title: '', state: 'done' });
      work.session.noteDesign('claude', design.write(design.title.id, 'Buenas'));
      work.session.noteDesign('claude', design.change(list => [...list, extra]));
      work.session.noteDesign('claude', design.write(design.title.id, 'Buenas tardes'));
      work.session.noteDesign('claude', { changes: [], pages: {} });
      agent.done();
    },
  }, { design: changes => design.apply(changes) });
  work.add('claude-code');
  work.session.send('Mejora la portada');
  await work.quiet();
  const card = () => work.items('design')[0]!;
  assert.deepEqual(work.items('activity').map(item => [item.action, item.title, item.state]), [['design', 'read', 'done'], ['design', 'edit', 'done'], ['tool', 'mi_lienzo_edit_viejo', 'done']]);
  assert.deepEqual([work.items('design').length, card().added, card().changed, card().removed, card().pages, card().round], [1, 1, 1, 0, { [design.page.id]: design.page.name }, 1]);
  assert.equal(work.items('join').length, 0, 'El diseño no pasa por la unión de archivos.');

  await work.session.undoDesign(card().id);
  assert.deepEqual([design.text(design.title.id), design.layers().length, card().undone, card().kept], ['Hola', 2, true, undefined]);
  await work.session.undoDesign(card().id);
  assert.deepEqual([design.text(design.title.id), design.layers().length, card().undone], ['Buenas tardes', 3, undefined]);

  // Lo que la persona cambió después se conserva y se cuenta.
  design.write(design.title.id, 'Mío');
  await work.session.undoDesign(card().id);
  assert.deepEqual([design.text(design.title.id), design.layers().length, card().undone, card().kept], ['Mío', 2, true, 1]);
  await work.session.undoDesign(card().id);
  assert.deepEqual([design.text(design.title.id), design.layers().length, card().undone, card().kept], ['Mío', 3, undefined, undefined], 'Volver a poner solo repone lo que se quitó.');

  work.session.send('Otra cosa');
  await work.quiet();
  assert.equal(work.items('design').length, 2, 'Otro turno, otra tarjeta.');
  await work.mirror();

  await work.restart();
  assert.equal(card().settled, undefined);
  design.change(list => list.filter(layer => layer.id === design.note.id));
  await assert.rejects(work.session.undoDesign(card().id), /ya no está en el diseño/, 'La persona ya lo había quitado a mano.');
  assert.equal(card().undone, undefined);
  await assert.rejects(work.session.undoDesign(999), /ya no se puede deshacer desde aquí/);
});

test('deshacer un diseño a mitad de turno no arrastra lo que el agente hace después', async t => {
  const design = board(), gate = Promise.withResolvers<void>();
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    async claude(agent) {
      work.session.noteDesign('claude', design.write(design.title.id, 'Primero'));
      await gate.promise;
      work.session.noteDesign('claude', design.write(design.note.id, 'Segundo'));
      agent.done();
    },
  }, { design: async changes => { const twice = work.session.undoDesign(work.items('design')[0]!.id); await assert.rejects(twice, /ya no se puede/); return design.apply(changes); } });
  work.add('claude-code');
  work.session.send('Diseña');
  await until('su primer cambio', () => work.items('design').length === 1);
  await work.session.undoDesign(work.items('design')[0]!.id);
  gate.resolve();
  await work.quiet();
  assert.deepEqual(work.items('design').map(item => [item.changed, item.undone]), [[1, true], [1, undefined]]);
  assert.deepEqual([design.text(design.title.id), design.text(design.note.id)], ['Hola', 'Segundo']);
});

test('un diseño demasiado grande para guardarlo se puede deshacer mientras ARCONTE siga abierto', async t => {
  const design = board();
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude(agent) {
      const image = { ...freeLayer('image', design.page, blankFree()), src: 'data:image/png;base64,' + 'A'.repeat(4.2 * 1024 * 1024) };
      work.session.noteDesign('claude', design.change(list => [...list, image]));
      agent.done();
    },
    codex(agent) { work.session.noteDesign('codex', design.write(design.title.id, 'Ligero')); agent.done(); },
  }, { design: changes => design.apply(changes) });
  work.add('claude-code', 'codex');
  work.session.send('Pon la foto', ['claude']);
  await work.quiet();
  work.session.send('Cambia el título', ['codex']);
  await work.quiet();
  const [photo, title] = work.items('design');
  await work.session.undoDesign(photo!.id);
  await work.session.undoDesign(photo!.id);
  await work.restart();
  assert.deepEqual(work.items('design').map(item => item.settled), [true, undefined]);
  await assert.rejects(work.session.undoDesign(photo!.id), /ya no se puede deshacer desde aquí/);
  await work.session.undoDesign(title!.id);
  assert.equal(design.text(design.title.id), 'Hola');
});

const shelf = (...names: string[]) => activeSkills(names.map(name => ({ descriptor: { id: name, kind: 'skill', name, description: `Sirve para ${name}.` }, instructions: `## SKILL.md\nPasos de ${name}.` })));

test('la lista de skills se dice una vez, y otra solo si cambia, si el turno no llegó a terminar o si el cliente perdió la conversación', async t => {
  let active: ActiveSkill[] | null = shelf('pdf', 'textos'), fails = true, lost = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: agent => {
      if (!fails) return agent.done();
      agent.busy = fails = false;
      agent.tell({ type: 'turn', status: 'failed', reason: 'quota', message: 'Sin cuota' });
    },
  }, { skills: () => active, open: (_spec, { resume }) => { if (lost && resume) throw new LiveAgentError('client', 'Ya no existe.'); } });
  work.add('claude-code');
  const told = async (text: string) => { work.session.send(text); await work.quiet(); return work.agent('claude').sent.at(-1)!; };
  const list = /^<equipo>\n[^\n]*skill_read[^\n]*\n- pdf: Sirve para pdf\.\n- textos: Sirve para textos\.\n<\/equipo>\n\n/;
  assert.match(await told('Empieza'), list);
  work.session.retry('claude');
  await work.quiet();
  assert.match(work.agent('claude').sent.at(-1)!, /- pdf: [\s\S]*Empieza$/, 'Ese turno no terminó: quizá no la guardó.');
  assert.equal(await told('Sigue'), 'Sigue');
  await work.restart();
  assert.equal(await told('Al volver'), 'Al volver');

  active = shelf('textos');
  assert.match(await told('Con otras'), /\n- textos: Sirve para textos\.\n<\/equipo>\n\nCon otras$/);
  active = null;
  assert.equal(await told('Sin poder leerlas'), 'Sin poder leerlas');
  active = [];
  assert.match(await told('Sin ninguna'), /^<equipo>\nLa persona ya no tiene skills activas\.\n<\/equipo>\n\nSin ninguna$/);
  assert.equal(await told('Nada'), 'Nada');

  active = shelf('pdf');
  await told('Otra vez');
  lost = true;
  await work.restart();
  assert.match(await told('Desde cero'), /\n- pdf: Sirve para pdf\.\n<\/equipo>\n\n[\s\S]*Desde cero$/, 'Una conversación nueva no la conoce.');
});

test('la skill que se pide con / le llega a quien hace el trabajo, también a mitad de turno, y nunca como una orden de su cliente', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: async (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"split","parts":[{"agent":"claude","task":"El texto"},{"agent":"codex","task":"La tabla"}]}');
      else await until('que siga', () => free);
      agent.done();
    },
  }, { skills: () => shelf('pdf', 'textos') });
  work.add('claude-code', 'codex');
  work.session.send('/pdf prepara el informe');
  await until('su parte', () => work.opened.claude?.[0]?.sent.length === 2);
  const [split, part] = work.agent('claude').sent;
  assert.match(split!, /^<equipo>\n[\s\S]*\n- textos: Sirve para textos\.\nAl repartir, [^\n]*skill[^\n]*\n/, 'Quien reparte las conoce, para no dictar lo que ellas deciden.');
  assert.doesNotMatch(split!, /La persona pide usar/, 'La lee quien hace el trabajo.');
  assert.match(split!, /\nSi en vez de repartir contestas o haces tú el trabajo, lee antes con skill_read lo que la persona pide usar: pdf\.\n<\/equipo>\n\n/, 'También si acaba haciéndolo quien reparte.');
  await until('la otra parte', () => work.opened.codex?.[0]?.sent.length);
  const asked = /\nLa persona pide usar la skill pdf: léela con skill_read antes de empezar\.\n<\/equipo>/;
  assert.match(part!, asked);
  assert.doesNotMatch(part!, /Sirve para textos|Al repartir/, 'Ya tiene la lista.');
  assert.match(work.agent('codex').sent[0]!, asked);
  assert.match(work.agent('codex').sent[0]!, /\n- textos: Sirve para textos\.\n/);
  work.session.send('/textos y /pdf para el resumen', ['claude']);
  await until('el mensaje a mitad de turno', () => work.agent('claude').sent.length === 3);
  assert.equal(work.agent('claude').sent[2], '<equipo>\nLa persona pide usar estas skills: pdf, textos. Léelas con skill_read antes de empezar.\n</equipo>\n\n/textos y /pdf para el resumen');
  free = true;
  await work.quiet();
});

test('leer una skill se cuenta una vez, con su nombre, y no como una herramienta sin más', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    opencode: agent => {
      agent.tell({ type: 'activity', id: 'x', action: 'tool', title: 'arconte_live_lienzo_read', state: 'running' });
      work.session.noteSkill('opencode', 'Hacer PDF');
      assert.deepEqual(work.view('opencode').doing, { action: 'skill', title: 'Hacer PDF' });
      work.session.noteSkill('opencode', 'Hacer PDF');
      agent.tell({ type: 'activity', id: 'x', action: 'tool', title: 'skill_read', state: 'done' });
      agent.tell({ type: 'activity', id: 'y', action: 'tool', title: 'mcp__arconte_live__skill_read', state: 'done' });
      agent.tell({ type: 'activity', id: 'z', action: 'tool', title: 'ajeno · skill_read', state: 'done' });
      agent.done();
    },
  });
  work.add('opencode');
  work.session.send('Hazlo');
  await work.quiet();
  assert.deepEqual(work.items('activity').map(item => [item.action, item.title, item.state]), [['design', 'read', 'done'], ['skill', 'Hacer PDF', 'done'], ['tool', 'ajeno · skill_read', 'done']]);
  work.session.noteSkill('opencode', 'Tarde');
  assert.equal(work.items('activity').length, 3, 'Fuera de un turno no hay dónde contarlo.');
});

test('lo gastado se suma a cada agente y al mensaje al que responde, y sigue ahí al volver', async t => {
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    codex: agent => {
      agent.tell({ type: 'usage', usage: { input: 1000, cached: 0, output: 10 } });
      agent.tell({ type: 'usage', usage: { input: 1200, cached: 900, output: 30 } });
      agent.done();
    },
  });
  work.add('codex', 'opencode');
  work.session.send('Uno', ['codex']);
  work.session.send('Dos', ['opencode']);
  await work.quiet();
  const both = { input: 2200, cached: 900, output: 40 };
  assert.deepEqual(work.items('person').map(item => item.spent), [{ codex: both }, undefined]);
  await work.restart();
  work.session.send('Tres', ['codex']);
  await work.quiet();
  assert.deepEqual([work.view('codex').usage, work.view('opencode').usage], [{ input: 4400, cached: 1800, output: 80 }, undefined]);
  assert.deepEqual(work.items('person').map(item => item.spent), [{ codex: both }, undefined, { codex: both }]);
  await work.mirror();
});

test('cada ronda guarda con qué modelo responde cada agente, desde que se le encarga y aunque luego se le cambie', async t => {
  let early: unknown;
  const work = await studio(t, { 'a.txt': 'a\n' }, {
    claude: (agent, text) => { if (text.includes('Antes de que nadie empiece')) agent.say('{"mode":"each"}'); agent.done(); },
    codex: agent => { early ??= work.items('person')[0]!.models; agent.done(); },
  }, { open: spec => spec.id === 'opencode' && until('que Codex empiece', () => work.opened.codex?.[0]?.sent.length) });
  work.add('claude-code', 'codex', 'opencode');
  work.session.send('Uno');
  await work.quiet();
  const first = { claude: 'modelo', codex: 'modelo', opencode: 'modelo' };
  assert.deepEqual(early, first, 'OpenCode todavía se está abriendo.');
  work.session.configure('codex', 'otro');
  await work.restart();
  work.session.send('Dos', ['codex']);
  await work.quiet();
  assert.deepEqual(work.items('person').map(item => item.models), [first, { codex: 'otro' }]);
  await work.mirror();
});

test('si un agente sigue en la misma ronda con otro modelo, la ronda lleva el último que trabajó en ella, y solo desde que empieza', async t => {
  let free = false;
  const work = await studio(t, { 'a.txt': 'a\n' }, { claude: async agent => { await until('que Codex siga', () => free); agent.done(); } });
  const model = () => work.items('person')[0]!.models?.codex;
  work.add('claude-code', 'codex');
  work.session.send('Uno', ['claude', 'codex']);
  await until('que Codex empiece', () => work.opened.codex?.[0]?.sent.length);
  await until('que se le pueda cambiar', () => { try { work.session.configure('codex', 'otro'); return true; } catch { return false; } });
  work.session.send('Sigue', ['codex']);
  assert.equal(model(), 'modelo', 'Con el nuevo todavía no ha hecho nada.');
  await until('que siga', () => work.opened.codex!.length === 2 && work.agent('codex').sent.length);
  assert.equal(model(), 'otro');
  free = true;
  await work.quiet();
  assert.deepEqual(work.items('person').map(item => item.round), [1, 1]);
});

test('quien reparte ve los archivos del proyecto, o sus carpetas si son muchas', () => {
  assert.match(projectOutline(['a.ts', 'src/b.ts']), /:\na\.ts\nsrc\/b\.ts$/);
  const many = Array.from({ length: 900 }, (_, i) => `src/grupo${i % 9}/zona${i % 200}/archivo${i}.ts`);
  const shown = projectOutline(['LEEME.md', ...many]);
  assert.ok(shown.includes('LEEME.md\n') && shown.includes('src/grupo0/ (100)') && !shown.includes('archivo'), shown);
  assert.match(projectOutline(Array.from({ length: 500 }, (_, i) => i + '.txt')), /\n119\.txt\ny 380 más$/);
});

test('un reparto solo se acepta entre los agentes de la conversación', () => {
  const agents = ['claude', 'codex'];
  assert.deepEqual(parseSplit('Creo que:\n```json\n{"mode":"one","agent":"codex"}\n```', 'claude', agents), { mode: 'one', agent: 'codex' });
  assert.deepEqual(parseSplit('{"mode":"one","agent":"otro"}', 'claude', agents), { mode: 'one', agent: 'claude' });
  assert.deepEqual(parseSplit(' {"mode":"each"} ', 'claude', agents), { mode: 'each' });
  assert.deepEqual(parseSplit('{"mode":"split","parts":[{"agent":"codex","task":" a "},{"agent":"codex","task":"b"}]}', 'claude', agents), { mode: 'split', parts: [{ agent: 'codex', task: 'a\n\nb' }] });
  assert.deepEqual(parseSplit('{"mode":"split","parts":[{"agent":"codex","task":"a"},{"agent":"otro","task":"b"}]}', 'claude', agents), { mode: 'split', parts: [{ agent: 'codex', task: 'a' }, { agent: 'claude', task: 'b' }] });
  for (const answer of ['Hecho.', '{"mode":"split","parts":[]}', '{"mode":"split","parts":[{"agent":"codex"}]}', '{"mode":"split","parts":[null]}', '[]', '{']) {
    assert.equal(parseSplit(answer, 'claude', agents), null, answer);
  }
});
