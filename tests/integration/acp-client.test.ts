import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import {
  AcpClient, AcpProtocolError, AcpRequestTimeoutError, AcpRpcError, flattenConfigValues,
  type AcpClientOptions, type AcpConfigOption, type AcpUpdateEvent,
} from '../../packages/agents/src/acp-client.ts';

type Message = Record<string, any>;
const root = resolve('synthetic-acp-workspace');
const executable = resolve('synthetic-agy.exe');
const modelOptions = (selected = 'fast', reasoning = true): AcpConfigOption[] => [
  {
    id: 'model-choice', name: 'Model', category: 'model', type: 'select', currentValue: selected,
    options: [{ group: 'native', name: 'Native', options: [{ value: 'fast', name: 'Fast' }, { value: 'orchestrator', name: 'Orchestrator (Fixture)' }] }],
  },
  ...(reasoning ? [{ id: 'effort-choice', name: 'Thinking', category: 'thought_level', type: 'select' as const, currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }] }] : []),
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Ask' }] },
];

class FakeProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  readonly sent: Message[] = [];
  killed = false;
  exited = false;
  autoExit = true;
  respond?: (message: Message) => void;
  capabilities: Record<string, unknown> = { loadSession: true, sessionCapabilities: { resume: {}, close: {} } };

  constructor() {
    super();
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        const message: Message = JSON.parse(String(chunk));
        this.sent.push(message);
        callback();
        queueMicrotask(() => this.handle(message));
      },
      final: (callback) => { callback(); if (this.autoExit) queueMicrotask(() => this.exit(0)); },
    });
  }

  handle(message: Message): void {
    if (this.exited) return;
    if (message.method === 'initialize') {
      this.result(message.id, { protocolVersion: 1, agentCapabilities: this.capabilities, agentInfo: { name: 'Synthetic ACP', version: 'test' } });
    } else if (message.method === 'session/new') {
      this.result(message.id, { sessionId: 'session-a', configOptions: modelOptions() });
    } else if (message.method === 'session/set_config_option' && !this.respond) {
      this.result(message.id, { configOptions: modelOptions(message.params.value, message.params.value !== 'orchestrator') });
    } else if (message.method === 'session/close') this.result(message.id, {});
    else this.respond?.(message);
  }

  server(message: Message): void { this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); }
  result(id: unknown, result: unknown): void { this.server({ id, result }); }
  failure(id: unknown, code: number, message: string): void { this.server({ id, error: { code, message } }); }
  update(update: Record<string, unknown>, sessionId = 'session-a'): void { this.server({ method: 'session/update', params: { sessionId, update } }); }
  permission(id: number | string, sessionId = 'session-a'): void {
    this.server({ id, method: 'session/request_permission', params: {
      sessionId, toolCall: { toolCallId: 'tool-a', title: 'Write synthetic output', kind: 'edit', locations: [{ path: resolve(root, 'output.md') }] },
      options: [{ optionId: 'allow-a', name: 'Allow once', kind: 'allow_once' }, { optionId: 'deny-a', name: 'Reject', kind: 'reject_once' }],
    } });
  }
  kill(): boolean { this.killed = true; this.exit(null, 'SIGTERM'); return true; }
  exit(code: number | null, signal: string | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}

function fixture(options: Partial<AcpClientOptions> = {}): { client: AcpClient; process: FakeProcess; launch: { args?: readonly string[] } } {
  const process = new FakeProcess();
  const launch: { args?: readonly string[] } = {};
  const client = new AcpClient({
    executablePath: executable, cwd: root, requestTimeoutMs: 500, promptTimeoutMs: 500,
    permissionTimeoutMs: 500, shutdownTimeoutMs: 50,
    spawnProcess: (file, args, cwd, env) => {
      assert.equal(file, executable); assert.equal(cwd, root); launch.args = args;
      assert.equal(Object.keys(env).some(key => key.toUpperCase() === 'CODEX_HOME'), false);
      return process as unknown as ChildProcessWithoutNullStreams;
    },
    ...options,
  });
  return { client, process, launch };
}

