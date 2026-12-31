import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, test } from 'node:test';
import { openLiveAcp } from '../../packages/agents/src/live-acp.ts';
import { shownCommand, type LiveAgent, type LiveAgentEvent, type LiveAgentOptions } from '../../packages/agents/src/live-agent.ts';
import { openLiveClaude } from '../../packages/agents/src/live-claude.ts';
import { openLiveCodex } from '../../packages/agents/src/live-codex.ts';
import { steeringProviders, type LiveProvider } from '../../packages/contracts/src/live-chat.ts';

type Json = Record<string, any>;

/** Un cliente simulado: recibe cada línea que ARCONTE escribe y contesta con lo que diga la prueba. */
class Peer extends EventEmitter {
  readonly received: Json[] = [];
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  exitCode: number | null = null;
  args: readonly string[] = [];
  env: NodeJS.ProcessEnv = {};
  constructor(onMessage: (message: Json, peer: Peer) => void) {
    super();
    let rest = '';
    this.stdin = new Writable({
      write: (chunk, _encoding, done) => {
        const lines = (rest + chunk.toString()).split('\n');
        rest = lines.pop()!;
        for (const line of lines) { const message = JSON.parse(line); this.received.push(message); onMessage(message, this); }
        done();
      },
      final: done => { done(); this.end(0); },
    });
  }
  say(...messages: Json[]) { for (const message of messages) this.stdout.write(JSON.stringify(message) + '\n'); }
  end(code: number) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => { this.emit('exit', code); this.emit('close', code); });
  }
  kill() { this.end(1); return true; }
}

const root = resolve('C:/copias/claude/Mi proyecto');
/** Los que siguen abiertos al acabar cada prueba. */
const peersOpen: Peer[] = [];
afterEach(() => { for (const peer of peersOpen.splice(0)) peer.end(0); });
const settle = () => new Promise(done => setTimeout(done, 5));

function options(peers: Peer | Peer[], extra: Partial<LiveAgentOptions> = {}) {
  const events: LiveAgentEvent[] = [];
  const queue = [peers].flat();
  return {
    events,
    options: {
      executable: 'C:/cliente.exe', cwd: root, temp: 'C:/temporal/claude', model: 'modelo-a', instructions: 'Trabajas en equipo.', clientVersion: '1.0.0',
      onEvent: (event: LiveAgentEvent) => events.push(event),
      spawnProcess: (_executable: string, args: readonly string[], _cwd: string, env: NodeJS.ProcessEnv) => {
        const peer = queue.shift()!;
        peersOpen.push(peer);
        peer.args = args;
        peer.env = env;
        return peer as unknown as ChildProcessWithoutNullStreams;
      },
      ...extra,
    },
  };
}

test('los comandos se muestran sin el envoltorio del cliente y sin ocultar nada más', () => {
  const pwsh = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe"';
  for (const [command, shown] of [
    [`${pwsh} -Command "node -e \\"console.log(1)\\""`, 'node -e "console.log(1)"'],
    [`${pwsh} -NoProfile -Command 'node --test'`, 'node --test'],
    [`cd "${root}" && node --test`, 'node --test'],
    [`cd "C:/otra" && node --test`, 'cd "C:/otra" && node --test'],
    [`${pwsh} -ExecutionPolicy Bypass -Command 'x'`, `${pwsh} -ExecutionPolicy Bypass -Command 'x'`],
    [`bash -lc "ls" && borrar`, `bash -lc "ls" && borrar`],
    ['bash -lc "ls"', 'ls'], ['/usr/bin/bash -lc "ls"', 'ls'], ['"C:/Program Files/Git/usr/bin/bash.exe" -c "ls"', 'ls'], ['C:\\Windows\\System32\\cmd.exe /c "dir"', 'dir'],
    ['"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "ls"', 'ls'],
    // Con otra ruta puede ser un programa que escribió el agente.
    ...['./bash -c "ls"', '.\\powershell -Command "ls"', 'tools/cmd /c "dir"', `"${root}/bash.exe" -c "ls"`, '"C:/Windows/Temp/bash.exe" -c "ls"', '"C:/Program Files/Git/usr/bin/../../../../x/bash.exe" -c "ls"', 'xbash -c "ls"'].map(same => [same, same] as const),
  ] as const) assert.equal(shownCommand(root, command), shown);
});

/* ---------- Claude Code ---------- */

function claude(onUser: (message: Json, peer: Peer) => void) {
  return new Peer((message, peer) => {
    if (message.type === 'control_request') {
      const response = message.request.subtype === 'mcp_status' ? { mcpServers: [{ name: 'arconte_lienzo', status: 'connected' }] } : {};
      peer.say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    } else if (message.type === 'user') onUser(message, peer);
  });
}
const echo = (message: Json) => ({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message });
const result = (extra: Json = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: 'listo', session_id: 's1', ...extra });

test('la pantalla dice cuándo leerá cada uno según lo que admite su cliente', async () => {
  const quiet = () => {};
  const open = {
    'claude-code': () => openLiveClaude(options(claude(quiet)).options), codex: () => openLiveCodex(options([codex(), codex()]).options),
    antigravity: () => openLiveAcp('antigravity', options(acp(quiet)).options), opencode: () => openLiveAcp('opencode', options(acp(quiet)).options),
  } satisfies Record<LiveProvider, () => Promise<LiveAgent>>;
  for (const [provider, start] of Object.entries(open)) assert.equal((await start()).steers, steeringProviders.includes(provider as LiveProvider), provider);
});

test('el chat en vivo ofrece Opus 5.6 y sus niveles solo cuando Claude Code los anuncia', async () => {
  for (const version of ['5.5', '5.6']) {
    const id = 'claude-opus-' + version.replace('.', '-');
    const models = [{ value: 'default', resolvedModel: id, description: 'Opus ' + version, supportedEffortLevels: ['medium', 'high'] }];
    const peer = new Peer((message, client) => {
      client.say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { models } } });
    });
    const agent = await openLiveClaude(options(peer, { model: '' }).options);
    assert.equal(agent.model, id);
    assert.deepEqual(agent.models, [{ id, name: 'Claude Opus ' + version, efforts: ['medium', 'high'], isDefault: true }]);
    await agent.close();
  }
});

