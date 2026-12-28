import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ForgeVerifierError } from '../../packages/contracts/src/forge-verifier.ts';
import { maxForgeAttestationBytes, readPublicForgeAttestation } from '../../packages/contracts/src/forge-attestation-file.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import { computePackageDiff, ForgeActivationGateService, signForgeAttestation } from '../../packages/core/src/forge-independent-verifier.ts';
import { ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { createForgeVerifierHandler } from '../../apps/desktop/src/main/governance/forge-verifier-handler.ts';
import { registerForgeVerifier } from '../../apps/desktop/src/main/governance/forge-verifier.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';
import { makeEvidence, makeRequest, makeVerifierPayload } from '../fixtures/forge-verifier-e66.ts';

async function withEnv(fn: (env: { registry: ForgeManifestRegistry; acquisition: ForgeAcquisitionService; gate: ForgeActivationGateService; privateKey: string; publicKey: string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'desktop-verifier-'));
  try {
    const dataRoot = join(root, 'data'); mkdirSync(dataRoot);
    const now = () => new Date('2026-12-02T13:40:00.000Z');
    const gate = new ForgeActivationGateService(dataRoot, { now });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const registry = new ForgeManifestRegistry(dataRoot, { now, verification: { gate, getTrustedKeys: () => ({ 'verifier-key-2026': publicKey }) } });
    const acquisition = new ForgeAcquisitionService(dataRoot, {
      registry, now,
      prototypeRunner: ({ workspaceDir }) => { writeFileSync(join(workspaceDir, 'index.mjs'), 'export const v = 1;\n'); return { packageFiles: ['index.mjs'] }; },
      qaRunner: () => ({ runId: 'qa-1', evidence: makeEvidence('qa-1') }),
    });
    await fn({ registry, acquisition, gate, privateKey, publicKey });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('assertSender precede cualquier acceso al servicio', async () => withEnv(async ({ gate, acquisition, registry }) => {
  let touched = false;
  const guarded = new Proxy(gate, { get(target, key, receiver) { touched = true; return Reflect.get(target, key, receiver); } });
  let channel = ''; let listener: (...args: any[]) => Promise<unknown> = async () => {};
  registerForgeVerifier(() => { throw new Error('sender rechazado'); }, guarded, { acquisition, registry }, { handle: ((name: string, fn: typeof listener) => { channel = name; listener = fn; }) as any });
  assert.equal(channel, desktopChannels.forgeVerifier);
  await assert.rejects(() => listener({}, 'getSnapshot'), /sender rechazado/);
  assert.equal(touched, false);
}));

test('frontera IPC rechaza métodos, claves y prototipos; oculta rutas', async () => withEnv(async ({ gate, acquisition, registry }) => {
  const handle = createForgeVerifierHandler(gate, { acquisition, registry });
  await assert.rejects(() => handle('unknown'), /Operación desconocida/);
  await assert.rejects(() => handle('getSnapshot', {}), /Parámetros inválidos/);
  for (const key of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir', 'workspaceDir', 'packageDir', 'sourceDir', 'sourceFiles', 'trustedKeys', 'privateKey', 'privateKeyPem', '__proto__', 'constructor', 'prototype']) {
    for (const nested of [false, true]) for (const enumerable of [false, true]) {
      const obj = Object.create(null); Object.defineProperty(obj, key, { value: 'x', enumerable });
      await assert.rejects(() => handle('recordAttestation', nested ? { attestation: [obj] } : obj), /Campo IPC prohibido/);
    }
  }
  for (const input of [new Date(), Object.create({ inherited: true }), { attestation: new Date() }]) await assert.rejects(() => handle('recordAttestation', input), /Campo IPC prohibido/);
  await assert.rejects(() => handle('verifyAndActivate', { acquisitionId: 'x', attestationId: undefined, approvalId: 'x' }), /metros inv.lidos/);
  await assert.rejects(() => handle('verifyAndActivate', { acquisitionId: 'x', attestationId: 'x', approvalId: undefined }), /metros inv.lidos/);
  const cycle: any = {}; cycle.self = cycle;
  await assert.rejects(() => handle('recordAttestation', cycle), /Parámetros inválidos/);
  const snap = await handle('getSnapshot') as any;
  assert.equal(snap.statePath, 'activation-gate-v1.json'); assert.deepEqual(snap.trustedKeyIds, []);
  gate.getSnapshot = async () => { throw new ForgeVerifierError('unsafe-path', 'error C:\\Users\\secret\\state.json y /home/secret/file'); };
  await assert.rejects(() => handle('getSnapshot'), (e: any) => e instanceof ForgeVerifierError && e.code === 'unsafe-path' && !/secret/.test(e.message));
  gate.getSnapshot = async () => { throw new Error('/home/secret/file'); };
  await assert.rejects(() => handle('getSnapshot'), (e: any) => e.message === 'No se pudo completar la operación del verificador.');
}));

test('custodia vacía falla cerrada y no admite llaves desde renderer', async () => withEnv(async ({ gate, acquisition, registry, privateKey, publicKey }) => {
  const record = await acquisition.startAcquisition(makeRequest('1.0.0'));
  assert.ok(record.proposal);
  const signed = signForgeAttestation(makeVerifierPayload({ proposal: record.proposal, diffEntries: computePackageDiff(null, record.proposal.digests.fileSha256s) }), privateKey);
  const handle = createForgeVerifierHandler(gate, { acquisition, registry });
  await assert.rejects(() => handle('recordAttestation', { attestation: signed }), (e: any) => e instanceof ForgeVerifierError && e.code === 'invalid-signature');
  await assert.rejects(() => handle('recordAttestation', { attestation: signed, trustedKeys: { 'verifier-key-2026': publicKey } }), /Campo IPC prohibido/);
  assert.equal((await gate.getSnapshot()).attestations.length, 0);
}));

test('archivo público de FORJA: revisión local, rechazo antes de guardar e importación sin aprobar ni activar', async () =>
  withEnv(async ({ gate, acquisition, registry, privateKey, publicKey }) => {
    const { proposal } = await acquisition.startAcquisition(makeRequest('1.0.0'));
    assert.ok(proposal);
    const signed = signForgeAttestation(makeVerifierPayload({
      proposal, diffEntries: computePackageDiff(null, proposal.digests.fileSha256s),
    }), privateKey);
    const handle = createForgeVerifierHandler(gate, {
      acquisition, registry, getTrustedKeys: () => ({ 'verifier-key-2026': publicKey }),
    });
    const file = (value: unknown, name = 'atestacion.json') => new File([JSON.stringify(value)], name);
    await assert.rejects(readPublicForgeAttestation(file(signed, 'firma.txt')), { code: 'invalid-input' });
    await assert.rejects(readPublicForgeAttestation(new File(['x'.repeat(maxForgeAttestationBytes + 1)], 'a.json')), { code: 'invalid-input' });
    await assert.rejects(readPublicForgeAttestation(new File(['{'], 'a.json')), { code: 'invalid-input' });
    for (const invalid of [
      { ...signed, privateKeyPem: 'material de prueba' },
      // Even a public PEM header is forbidden in a display field.
      { ...signed, payload: { ...signed.payload, verifierId: '-----BEGIN PUBLIC KEY-----' } },
      { ...signed, payload: { ...signed.payload, trustedKeys: {} } },
      { ...signed, payload: { ...signed.payload, effectivePermissions: { ...signed.payload.effectivePermissions, script: 'rechazar' } } },
      { ...signed, payload: { ...signed.payload, diffEntries: [{ path: 'sin huellas' }] } },
    ]) {
      await assert.rejects(readPublicForgeAttestation(file(invalid)), { code: 'invalid-input' });
      await assert.rejects(handle('recordAttestation', { attestation: invalid }));
    }
    const oversized = { ...signed, payload: { ...signed.payload, effectivePermissions: {
      ...signed.payload.effectivePermissions, files: Array(256).fill('x'.repeat(1024)),
    } } };
    await assert.rejects(handle('recordAttestation', { attestation: oversized }), { code: 'invalid-input' });
    const changed = await readPublicForgeAttestation(file({ ...signed, payload: { ...signed.payload, version: '2.0.0' } }));
    await assert.rejects(handle('recordAttestation', { attestation: changed }), { code: 'hash-mismatch' });
    const parsed = await readPublicForgeAttestation(file(signed));
    assert.deepEqual(parsed.payload.effectivePermissions, proposal.effectivePermissions);
    assert.equal((await gate.getSnapshot()).attestations.length, 0);
    assert.deepEqual(await handle('recordAttestation', { attestation: parsed }), signed);
    const snapshot = await gate.getSnapshot();
    assert.equal(snapshot.attestations.length, 1);
    assert.deepEqual(snapshot.approvals, []);
    assert.deepEqual(snapshot.activations, []);
    assert.equal((await registry.getSnapshot()).capabilities[0]?.activeVersion, null);
  }));

test('flujo firmado completo y cola recuperable', async () => withEnv(async ({ gate, acquisition, registry, privateKey, publicKey }) => {
  const deps = { acquisition, registry, getTrustedKeys: () => ({ 'verifier-key-2026': publicKey }), now: () => new Date('2026-12-02T13:40:00.000Z') };
  const handle = createForgeVerifierHandler(gate, deps);
  const record = await acquisition.startAcquisition(makeRequest('1.0.0')); assert.ok(record.proposal);
  const signed = signForgeAttestation(makeVerifierPayload({ proposal: record.proposal, diffEntries: computePackageDiff(null, record.proposal.digests.fileSha256s) }), privateKey);
  const bad = handle('recordAttestation', { attestation: { ...signed, signatureBase64: 'bad' } });
  const good = handle('recordAttestation', { attestation: signed });
  await assert.rejects(() => bad, (e: any) => e instanceof ForgeVerifierError && e.code === 'invalid-signature');
  assert.deepEqual(await good, signed);
  assert.deepEqual((await handle('getSnapshot') as any).trustedKeyIds, ['verifier-key-2026']);
  const review1 = await handle('buildReviewPacket', { acquisitionId: record.id }) as any;
  assert.equal(review1.activationReady, false);
  assert.equal(review1.approvalReady, true);
  const input = { attestationId: signed.payload.attestationId, approvedBy: 'Operador', rollbackPlanConfirmed: true };
  await assert.rejects(handle('recordHumanApproval', input), { code: 'approval-invalidated' });
  await assert.rejects(handle('recordHumanApproval', input, async () => false), { code: 'approval-invalidated' });
  assert.equal((await gate.getSnapshot()).approvals.length, 0);
  const approval = await handle('recordHumanApproval', input, async review => {
    assert.deepEqual(review, signed);
    return true;
  }) as any;
  assert.equal(approval.approvedBy, 'Usuario local');
  const review2 = await handle('buildReviewPacket', { acquisitionId: record.id, attestationId: signed.payload.attestationId, approvalId: approval.approvalId }) as any;
  assert.equal(review2.activationReady, true);
  const activated = await handle('verifyAndActivate', { acquisitionId: record.id, attestationId: signed.payload.attestationId, approvalId: approval.approvalId }) as any;
  assert.equal(activated.release.registeredPackageDir, `acquisitions/${record.id}/workspace`);
  const entry = (await registry.getSnapshot()).capabilities.find(item => item.id === record.proposal!.capabilityId);
  assert.equal(entry?.activeVersion, '1.0.0');
  assert.equal(registry.getActiveReleaseForInvocation(record.proposal.capabilityId).verification?.approvalId, approval.approvalId);
  assert.equal((await gate.getSnapshot()).activations.length, 1);
  await assert.rejects(() => handle('verifyAndActivate', { acquisitionId: 'missing', attestationId: 'missing', approvalId: 'missing' }), (e: any) => e instanceof ForgeVerifierError && e.code === 'not-found');

  // Cola secuencial real con promesa diferida (detecta mutante que omita la serialización)
  const events: string[] = [];
  let releaseFirst!: () => void;
  const firstBarrier = new Promise<void>(resolve => { releaseFirst = resolve; });
  const serializedGate = {
    getSnapshot: () => gate.getSnapshot(),
    recordAttestation: async () => {
      events.push('first:start');
      await firstBarrier;
      events.push('first:fail');
      throw new ForgeVerifierError('invalid-signature', 'firma rechazada en vuelo');
    },
    recordHumanApproval: async () => {
      events.push('second:start');
      return approval;
    },
    buildReviewPacket: gate.buildReviewPacket.bind(gate),
    verifyAndActivate: gate.verifyAndActivate.bind(gate),
  } as unknown as ForgeActivationGateService;
  const serializedHandle = createForgeVerifierHandler(serializedGate, deps);
  const p1 = serializedHandle('recordAttestation', { attestation: signed });
  const p2 = serializedHandle('recordHumanApproval', input, async () => true);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.deepEqual(events, ['first:start']);
  releaseFirst();
  await assert.rejects(() => p1, (e: any) => e instanceof ForgeVerifierError && e.code === 'invalid-signature');
  await p2;
  assert.deepEqual(events, ['first:start', 'first:fail', 'second:start']);
}));

test('sección de verificación accesible y montada tras adquisición', () => {
  const sectionPath = new URL('../../apps/desktop/src/renderer/studios/forge/ForgeVerifierSection.tsx', import.meta.url);
  const src = readFileSync(sectionPath, 'utf8');
  assert.match(src, /useLiveAnnounce/); assert.match(src, /role="alert"/); assert.match(src, /role="status"/);
  assert.match(src, /trustedKeyIds\.length === 0/); assert.match(src, /type="checkbox" required/);
  assert.match(src, /type="text"/); assert.match(src, /Error invoking remote method/);
  assert.doesNotMatch(src, /privateKey|<form\b|<textarea\b/);
  const panel = readFileSync(new URL('../../apps/desktop/src/renderer/forge-external-panel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /<ForgeAcquisitionSection active=\{active\} projectId=\{projectId\} renderChat=\{renderChat\} [^>]*\/>\s*<ForgeVerifierSection key=\{projectId\} active=\{active\} onImported=\{onImported\} \/>/);
  const { code } = transformSync(src, { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
  const mod = { exports: {} as Record<string, ComponentType<{ active: boolean }>> };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, createRequire(sectionPath));
  const html = renderToStaticMarkup(createElement(mod.exports.ForgeVerifierSection!, { active: true }));
  assert.match(html, /data-testid="forge-verifier-section"/);
  assert.doesNotMatch(html, /Aprobación humana explícita|forge-verifier-confirm/);
  assert.match(src, /selected && !isolated && <><h3>Aprobación humana explícita/);
  assert.match(src, /htmlFor="forge-verifier-confirm"/); assert.match(src, /disabled=\{!canApprove \|\| !confirmed\}/);
  assert.match(html, /id="forge-verifier-file" type="file" accept="\.json,application\/json"/);
  assert.match(src, /Usuario local/);
  assert.doesNotMatch(html, /forge-verifier-approver/);
  assert.doesNotMatch(html, /Verificar y activar esta versión/);
});
