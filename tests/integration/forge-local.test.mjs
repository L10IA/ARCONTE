import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { getForgeVerifierTrustedKeys } from '../../apps/desktop/src/main/forge-trust.ts';
import { ForgeLocalBackend } from '../../packages/core/src/forge-local-backend.ts';
import { localPackageEvidence } from '../../packages/core/src/forge-local-evidence.ts';
import { ForgeExternalService } from '../../packages/core/src/forge-external-service.ts';
import { externalRelease as crc } from '../../packages/core/src/forge-external-catalog.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { ForgeIsolatedExecutor } from '../../packages/core/src/forge-isolated-executor.ts';
import { buildForgePackage } from '../../packages/core/src/forge-package-builder.ts';
import { ForgePackageReview } from '../../packages/core/src/forge-package-review.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = buildForgePackage('csv-json', '1.0.0', null);
const pkg = { packageId: 'csv-json', version: '1.0.0', packageSha256: sha(bytes), sources: [] };
const release = { packageId: crc.id, version: crc.version, packageSha256: crc.packageSha256, sources: [] };
const csv = 'nombre,detalle\r\ncafé,"dijo ""hola"", 1"\r\n';
const yes = async () => true;
const signal = new AbortController().signal;
const projectId = 'local-test';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-forja-wasm-'));
  const projectRoot = join(root, 'proyecto');
  mkdirSync(projectRoot);
  mkdirSync(join(root, 'acp'));
  const project = { id: projectId, name: projectId, root: projectRoot, preferences: {},
    createdAt: new Date().toISOString(), requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null };
  writeFileSync(join(root, 'acp', 'workspace-v1.json'), JSON.stringify({
    format: 'arconte-acp-workspace', version: 1, projects: [project, { ...project, id: 'otro' }], tasks: [],
  }));
  const policy = new PolicyBrokerService(root);
  const fixture = signedForgeFixture(root);
  const request = { projectRoot, projectId, packagePath: join(projectRoot, 'paquete.json'), inputPath: join(projectRoot, 'datos.csv') };
  writeFileSync(request.packagePath, bytes);
  writeFileSync(request.inputPath, csv);
  const grant = capability => policy.grantPermission({ agentId: 'forja', projectId, capability,
    ...(capability === 'file-read' ? { pathScope: projectRoot } : {}) });
  const backend = new ForgeLocalBackend('isolated-json');
  const verify = summary => fixture.gate.requireIsolatedAttestation(localPackageEvidence('isolated-json', summary), fixture.getTrustedKeys());
  const executor = new ForgeIsolatedExecutor(policy, backend, () => assert.fail('No descargar'), verify);
  t.after(() => {
    assert.equal(existsSync(join(root, 'forge', 'virtualbox.json')), false);
    assert.equal(existsSync(join(root, 'forge', 'jobs')), false);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, project, policy, fixture, request, grant, backend, executor };
}

test('CSV en el adaptador real exige permisos, versión, firma específica y aprobación sobre la entrada exacta', async t => {
  const { fixture, grant, executor, request, project, policy } = setup(t);
  const session = new ForgePackageReview(policy, fixture.gate, fixture.getTrustedKeys);
  const run = (approve = yes) => executor.run(request, approve, signal);
  await assert.rejects(run(), /child-process/);
  await grant('child-process');
  await assert.rejects(run(), /file-read/);
  await grant('file-read');
  const receipt = await session.prepare(project, { projectId, action: 'inspect' },
    { open: async () => request.packagePath, assertActive() {}, save: async () => null });
  assert.equal(receipt.localAdapter, 'csv');
  assert.equal(receipt.trust, 'unsigned');
  assert.throws(() => session.forLocalExecution(project, receipt.receiptId), /forge:verification/);
  Object.assign(request, session.forExecution(project, receipt.receiptId));
  const evidence = localPackageEvidence('isolated-json', pkg);
  assert.deepEqual(evidence.effectivePermissions.processes, []);
  assert.deepEqual(evidence.effectivePermissions.files, []);
  assert.equal(evidence.fileSha256s['adapter.wasm'].length, 64);
  await fixture.sign(isolatedPackageEvidence('isolated-json', pkg));
  assert.throws(() => session.forLocalExecution(project, receipt.receiptId), /forge:verification/);
  await assert.rejects(run(), { code: 'invalid-signature' });
  await fixture.sign({ ...evidence, fileSha256s: { ...evidence.fileSha256s, 'adapter.wasm': sha('distinto') } });
  await assert.rejects(run(), { code: 'invalid-signature' });
  await fixture.sign(evidence);
  await assert.rejects(run(async () => false), /forge:approval/);
  const result = await run(async approval => {
    assert.equal(approval.inputSha256, sha(csv));
    assert.equal(approval.packageSha256, sha(bytes));
    return true;
  });
  assert.deepEqual(JSON.parse(result.stdout), [{ nombre: 'café', detalle: 'dijo "hola", 1' }]);
  await assert.rejects(run(async () => { writeFileSync(request.inputPath, 'a\nb'); return true; }), /forge:review/);
  await assert.rejects(run(async () => { writeFileSync(request.packagePath, Buffer.concat([bytes,Buffer.from(' ')])); return true; }), /forge:review/);
});