test('Claude Code: texto en vivo, permiso y mensaje a mitad de turno', async () => {
  const users: Json[] = [];
  const peer = claude((message, self) => {
    users.push(message);
    if (users.length > 1) return;
    self.say(echo(message), { type: 'system', subtype: 'init', model: 'modelo-a-2026', session_id: 's1' },
      { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Voy' } } },
      { type: 'stream_event', parent_tool_use_id: 'x', event: { delta: { type: 'text_delta', text: 'de un subagente' } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Voy a ello.' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: `cd "${root}" && node --test` } }] } },
      { type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'node --test', description: 'Pruebas' } } });
  });
  const { events, options: given } = options(peer, {
    effort: 'low', resume: 's0', mcp: [{ name: 'arconte_lienzo', command: 'C:/ArconteMcp.exe', args: [], env: { ARCONTE_MCP_PORT: '1', ARCONTE_MCP_TOKEN: 'x' }, check: async () => {} }],
  });
  const agent = await openLiveClaude(given);
  for (const [flag, value] of [['--resume', 's0'], ['--effort', 'low'], ['--permission-mode', 'acceptEdits'], ['--setting-sources', '']] as const) {
    assert.equal(peer.args[peer.args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(peer.args.includes('--safe-mode') && peer.args.includes('--strict-mcp-config'));
  assert.equal(peer.args.some(arg => /dangerously|bypass/i.test(arg)), false);
  assert.equal(peer.env.TEMP, 'C:/temporal/claude');

  assert.equal(await agent.send('Haz algo'), 'started');
  await settle();
  assert.equal(await agent.send('Y además esto'), 'steered');
  assert.deepEqual(events, [
    { type: 'text', text: 'Voy' }, { type: 'message', text: 'Voy a ello.' },
    { type: 'activity', id: 't1', action: 'command', title: 'node --test', state: 'running' },
    { type: 'permission', id: 'p1', action: 'command', title: 'node --test', detail: 'Pruebas' },
  ]);
  agent.answer('p1', false);
  agent.answer('p1', true);
  const answers = peer.received.filter(message => message.type === 'control_response');
  assert.deepEqual(answers.map(message => message.response.response.behavior), ['deny'], 'Una respuesta por pregunta.');

  // El turno acaba sin haber leído el segundo mensaje: el cliente abre otro solo y para ARCONTE es el mismo.
  events.length = 0;
  peer.say(result());
  await settle();
  assert.deepEqual([events, agent.busy], [[], true]);
  peer.say(echo(users[1]!), result());
  await settle();
  assert.deepEqual([events, agent.busy], [[{ type: 'turn', status: 'completed' }], false]);
  assert.deepEqual([agent.model, agent.conversation], ['modelo-a-2026', 's1']);
  events.length = 0;
  await agent.close();
  assert.deepEqual(events, [], 'Cerrar a propósito no es un fallo.');
});

test('Claude Code: las herramientas de ARCONTE no preguntan; una ajena con nombre parecido, sí', async () => {
  const ask = (id: string, tool: string, input: Json = { page: 'inicio' }) => ({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input } });
  const peer = claude((message, self) => self.say(echo(message), ask('p1', 'mcp__arconte_lienzo__lienzo_edit'), ask('p2', 'mcp__arconte_lienzo_2__lienzo_edit'), ask('p3', 'mcp__otro__arconte_lienzo__x'),
    ask('p4', 'Grep', { pattern: 'clave', path: 'C:/otra' }), ask('p5', 'Grep', { pattern: 'clave' })));
  const { events, options: given } = options(peer, { mcp: [{ name: 'arconte_lienzo', command: 'C:/ArconteMcp.exe', args: [], env: { ARCONTE_MCP_PORT: '1', ARCONTE_MCP_TOKEN: 'x' }, check: async () => {} }] });
  const agent = await openLiveClaude(given);
  await agent.send('Cambia el diseño');
  await settle();
  assert.deepEqual(peer.received.filter(message => message.type === 'control_response').map(message => message.response),
    [{ subtype: 'success', request_id: 'p1', response: { behavior: 'allow', updatedInput: { page: 'inicio' } } }]);
  assert.deepEqual(events.map(event => event.type === 'permission' && [event.id, event.title]),
    [['p2', 'lienzo_edit'], ['p3', 'arconte_lienzo__x'], ['p4', 'clave (C:/otra)'], ['p5', 'clave']], 'La carpeta de una búsqueda se ve antes de permitirla.');
});

test('Claude Code: detener descarta lo que quedara sin leer', async () => {
  const users: Json[] = [];
  const peer = claude((message, self) => {
    users.push(message);
    if (users.length === 1) self.say(echo(message), { type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'x' } } });
  });
  const { events, options: given } = options(peer);
  const agent = await openLiveClaude(given);
  await agent.send('Uno');
  await agent.send('Dos');
  await settle();
  await agent.interrupt();
  peer.say({ type: 'control_cancel_request', request_id: 'p1' }, result({ subtype: 'error_during_execution', is_error: true }));
  await settle();
  assert.equal(events.some(event => event.type === 'turn'), false, 'Espera a que pare también el mensaje pendiente.');
  assert.equal(peer.received.filter(message => message.request?.subtype === 'interrupt').length, 2);
  peer.say(echo(users[1]!), result({ subtype: 'error_during_execution', is_error: true }));
  await settle();
  assert.deepEqual(events.slice(1), [{ type: 'permission-closed', id: 'p1' }, { type: 'turn', status: 'interrupted' }]);
  assert.equal(agent.busy, false);
});

test('Claude Code: la cuota agotada trae su hora, y un cierre inesperado se dice', async () => {
  const peer = claude((message, self) => self.say(echo(message),
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000 } },
    { type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: 'Límite' }] } },
    result({ is_error: true, result: "You've hit your limit" })));
  const { events, options: given } = options(peer);
  const agent = await openLiveClaude(given);
  await agent.send('Uno');
  await settle();
  assert.deepEqual(events, [{ type: 'turn', status: 'failed', reason: 'quota', message: "You've hit your limit", resetsAt: '2027-01-15T08:00:00.000Z' }]);
  peer.stderr.write('se cayó');
  await settle();
  peer.end(1);
  await settle();
  assert.deepEqual(events[1], { type: 'closed', message: 'se cayó' });
  await assert.rejects(agent.send('Dos'), { reason: 'client' });
});

