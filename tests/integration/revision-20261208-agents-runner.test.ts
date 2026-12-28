import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';
import { systemTaskkillPath, terminateCliProcessTree, type TaskkillRunner, type TerminableProcess } from '../../packages/agents/src/process-tree.ts';
import { quotaCheckpointPause } from '../../packages/core/src/quota-work.ts';

// Ningún caso lanza un CLI real ni taskkill: el proceso hijo y el terminador son dobles de prueba.

function fakeTarget(extra: Record<string, unknown> = {}) {
  const log: string[] = [];
  const child = { pid: 456, exitCode: null, signalCode: null, kill: () => { log.push('kill'); return true; }, ...extra } as TerminableProcess;
  return { child, log };
}

test('A-01: en Windows se termina el árbol con taskkill del sistema antes de señalar al proceso principal', () => {
  const { child, log } = fakeTarget();
  const calls: Array<{ executable: string; args: readonly string[] }> = [];
  const finishers: Array<(error: Error | null) => void> = [];
  const runTaskkill: TaskkillRunner = (executable, args, finish) => { log.push('taskkill'); calls.push({ executable, args }); finishers.push(finish); };

  terminateCliProcessTree(child, { platform: 'win32', systemRoot: 'D:\\Windows', runTaskkill });
  assert.deepEqual(log, ['taskkill'], 'el proceso principal sigue vivo mientras taskkill recorre el árbol');
  assert.equal(calls[0]!.executable, 'D:\\Windows\\System32\\taskkill.exe');
  assert.deepEqual(calls[0]!.args, ['/PID', '456', '/T', '/F']);

  finishers[0]!(null);
  finishers[0]!(null);
  assert.deepEqual(log, ['taskkill', 'kill'], 'después se señala una sola vez al proceso principal');
});

test('A-01: al informar del cierre no se exponen mensajes ni se interrumpe la señal directa',()=>{
  for(const [error,expected] of [[null,'ok'],[new Error('dato privado'),'error'],
    [Object.assign(new Error('privado'),{code:128}),128],[Object.assign(new Error('privado'),{killed:true}),'timeout']] as const){
    const {child,log}=fakeTarget();
    const observed:Array<string|number>=[];
    terminateCliProcessTree(child,{platform:'win32',runTaskkill:(_path,_args,done)=>{done(error);done(error);},
      onTaskkillResult:result=>{observed.push(result);throw new Error('observador');}});
    assert.deepEqual(observed,[expected]);
    assert.deepEqual(log,['kill']);
  }
});

test('A-01: si taskkill falla o no arranca queda la señal directa y nunca se lanza', () => {
  const failed = fakeTarget();
  terminateCliProcessTree(failed.child, { platform: 'win32', runTaskkill: (_exe, _args, finish) => finish(new Error('código 128')) });
  assert.deepEqual(failed.log, ['kill']);

  const unavailable = fakeTarget();
  assert.doesNotThrow(() => terminateCliProcessTree(unavailable.child, { platform: 'win32', runTaskkill: () => { throw new Error('ENOENT'); } }));
  assert.deepEqual(unavailable.log, ['kill']);

  const throwing = fakeTarget({ kill: () => { throw new Error('ESRCH'); } });
  assert.doesNotThrow(() => terminateCliProcessTree(throwing.child, { platform: 'linux' }));
  assert.doesNotThrow(() => terminateCliProcessTree(throwing.child, { platform: 'win32', runTaskkill: (_exe, _args, finish) => finish(null) }));
});

test('A-01: sin PID válido, fuera de Windows o con el proceso ya terminado no se invoca taskkill', () => {
  const never: TaskkillRunner = () => assert.fail('no debe invocarse taskkill');
  for (const [name, extra, platform] of [
    ['otra plataforma', {}, 'linux'],
    ['sin pid', { pid: undefined }, 'win32'],
    ['pid inválido', { pid: 0 }, 'win32'],
    ['pid no entero', { pid: 1.5 }, 'win32'],
    ['ya terminó', { exitCode: 0 }, 'win32'],
    ['terminó por señal', { signalCode: 'SIGTERM' }, 'win32'],
  ] as const) {
    const { child, log } = fakeTarget(extra);
    terminateCliProcessTree(child, { platform, runTaskkill: never });
    assert.deepEqual(log, ['kill'], name);
  }
});

test('A-01: la ruta de taskkill es absoluta y no depende de PATH ni de un SystemRoot dudoso', () => {
  assert.equal(systemTaskkillPath('C:\\Windows'), 'C:\\Windows\\System32\\taskkill.exe');
  for (const doubtful of ['', 'Windows', '..\\x', '\\\\servidor\\recurso', '\\\\?\\C:\\Windows', undefined]) {
    const resolved = systemTaskkillPath(doubtful as string | undefined);
    assert.match(resolved, /^[A-Za-z]:\\.*\\System32\\taskkill\.exe$/, String(doubtful));
  }
  assert.equal(systemTaskkillPath('Windows'), 'C:\\Windows\\System32\\taskkill.exe');
});

