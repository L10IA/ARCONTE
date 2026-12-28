// La interfaz se escribe en español y el inglés sale del catálogo al compilar. Estas pruebas impiden
// que un texto nuevo llegue sin traducir y que el idioma cambie datos, huellas o formatos.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { audit } from '../../build/i18n/audit.mjs';
import { auditBar, readBar } from '../../build/i18n/bar.mjs';
import { LOOSE_BRIDGES } from '../../build/i18n/candidates.mjs';
import { loadCatalog } from '../../build/i18n/catalog.mjs';
import { localizationPlugin, localize, localizeScript } from '../../build/i18n/plugin.mjs';
import { LANGUAGES, resolveLanguage } from '../../packages/contracts/src/language.ts';
import { PreferencesService } from '../../packages/core/src/preferences-service.ts';
import { writeSystemBarLanguageSync, writeSystemBarThemeSync } from '../../packages/core/src/system-bar-paths.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const catalog = await loadCatalog(root);

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-idioma-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('todos los textos del programa y de los puentes tienen su versión en inglés', async () => {
  assert.ok(catalog.shared.size > 1000, 'el catálogo no se cargó');
  assert.deepEqual(await audit(root, catalog), { missing: [], obsolete: [], invalid: [], compared: [], duplicates: [] });
});

test('la revisión del catálogo detecta un texto sin traducir y una traducción que pierde una variable', async () => {
  const [gone] = [...catalog.shared].find(([text, english]) => english && text.split(' ').length > 5 && !text.includes('{'));
  const [broken] = [...catalog.shared].find(([text, english]) => english && /\{0\}/.test(text) && text.split(' ').length > 5);
  const shared = new Map(catalog.shared);
  shared.delete(gone);
  shared.set(broken, 'This sentence lost its value.');
  const result = await audit(root, {
    ...catalog, shared,
    lookup: (path, text) => catalog.scoped.get(path)?.has(text) ? catalog.scoped.get(path).get(text) : shared.get(text),
  });
  assert.ok(result.missing.some(item => item.text === gone));
  assert.ok(result.invalid.some(item => item.text === broken));
});

test('todos los textos de la Barra tienen su versión en inglés y la revisión detecta los que faltan', async () => {
  const bar = await readBar();
  assert.deepEqual(auditBar(bar), { missing: [], obsolete: [], invalid: [] });
  const { 'El enlace de Calendar no es válido.': removed, ...rest } = bar.catalog;
  assert.ok(removed);
  assert.deepEqual(auditBar({ ...bar, catalog: rest }).missing, ['El enlace de Calendar no es válido.']);
});

test('el idioma sale de la preferencia, después de Windows y, si no hay otro, es inglés', t => {
  assert.deepEqual(LANGUAGES.map(item => item.code), ['es', 'en']);
  assert.equal(resolveLanguage('en', ['es-MX']), 'en');
  assert.equal(resolveLanguage('es', ['en-US']), 'es');
  assert.equal(resolveLanguage('system', ['es-MX', 'en-US']), 'es');
  assert.equal(resolveLanguage('system', ['fr-FR', 'en-GB']), 'en');
  assert.equal(resolveLanguage(undefined, ['de-DE']), 'en');

  const dataRoot = workspace(t);
  const preferences = new PreferencesService(dataRoot);
  assert.equal(preferences.get().language, 'system');
  preferences.update({ language: 'en' });
  assert.equal(new PreferencesService(dataRoot).get().language, 'en');
  assert.throws(() => preferences.update({ language: 'fr' }));
  assert.equal(new PreferencesService(dataRoot).get().language, 'en');
});

test('Desktop comparte el idioma con la Barra sin perder el tema ni la fecha del tema', t => {
  const dataRoot = workspace(t), options = { dataDirOverride: dataRoot };
  const themed = writeSystemBarThemeSync(dataRoot, 'dark', { ...options, now: () => new Date('2026-12-17T10:00:00Z') });
  const { path, payload } = writeSystemBarLanguageSync(dataRoot, 'en', { ...options, now: () => new Date('2026-12-17T11:00:00Z') });
  assert.equal(path, themed.path);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), payload);
  assert.deepEqual(payload, { schemaVersion: 1, theme: 'dark', language: 'en', updatedAt: themed.payload.updatedAt });
  assert.equal(writeSystemBarThemeSync(dataRoot, 'light', options).payload.language, 'en');
});

test('una frase traducida conserva sus expresiones y las comparaciones no cambian', () => {
  const entries = new Map([['Hola, {0}', 'Hello, {0}'], ['listo', 'ready']]);
  const code = localize('const a = `Hola, ${name}`; const b = state === "listo";', 'x.ts', {
    scoped: new Map(), lookup: (_path, text) => entries.get(text),
  }, undefined, '');
  assert.match(code, /__en \? `Hello, \$\{name\}` : `Hola, \$\{name\}`/);
  assert.match(code, /state === "listo"/);
});

