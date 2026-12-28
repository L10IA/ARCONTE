import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import {
  hashAntigravityExecutable,
  prepareAntigravityText,
  type AntigravityTextRequest,
} from '../../packages/agents/src/antigravity-text-turn.ts';
import { AntigravityTextStream } from '../../packages/agents/src/antigravity-text-stream.ts';
import { ProjectDispatchBroker } from '../../packages/core/src/project-dispatch-broker.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

const model = 'gemini-4-neon-high';
const text = 'Archivo de ejemplo\n3 + 8 + 10. ¿Cuánto suman?';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const id = 'demo-1';
const agent = 'arconte-demo';
const frame = (event: unknown) => Buffer.from(JSON.stringify(event) + '\n');
const hello = (cwd: string, name: string, override = {}) => frame({
  event: 'init', conversation_id: id,
  init: { cwd, tools: [], permission_mode: 'strict', model, agent: name, ...override },
});
const step = (step_type: string, extra = {}) => frame({
  event: 'step_update', step_update: { state: 'DONE', step_type, conversation_id: id, ...extra },
});
const result = (extra = {}) => frame({ event: 'result', result: {
  conversation_id: id, status: 'SUCCESS', response: 'TOTAL=21', num_turns: 1, ...extra,
} });
const success = Buffer.concat([step('user_input'), step('agent_response'), result()]);