/** Lo que cada cliente dice que gastó, en el orden en que lo cuenta. */
const spent = (events: readonly LiveAgentEvent[]) => events.flatMap((event): unknown[] => event.type === 'usage' ? [event.usage] : event.type === 'turn' ? ['turno'] : []);

test('Claude Code: cuenta lo gastado en cada turno antes de darlo por terminado, y no lo inventa', async () => {
  const usages: Json[] = [{ usage: { input_tokens: 4, cache_creation_input_tokens: 9565, cache_read_input_tokens: 9258, output_tokens: 254 } }, { usage: { input_tokens: 'x', output_tokens: -3 } }, {}];
  const { events, options: given } = options(claude((message, self) => self.say(echo(message), result(usages.shift()))));
  const agent = await openLiveClaude(given);
  for (const text of ['Uno', 'Dos', 'Tres']) { await agent.send(text); await settle(); }
  assert.deepEqual(spent(events), [{ input: 18_827, cached: 9258, output: 254 }, 'turno', 'turno', 'turno']);
});

/* ---------- Codex ---------- */

interface CodexScript { config?: Json; readiness?: string; thread?: Json; on?(message: Json, peer: Peer): boolean | void }

function codex({ config = {}, readiness = 'ready', thread = {}, on }: CodexScript = {}) {
  return new Peer((message, peer) => {
    if (!message.method || message.id === undefined || on?.(message, peer)) return;
    const disabled = new Set(peer.args.join('\n').match(/mcp_servers\.[\w-]+\.enabled=false/g)?.map(item => item.split('.')[1]!));
    const off = Object.fromEntries(['hooks', 'plugin_hooks', 'plugins', 'apps', 'browser_use', 'computer_use', 'in_app_browser', 'multi_agent', 'multi_agent_v2', 'skill_search'].map(name => [name, false]));
    const servers = Object.fromEntries(['navegador', 'notas'].map(name => [name, { command: 'x', enabled: !disabled.has(name) }]));
    const replies: Record<string, Json> = {
      initialize: { userAgent: 'arconte/0.163.0 (Windows)' },
      'config/read': { config: { web_search: 'disabled', model_provider: 'openai', chatgpt_base_url: 'https://chatgpt.com/backend-api/', project_doc_max_bytes: 0, history: { persistence: 'save-all' }, notify: [], features: { skip_host_skill_discovery: true, ...off }, mcp_servers: servers, ...config } },
      'account/read': { account: { type: 'chatgpt', email: 'a@example.invalid' } },
      'windowsSandbox/readiness': { status: readiness },
      'model/list': { data: [{ id: 'modelo-a', model: 'modelo-a', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] },
      'thread/start': { thread: { id: 'h1' }, model: 'modelo-a', cwd: root, approvalPolicy: readiness === 'ready' ? 'on-request' : 'untrusted', sandbox: { type: 'workspaceWrite', networkAccess: false }, ...thread },
      'turn/start': { turn: { id: 'v1' } }, 'turn/steer': { turnId: 'v1' }, 'turn/interrupt': {},
    };
    peer.say({ id: message.id, result: replies[message.method] ?? {} });
  });
}
const note = (method: string, params: Json = {}) => ({ method, params: { threadId: 'h1', ...params } });
const calls = (peer: Peer, method: string) => peer.received.filter(message => message.method === method);

test('Codex: con la sesión cerrada no trabaja y, si es la emparejada, dice dónde volver a conectarla', async () => {
  const closed = () => codex({ on: (message, peer) => { if (message.method === 'account/read') { peer.say({ id: message.id, result: { account: null } }); return true; } } });
  await assert.rejects(openLiveCodex(options([closed(), closed()]).options), { reason: 'account', message: /^Inicia sesión en Codex/ });
  await assert.rejects(openLiveCodex({ ...options([closed(), closed()]).options, home: root }), { reason: 'account', message: /«Emparejar Codex» en el menú «Más» del chat y pulsa «Volver a conectar»/ });
});

test('Codex: aísla las herramientas ajenas, trabaja en su copia y recibe mensajes a mitad de turno', async () => {
  const peers = [codex(), codex()];
  const { events, options: given } = options(peers);
  const agent = await openLiveCodex(given);
  assert.ok(peers[1]!.args.includes('mcp_servers.navegador.enabled=false') && peers[1]!.args.includes('mcp_servers.notas.enabled=false'));
  assert.ok(!peers[1]!.args.includes('features.prefer_mxc=true'), 'Con su aislamiento listo no se cambia por otro.');
  assert.deepEqual(peers.map(peer => peer.exitCode === null), [false, true], 'El primer arranque no se queda abierto.');
  assert.ok(peers[1]!.args.includes('sandbox_workspace_write.writable_roots=["C:/temporal/claude"]'));
  assert.ok(peers[1]!.args.includes('skills.include_instructions=false'), 'Llevaría en cada petición la lista de todas las skills del equipo, estén o no activas en ARCONTE.');
  const peer = peers[1]!;
  assert.deepEqual([calls(peer, 'thread/start')[0]!.params.sandbox, calls(peer, 'thread/start')[0]!.params.approvalPolicy], ['workspace-write', 'on-request']);

  assert.equal(await agent.send('Haz algo'), 'started');
  assert.equal(await agent.send('Y esto'), 'steered');
  assert.equal(calls(peer, 'turn/steer')[0]!.params.expectedTurnId, 'v1');
  peer.say(note('item/agentMessage/delta', { delta: 'Voy' }), note('item/completed', { item: { type: 'agentMessage', id: 'm', text: 'Voy.' } }),
    { method: 'item/agentMessage/delta', params: { threadId: 'otro', delta: 'ajeno' } },
    note('item/started', { item: { type: 'fileChange', id: 'f', changes: [{ path: `${root}\\src\\a.ts`, kind: { type: 'update' } }] } }),
    note('item/completed', { item: { type: 'commandExecution', id: 'c', command: 'node --test', status: 'failed' } }),
    { id: 7, ...note('item/commandExecution/requestApproval', { itemId: 'c', command: 'npm install', reason: 'Necesita red' }) },
    { id: 15, ...note('item/commandExecution/requestApproval', { itemId: 'c', command: 'curl ejemplo.com', networkApprovalContext: { host: 'ejemplo.com', protocol: 'https' } }) },
    { id: 8, ...note('item/fileChange/requestApproval', { itemId: 'f', grantRoot: 'C:/otra' }) },
    { id: 14, ...note('item/commandExecution/requestApproval', { itemId: 'c', command: 'ls', additionalPermissions: { fileSystem: { write: ['C:/'] } } }) },
    { id: 9, ...note('item/permissions/requestApproval') }, { id: 10, ...note('mcpServer/elicitation/request') }, { id: 11, ...note('item/tool/call') },
    // Fuera de su copia, la pregunta solo trae el identificador del cambio: los archivos se dijeron antes.
    note('item/started', { item: { type: 'fileChange', id: 'g', changes: [{ path: `${root}\\b.ts`, kind: { type: 'add' } }, { path: 'C:\\otra\\c.ts', kind: { type: 'add' } }] } }),
    { id: 12, ...note('item/fileChange/requestApproval', { itemId: 'g', grantRoot: null }) }, { id: 13, ...note('item/fileChange/requestApproval', { itemId: 'h', grantRoot: null }) });
  await settle();
  assert.deepEqual(events, [
    { type: 'text', text: 'Voy' }, { type: 'message', text: 'Voy.' },
    { type: 'activity', id: 'f', action: 'edit', title: 'src/a.ts', state: 'running' },
    { type: 'activity', id: 'c', action: 'command', title: 'node --test', state: 'failed' },
    { type: 'permission', id: '7', action: 'command', title: 'npm install', detail: 'Necesita red' },
    // Permite la red a esa orden: se enseña cuál es, y no se podrá guardar.
    { type: 'permission', id: '15', action: 'web', title: 'ejemplo.com', detail: 'curl ejemplo.com', network: true },
    { type: 'permission', id: '8', action: 'edit', title: 'C:/otra (src/a.ts)', detail: '' },
    { type: 'activity', id: 'g', action: 'edit', title: 'b.ts, C:/otra/c.ts', state: 'running' },
    { type: 'permission', id: '12', action: 'edit', title: 'b.ts, C:/otra/c.ts', detail: '' },
    { type: 'permission', id: '13', action: 'edit', title: 'Archivos fuera de su copia (h)', detail: '' },
  ]);
  agent.answer('7', true);
  for (const id of ['8', '12', '13', '15']) agent.answer(id, false);
  const replies = Object.fromEntries(peer.received.filter(message => !message.method).map(message => [message.id, message.result ?? message.error.code]));
  assert.deepEqual(replies, { 7: { decision: 'accept' }, 8: { decision: 'decline' }, 12: { decision: 'decline' }, 13: { decision: 'decline' }, 15: { decision: 'decline' }, 14: { decision: 'decline' }, 9: { permissions: {}, scope: 'turn' }, 10: { action: 'decline', content: null }, 11: -32601 });
  peer.say(note('turn/completed', { turn: { id: 'v1', status: 'completed' } }));
  await settle();
  assert.deepEqual([events.at(-1), agent.busy], [{ type: 'turn', status: 'completed' }, false]);
  await agent.close();
});

test('Codex: su copia no queda como carpeta de confianza, ni en la configuración de la persona ni en la sesión emparejada', async t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'Copias-'))), folder = join(base, 'Índice ÑU'), link = join(base, 'Enlace');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(folder);
  symlinkSync(folder, link, 'junction');
  const named = (path: string) => `${JSON.stringify(path)}={trust_level="untrusted"}`;
  for (const [cwd, home] of [[folder, ''], [link, root]] as const) {
    const peer = codex({ config: { mcp_servers: {} }, thread: { cwd } });
    await openLiveCodex({ ...options(peer, { cwd }).options, ...(home && { home }) });
    // Codex la busca por su ruta real y con las letras sin acento en minúscula; las versiones anteriores, tal cual.
    assert.ok(peer.args.includes(`projects={${named(cwd)},${named(join(base.toLowerCase(), 'Índice Ñu'))}}`), peer.args.join('\n'));
    assert.ok(!peer.args.includes('features.prefer_mxc=true'), 'Con su aislamiento listo no se cambia.');
  }
});