const turn = () => new Promise<void>((resolveTurn) => setImmediate(resolveTurn));

test('negotiates v1 and replaces dynamic model configuration without a static model catalog', async (t) => {
  const protocol: { direction: string; message: Record<string, unknown> }[] = [];
  const { client, process, launch } = fixture({ onProtocol: (direction, message) => protocol.push({ direction, message }) });
  t.after(() => client.dispose());
  const init = await client.start();
  assert.equal(init.agentInfo?.version, 'test');
  assert.deepEqual(launch.args, ['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false']);
  assert.deepEqual(process.sent[0]?.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.equal(process.sent[0]?.params.clientInfo.name, 'arconte');
  const initial = await client.newSession();
  assert.equal(initial.confirmedModel, 'fast');
  assert.equal(initial.requestedModel, undefined);
  assert.deepEqual(flattenConfigValues(initial.configOptions[0]!).map((x) => x.value), ['fast', 'orchestrator']);
  const selected = await client.selectModel(initial.sessionId, 'orchestrator');
  assert.equal(selected.requestedModel, 'orchestrator');
  assert.equal(selected.confirmedModel, 'orchestrator');
  assert.equal(selected.configOptions.some((option) => option.category === 'thought_level'), false);
  selected.configOptions.length = 0;
  assert.equal(client.getSession(initial.sessionId).configOptions.length, 2);
  assert.deepEqual(process.sent.find((x) => x.method === 'session/set_config_option')?.params, { sessionId: initial.sessionId, configId: 'model-choice', value: 'orchestrator' });
  assert.equal(protocol.some((entry) => entry.direction === 'server'), true);
});

test('missing and rejected model selections stay explicit and never fall back for a prompt', async (t) => {
  const { client, process } = fixture();
  t.after(() => client.dispose());
  const session = await client.newSession();
  await assert.rejects(client.selectModel(session.sessionId, 'missing'), /current catalog/);
  assert.equal(client.getSession(session.sessionId).requestedModel, 'missing');
  assert.equal(client.getSession(session.sessionId).confirmedModel, 'fast');
  await assert.rejects(client.prompt(session.sessionId, 'Synthetic task'), /not confirmed/);
  assert.equal(process.sent.some((x) => x.method === 'session/prompt'), false);
  process.respond = (message) => process.failure(message.id, -32602, 'Rejected synthetic model');
  await assert.rejects(client.selectModel(session.sessionId, 'orchestrator'), (error) => error instanceof AcpRpcError && error.code === -32602);
  await assert.rejects(client.prompt(session.sessionId, 'Synthetic task'), /not confirmed/);
  assert.equal(client.getSession(session.sessionId).confirmedModel, 'fast');
  assert.equal(process.sent.filter((x) => x.method === 'session/set_config_option').length, 1);
});

test('a mismatched server confirmation blocks inference until explicit recovery', async (t) => {
  const { client, process } = fixture();
  t.after(() => client.dispose());
  await client.newSession();
  process.respond = (message) => process.result(message.id, { configOptions: modelOptions('fast') });
  await assert.rejects(client.selectModel('session-a', 'orchestrator'), /did not confirm/);
  assert.equal(client.getSession('session-a').interrupted, true);
  await assert.rejects(client.prompt('session-a', 'Synthetic task'), /explicit recovery/);
});

test('streams updates and rejects permission requests by default; client filesystem stays unavailable', async (t) => {
  const updates: AcpUpdateEvent[] = [];
  const { client, process } = fixture({ onUpdate: (event) => updates.push(event) });
  t.after(() => client.dispose());
  await client.newSession();
  let promptId: unknown;
  process.respond = (message) => {
    if (message.method === 'session/prompt') {
      promptId = message.id;
      process.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Synthetic answer' } });
      process.update({ sessionUpdate: 'tool_call', toolCallId: 'tool-a', status: 'pending' });
      process.permission('permission-a');
      process.server({ id: 'fs-request', method: 'fs/write_text_file', params: { path: '/outside', content: 'must not write' } });
    } else if (message.id === 'permission-a') process.result(promptId, { stopReason: 'end_turn' });
  };
  assert.deepEqual(await client.prompt('session-a', 'Synthetic task'), { stopReason: 'end_turn' });
  await turn();
  assert.equal(updates.length, 2);
  assert.deepEqual(process.sent.find((x) => x.id === 'permission-a')?.result, { outcome: { outcome: 'cancelled' } });
  assert.equal(process.sent.find((x) => x.id === 'fs-request')?.error.code, -32601);
});

test('accepts only explicit offered permission options and denies forged options', async (t) => {
  let decision = 'allow-a';
  const { client, process } = fixture({ onPermission: (request) => {
    assert.equal(request.toolCall.kind, 'edit');
    assert.equal(request.sessionId, 'session-a');
    return decision;
  } });
  t.after(() => client.dispose());
  await client.newSession();
  let promptId: unknown;
  let permission = 100;
  process.respond = (message) => {
    if (message.method === 'session/prompt') { promptId = message.id; process.permission(++permission); }
    else if (message.id === permission) process.result(promptId, { stopReason: 'end_turn' });
  };
  await client.prompt('session-a', 'Synthetic edit');
  assert.deepEqual(process.sent.find((x) => x.id === 101)?.result, { outcome: { outcome: 'selected', optionId: 'allow-a' } });
  decision = 'forged-allow';
  await client.prompt('session-a', 'Synthetic edit');
  assert.deepEqual(process.sent.find((x) => x.id === 102)?.result, { outcome: { outcome: 'cancelled' } });
});

test('new and resumed ACP sessions recheck the broker after asynchronous initialization and before sharing cwd', async t => {
  const { client, process } = fixture();
  t.after(() => client.dispose());
  const revoked = () => { throw new Error('grant expired'); };
  await assert.rejects(client.newSession(undefined, revoked), /grant expired/);
  await assert.rejects(client.resumeSession('previous', undefined, revoked), /grant expired/);
  assert.deepEqual(process.sent.filter(message => message.method === 'session/new' || message.method === 'session/resume'), []);
});

test('a broker permit that no longer holds at the protocol write returns cancelled', async t => {
  let checks = 0;
  const { client, process } = fixture({ onPermission: () => ({
    optionId: 'allow-a', verify() { checks++; throw new Error('target changed'); },
  }) });
  t.after(() => client.dispose());
  await client.newSession();
  let promptId: unknown;
  process.respond = message => {
    if (message.method === 'session/prompt') { promptId = message.id; process.permission('read-check'); }
    else if (message.id === 'read-check') process.result(promptId, { stopReason: 'end_turn' });
  };
  await client.prompt('session-a', 'Synthetic request');
  assert.equal(checks, 1);
  assert.deepEqual(process.sent.find(message => message.id === 'read-check')?.result, { outcome: { outcome: 'cancelled' } });
});

test('cancellation immediately cancels permissions, ignores late approval, and waits for actual stopReason', async (t) => {
  let lateApprove!: (value: string) => void;
  let signal: AbortSignal | undefined;
  const { client, process } = fixture({ onPermission: (_request, incomingSignal) => {
    signal = incomingSignal;
    return new Promise<string>((resolveDecision) => { lateApprove = resolveDecision; });
  } });
  t.after(() => client.dispose());
  await client.newSession();
  let promptId: unknown;
  process.respond = (message) => {
    if (message.method === 'session/prompt') { promptId = message.id; process.permission('waiting'); }
  };
  let settled = false;
  const pending = client.prompt('session-a', 'Synthetic task').finally(() => { settled = true; });
  await turn();
  client.cancel('session-a');
  assert.equal(signal?.aborted, true);
  assert.equal(settled, false);
  assert.deepEqual(process.sent.find((x) => x.id === 'waiting')?.result, { outcome: { outcome: 'cancelled' } });
  const cancel = process.sent.find((x) => x.method === 'session/cancel');
  assert.deepEqual(cancel, { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'session-a' } });
  lateApprove('allow-a');
  process.permission('late-permission');
  await turn();
  assert.equal(process.sent.filter((x) => x.id === 'waiting').length, 1);
  assert.deepEqual(process.sent.find((x) => x.id === 'late-permission')?.result, { outcome: { outcome: 'cancelled' } });
  process.result(promptId, { stopReason: 'cancelled' });
  assert.deepEqual(await pending, { stopReason: 'cancelled' });
});

