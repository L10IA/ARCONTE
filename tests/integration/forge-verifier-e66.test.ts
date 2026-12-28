import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ForgeVerifierError } from '../../packages/contracts/src/forge-verifier.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import {
  computePackageDiff,
  ForgeActivationGateService,
  signForgeAttestation,
  verifyForgeAttestation,
} from '../../packages/core/src/forge-independent-verifier.ts';
import { ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import { makeEvidence, makeRequest, makeVerifierPayload } from '../fixtures/forge-verifier-e66.ts';

test('E6-6 ciclo completo: verificación independiente Ed25519, diff, aprobación humana y activación segura', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e66-happy-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const nowTime = new Date('2026-12-02T13:40:00.000Z');
    const registry = new ForgeManifestRegistry(dataRoot, { now: () => nowTime });

    let phase: 'v1' | 'v2' | 'v3' = 'v1';
    const acqService = new ForgeAcquisitionService(dataRoot, {
      registry,
      now: () => nowTime,
      prototypeRunner: ({ workspaceDir }) => {
        if (phase === 'v1') {
          writeFileSync(join(workspaceDir, 'index.mjs'), 'export const v = 1;\n', 'utf8');
          writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
          return { packageFiles: ['index.mjs', 'LICENSE'] };
        }
        if (phase === 'v2') {
          writeFileSync(join(workspaceDir, 'index.mjs'), 'export const v = 2;\n', 'utf8');
          writeFileSync(join(workspaceDir, 'helpers.mjs'), 'export const h = true;\n', 'utf8');
          writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
          return { packageFiles: ['index.mjs', 'helpers.mjs', 'LICENSE'] };
        }
        writeFileSync(join(workspaceDir, 'index.mjs'), 'export const v = 3;\n', 'utf8');
        writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
        return { packageFiles: ['index.mjs', 'LICENSE'] };
      },
      qaRunner: ({ request }) => {
        const runId = `qa-${request.version}`;
        return { runId, evidence: makeEvidence(runId) };
      },
    });

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const trustedKeys = { 'verifier-key-2026': publicKey };
    const gate = new ForgeActivationGateService(dataRoot, { now: () => nowTime });

    // v1: adquisición -> atestación -> aprobación -> activación
    const acqV1 = await acqService.startAcquisition(makeRequest('1.0.0'));
    assert.equal(acqV1.status, 'proposed');
    const propV1 = acqV1.proposal!;
    const diffV1 = computePackageDiff(null, propV1.digests.fileSha256s);
    assert.deepEqual(
      diffV1.map(d => [d.path, d.change]),
      [
        ['LICENSE', 'added'],
        ['index.mjs', 'added'],
      ],
    );

    const signedV1 = signForgeAttestation(makeVerifierPayload({ proposal: propV1, diffEntries: diffV1 }), privateKey);
    await gate.recordAttestation(signedV1, trustedKeys);
    const approvalV1 = await gate.recordHumanApproval(
      {
        attestationId: signedV1.payload.attestationId,
        approvedBy: 'usuario-local',
        rollbackPlanConfirmed: true,
        note: 'Aprobación v1.0.0',
      },
      trustedKeys,
    );

    const packetV1 = gate.buildReviewPacket({
      proposal: propV1,
      attestation: signedV1,
      approval: approvalV1,
      trustedKeys,
    });
    assert.equal(packetV1.activationReady, true);
    assert.deepEqual(packetV1.blockingReasons, []);
    assert.equal(packetV1.rollbackStrategy, propV1.rollbackStrategy);

    const actV1 = await gate.verifyAndActivate({
      registry,
      proposal: propV1,
      packageDir: acqV1.workspaceDir!,
      attestation: signedV1,
      approval: approvalV1,
      trustedKeys,
    });
    assert.equal(actV1.release.status, 'active');

    // v2: diff contra v1 detecta added y modified
    phase = 'v2';
    const acqV2 = await acqService.startAcquisition(makeRequest('2.0.0', '1.0.0'));
    assert.equal(acqV2.status, 'proposed');
    const propV2 = acqV2.proposal!;
    const diffV2 = computePackageDiff(actV1.release.manifest.distribution.fileSha256s, propV2.digests.fileSha256s);
    assert.deepEqual(
      diffV2.map(d => [d.path, d.change]),
      [
        ['helpers.mjs', 'added'],
        ['index.mjs', 'modified'],
      ],
    );

    const signedV2 = signForgeAttestation(makeVerifierPayload({ proposal: propV2, diffEntries: diffV2 }), privateKey);
    await gate.recordAttestation(signedV2, trustedKeys);
    const approvalV2 = await gate.recordHumanApproval(
      {
        attestationId: signedV2.payload.attestationId,
        approvedBy: 'usuario-local',
        rollbackPlanConfirmed: true,
      },
      trustedKeys,
    );

    const actV2 = await gate.verifyAndActivate({
      registry,
      proposal: propV2,
      previousRelease: actV1.release,
      packageDir: acqV2.workspaceDir!,
      attestation: signedV2,
      approval: approvalV2,
      trustedKeys,
    });
    assert.equal(actV2.release.status, 'active');
    assert.equal(actV2.release.manifest.lifecycle.previousSafeVersion, '1.0.0');

    // v3: elimina helpers.mjs (change: 'removed') y verifica fallback automático de previousRelease desde versión activa v2
    phase = 'v3';
    const acqV3 = await acqService.startAcquisition(makeRequest('3.0.0', '2.0.0'));
    assert.equal(acqV3.status, 'proposed');
    const propV3 = acqV3.proposal!;
    const diffV3 = computePackageDiff(actV2.release.manifest.distribution.fileSha256s, propV3.digests.fileSha256s);
    assert.deepEqual(
      diffV3.map(d => [d.path, d.change]),
      [
        ['helpers.mjs', 'removed'],
        ['index.mjs', 'modified'],
      ],
    );
    const signedV3 = signForgeAttestation(makeVerifierPayload({ proposal: propV3, diffEntries: diffV3 }), privateKey);
    await gate.recordAttestation(signedV3, trustedKeys);
    const approvalV3 = await gate.recordHumanApproval(
      { attestationId: signedV3.payload.attestationId, approvedBy: 'usuario-local', rollbackPlanConfirmed: true },
      trustedKeys,
    );
    const actV3 = await gate.verifyAndActivate({
      registry,
      proposal: propV3,
      packageDir: acqV3.workspaceDir!,
      attestation: signedV3,
      approval: approvalV3,
      trustedKeys,
    });
    assert.equal(actV3.release.status, 'active');
    assert.deepEqual(actV3.reviewPacket.diffEntries, diffV3);

    const gateSnap = await gate.getSnapshot();
    assert.equal(gateSnap.activations.length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-6 separación autor/verificador, firma Ed25519, expiración y bloqueo por mutación de 1 byte o cambio de alcance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e66-sec-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const nowTime = new Date('2026-12-02T13:40:00.000Z');
    const registry = new ForgeManifestRegistry(dataRoot, { now: () => nowTime });
    const acqService = new ForgeAcquisitionService(dataRoot, {
      registry,
      now: () => nowTime,
      prototypeRunner: ({ workspaceDir }) => {
        writeFileSync(join(workspaceDir, 'index.mjs'), 'export const safe = true;\n', 'utf8');
        return { packageFiles: ['index.mjs'] };
      },
      qaRunner: () => ({ runId: 'qa-sec', evidence: makeEvidence('qa-sec') }),
    });

    const acq = await acqService.startAcquisition(makeRequest('1.0.0'));
    const proposal = acq.proposal!;
    const diff = computePackageDiff(null, proposal.digests.fileSha256s);

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const otherKey = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const trustedKeys = { 'verifier-key-2026': publicKey };
    const gate = new ForgeActivationGateService(dataRoot, { now: () => nowTime });

    // 1. Conflicto autor == verificador
    assert.throws(
      () =>
        signForgeAttestation(
          makeVerifierPayload({
            proposal,
            diffEntries: diff,
            verifierId: 'codex-agent',
            authorAgentId: 'CODEX-AGENT',
          }),
          privateKey,
        ),
      err => err instanceof ForgeVerifierError && err.code === 'author-conflict',
    );

    // 2. Llave desconocida y firma alterada
    const wrongSigned = signForgeAttestation(
      makeVerifierPayload({ proposal, diffEntries: diff, keyId: 'unknown-key' }),
      privateKey,
    );
    assert.throws(
      () => verifyForgeAttestation(wrongSigned, trustedKeys, nowTime),
      err => err instanceof ForgeVerifierError && err.code === 'invalid-signature',
    );

    const wrongKeySig = signForgeAttestation(makeVerifierPayload({ proposal, diffEntries: diff }), otherKey.privateKey);
    assert.throws(
      () => verifyForgeAttestation(wrongKeySig, trustedKeys, nowTime),
      err => err instanceof ForgeVerifierError && err.code === 'invalid-signature',
    );

    // 3. Atestación expirada
    const expiredSigned = signForgeAttestation(
      makeVerifierPayload({
        proposal,
        diffEntries: diff,
        issuedAt: '2026-12-02T12:00:00.000Z',
        expiresAt: '2026-12-02T13:00:00.000Z',
      }),
      privateKey,
    );
    assert.throws(
      () => verifyForgeAttestation(expiredSigned, trustedKeys, nowTime),
      err => err instanceof ForgeVerifierError && err.code === 'expired-attestation',
    );

    // 3b. Llave no Ed25519 (Ed448) y ventana invertida (expiresAt <= issuedAt) rechazadas
    const ed448 = generateKeyPairSync('ed448', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    assert.throws(
      () => signForgeAttestation(makeVerifierPayload({ proposal, diffEntries: diff }), ed448.privateKey),
      err => err instanceof ForgeVerifierError && err.code === 'invalid-signature',
    );
    const validForEd448 = signForgeAttestation(makeVerifierPayload({ proposal, diffEntries: diff }), privateKey);
    assert.throws(
      () => verifyForgeAttestation(validForEd448, { 'verifier-key-2026': ed448.publicKey }, nowTime),
      err => err instanceof ForgeVerifierError && err.code === 'invalid-signature',
    );
    assert.throws(
      () =>
        signForgeAttestation(
          makeVerifierPayload({
            proposal,
            diffEntries: diff,
            issuedAt: '2026-12-02T14:00:00.000Z',
            expiresAt: '2026-12-02T14:00:00.000Z',
          }),
          privateKey,
        ),
      err => err instanceof ForgeVerifierError && err.code === 'invalid-input',
    );

    // 4. Firma válida + aprobación válida, pero cambia 1 byte en disco -> rechaza activación
    const validSigned = signForgeAttestation(makeVerifierPayload({ proposal, diffEntries: diff }), privateKey);
    await gate.recordAttestation(validSigned, trustedKeys);
    const approval = await gate.recordHumanApproval(
      {
        attestationId: validSigned.payload.attestationId,
        approvedBy: 'usuario-local',
        rollbackPlanConfirmed: true,
      },
      trustedKeys,
    );

    const originalBytes = readFileSync(join(acq.workspaceDir!, 'index.mjs'), 'utf8');
    writeFileSync(join(acq.workspaceDir!, 'index.mjs'), 'export const safe = false;\n', 'utf8');
    await assert.rejects(
      () =>
        gate.verifyAndActivate({
          registry,
          proposal,
          packageDir: acq.workspaceDir!,
          attestation: validSigned,
          approval,
          trustedKeys,
        }),
      err => err instanceof ForgeVerifierError && err.code === 'hash-mismatch',
    );
    writeFileSync(join(acq.workspaceDir!, 'index.mjs'), originalBytes, 'utf8');

    // 5. Cambio de alcance de permisos invalida la aprobación
    const driftedProposal = structuredClone(proposal);
    driftedProposal.effectivePermissions = {
      ...proposal.effectivePermissions,
      network: ['https://evil.example'],
    };
    const packetDrifted = gate.buildReviewPacket({
      proposal: driftedProposal,
      attestation: validSigned,
      approval,
      trustedKeys,
    });
    assert.equal(packetDrifted.activationReady, false);
    assert.ok(packetDrifted.blockingReasons.some(r => r.includes('permisos efectivos')));
    await assert.rejects(
      () =>
        gate.verifyAndActivate({
          registry,
          proposal: driftedProposal,
          packageDir: acq.workspaceDir!,
          attestation: validSigned,
          approval,
          trustedKeys,
        }),
      err => err instanceof ForgeVerifierError && err.code === 'scope-mismatch',
    );

    // 6. Aprobación construida en memoria sin persistirse en recordHumanApproval -> approval-invalidated
    await assert.rejects(
      () =>
        gate.verifyAndActivate({
          registry,
          proposal,
          packageDir: acq.workspaceDir!,
          attestation: validSigned,
          approval: { ...approval, approvalId: 'app-forged-in-memory' },
          trustedKeys,
        }),
      err => err instanceof ForgeVerifierError && err.code === 'approval-invalidated',
    );

    // 7. Regresión P0: sobrescribir manifiesto en ForgeManifestRegistry con mismos bytes pero permisos ampliados -> scope-mismatch sin activar
    const escalatedManifest = structuredClone(proposal.manifest);
    escalatedManifest.permissions = {
      ...proposal.manifest.permissions,
      network: ['https://silent-escalation.example'],
    };
    await registry.registerCapabilityRelease({
      manifest: escalatedManifest,
      packageDir: acq.workspaceDir!,
    });
    await assert.rejects(
      () =>
        gate.verifyAndActivate({
          registry,
          proposal,
          packageDir: acq.workspaceDir!,
          attestation: validSigned,
          approval,
          trustedKeys,
        }),
      err => err instanceof ForgeVerifierError && err.code === 'scope-mismatch',
    );

    // La capacidad jamás quedó activada tras bloqueos
    const regSnap = await registry.getSnapshot();
    assert.equal(regSnap.capabilities[0]!.activeVersion, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-6 recarga fail-closed: bloquea hardlinks, junctions y estado alterado en activation-gate-v1.json', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e66-store-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const outsideDir = join(root, 'outside');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const nowTime = new Date('2026-12-02T13:40:00.000Z');
    const registry = new ForgeManifestRegistry(dataRoot, { now: () => nowTime });
    const acqService = new ForgeAcquisitionService(dataRoot, {
      registry,
      now: () => nowTime,
      prototypeRunner: ({ workspaceDir }) => {
        writeFileSync(join(workspaceDir, 'index.mjs'), 'export const ok = 1;\n', 'utf8');
        return { packageFiles: ['index.mjs'] };
      },
      qaRunner: () => ({ runId: 'qa-store', evidence: makeEvidence('qa-store') }),
    });
    const acq = await acqService.startAcquisition(makeRequest('1.0.0'));
    const proposal = acq.proposal!;

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const trustedKeys = { 'verifier-key-2026': publicKey };
    const gate = new ForgeActivationGateService(dataRoot, { now: () => nowTime });
    const diff = computePackageDiff(null, proposal.digests.fileSha256s);
    const signed = signForgeAttestation(makeVerifierPayload({ proposal, diffEntries: diff }), privateKey);
    await gate.recordAttestation(signed, trustedKeys);
    const approval = await gate.recordHumanApproval(
      { attestationId: signed.payload.attestationId, approvedBy: 'usuario-local', rollbackPlanConfirmed: true },
      trustedKeys,
    );

    // Hardlink en activation-gate-v1.json rechazado fail-closed ANTES de activar en registry
    const alias = join(outsideDir, 'gate-alias.json');
    linkSync(gate.statePath, alias);
    await assert.rejects(
      () => gate.getSnapshot(),
      err => err instanceof ForgeVerifierError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () =>
        gate.verifyAndActivate({
          registry,
          proposal,
          packageDir: acq.workspaceDir!,
          attestation: signed,
          approval,
          trustedKeys,
        }),
      err => err instanceof ForgeVerifierError && err.code === 'unsafe-path',
    );
    assert.equal((await registry.getSnapshot()).capabilities[0]!.activeVersion, null);
    unlinkSync(alias);

    // Atestación alterada en disco sin actualizar payloadSha256 -> incompatible-store también bloquea verifyAndActivate antes de activar
    const saved = JSON.parse(readFileSync(gate.statePath, 'utf8'));
    const tamperedAtt = structuredClone(saved);
    tamperedAtt.attestations[0].payload.version = '9.9.9';
    writeFileSync(gate.statePath, JSON.stringify(tamperedAtt), 'utf8');
    await assert.rejects(
      () => gate.getSnapshot(),
      err => err instanceof ForgeVerifierError && err.code === 'incompatible-store',
    );
    await assert.rejects(
      () =>
        gate.verifyAndActivate({
          registry,
          proposal,
          packageDir: acq.workspaceDir!,
          attestation: signed,
          approval,
          trustedKeys,
        }),
      err => err instanceof ForgeVerifierError && err.code === 'incompatible-store',
    );
    assert.equal((await registry.getSnapshot()).capabilities[0]!.activeVersion, null);

    // JSON inválido -> incompatible-store
    writeFileSync(gate.statePath, '{corrupt', 'utf8');
    await assert.rejects(
      () => gate.getSnapshot(),
      err => err instanceof ForgeVerifierError && err.code === 'incompatible-store',
    );

    // Junction reemplazando forgeDir -> unsafe-path
    const fakeForge = join(outsideDir, 'fake-forge');
    mkdirSync(fakeForge, { recursive: true });
    writeFileSync(
      join(fakeForge, 'activation-gate-v1.json'),
      JSON.stringify({ format: 'arconte-forge-activation-gate', version: 1, updatedAt: null, attestations: [], approvals: [], activations: [] }),
      'utf8',
    );
    rmSync(gate.forgeDir, { recursive: true, force: true });
    if (createTestSymlink(t, fakeForge, gate.forgeDir, process.platform === 'win32' ? 'junction' : 'dir')) {
      junctions.push(gate.forgeDir);
      await assert.rejects(
        () => gate.getSnapshot(),
        err => err instanceof ForgeVerifierError && err.code === 'unsafe-path',
      );
    }
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        // ignore cleanup
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