test('Codex: cuenta solo lo nuevo de su total, también en un hilo que ya traía gasto', async () => {
  const peers = [codex(), codex()], { events, options: given } = options(peers);
  const agent = await openLiveCodex(given), peer = peers[1]!;
  const tokens = (inputTokens: number, cachedInputTokens: number, outputTokens: number) => ({ inputTokens, cachedInputTokens, outputTokens, totalTokens: inputTokens + outputTokens });
  const usage = (total: Json, last: Json) => note('thread/tokenUsage/updated', { turnId: 'v1', tokenUsage: { total, last } });
  // Al retomar el hilo cuenta lo de antes, que ya se contó en su día.
  peer.say(usage(tokens(1000, 800, 50), tokens(400, 300, 20)));
  await agent.send('Uno');
  peer.say(usage(tokens(1000, 800, 50), tokens(400, 300, 20)), usage(tokens(1600, 1300, 90), tokens(600, 500, 40)), usage(tokens(2300, 1900, 100), tokens(700, 600, 10)),
    { method: 'thread/tokenUsage/updated', params: { threadId: 'otro', tokenUsage: { total: tokens(9, 9, 9), last: tokens(9, 9, 9) } } },
    // Tras compactar, su total puede bajar: vale lo de su última llamada.
    usage(tokens(300, 0, 5), tokens(300, 0, 5)), note('turn/completed', { turn: { id: 'v1', status: 'completed' } }));
  await settle();
  assert.deepEqual(spent(events), [{ input: 600, cached: 500, output: 40 }, { input: 700, cached: 600, output: 10 }, { input: 300, cached: 0, output: 5 }, 'turno']);
});

