import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ForgeExternalService } from '../../packages/core/src/forge-external-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { externalRelease as release } from '../../packages/core/src/forge-external-catalog.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';

const ok = async () => true;
const signal = new AbortController().signal;
const project = 'forja-crc32-qa';

async function setup(t, signed = true) {
  const root = mkdtempSync(join(tmpdir(), 'forja-externa-'));
  const folder = join(root, 'project');
  mkdirSync(folder);
  mkdirSync(join(root, 'acp'));
  const item = { id: project, name: 'Proyecto QA', root: folder, createdAt: new Date().toISOString(), requestedModel: null,
    confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} };
  writeFileSync(join(root, 'acp', 'workspace-v1.json'), JSON.stringify({ format: 'arconte-acp-workspace', version: 1,
    projects: [item, { ...item, id: 'other' }], tasks: [] }));
  // This backend exercises the registry transitions. The live suite uses the provisioned VirtualBox backend.
  const state = { calls: 0, answer: release.qaOutput, identity: 'clon-1', execute: async () => state.answer };
  const lab = () => ({ identity: state.identity, backend: () => ({ execute: async (work, sig) => {
    state.calls++;
    assert.equal(work.resources.length, 0);
    return state.execute(work, sig);
  } }) });
  const verification = signedForgeFixture(root);
  const evidence = isolatedPackageEvidence('catalog', {
    packageId: release.id, version: release.version, packageSha256: release.packageSha256, sources: [],
  });
  if (signed) await verification.sign(evidence);
  const service = new ForgeExternalService(root, lab, verification.getTrustedKeys);
  const second = new ForgeExternalService(root, lab, verification.getTrustedKeys);
  t.after(() => { second.close(); service.close(); rmSync(root, { recursive: true, force: true }); });
  const policy = new PolicyBrokerService(root);
  const grant = () => policy.grantPermission({ projectId: project, agentId: 'forja', capability: 'child-process' });
  const prepare = async () => { await grant(); await service.qualify(project, ok, signal); await service.activate(project, release.packageSha256, ok); };
  const agent = () => ({ provider: 'codex', sessionId: 'native-123', activationId: service.review(project).activationId });
  return { service, second, grant, prepare, agent, state, folder, policy, verification, evidence };
}

test('El catálogo permite inspección sin firma y exige la misma firma al probar, aprobar y ejecutar', async t => {
  const { service, grant, verification, evidence, agent, state } = await setup(t, false);
  assert.equal(service.review(project).packageSha256, release.packageSha256);
  await grant();
  const qualify = () => service.qualify(project, ok, signal);
  await assert.rejects(qualify(), { code: 'invalid-signature' });
  await verification.sign({ ...evidence, version: '0.1.0' });
  await assert.rejects(qualify(), { code: 'invalid-signature' });
  assert.equal(state.calls, 0);
  await verification.sign(evidence);
  await qualify();
  await assert.rejects(service.activate(project, release.packageSha256, async () => {
    verification.setTrustedKeys({});
    return true;
  }), /forge:revoked/);
  verification.setTrustedKeys(verification.keys);
  await service.activate(project, release.packageSha256, ok);
  const actor = agent();
  verification.setTrustedKeys({});
  assert.equal(service.review(project).active, false);
  await assert.rejects(service.invoke(project, actor, 'ejemplo', signal), /forge:revoked/);
  verification.setTrustedKeys(verification.keys);
  await verification.sign(evidence);
  assert.equal(service.review(project).active, false, 'Otra firma no hereda la aprobación anterior');
  assert.equal(state.calls, 1);
});

