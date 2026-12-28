import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CapabilityManifestError } from '../../packages/contracts/src/capability.ts';
import type { ForgeAcquisitionSource, StartForgeAcquisitionInput } from '../../packages/contracts/src/forge-acquisition.ts';
import type { QaEvidenceRecord, QaOutcome } from '../../packages/contracts/src/qa.ts';
import { computePackageFilesDigest, ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeSource(overrides: Partial<ForgeAcquisitionSource> = {}): ForgeAcquisitionSource {
  return {
    sourceKind: 'built-in-forge',
    location: 'forja://internal/csv-helper',
    commitOrHash: 'abcdef0123456789abcdef0123456789abcdef01',
    authors: ['Equipo FORJA'],
    licensing: {
      spdxExpression: 'MIT',
      notices: ['Copyright (c) 2026 ARCONTE'],
      attributionPreserved: true,
      dependencies: [],
      compatibilityResolved: true,
    },
    runtime: {
      entrypoint: 'index.mjs',
      engine: 'node',
      platforms: ['win32-x64'],
      runtimeVersionRange: '>=24.0.0',
      compatibleDependencies: { node: '24' },
    },
    actions: [
      {
        id: 'inspect',
        description: 'Procesa tabla local de entrada.',
        inputSchema: { type: 'object', required: ['rows'] },
        outputSchema: { type: 'object', required: ['summary'] },
        effects: ['read-project-files'],
      },
    ],
    permissions: {
      files: ['data/*.csv'],
      processes: [],
      network: [],
      accounts: [],
      allowPrivilegeEscalation: false,
      allowPowerControl: false,
    },
    uiExtensions: {
      extensionPoints: ['document-action'],
      associatedDocuments: ['README.md'],
      injectsIntoPrivilegedRenderer: false,
    },
    lifecycle: {
      migrations: [],
      disableStrategy: 'Deshabilitar acción y limpiar permisos.',
      rollbackStrategy: 'Revertir a versión anterior validada.',
      previousSafeVersion: null,
    },
    ...overrides,
  };
}

function makeRequest(overrides: Partial<StartForgeAcquisitionInput> = {}): StartForgeAcquisitionInput {
  return {
    capabilityId: 'csv-helper',
    version: '1.0.0',
    name: 'CSV Helper',
    goal: 'Validar y resumir archivos CSV locales.',
    examples: ['Resumir columnas de ventas.csv'],
    acceptanceCriteria: [
      {
        id: 'crit-smoke',
        title: 'Ejecuta resumen sin errores',
        mandatory: true,
        verificationMethod: 'node-integration-check',
      },
      {
        id: 'crit-perf',
        title: 'Latencia menor a 50ms',
        mandatory: false,
        verificationMethod: 'timing-check',
      },
    ],
    source: makeSource(),
    ...overrides,
  };
}

function makeEvidence(
  runId: string,
  criterionId: string,
  outcome: QaOutcome,
  extra: Partial<QaEvidenceRecord> = {},
): QaEvidenceRecord {
  const artifactHash = sha256Text(`${runId}:${criterionId}:${outcome}`);
  return {
    schemaVersion: 1,
    id: `ev-${criterionId}`,
    planId: 'plan-e64',
    caseId: `case-${criterionId}`,
    runId,
    snapshot: 'v1',
    criterionId,
    outcome,
    command: null,
    outputExcerpt: null,
    artifactIds: [`art-${criterionId}`],
    artifactSha256s: { [`${criterionId}.log`]: artifactHash },
    recordedAt: '2026-12-02T13:15:00.000Z',
    satisfiesCriterion: outcome === 'passed',
    ...extra,
  };
}

test('E6-4 flujo completo: ingesta, estrategia (build-new/adopt-oss/adapt-wrapper), workspace aislado, QA, empaquetado y propuesta sin auto-activación', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e64-happy-'));
  try {
    const dataRoot = join(root, 'data');
    const sourceRepo = join(root, 'src-oss');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(sourceRepo, { recursive: true });
    writeFileSync(join(sourceRepo, 'LICENSE'), 'MIT License\n', 'utf8');
    writeFileSync(join(sourceRepo, 'helper.mjs'), 'export const kind = "oss";\n', 'utf8');

    const registry = new ForgeManifestRegistry(dataRoot);
    const service = new ForgeAcquisitionService(dataRoot, {
      registry,
      prototypeRunner: ({ workspaceDir, request }) => {
        if (request.capabilityId === 'csv-helper') {
          writeFileSync(join(workspaceDir, 'index.mjs'), 'export const run = () => "ok";\n', 'utf8');
          writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
          writeFileSync(join(workspaceDir, 'README.md'), '# CSV Helper\n', 'utf8');
          return { packageFiles: ['index.mjs', 'LICENSE', 'README.md'] };
        }
        writeFileSync(join(workspaceDir, 'index.mjs'), 'import "./helper.mjs"; export const ok = true;\n', 'utf8');
        writeFileSync(join(workspaceDir, 'README.md'), '# OSS Wrapper\n', 'utf8');
        return { packageFiles: ['index.mjs', 'LICENSE', 'README.md', 'helper.mjs'] };
      },
      qaRunner: ({ request }) => {
        const runId = `qa-${request.capabilityId}-${request.version}`;
        return {
          runId,
          evidence: request.acceptanceCriteria.map(c => makeEvidence(runId, c.id, 'passed')),
        };
      },
    });

    // 1) built-in-forge -> build-new
    const built = await service.startAcquisition(makeRequest());
    assert.equal(built.status, 'proposed');
    assert.equal(built.strategy, 'build-new');
    assert.ok(built.workspaceDir?.startsWith(join(dataRoot, 'forge', 'acquisitions')));
    assert.ok(built.proposal);
    assert.equal(built.proposal.releaseStatus, 'verified');
    assert.equal(built.proposal.strategy, 'build-new');
    assert.equal(built.proposal.rollbackStrategy, built.request.source.lifecycle.rollbackStrategy);
    assert.equal(built.proposal.disableStrategy, built.request.source.lifecycle.disableStrategy);
    assert.equal(built.proposal.manifest.qaEvidence.examinedPackageSha256, built.proposal.digests.packageSha256);
    assert.equal(
      built.proposal.manifest.qaEvidence.artifactSha256s['crit-smoke.log'],
      sha256Text('qa-csv-helper-1.0.0:crit-smoke:passed'),
    );

    // NO auto-activación: activeVersion debe ser null
    const snap = await registry.getSnapshot();
    const entry = snap.capabilities.find(c => c.id === 'csv-helper');
    assert.ok(entry);
    assert.equal(entry.activeVersion, null);
    assert.equal(entry.status, 'verified');

    // 2) git-repository con sourceFiles -> adopt-oss
    const adopted = await service.startAcquisition(
      makeRequest({
        capabilityId: 'oss-reader',
        version: '1.1.0',
        source: makeSource({
          sourceKind: 'git-repository',
          location: 'https://example.org/oss-reader',
          sourceDir: sourceRepo,
          sourceFiles: ['LICENSE', 'helper.mjs'],
        }),
      }),
    );
    assert.equal(adopted.status, 'proposed');
    assert.equal(adopted.strategy, 'adopt-oss');
    assert.ok(existsSync(join(adopted.workspaceDir!, 'helper.mjs')));

    // 3) imported-untrusted con sourceFiles -> adapt-wrapper
    const wrapped = await service.startAcquisition(
      makeRequest({
        capabilityId: 'wrapped-tool',
        version: '1.0.0',
        source: makeSource({
          sourceKind: 'imported-untrusted',
          location: 'https://example.org/untrusted-tool',
          sourceDir: sourceRepo,
          sourceFiles: ['LICENSE', 'helper.mjs'],
        }),
      }),
    );
    assert.equal(wrapped.status, 'proposed');
    assert.equal(wrapped.strategy, 'adapt-wrapper');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-4 duplicados y compuerta de licencias/procedencia: reutiliza verified/active, respeta overwriteDraft y bloquea licencias inválidas', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e64-dup-lic-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const registry = new ForgeManifestRegistry(dataRoot);

    let runnerCalls = 0;
    const service = new ForgeAcquisitionService(dataRoot, {
      registry,
      prototypeRunner: ({ workspaceDir }) => {
        runnerCalls += 1;
        writeFileSync(join(workspaceDir, 'index.mjs'), 'export const x = 1;\n', 'utf8');
        writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
        return { packageFiles: ['index.mjs', 'LICENSE'] };
      },
      qaRunner: ({ request }) => {
        const runId = 'qa-dup-1';
        return {
          runId,
          evidence: request.acceptanceCriteria.map(c => makeEvidence(runId, c.id, 'passed')),
        };
      },
    });

    const first = await service.startAcquisition(makeRequest({ capabilityId: 'dup-cap', version: '1.0.0' }));
    assert.equal(first.status, 'proposed');
    assert.equal(runnerCalls, 1);

    // Misma versión verified -> reuse-existing sin ejecutar prototype/qa ni crear workspace
    const reusedVerified = await service.startAcquisition(makeRequest({ capabilityId: 'dup-cap', version: '1.0.0' }));
    assert.equal(reusedVerified.status, 'reused');
    assert.equal(reusedVerified.strategy, 'reuse-existing');
    assert.equal(reusedVerified.duplicateCheck.found, true);
    assert.equal(reusedVerified.duplicateCheck.status, 'verified');
    assert.equal(reusedVerified.workspaceDir, null);
    assert.equal(runnerCalls, 1);

    // Activarla también dispara reuse-existing con status 'active'
    await registry.activateRelease({
      capabilityId: 'dup-cap',
      version: '1.0.0',
      expectedPackageSha256: first.proposal!.digests.packageSha256,
      approvedBy: 'usuario-local',
      packageDir: first.workspaceDir!,
    });
    const reusedActive = await service.startAcquisition(makeRequest({ capabilityId: 'dup-cap', version: '1.0.0' }));
    assert.equal(reusedActive.status, 'reused');
    assert.equal(reusedActive.duplicateCheck.status, 'active');
    assert.equal(runnerCalls, 1);

    // Registrar manualmente un draft 2.0.0: falla si overwriteDraft != true, pasa si overwriteDraft === true
    const draftPkg = join(root, 'draft-pkg');
    mkdirSync(draftPkg, { recursive: true });
    writeFileSync(join(draftPkg, 'index.mjs'), 'export const d = 1;\n', 'utf8');
    writeFileSync(join(draftPkg, 'LICENSE'), 'MIT\n', 'utf8');
    const draftDigests = computePackageFilesDigest(draftPkg, ['index.mjs', 'LICENSE']);
    await registry.registerCapabilityRelease({
      packageDir: draftPkg,
      manifest: {
        schemaVersion: 1,
        identity: { id: 'dup-cap', version: '2.0.0', arconteContractVersion: '1.0', name: 'Draft' },
        provenance: { sourceKind: 'built-in-forge', location: 'forja://draft', commitOrHash: 'draft1', authors: ['A'], adaptationMethod: 'Borrador' },
        licensing: makeSource().licensing,
        runtime: makeSource().runtime,
        actions: makeSource().actions,
        permissions: makeSource().permissions,
        uiExtensions: makeSource().uiExtensions,
        lifecycle: { ...makeSource().lifecycle, previousSafeVersion: '1.0.0' },
        qaEvidence: { examinedVersion: '2.0.0', examinedPackageSha256: draftDigests.packageSha256, runId: 'qa-draft', passed: false, mandatoryChecksPassed: false, artifactSha256s: {} },
        distribution: { updatePolicy: 'manual-approval', packageFiles: ['index.mjs', 'LICENSE'], packageSha256: draftDigests.packageSha256, fileSha256s: draftDigests.fileSha256s },
      },
    });

    const draftBlocked = await service.startAcquisition(makeRequest({ capabilityId: 'dup-cap', version: '2.0.0' }));
    assert.equal(draftBlocked.status, 'blocked');
    assert.deepEqual(draftBlocked.duplicateCheck, { found: true, version: '2.0.0', status: 'draft' });
    assert.equal(runnerCalls, 1);

    const draftOverwritten = await service.startAcquisition(makeRequest({ capabilityId: 'dup-cap', version: '2.0.0', overwriteDraft: true }));
    assert.equal(draftOverwritten.status, 'proposed');
    assert.deepEqual(draftOverwritten.duplicateCheck, { found: true, version: '2.0.0', status: 'draft' });
    assert.equal(runnerCalls, 2);

    // Compuerta de licencias/procedencia: sin licencia, copyleft sin compatibilidad, binaryAnalysisOnly
    const noLicense = await service.startAcquisition(
      makeRequest({
        capabilityId: 'blocked-lic',
        source: makeSource({ licensing: { ...makeSource().licensing, spdxExpression: 'UNKNOWN' } }),
      }),
    );
    assert.equal(noLicense.status, 'blocked');
    assert.equal(noLicense.licenseEvaluation?.distributionBlocked, true);
    assert.equal(noLicense.workspaceDir, null);

    const copyleftUnresolved = await service.startAcquisition(
      makeRequest({
        capabilityId: 'blocked-gpl',
        source: makeSource({ licensing: { ...makeSource().licensing, spdxExpression: 'GPL-3.0-only', compatibilityResolved: false } }),
      }),
    );
    assert.equal(copyleftUnresolved.status, 'blocked');
    assert.equal(copyleftUnresolved.licenseEvaluation?.distributionBlocked, true);

    const binaryOnly = await service.startAcquisition(
      makeRequest({
        capabilityId: 'blocked-bin',
        source: makeSource({ binaryAnalysisOnly: true }),
      }),
    );
    assert.equal(binaryOnly.status, 'blocked');
    assert.equal(binaryOnly.licenseEvaluation?.distributionBlocked, true);
    assert.equal(runnerCalls, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-4 compuerta QA estricta: bloquea failed/blocked/skipped/inconclusive/stale/ausente en obligatorios y tolera fallo no obligatorio', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e64-qa-gate-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const registry = new ForgeManifestRegistry(dataRoot);

    type QaBlockMode = 'failed' | 'blocked' | 'skipped' | 'inconclusive' | 'stale' | 'unsatisfied' | 'missing';
    let mode: QaBlockMode | 'optional-failed' = 'failed';
    const service = new ForgeAcquisitionService(dataRoot, {
      registry,
      prototypeRunner: ({ workspaceDir }) => {
        writeFileSync(join(workspaceDir, 'index.mjs'), 'export const z = 1;\n', 'utf8');
        writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
        return { packageFiles: ['index.mjs', 'LICENSE'] };
      },
      qaRunner: ({ request }) => {
        const runId = `qa-${mode}`;
        if (mode === 'missing') {
          return {
            runId,
            evidence: [makeEvidence(runId, 'crit-perf', 'passed')],
          };
        }
        if (mode === 'optional-failed') {
          return {
            runId,
            evidence: [
              makeEvidence(runId, 'crit-smoke', 'passed'),
              makeEvidence(runId, 'crit-perf', 'failed'),
            ],
          };
        }
        if (mode === 'stale') {
          return {
            runId,
            evidence: [makeEvidence(runId, 'crit-smoke', 'passed', { stale: true })],
          };
        }
        if (mode === 'unsatisfied') {
          return {
            runId,
            evidence: [makeEvidence(runId, 'crit-smoke', 'passed', { satisfiesCriterion: false })],
          };
        }
        return {
          runId,
          evidence: [makeEvidence(runId, 'crit-smoke', mode)],
        };
      },
    });

    const blockingModes: QaBlockMode[] = ['failed', 'blocked', 'skipped', 'inconclusive', 'stale', 'unsatisfied', 'missing'];
    for (const [idx, m] of blockingModes.entries()) {
      mode = m;
      const res = await service.startAcquisition(
        makeRequest({ capabilityId: `qa-gate-${idx}`, version: '1.0.0' }),
      );
      assert.equal(res.status, 'qa-blocked', `Expected qa-blocked for mode=${m}`);
      assert.equal(res.proposal, null);
    }
    assert.equal((await registry.getSnapshot()).capabilities.length, 0);

    // Fallo solo en criterio NO obligatorio sí permite avanzar a propuesta
    mode = 'optional-failed';
    const allowed = await service.startAcquisition(makeRequest({ capabilityId: 'qa-optional-ok', version: '1.0.0' }));
    assert.equal(allowed.status, 'proposed');
    assert.ok(allowed.proposal);

    // Todos los criterios con mandatory: false deben rechazarse en ingesta (sin bypass)
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          capabilityId: 'qa-no-mandatory',
          acceptanceCriteria: [
            { id: 'opt-only', title: 'Opcional', mandatory: false, verificationMethod: 'smoke' },
          ],
        }),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-4 seguridad, anti-tamper y recarga fail-closed de adquisiciones', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e64-sec-'));
  const junctions: string[] = [];
  const cleanupLinks: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const outsideDir = join(root, 'outside');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'lib.mjs'), 'export const a = 1;\n', 'utf8');

    const registry = new ForgeManifestRegistry(dataRoot);
    let mutateDuringQa = false;
    let qaFailMandatory = false;
    let conflictingHashes = false;
    let createHardlinkInWorkspace = false;
    let oversizedPackage = false;
    const service = new ForgeAcquisitionService(dataRoot, {
      registry,
      maxPackageBytes: 128,
      prototypeRunner: ({ workspaceDir }) => {
        writeFileSync(
          join(workspaceDir, 'index.mjs'),
          oversizedPackage ? 'export const big = "' + 'x'.repeat(200) + '";\n' : 'export const ok = 1;\n',
          'utf8',
        );
        if (createHardlinkInWorkspace) {
          const hlTarget = join(workspaceDir, 'hardlinked.mjs');
          linkSync(join(workspaceDir, 'index.mjs'), hlTarget);
          cleanupLinks.push(hlTarget);
          return { packageFiles: ['index.mjs', 'hardlinked.mjs'] };
        }
        return { packageFiles: ['index.mjs'] };
      },
      qaRunner: ({ workspaceDir, request }) => {
        if (mutateDuringQa) {
          writeFileSync(join(workspaceDir, 'index.mjs'), 'export const tampered = true;\n', 'utf8');
          writeFileSync(join(workspaceDir, 'undeclared.txt'), 'extra', 'utf8');
        }
        if (conflictingHashes) {
          const runId = 'qa-conflict';
          return {
            runId,
            evidence: [
              makeEvidence(runId, 'crit-smoke', 'passed', { artifactSha256s: { 'shared.log': 'a'.repeat(64) } }),
              makeEvidence(runId, 'crit-perf', 'passed', { artifactSha256s: { 'shared.log': 'b'.repeat(64) } }),
            ],
          };
        }
        return {
          runId: 'qa-sec-1',
          evidence: request.acceptanceCriteria.map(c =>
            makeEvidence('qa-sec-1', c.id, qaFailMandatory && c.mandatory ? 'failed' : 'passed'),
          ),
        };
      },
    });

    // Rechaza escalación de privilegios, control de energía, inyección en renderer, UNC, espacios y claves reservadas
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            permissions: { ...makeSource().permissions, allowPrivilegeEscalation: true as unknown as false },
          }),
        }),
      ),
    );
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            permissions: { ...makeSource().permissions, allowPowerControl: true as unknown as false },
          }),
        }),
      ),
    );
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            uiExtensions: { ...makeSource().uiExtensions, injectsIntoPrivilegedRenderer: true as unknown as false },
          }),
        }),
      ),
    );
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            sourceDir: '\\\\server\\share\\pkg',
            sourceFiles: ['lib.mjs'],
          }),
        }),
      ),
    );
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            sourceDir: outsideDir,
            sourceFiles: ['../escape.mjs'],
          }),
        }),
      ),
    );
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            sourceDir: outsideDir,
            sourceFiles: ['lib.mjs '],
          }),
        }),
      ),
    );
    await assert.rejects(() =>
      service.startAcquisition(
        makeRequest({
          source: makeSource({
            sourceDir: outsideDir,
            sourceFiles: ['__proto__/lib.mjs'],
          }),
        }),
      ),
    );

    // Exceso de maxPackageBytes bloqueado cleanly
    oversizedPackage = true;
    const tooBigRun = await service.startAcquisition(makeRequest({ capabilityId: 'too-big-cap' }));
    assert.equal(tooBigRun.status, 'blocked');
    oversizedPackage = false;

    // Hardlink creado dentro de workspaceDir por prototypeRunner rechazado cleanly
    createHardlinkInWorkspace = true;
    const hardlinkWsRun = await service.startAcquisition(makeRequest({ capabilityId: 'hl-ws-cap' }));
    assert.equal(hardlinkWsRun.status, 'blocked');
    createHardlinkInWorkspace = false;

    // Conflicto de SHA-256 en artifactSha256s entre criterios rechazado cleanly
    conflictingHashes = true;
    const conflictRun = await service.startAcquisition(makeRequest({ capabilityId: 'conflict-qa-cap' }));
    assert.equal(conflictRun.status, 'blocked');
    conflictingHashes = false;

    // Junction/symlink como sourceDir es bloqueado limpiamente
    const linkedSrc = join(root, 'linked-src');
    if (createTestSymlink(t, outsideDir, linkedSrc, process.platform === 'win32' ? 'junction' : 'dir')) {
      junctions.push(linkedSrc);
      const blockedLink = await service.startAcquisition(
        makeRequest({
          capabilityId: 'link-src-cap',
          source: makeSource({
            sourceKind: 'git-repository',
            sourceDir: linkedSrc,
            sourceFiles: ['lib.mjs'],
          }),
        }),
      );
      assert.equal(blockedLink.status, 'blocked');
    }

    // Adulteración del workspace durante QA bloquea registro incluso si el criterio obligatorio también falla (prioridad anti-tamper)
    mutateDuringQa = true;
    qaFailMandatory = true;
    const tamperedRun = await service.startAcquisition(makeRequest({ capabilityId: 'tamper-qa' }));
    assert.equal(tamperedRun.status, 'blocked');
    assert.equal(tamperedRun.proposal, null);
    assert.equal((await registry.getSnapshot()).capabilities.length, 0);
    qaFailMandatory = false;

    // Guardar una adquisición válida (con claves de permissions en orden distinto) y probar recarga fail-closed
    mutateDuringQa = false;
    const valid = await service.startAcquisition(
      makeRequest({
        capabilityId: 'valid-persist',
        source: makeSource({
          permissions: {
            allowPowerControl: false,
            allowPrivilegeEscalation: false,
            accounts: [],
            network: [],
            processes: [],
            files: ['data/*.csv'],
          },
        }),
      }),
    );
    assert.equal(valid.status, 'proposed');
    const snapshot = await service.getSnapshot();
    assert.equal(snapshot.acquisitions.some(r => r.id === valid.id), true);

    // Hardlink en acquisitions-v1.json -> fail-closed (unsafe-path)
    const stateAlias = join(outsideDir, 'acq-alias.json');
    linkSync(service.statePath, stateAlias);
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof CapabilityManifestError && err.code === 'unsafe-path',
    );
    unlinkSync(stateAlias);

    // Estado alterado: propuesta sin evidencia QA obligatoria aprobada -> incompatible-store
    const saved = JSON.parse(readFileSync(service.statePath, 'utf8'));
    const validIdx = saved.acquisitions.findIndex((a: { id: string }) => a.id === valid.id);
    const corruptedMissingQa = structuredClone(saved);
    corruptedMissingQa.acquisitions[validIdx].qaEvidence = [];
    writeFileSync(service.statePath, JSON.stringify(corruptedMissingQa), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof CapabilityManifestError && err.code === 'incompatible-store',
    );

    // Estado alterado: proposal.manifest.identity.version alterado -> incompatible-store
    const corruptedIdentity = structuredClone(saved);
    corruptedIdentity.acquisitions[validIdx].proposal.manifest.identity.version = '9.9.9';
    writeFileSync(service.statePath, JSON.stringify(corruptedIdentity), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof CapabilityManifestError && err.code === 'incompatible-store',
    );

    // Estado alterado: proposal.releaseStatus = 'draft' -> incompatible-store
    const corruptedDraftRelease = structuredClone(saved);
    corruptedDraftRelease.acquisitions[validIdx].proposal.releaseStatus = 'draft';
    writeFileSync(service.statePath, JSON.stringify(corruptedDraftRelease), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof CapabilityManifestError && err.code === 'incompatible-store',
    );

    // Estado alterado: workspaceDir fuera de acquisitionsDir -> incompatible-store
    const corruptedWs = structuredClone(saved);
    corruptedWs.acquisitions[validIdx].workspaceDir = outsideDir;
    writeFileSync(service.statePath, JSON.stringify(corruptedWs), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof CapabilityManifestError && err.code === 'incompatible-store',
    );

    // JSON inválido -> incompatible-store
    writeFileSync(service.statePath, '{corrupto', 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof CapabilityManifestError && err.code === 'incompatible-store',
    );
  } finally {
    for (const f of cleanupLinks) {
      try {
        unlinkSync(f);
      } catch {
        // ignore cleanup
      }
    }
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