test('Codex: un mensaje que llega cuando el turno acaba de terminar abre otro', async () => {
  const peer = codex({ on(message, self) {
    if (message.method === 'config/read') { self.say({ id: message.id, result: { config: null } }); return true; }
    if (message.method !== 'turn/steer') return;
    self.say({ id: message.id, error: { code: -32600, message: 'no active turn to steer' } });
    return true;
  } });
  await assert.rejects(openLiveCodex(options(peer).options), { reason: 'client' }, 'Sin configuración verificable no se trabaja.');

  const late = codex({ config: { mcp_servers: {} }, on(message, self) {
    if (message.method !== 'turn/steer') return;
    self.say({ id: message.id, error: { code: -32600, message: 'no active turn to steer' } });
    return true;
  } });
  const agent = await openLiveCodex(options(late).options);
  await agent.send('Uno');
  assert.equal(await agent.send('Dos'), 'started');
  assert.equal(calls(late, 'turn/start').length, 2);
});

test('Codex: si no tiene configurado su aislamiento, trabaja con el que trae Windows', async () => {
  for (const [readiness, home] of [['notConfigured', ''], ['notConfigured', root], ['updateRequired', '']] as const) {
    const peers = [codex({ readiness }), codex()];
    await openLiveCodex({ ...options(peers).options, ...(home && { home }) });
    assert.deepEqual(peers.map(peer => peer.args.includes('features.prefer_mxc=true')), [false, true]);
    assert.ok(peers[1]!.args.includes('mcp_servers.notas.enabled=false'), 'En el mismo arranque que aparta las herramientas ajenas.');
    assert.deepEqual([calls(peers[0]!, 'thread/start').length, calls(peers[1]!, 'thread/start')[0]!.params.approvalPolicy], [0, 'on-request']);
  }
});

test('Codex: si no puede escribir en su copia, dice qué le falta', async () => {
  const peers: Peer[] = [];
  const reading = () => {
    const pair = [codex({ readiness: 'notConfigured' }), codex({ readiness: 'notConfigured', thread: { sandbox: { type: 'readOnly', networkAccess: false } } })];
    peers.push(...pair);
    return pair;
  };
  await assert.rejects(openLiveCodex(options(reading()).options), { reason: 'client', message: /^Codex solo puede leer.*Configúralo desde Codex o actualiza Windows 11/ });
  await assert.rejects(openLiveCodex({ ...options(reading()).options, home: root }), { reason: 'client', message: /^Con la cuenta emparejada, Codex necesita.*Windows 11/ });
  assert.deepEqual(peers.filter(peer => peer.exitCode === null).length, 0, 'Al fallar no queda ningún Codex abierto.');
});

test('Codex: sin ningún aislamiento pregunta todo, y si no confirma la copia no empieza', async () => {
  const bare = { config: { mcp_servers: {} }, readiness: 'notConfigured' }, peer = codex(bare);
  const { events, options: given } = options([codex(bare), peer]);
  const agent = await openLiveCodex(given);
  assert.equal(calls(peer, 'thread/start')[0]!.params.approvalPolicy, 'untrusted');
  await agent.send('Uno');
  peer.say({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, resetsAt: 1800000000 }, secondary: { usedPercent: 40, resetsAt: 1900000000 } } } },
    note('turn/completed', { turn: { id: 'v1', status: 'failed', error: { message: 'You hit your usage limit', codexErrorInfo: 'usageLimitExceeded' } } }));
  await settle();
  assert.deepEqual(events, [{ type: 'turn', status: 'failed', reason: 'quota', message: 'You hit your usage limit', resetsAt: '2027-01-15T08:00:00.000Z' }]);
  for (const thread of [{ cwd: 'C:/otra' }, { sandbox: { type: 'dangerFullAccess' } }, { sandbox: { type: 'workspaceWrite', networkAccess: true } }, { approvalPolicy: 'never' }]) {
    await assert.rejects(openLiveCodex(options(codex({ config: { mcp_servers: {} }, thread })).options), /solo en su copia/);
  }
});

/* ---------- ACP: Antigravity y OpenCode ---------- */

const choices = [{ optionId: 'si', name: 'Sí', kind: 'allow_once' }, { optionId: 'siempre', name: 'Siempre', kind: 'allow_always' }, { optionId: 'no', name: 'No', kind: 'reject_once' }];

function acp(onPrompt: (message: Json, peer: Peer) => void) {
  const config = (model = 'modelo-a', mode = 'default') => [
    { id: 'model', category: 'model', name: 'Modelo', type: 'select', currentValue: model, options: [{ value: 'modelo-a', name: 'A' }, { value: 'modelo-b', name: 'B' }] },
    { id: 'mode', name: 'Modo', type: 'select', currentValue: mode, options: [{ value: 'default', name: 'D' }, { value: 'accept-edits', name: 'E' }] },
  ];
  return new Peer((message, peer) => {
    const reply = (value: Json) => peer.say({ jsonrpc: '2.0', id: message.id, result: value });
    if (message.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
    else if (message.method === 'session/new' || message.method === 'session/resume') reply({ sessionId: 's1', configOptions: config() });
    else if (message.method === 'session/set_config_option') reply({ configOptions: message.params.configId === 'mode' ? config('modelo-b', message.params.value) : config(message.params.value) });
    else if (message.method === 'session/prompt') onPrompt(message, peer);
  });
}
const update = (value: Json) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: value } });
const words = (value: string) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });
const stop = (message: Json, stopReason: string) => ({ jsonrpc: '2.0', id: message.id, result: { stopReason } });

