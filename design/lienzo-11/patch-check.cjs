'use strict';
// Laboratorio local. Argumentos: directorio nuevo y, opcionalmente, raíz de la zona.
// El parche solo viaja entre dos salidas creadas aquí. No se leen parches ni repositorios externos.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, dirname, resolve, relative, isAbsolute } = require('node:path');
assert(process.argv[2], 'Indica una carpeta nueva para el laboratorio.');
const out = resolve(process.argv[2]);
const zone = resolve(process.argv[3] || join(__dirname, '../..'));
const {realpathSync} = require('node:fs');
assert.equal(realpathSync(dirname(out)), dirname(out), 'Elige un directorio real sin enlaces.');
const rel = relative(realpathSync(zone), out);
assert(isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel), 'El laboratorio debe quedar fuera de la zona.');
const fixture = join(zone, 'apps/desktop/src/main/lienzo-11');
const { bruma } = require(join(fixture, 'bruma.ts'));
const { reactFiles } = require(join(zone, 'apps/desktop/src/renderer/lienzo-11/react-export.ts'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assets = {};
for (const path of ['recursos/marca.webp', 'recursos/lago.webp']) {
  assets[path] = 'data:image/webp;base64,' + readFileSync(join(fixture, path)).toString('base64');
}
function generate(label) {
  const proto = structuredClone(bruma.prototypes[0]);
  if (label) proto.screens[0].elements.find(item => item.id === 'entrar').text = label;
  return reactFiles(proto, bruma.brand, assets);
}
const base = generate();
const proposal = generate('Entrar a Bruma');
const keys = Object.keys(base).sort();
assert.deepEqual(keys, ['App.tsx', 'README.md', 'datos.json', 'estilos.css', 'index.html', 'main.tsx',
  'package.json', 'recursos/lago.webp', 'recursos/marca.webp', 'tsconfig.json']);
assert.deepEqual(keys.filter(k => sha(base[k]) !== sha(proposal[k])), ['datos.json']);
mkdirSync(out);
function save(folder, files) {
  const dest = join(out, folder);
  for (const key of keys) {
    const target = join(dest, key);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, files[key], { flag: 'wx' });
  }
  return dest;
}
const original = save('original', base);
const updated = save('propuesta', proposal);
const copy = save('copia', base);
const template = join(out, 'plantilla-vacía');
mkdirSync(template);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(out, 'sin-config'), GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' });
function git(args, input) {
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + template, ...args],
    { env, cwd: copy, windowsHide: true, input, stdio: ['pipe', 'pipe', 'pipe'] });
}
function fingerprint(folder) {
  return sha(JSON.stringify(keys.map(k => [k, sha(readFileSync(join(folder, k)))])));
}
git(['init', '-q', '--template=' + template, '.']);
assert.equal(git(['remote']).length, 0);
git(['add', '--', ...keys]);
const patch = git(['--work-tree=' + updated, 'diff', '--no-ext-diff', '--no-textconv', '--binary', '--full-index']);
assert.deepEqual(patch.toString().match(/^diff --git .+$/gm), ['diff --git a/datos.json b/datos.json']);
assert.match(patch.toString(), /Entrar a Bruma/);
writeFileSync(join(out, 'boton.patch'), patch, { flag: 'wx' });
const before = fingerprint(original);
const after = fingerprint(updated);
const approved = sha(patch);
function attempt(decision) {
  if (!decision) return 'cancelled';
  if (decision !== sha(patch)) return 'review';
  if (fingerprint(copy) !== before) return 'conflict';
  git(['apply', '--check', '-'], patch);
  git(['apply', '-'], patch);
  assert.equal(fingerprint(copy), after);
  return 'applied';
}
assert.equal(attempt(null), 'cancelled');
assert.equal(attempt('otra revisión'), 'review');
assert.equal(fingerprint(copy), before);
const data = join(copy, 'datos.json');
writeFileSync(data, generate('Cambio humano')['datos.json']);
const human = fingerprint(copy);
assert.throws(() => git(['apply', '--check', '-'], patch), error => error.status === 1);
assert.equal(attempt(approved), 'conflict');
assert.equal(fingerprint(copy), human);
// Se restaura exclusivamente el escenario de prueba que acabamos de simular.
writeFileSync(data, base['datos.json']);
assert.equal(attempt(approved), 'applied');
assert.equal(fingerprint(original), before);
assert.equal(fingerprint(updated), after);
assert.deepEqual(git(['diff', '--name-only']).toString().trim(), 'datos.json');
git(['apply', '--reverse', '--check', '-'], patch);
const result = { before, after, conflict: human, sha256: approved, file: 'datos.json',
  cancelled: true, staleRejected: true, humanPreserved: true, appliedToCopy: true, reversible: true, remotes: 0 };
writeFileSync(join(out, 'resultado.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(result));