test('a turn timeout requests cancellation and cannot be silently retried', async (t) => {
  const { client, process } = fixture({ promptTimeoutMs: 20 });
  t.after(() => client.dispose());
  await client.newSession();
  await assert.rejects(client.prompt('session-a', 'Synthetic task'), /timed out: session\/prompt/);
  assert.equal(process.sent.some((x) => x.method === 'session/cancel'), true);
  assert.equal(client.getSession('session-a').interrupted, true);
  assert.equal(process.killed, true);
  await assert.rejects(client.prompt('session-a', 'Retry'), /explicit recovery/);
  assert.equal(process.sent.filter((x) => x.method === 'session/prompt').length, 1);
});

test('cancellation that never settles is interrupted and the child is stopped after its deadline', async (t) => {
  const { client, process } = fixture({ cancelTimeoutMs: 20 });
  t.after(() => client.dispose());
  await client.newSession();
  const pending = client.prompt('session-a', 'Synthetic task');
  const rejected = assert.rejects(pending, /cancellation was not confirmed/);
  client.cancel('session-a');
  assert.equal(process.killed, false);
  await rejected;
  assert.equal(client.getSession('session-a').interrupted, true);
  assert.equal(process.killed, true);
});

test('disconnect rejects in-flight work; disposal closes without killing a responsive child', async () => {
  const { client, process } = fixture();
  await client.newSession();
  const pending = client.prompt('session-a', 'Synthetic task');
  const rejected = assert.rejects(pending, /ACP process exited/);
  process.exit(7);
  await rejected;
  assert.equal(client.getSession('session-a').interrupted, true);
  await client.dispose();
  const healthy = fixture();
  await healthy.client.newSession();
  assert.equal(await healthy.client.closeSession('session-a'), true);
  await healthy.client.dispose();
  assert.equal(healthy.process.killed, false);
  assert.equal(healthy.process.exited, true);
});