test('OpenCode: editar la copia no pregunta; los comandos y lo de fuera, sí', async () => {
  let prompt: Json = {};
  const peer = acp(message => { prompt = message; });
  const { events, options: given } = options(peer, { model: 'modelo-b' });
  const agent = await openLiveAcp('opencode', given);
  assert.equal(agent.model, 'modelo-b');
  assert.deepEqual(peer.args, ['acp']);
  const config = JSON.parse(peer.env.OPENCODE_CONFIG_CONTENT!);
  assert.deepEqual([config.permission['*'], config.permission.bash, config.permission.external_directory, config.permission.edit, config.share], ['ask', 'ask', 'ask', 'ask', 'disabled']);
  assert.equal(config.permission.skill, 'deny', 'Metería en cada conversación todas las skills del equipo, estén o no activas en ARCONTE.');
  assert.equal(peer.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1', 'Un opencode.json del proyecto arrancaría sus programas sin preguntar.');

  assert.equal(await agent.send('Haz algo'), 'started');
  await assert.rejects(agent.send('Y esto'), /a mitad de turno/);
  assert.match(prompt.params.prompt[0].text, /^Trabajas en equipo\.\n\nHaz algo$/);
  const ask = (id: number, toolCall: Json) => ({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 's1', options: choices, toolCall: { toolCallId: 't' + id, ...toolCall } } });
  peer.say(words('Vo'), words('y'), update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'edit', kind: 'edit', status: 'pending', locations: [{ path: `${root}/src/a.ts` }] }),
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }),
    ask(1, { kind: 'edit', locations: [{ path: `${root}/src/a.ts` }] }), ask(2, { kind: 'edit', locations: [{ path: 'C:/otra/b.ts' }] }),
    ask(3, { kind: 'execute', title: 'shell', rawInput: { command: 'node --test' } }), ask(4, { kind: 'edit', title: 'algo sin ruta' }),
    // Dentro de su copia, pero deciden qué programas se ejecutan después.
    ask(15, { kind: 'edit', locations: [{ path: `${root}\\.git\\config` }] }), ask(16, { kind: 'edit', locations: [{ path: `/${root}/.agents/mcp_config.json` }] }),
    ask(17, { kind: 'search', rawInput: { pattern: 'clave', path: 'C:/otra' } }), ask(18, { kind: 'search', rawInput: { pattern: 'clave', path: `${root}/src` } }));
  await settle();
  assert.deepEqual(events, [
    { type: 'text', text: 'Vo' }, { type: 'text', text: 'y' }, { type: 'message', text: 'Voy' },
    { type: 'activity', id: 't1', action: 'edit', title: 'src/a.ts', state: 'running' }, { type: 'activity', id: 't1', action: 'edit', title: 'src/a.ts', state: 'done' },
    { type: 'permission', id: '2', action: 'edit', title: 'C:/otra/b.ts', detail: '' },
    { type: 'permission', id: '3', action: 'command', title: 'node --test', detail: '' },
    { type: 'permission', id: '4', action: 'edit', title: 'algo sin ruta', detail: '' },
    { type: 'permission', id: '15', action: 'edit', title: '.git/config', detail: '' },
    { type: 'permission', id: '16', action: 'edit', title: '.agents/mcp_config.json', detail: '' },
    { type: 'permission', id: '17', action: 'search', title: 'clave (C:/otra)', detail: '' },
  ]);
  agent.answer('2', false);
  agent.answer('3', true);
  await settle();
  const answers = Object.fromEntries(peer.received.filter(message => message.result).map(message => [message.id, message.result.outcome.optionId]));
  assert.deepEqual(answers, { 1: 'si', 2: 'no', 3: 'si', 18: 'si' });

  // Negar algo termina el turno en OpenCode: ARCONTE le pide que siga sin ello, y para la sesión no pasó nada.
  events.length = 0;
  const before = prompt;
  peer.say(stop(prompt, 'cancelled'));
  await settle();
  assert.notEqual(prompt, before);
  assert.match(prompt.params.prompt[0].text, /^La persona no permitió «C:\/otra\/b\.ts»\. Continúa/);
  assert.deepEqual([events, agent.busy], [['4', '15', '16', '17'].map(id => ({ type: 'permission-closed', id })), true]);

  peer.say(ask(5, { kind: 'execute', title: 'shell', rawInput: { command: 'otra' } }));
  await settle();
  agent.answer('5', false);
  peer.say(ask(6, { kind: 'execute', title: 'shell', rawInput: { command: 'otra más' } }));
  await settle();
  events.length = 0;
  await agent.interrupt();
  assert.deepEqual(events, [{ type: 'permission-closed', id: '6' }]);
  peer.say(stop(prompt, 'cancelled'));
  await settle();
  assert.deepEqual([events.at(-1), agent.busy], [{ type: 'turn', status: 'interrupted' }, false]);
  await agent.send('Sigue');
  assert.equal(prompt.params.prompt[0].text, 'Sigue', 'Las instrucciones van una vez.');
});

const relay: NonNullable<LiveAgentOptions['mcp']>[number] = { name: 'arconte_live', command: 'C:/relevo.exe', args: [], env: { ARCONTE_MCP_PORT: '1', ARCONTE_MCP_TOKEN: 'de-prueba' }, check: async () => {} };
const permission = (id: number, toolCall: Json) => ({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 's1', options: choices, toolCall } });
const allowed = (peer: Peer) => peer.received.filter(message => message.result?.outcome).map(message => [message.id, message.result.outcome.optionId]);