// The path is a plain fixture, never a real client. Mock the spawn boundary, not the guards.
function fixture(t: TestContext, options: {
  init?: object; noInit?: boolean; login?: boolean; stderrText?: string; hang?: boolean; answer?: Buffer; model?: string;
} = {}) {
  const selectedModel = options.model ?? model;
  const root = mkdtempSync(join(tmpdir(), 'arconte-test-'));
  const exe = join(root, 'agy.exe');
  writeFileSync(exe, 'dummy');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = { sent: '', launches: 0, decisions: 0, revoked: false, work: '', home: '', closed: false };
  const controller = new AbortController();
  const request: AntigravityTextRequest = {
    model: selectedModel, text, projectId: 'one', projectRoot: root,
    executablePath: exe, executableSha256: digest('dummy'), signal: controller.signal,
    verifySource() { assert.equal(readFileSync(exe, 'utf8'), 'dummy'); },
    async authorize(input) {
      assert.equal(input.agentId, 'antigravity');
      assert.equal(input.operation, 'team-step');
      assert.equal(input.bundle?.bytes, Buffer.byteLength(text));
      assert.equal(input.bundle?.sha256, digest(text));
      assert.equal(input.model, selectedModel);
      assert.equal(input.account, null);
      assert.equal(input.projectRoot, root);
      assert.equal(state.sent, '');
      state.decisions++;
      return () => { if (state.revoked) throw new Error('revocado'); };
    },
  };
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  Object.defineProperty(stdin, 'bytesWritten', { get: () => Buffer.byteLength(state.sent) });
  const close = (code: number | null) => {
    if (!state.closed) { state.closed = true; child.emit('close', code); }
  };
  const child = Object.assign(new EventEmitter(), {
    stdin, stdout, stderr, exitCode: null, signalCode: null,
    kill() { close(null); return true; },
  });
  stdin.on('data', part => { state.sent += part; });
  stdin.on('end', () => {
    if (options.hang) return;
    stdout.write(options.answer ?? success);
    close(0);
  });
  t.mock.method(childProcess, 'spawn', (path: string, args: string[], config: { env: NodeJS.ProcessEnv; cwd: string; shell: boolean }) => {
    state.launches++;
    assert.equal(path, exe);
    assert.equal(config.shell, false);
    state.work = config.cwd;
    state.home = config.env.HOME!;
    assert.notEqual(state.home, process.env.HOME);
    assert.notEqual(state.work, root);
    assert.equal(args.some(arg => arg.includes(text) || arg.includes(root)), false);
    assert.ok(args.includes('--sandbox'));
    assert.ok(args.includes('--disable-slash-commands'));
    for (const key of ['CODEX_HOME', 'ANTIGRAVITY_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'HTTP_PROXY', 'NODE_OPTIONS']) {
      assert.equal(config.env[key], undefined);
    }
    const name = args[args.indexOf('--agent') + 1]!;
    const definition = readFileSync(join(state.home, '.gemini', 'config', 'agents', name + '.md'), 'utf8');
    for (const flag of ['tools: []', 'excludeDefaultComponents: true', 'inheritMcp: false', 'inheritCustomizations: false']) {
      assert.ok(definition.includes(flag));
    }
    const policy = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8'));
    assert.equal(policy.permissions.deny.length, 6);
    assert.deepEqual(policy.permissions.allow, []);
    queueMicrotask(() => {
      if (options.login) stderr.write('Authentication required: https://example.invalid/secret');
      else if (options.stderrText) stderr.write(options.stderrText);
      if (options.login) return;
      if (options.noInit) close(0);
      else stdout.write(hello(state.work, name, { model: selectedModel, ...options.init }));
    });
    return child;
  });
  return { state, request, controller };
}

test('Antigravity · una ficha aprobada, un mensaje y retirada del perfil', async t => {
  const { state, request } = fixture(t);
  const turn = await prepareAntigravityText(request);
  assert.equal(turn.ready, true);
  assert.equal(state.sent, '');
  assert.equal(await turn.run(), 'TOTAL=21');
  await assert.rejects(turn.run());
  await turn.dispose();
  assert.equal(state.decisions, 1);
  assert.equal(state.launches, 1);
  assert.equal(state.sent, JSON.stringify({ event: 'user', message: { content: text } }) + '\n');
  assert.equal(existsSync(state.home), false);
  assert.equal(existsSync(state.work), false);
});
test('Antigravity · admite catálogo nativo en modo estricto con Gemini Helium, telemetría de tokens y aviso benigno en stderr', async t => {
  const usageAnswer = Buffer.concat([
    step('user_input'),
    step('agent_response', { text_delta: 'TOTAL=21' }),
    result({ usage: { input_tokens: 42, output_tokens: 9, cache_read_tokens: 10, total_tokens: 51 } }),
  ]);
  const { state, request } = fixture(t, {
    model: 'gemini-helium-high',
    init: { tools: Array(60).fill('read_file') },
    stderrText: 'Fetching available models...\n',
    answer: usageAnswer,
  });
  const hashed = await hashAntigravityExecutable(request.executablePath, request.signal);
  assert.equal(hashed.sha256, request.executableSha256);
  const turn = await prepareAntigravityText(request);
  assert.equal(turn.ready, true);
  assert.equal(turn.conversationId, id);
  assert.equal(await turn.run(), 'TOTAL=21');
  assert.deepEqual(turn.tokenUsage, {
    inputTokens: 42,
    outputTokens: 9,
    cachedInputTokens: 10,
    totalTokens: 51,
    usageKey: 'demo-1:1',
  });
  assert.equal(existsSync(state.home), false);
  assert.equal(existsSync(state.work), false);
});
for (const [description, init] of Object.entries({
  'herramienta MCP con doble guion': { tools: ['read_file', 'mcp__external__leak'] },
  'herramienta MCP con dos puntos': { tools: ['mcp:external:leak'] },
  missing: { tools: null },
  'nombre de herramienta inválido': { tools: ['bad tool!'] },
  model: { model: 'other' },
  'permisos predeterminados': { permission_mode: 'request-review' },
  agent: { agent: 'other' },
  permissions: { permission_mode: 'always-proceed' },
  cwd: { cwd: '.' },
})) {
  test('Antigravity · bloquea init ' + description + ' antes del permiso y del envío', async t => {
    const { state, request } = fixture(t, { init });
    const hasMcpLeak = 'tools' in init && Array.isArray(init.tools) && init.tools.some((x: string) => x.startsWith('mcp'));
    await assert.rejects(prepareAntigravityText(request), { code: hasMcpLeak ? 'AGY_TOOLS' : 'AGY_INIT' });
    assert.equal(state.sent, '');
    assert.equal(state.decisions, 0);
    assert.equal(existsSync(state.home), false);
  });
}
test('Antigravity · aborta de inmediato ante cuota agotada o intento de herramienta denegado en stderr', async t => {
  const quota = fixture(t, { stderrText: 'RESOURCE_EXHAUSTED: quota reached for account secret@example.invalid' });
  await assert.rejects(
    prepareAntigravityText(quota.request),
    (error: any) => error.code === 'AGY_QUOTA' && !String(error).includes('secret@example.invalid'),
  );
  assert.equal(quota.state.sent, '');

  const toolAttempt = fixture(t, { stderrText: 'Tool read_file denied in headless mode; add to permissions.allow' });
  await assert.rejects(prepareAntigravityText(toolAttempt.request), { code: 'AGY_TOOLS' });
  assert.equal(toolAttempt.state.sent, '');
});
// Secuencia capturada de agy 1.6.1 con la cuota agotada: un paso error_message precede al resultado.
const rejectedByProvider = (error: string) => Buffer.concat([step('user_input'), step('error_message'),
  result({ status: 'ERROR', response: '', error, finished_reason: 'error' })]);
test('Antigravity · identifica cuota y sesión aunque el cliente anuncie antes un paso de error', async t => {
  for (const [error, code] of [
    ['Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h5m20s.', 'AGY_QUOTA'],
    ['Authentication required: https://example.invalid/secret', 'AGY_LOGIN'],
    ['Fallo interno secret', 'AGY_EVENT'],
  ] as const) {
    const { state, request } = fixture(t, { answer: rejectedByProvider(error) });
    const turn = await prepareAntigravityText(request);
    await assert.rejects(turn.run(), (e: any) => e.code === code && !/secret|upgrade/.test(String(e)));
    assert.equal(existsSync(state.home), false);
    t.mock.restoreAll();
  }
});
test('Antigravity · un paso de error no puede terminar en una respuesta aceptada', async t => {
  const { request } = fixture(t, { answer: Buffer.concat([
    step('user_input'), step('error_message'), step('agent_response'), result()]) });
  const turn = await prepareAntigravityText(request);
  await assert.rejects(turn.run(), { code: 'AGY_EVENT' });
});
test('Antigravity · no acepta clientes sin inventario inicial', async t => {
  const { state, request } = fixture(t, { noInit: true });
  await assert.rejects(prepareAntigravityText(request), { code: 'AGY_INIT' });
  assert.equal(state.sent, '');
});
test('Antigravity · no divulga diagnósticos de inicio de sesión', async t => {
  const { state, request } = fixture(t, { login: true });
  await assert.rejects(prepareAntigravityText(request), (error: any) => error.code === 'AGY_LOGIN' && !String(error).includes('secret'));
  assert.equal(state.sent, '');
});
test('Antigravity · un binario distinto o un orquestador no se inician', async t => {
  const { state, request } = fixture(t);
  await assert.rejects(prepareAntigravityText({ ...request, executableSha256: digest('unknown') }));
  await assert.rejects(prepareAntigravityText({ ...request, model: 'gemini-4-orchestrator' }));
  assert.equal(state.launches, 0);
});
test('Antigravity · la denegación no llega al stdin', async t => {
  const { state, request } = fixture(t);
  await assert.rejects(prepareAntigravityText({ ...request, authorize: async () => null }), { code: 'AGY_PERMISSION' });
  assert.equal(state.sent, '');
  assert.equal(state.closed, true);
});
test('Antigravity · nunca difiere la validación hasta después de escribir', async t => {
  const { state, request } = fixture(t);
  await assert.rejects(prepareAntigravityText({ ...request, verifySource: async () => {} }), { code: 'AGY_PERMISSION' });
  assert.equal(state.launches, 0);
  await assert.rejects(prepareAntigravityText({ ...request, authorize: async () => async () => {} }), { code: 'AGY_PERMISSION' });
  assert.equal(state.sent, '');
});
test('Antigravity · la decisión real del intermediario se limita a un solo envío de la ficha', async t => {
  const { state, request } = fixture(t);
  const data = mkdtempSync(join(tmpdir(), 'arconte-dispatch-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const policy = new PolicyBrokerService(data);
  let asks = 0;
  const broker = new ProjectDispatchBroker(policy, async (scope, account) => {
    asks++;
    assert.equal(account, null);
    assert.equal(scope.agentId, 'antigravity');
    assert.equal(scope.model, model);
    assert.equal(scope.bundle?.sha256, digest(text));
    assert.equal(scope.bundle?.bytes, Buffer.byteLength(text));
    assert.equal(scope.targetPath, null);
    assert.equal(state.sent, '');
    return 'allow-once';
  });
  const turn = await prepareAntigravityText({ ...request, authorize: async req => {
    await assert.rejects(broker.authorize({ ...req }), /fuera del alcance/);
    const permit = await broker.authorize(req);
    await assert.rejects(broker.authorize(req), /fuera del alcance/);
    return permit;
  } });
  assert.equal(state.sent, '');
  assert.equal(await turn.run(), 'TOTAL=21');
  assert.equal(asks, 1);
  assert.deepEqual((await policy.getSnapshot()).grants, []);
});
for (const path of ['.agents/skills', '.gemini/skills', '.gemini/antigravity/skills',
  '.gemini/antigravity-cli/skills', '.gemini/settings.json', '.gemini/config/mcp_config.json',
  '.gemini/config/config.json', '.gemini/antigravity-cli/settings.json', '.gemini/antigravity-cli/hooks.json']) {
  test('Antigravity · bloquea la incorporación de ' + path, async t => {
    const { state, request } = fixture(t);
    const turn = await prepareAntigravityText(request);
    const local = join(state.home, path);
    if (path.endsWith('.json')) writeFileSync(local, '{"external":true}');
    else mkdirSync(local, { recursive: true });
    await assert.rejects(turn.run());
    assert.equal(state.sent, '');
    assert.equal(existsSync(state.home), false);
  });
}
for (const reason of ['revocation','workspace','settings','abort']) {
  test('Antigravity · no escribe si ocurre ' + reason + ' después de preparar', async t => {
    const { state, request, controller } = fixture(t);
    const turn = await prepareAntigravityText(request);
    if (reason === 'revocation') state.revoked = true;
    if (reason === 'workspace') writeFileSync(join(state.work, 'AGENTS.md'), 'unexpected');
    if (reason === 'settings') writeFileSync(join(state.home, '.gemini', 'config', 'hooks.json'), '{}');
    if (reason === 'abort') controller.abort();
    await assert.rejects(turn.run());
    await turn.dispose();
    assert.equal(state.sent, '');
    assert.equal(existsSync(state.work), false);
  });
}
test('Antigravity · permite solo el registro temporal sin recursos de proyecto', async t => {
  const { state, request } = fixture(t);
  const turn = await prepareAntigravityText(request);
  const projects = join(state.home, '.gemini', 'config', 'projects');
  mkdirSync(projects);
  writeFileSync(join(projects, 'p-1.json'), JSON.stringify({ name: 'Prueba', id: 'p-1', projectResources: {} }));
  assert.equal(await turn.run(), 'TOTAL=21');
});
test('Antigravity · no permite incorporar recursos de otro proyecto tras preparar', async t => {
  const { state, request } = fixture(t);
  const turn = await prepareAntigravityText(request);
  const projects = join(state.home, '.gemini', 'config', 'projects');
  mkdirSync(projects);
  writeFileSync(join(projects, 'p-1.json'), JSON.stringify({ name: 'Prueba', id: 'p-1', projectResources: { other: {} } }));
  await assert.rejects(turn.run(), { code: 'AGY_PROFILE' });
  assert.equal(state.sent, '');
  assert.equal(existsSync(state.home), false);
});
test('Antigravity · rechaza una regla Git añadida a la raíz temporal', async t => {
  const { state, request } = fixture(t);
  const turn = await prepareAntigravityText(request);
  writeFileSync(join(state.work, '.git', 'config'), '');
  await assert.rejects(turn.run(), { code: 'AGY_PROFILE' });
  assert.equal(state.sent, '');
});
test('Antigravity · limpia al cancelar un turno preparado que no se llegó a usar', async t => {
  const { state, request, controller } = fixture(t);
  const turn = await prepareAntigravityText(request);
  controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(turn.ready, false);
  assert.equal(state.closed, true);
  assert.equal(state.sent, '');
  assert.equal(existsSync(state.home), false);
  await turn.dispose();
});
test('Antigravity · cancela el proceso si se revoca durante el turno', async t => {
  const { state, request } = fixture(t, { hang: true });
  const turn = await prepareAntigravityText(request);
  const reply = turn.run();
  state.revoked = true;
  await assert.rejects(reply, { code: 'AGY_PERMISSION' });
  assert.equal(state.closed, true);
});
test('Antigravity · rechaza respuestas cruzadas, segundos turnos, herramientas y salida adicional', () => {
  const cwd = process.cwd();
  for (const data of [step('tool'), step('agent_response', { tool_info: {} }), step('subagent'),
    step('user_input', { conversation_id: 'other' }), result({ num_turns: 2 }), result({ model: 'other' }), result({ error: 'failed' }),
    frame({ ...JSON.parse(result().toString()), conversation_id: 'other' }),
    Buffer.concat([result(), result()]), Buffer.concat([result(), Buffer.from('ignored')]), Buffer.from('not json\n')]) {
    const parser = new AntigravityTextStream({ cwd, agent, model });
    const header = hello(cwd, agent);
    parser.push(header.subarray(0, 3));
    assert.equal(parser.ready, false);
    parser.push(header.subarray(3));
    parser.submit(text);
    parser.push(step('user_input'));
    parser.push(step('agent_response'));
    assert.throws(() => { parser.push(data); parser.finish(); });
  }
});
