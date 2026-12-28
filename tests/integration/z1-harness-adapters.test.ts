import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import {
  buildAllowedCliEnv,
  parseClaudeOutput,
  runCliAgent,
  type CliAgentStreamEvent,
} from '../../packages/agents/src/cli-agent-runner.ts';
import {
  runCodexAppServer,
  type CodexApprovalRequest,
  type CodexTurnEvent,
} from '../../packages/agents/src/codex-app-server.ts';
import { CliAgentService } from '../../packages/core/src/cli-agent-service.ts';
import { CodexProjectService } from '../../packages/core/src/codex-project-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

test('buildAllowedCliEnv conserva las preferencias de telemetría y descarta variables no autorizadas', () => {
  const env = buildAllowedCliEnv('claude', {
    DO_NOT_TRACK: '1',
    DISABLE_TELEMETRY: '1',
    SECRET_TOKEN: 'fixture-token',
  });

  assert.equal(env.DO_NOT_TRACK, '1');
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(Object.hasOwn(env, 'SECRET_TOKEN'), false);
});

interface FakeHarnessServerOptions {
  cwd: string;
  sandboxType?: string;
  networkAccess?: boolean;
  approvalPolicy?: string;
  modelProvider?: string;
  threadCwd?: string;
  ephemeral?: boolean;
  threadId?: string;
  turnId?: string;
  onTurn?: (ctx: {
    respond: (result: Record<string, unknown>) => void;
    event: (method: string, params: Record<string, unknown>) => void;
    send: (msg: Record<string, unknown>) => void;
    request: Record<string, unknown>;
    clientResponses: Record<string, unknown>[];
  }) => void;
}

function createFakeHarnessServer(opts: FakeHarnessServerOptions) {
  const requests: Record<string, unknown>[] = [];
  const clientResponses: Record<string, unknown>[] = [];
  const spawnedArgs: string[][] = [];
  const threadId = opts.threadId ?? 'thread-persist-1';
  const turnId = opts.turnId ?? 'turn-1';

  const start = (args: string[]): ChildProcessWithoutNullStreams => {
    spawnedArgs.push(args);
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = () => {
      child.emit('exit', 0);
      return true;
    };

    const send = (message: Record<string, unknown>) => {
      stdout.write(JSON.stringify(message) + '\n');
    };
    const event = (method: string, params: Record<string, unknown>) => {
      send({ method, params: { threadId, turnId, ...params } });
    };

    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        for (const raw of chunk.toString('utf8').split('\n')) {
          if (!raw.trim()) continue;
          const msg = JSON.parse(raw) as Record<string, unknown>;
          if (typeof msg.method === 'string') {
            requests.push(msg);
          } else {
            clientResponses.push(msg);
            continue;
          }
          queueMicrotask(() => {
            const respond = (result: Record<string, unknown>) => send({ id: msg.id, result });
            const params = (msg.params ?? {}) as Record<string, unknown>;
            switch (msg.method) {
              case 'initialize':
                respond({ userAgent: 'arconte/0.169.1 (Windows 10.0.26300; x86_64)' });
                break;
              case 'config/read': {
                const persistenceArg = args.find(a => a.startsWith('history.persistence='));
                const persistence = persistenceArg?.includes('save-all') ? 'save-all' : 'none';
                respond({
                  config: {
                    features: Object.fromEntries(
                      args.flatMap((arg, i) => (arg === '--disable' || arg === '--enable' ? [[args[i + 1], arg === '--enable']] : [])),
                    ),
                    model_provider: 'openai',
                    chatgpt_base_url: 'https://chatgpt.com/backend-api/',
                    web_search: 'disabled',
                    project_doc_max_bytes: 0,
                    history: { persistence },
                    notify: [],
                    mcp_servers: {},
                  },
                });
                break;
              }
              case 'account/read':
                respond({ account: { type: 'chatgpt' } });
                break;
              case 'thread/start':
                respond({
                  cwd: opts.threadCwd ?? opts.cwd,
                  model: typeof params.model === 'string' ? params.model : 'gpt-6.2-astra',
                  modelProvider: opts.modelProvider ?? 'openai',
                  approvalPolicy: opts.approvalPolicy ?? params.approvalPolicy ?? 'never',
                  sandbox: {
                    type: opts.sandboxType ?? (params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly'),
                    networkAccess: opts.networkAccess ?? false,
                    ...(params.sandbox === 'workspace-write' ? { writableRoots: [opts.cwd], excludeSlashTmp: true, excludeTmpdirEnvVar: true } : {}),
                  },
                  instructionSources: [],
                  thread: {
                    id: threadId,
                    ephemeral: opts.ephemeral ?? (params.ephemeral !== false),
                  },
                });
                break;
              case 'thread/resume':
                respond({
                  cwd: opts.threadCwd ?? opts.cwd,
                  model: typeof params.model === 'string' ? params.model : 'gpt-6.2-astra',
                  modelProvider: opts.modelProvider ?? 'openai',
                  approvalPolicy: opts.approvalPolicy ?? params.approvalPolicy ?? 'never',
                  sandbox: {
                    type: opts.sandboxType ?? (params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly'),
                    networkAccess: opts.networkAccess ?? false,
                    ...(params.sandbox === 'workspace-write' ? { writableRoots: [opts.cwd], excludeSlashTmp: true, excludeTmpdirEnvVar: true } : {}),
                  },
                  instructionSources: [],
                  thread: {
                    id: typeof params.threadId === 'string' ? params.threadId : threadId,
                    ephemeral: opts.ephemeral ?? false,
                  },
                });
                break;
              case 'turn/start':
                if (opts.onTurn) {
                  opts.onTurn({ respond, event, send, request: msg, clientResponses });
                } else {
                  respond({ turn: { id: turnId } });
                  event('item/completed', { item: { type: 'agentMessage', id: 'msg-1', text: 'Turno completado.' } });
                  event('turn/completed', { turn: { id: turnId, status: 'completed' } });
                }
                break;
              case 'turn/interrupt':
                respond({});
                event('turn/completed', { turn: { id: turnId, status: 'interrupted' } });
                break;
            }
          });
        }
        cb();
      },
    }) as unknown as ChildProcessWithoutNullStreams['stdin'];

    return child;
  };

  return { start, requests, clientResponses, spawnedArgs };
}