test('Antigravity: las herramientas de ARCONTE no preguntan y las de otros servidores dicen qué harán', async () => {
  const peer = acp(() => {});
  const { events, options: given } = options(peer, { mcp: [relay] });
  const agent = await openLiveAcp('antigravity', given);
  await agent.send('Dibuja');
  const use = (id: string, ServerName: string, ToolName: string, Arguments: Json = {}) => ({ toolCallId: id, name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool ' + ToolName, rawInput: { Arguments, ServerName, ToolName } });
  const home = 'C:\\Users\\ana\\.gemini\\antigravity-cli\\';
  const reads = (id: string, path: string, status: string) => update({ sessionUpdate: 'tool_call', toolCallId: id, name: 'read_file', kind: 'read', status, title: 'File ' + path, locations: [{ path }], rawInput: { Path: path } });
  peer.say(reads('m', home + 'mcp\\arconte_live\\lienzo_edit.json', 'completed'), reads('i', home + 'mcp\\arconte_live\\instructions.md', 'failed'),
    reads('j', '/C:/Users/ana/.gemini/antigravity-cli/brain/0a-1b/.system_generated/steps/12/media_0.jpg', 'completed'), reads('k', home + 'settings.json', 'completed'),
    // La carpeta interna no sirve para esconder una lectura.
    reads('l', home + 'mcp\\..\\..\\..\\clave.txt', 'completed'),
    update({ sessionUpdate: 'tool_call', status: 'in_progress', ...use('t1', 'arconte_live', 'lienzo_edit', { text: 'Hola' }) }), permission(1, use('t1', 'arconte_live', 'lienzo_edit', { text: 'Hola' })),
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }),
    update({ sessionUpdate: 'tool_call', status: 'in_progress', ...use('t2', 'ajeno', 'lienzo_edit') }), permission(2, use('t2', 'ajeno', 'lienzo_edit', { texto: 'hola', veces: 2 })),
    // Una orden no se cuela por llevar el nombre del servidor de ARCONTE.
    permission(3, { toolCallId: 't3', name: 'run_command', kind: 'execute', title: 'borrar todo', rawInput: { CommandLine: 'borrar todo', ServerName: 'arconte_live', ToolName: 'lienzo_read' } }));
  await settle();
  assert.deepEqual(events, [
    { type: 'activity', id: 'k', action: 'read', title: 'C:/Users/ana/.gemini/antigravity-cli/settings.json', state: 'done' },
    { type: 'activity', id: 'l', action: 'read', title: 'C:/Users/ana/.gemini/antigravity-cli/mcp/../../../clave.txt', state: 'done' },
    { type: 'activity', id: 't1', action: 'tool', title: 'lienzo_edit', state: 'running' }, { type: 'activity', id: 't1', action: 'tool', title: 'lienzo_edit', state: 'done' },
    { type: 'activity', id: 't2', action: 'tool', title: 'ajeno · lienzo_edit', state: 'running' },
    { type: 'permission', id: '2', action: 'tool', title: 'ajeno · lienzo_edit {"texto":"hola","veces":2}', detail: '' },
    { type: 'permission', id: '3', action: 'command', title: 'borrar todo', detail: '' },
  ]);
  assert.deepEqual(allowed(peer), [[1, 'si']]);
});

test('OpenCode: el programa con el que usa las herramientas se lee por lo que hace y se pregunta entero', async () => {
  const peer = acp(() => {});
  const { events, options: given } = options(peer, { mcp: [relay] });
  const agent = await openLiveAcp('opencode', given);
  assert.equal(JSON.parse(peer.env.OPENCODE_CONFIG_CONTENT!).permission['arconte_live*'], 'allow');
  await agent.send('Dibuja');
  const run = (id: string, code: string | null, status: string, toolCalls?: Json[], error?: boolean) => update({
    sessionUpdate: code === null ? 'tool_call' : 'tool_call_update', toolCallId: id, ...(code === null && { name: 'execute', title: 'execute', kind: 'other' }), status,
    rawInput: code ? { code } : code === null ? {} : null, ...(toolCalls && { rawOutput: { output: '', metadata: { toolCalls, ...(error && { error }) } } }),
  });
  const program = (id: string, code: string, toolCalls: Json[], error?: boolean) => [run(id, null, 'pending'), run(id, code, 'in_progress'), run(id, '', 'completed', toolCalls, error)];
  const foreign = '// Solo mira.\nconst t = tools;\nreturn await t.ajeno.marca({ texto: "' + 'x'.repeat(300) + '" })';
  peer.say(...program('a', 'return await search({ query: "lienzo" })', [{ tool: 'search', status: 'completed' }]),
    ...program('b', 'await tools.arconte_live.lienzo_read();\nawait tools["arconte_live"]["lienzo_edit"]({});\nreturn tools.arconte_live.lienzo_look()', [
      { tool: 'arconte_live.lienzo_read' }, { tool: 'arconte_live.lienzo_edit' }, { tool: 'arconte_live.lienzo_look' }]),
    ...program('c', 'return 2 + 2', []),
    run('d', null, 'pending'), run('d', foreign, 'in_progress'), permission(4, { toolCallId: 'd', name: 'execute', title: 'execute', kind: 'other', rawInput: { code: foreign } }));
  await settle();
  agent.answer('4', false);
  peer.say(run('d', '', 'completed', [{ tool: 'ajeno.marca', status: 'error' }], true));
  await settle();
  assert.deepEqual(events.filter(event => event.type === 'activity').map(({ id, title, state }) => [id, title.slice(0, 40), state]), [
    ['b', 'lienzo_edit', 'running'], ['b', 'lienzo_edit', 'done'], ['c', 'return 2 + 2', 'running'], ['c', 'return 2 + 2', 'done'],
    ['d', '// Solo mira. const t = tools; return aw', 'running'], ['d', 'ajeno · marca', 'failed'],
  ]);
  assert.deepEqual(events.filter(event => event.type === 'permission'), [{ type: 'permission', id: '4', action: 'tool', title: foreign, detail: '' }], 'Con sus líneas y hasta el final.');
  assert.deepEqual(allowed(peer), [[4, 'no']]);
});

test('una edición se juzga por el archivo al que lleva y no por cómo se escribe su nombre', async t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'arconte-alias-'))), copy = join(base, 'copia'), other = join(base, 'de la persona');
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const folder of [join(copy, '.git'), join(copy, 'src'), join(copy, 'node_modules'), other]) mkdirSync(folder, { recursive: true });
  symlinkSync(other, join(copy, 'node_modules/paquete'), 'junction');
  const peer = acp(() => {});
  const { events, options: given } = options(peer, { cwd: copy });
  const agent = await openLiveAcp('opencode', given);
  await agent.send('Haz algo');
  const edit = (id: number, ...paths: string[]) => permission(id, { toolCallId: 't' + id, name: 'patch', kind: 'edit', title: 'patch', locations: paths.map(path => ({ path: join(copy, path) })) });
  // Con nombres cortos, `GIT~1` es `.git`. Un disco puede no tenerlos.
  const short = existsSync(join(copy, 'GIT~1'));
  peer.say(edit(1, 'src/a.ts', 'src/nueva/b.ts'), edit(2, 'node_modules/paquete/index.js'), edit(3, '.git./config'), edit(4, 'src/a.json::$DATA'), edit(5, 'src/a.ts', '.git/hooks/pre-commit'),
    ...(short ? [edit(6, 'GIT~1/config'), edit(7, 'GIT~1/hooks/nuevo')] : []));
  await settle();
  assert.deepEqual(events.map(event => event.type === 'permission' && event.title), [
    other.replaceAll('\\', '/') + '/index.js', '.git./config', 'src/a.json::$DATA', 'src/a.ts, .git/hooks/pre-commit', ...(short ? ['.git/config', '.git/hooks/nuevo'] : []),
  ], 'Se pregunta con el nombre que tiene en el disco.');
  assert.deepEqual(allowed(peer), [[1, 'si']]);
  await agent.close();
});

