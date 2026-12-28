import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  applyProviderDefaults,
  createStdioMcpClient,
  parseCliInvocation,
  resolveCodexBinaryPath,
  runMcpCallCli,
} from '../../packages/mcp-bridges/src/mcp-call-cli.mjs';

const SOURCE = join(import.meta.dirname, '..', '..', 'packages', 'mcp-bridges', 'src', 'mcp-call-cli.mjs');

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0)));
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit('close', null));
    return true;
  };
  return child;
}

function worktree(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-fase6-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.git'));
  return root;
}

test('Fase 6 · los valores por defecto de Codex no activan multiAgent ni el nivel fast', () => {
  assert.deepEqual(applyProviderDefaults('codex', 'codex_ask', { prompt: 'x' }), {
    prompt: 'x',
    model: 'gpt-6.2-astra',
    reasoningEffort: 'ultra',
  });
  assert.deepEqual(applyProviderDefaults('codex', 'codex_review', { uncommitted: true }), {
    uncommitted: true,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'ultra',
  });
  // Quien los pide de forma expresa los conserva.
  assert.deepEqual(
    applyProviderDefaults('codex', 'codex_ask', { prompt: 'x', multiAgent: true, serviceTier: 'fast' }),
    { prompt: 'x', multiAgent: true, serviceTier: 'fast', model: 'gpt-6.2-astra', reasoningEffort: 'ultra' },
  );
});

test('Fase 6 · el servidor MCP se lanza en solo lectura salvo petición expresa', async () => {
  const launches = [];
  const spawnProcess = (command, args, options) => {
    launches.push({ command, args, options });
    return fakeChild();
  };
  const readOnly = createStdioMcpClient({ serverPath: 'server.mjs', projectRoot: 'C:\\raiz', spawnProcess });
  const readWrite = createStdioMcpClient({ serverPath: 'server.mjs', projectRoot: 'C:\\raiz', access: 'read-write', spawnProcess });
  await readOnly.close();
  await readWrite.close();

  const accessOf = launch => launch.args[launch.args.indexOf('--access') + 1];
  assert.equal(accessOf(launches[0]), 'read-only');
  assert.equal(accessOf(launches[1]), 'read-write');
  assert.throws(
    () => createStdioMcpClient({ serverPath: 'server.mjs', projectRoot: 'C:\\raiz', access: 'todo', spawnProcess }),
    /access/i,
  );
});

test('Fase 6 · una línea de salida sin fin corta la llamada en lugar de acumular memoria', async () => {
  const child = fakeChild();
  const client = createStdioMcpClient({
    serverPath: 'server.mjs',
    projectRoot: 'C:\\raiz',
    spawnProcess: () => child,
    maxLineBytes: 1024,
  });
  const pending = client.callTool('codex_quota', {});
  const rejected = assert.rejects(pending, /supera el límite/);
  child.stdout.write('x'.repeat(600));
  child.stdout.write('x'.repeat(600));
  await rejected;
  assert.equal(child.killed, true);
  await client.close();
});

