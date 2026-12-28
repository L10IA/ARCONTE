import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyMcpRelay } from '../../build/after-pack.cjs';
import { LOOSE_BRIDGES } from '../../build/i18n/candidates.mjs';
import { forgeAgentInvocationEnabled } from '../../packages/contracts/src/forge.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const yaml = createRequire(import.meta.url)('js-yaml');

test('el empaquetado copia el relevo y cada puente MCP como una entrada propia del filtro', () => {
  const config = yaml.load(readFileSync(join(root, 'build', 'electron-builder.yml'), 'utf8'));
  const bridges = config.extraResources.find(entry => entry.from === 'packages/mcp-bridges');
  assert.ok(bridges, 'falta el recurso packages/mcp-bridges');
  // Una sangría de más en YAML une dos rutas en un solo escalar y el filtro deja de copiar ambas.
  for (const pattern of bridges.filter) {
    assert.equal(typeof pattern, 'string');
    assert.doesNotMatch(pattern, /\s/, 'entrada del filtro con espacios: ' + JSON.stringify(pattern));
  }
  // build.mjs genera los cinco puentes en los dos idiomas. Los fuentes en español no se empaquetan.
  assert.ok(config.extraResources.some(entry => entry.from === 'out/mcp-bridges/src' && entry.to === 'mcp-bridges/src'));
  assert.ok(config.files.includes('!out/mcp-bridges/**'), 'los puentes no deben repetirse dentro del ASAR');
  for (const name of ['mcp-stdio', 'bridge-policy', 'codex-mcp-server', 'claude-code-mcp-server', 'antigravity-mcp-server']) {
    assert.ok(LOOSE_BRIDGES.includes('packages/mcp-bridges/src/' + name + '.mjs'), 'la compilación no incluye ' + name);
    assert.ok(existsSync(join(root, 'packages', 'mcp-bridges', 'src', name + '.mjs')), 'no existe el fuente de ' + name);
  }
  assert.ok(config.extraResources.some(entry => entry.from === 'packages/arconte-mcp/bin/ArconteMcp.exe' &&
    entry.to === 'arconte-mcp/ArconteMcp.exe'), 'falta el relevo MCP');
});

test('el verificador del paquete exige el relevo MCP', () => {
  const source = readFileSync(join(root, 'build', 'verify-dist-privacy.cjs'), 'utf8');
  const required = source.slice(source.indexOf('const REQUIRED_ARTIFACTS'), source.indexOf('];', source.indexOf('const REQUIRED_ARTIFACTS')));
  assert.match(required, /'resources\/arconte-mcp\/ArconteMcp\.exe'/);
});

test('el paquete rechaza un relevo MCP ausente, alterado, de otra versión o compilado desde otro código', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-relevo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sha256 = text => createHash('sha256').update(text).digest('hex').toUpperCase();
  const sources = { 'ArconteMcp.c': 'código', 'ArconteMcp.rc': 'recursos', 'build.ps1': 'script' };
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const good = { version, inputs: Object.fromEntries(Object.entries(sources).map(([name, text]) => [name, sha256(text)])), exeSha256: sha256('exe') };
  mkdirSync(join(dir, 'bin'));
  for (const [name, text] of Object.entries(sources)) writeFileSync(join(dir, name), text);
  await assert.rejects(verifyMcpRelay(dir), /build:mcp:win/, 'sin compilar');
  writeFileSync(join(dir, 'bin', 'ArconteMcp.exe'), 'exe');
  const publish = manifest => writeFileSync(join(dir, 'bin', 'manifest.json'), '\uFEFF' + JSON.stringify(manifest));
  publish(good);
  assert.deepEqual(await verifyMcpRelay(dir), { exeSha256: good.exeSha256 });
  publish({ ...good, version: '0.0.1' });
  await assert.rejects(verifyMcpRelay(dir), /build:mcp:win/, 'otra versión');
  publish({ ...good, inputs: { ...good.inputs, 'ArconteMcp.c': sha256('otro código') } });
  await assert.rejects(verifyMcpRelay(dir), /build:mcp:win/, 'otro código');
  publish(good);
  writeFileSync(join(dir, 'bin', 'ArconteMcp.exe'), 'exe alterado');
  await assert.rejects(verifyMcpRelay(dir), /build:mcp:win/, 'alterado');
});

test('la invocación de la capacidad externa desde agentes solo se habilita en desarrollo y con el conmutador de laboratorio', () => {
  assert.equal(forgeAgentInvocationEnabled(false, undefined), false);
  assert.equal(forgeAgentInvocationEnabled(false, '0'), false);
  assert.equal(forgeAgentInvocationEnabled(false, 'true'), false);
  assert.equal(forgeAgentInvocationEnabled(false, '1'), true);
  // En la aplicación empaquetada ningún valor del entorno la habilita.
  assert.equal(forgeAgentInvocationEnabled(true, '1'), false);
  assert.equal(forgeAgentInvocationEnabled(true, undefined), false);
});