function createFakeCliProcess(stdoutLines: string[], exitCode = 0) {
  const captured: { command: string; args: string[]; cwd: string; stdin: string }[] = [];
  const spawnProcess = (command: string, args: string[], cwd: string, _env: NodeJS.ProcessEnv) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let stdinData = '';
    const stdin = new Writable({
      write(chunk, _enc, cb) {
        stdinData += chunk.toString('utf8');
        cb();
      },
    });
    const entry = { command, args, cwd, stdin: '' };
    captured.push(entry);
    child.stdout = stdout;
    child.stderr = stderr;
    child.stdin = stdin as unknown as ChildProcessWithoutNullStreams['stdin'];
    child.kill = () => {
      child.emit('close', null);
      return true;
    };
    stdin.on('finish', () => {
      entry.stdin = stdinData;
      for (const line of stdoutLines) stdout.write(line + '\n');
      stdout.end();
      stderr.end();
      child.emit('close', exitCode);
    });
    return child;
  };
  return { spawnProcess, captured };
}

test('Z1 (a): Codex persistent thread + resumeThreadId multi-turn continuity, turnEvents, and fail-closed thread validation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-z1-codex-resume-'));
  try {
    // 1. Primer turno persistente (ephemeral: false) expone threadId y turnId y emite onTurnEvent
    const observedEvents: CodexTurnEvent[] = [];
    const turn1Fake = createFakeHarnessServer({
      cwd: root,
      threadId: 'th-multi-1',
      turnId: 'turn-101',
      ephemeral: false,
      onTurn({ respond, event }) {
        respond({ turn: { id: 'turn-101' } });
        event('item/started', { item: { type: 'reasoning', id: 'r-1' } });
        event('item/completed', { item: { type: 'agentMessage', id: 'm-1', text: 'Primer turno persistente.' } });
        event('turn/completed', { turn: { id: 'turn-101', status: 'completed' } });
      },
    });

    const turn1 = await runCodexAppServer({
      executable: 'unused',
      cwd: root,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Inicia análisis de arquitectura.',
      ephemeral: false,
      onTurnEvent: evt => observedEvents.push(evt),
      signal: new AbortController().signal,
      onModel() {},
      start: turn1Fake.start,
    });

    assert.equal(turn1.status, 'completed');
    assert.equal(turn1.threadId, 'th-multi-1');
    assert.equal(turn1.turnId, 'turn-101');
    assert.equal(turn1.output, 'Primer turno persistente.');
    assert.equal(JSON.stringify(observedEvents).includes('Primer turno persistente.'), false);
    const startReq = turn1Fake.requests.find(r => r.method === 'thread/start');
    assert.ok(startReq);
    assert.equal((startReq.params as Record<string, unknown>).ephemeral, false);
    assert.ok(turn1Fake.spawnedArgs[0]!.includes('history.persistence="save-all"'));
    assert.deepEqual(
      observedEvents.map(e => e.method),
      ['item/started', 'item/completed', 'turn/completed'],
    );

    // 2. Segundo turno reanudando hilo con resumeThreadId usa thread/resume y preserva continuidad
    const turn2Fake = createFakeHarnessServer({
      cwd: root,
      threadId: 'th-multi-1',
      turnId: 'turn-102',
      ephemeral: false,
      onTurn({ respond, event }) {
        respond({ turn: { id: 'turn-102' } });
        event('item/completed', { item: { type: 'agentMessage', id: 'm-2', text: 'Segundo turno reanudado.' } });
        event('turn/completed', { turn: { id: 'turn-102', status: 'completed' } });
      },
    });

    const turn2 = await runCodexAppServer({
      executable: 'unused',
      cwd: root,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Continúa el hilo anterior.',
      ephemeral: false,
      resumeThreadId: turn1.threadId,
      signal: new AbortController().signal,
      onModel() {},
      start: turn2Fake.start,
    });

    assert.equal(turn2.status, 'completed');
    assert.equal(turn2.threadId, 'th-multi-1');
    assert.equal(turn2.turnId, 'turn-102');
    assert.equal(turn2.output, 'Segundo turno reanudado.');
    assert.equal(turn2Fake.requests.some(r => r.method === 'thread/start'), false);
    const resumeReq = turn2Fake.requests.find(r => r.method === 'thread/resume');
    assert.ok(resumeReq);
    assert.equal((resumeReq.params as Record<string, unknown>).threadId, 'th-multi-1');

    // 3. Rechaza fail-closed si resumeThreadId se pide con ephemeral: true, formato inseguro, otro cwd o proveedor != 'openai'
    const ephemeralConflict = await runCodexAppServer({
      executable: 'unused',
      cwd: root,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Conflicto efímero',
      ephemeral: true,
      resumeThreadId: 'th-multi-1',
      signal: new AbortController().signal,
      onModel() {},
      start: () => assert.fail('Must reject before spawning'),
    });
    assert.equal(ephemeralConflict.status, 'failed');
    assert.equal(ephemeralConflict.threadId, null);
    assert.equal(ephemeralConflict.turnId, null);

    const badThreadId = await runCodexAppServer({
      executable: 'unused',
      cwd: root,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'ID inseguro',
      ephemeral: false,
      resumeThreadId: '--bad-thread',
      signal: new AbortController().signal,
      onModel() {},
      start: () => assert.fail('Must reject unsafe resumeThreadId before spawning'),
    });
    assert.equal(badThreadId.status, 'failed');

    const otherCwdDir = join(root, 'other-workspace');
    mkdirSync(otherCwdDir);
    const mismatchedCwdFake = createFakeHarnessServer({
      cwd: root,
      threadCwd: otherCwdDir,
      threadId: 'th-multi-1',
      ephemeral: false,
      onTurn() {
        assert.fail('Must not start turn when resumed thread belongs to another cwd');
      },
    });
    const wrongCwdRes = await runCodexAppServer({
      executable: 'unused',
      cwd: root,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Intento otro cwd',
      ephemeral: false,
      resumeThreadId: 'th-multi-1',
      signal: new AbortController().signal,
      onModel() {},
      start: mismatchedCwdFake.start,
    });
    assert.equal(wrongCwdRes.status, 'failed');

    const wrongProviderFake = createFakeHarnessServer({
      cwd: root,
      modelProvider: 'anthropic',
      threadId: 'th-multi-1',
      ephemeral: false,
      onTurn() {
        assert.fail('Must not start turn when provider != openai');
      },
    });
    const wrongProviderRes = await runCodexAppServer({
      executable: 'unused',
      cwd: root,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Intento otro proveedor',
      ephemeral: false,
      resumeThreadId: 'th-multi-1',
      signal: new AbortController().signal,
      onModel() {},
      start: wrongProviderFake.start,
    });
    assert.equal(wrongProviderRes.status, 'failed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Z1 (b): workspace-write rejects symlink/junction and UNC cwd, keeps networkAccess false, and governs approvals fail-closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-z1-wswrite-'));
  const junctions: string[] = [];
  try {
    const realWorkspace = join(root, 'real-workspace');
    mkdirSync(realWorkspace);
    const linkedWorkspace = join(root, 'linked-workspace');
    symlinkSync(realWorkspace, linkedWorkspace, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedWorkspace);

    // 1. Rechaza UNC, inexistente y junction/symlink antes de arrancar el proceso App Server
    for (const invalidCwd of ['\\\\evil-server\\share\\workspace', join(root, 'missing-dir'), linkedWorkspace]) {
      const rejected = await runCodexAppServer({
        executable: 'unused',
        cwd: invalidCwd,
        clientVersion: '0.1.17',
        file: '',
        content: '',
        prompt: 'Escribe cambio',
        sandboxMode: 'workspace-write',
        signal: new AbortController().signal,
        onModel() {},
        start: () => assert.fail(`Must not spawn App Server for invalid workspace-write cwd: ${invalidCwd}`),
      });
      assert.equal(rejected.status, 'failed');
      assert.equal(rejected.turnId, null);
    }

    // 2. Rechaza fail-closed si el servidor devuelve networkAccess: true cuando allowNetwork no fue autorizado
    const rogueNetworkFake = createFakeHarnessServer({
      cwd: realWorkspace,
      sandboxType: 'workspaceWrite',
      networkAccess: true,
      approvalPolicy: 'on-request',
      onTurn() {
        assert.fail('Must not run turn if server enables networkAccess unexpectedly');
      },
    });
    const rogueNetRes = await runCodexAppServer({
      executable: 'unused',
      cwd: realWorkspace,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Intento red',
      sandboxMode: 'workspace-write',
      signal: new AbortController().signal,
      onModel() {},
      start: rogueNetworkFake.start,
    });
    assert.equal(rogueNetRes.status, 'failed');

    // 3. Fail-closed sin onApprovalRequest, cuando lanza error y cuando excede timeout -> decision: 'decline'
    for (const approvalCase of ['missing', 'throws', 'timeout'] as const) {
      const approvalFake = createFakeHarnessServer({
        cwd: realWorkspace,
        sandboxType: 'workspaceWrite',
        networkAccess: false,
        approvalPolicy: 'on-request',
        threadId: 'th-ws-1',
        turnId: 'turn-ws-1',
        onTurn({ respond, send, event, clientResponses }) {
          respond({ turn: { id: 'turn-ws-1' } });
          event('item/started', { item: { id: 'patch-1', type: 'fileChange', changes: [{ path: 'README.md', kind: { type: 'update' } }] } });
          send({
            id: 'req-approval-1',
            method: 'item/fileChange/requestApproval',
            params: { threadId: 'th-ws-1', turnId: 'turn-ws-1', itemId: 'patch-1' },
          });
          const checkResponse = () => {
            const reply = clientResponses.find(r => r.id === 'req-approval-1');
            if (!reply) {
              setTimeout(checkResponse, 10);
              return;
            }
            assert.deepEqual(reply.result, { decision: 'decline' });
            event('item/completed', { item: { type: 'agentMessage', id: 'm-dec', text: `Denegado (${approvalCase}).` } });
            event('turn/completed', { turn: { id: 'turn-ws-1', status: 'completed' } });
          };
          setTimeout(checkResponse, 10);
        },
      });

      const res = await runCodexAppServer({
        executable: 'unused',
        cwd: realWorkspace,
        clientVersion: '0.1.17',
        file: '',
        content: '',
        prompt: 'Aplica parche',
        sandboxMode: 'workspace-write',
        approvalTimeoutMs: 40,
        ...(approvalCase === 'throws'
          ? {
              async onApprovalRequest() {
                throw new Error('Broker error');
              },
            }
          : approvalCase === 'timeout'
            ? {
                onApprovalRequest() {
                  return new Promise<'accept' | 'decline'>(() => {});
                },
              }
            : {}),
        signal: new AbortController().signal,
        onModel() {},
        start: approvalFake.start,
      });
      assert.equal(res.status, 'completed');
      assert.equal(res.output, `Denegado (${approvalCase}).`);
    }

    // 4. Cuando onApprovalRequest aprueba ('accept') dentro del workspace, envía decision: 'accept' y permite fileChange
    const seenApprovals: CodexApprovalRequest[] = [];
    const acceptedFake = createFakeHarnessServer({
      cwd: realWorkspace,
      sandboxType: 'workspaceWrite',
      networkAccess: false,
      approvalPolicy: 'on-request',
      threadId: 'th-ws-ok',
      turnId: 'turn-ws-ok',
      onTurn({ respond, send, event, request, clientResponses }) {
        const params = request.params as Record<string, unknown>;
        assert.deepEqual(params.sandboxPolicy, {
          type: 'workspaceWrite',
          writableRoots: [realWorkspace],
          excludeSlashTmp: true,
          excludeTmpdirEnvVar: true,
          networkAccess: false,
        });
        send({ id: 71, method: 'item/fileChange/requestApproval',
          params: { threadId: 'th-ws-ok', turnId: 'another-turn', itemId: 'foreign' } });
        send({ id: 72, method: 'item/fileChange/requestApproval',
          params: { threadId: 'th-ws-ok', itemId: 'incomplete' } });
        respond({ turn: { id: 'turn-ws-ok' } });
        event('item/started', { item: { type: 'fileChange', id: 'foreign-patch',
          changes: [{ path: 'README.md', kind: { type: 'update', movePath: '../outside.md' } }] } });
        send({ id: 73, method: 'item/fileChange/requestApproval',
          params: { threadId: 'th-ws-ok', turnId: 'turn-ws-ok', itemId: 'foreign-patch', cwd: realWorkspace } });
        event('item/started', { item: { type: 'fileChange', id: 'fc-1', changes: [{ path: 'README.md', kind: { type: 'update' } }] } });
        send({
          id: 77,
          method: 'item/fileChange/requestApproval',
          params: { threadId: 'th-ws-ok', turnId: 'turn-ws-ok', itemId: 'fc-1', cwd: realWorkspace },
        });
        const waitAccept = () => {
          const reply = clientResponses.find(r => r.id === 77);
          if (!reply) {
            setTimeout(waitAccept, 10);
            return;
          }
          assert.deepEqual(reply.result, { decision: 'accept' });
          event('item/completed', { item: { type: 'fileChange', id: 'fc-1' } });
          event('item/completed', { item: { type: 'agentMessage', id: 'msg-ok', text: 'Cambio aplicado con aprobación.' } });
          event('turn/completed', { turn: { id: 'turn-ws-ok', status: 'completed' } });
        };
        setTimeout(waitAccept, 10);
      },
    });

    const acceptedRes = await runCodexAppServer({
      executable: 'unused',
      cwd: realWorkspace,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Edita README.md',
      ephemeral: false,
      sandboxMode: 'workspace-write',
      onApprovalRequest(req) {
        seenApprovals.push(req);
        return 'accept';
      },
      signal: new AbortController().signal,
      onModel() {},
      start: acceptedFake.start,
    });
    assert.equal(acceptedRes.status, 'completed');
    assert.equal(acceptedRes.threadId, 'th-ws-ok');
    assert.equal(acceptedRes.turnId, 'turn-ws-ok');
    assert.equal(acceptedRes.output, 'Cambio aplicado con aprobación.');
    assert.equal(seenApprovals.length, 1);
    assert.equal(seenApprovals[0]!.itemId, 'fc-1');
    assert.deepEqual(seenApprovals[0]!.paths, [join(realWorkspace, 'README.md')]);
    for (const id of [71, 72, 73]) {
      assert.deepEqual(acceptedFake.clientResponses.find(reply => reply.id === id)?.result, { decision: 'decline' });
    }
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// Las cifras de la prueba también pueden aparecer en los milisegundos de una fecha ISO.
function assertNoBillingFields(json: string, amount: number) {
  JSON.parse(json, (key, value: unknown) => {
    assert.doesNotMatch(key, /cost|usd/i);
    assert.notEqual(value, amount);
    if (typeof value === 'string' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
      assert.equal(value.includes(String(amount)), false);
    }
    return value;
  });
}

test('Z1 distingue importes de milisegundos en fechas de telemetría', () => {
  const stamp = '2026-12-15T15:53:29.991Z';
  assertNoBillingFields(JSON.stringify({ stamp }), 9.99);
  for (const usage of [{ costUSD: 0 }, { total_cost_usd: 'oculto' }, { extra: 9.99 }, ['USD 9.99']]) {
    assert.throws(() => assertNoBillingFields(JSON.stringify({ stamp, usage }), 9.99), assert.AssertionError);
  }
});

test('Z1 (c): CLI multi-turn sessionId safety, onStreamEvent, real token/quota extraction, USD/credential stripping, and reconnection deduplication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-z1-telemetry-'));
  try {
    const projectDir = join(root, 'Proyecto Telemetria');
    mkdirSync(projectDir);
    const store = new AcpWorkspaceStore(root);
    store.state.projects.push({
      id: 'proj-z1',
      name: 'Proyecto Telemetria',
      root: projectDir,
      createdAt: new Date().toISOString(),
      requestedModel: null,
      confirmedModel: null,
      agentVersion: null,
      executablePath: null,
      preferences: {},
    });
    store.save();

    // 1. Validación estricta de sessionId en runCliAgent (rechaza flags o caracteres inseguros antes de spawn)
    for (const unsafeSid of ['--dangerously-skip-permissions', 'bad session id', 'a/b', 'x'.repeat(129)]) {
      const blocked = await runCliAgent({
        provider: 'claude',
        executable: 'claude.exe',
        cwd: projectDir,
        model: 'claude-fable-5-2',
        prompt: 'No debe ejecutarse',
        sessionId: unsafeSid,
        signal: new AbortController().signal,
        spawnProcess: () => assert.fail(`Should reject unsafe sessionId: ${unsafeSid}`),
      });
      assert.equal(blocked.status, 'failed');
    }

    // 2. parseClaudeOutput + runCliAgent extraen usage oficial, emiten onStreamEvent e IGNORAN total_cost_usd / costUSD / apiKey
    const streamEvents: CliAgentStreamEvent[] = [];
    const claudeLines = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-s1:turn_1' }),
      JSON.stringify({
        type: 'result',
        result: 'Implementación revisada.',
        session_id: 'claude-s1:turn_1',
        uuid: 'msg-99',
        total_cost_usd: 1.85,
        apiKey: 'fixture-secret-never-save',
        usage: {
          input_tokens: 400,
          output_tokens: 150,
          cache_read_input_tokens: 120,
          cache_creation_input_tokens: 30,
          cost_usd: 1.85,
        },
        quota: {
          windowLabel: '5h',
          usedPercent: 35,
          resetsAt: '2026-11-25T05:00:00.000Z',
          observedAt: '2026-11-24T23:40:00.000Z',
          accessToken: 'oauth-secret-token',
        },
        modelUsage: {
          'claude-fable-5-2': { inputTokens: 400, outputTokens: 150, costUSD: 1.85 },
        },
      }),
    ];
    const claudeFake = createFakeCliProcess(claudeLines);
    const claudeRun = await runCliAgent({
      provider: 'claude',
      executable: 'claude.exe',
      cwd: projectDir,
      model: 'claude-fable-5-2',
      prompt: 'Audita Z1',
      sessionId: 'claude-s1:turn_1',
      readOnly: true,
      onStreamEvent: evt => streamEvents.push(evt),
      signal: new AbortController().signal,
      spawnProcess: claudeFake.spawnProcess,
    });

    assert.equal(claudeRun.status, 'completed');
    assert.equal(claudeRun.sessionId, 'claude-s1:turn_1');
    assert.equal(streamEvents.length, 2);
    assert.deepEqual(claudeRun.tokenUsage, {
      inputTokens: 400,
      outputTokens: 150,
      cachedInputTokens: 150,
      cacheReadTokens: 120,
      cacheCreationTokens: 30,
      totalTokens: 700,
      usageKey: 'claude-s1:turn_1:msg-99',
    });
    assert.deepEqual(claudeRun.quotaWindow, {
      windowLabel: '5h',
      usedPercent: 35,
      remainingPercent: 65,
      resetsAt: '2026-11-25T05:00:00.000Z',
      observedAt: '2026-11-24T23:40:00.000Z',
    });
    assertNoBillingFields(JSON.stringify(claudeRun), 1.85);
    assert.equal(JSON.stringify(claudeRun).includes('secret'), false);
    assert.equal(JSON.stringify(streamEvents).includes('secret'), false);

    // 3. agy stream-json (> 24_000 escapado, ADR 0005) extrae usage/quota y emite onStreamEvent sin perder compatibilidad
    const agyEvents: CliAgentStreamEvent[] = [];
    const longPrompt = '"\\'.repeat(4001); // 24 006 escapado -> stream-json
    const agyFake = createFakeCliProcess([
      JSON.stringify({ event: 'step_update', conversation_id: 'agy-conv-7', text: 'Analizando...' }),
      JSON.stringify({
        event: 'usage',
        conversation_id: 'agy-conv-7',
        usage: { input_tokens: 900, output_tokens: 200, cached_input_tokens: 300, total_tokens: 1100, cost_usd: 0.55 },
        quota: { windowLabel: 'weekly', remainingPercent: 9, resetsAt: '2026-11-30T20:09:30Z', observedAt: '2026-11-24T23:41:00.000Z' },
      }),
      JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Resultado agy largo.', conversation_id: 'agy-conv-7' } }),
    ]);
    const agyRes = await runCliAgent({
      provider: 'gemini',
      executable: 'agy.exe',
      cwd: projectDir,
      model: 'gemini-4-carbon-high',
      prompt: longPrompt,
      sessionId: 'agy-conv-7',
      onStreamEvent: evt => agyEvents.push(evt),
      signal: new AbortController().signal,
      spawnProcess: agyFake.spawnProcess,
    });
    assert.equal(agyRes.status, 'completed');
    assert.equal(agyRes.sessionId, 'agy-conv-7');
    assert.equal(agyEvents.length, 3);
    assert.deepEqual(agyRes.tokenUsage, {
      inputTokens: 900,
      outputTokens: 200,
      cachedInputTokens: 300,
      totalTokens: 1100,
      usageKey: null,
    });
    assert.equal(agyRes.quotaWindow?.usedPercent, 91);
    assert.equal(agyRes.quotaWindow?.remainingPercent, 9);
    assertNoBillingFields(JSON.stringify(agyRes), 0.55);

    // 4. Codex App Server captura thread/tokenUsage/updated (prefiriendo `last` por turno) + account/rateLimits/updated
    const codexTelemetryFake = createFakeHarnessServer({
      cwd: projectDir,
      threadId: 'th-tok-1',
      turnId: 'turn-tok-2',
      ephemeral: false,
      onTurn({ respond, event, send }) {
        respond({ turn: { id: 'turn-tok-2' } });
        send({
          method: 'account/rateLimits/updated',
          params: {
            observedAt: '2026-11-24T23:42:00.000Z',
            rateLimits: {
              primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: 1764046800 },
            },
          },
        });
        event('thread/tokenUsage/updated', {
          tokenUsage: {
            last: { inputTokens: 250, cachedInputTokens: 50, outputTokens: 80, totalTokens: 330 },
            total: { inputTokens: 9999, cachedInputTokens: 2000, outputTokens: 3000, totalTokens: 12999 },
          },
        });
        // Second model call of the same native turn, including a retransmission.
        for (let i = 0; i < 2; i++) event('thread/tokenUsage/updated', { tokenUsage: {
          last: { inputTokens: 10, cachedInputTokens: 1, outputTokens: 4, totalTokens: 14 },
          total: { inputTokens: 10009, cachedInputTokens: 2001, outputTokens: 3004, totalTokens: 13013 },
        } });
        event('item/completed', { item: { type: 'agentMessage', id: 'm-tok', text: 'Telemetría capturada.' } });
        event('turn/completed', { turn: { id: 'turn-tok-2', status: 'completed' } });
      },
    });

    const codexTokRes = await runCodexAppServer({
      executable: 'unused',
      cwd: projectDir,
      clientVersion: '0.1.17',
      file: '',
      content: '',
      prompt: 'Mide este turno',
      ephemeral: false,
      resumeThreadId: 'th-tok-1',
      signal: new AbortController().signal,
      onModel() {},
      start: codexTelemetryFake.start,
    });
    assert.equal(codexTokRes.status, 'completed');
    assert.deepEqual(codexTokRes.tokenUsage, {
      inputTokens: 260,
      outputTokens: 84,
      cachedInputTokens: 51,
      totalTokens: 344,
      usageKey: 'th-tok-1:turn-tok-2',
    });
    assert.equal(codexTokRes.quotaWindow?.windowLabel, '5h');
    assert.equal(codexTokRes.quotaWindow?.usedPercent, 28);
    assert.equal(codexTokRes.quotaWindow?.remainingPercent, 72);

    // 5. CodexProjectService: persistencia + deduplicación por usageKey (threadId:turnId) ante reconexión y reapertura
    let codexAttempt = 0;
    const codexServiceOpts = {
      dataRoot: root,
      executable: process.execPath,
      clientVersion: '0.1.17',
      async execute(input: Parameters<typeof runCodexAppServer>[0]) {
        codexAttempt += 1;
        input.onModel('gpt-6.2-astra', '0.169.1');
        if (codexAttempt === 1) {
          // Simula desconexión tras haber recibido el conteo parcial del turno th-1:turn-1
          return {
            status: 'interrupted' as const,
            output: '',
            message: 'Conexión interrumpida.',
            threadId: 'th-1',
            turnId: 'turn-1',
            tokenUsage: {
              inputTokens: 300,
              outputTokens: 100,
              cachedInputTokens: 40,
              totalTokens: 400,
              usageKey: 'th-1:turn-1',
              // Campo espurio inyectado para probar sanitización antes de persistir en disco
              ...({ total_cost_usd: 9.99, apiKey: 'fixture-secret-2' } as Record<string, unknown>),
            },
            quotaWindow: {
              windowLabel: '5h',
              usedPercent: 20,
              remainingPercent: 80,
              resetsAt: '2026-11-25T04:00:00.000Z',
              observedAt: '2026-11-24T23:43:00.000Z',
            },
          };
        }
        if (codexAttempt === 2) {
          // Reconexión que reenvía el mismo usageKey (th-1:turn-1): NO debe duplicar el acumulado
          return {
            status: 'completed' as const,
            output: 'Recuperado tras reconexión.',
            message: null,
            threadId: 'th-1',
            turnId: 'turn-1',
            tokenUsage: {
              inputTokens: 300,
              outputTokens: 100,
              cachedInputTokens: 40,
              totalTokens: 400,
              usageKey: 'th-1:turn-1',
            },
            quotaWindow: {
              windowLabel: '5h',
              usedPercent: 22,
              remainingPercent: 78,
              resetsAt: '2026-11-25T04:00:00.000Z',
              observedAt: '2026-11-24T23:44:00.000Z',
            },
          };
        }
        // Tercer turno distinto (th-1:turn-2): sí suma al acumulado
        return {
          status: 'completed' as const,
          output: 'Segundo turno nuevo.',
          message: null,
          threadId: 'th-1',
          turnId: 'turn-2',
          tokenUsage: {
            inputTokens: 150,
            outputTokens: 50,
            cachedInputTokens: 10,
            totalTokens: 200,
            usageKey: null, // CodexProjectService deriva th-1:turn-2 automáticamente
          },
        };
      },
    };

    const codexSvc = new CodexProjectService(codexServiceOpts);
    codexSvc.run({ projectId: 'proj-z1', file: '', prompt: 'Turno 1 (se corta)', ephemeral: false });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    codexSvc.run({ projectId: 'proj-z1', file: '', prompt: 'Turno 1 (reconexión)', ephemeral: false, resumeThreadId: 'th-1' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    codexSvc.run({ projectId: 'proj-z1', file: '', prompt: 'Turno 2 (nuevo)', ephemeral: false, resumeThreadId: 'th-1' });
    await new Promise(setImmediate);
    await codexSvc.close();

    const reopenedCodex = new CodexProjectService(codexServiceOpts);
    const codexTotals = reopenedCodex.getProjectTokenTotals('proj-z1');
    assert.equal(codexTotals.countedRuns, 2);
    assert.equal(codexTotals.deduplicatedRuns, 1);
    assert.equal(codexTotals.inputTokens, 450);
    assert.equal(codexTotals.outputTokens, 150);
    assert.equal(codexTotals.cachedInputTokens, 50);
    assert.equal(codexTotals.totalTokens, 600);
    assert.equal(codexTotals.latestQuotaWindow?.usedPercent, 22);

    const rawCodexDisk = readFileSync(join(root, 'codex', 'project-runs-v1.json'), 'utf8');
    assertNoBillingFields(rawCodexDisk, 9.99);
    assert.equal(rawCodexDisk.includes('fixture-secret-2'), false);

    // 6. CliAgentService: persistencia + deduplicación por usageKey (sessionId:runId) ante reconexión y reapertura
    let cliAttempt = 0;
    const cliServiceOpts = {
      dataRoot: root,
      executableFor: () => process.execPath,
      async execute() {
        cliAttempt += 1;
        if (cliAttempt <= 2) {
          return {
            status: (cliAttempt === 1 ? 'interrupted' : 'completed') as 'interrupted' | 'completed',
            output: cliAttempt === 1 ? '' : 'Respuesta tras reconexión.',
            message: cliAttempt === 1 ? 'Corte temporal.' : null,
            sessionId: 'sess-claude-9',
            tokenUsage: parseClaudeOutput(
              JSON.stringify({
                type: 'result',
                result: 'Respuesta tras reconexión.',
                session_id: 'sess-claude-9',
                uuid: 'run-shared-1',
                total_cost_usd: 4.5,
                usage: {
                  input_tokens: 500,
                  output_tokens: 200,
                  cache_read_input_tokens: 100,
                  cache_creation_input_tokens: 0,
                },
              }),
              '',
              0,
            ).tokenUsage,
            quotaWindow: {
              windowLabel: 'weekly',
              usedPercent: 45,
              remainingPercent: 55,
              resetsAt: '2026-11-30T00:00:00.000Z',
              observedAt: '2026-11-24T23:45:00.000Z',
            },
          };
        }
        return {
          status: 'completed' as const,
          output: 'Siguiente turno independiente.',
          message: null,
          sessionId: 'sess-claude-9',
          tokenUsage: {
            inputTokens: 100,
            outputTokens: 50,
            cachedInputTokens: 0,
            totalTokens: 150,
            usageKey: null, // CliAgentService asigna sess-claude-9:<run.id>
          },
        };
      },
    };

    const cliSvc = new CliAgentService(cliServiceOpts);
    cliSvc.run({ projectId: 'proj-z1', provider: 'claude', model: 'claude-fable-5-2', file: '', prompt: 'Intento 1' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    cliSvc.run({ projectId: 'proj-z1', provider: 'claude', model: 'claude-fable-5-2', file: '', prompt: 'Reconexión intento 1' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    cliSvc.run({ projectId: 'proj-z1', provider: 'claude', model: 'claude-fable-5-2', file: '', prompt: 'Turno 2' });
    await new Promise(setImmediate);
    await cliSvc.close();

    const reopenedCli = new CliAgentService(cliServiceOpts);
    const cliTotals = reopenedCli.getProjectTokenTotals('proj-z1');
    assert.equal(cliTotals.countedRuns, 2);
    assert.equal(cliTotals.deduplicatedRuns, 1);
    assert.equal(cliTotals.inputTokens, 600);
    assert.equal(cliTotals.outputTokens, 250);
    assert.equal(cliTotals.cachedInputTokens, 100);
    assert.equal(cliTotals.totalTokens, 950);
    assert.equal(cliTotals.latestQuotaWindow?.usedPercent, 45);

    const rawCliDisk = readFileSync(join(root, 'cli-agents', 'project-runs-v1.json'), 'utf8');
    assertNoBillingFields(rawCliDisk, 4.5);
    assert.equal(rawCliDisk.includes('cost'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