test('Fase 6 · una respuesta dentro del límite se sigue entregando', async () => {
  const child = fakeChild();
  const client = createStdioMcpClient({
    serverPath: 'server.mjs',
    projectRoot: 'C:\\raiz',
    spawnProcess: () => child,
    maxLineBytes: 1024,
  });
  child.stdin.on('data', chunk => {
    const { id } = JSON.parse(String(chunk));
    // Varias líneas cortas seguidas no cuentan como una sola línea larga.
    child.stdout.write(`${'\n'.repeat(4)}${JSON.stringify({ jsonrpc: '2.0', id: 'otra', result: { relleno: 'y'.repeat(700) } })}\n`);
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { structuredContent: { ok: true, relleno: 'z'.repeat(700) } } })}\n`);
  });
  const result = await client.callTool('codex_quota', {});
  assert.equal(result.structuredContent.ok, true);
  await client.close();
});

test('Fase 6 · la invocación exige una raíz expresa que sea la del worktree', t => {
  const root = worktree(t);
  const plain = mkdtempSync(join(tmpdir(), 'arconte-fase6-sin-git-'));
  t.after(() => rmSync(plain, { recursive: true, force: true }));

  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '{}'], {}), /--project-root/);
  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '{}', '--project-root', plain], {}), /worktree/);
  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '{}', '--project-root', 'relativa'], {}), /absoluta/);

  const byFlag = parseCliInvocation(['codex', 'codex_ask', '{"prompt":"x"}', '--project-root', root], {});
  assert.equal(byFlag.projectRoot.toLowerCase(), root.toLowerCase());
  assert.equal(byFlag.access, 'read-only');
  assert.equal(byFlag.rawArgsInput, '{"prompt":"x"}');

  const byEnv = parseCliInvocation(['claude', 'claude_ask'], { ARCONTE_MCP_PROJECT_ROOT: root });
  assert.equal(byEnv.projectRoot.toLowerCase(), root.toLowerCase());
  assert.equal(byEnv.rawArgsInput, undefined);
});

test('Fase 6 · la escritura solo se concede con la opción expresa, nunca por entorno', t => {
  const root = worktree(t);
  const granted = parseCliInvocation(['codex', 'codex_ask', '--access', 'read-write', '--project-root', root, '-'], {});
  assert.equal(granted.access, 'read-write');
  assert.equal(granted.rawArgsInput, '-');

  const fromEnv = parseCliInvocation(['codex', 'codex_ask', '--project-root', root], { ARCONTE_MCP_ACCESS: 'read-write' });
  assert.equal(fromEnv.access, 'read-only');

  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '--access', 'todo', '--project-root', root], {}), /--access/);
  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '--project-root'], {}), /--project-root/);
  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '--otra', 'x', '--project-root', root], {}), /Uso:/);
  assert.throws(() => parseCliInvocation(['codex', 'codex_ask', '{}', '{}', '--project-root', root], {}), /Uso:/);
  assert.throws(() => parseCliInvocation(['codex'], {}), /Uso:/);
});

test('Fase 6 · runMcpCallCli no adivina la raíz y pasa el acceso al cliente', async t => {
  const root = worktree(t);
  await assert.rejects(
    runMcpCallCli({ provider: 'claude', toolName: 'claude_ask', rawArgs: { prompt: 'x' }, createClient: () => { throw new Error('no debe lanzarse'); } }),
    /projectRoot es obligatorio/,
  );

  const seen = [];
  const createClient = options => {
    seen.push(options);
    return {
      initialize: async () => {},
      close: async () => {},
      callTool: async () => ({ content: [{ type: 'text', text: 'LISTO' }], structuredContent: { ok: true } }),
    };
  };
  const base = { provider: 'claude', toolName: 'claude_ask', rawArgs: { prompt: 'x' }, projectRoot: root, diagnosticsDir: join(root, 'diag'), createClient };
  const first = await runMcpCallCli(base);
  const second = await runMcpCallCli({ ...base, access: 'read-write' });
  assert.equal(first.exitCode, 0);
  assert.equal(second.exitCode, 0);
  assert.equal(seen[0].access, 'read-only');
  assert.equal(seen[1].access, 'read-write');
});

test('Fase 6 · el código no trae rutas fijas del equipo ni de una versión instalada', () => {
  const text = readFileSync(SOURCE, 'utf8');
  assert.doesNotMatch(text, /WindowsApps/);
  assert.doesNotMatch(text, /OneDrive/);
  assert.doesNotMatch(text, /Documents/);
});

test('Fase 6 · Codex busca solo en el PATH que recibe y da prioridad a CODEX_BIN', t => {
  const home = mkdtempSync(join(tmpdir(), 'arconte-fase6-path-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const fromPath = join(bin, 'codex.exe');
  const explicit = join(home, 'codex.exe');
  writeFileSync(fromPath, 'fixture');
  writeFileSync(explicit, 'fixture');
  assert.equal(resolveCodexBinaryPath({ PATH: bin }, home), fromPath);
  if (process.platform === 'win32') assert.equal(resolveCodexBinaryPath({ Path: bin }, home), fromPath);
  assert.equal(resolveCodexBinaryPath({ PATH: bin, CODEX_BIN: explicit }, home), explicit);
  assert.equal(resolveCodexBinaryPath({}, home), null);
});

test('Fase 6 · sin CODEX_BIN ni instalación localizable no se inventa un ejecutable', t => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'arconte-fase6-home-'));
  t.after(() => rmSync(emptyHome, { recursive: true, force: true }));
  assert.equal(resolveCodexBinaryPath({ PATH: '', LOCALAPPDATA: emptyHome }, emptyHome), null);
});