test('el catálogo externo y los paquetes de FORJA tienen las mismas huellas en los dos idiomas', async t => {
  const dir = workspace(t);
  const load = async english => {
    const runtime = join(dir, `runtime-${english}.mjs`), outfile = join(dir, `forja-${english}.mjs`);
    writeFileSync(runtime, `export const english = ${english};`);
    await build({
      stdin: {
        contents: `export { externalRelease } from './packages/core/src/forge-external-catalog.ts';
          export { buildForgePackage } from './packages/core/src/forge-package-builder.ts';`,
        resolveDir: root, loader: 'ts',
      },
      absWorkingDir: root, bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      plugins: [localizationPlugin({ catalog, runtime, root })],
    });
    return import(pathToFileURL(outfile).href);
  };
  const [spanish, english] = [await load(false), await load(true)];
  const { name: spanishName, ...spanishRelease } = spanish.externalRelease, { name: englishName, ...englishRelease } = english.externalRelease;
  assert.deepEqual(englishRelease, spanishRelease);
  assert.notEqual(englishName, spanishName);
  assert.deepEqual(english.buildForgePackage('prueba', '1.0.0', null), spanish.buildForgePackage('prueba', '1.0.0', null));
  // Las aprobaciones guardadas incluyen el nombre original, también con la interfaz en inglés.
  assert.equal(catalog.lookup('packages/core/src/forge-external-service.ts', spanishName), null);
});

test('un perfil creado en español muestra las fichas de FORJA en inglés y conserva su huella y su aprobación', async t => {
  const dir = workspace(t), dataRoot = join(dir, 'perfil');
  const load = async english => {
    const runtime = join(dir, `runtime-${english}.mjs`), outfile = join(dir, `servicio-${english}.mjs`);
    writeFileSync(runtime, `export const english = ${english};`);
    await build({ entryPoints: ['packages/core/src/forge-service.ts'], absWorkingDir: root, bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      plugins: [localizationPlugin({ catalog, runtime, root })] });
    const { ForgeService } = await import(pathToFileURL(outfile).href);
    return new ForgeService({ dataRoot }).getSnapshot();
  };
  const spanish = (await load(false)).capabilities;
  // Changing the UI language must never waive the integrity check on a built-in package.
  for (const {id, activeVersion:version, description, limits, sourceKind, packageSha256} of spanish) {
    assert.equal(createHash('sha256').update(JSON.stringify({id, version, description, limits, sourceKind})).digest('hex'), packageSha256);
  }
  const saved = readFileSync(join(dataRoot, 'forge', 'forge-state-v1.json'), 'utf8');
  const english = (await load(true)).capabilities;
  assert.equal(readFileSync(join(dataRoot, 'forge', 'forge-state-v1.json'), 'utf8'), saved);
  assert.deepEqual(english.map(item => item.packageSha256), spanish.map(item => item.packageSha256));
  for (const [index, item] of english.entries()) {
    for (const field of ['name', 'description', 'originNote']) assert.notEqual(item[field], spanish[index][field], field);
    for (const limit of item.limits) assert.ok(!spanish[index].limits.includes(limit), limit);
    assert.deepEqual(item.versions[0].limits, item.limits);
  }
});

test('cada puente que se distribuye funciona en los dos idiomas y conserva el formato del buzón', async t => {
  const dir = workspace(t);
  for (const path of LOOSE_BRIDGES) writeFileSync(join(dir, basename(path)), localizeScript(readFileSync(join(root, path), 'utf8'), path, catalog));
  const ask = (name, language) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(dir, name)], { env: { ...process.env, ARCONTE_LANGUAGE: language }, windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', () => resolve(output.trim().split('\n').map(line => JSON.parse(line))));
    child.stdin.end([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'prueba', version: '1' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bridge_ping', arguments: {} } },
    ].map(message => JSON.stringify(message) + '\n').join(''));
  });
  for (const name of ['codex-mcp-server.mjs', 'claude-code-mcp-server.mjs', 'antigravity-mcp-server.mjs']) {
    const [spanish, english] = [await ask(name, 'es'), await ask(name, 'en')];
    assert.match(spanish[0].result.instructions, /Llama a bridge_ping/);
    assert.match(english[0].result.instructions, /Call bridge_ping/);
    for (const replies of [spanish, english]) assert.match(JSON.stringify(replies[1].result), /ARCONTE_OK/);
  }
  const mailbox = readFileSync(join(dir, 'antigravity-mcp-server.mjs'), 'utf8');
  for (const word of ['encargo', 'acuse']) assert.doesNotMatch(mailbox, new RegExp(`__en \\? "[^"]*" : ['"]${word}['"]`));
});