test('dispose resolves a pending permission as cancelled and rejects the outstanding turn', async () => {
  const { client, process } = fixture({ onPermission: () => new Promise(() => {}) });
  await client.newSession();
  process.respond = (message) => { if (message.method === 'session/prompt') process.permission('shutdown-permission'); };
  const pending = client.prompt('session-a', 'Synthetic task');
  const rejected = assert.rejects(pending, /disposed/);
  await turn();
  await client.dispose();
  await rejected;
  assert.deepEqual(process.sent.find((x) => x.id === 'shutdown-permission')?.result, { outcome: { outcome: 'cancelled' } });
  await assert.rejects(client.newSession(), /disposed/);
});

test('dispose completes cleanup when cancellation cannot use the closed transport', async (t) => {
  const { client, process } = fixture();
  t.after(async () => { process.exit(0); await client.dispose().catch(() => {}); });
  await client.newSession();
  const pending = client.prompt('session-a', 'Synthetic task').catch((error: unknown) => error);
  await turn();
  process.stdin.destroy();
  const disposal = client.dispose();
  assert.equal(client.dispose(), disposal);
  await disposal;
  assert.match(String(await pending), /ACP transport is closed/);
  assert.equal(process.killed, true);
  assert.equal(process.exited, true);
  assert.equal(client.getSession('session-a').interrupted, true);
  await assert.rejects(client.newSession(), /disposed/);
});

