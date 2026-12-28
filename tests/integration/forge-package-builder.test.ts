import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildForgePackage } from '../../packages/core/src/forge-package-builder.ts';

const id = 'csv-json';
const version = '1.0.0';
const build = (script: Buffer | null) => buildForgePackage(id, version, script);

test('FORJA v1 empaqueta el texto literalmente, sin ejecutar ni incorporar fuentes externas', () => {
  const script = '  # mañana 🍐\r\nthrow "No ejecutar"\r\n';
  const expected = { schemaVersion: 1, id, version, script, sources: [] };
  const bytes = build(Buffer.from(script));
  assert.deepEqual(JSON.parse(bytes.toString('utf8')), expected);
  assert.deepEqual(build(Buffer.from('\uFEFF' + script)), bytes);
  assert.notDeepEqual(build(null), bytes);
});

test('FORJA v1 aplica el formato del ejecutor aislado y exige UTF-8 estricto', () => {
  for (const value of ['', '-abc', '.abc', 'ABC', 'a_b', 'a/b', 'a b', 'á', 'a'.repeat(65)]) {
    assert.throws(() => buildForgePackage(value, version, null), /forge:package/);
  }
  for (const value of ['', '1', '1.0', '1.2.3.4', '1.0.0-beta', '1234567.0.0', '1.2.-3']) {
    assert.throws(() => buildForgePackage(id, value, null), /forge:package/);
  }
  assert.doesNotThrow(() => buildForgePackage('0', '0.0.0', null));
  assert.doesNotThrow(() => buildForgePackage('a.'.repeat(32), '999999.999999.999999', null));
  for (const script of ['', ' \n\t', '\uFEFF', '\uFEFF\uFEFF#', 'a\0b']) {
    assert.throws(() => build(Buffer.from(script)), /forge:package/);
  }
  for (const bytes of [[0xff, 0xfe, 0x23, 0], [0xc0, 0x80], [0x23, 0xc3], [0xed, 0xa0, 0x80]]) {
    assert.throws(() => build(Buffer.from(bytes)), /UTF-8/);
  }
});

test('FORJA v1 limita tanto el archivo de entrada como el paquete JSON en bytes', () => {
  const limit = 256 * 1024;
  const overhead = build(Buffer.from('a')).length - 1;
  assert.equal(build(Buffer.alloc(limit - overhead, 'a')).length, limit);
  assert.throws(() => build(Buffer.alloc(limit - overhead + 1, 'a')), /JSON generado/);
  assert.throws(() => build(Buffer.alloc(limit + 1, 'a')), /archivo .ps1/);
  assert.throws(() => build(Buffer.alloc(limit / 2, '"')), /JSON generado/);
  assert.throws(() => build(Buffer.from('ñ'.repeat(limit / 2))), /JSON generado/);
});

test('La muestra integrada convierte CSV del payload de FORJA con Windows PowerShell', {
  skip: process.platform !== 'win32',
}, t => {
  // Only the reviewed sample can run here. No selected file or custom script enters this test.
  const bytes = build(null);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '88bda6d5eddc6160a67d4406077881e7ebcd7aa2534d6ee3222672b7ebf8a518');
  const sample = JSON.parse(bytes.toString('utf8'));
  assert.deepEqual(sample.sources, []);
  const root = mkdtempSync(join(tmpdir(), 'forge-csv-example-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'module.ps1'), '\uFEFF' + sample.script, { flag: 'wx' });
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const run = (input: Buffer | null) => {
    const payload = JSON.stringify({ inputBase64: input?.toString('base64') ?? null, resources: [] });
    const path = join(root, 'payload.json');
    writeFileSync(path, payload);
    const result = spawnSync(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & '.\\module.ps1'",
    ], {
      cwd: root, windowsHide: true, timeout: 60_000, encoding: 'utf8',
      env: { SystemRoot: 'C:\\Windows', TEMP: root, TMP: root },
    });
    assert.ifError(result.error);
    assert.equal(readFileSync(path, 'utf8'), payload);
    assert.deepEqual(readdirSync(root).sort(), ['module.ps1', 'payload.json']);
    return result;
  };
  const many = run(Buffer.from('\uFEFFFruta\r\npera\r\nmanzana\r\nuva\r\n'));
  assert.equal(many.status, 0, many.stderr);
  assert.deepEqual(JSON.parse(many.stdout), [{ Fruta: 'pera' }, { Fruta: 'manzana' }, { Fruta: 'uva' }]);
  const one = run(Buffer.from('Fruta,Región\n"piña, 🍍",México\n'));
  assert.equal(one.status, 0, one.stderr);
  assert.deepEqual(JSON.parse(one.stdout), [{ Fruta: 'piña, 🍍', Región: 'México' }]);
  const missing = run(null);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Selecciona un archivo CSV/);
  assert.equal(run(Buffer.from([0x61, 0x0a, 0xff])).status, 1);
});
