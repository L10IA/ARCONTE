import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';

// Ningún caso lanza OpenCode: el proceso hijo es un doble que termina en cuanto arranca.

function fakeSpawn(calls: string[][]) {
  return (_command: string, args: string[]) => {
    calls.push(args);
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => true;
    queueMicrotask(() => {
      (child.stdout as PassThrough).end();
      (child.stderr as PassThrough).end();
      child.emit('close', 0, null);
    });
    return child;
  };
}

function run(prompt: string, calls: string[][], extra: Record<string, unknown> = {}) {
  return runCliAgent({
    provider: 'opencode', executable: 'opencode.exe', cwd: tmpdir(), model: 'p/m', prompt,
    signal: new AbortController().signal, spawnProcess: fakeSpawn(calls), ...extra,
  });
}

test('F6-OC: el prompt de opencode run va después de "--" y nunca se interpreta como opción', async () => {
  for (const prompt of ['Resume el proyecto', '--share', '--file=secreto.txt', '-m', '—guion largo no es opción']) {
    const calls: string[][] = [];
    await run(prompt, calls);
    assert.equal(calls.length, 1, prompt);
    const args = calls[0]!;
    assert.equal(args.at(-1), prompt, 'el prompt sigue siendo el último argumento');
    assert.equal(args.at(-2), '--', `"--" separa el prompt de las opciones (${prompt})`);
    assert.equal(args.filter(arg => arg === '--').length, 1, 'un solo separador');
  }
});

test('F6-OC: --session y --file siguen antes del separador', async () => {
  const calls: string[][] = [];
  await run('Revisa el adjunto', calls, {
    sessionId: 'ses_abc123', fileAbsolutePath: tmpdir(),
  });
  const args = calls[0] ?? [];
  const separator = args.indexOf('--');
  assert.ok(separator > 0, 'hay separador');
  for (const flag of ['run', '--format', '--model']) {
    const at = args.indexOf(flag);
    assert.ok(at >= 0 && at < separator, `${flag} está antes del separador`);
  }
  for (const flag of ['--session', '--file']) {
    const at = args.indexOf(flag);
    if (at >= 0) assert.ok(at < separator, `${flag} está antes del separador`);
  }
});