test('a prompt deadline retains its original error when cancellation transport is closed', async (t) => {
  const { client, process } = fixture({ promptTimeoutMs: 100 });
  t.after(async () => { process.exit(0); await client.dispose().catch(() => {}); });
  await client.newSession();
  const pending = client.prompt('session-a', 'Synthetic task').catch((error: unknown) => error);
  await turn();
  process.stdin.destroy();
  const error = await pending;
  assert.ok(error instanceof AcpRequestTimeoutError);
  assert.equal(error.method, 'session/prompt');
  assert.equal(client.getSession('session-a').interrupted, true);
  assert.equal(process.killed, true);
  await assert.rejects(client.prompt('session-a', 'Retry'), /explicit recovery/);
  assert.equal(process.sent.filter((message) => message.method === 'session/prompt').length, 1);
});

test('explicit cancellation stops the child and settles the turn when transport is closed', async (t) => {
  const { client, process } = fixture();
  t.after(async () => { process.exit(0); await client.dispose().catch(() => {}); });
  await client.newSession();
  const pending = client.prompt('session-a', 'Synthetic task').catch((error: unknown) => error);
  await turn();
  process.stdin.destroy();
  assert.throws(() => client.cancel('session-a'), /ACP transport is closed/);
  assert.equal(process.killed, true);
  assert.match(String(await pending), /ACP transport is closed/);
  assert.equal(client.getSession('session-a').interrupted, true);
});

test('dispose still requires confirmed process termination after cancellation fails', async (t) => {
  const { client, process } = fixture({ shutdownTimeoutMs: 10 });
  t.after(async () => { process.exit(0); await client.dispose().catch(() => {}); });
  await client.newSession();
  process.autoExit = false;
  process.kill = () => { process.killed = true; return true; };
  const pending = client.prompt('session-a', 'Synthetic task').catch((error: unknown) => error);
  await turn();
  process.stdin.destroy();
  await assert.rejects(client.dispose(), /did not confirm termination/);
  assert.match(String(await pending), /ACP transport is closed/);
  assert.equal(process.killed, true);
  assert.equal(process.exited, false);
  await assert.rejects(client.newSession(), /disposed/);
});

test('history recovery follows advertised capabilities, retaining replay before the load response', async (t) => {
  const updates: AcpUpdateEvent[] = [];
  const { client, process } = fixture({ onUpdate: (event) => updates.push(event) });
  t.after(() => client.dispose());
  process.respond = (message) => {
    if (message.method === 'session/load') {
      process.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Saved synthetic history' } }, 'saved-session');
      process.result(message.id, { configOptions: modelOptions('orchestrator', false) });
    } else if (message.method === 'session/resume') process.result(message.id, { configOptions: modelOptions() });
  };
  const loaded = await client.loadSession('saved-session');
  assert.equal(loaded.sessionId, 'saved-session');
  assert.equal(loaded.confirmedModel, 'orchestrator');
  assert.equal(updates.length, 1);
  assert.deepEqual(process.sent.find((x) => x.method === 'session/load')?.params, { sessionId: 'saved-session', cwd: root, mcpServers: [] });
  await client.resumeSession('resume-session');
  assert.equal(updates.length, 1);
  const unsupported = fixture();
  t.after(() => unsupported.client.dispose());
  unsupported.process.capabilities = {};
  await assert.rejects(unsupported.client.loadSession('saved'), /does not support/);
  await assert.rejects(unsupported.client.resumeSession('saved'), /does not support/);
  const session = await unsupported.client.newSession();
  assert.equal(await unsupported.client.closeSession(session.sessionId), false);
  assert.equal(unsupported.process.sent.some((x) => ['session/load', 'session/resume', 'session/close'].includes(x.method)), false);
});

