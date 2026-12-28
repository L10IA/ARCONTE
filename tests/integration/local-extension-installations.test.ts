import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { claudeCacheInstallations, openCodePackageInstallations } from '../../packages/core/src/local-extension-installations.ts';

function fixture(t: TestContext) {
  const parent = resolve(tmpdir());
  const root = mkdtempSync(join(parent, 'arconte-installations-'));
  t.after(() => {
    assert.equal(dirname(root), parent);
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  return { root, config: join(root, 'config'), cache: join(root, 'cache') };
}
function file(path: string, content: string) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
function manifest(installRoot: string, name: string, version: string) {
  const path = join(installRoot, 'node_modules', name);
  file(join(path, 'package.json'), JSON.stringify({ name, version, main: './index.js' }));
  file(join(path, 'index.js'), 'throw new Error("inventory must never load package code");');
  return path;
}

test('OpenCode matches declared specs to the current non-rejected npm generation, including scoped packages and project overrides', t => {
  const { root, config, cache } = fixture(t);
  const project = join(root, 'project');
  const hidden = join(project, '.opencode');
  file(join(project, 'opencode.json'), JSON.stringify({ plugin: ['@demo/library@1.0.0'] }));
  file(join(hidden, 'opencode.jsonc'), [
    '{ /* Json con comentarios */',
    '  "sample": "https://example.test/a/*b*/",',
    '  "plugins": [',
    '    { "package": "@demo/library@2.0.0", "options": {"note": "quoted \\"//\\"",}, },',
    '    "folio", // latest',
    '  ],',
    '}',
  ].join('\n'));
  file(join(config, 'opencode.json'), JSON.stringify({ plugins: ['uninstalled'] }));
  manifest(join(cache, 'npm', '@demo', 'library@1.0.0', '100'), '@demo/library', '1.0.0');
  const active = manifest(join(cache, 'npm', '@demo', 'library@2.0.0', '120'), '@demo/library', '2.0.0');
  manifest(join(cache, 'npm', '@demo', 'library@2.0.0', '250'), '@demo/library', '2.0.0');
  file(join(cache, 'npm', '@demo', 'library@2.0.0', '250.rejected'), '');
  manifest(join(cache, 'npm', 'folio@latest', '12'), 'folio', '1.1.0');
  const latest = manifest(join(cache, 'npm', 'folio@latest', '100'), 'folio', '1.2.0');
  manifest(join(cache, 'npm', 'only-in-cache@latest', '5'), 'only-in-cache', '1.0.0');
  assert.deepEqual(openCodePackageInstallations([config, project, hidden], cache), [
    { path: active, key: 'npm/@demo/library', version: '2.0.0' },
    { path: latest, key: 'npm/folio', version: '1.2.0' },
  ]);
});

test('OpenCode recognizes V1 caches without treating an unrelated package, wrong pin, or a dependency in a project as an installed plugin', t => {
  const { config, cache } = fixture(t);
  file(join(config, 'opencode.json'), JSON.stringify({ plugin: [
    ['pinned@3.1.0', { value: '{file:other-file}' }], 'mapped@next', 'catalog', 'wrong@1.0.0', 'different', 'elsewhere',
    '../outside', 'file:///server/module', '@team/../../outside', 'catalog@npm:other', 'https://example.test/module.js',
  ] }));
  const pinned = manifest(cache, 'pinned', '3.1.0');
  const tagged = manifest(join(cache, 'packages', 'mapped@next'), 'mapped', '1.2.3-beta.1');
  const catalog = manifest(cache, 'catalog', '1.0.0');
  manifest(cache, 'wrong', '2.0.0');
  file(join(cache, 'node_modules', 'different', 'package.json'), JSON.stringify({ name: 'unexpected', version: '1.0.0' }));
  manifest(config, 'elsewhere', '1.0.0');
  assert.deepEqual(openCodePackageInstallations([config], cache), [
    { path: pinned, key: 'npm/pinned', version: '3.1.0' },
    { path: tagged, key: 'npm/mapped', version: '1.2.3-beta.1' },
    { path: catalog, key: 'npm/catalog', version: '1.0.0' },
  ]);
});

test('configurations and package paths stay local, linked entries are excluded and parser errors contain no configuration text', t => {
  const { root, cache, config } = fixture(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  manifest(outside, 'linked', '4.0.0');
  const npm = join(cache, 'npm');
  mkdirSync(npm, { recursive: true });
  symlinkSync(outside, join(npm, 'linked@latest'), process.platform === 'win32' ? 'junction' : 'dir');
  const regular = manifest(cache, 'regular', '1.0.0');
  file(join(config, 'opencode.json'), JSON.stringify({ plugin: ['linked', 'regular'] }));
  assert.deepEqual(openCodePackageInstallations([config], cache), [{ path: regular, key: 'npm/regular', version: '1.0.0' }]);
  const sentinel = 'private-value-' + process.pid;
  file(join(config, 'opencode.jsonc'), '{"unrelated":"' + sentinel + '","plugins":[,]}');
  assert.throws(() => openCodePackageInstallations([config], cache), error =>
    error instanceof Error && error.message === 'No se pudo leer la configuración de plugins de OpenCode.');
});

test('Claude returns the registered installations per marketplace and project, excluding stale cache versions and other projects', t => {
  const { root, cache } = fixture(t);
  const alpha = join(root, 'alpha');
  const beta = join(root, 'beta');
  const outside = join(root, 'other');
  function install(market: string, version: string) {
    const installPath = join(cache, market, 'editor', version);
    mkdirSync(installPath, { recursive: true });
    return { installPath, version };
  }
  const one = install('acme', '1.0.0');
  const two = install('acme', '2.0.0');
  const three = install('acme', '3.0.0');
  const another = install('other', '9.0.0');
  install('acme', '99.0.0');
  const registry = join(dirname(cache), 'installed_plugins.json');
  file(registry, JSON.stringify({ version: 2, plugins: {
    'editor@acme': [
      { scope: 'user', ...one },
      { scope: 'project', projectPath: alpha, ...two },
      { scope: 'local', projectPath: alpha, ...three },
      { scope: 'project', projectPath: beta, ...two },
      { scope: 'project', projectPath: outside, ...another },
      { scope: 'user', ...another },
    ],
    'editor@other': [{ scope: 'user', ...another }],
  } }));
  const raw = readFileSync(registry);
  const result = claudeCacheInstallations(cache, [{ id: 'p-a', root: alpha }, { id: 'p-b', root: beta }]);
  assert.deepEqual(result, [
    { key: 'acme/editor', path: one.installPath, version: one.version, context: 'personal' },
    { key: 'acme/editor', path: three.installPath, version: three.version, context: 'p-a' },
    { key: 'acme/editor', path: two.installPath, version: two.version, context: 'p-b' },
    { key: 'other/editor', path: another.installPath, version: another.version, context: 'personal' },
  ]);
  assert.deepEqual(readFileSync(registry), raw);
});

test('Claude distinguishes a missing registry, an empty registry and V1 entries, refusing unrecognized registries without echoing values', t => {
  const { cache, root } = fixture(t);
  const registry = join(root, 'installed_plugins.json');
  assert.equal(claudeCacheInstallations(cache, []), null);
  assert.equal(existsSync(cache), false);
  file(registry, '{"version":2,"plugins":{}}');
  assert.deepEqual(claudeCacheInstallations(cache, []), []);
  const installPath = join(cache, 'personal', 'memos', 'snapshot');
  mkdirSync(installPath, { recursive: true });
  file(registry, JSON.stringify({ version: 1, plugins: { 'memos@personal': { installPath, version: '1.0.0' } } }));
  assert.deepEqual(claudeCacheInstallations(cache, []), [{ key: 'personal/memos', path: installPath, version: '1.0.0', context: 'personal' }]);
  file(registry, '{"version":3,"plugins":{}}');
  assert.throws(() => claudeCacheInstallations(cache, []), /No se pudo leer el registro de plugins/);
  file(registry, 'private-value-' + process.pid);
  assert.throws(() => claudeCacheInstallations(cache, []), error =>
    error instanceof Error && error.message === 'No se pudo leer el registro de plugins instalados de Claude Code.');
});

test('Claude ignores foreign install paths, directory links, traversal and missing project registrations', t => {
  const { root, cache } = fixture(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  mkdirSync(join(cache, 'market', 'notes'), { recursive: true });
  const linked = join(cache, 'market', 'notes', 'current');
  symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  file(join(root, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'notes@market': [
      { scope: 'user', installPath: outside },
      { scope: 'user', installPath: linked },
      { scope: 'project', installPath: join(cache, 'market', 'notes', 'missing') },
      { scope: 'user', installPath: linked + '/../current' },
    ],
    '../escape@market': [{ scope: 'user', installPath: outside }],
  } }));
  assert.deepEqual(claudeCacheInstallations(cache, []), []);
});
