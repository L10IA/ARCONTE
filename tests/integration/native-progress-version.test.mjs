import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hashFile, verifyNativeProgress } from '../../build/after-pack.cjs';
import { normalizeVersionText } from '../../build/windows-version.cjs';
import { createRequire } from 'node:module';

test('Desktop usa el mismo texto de versión que el instalador de Windows', () => {
  const { Resource } = createRequire(import.meta.resolve('app-builder-lib'))('resedit');
  const info = Resource.VersionInfo.createEmpty();
  assert.throws(() => normalizeVersionText(info, '1.2.3'), /Missing/);
  const lang = { lang: 1033, codepage: 1200 };
  // El runtime de Electron llega con el nombre de su propio fabricante.
  info.setStringValues(lang, { ProductName: 'ARCONTE', CompanyName: 'GitHub, Inc.' });
  info.setProductVersion(1, 2, 3, 0, 0);
  const fixed = { ...info.fixedInfo };
  normalizeVersionText(info, '1.2.3');
  assert.equal(info.getStringValues(lang).ProductVersion, '1.2.3');
  assert.equal(info.getStringValues(lang).CompanyName, 'ARCONTE');
  assert.equal(info.getStringValues({ lang: 0, codepage: 1200 }).ProductName, 'ARCONTE');
  assert.deepEqual(info.fixedInfo, fixed);
  info.fixedInfo.productVersionLS++;
  assert.throws(() => normalizeVersionText(info, '1.2.3'), /does not match/);
  info.fixedInfo.productVersionLS--;
  for (const change of [{ ProductVersion: '1.2.4' }, { ProductName: 'Other', ProductVersion: '1.2.3' }]) {
    info.setStringValues(lang, change);
    assert.throws(() => normalizeVersionText(info, '1.2.3'), /does not match/);
  }
});

test('NSIS rechaza el recurso, la versión o la DLL de otra compilación', async t => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = join(root, 'build');
  const generated = join(build, 'generated', 'native-progress');
  const native = join(build, 'native-progress');
  await mkdir(join(generated, 'x86-unicode'), { recursive: true });
  await mkdir(native);
  const pkg = join(root, 'package.json');
  const file = join(generated, 'manifest.json');
  const source = join(native, 'ArconteProgress.c');
  const resource = join(native, 'ArconteProgress.rc');
  const script = join(native, 'build.ps1');
  const dll = join(generated, 'x86-unicode', 'ArconteProgress.dll');
  const inputs = new Map([[pkg, '{"version":"1.2.3"}'], [source, 'source'], [resource, 'resource'],
    [script, 'script'], [dll, 'fixture']]);
  for (const [name, contents] of inputs) await writeFile(name, contents);
  const manifest = {
    source: 'build/native-progress/ArconteProgress.c', resource: 'build/native-progress/ArconteProgress.rc',
    sourceSha256: await hashFile(source), resourceSha256: await hashFile(resource), buildScriptSha256: await hashFile(script),
    dll: 'x86-unicode/ArconteProgress.dll', dllSha256: await hashFile(dll), dllBytes: 7,
    productName: 'ARCONTE', version: '1.2.3',
  };
  await writeFile(file, JSON.stringify(manifest));
  const verified = await verifyNativeProgress(build);
  assert.equal(verified.version, '1.2.3');
  assert.equal(verified.resourceSha256, manifest.resourceSha256);
  for (const [name, contents] of inputs) {
    await writeFile(name, name === pkg ? '{"version":"1.2.4"}' : 'changed');
    await assert.rejects(verifyNativeProgress(build), /stale or changed/);
    await writeFile(name, contents);
  }
  for (const override of [{ version: '1.2.4' }, { productName: '' }, { resource: 'other.rc' }, { resourceSha256: undefined }]) {
    await writeFile(file, JSON.stringify({ ...manifest, ...override }));
    await assert.rejects(verifyNativeProgress(build), /stale or changed/);
  }
});
