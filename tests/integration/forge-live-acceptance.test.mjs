import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getForgeVerifierTrustedKeys } from '../../apps/desktop/src/main/forge-trust.ts';
import { externalRelease as release } from '../../packages/core/src/forge-external-catalog.ts';
import { ForgeExternalService } from '../../packages/core/src/forge-external-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';
import { catalogEvidence, checkAgent, invokeDesktop, parseAcceptanceArgs, revertActivation } from '../forge/external-acceptance.mjs';
import { inspectColdClone } from '../forge/clone-identity.ts';
import { readLiveAttestation, requirePackageScope } from '../forge/live-attestation.ts';

const projectId = 'crc32';
const signal = new AbortController().signal;
const approve = async () => true;

function fakeLab(t) {
  const root = mkdtempSync(join(tmpdir(), 'forja-acceptance-'));
  const project = join(root, 'project');
  mkdirSync(project);
  mkdirSync(join(root, 'acp'));
  writeFileSync(join(root, 'acp', 'workspace-v1.json'), JSON.stringify({
    format: 'arconte-acp-workspace', version: 1, tasks: [],
    projects: [{ id: projectId, root: project, name: 'Sintético', createdAt: new Date().toISOString(), preferences: {},
      requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null }],
  }));
  const verification = signedForgeFixture(root);
  const policy = new PolicyBrokerService(root);
  const backend = { calls: 0, output: release.qaOutput, async execute() { this.calls++; return this.output; } };
  const service = new ForgeExternalService(root, () => ({ identity: 'synthetic', backend: () => backend }), verification.getTrustedKeys);
  t.after(() => { service.close(); rmSync(root, { recursive: true, force: true }); });
  async function qualify() {
    await verification.sign(catalogEvidence());
    await policy.grantPermission({ projectId, agentId: 'forja', capability: 'child-process' });
    await service.qualify(projectId, approve, signal);
  }
  async function activate() {
    await qualify();
    await service.activate(projectId, release.packageSha256, approve);
    return service.review(projectId).activationId;
  }
  return { root, verification, service, backend, activate, qualify };
}

test('se omiten agentes por defecto y solo se admiten opciones explícitas y únicas', () => {
  const args = ['lab', 'public.json'];
  const exe = join(tmpdir(), 'cliente.exe');
  assert.equal(parseAcceptanceArgs(args).agents.size, 0);
  assert.deepEqual([...parseAcceptanceArgs([...args, '--codex', exe]).agents], [['codex', exe]]);
  for (const bad of [['lab'], ['lab', exe, exe, exe], [...args, '--codex'], [...args, '--trusted-keys', exe],
    [...args, '--codex', exe, '--codex', exe]]) assert.throws(() => parseAcceptanceArgs(bad));
});

test('una firma sintética no puede dar confianza al ensayo vivo aunque tenga el alcance del catálogo', async t => {
  const { root, verification, backend } = fakeLab(t);
  const signed = await verification.sign(catalogEvidence());
  const file = join(root, 'public.json');
  writeFileSync(file, JSON.stringify(signed));
  await assert.rejects(readLiveAttestation(file, catalogEvidence()), /firmantes de confianza|Llave pública desconocida|Firma Ed25519 inválida/);
  if (!Object.keys(getForgeVerifierTrustedKeys()).length) {
    await assert.rejects(readLiveAttestation(join(root, 'no-existe.json'), catalogEvidence()), /firmantes de confianza/);
  }
  assert.equal(backend.calls, 0);
});

test('la revisión previa exige origen, versión, bytes, archivos, permisos y diff exactos', async t => {
  const { verification } = fakeLab(t);
  const { payload } = await verification.sign(catalogEvidence());
  requirePackageScope(payload, catalogEvidence());
  for (const changed of [
    { acquisitionId: 'isolated-json:' + release.id }, { capabilityId: 'otro' }, { version: '1.2.1' },
    { packageSha256: '1'.repeat(64) }, { fileSha256s: {} }, { diffEntries: [] },
    { effectivePermissions: { ...payload.effectivePermissions, processes: ['powershell.exe'] } },
  ]) assert.throws(() => requirePackageScope({ ...payload, ...changed }, catalogEvidence()), /paquete exacto/);
});

test('primero QA, después llamada Desktop con aprobación y rechazo con el mismo ID al revertir', async t => {
  const { service, backend, activate } = fakeLab(t);
  const activationId = await activate();
  assert.equal(backend.calls, 1);
  const desktop = await invokeDesktop(service, projectId, activationId, signal);
  assert.equal(desktop.actor.activationId, activationId);
  assert.equal(desktop.output, release.qaOutput);
  assert.equal(backend.calls, 2);
  assert.equal((await revertActivation(service, projectId, desktop)).passed, true);
  assert.equal(backend.calls, 2);
});

test('sin fila, sin activación o con salida incorrecta la limpieza no acredita la reversión', async t => {
  const { service, backend, qualify } = fakeLab(t);
  assert.equal((await revertActivation(service, projectId)).status, 'skipped');
  await qualify();
  assert.equal((await revertActivation(service, projectId)).passed, null);
  await qualify();
  await service.activate(projectId, release.packageSha256, approve);
  backend.output = '00000000';
  await assert.rejects(invokeDesktop(service, projectId, service.review(projectId).activationId, signal));
  assert.equal((await revertActivation(service, projectId)).passed, null);
  assert.equal(service.review(projectId).active, false);
});

