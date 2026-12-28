import assert from 'node:assert/strict';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { prepareWorkEffect, readWorkSource, type WorkEffect } from '../../packages/core/src/chat-work-effects.ts';

function project(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-efectos-'));
  const root = join(base, 'proyecto');
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

const signal = () => new AbortController().signal;
const jsAvailable = process.allowedNodeEnvironmentFlags.has('--allow-net');

test('Chat · fuente UTF-8 y escritura de un solo uso con bytes exactos, sin heredar cambios en el objeto', async t => {
  const root = project(t);
  const path = 'Reseña.txt';
  const content = '\uFEFFHola ñ\r\n';
  const effect: WorkEffect = { kind: 'write', path, content };
  const create = prepareWorkEffect(root, effect);
  assert.equal(create.before, null);
  assert.equal(existsSync(join(root, path)), false);
  effect.content = 'otro valor';
  effect.path = '../fuera.txt';
  await create.apply(signal());
  assert.deepEqual(readFileSync(join(root, path)), Buffer.from(content));
  await assert.rejects(create.apply(signal()), /utilizó/);
  const input = readWorkSource(root, path);
  assert.equal(input.content, content);
  const write = prepareWorkEffect(root, { kind: 'write', path, content: 'Otro resultado' });
  assert.equal(write.before, content);
  assert.deepEqual(readdirSync(root), [path]);
  write.verify();
  input.verify();
  await write.apply(signal());
  assert.equal(readFileSync(join(root, path), 'utf8'), 'Otro resultado');
  assert.throws(input.verify);
  assert.deepEqual(readdirSync(root), [path]);
});

test('Chat · solo rutas relativas locales, sin secretos, perfiles, alias, carpetas ocultas o dependencias', t => {
  const root = project(t);
  for (const path of [
    '', '../salida.ts', 'a/../../fuera.ts', '/fuera.md', 'D:/x.js', 'a\\..\\b.ts', 'a/./b.jsx', 'a//b.css', 'a.ts:ads.txt',
    'con.js', 'LPT¹.txt', 'PRN .md', 'GIT~1/f.md', 'a\u202ef.ts', 'a\0.ts', 'a. /b.css', '.oculto.md',
    '.env', '.env.production.txt', '.codex/PROJECT.md', 'auth.json', 'perfil/.ssh/config.json',
    'id_rsa.txt', 'private.key', 'private.md', 'credentials.json', 'session-token.txt', 'arconte.json',
    'profiles/default.json', 'apiKey.json', 'accessToken.json', 'privateKey.txt', 'perfil.json',
    'package-lock.json', 'node_modules/demo.js', 'AGENTS.md', 'inicio.cmd',
  ]) {
    assert.throws(() => prepareWorkEffect(root, { kind: 'write', path, content: 'x' }), path);
    assert.throws(() => readWorkSource(root, path), path);
  }
  mkdirSync(join(root, '.ssh'));
  assert.throws(() => prepareWorkEffect(join(root, '.ssh'), { kind: 'write', path: 'texto.md', content: 'x' }));
  assert.throws(() => prepareWorkEffect(root, { kind: 'write', path: 'crear/nuevo.txt', content: 'x' }));
  assert.equal(existsSync(join(root, 'crear')), false);
});

test('Chat · sin datos sensibles, binarios ni más de 48 KiB por archivo', t => {
  const root = project(t);
  const path = 'ejemplo.txt';
  for (const content of ['á'.repeat(24 * 1024 + 1), 'oculto\u0000', 'x\u202e', 'pass' + 'word = valor-ficticio']) {
    writeFileSync(join(root, path), content);
    assert.throws(() => readWorkSource(root, path));
    assert.throws(() => prepareWorkEffect(root, { kind: 'write', path, content: 'x' }));
    assert.throws(() => prepareWorkEffect(root, { kind: 'write', path: 'nuevo.txt', content }));
  }
  writeFileSync(join(root, path), Buffer.from([0xfc, 0x0f]));
  assert.throws(() => readWorkSource(root, path));
  writeFileSync(join(root, path), 'á'.repeat(24 * 1024));
  assert.equal(readWorkSource(root, path).content.length, 24 * 1024);
});

test('Chat · un cambio de identidad, incluso con bytes idénticos, invalida el consentimiento', async t => {
  const root = project(t);
  const target = join(root, 'archivo.txt');
  const write = () => prepareWorkEffect(root, { kind: 'write', path: 'archivo.txt', content: 'sustituir' });
  const pending = write();
  writeFileSync(target, 'original');
  await assert.rejects(pending.apply(signal()));
  const edit = write();
  renameSync(target, join(root, 'anterior.txt'));
  writeFileSync(target, 'original');
  await assert.rejects(edit.apply(signal()));
  assert.equal(readFileSync(target, 'utf8'), 'original');
  const changed = write();
  writeFileSync(target, 'paralelo');
  await assert.rejects(changed.apply(signal()));
  assert.equal(readFileSync(target, 'utf8'), 'paralelo');
  const otherRoot = write();
  renameSync(root, root + '-anterior');
  mkdirSync(root);
  writeFileSync(target, 'paralelo');
  await assert.rejects(otherRoot.apply(signal()));
  assert.equal(readFileSync(target, 'utf8'), 'paralelo');
});

test('Chat · impide publicar sobre otra carpeta, un enlace duro o una unión', t => {
  const root = project(t);
  const folder = join(root, 'docs');
  mkdirSync(folder);
  const creation = prepareWorkEffect(root, { kind: 'write', path: 'docs/test.md', content: 'hola' });
  renameSync(folder, folder + '-old');
  mkdirSync(folder);
  assert.throws(creation.verify);
  writeFileSync(join(folder, 'fuente.txt'), 'original');
  const read = readWorkSource(root, 'docs/fuente.txt');
  linkSync(join(folder, 'fuente.txt'), join(folder, 'copia.txt'));
  assert.throws(read.verify);
  assert.throws(() => readWorkSource(root, 'docs/fuente.txt'));
  symlinkSync(folder, join(root, 'alias'), 'junction');
  assert.throws(() => prepareWorkEffect(root, { kind: 'write', path: 'alias/nuevo.txt', content: 'hola' }));
});

test('Chat · dos propuestas para el mismo archivo exigen revisión nueva después del primer guardado', async t => {
  const root = project(t);
  const path = 'nota.md';
  const first = prepareWorkEffect(root, { kind: 'write', path, content: 'uno' });
  const second = prepareWorkEffect(root, { kind: 'write', path, content: 'dos' });
  const outcomes = await Promise.allSettled([first.apply(signal()), second.apply(signal())]);
  assert.deepEqual(outcomes.map(result => result.status), ['fulfilled', 'rejected']);
  assert.equal(readFileSync(join(root, path), 'utf8'), 'uno');
});

test('Chat · cancelación previa sin efectos y validación de JSON sin ejecutar texto', async t => {
  const root = project(t);
  const path = 'datos.json';
  const create = prepareWorkEffect(root, { kind: 'write', path, content: '[]' });
  await assert.rejects(create.apply(AbortSignal.abort()));
  assert.equal(existsSync(join(root, path)), false);
  writeFileSync(join(root, path), '[]');
  const json = prepareWorkEffect(root, { kind: 'json', path });
  assert.equal(json.before, '[]');
  assert.match(await json.apply(signal()), /JSON válido/);
  writeFileSync(join(root, path), 'process.exit(0)');
  await assert.rejects(prepareWorkEffect(root, { kind: 'json', path }).apply(signal()), /JSON inválido/);
  for (const invalid of [
    { kind: 'json', path, content: '[]' }, { kind: 'test', path }, { kind: 'check', path },
    { kind: 'write', path }, { kind: 'shell', path },
  ]) assert.throws(() => prepareWorkEffect(root, invalid as WorkEffect));
});

test('Chat · la comprobación de sintaxis no ejecuta el código y no admite que se cambie al aprobar', async t => {
  const root = project(t);
  const path = 'entrada.js';
  const target = join(root, path);
  const check = () => prepareWorkEffect(root, { kind: 'check', path });
  writeFileSync(target, 'throw new Error("no ejecutar");');
  const op = check();
  assert.equal(op.before, readFileSync(target, 'utf8'));
  if (!jsAvailable) {
    await assert.rejects(op.apply(signal()), /Node\.js 25/);
    return;
  }
  assert.match(await op.apply(signal()), /Sintaxis/);
  const stale = check();
  writeFileSync(target, 'Error(');
  await assert.rejects(stale.apply(signal()), /cambiaron/);
  await assert.rejects(check().apply(signal()), /Node no completó/);
});

test('Chat · prueba autónoma sin permisos de red, escritura, procesos, módulos nativos ni entorno heredado', { skip: !jsAvailable }, async t => {
  const root = project(t);
  const path = 'prueba.mjs';
  const source = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('permisos restringidos', () => {",
    "  for (const scope of ['net', 'fs.write', 'child', 'worker', 'addons', 'wasi', 'inspector']) assert.equal(process.permission.has(scope), false, scope);",
    "  assert.equal(process.permission.has('fs.read', 'other.txt'), false);",
    "  const hidden = ['PATH', 'HOME', 'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'TEMP', 'NODE_OPTIONS', 'NODE_V8_COVERAGE', 'HTTP_PROXY'];",
    "  for (const key of hidden) assert.equal(Boolean(process.env[key]), false, key);",
    "});",
  ].join('\n');
  writeFileSync(join(root, path), source);
  const effect = prepareWorkEffect(root, { kind: 'test', path });
  assert.equal(effect.before, source);
  assert.match(await effect.apply(signal()), /ok 1 - permisos restringidos/);
  assert.deepEqual(readdirSync(root), [path]);
});

test('Chat · los módulos locales quedan fuera de la copia y la salida privada no llega al chat', { skip: !jsAvailable }, async t => {
  const root = project(t);
  const path = 'prueba.mjs';
  writeFileSync(join(root, 'extra.mjs'), 'export const a = 1;');
  writeFileSync(join(root, path), "import {a} from './extra.mjs'; console.log(a)");
  await assert.rejects(prepareWorkEffect(root, { kind: 'test', path }).apply(signal()), /Node no completó/);
  writeFileSync(join(root, path), "console.log('contrase' + 'ña = ejemplo-ficticio');");
  const result = await prepareWorkEffect(root, { kind: 'test', path }).apply(signal());
  assert.match(result, /omitida por privacidad/);
  assert.doesNotMatch(result, /ejemplo-ficticio/);
});

test('Chat · prueba fallida, exceso de salida y cancelación de proceso no se dan por buenas', { skip: !jsAvailable }, async t => {
  const root = project(t);
  const path = 'prueba.cjs';
  const run = (source: string, abort = signal()) => {
    writeFileSync(join(root, path), source);
    return prepareWorkEffect(root, { kind: 'test', path }).apply(abort);
  };
  await assert.rejects(run("throw Error('resultado no válido')"), /Node no completó/);
  await assert.rejects(run("console.log('x'.repeat(12000))"), /límite de salida/);
  const controller = new AbortController();
  const promise = run('setInterval(() => {}, 5000)', controller.signal);
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(promise, /cancelada/);
  assert.deepEqual(readdirSync(root), [path]);
});
