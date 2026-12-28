import { localPackageEvidence } from '../../packages/core/src/forge-local-evidence.ts';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ForgePackageReview, type ForgeReviewDialogs } from '../../packages/core/src/forge-package-review.ts';
import { ForgeIsolatedExecutor, parseForgePackage } from '../../packages/core/src/forge-isolated-executor.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { externalRelease } from '../../packages/core/src/forge-external-catalog.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = { root: join(root, 'project'), id: 'local-test' };
  mkdirSync(project.root);
  const v = signedForgeFixture(root);
  const policy = new PolicyBrokerService(root);
  const grant = (capability: 'file-read' | 'file-write' | 'child-process') => policy.grantPermission({
    projectId: project.id, agentId: 'forja', capability,
    ...(capability !== 'child-process' ? { pathScope: project.root } : {}),
  });
  const session = new ForgePackageReview(policy, v.gate, v.getTrustedKeys);
  const file = join(project.root, 'paquete.json');
  const source = join(project.root, 'entrada.ps1');
  const output = join(project.root, 'solicitud.json');
  const dialogs: ForgeReviewDialogs = {
    async open(ext) { return ext === '.ps1' ? source : file; },
    async save(_name, purpose) { return purpose === 'package' ? file : output; },
    assertActive() {},
  };
  const prepare = (action: string, fields = {}) => session.prepare(project, { action, projectId: project.id, ...fields }, dialogs);
  return { root, project, v, policy, grant, session, dialogs, file, source, output, prepare };
}
const adapter = { id: 'convert-local', version: '1.2.0' };

test('Los paquetes no admiten propiedades duplicadas ni bytes ambiguos', () => {
  const sample = '{"schemaVersion":1,"id":"uno","version":"1.0.0","script":"texto \\"id\\":1"}';
  assert.equal(parseForgePackage(Buffer.from(sample)).id, 'uno');
  assert.throws(() => parseForgePackage(Buffer.from(sample.replace('1,"id"', '1,"\\u0069d":"dos","id"'))), /repetidos/);
  assert.throws(() => parseForgePackage(Buffer.from([255, 254, 1])), /UTF-8/);
});

test('Al confirmar el destino se comprueban de nuevo el adaptador y los permisos de origen', async t => {
  const { prepare, dialogs, source, file, grant, policy, project } = setup(t);
  writeFileSync(source, 'original');
  await grant('file-read');
  await grant('file-write');
  dialogs.save = async () => {
    writeFileSync(source, 'modificado');
    return file;
  };
  await assert.rejects(prepare('adapter', adapter), /cambió durante/);
  assert.equal(existsSync(file), false);
  dialogs.save = async () => {
    const decision = policy.inspectAccess({ projectId: project.id, capability: 'file-read', agentId: 'forja', targetPath: source });
    await policy.revokePermission({ grantId: decision.grantId! });
    return file;
  };
  await assert.rejects(prepare('adapter', adapter), /Cambió el permiso/);
  assert.equal(existsSync(file), false);
});

