import { usePrivacyFixture } from './privacy-fixture.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generateSbom } from '../../build/release.mjs';
import { collectPackagedEntries, renderManifest } from '../../build/after-pack.cjs';
import { verifyPayload, verifyInstallerRecord, verifyVersion } from '../../build/verify-installer-build.cjs';
import { verifyDistPrivacy } from '../../build/verify-dist-privacy.cjs';

const require = createRequire(import.meta.url);
const { createPackage } = require('@electron/asar');
const lock = require('../../package-lock.json');
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-release-test-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test('CI fija las acciones y reserva el entorno release al trabajo manual posterior a todas las puertas', () => {
  const source = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const workflow = require('js-yaml').load(source);
  assert.deepEqual(workflow.permissions, {});
  const release = workflow.jobs['sign-and-publish'];
  assert.equal(release.environment, 'release');
  assert.match(release.if, /github\.event_name == 'workflow_dispatch'/);
  assert.match(release.if, /github\.ref_protected/);
  // La CI empaqueta con una lista ficticia: su resultado no puede firmarse ni publicarse.
  assert.match(release.if, /needs\.package\.outputs\.privacy-qualified == 'true'/);
  assert.match(workflow.jobs.package.steps.find(step => step.id === 'privacy').run, /"qualified=false"/);
  assert.deepEqual(new Set(release.needs), new Set(['verify', 'dependencies', 'secrets', 'e2e', 'package']));
  const pkg = workflow.jobs.package;
  assert.deepEqual(new Set(pkg.needs), new Set(['secrets', 'dependencies']));
  const upload = pkg.steps.find(step => step.id === 'upload');
  assert.match(upload.if, /github\.ref_protected && steps\.privacy\.outputs\.qualified == 'true'/);
  for (const run of ['npm run release:verify', 'node --test tests/integration/mcp-relay.test.ts']) {
    const step = pkg.steps.find(step => step.run === run);
    assert.deepEqual(step.env, { TEMP: '${{ runner.temp }}', TMP: '${{ runner.temp }}' });
  }
  const verifyRuns = workflow.jobs.verify.steps.map(step => step.run).filter(Boolean);
  for (const command of ['npm run check', 'npm run test:integration', 'npm audit --audit-level=high']) assert.ok(verifyRuns.includes(command), command);
  for (const job of Object.values(workflow.jobs)) {
    assert.deepEqual(job.permissions, job === release ? {} : { contents: 'read' });
    if (job !== release) assert.equal(job.environment, undefined);
    for (const { uses } of job.steps.filter(step => step.uses)) {
      assert.match(uses, /^[\w./-]+@[a-f\d]{40}$/);
      assert.match(source.split('uses: ' + uses).at(1).split('\n')[0], /^ # v\d+\.\d+\.\d+\s*$/);
    }
  }
  assert.ok(release.steps.every(step => !step.uses?.startsWith('actions/checkout@')));
});

test('npm sbom sin red incluye desarrollo, opcionales y la identidad del lockfile', t => {
  const output = join(workspace(t), 'sbom.cdx.json');
  generateSbom(output);
  const { bomFormat, metadata, components, dependencies } = JSON.parse(readFileSync(output));
  assert.equal(bomFormat, 'CycloneDX');
  assert.equal(metadata.component.type, 'application');
  assert.equal(metadata.component.name, lock.name);
  assert.equal(metadata.component.version, lock.version);
  for (const name of ['electron', '@esbuild/linux-arm64', '@esbuild/win32-x64']) {
    assert.ok(components.some(c => c.name === name && c.version === lock.packages['node_modules/' + name].version));
  }
  assert.ok(dependencies.some(edge => edge.ref === metadata.component['bom-ref'] && edge.dependsOn.length > 0));
});

test('release rechaza diferencias de identidad o versión en cada manifiesto', () => {
  const pkg = require('../../package.json');
  assert.equal(verifyVersion(pkg, lock, pkg), pkg.version);
  for (const [dependencyLock, bundled] of [[{ ...lock, name: 'otro' }, pkg],
    [{ ...lock, packages: { '': { ...pkg, version: '0' } } }, pkg], [lock, { ...pkg, version: '0' }]]) {
    assert.throws(() => verifyVersion(pkg, dependencyLock, bundled), /incoherente/);
  }
});

test('release exige el aviso original, el manifiesto NSIS completo y el ejecutable', async t => {
  usePrivacyFixture(t);
  const dir = workspace(t), out = join(dir, 'win-unpacked'), notice = join(out, 'resources/THIRD-PARTY-NOTICES.md');
  mkdirSync(join(out, 'resources'), { recursive: true });
  mkdirSync(join(dir, 'generated'));
  const verify = async () => verifyPayload(out, await collectPackagedEntries(out), dir);
  await assert.rejects(verify, /THIRD-PARTY-NOTICES/);
  writeFileSync(notice, 'modificado');
  await assert.rejects(verify, /THIRD-PARTY-NOTICES/);
  copyFileSync(new URL('../../THIRD-PARTY-NOTICES.md', import.meta.url), notice);
  const manifest = join(dir, 'generated/remove-files.nsh');
  writeFileSync(manifest, 'incompleto');
  await assert.rejects(verify, /manifiesto NSIS/);
  writeFileSync(manifest, renderManifest(await collectPackagedEntries(out)));
  await assert.rejects(verify, error => error.missing.includes('ARCONTE.exe'));
});

test('release vincula el Setup a su versión, su huella completa y el manifiesto verificado', async t => {
  usePrivacyFixture(t);
  const dir = workspace(t), installer = 'ARCONTE-Setup-x64.exe', setup = join(dir, installer);
  const payload = { version: '1.0.0', manifestSha256: 'A'.repeat(64), nativeProgressSha256: 'B'.repeat(64) };
  writeFileSync(setup, 'fixture NSIS');
  const sha256 = createHash('sha256').update(readFileSync(setup)).digest('hex').toUpperCase();
  const record = { installer, sha256, ...payload };
  writeFileSync(join(dir, 'installer-verification.json'), JSON.stringify(record));
  assert.deepEqual(await verifyInstallerRecord(dir, payload), record);
  const receipt = join(dir, 'installer-verification.json');
  writeFileSync(receipt, JSON.stringify({ ...record, privateNote: 'unexpected' }));
  await assert.rejects(verifyInstallerRecord(dir, payload), /difieren/);
  writeFileSync(receipt, JSON.stringify(record));
  await assert.rejects(verifyInstallerRecord(dir, { ...payload, nativeProgressSha256: undefined }), /ArconteProgress/);
  for (const changed of [{ version: '2' }, { manifestSha256: '0'.repeat(64) }, { nativeProgressSha256: 'C'.repeat(64) }]) {
    await assert.rejects(verifyInstallerRecord(dir, { ...payload, ...changed }), /difieren/);
  }
  writeFileSync(setup, 'otro Setup');
  await assert.rejects(verifyInstallerRecord(dir, payload), /difieren/);
});

test('privacidad detecta un byte alterado en los datos del ASAR aunque su cabecera sea válida', async t => {
  usePrivacyFixture(t);
  const dir = workspace(t), source = join(dir, 'src'), resources = join(dir, 'resources');
  mkdirSync(source); mkdirSync(resources);
  writeFileSync(join(source, 'ejemplo.txt'), 'datos');
  const archive = join(resources, 'app.asar');
  await createPackage(source, archive);
  const content = readFileSync(archive);
  content[content.length - 1] ^= 1;
  writeFileSync(archive, content);
  await assert.rejects(verifyDistPrivacy(dir), /Integridad ASAR incorrecta: ejemplo.txt/);
});
