import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';
import { runCodexAppServer } from '../../packages/agents/src/codex-app-server.ts';
import { markForgeGuestOutput, openForgeAgentBroker, type ForgeAgentSession } from '../../packages/agents/src/forge-agent-broker.ts';
import { codexForgeOverrides, type ForgeMcpLaunch } from '../../packages/agents/src/forge-agent-launch.ts';
import { forgeAgentTurnBudgetMs } from '../../packages/contracts/src/forge.ts';
import {
  FORGE_VM_CLEANUP_DEADLINE_MS,
  FORGE_VM_OUTPUT_DEADLINE_MS,
  FORGE_VM_TOTAL_DEADLINE_MS,
} from '../../packages/core/src/forge-virtualbox.ts';

// Doble en Node del relevo nativo; mcp-relay.test.ts comprueba que los dos se comportan igual.
const relay = fileURLToPath(new URL('./mcp-relay-node.mjs', import.meta.url));
async function withMcp(
  invoke: (session: ForgeAgentSession, text: string, signal: AbortSignal) => Promise<string>,
  run: (context: {
    broker: Awaited<ReturnType<typeof openForgeAgentBroker>>;
    send(method: string, params?: object): Promise<any>;
    revoke(): void;
  }) => Promise<void>,
) {
  let activation = 'A';
  const broker = await openForgeAgentBroker({ projectId: 'project-1', provider: 'codex', text: '123456789',
    list: async () => activation, invoke, signal: new AbortController().signal });
  const child = spawn(process.execPath, [relay], { stdio: 'pipe', env: { ...process.env, ...broker.env }, windowsHide: true });
  const closed = once(child, 'exit');
  const pending = new Map<number, (value: any) => void>();
  let id = 0;
  createInterface({ input: child.stdout }).on('line', line => {
    const value = JSON.parse(line);
    pending.get(value.id)?.(value);
    pending.delete(value.id);
  });
  const send = (method: string, params?: object) => new Promise<any>(resolve => {
    pending.set(++id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const hello = await send('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(hello.result.serverInfo.name, 'arconte-forja');
    await run({ broker, send, revoke: () => { activation = 'B'; } });
  } finally {
    child.stdin.end();
    await closed;
    await broker.close();
  }
}

test('MCP stdio liga el texto, proyecto, identidad, activación y una sola llamada al permiso', { timeout: 15_000 }, async () => {
  const observed: ForgeAgentSession[] = [];
  await withMcp(async (session, text) => {
    observed.push(session);
    assert.equal(text, '123456789');
    return 'CBF43926';
  }, async ({ broker, send, revoke }) => {
    const tools = await send('tools/list');
    assert.deepEqual(tools.result.tools.map((tool: { name: string }) => tool.name), ['crc32']);
    const invoke = async (args: object) => (await send('tools/call', { name: 'crc32', arguments: args })).result;
    const args = { text: '123456789' };
    assert.equal((await invoke(args)).isError, true);
    broker.permit();
    assert.equal((await invoke({ text: 'changed' })).isError, true);
    assert.equal((await invoke({ ...args, provider: 'antigravity' })).isError, true);
    assert.equal((await invoke(args)).content[0].text, 'CBF43926');
    assert.equal((await invoke(args)).isError, true);
    assert.equal(await broker.result(), 'CBF43926');
    assert.deepEqual(observed, [{ provider: 'codex', projectId: 'project-1', activationId: 'A', sessionId: broker.session.sessionId }]);
    revoke();
    assert.deepEqual((await send('tools/list')).result.tools, []);
    await assert.rejects(broker.result());
  });
});

test('MCP oculta la excepción al cliente y mantiene el error de limpieza para Desktop', { timeout: 15_000 }, async () => {
  const cleanup = new Error('VirtualBox cleanup private path');
  await assert.rejects(withMcp(async () => { throw cleanup; }, async ({ broker, send }) => {
    broker.permit();
    const response = await send('tools/call', { name: 'crc32', arguments: { text: '123456789' } });
    assert.equal(response.result.isError, true);
    assert.doesNotMatch(JSON.stringify(response), /private path/);
  }), error => error === cleanup);
});

test('MCP descarta un resultado si el permiso ha cambiado durante la operación', { timeout: 15_000 }, async () => {
  const start = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await assert.rejects(withMcp(async () => { start.resolve(); await finish.promise; return 'CBF43926'; }, async ({ broker, send, revoke }) => {
    broker.permit();
    const response = send('tools/call', { name: 'crc32', arguments: { text: '123456789' } });
    await start.promise;
    revoke();
    finish.resolve();
    assert.equal((await response).result.isError, true);
    await assert.rejects(broker.result());
  }), /disponibles/);
});

test('openForgeAgentBroker cuenta executionBudgetMs desde permit() y no lo reinicia al re-invocar permit()', async t => {
  for (const invalidBudget of [0, -1, 2_147_483_648]) {
    await assert.rejects(
      openForgeAgentBroker({
        projectId: 'project-1',
        provider: 'codex',
        text: '123456789',
        executionBudgetMs: invalidBudget,
        list: async () => 'act-1',
        invoke: async () => 'CBF43926',
        signal: new AbortController().signal,
      }),
      /Presupuesto de ejecución de FORJA inválido/,
    );
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const broker = await openForgeAgentBroker({
    projectId: 'project-1',
    provider: 'codex',
    text: '123456789',
    executionBudgetMs: 1_000,
    list: async () => 'act-1',
    invoke: async () => 'CBF43926',
    signal: new AbortController().signal,
  });
  try {
    t.mock.timers.tick(1_500);
    assert.equal(broker.signal.aborted, false);
    broker.permit();
    t.mock.timers.tick(600);
    assert.equal(broker.signal.aborted, false);
    broker.permit();
    t.mock.timers.tick(399);
    assert.equal(broker.signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(broker.signal.aborted, true);
    assert.match(String(broker.signal.reason), /tiempo de la operación de FORJA/);
  } finally {
    await broker.close();
  }
});

function postBrokerCrc32(env: { ARCONTE_MCP_PORT: string; ARCONTE_MCP_TOKEN: string }, text: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = JSON.stringify({ text });
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: Number(env.ARCONTE_MCP_PORT),
        path: '/crc32',
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.ARCONTE_MCP_TOKEN,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

test('el broker conserva un CRC válido cuando cleanup supera executionBudgetMs, pero aborta sin salida o si se revoca', { timeout: 15_000 }, async () => {
  // 1. Invitado devuelve CRC a tiempo y entra en limpieza que supera executionBudgetMs -> conserva resultado válido.
  let cleanupSignalAborted = false;
  const okBroker = await openForgeAgentBroker({
    projectId: 'project-1',
    provider: 'codex',
    text: '123456789',
    executionBudgetMs: 120,
    list: async () => 'act-1',
    invoke: async (_session, _text, signal) => {
      await delay(15);
      markForgeGuestOutput();
      await delay(180);
      cleanupSignalAborted = signal.aborted;
      return 'CBF43926';
    },
    signal: new AbortController().signal,
  });
  try {
    okBroker.permit();
    const response = await postBrokerCrc32(okBroker.env, '123456789');
    assert.equal(response.status, 200);
    assert.equal(response.body.output, 'CBF43926');
    assert.equal(cleanupSignalAborted, false);
    assert.equal(await okBroker.result(), 'CBF43926');
  } finally {
    await okBroker.close();
  }

  // 2. Invitado NO devuelve salida antes de executionBudgetMs -> aborta por presupuesto.
  let hungAborted = false;
  const hungBroker = await openForgeAgentBroker({
    projectId: 'project-1',
    provider: 'codex',
    text: '123456789',
    executionBudgetMs: 100,
    list: async () => 'act-1',
    invoke: async (_session, _text, signal) => {
      await new Promise<void>(resolve => {
        if (signal.aborted) { hungAborted = true; resolve(); return; }
        signal.addEventListener('abort', () => { hungAborted = true; resolve(); }, { once: true });
      });
      throw signal.reason ?? new Error('aborted');
    },
    signal: new AbortController().signal,
  });
  try {
    hungBroker.permit();
    await postBrokerCrc32(hungBroker.env, '123456789').catch(() => {});
    assert.equal(hungAborted, true);
    await assert.rejects(hungBroker.result(), /tiempo de la operación de FORJA/);
  } finally {
    await hungBroker.close().catch(() => {});
  }

  // 3. Aun tras markForgeGuestOutput(), revocar la activación durante cleanup sigue bloqueando el resultado.
  let active = 'act-1';
  const cleanupStarted = Promise.withResolvers<void>();
  const finishCleanup = Promise.withResolvers<void>();
  const revokedBroker = await openForgeAgentBroker({
    projectId: 'project-1',
    provider: 'codex',
    text: '123456789',
    executionBudgetMs: 120,
    list: async () => active,
    invoke: async () => {
      markForgeGuestOutput();
      cleanupStarted.resolve();
      await finishCleanup.promise;
      return 'CBF43926';
    },
    signal: new AbortController().signal,
  });
  try {
    revokedBroker.permit();
    const pending = postBrokerCrc32(revokedBroker.env, '123456789').catch(() => null);
    await cleanupStarted.promise;
    active = 'act-revoked';
    finishCleanup.resolve();
    const response = await pending;
    assert.ok(response === null || response.status !== 200);
    await assert.rejects(revokedBroker.result(), /no confirmó|disponibles/);
  } finally {
    await assert.rejects(revokedBroker.close(), /disponibles/);
  }
});

test('forgeAgentTurnBudgetMs cubre el peor caso completo del clon (salida + limpieza) más 120 s de margen', () => {
  assert.equal(FORGE_VM_TOTAL_DEADLINE_MS, FORGE_VM_OUTPUT_DEADLINE_MS + FORGE_VM_CLEANUP_DEADLINE_MS);
  assert.ok(
    forgeAgentTurnBudgetMs >= FORGE_VM_OUTPUT_DEADLINE_MS + 120_000,
    `forgeAgentTurnBudgetMs (${forgeAgentTurnBudgetMs}) debe ser >= FORGE_VM_OUTPUT_DEADLINE_MS (${FORGE_VM_OUTPUT_DEADLINE_MS}) + 120_000`,
  );
  assert.ok(
    forgeAgentTurnBudgetMs >= FORGE_VM_TOTAL_DEADLINE_MS + 120_000,
    `forgeAgentTurnBudgetMs (${forgeAgentTurnBudgetMs}) debe ser >= FORGE_VM_TOTAL_DEADLINE_MS (${FORGE_VM_TOTAL_DEADLINE_MS}) + 120_000`,
  );
});

test('codexForgeOverrides fija tool_timeout_sec desde forgeAgentTurnBudgetMs y los turnos fuera de FORJA conservan 240_000 ms', async t => {
  const launch: ForgeMcpLaunch = {
    name: 'forja_test',
    command: process.execPath,
    args: [],
    env: { ARCONTE_MCP_PORT: '12345', ARCONTE_MCP_TOKEN: 'tok' },
    check: async () => {},
  };
  const overrides = codexForgeOverrides(launch);
  assert.ok(overrides.includes(`mcp_servers.forja_test.tool_timeout_sec=${Math.ceil(forgeAgentTurnBudgetMs / 1000)}`));
  assert.ok(overrides.includes('mcp_servers.forja_test.tool_timeout_sec=1200'));

  t.mock.timers.enable({ apis: ['setTimeout'] });

  const makeFakeCli = () => {
    const received = Promise.withResolvers<void>();
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.stdin.once('data', () => received.resolve());
    child.kill = () => { child.emit('close', null); return true; };
    return { child, received };
  };

  const normalCli = makeFakeCli();
  let normalCliSettled = false;
  const normalCliTurn = runCliAgent({
    provider: 'claude',
    executable: 'claude.exe',
    cwd: tmpdir(),
    model: 'claude-opus-5-5',
    prompt: 'Turno normal fuera de FORJA',
    signal: new AbortController().signal,
    authorizeDispatch: async () => () => {},
    verifyClaudeAuth: async () => null,
    spawnProcess: () => normalCli.child,
  }).then(result => { normalCliSettled = true; return result; });
  await normalCli.received.promise;
  t.mock.timers.tick(239_999);
  await Promise.resolve();
  assert.equal(normalCliSettled, false);
  t.mock.timers.tick(1);
  assert.equal((await normalCliTurn).status, 'interrupted');

  const makeFakeCodex = () => {
    const turnStarted = Promise.withResolvers<void>();
    const start = (args: string[]): ChildProcessWithoutNullStreams => {
      const child = new EventEmitter() as ChildProcessWithoutNullStreams;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = () => { child.emit('exit', 0); return true; };
      const send = (message: Record<string, unknown>) => stdout.write(JSON.stringify(message) + '\n');
      const hasForgeOverride = args.some(arg => arg.startsWith(`mcp_servers.${launch.name}.command=`));
      child.stdin = new Writable({
        write(chunk, _enc, cb) {
          for (const raw of chunk.toString('utf8').split('\n')) {
            if (!raw.trim()) continue;
            const msg = JSON.parse(raw) as { id?: unknown; method?: string; params?: Record<string, unknown> };
            if (typeof msg.method !== 'string') continue;
            queueMicrotask(() => {
              const respond = (result: Record<string, unknown>) => send({ id: msg.id, result });
              if (msg.method === 'initialize') respond({ userAgent: 'arconte/0.169.1 (Windows 10.0.26300; x86_64)' });
              else if (msg.method === 'config/read') {
                const disabled = args.flatMap((a, i) => a === '--disable' ? [[args[i + 1], false]] : []);
                const enabled = args.flatMap((a, i) => a === '--enable' ? [[args[i + 1], true]] : []);
                respond({
                  config: {
                    model: 'gpt-6.2-astra',
                    features: Object.fromEntries([...disabled, ...enabled]),
                    model_provider: 'openai',
                    chatgpt_base_url: 'https://chatgpt.com/backend-api/',
                    web_search: 'disabled',
                    project_doc_max_bytes: 0,
                    history: { persistence: 'none' },
                    notify: [],
                    mcp_servers: hasForgeOverride
                      ? { [launch.name]: { command: launch.command, args: launch.args, enabled_tools: ['crc32'] } }
                      : {},
                  },
                });
              } else if (msg.method === 'account/read') respond({ account: { type: 'chatgpt', email: 'test@arconte.invalid' } });
              else if (msg.method === 'model/list') respond({ data: [{ id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', isDefault: true }] });
              else if (msg.method === 'thread/start') {
                respond({
                  cwd: tmpdir(),
                  model: 'gpt-6.2-astra',
                  modelProvider: 'openai',
                  approvalPolicy: 'never',
                  sandbox: { type: 'readOnly', networkAccess: false },
                  instructionSources: [],
                  thread: { id: 'th-timeout-1', ephemeral: true },
                });
              } else if (msg.method === 'turn/start') {
                respond({ turn: { id: 'turn-timeout-1' } });
                turnStarted.resolve();
              }
            });
          }
          cb();
        },
      }) as unknown as ChildProcessWithoutNullStreams['stdin'];
      return child;
    };
    return { start, turnStarted };
  };

  const normalCodex = makeFakeCodex();
  let normalCodexSettled = false;
  const normalCodexTurn = runCodexAppServer({
    executable: 'unused',
    cwd: tmpdir(),
    clientVersion: '1.0.0',
    file: '',
    content: '',
    prompt: 'Turno normal Codex',
    signal: new AbortController().signal,
    onModel() {},
    start: normalCodex.start,
  }).then(result => { normalCodexSettled = true; return result; });
  await Promise.race([normalCodex.turnStarted.promise, normalCodexTurn]);
  assert.equal(normalCodexSettled, false);
  t.mock.timers.tick(239_999);
  await Promise.resolve();
  assert.equal(normalCodexSettled, false);
  t.mock.timers.tick(1);
  assert.equal((await normalCodexTurn).status, 'interrupted');

  const forgeCodex = makeFakeCodex();
  let forgeCodexSettled = false;
  const forgeCodexTurn = runCodexAppServer({
    executable: 'unused',
    cwd: tmpdir(),
    clientVersion: '1.0.0',
    file: '',
    content: '',
    prompt: 'Turno FORJA Codex',
    authorizeDispatch: async () => () => {},
    forgeMcp: launch,
    signal: new AbortController().signal,
    onModel() {},
    start: forgeCodex.start,
  }).then(result => { forgeCodexSettled = true; return result; });
  await Promise.race([forgeCodex.turnStarted.promise, forgeCodexTurn]);
  assert.equal(forgeCodexSettled, false);
  t.mock.timers.tick(240_000);
  await Promise.resolve();
  assert.equal(forgeCodexSettled, false);
  t.mock.timers.tick(forgeAgentTurnBudgetMs - 240_000);
  assert.equal((await forgeCodexTurn).status, 'interrupted');
});