test('arbitrary UTF-8 chunk boundaries preserve content; stderr never enters JSON-RPC parsing', async (t) => {
  const updates: AcpUpdateEvent[] = [];
  const stderr: string[] = [];
  const { client, process } = fixture({ onUpdate: (event) => updates.push(event), onStderr: (text) => stderr.push(text) });
  t.after(() => client.dispose());
  await client.newSession();
  const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'session-a', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Sí, revisión 🧪' } },
  } }) + '\n');
  for (const byte of bytes) process.stdout.write(Buffer.from([byte]));
  process.stderr.write('Synthetic diagnostic, not JSON');
  assert.deepEqual(updates[0]?.update.content, { type: 'text', text: 'Sí, revisión 🧪' });
  assert.deepEqual(stderr, ['Synthetic diagnostic, not JSON']);
});

test('invalid stdout and oversized frames terminate the transport and reject pending calls', async () => {
  const bad = fixture();
  await bad.client.newSession();
  const pending = bad.client.prompt('session-a', 'Synthetic task');
  const rejected = assert.rejects(pending, /JSON/);
  bad.process.stdout.write('not JSON\n');
  await rejected;
  assert.equal(bad.process.killed, true);
  await bad.client.dispose();
  const large = fixture({ maxMessageBytes: 2048 });
  await large.client.newSession();
  const largePending = large.client.prompt('session-a', 'Synthetic task');
  const largeRejected = assert.rejects(largePending, /message limit/);
  large.process.stdout.write('x'.repeat(2049));
  await largeRejected;
  assert.equal(large.process.killed, true);
  await large.client.dispose();
});

test('a spontaneous model substitution cancels the active turn instead of silently continuing', async (t) => {
  const errors: Error[] = [];
  const { client, process } = fixture({ onError: (error) => errors.push(error) });
  t.after(() => client.dispose());
  await client.newSession();
  await client.selectModel('session-a', 'orchestrator');
  let promptId: unknown;
  process.respond = (message) => {
    if (message.method === 'session/prompt') {
      promptId = message.id;
      process.update({ sessionUpdate: 'config_option_update', configOptions: modelOptions('fast') });
    } else if (message.method === 'session/cancel') process.result(promptId, { stopReason: 'cancelled' });
  };
  await assert.rejects(client.prompt('session-a', 'Synthetic task'), /model changed/);
  assert.equal(errors.some((error) => error instanceof AcpProtocolError && /model changed/.test(error.message)), true);
  assert.equal(client.getSession('session-a').requestedModel, 'orchestrator');
  assert.equal(client.getSession('session-a').confirmedModel, 'fast');
  await assert.rejects(client.prompt('session-a', 'Retry'), /explicit recovery/);
});

test('failure to persist a streamed update stops the agent instead of allowing unrecorded effects', async (t) => {
  const { client, process } = fixture({ onUpdate: () => { throw new Error('Synthetic storage failure'); } });
  t.after(() => client.dispose());
  await client.newSession();
  process.respond = (message) => {
    if (message.method === 'session/prompt') process.update({ sessionUpdate: 'tool_call', toolCallId: 'tool-a' });
  };
  await assert.rejects(client.prompt('session-a', 'Synthetic task'), /Synthetic storage failure/);
  assert.equal(process.killed, true);
});

test('a timed-out configuration is uncertain and requires recovery', async (t) => {
  const { client, process } = fixture({ requestTimeoutMs: 20 });
  t.after(() => client.dispose());
  await client.newSession();
  process.respond = () => {};
  await assert.rejects(client.setConfigOption('session-a', 'effort-choice', 'medium'), /timed out/);
  await assert.rejects(client.prompt('session-a', 'Synthetic task'), /explicit recovery/);
});