test('Solo el paquete calificado y el proyecto aprobado pueden ejecutar la acción', async t => {
  const { service, second, grant, agent, state } = await setup(t);
  assert.equal(service.review(project).active, false);
  assert.throws(() => service.review('global'), /forge:project/);
  await assert.rejects(service.activate(project, release.packageSha256, ok), /forge:qualification/);
  await assert.rejects(service.qualify(project, ok, signal), /forge:permission/);
  await grant();
  await assert.rejects(service.qualify(project, async () => false, signal), /forge:approval/);
  assert.equal(state.calls, 0);
  state.answer = '00000000'; await assert.rejects(service.qualify(project, ok, signal), /forge:qa/);
  state.answer = 'CBF43926\r\n';
  await service.qualify(project, async summary => {
    assert.equal(summary.packageSha256, release.packageSha256);
    assert.equal(summary.projectId, project);
    return true;
  }, signal);
  await assert.rejects(service.activate(project, 'wrong', ok), /forge:qualification/);
  await assert.rejects(service.activate(project, release.packageSha256, async () => false), /forge:approval/);
  await service.activate(project, release.packageSha256, async reviewed => {
    assert.equal(reviewed.license, 'Apache-2.0'); assert.equal(reviewed.qaPassed, true);
    return true;
  });
  const authorized = agent();
  assert.equal(second.review(project).activationId, authorized.activationId);
  await assert.rejects(service.invoke('other', authorized, '123456789', signal), /forge:revoked/);
  await assert.rejects(service.invoke(project, { ...authorized, activationId: undefined }, 'a', signal), /forge:revoked/);
  await assert.rejects(service.invoke(project, authorized, 'é'.repeat(4097), signal), /forge:input/);
  for (const provider of ['desktop', 'codex', 'claude-code', 'antigravity']) {
    assert.equal(await service.invoke(project, { ...authorized, provider }, '123456789', signal), release.qaOutput);
  }
  state.answer = 'bad output';
  await assert.rejects(service.invoke(project, authorized, '', signal), /forge:output/);
  second.rollback(project);
  assert.equal(service.review(project).qaPassed, false);
  await assert.rejects(service.invoke(project, authorized, 'a', signal), /forge:revoked/);
  state.answer = release.qaOutput;
  await service.qualify(project, ok, signal); await service.activate(project, release.packageSha256, ok);
  await assert.rejects(service.invoke(project, authorized, 'a', signal), /forge:revoked/);
});

test('Revertir con el diálogo abierto invalida su aprobación aunque se repita el QA', async t => {
  const { service, second, grant } = await setup(t);
  await grant(); await service.qualify(project, ok, signal);
  await assert.rejects(service.activate(project, release.packageSha256, async () => {
    second.rollback(project);
    await second.qualify(project, ok, signal);
    return true;
  }), /forge:revoked/);
  assert.equal(service.review(project).active, false);
});

test('La reversión interrumpe una llamada en curso y un QA interrumpido no puede activar', async t => {
  const { service, second, agent, prepare, state } = await setup(t);
  await prepare();
  for (const kind of ['invoke', 'qa']) {
    const ready = Promise.withResolvers();
    state.execute = async (_work, sig) => {
      ready.resolve();
      await new Promise((_, reject) => sig.addEventListener('abort', () => reject(sig.reason), { once: true }));
    };
    const work = kind === 'qa' ? service.qualify(project, ok, signal) : service.invoke(project, agent(), '', signal);
    await ready.promise; second.rollback(project);
    await assert.rejects(work, /forge:revoked/);
    assert.equal(service.review(project).active, false);
  }
});

test('Cambiar la carpeta o la instantánea invalida el alcance y los permisos revocados bloquean otra ejecución', async t => {
  const { service, folder, state, prepare, policy, agent } = await setup(t);
  await prepare();
  const original = agent();
  const snapshot = await policy.getSnapshot();
  await policy.revokePermission({ grantId: snapshot.grants[0].id });
  assert.equal(service.review(project).active, false);
  await assert.rejects(service.invoke(project, original, '', signal), /forge:revoked/);
  await policy.grantPermission({ projectId: project, agentId: 'forja', capability: 'child-process' });
  assert.equal(service.review(project).active, false, 'La reposición del permiso conserva inválida la aprobación anterior');
  service.rollback(project, original.activationId);
  await service.qualify(project, ok, signal);
  await service.activate(project, release.packageSha256, ok);
  assert.throws(() => service.rollback(project, original.activationId), /forge:revoked/);
  const replacement = agent();
  state.identity = 'clon-2'; assert.equal(service.review(project).active, false);
  state.identity = 'clon-1';
  renameSync(folder, folder + '-anterior'); mkdirSync(folder);
  assert.equal(service.review(project).active, false);
  await assert.rejects(service.invoke(project, replacement, '', signal), /forge:revoked/);
  service.rollback(project, replacement.activationId);
  assert.equal(service.review(project).rollbackId, null);
});