test('no atribuye una retirada anterior al ensayo actual', async t => {
  const { service, activate } = fakeLab(t);
  const id = await activate();
  const desktop = await invokeDesktop(service, projectId, id, signal);
  service.rollback(projectId, id);
  await assert.rejects(revertActivation(service, projectId, desktop), { code: 'ERR_ASSERTION' });
});

test('un agente sin cuenta acreditada queda pendiente sin autorizar el envío', async () => {
  const result = await checkAgent({
    provider: 'antigravity', signal, answer: () => assert.fail('Nunca debe solicitar envío'),
    runTurn: async api => {
      assert.equal(await api.approveDispatch(api.provider, false, api.text), false);
      throw new Error('Envío detenido');
    },
  });
  assert.equal(result.status, 'pending');
  assert.equal(result.passed, null);
});

test('sin consentimiento no se autoriza ninguna invocación del agente', async () => {
  const session = { provider: 'codex', projectId, sessionId: 's', activationId: 'a' };
  let calls = 0;
  await assert.rejects(checkAgent({
    projectId, provider: 'codex', signal, activationId: 'a', service: { invoke() { calls++; } }, answer: async () => false,
    runTurn: async api => {
      assert.equal(await api.approveDispatch(api.provider, true, api.text), false);
      await api.invoke(session, api.text, signal);
    },
  }), { code: 'ERR_ASSERTION' });
  assert.equal(calls, 0);
});

test('el recibo del agente exige ejecución, sesión y consentimiento sobre la entrada aprobada', async t => {
  const { service, activate, backend } = fakeLab(t);
  const activationId = await activate();
  const options = { projectId, provider: 'codex', signal, service, activationId, answer: approve };
  const session = { provider: 'codex', projectId, sessionId: 's', activationId };
  const reply = { provider: 'codex', sessionId: 's', nativeSessionId: 'native-test', output: release.qaOutput };
  await assert.rejects(checkAgent({ ...options, runTurn: async () => reply }));
  const result = await checkAgent({ ...options, runTurn: async api => {
    assert.equal(await api.approveDispatch(api.provider, true, api.text), true);
    assert.equal(await api.list(session), activationId);
    assert.equal(await api.invoke(session, api.text, signal), reply.output);
    return reply;
  } });
  assert.equal(result.passed, true);
  assert.match(result.nativeSessionSha256, /^[0-9a-f]{64}$/);
  assert.equal(backend.calls, 2);
});

const cloneConfig = { vmId: 'aaaaaaaa-1111-2222-3333-444444444444', snapshotId: 'bbbbbbbb-1111-2222-3333-444444444444' };
const directory = 'C:\\Clones\\Prueba';
function info(changes = {}) {
  const fields = {
    UUID: cloneConfig.vmId.toUpperCase(), CurrentSnapshotUUID: cloneConfig.snapshotId,
    VMState: 'poweroff', CfgFile: directory + '\\Windows.vbox', LogFldr: directory + '\\Logs', ...changes,
  };
  return Object.entries(fields).map(([key, value]) => key + '=' + JSON.stringify(value)).join('\r\n');
}

test('E3-4 identifica el clon y obtiene el bloqueo y registro del CfgFile efectivo', () => {
  const clone = inspectColdClone(cloneConfig, 'c:/clones/prueba/', vmId => {
    assert.equal(vmId, cloneConfig.vmId);
    return info();
  });
  assert.equal(clone.lockPath, directory + '\\.arconte-forge.lock');
  assert.equal(clone.logPath, directory + '\\Logs\\VBox.log');
  assert.equal(clone.identity.vmId, cloneConfig.vmId);
  assert.equal(clone.identity.snapshotId, cloneConfig.snapshotId);
  assert.match(clone.identity.configPathSha256, /^[0-9a-f]{64}$/);
  assert.match(clone.identity.logPathSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(clone.identity.configPathSha256, clone.identity.logPathSha256);
  assert.ok(!JSON.stringify(clone.identity).includes('Clones'));
});

test('E3-4 rechaza una carpeta ajena aunque el UUID y la instantánea coincidan', () => {
  assert.throws(() => inspectColdClone(cloneConfig, directory + '2', () => info()), /CfgFile/);
  assert.throws(() => inspectColdClone(cloneConfig, directory, () => info({ LogFldr: 'D:\\Otra\\Logs' })), /registros/);
  assert.throws(() => inspectColdClone(cloneConfig, directory, () => info({ CfgFile: '\\\\host\\share\\otro.vbox' })), /local/);
});

test('E3-4 bloquea identificadores inválidos, cambiados o ambiguos y clones encendidos', () => {
  const invalid = () => assert.fail('No consultar VirtualBox con un identificador inválido');
  assert.throws(() => inspectColdClone({ ...cloneConfig, vmId: '--version' }, directory, invalid), /UUID válidos/);
  assert.throws(() => inspectColdClone({ ...cloneConfig, snapshotId: '' }, directory, invalid), /UUID válidos/);
  assert.throws(() => inspectColdClone(cloneConfig, directory, () => info({ UUID: cloneConfig.snapshotId })), /otro clon/);
  assert.throws(() => inspectColdClone(cloneConfig, directory, () => info({ CurrentSnapshotUUID: cloneConfig.vmId })), /instantánea/);
  assert.throws(() => inspectColdClone(cloneConfig, directory, () => info({ VMState: 'running' })), /apagado/);
  assert.throws(() => inspectColdClone(cloneConfig, directory, () => info() + '\nUUID="otro"'), /repitió/);
});