test('A-01/A-03: los ejecutores comparten el terminador de árbol y ya no señalan solo al proceso principal', () => {
  const read = (name: string) => readFileSync(new URL('../../packages/agents/src/' + name, import.meta.url), 'utf8');
  const runner = read('cli-agent-runner.ts');
  assert.ok(runner.includes("from './process-tree.ts'"));
  assert.ok(!/execFile\(\s*'taskkill'/.test(runner), 'taskkill no se resuelve por nombre');
  for (const name of ['codex-app-server.ts', 'acp-client.ts']) {
    const source = read(name);
    assert.ok(source.includes("from './process-tree.ts'"), name);
    assert.ok(source.includes('terminateCliProcessTree(this.child)'), name);
    assert.ok(!/this\.child\.kill\(/.test(source), name + ' no debe terminar solo el proceso principal');
  }
  assert.ok(!read('process-tree.ts').includes('mcp-bridges'), 'el terminador no depende de los puentes MCP');
});

function hangingChild() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  // Un descendiente conserva la tubería: la señal no produce `close`.
  let kills = 0;
  child.kill = () => { kills++; return true; };
  return { child, kills: () => kills };
}

test('A-02: una pausa de cuota sin `close` se resuelve tras un margen acotado y sin evidencia de cuota', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const provider of ['claude', 'gemini'] as const) {
    const ready = Promise.withResolvers<void>();
    const stop = new AbortController();
    const { child, kills } = hangingChild();
    const model = provider === 'gemini' ? 'gemini-fixture' : 'claude-fixture';
    let settled = false;
    const running = runCliAgent({ provider, model, executable: provider === 'gemini' ? 'agy.exe' : 'claude.exe',
      cwd: tmpdir(), prompt: 'Consulta', captureQuotaOutput: true, signal: stop.signal,
      spawnProcess: () => { ready.resolve(); return child; },
    }).then(result => { settled = true; return result; });
    await ready.promise;
    if (provider === 'claude') {
      (child.stdout as PassThrough).write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'ses-1', model }) + '\n');
      (child.stdout as PassThrough).write(JSON.stringify({ type: 'assistant', session_id: 'ses-1',
        message: { role: 'assistant', id: 'msg-1', model, content: [{ type: 'text', text: 'Hallazgo parcial' }] } }) + '\n');
    }
    await new Promise(resolve => setImmediate(resolve));

    stop.abort(quotaCheckpointPause);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(kills(), 1, provider);
    assert.equal(settled, false, provider + ': primero se espera el cierre del cliente');
    t.mock.timers.tick(4_999);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, provider + ': el margen aún no vence');
    t.mock.timers.tick(1);

    const result = await running;
    assert.equal(result.status, 'interrupted', provider);
    assert.equal(result.output, '', provider + ': sin evidencia de cuota');
    assert.equal(result.sessionId, null, provider);
    assert.equal(result.effectiveModel, undefined, provider);
    assert.match(result.message ?? '', /no confirmó la cancelación/, provider);
    // Un cierre tardío ya no cambia el resultado ni lanza.
    assert.doesNotThrow(() => child.emit('close', null));
  }
});

test('A-02: si el cliente cierra a tiempo se conserva la evidencia y el margen queda cancelado', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ready = Promise.withResolvers<void>();
  const stop = new AbortController();
  const { child } = hangingChild();
  const model = 'claude-fixture';
  const running = runCliAgent({ provider: 'claude', model, executable: 'claude.exe', cwd: tmpdir(), prompt: 'Consulta',
    captureQuotaOutput: true, signal: stop.signal, spawnProcess: () => { ready.resolve(); return child; } });
  await ready.promise;
  (child.stdout as PassThrough).write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'ses-1', model }) + '\n');
  (child.stdout as PassThrough).write(JSON.stringify({ type: 'assistant', session_id: 'ses-1',
    message: { role: 'assistant', id: 'msg-1', model, content: [{ type: 'text', text: 'Hallazgo parcial' }] } }) + '\n');
  await new Promise(resolve => setImmediate(resolve));

  stop.abort(quotaCheckpointPause);
  t.mock.timers.tick(1_000);
  child.emit('close', null);
  const result = await running;
  assert.equal(result.status, 'interrupted');
  assert.equal(result.output, 'Hallazgo parcial');
  assert.equal(result.sessionId, 'ses-1');
  // `finish` canceló el temporizador de respaldo: avanzar el reloj no dispara nada pendiente.
  assert.doesNotThrow(() => t.mock.timers.tick(60_000));
});