test('Una ficha permite empaquetar un adaptador local y pedir revisión sin activar, ejecutar o compartir el código', async t => {
  const { prepare, source, file, output, grant, project, v, session, policy } = setup(t);
  writeFileSync(source, 'Write-Output "Texto de prueba"');
  await assert.rejects(prepare('adapter', adapter), /lectura/);
  await grant('file-read');
  await assert.rejects(prepare('adapter', adapter), /escritura/);
  await grant('file-write');
  const first = await prepare('adapter', adapter);
  assert.ok(first);
  assert.equal(first.trust, 'unsigned');
  assert.equal(first.savedName, 'paquete.json');
  const { receiptId } = first;
  const raw = readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(raw), { schemaVersion: 1, ...adapter, script: 'Write-Output "Texto de prueba"', sources: [] });
  assert.equal((await prepare('export', { receiptId }))?.savedName, 'solicitud.json');
  const request = readFileSync(output, 'utf8');
  assert.doesNotMatch(request, /Texto de prueba|entrada\.ps1|local-test|script|qaPassed|authorAgentId|arconte-review-/);
  const doc = JSON.parse(request);
  assert.deepEqual(doc, { schemaVersion: 1, kind: 'forge-verification-request', target: 'isolated-json',
    evidence: isolatedPackageEvidence('isolated-json', { packageId: adapter.id, version: adapter.version, packageSha256: first.sha256, sources: [] }) });
  await assert.rejects(prepare('export', { receiptId }), /conservar el original/);
  await assert.rejects(prepare('adapter', adapter), /conservar el original/);
  assert.equal(readFileSync(file, 'utf8'), raw);
  assert.equal((await v.gate.getSnapshot()).approvals.length, 0);
  await v.sign(doc.evidence);
  assert.equal((await prepare('refresh', { receiptId }))?.trust, 'verified');
  let calls = 0;
  const executor = new ForgeIsolatedExecutor(policy, {
    async execute(work) { calls++; assert.equal(work.script, JSON.parse(raw).script); return 'simulado'; },
  }, undefined, summary => v.gate.requireIsolatedAttestation(isolatedPackageEvidence('isolated-json', summary), v.getTrustedKeys()));
  const run = (approved: boolean) => executor.run({ projectRoot: project.root, projectId: project.id,
    ...session.forExecution(project, receiptId) }, async () => approved, new AbortController().signal);
  await assert.rejects(run(true), /child-process/);
  await grant('child-process');
  await assert.rejects(run(false), /forge:approval/);
  assert.equal(calls, 0);
  assert.equal((await run(true)).stdout, 'simulado');
  assert.equal(calls, 1);
  writeFileSync(file, raw + '\n');
  await assert.rejects(run(true), /cambió/);
  await assert.rejects(prepare('refresh', { receiptId }), /cambió/);
  assert.throws(() => session.forExecution(project, receiptId));
  assert.equal(calls, 1);
});

test('La solicitud del catálogo corresponde a la distribución exacta y no acepta otra firma', async t => {
  const { prepare, output, grant, v, project, session } = setup(t);
  const review = await prepare('catalog');
  assert.ok(review);
  const { receiptId } = review;
  assert.throws(() => session.forExecution(project, receiptId));
  await grant('file-write');
  await prepare('export', { receiptId });
  const doc = JSON.parse(readFileSync(output, 'utf8'));
  const expected = { packageId: externalRelease.id, version: externalRelease.version, packageSha256: externalRelease.packageSha256, sources: [] };
  assert.equal(review.localAdapter, 'crc');
  assert.deepEqual(doc.evidence, localPackageEvidence('catalog', expected));
  await v.sign(isolatedPackageEvidence('catalog', expected));
  assert.equal((await prepare('refresh', { receiptId }))?.trust, 'unsigned');
  await v.sign(isolatedPackageEvidence('isolated-json', expected));
  assert.equal((await prepare('refresh', { receiptId }))?.trust, 'unsigned');
  await v.sign(doc.evidence);
  assert.equal((await prepare('refresh', { receiptId }))?.trust, 'verified');
  v.setTrustedKeys({});
  assert.equal((await prepare('refresh', { receiptId }))?.trust, 'no-key');
});

test('La revisión no acepta rutas del renderer, enlaces, otro proyecto ni otro contexto de ventana', async t => {
  const { prepare, dialogs, project, root, session, grant, file, source, v, policy } = setup(t);
  await grant('file-write');
  await grant('file-read');
  await assert.rejects(prepare('adapter', { ...adapter, script: 'ignorado' }));
  await assert.rejects(prepare('inspect', { packagePath: file }));
  await assert.rejects(prepare('csv', { ...adapter, id: '../otra' }));
  const outside = join(root, 'otro.json');
  const save = dialogs.save;
  dialogs.save = async () => outside;
  await assert.rejects(prepare('csv', adapter));
  assert.equal(existsSync(outside), false);
  dialogs.save = async () => null;
  assert.equal(await prepare('csv', adapter), null);
  dialogs.save = save;
  const review = await prepare('csv', adapter);
  assert.ok(review);
  assert.throws(() => session.forExecution({ ...project, id: 'distinto' }, review.receiptId));
  assert.throws(() => new ForgePackageReview(policy, v.gate, v.getTrustedKeys).forExecution(project, review.receiptId));
  const again = await prepare('inspect');
  assert.equal(again?.sha256, review.sha256);
  assert.throws(() => session.forExecution(project, review.receiptId));
  linkSync(file, source);
  await assert.rejects(prepare('inspect'), /identidad|enlace|archivo/i);
  dialogs.assertActive = () => { throw new Error('ventana cerrada'); };
  await assert.rejects(prepare('adapter', adapter), /ventana cerrada/);
});
