import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { signInClient } from '../../packages/agents/src/client-sign-in.ts';
import type { LiveProvider } from '../../packages/contracts/src/live-chat.ts';

function lab(t: { after(run: () => void): void }) {
  const cwd = mkdtempSync(join(tmpdir(), 'arconte-acceso-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const calls: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const run = (provider: LiveProvider, file: string, code: number | null, signal = new AbortController().signal, extra = {}) => {
    const executable = join(cwd, file);
    copyFileSync(join(process.env.SystemRoot!, 'System32', 'where.exe'), executable);
    return signInClient({ provider, executable, cwd, signal, ...extra, start(command, args, env) {
      calls.push({ command, args, env });
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, pid: undefined, kill: () => true }) as unknown as ChildProcess;
      setImmediate(() => child.emit('close', code));
      return child;
    } });
  };
  return { calls, run, cwd };
}

test('Claude Code y Codex abren su propio inicio de sesión, sin claves ni sesión de otra aplicación', async t => {
  const { calls, run } = lab(t);
  const keys = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY'], before = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; }));
  for (const key of keys) process.env[key] = 'x';
  await run('claude-code', 'claude.exe', 0);
  await run('codex', 'codex.exe', 0, undefined, { codexHome: 'C:\\casa' });
  assert.deepEqual(calls.map(({ command, args }) => [basename(command), args]), [['claude.exe', ['auth', 'login']], ['codex.exe', ['login']]]);
  for (const { env } of calls) assert.deepEqual(keys.filter(key => key in env), []);
  assert.equal(calls[1]!.env.CODEX_HOME, 'C:\\casa');
});

test('los clientes que preguntan en su consola se abren en su ventana, con argumentos fijos', async t => {
  const { calls, run, cwd } = lab(t);
  await run('opencode', 'opencode-cli.exe', 0);
  await run('antigravity', 'agy.exe', 1);
  assert.deepEqual(calls.map(({ env }) => [env.ARCONTE_CLIENT, env.ARCONTE_CLIENT_ARGS]), [[join(cwd, 'opencode-cli.exe'), 'auth login'], [join(cwd, 'agy.exe'), '']]);
  for (const { command, args } of calls) {
    assert.match(command, /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    assert.ok(!args.join(' ').includes(cwd), 'La ruta no entra en el texto de la orden.');
  }
});

test('si no se termina, se dice; cancelar no se confunde con un fallo; otro programa no se abre', async t => {
  const { calls, run } = lab(t);
  await assert.rejects(run('claude-code', 'claude.exe', 1), /No se completó el inicio de sesión/);
  const gone = AbortSignal.abort();
  await assert.rejects(run('claude-code', 'claude.exe', 0, gone), { name: 'AbortError' });
  await assert.rejects(run('claude-code', 'otro.exe', 0), /No encontramos el programa/);
  assert.equal(calls.length, 1);
});
