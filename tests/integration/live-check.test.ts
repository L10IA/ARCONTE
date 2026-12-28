import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { projectCheck, proposeCheck } from '../../packages/core/src/live-check.ts';

function folder(t: TestContext, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-comprobar-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const scripts = (value: Record<string, string>) => ({ 'package.json': JSON.stringify({ scripts: value }) });

test('se propone la orden que el proyecto ya usa y, si no hay ninguna, nada', async t => {
  for (const [files, expected] of [
    [scripts({ test: 'vitest run' }), 'npm test'],
    [scripts({ test: 'echo "Error: no test specified" && exit 1', typecheck: 'tsc --noEmit' }), 'npm run typecheck'],
    [{ 'package.json': '\uFEFF' + JSON.stringify({ scripts: { test: 'node --test' } }) }, 'npm test'],
    [{ 'package.json': '{ "scripts": ' }, null],
    [{ 'package.json': '{ "scripts": null }' }, null],
    [{ 'Cargo.toml': '[package]' }, 'cargo test'],
    [{ 'go.mod': 'module a' }, 'go test ./...'],
    [{ 'pyproject.toml': '[project]\nname = "a"\n' }, null],
    [{ 'pyproject.toml': '[project]\n[tool.pytest.ini_options]\n' }, 'python -m pytest'],
    [{ 'pytest.ini': '', '.venv/Scripts/python.exe': '' }, '.venv\\Scripts\\python -m pytest'],
    [{ 'index.html': '' }, null],
  ] as const) assert.equal(await proposeCheck(folder(t, files as Record<string, string>)), expected, JSON.stringify(files));
});

test('la comprobación corre en la copia, con temporales propios y sin las credenciales del equipo', async t => {
  const root = folder(t, { 'ver.mjs': 'import { writeFileSync } from "node:fs"; writeFileSync("visto.json", JSON.stringify({ cwd: process.cwd(), env: process.env }));' });
  const temp = join(folder(t), 'temporal');
  process.env.ARCONTE_PRUEBA_SECRETA = 'no debe llegar';
  t.after(() => { delete process.env.ARCONTE_PRUEBA_SECRETA; });
  assert.deepEqual(await projectCheck('node "ver.mjs"', { temp }).run(root, new AbortController().signal), { state: 'passed' });
  const seen = JSON.parse(readFileSync(join(root, 'visto.json'), 'utf8')) as { cwd: string; env: Record<string, string> };
  assert.equal(seen.cwd.toLowerCase(), root.toLowerCase());
  assert.deepEqual([seen.env.TEMP, seen.env.CI, seen.env.ARCONTE_PRUEBA_SECRETA], [temp, '1', undefined]);
});

test('un fallo trae el final de la salida', async t => {
  const root = folder(t, { 'falla.mjs': 'console.log("x".repeat(20000)); console.error("suma: esperaba 4"); process.exit(3);' });
  const result = await projectCheck('node falla.mjs', { temp: join(root, 't') }).run(root, new AbortController().signal);
  assert.ok(result.state === 'failed' && result.output.length <= 8192 && result.output.endsWith('suma: esperaba 4'));
  assert.equal((await projectCheck('orden-que-no-existe', { temp: join(root, 't') }).run(root, new AbortController().signal)).state, 'failed');
});

test('si tarda demasiado o se cancela, termina con todo lo que abrió', async t => {
  const root = folder(t, {
    'padre.mjs': 'import { spawn } from "node:child_process"; spawn(process.execPath, ["hijo.mjs"], { stdio: "ignore" }); setInterval(() => {}, 1000);',
    'hijo.mjs': 'import { appendFileSync } from "node:fs"; setInterval(() => appendFileSync("latidos.txt", "."), 50);',
  });
  const beats = () => existsSync(join(root, 'latidos.txt')) ? readFileSync(join(root, 'latidos.txt'), 'utf8').length : 0;
  const alive = async () => { const before = beats(); await delay(400); return beats() > before; };

  assert.deepEqual(await projectCheck('node padre.mjs', { temp: join(root, 't'), limit: 1500 }).run(root, new AbortController().signal), { state: 'slow' });
  assert.ok(beats() > 0, 'El programa llegó a empezar.');
  assert.equal(await alive(), false);

  const stop = new AbortController();
  const running = projectCheck('node padre.mjs', { temp: join(root, 't') }).run(root, stop.signal);
  const start = beats();
  while (beats() === start) await delay(20);
  stop.abort();
  await running;
  assert.equal(await alive(), false);
});