test('OpenCode: lo mismo se pregunta una vez aunque el cliente lo consulte dos, y un programa dice qué archivo toca', async () => {
  const peer = acp(() => {});
  const { events, options: given } = options(peer);
  const agent = await openLiveAcp('opencode', given);
  await agent.send('Haz algo');
  const write = (id: number, call: string, path: string) => permission(id, { toolCallId: call, name: 'write', kind: 'edit', title: path, locations: [{ path }], rawInput: { path, content: 'x' } });
  // Fuera de la copia consulta primero por la carpeta y después por el archivo.
  peer.say(write(1, 'a', 'C:/otra/b.ts'));
  await settle();
  agent.answer('1', true);
  peer.say(write(2, 'a', 'C:/otra/b.ts'), write(3, 'b', 'C:/otra/b.ts'));
  await settle();
  const code = 'for (const name of await list()) await tools.write({ path: name, content: "x" })';
  const touch = (id: number, path: string) => permission(id, { toolCallId: 'c', name: 'execute', kind: 'other', title: 'execute', locations: [{ path }], rawInput: { code } });
  peer.say(touch(4, `${root}/src/a.ts`), touch(5, 'C:/otra/c.ts'), touch(6, `${root}/.git/config`));
  await settle();
  assert.deepEqual(events, [
    { type: 'permission', id: '1', action: 'edit', title: 'C:/otra/b.ts', detail: '' }, { type: 'permission', id: '3', action: 'edit', title: 'C:/otra/b.ts', detail: '' },
    { type: 'permission', id: '5', action: 'edit', title: 'C:/otra/c.ts\n' + code, detail: '' }, { type: 'permission', id: '6', action: 'edit', title: '.git/config\n' + code, detail: '' },
  ]);
  assert.deepEqual(allowed(peer), [[1, 'si'], [2, 'si'], [4, 'si']]);
  await agent.close();
});

test('Antigravity: reconoce la cuota agotada aunque llegue como una respuesta', async () => {
  const answers = ['⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h4m27s.',
    'Añadí el aviso «quota reached» a la pantalla.\nCuando la quota reached aparece, el botón se apaga.'];
  const peer = acp((message, self) => self.say(words('\n' + answers.shift() + '\n'), stop(message, 'end_turn')));
  const { events, options: given } = options(peer);
  const agent = await openLiveAcp('antigravity', given);
  assert.equal(peer.received.find(message => message.params?.configId === 'mode')!.params.value, 'accept-edits');
  await agent.send('Uno');
  await settle();
  const failed = events.at(-1);
  assert.ok(failed?.type === 'turn' && failed.status === 'failed' && failed.reason === 'quota');
  const wait = Date.parse(failed.resetsAt!) - Date.now();
  assert.ok(Math.abs(wait - 14_667_000) < 5000, String(wait));
  assert.equal(events.some(event => event.type === 'message'), false, 'El aviso no se toma como trabajo.');
  await agent.send('Dos');
  await settle();
  assert.deepEqual(events.at(-1), { type: 'turn', status: 'completed' });
});

test('OpenCode y Antigravity: cuentan lo gastado aunque uno sume aparte lo que pensó y el otro lo incluya en su salida', async () => {
  for (const [provider, usage, told] of [
    ['opencode', { inputTokens: 81_454, outputTokens: 231, thoughtTokens: 38, cachedReadTokens: 152_292, totalTokens: 234_015 }, { input: 233_746, cached: 152_292, output: 269 }],
    ['antigravity', { inputTokens: 36_353, outputTokens: 768, thoughtTokens: 551, cachedReadTokens: 82_442, cachedWriteTokens: 0, totalTokens: 119_563 }, { input: 118_795, cached: 82_442, output: 768 }],
    ['antigravity', undefined, null], ['opencode', { inputTokens: 'muchos', totalTokens: null }, null],
  ] as const) {
    const { events, options: given } = options(acp((message, self) => self.say({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn', usage } })));
    await (await openLiveAcp(provider, given)).send('Uno');
    await settle();
    assert.deepEqual(spent(events), told ? [told, 'turno'] : ['turno'], provider);
  }
});

test('OpenCode: un error del modelo pausa con su motivo, y al retomar no repite las instrucciones', async () => {
  let prompt: Json = {};
  const peer = acp((message, self) => { prompt = message; self.say(words('A med'), { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error', data: { message: 'Rate limit exceeded' } } }); });
  const { events, options: given } = options(peer, { resume: 's1' });
  const agent = await openLiveAcp('opencode', given);
  assert.equal(peer.received.some(message => message.method === 'session/new'), false);
  await agent.send('Uno');
  await settle();
  assert.equal(prompt.params.prompt[0].text, 'Uno');
  assert.deepEqual(events, [{ type: 'text', text: 'A med' }, { type: 'message', text: 'A med' },
    { type: 'turn', status: 'failed', reason: 'quota', message: 'Internal error Rate limit exceeded' }]);
  // Así lo dice Google. «Reintentar» abre otro programa, así que cada fallo llega a un cliente nuevo.
  const google = options(acp((message, self) => self.say({ jsonrpc: '2.0', id: message.id, error: { code: 8, message: 'RESOURCE_EXHAUSTED: try again later' } })));
  await (await openLiveAcp('antigravity', google.options)).send('Dos');
  await settle();
  assert.deepEqual(google.events.at(-1), { type: 'turn', status: 'failed', reason: 'quota', message: 'RESOURCE_EXHAUSTED: try again later' });
  await agent.close();
});
