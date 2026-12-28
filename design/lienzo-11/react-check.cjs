'use strict';
// Uso con Node 26 y LIENZO_NODE_MODULES establecido. Argumentos: salida nueva, raíz de zona opcional y carpeta descomprimida opcional.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } = require('node:fs');
const { join, resolve, dirname, relative, isAbsolute } = require('node:path');
const { execFileSync } = require('node:child_process');
const { LIENZO_NODE_MODULES } = process.env;
assert(LIENZO_NODE_MODULES && process.argv[2], 'Indica la carpeta nueva y las dependencias locales.');
const modules = resolve(LIENZO_NODE_MODULES);
const out = resolve(process.argv[2]);
const zone = resolve(process.argv[3] || join(__dirname, '../..'));
const {realpathSync} = require('node:fs');
assert.equal(realpathSync(dirname(out)), dirname(out), 'Elige un directorio real sin enlaces.');
const rel = relative(realpathSync(zone), out);
assert(isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel), 'La salida debe quedar fuera de la zona.');
const fixture = join(zone, 'apps/desktop/src/main/lienzo-11');
const { bruma } = require(join(fixture, 'bruma.ts'));
const { reactFiles } = require(join(zone, 'apps/desktop/src/renderer/lienzo-11/react-export.ts'));
const { buildSync } = require(join(modules, 'esbuild'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const text = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const expanded = !!process.argv[5];
const {parseCopy} = require(join(zone, 'packages/core/src/lienzo-11-copy.ts'));
const {materialize} = require(join(zone, 'packages/core/src/lienzo-11-design.ts'));
const data = expanded ? parseCopy(readFileSync(join(process.argv[5], 'lienzo.json'), 'utf8'), bruma.prototypes[0]) : null;
const {resolveFlow} = require(join(zone, 'packages/core/src/lienzo-11-flow.ts'));
const prototype = resolveFlow(data?.flow, data?.prototype ?? bruma.prototypes[0]);
const brand = materialize(bruma.brand, data?.design);
const image = prototype.screens[1].elements.find(el => el.kind === 'image');
const resources = [[bruma.brand.logoPath, bruma.brand.logoSha256], [image.imagePath, image.imageSha256]];
const assets = {};
for (const [path, digest] of resources) {
  const bytes = readFileSync(join(fixture, path));
  assert.equal(sha(bytes), digest);
  assets[path] = 'data:image/webp;base64,' + bytes.toString('base64');
}
const snapshot = structuredClone(bruma);
const files = reactFiles(prototype, brand, assets);
assert.deepEqual(bruma, snapshot);
assert.throws(() => reactFiles(prototype, bruma.brand, {}));
assert.throws(() => reactFiles(prototype, bruma.brand, { ...assets, [image.imagePath]: 'https://example.invalid' }));
const expected = ['index.html', 'App.tsx', 'main.tsx', 'estilos.css', 'package.json', 'README.md',
  'tsconfig.json', 'datos.json', ...resources.map(([name]) => name)];
assert.deepEqual(Object.keys(files).sort(), expected.sort());
// Del ZIP de Bruma cotejado con el editable se copian únicamente los diez archivos conocidos, jamás node_modules.
if (process.argv[4]) {
  for (const name of expected) {
    const delivered = readFileSync(join(process.argv[4], name));
    assert.equal(sha(delivered), sha(files[name]), 'Difiere el archivo del ejemplo ' + name);
    files[name] = new Uint8Array(delivered);
  }
}
for (const [name, digest] of resources) assert.equal(sha(files[name]), digest);
const project = JSON.parse(text(files['package.json']));
const packages = { ...project.dependencies, ...project.devDependencies };
for (const [name, expectedVersion] of Object.entries(packages)) {
  const found = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
  assert.equal(found.version, expectedVersion, name);
}
const dto = JSON.parse(text(files['datos.json']));
assert.equal(dto.startId, 'acceso');
assert.deepEqual(dto.pages.map(page => page.attrs['data-proto-screen']), expanded ? ['acceso','viajes','reserva'] : ['acceso', 'viajes']);
function flat(node) {
  return typeof node === 'string' ? [node] : [node, ...node.children.flatMap(flat)];
}
const nodes = dto.pages.flatMap(flat);
assert.deepEqual(nodes.filter(n => n.tag === 'button').map(n => n.attrs['data-proto-target']), expanded ? ['viajes','acceso','reserva','viajes'] : ['viajes', 'acceso']);
if (data?.flow) {
  assert.ok(nodes.some(s=>typeof s==='string'&&s.startsWith('3 viajes · Refugio del bosque')));
  assert.ok(nodes.includes('Por confirmar · Llegada a las 16:30'));
} else assert.ok(nodes.includes('Cabaña del lago · Llegada a las 15:00'));
assert.deepEqual(nodes.filter(n => n.tag === 'img').map(n => n.attrs.src), ['recursos/marca.webp', 'recursos/marca.webp', 'recursos/lago.webp', ...(expanded ? ['recursos/marca.webp'] : [])]);
const literal = '</script><img src=x onerror=alert(1)>';
const copy = structuredClone(prototype);
copy.screens[0].elements[0].text = literal;
const edited = reactFiles(copy, brand, assets);
assert(JSON.parse(text(edited['datos.json'])).pages.flatMap(flat).includes(literal));
for (const name of expected) if (name !== 'datos.json') assert.deepEqual(edited[name], files[name]);

mkdirSync(out);
for (const name of expected) {
  const target = join(out, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, files[name], { flag: 'wx' });
}
execFileSync(process.execPath, [join(modules, 'typescript/bin/tsc'), '--noEmit', '--typeRoots', join(modules, '@types')],
  { cwd: out, windowsHide: true, stdio: 'inherit' });
const options = { absWorkingDir: out, nodePaths: [modules], bundle: true, jsx: 'automatic', target: 'es2022', minify: true };
buildSync({ ...options, entryPoints: ['main.tsx'], outfile: 'app.js' });
const compiled = readFileSync(join(out, 'app.js'));
assert(compiled.length > 0);
const server = join(out, 'prueba.cjs');
try {
  buildSync({ ...options, platform: 'node', outfile: server, stdin: {
    resolveDir: out, loader: 'tsx', contents: [
      "import App from './App';",
      "import {renderToStaticMarkup} from 'react-dom/server';",
      "module.exports = renderToStaticMarkup(<App />);",
    ].join('\n'),
  } });
  const markup = require(server);
  for (const value of ['data-proto-screen="acceso"', 'Hola de nuevo', 'Iniciar sesión',
    'type="email"', 'type="password"', 'data-proto-target="viajes"', 'src="recursos/marca.webp"']) {
    assert(markup.includes(value), value);
  }
} finally {
  if (existsSync(server)) unlinkSync(server);
}
console.log(JSON.stringify({ files: expected, fromFolder: !!process.argv[4], packages, typecheck: true, rendered: 'acceso',
  bundle: { name: 'app.js', bytes: compiled.length, sha256: sha(compiled) } }));