test('Bloqueo previo de otras versiones, scripts, recursos, formatos y entradas excesivas', async t => {
  const { fixture, grant, executor, request } = setup(t);
  await grant('file-read'); await grant('child-process');
  await fixture.sign(localPackageEvidence('isolated-json', pkg));
  const deny = async () => assert.fail('No debe pedir consentimiento para un paquete incompatible');
  for (const candidate of [Buffer.from(bytes.toString() + '\n'), crc.packageBytes,
    buildForgePackage('csv-json', '1.0.1', null), buildForgePackage('csv-json', '1.0.0', Buffer.from('fixture')),
    Buffer.from(JSON.stringify({ ...JSON.parse(bytes), sources: [{ url:'https://fuente.test/a',sha256:sha('a') }] }))]) {
    writeFileSync(request.packagePath, candidate);
    await assert.rejects(executor.run(request, deny, signal), /local-unsupported/);
  }
  writeFileSync(request.packagePath, bytes);
  await assert.rejects(executor.run({ ...request, inputPath: undefined }, deny, signal), /local-input/);
  writeFileSync(request.inputPath, Buffer.alloc(65537));
  await assert.rejects(executor.run(request, deny, signal), /file-size/);
  for (const sample of [Buffer.of(0xff), 'a,a\n1,2', 'nombre\n"sin cierre', 'a'.repeat(200) + '\n' + '1\n'.repeat(400)]) {
    writeFileSync(request.inputPath, sample);
    await assert.rejects(executor.run(request, yes, signal), /local-input/);
  }
});

test('Revocar, invalidar la firma o cancelar no publica salida. La siguiente llamada empieza limpia', async t => {
  const { grant, fixture, executor, request, backend, policy } = setup(t);
  await grant('child-process'); await grant('file-read');
  await fixture.sign(localPackageEvidence('isolated-json', pkg));
  const permit = (await policy.getSnapshot()).grants.find(g => g.capability === 'file-read');
  const execute = backend.executeLocal.bind(backend);
  let started = 0;
  backend.executeLocal = async (...args) => {
    const pending = execute(...args);
    started++;
    if (started === 1) await policy.revokePermission({ grantId: permit.id });
    else if (started === 2) fixture.setTrustedKeys({});
    return pending;
  };
  await assert.rejects(executor.run(request, yes, signal), /forge:revoked/);
  await assert.rejects(executor.run(request, yes, signal), /file-read/);
  await grant('file-read');
  await assert.rejects(executor.run(request, yes, signal), { code: 'invalid-signature' });
  fixture.setTrustedKeys(fixture.keys);
  const cancel = new AbortController();
  const summary = { ...pkg, projectId, inputSha256: sha(csv) };
  const pending = execute(summary, Buffer.from(csv), cancel.signal);
  cancel.abort(new Error('cancelación de prueba'));
  await assert.rejects(pending, /cancelación de prueba/);
  await assert.rejects(execute(summary, Buffer.from('otra'), signal), /local-integrity/);
  assert.match((await executor.run(request, yes, signal)).stdout, /café/);
  assert.equal(started, 3);
});

test('CRC-32 local real, sin configuración externa, con firma de prueba, calificación, reapertura, revocación y reversión', async t => {
  const { root, grant, policy, fixture } = setup(t);
  await grant('child-process');
  const open = (keys = fixture.getTrustedKeys) => new ForgeExternalService(root, undefined, keys);
  let service = open();
  try {
    await fixture.sign(isolatedPackageEvidence('catalog', release));
    await assert.rejects(service.qualify(projectId, yes, signal), { code:'invalid-signature' });
    await fixture.sign(localPackageEvidence('catalog', release));
    service.close(); service = open(getForgeVerifierTrustedKeys);
    await assert.rejects(service.qualify(projectId, yes, signal), { code: 'invalid-signature' });
    service.close(); service = open();
    await service.qualify(projectId, yes, signal);
    assert.equal(service.review(projectId).active, false);
    await service.activate(projectId, crc.packageSha256, yes);
    const activationId = service.review(projectId).activationId;
    assert.ok(activationId);
    const actor = {provider:'desktop',sessionId:'sesion-local',activationId};
    service.close(); service = open();
    assert.equal(service.review(projectId).activationId, activationId);
    for (const text of ['123456789','Arconte ñ 🦊','', 'a'.repeat(8192)]) {
      const expected = crc32(Buffer.from(text)).toString(16).toUpperCase().padStart(8,'0');
      assert.equal(await service.invoke(projectId, actor, text, signal), expected);
    }
    await assert.rejects(service.invoke(projectId, actor, 'a'.repeat(8193), signal), /forge:input/);
    await assert.rejects(service.invoke('otro', actor, 'datos', signal), /forge:revoked/);
    const grantId = (await policy.getSnapshot()).grants[0].id;
    await policy.revokePermission({ grantId });
    await grant('child-process');
    await assert.rejects(service.invoke(projectId, actor, 'datos', signal), /forge:revoked/);
    service.rollback(projectId, activationId);
    assert.equal(service.review(projectId).rollbackId, null);
  } finally { service.close(); }
});
