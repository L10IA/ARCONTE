import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CapabilityManifestError,
  type CapabilityManifest,
} from '../../packages/contracts/src/capability.ts';
import {
  buildExternalCatalogManifest,
  computePackageFilesDigest,
  ForgeManifestRegistry,
  validateCapabilityManifest,
} from '../../packages/core/src/forge-manifest-registry.ts';
import {
  classifySpdxExpression,
  evaluateCapabilityLicensingAndProvenance,
} from '../../packages/core/src/license-analyzer.ts';

function createPackageFixture(
  root: string,
  relSubdir: string,
  files: Record<string, string>,
): string {
  const pkgDir = join(root, relSubdir);
  mkdirSync(pkgDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(pkgDir, ...rel.split('/'));
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return pkgDir;
}

function buildValidManifest(
  pkgDir: string,
  overrides: {
    id?: string;
    version?: string;
    entrypoint?: string;
    files?: string[];
    spdxExpression?: string;
    notices?: string[];
    attributionPreserved?: boolean;
    dependencies?: CapabilityManifest['licensing']['dependencies'];
    compatibilityResolved?: boolean;
    binaryAnalysisOnly?: boolean;
    qaPassed?: boolean;
    mandatoryChecksPassed?: boolean;
    previousSafeVersion?: string | null;
  } = {},
): CapabilityManifest {
  const files = overrides.files ?? ['index.mjs', 'LICENSE'];
  const entrypoint = overrides.entrypoint ?? files[0]!;
  const digest = computePackageFilesDigest(pkgDir, files);
  const version = overrides.version ?? '1.0.0';
  const id = overrides.id ?? 'csv-normalizer';
  const qaPassed = overrides.qaPassed ?? true;
  const mandatoryChecksPassed = overrides.mandatoryChecksPassed ?? true;

  return {
    schemaVersion: 1,
    identity: {
      id,
      version,
      arconteContractVersion: '1.0',
      name: `Capacidad ${id}`,
    },
    provenance: {
      sourceKind: 'git-repository',
      location: `https://example.org/repos/${id}`,
      commitOrHash: '0123456789abcdef0123456789abcdef01234567',
      adaptationMethod: 'Encapsulado modular sin dependencias externas no revisadas.',
      authors: ['ARCONTE Contributors'],
      ...(overrides.binaryAnalysisOnly ? { binaryAnalysisOnly: true } : {}),
    },
    licensing: {
      spdxExpression: overrides.spdxExpression ?? 'MIT',
      notices: overrides.notices ?? ['Copyright (c) 2026 Contributors'],
      attributionPreserved: overrides.attributionPreserved ?? true,
      dependencies: overrides.dependencies ?? [],
      compatibilityResolved: overrides.compatibilityResolved ?? true,
    },
    runtime: {
      entrypoint,
      engine: 'node',
      platforms: ['win32-x64'],
      runtimeVersionRange: '>=24.0.0',
      compatibleDependencies: { node: '24' },
    },
    actions: [
      {
        id: 'normalize',
        description: 'Normaliza columnas de texto UTF-8.',
        inputSchema: { type: 'object', required: ['text'] },
        outputSchema: { type: 'object', required: ['normalized'] },
        effects: ['read-project-files'],
      },
    ],
    permissions: {
      files: ['input/*.csv'],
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
    qaEvidence: {
      examinedVersion: version,
      examinedPackageSha256: digest.packageSha256,
      runId: `run-${version}`,
      passed: qaPassed,
      mandatoryChecksPassed,
      artifactSha256s: { ...digest.fileSha256s },
    },
    lifecycle: {
      migrations: [],
      disableStrategy: 'Desactivar comando y revocar permisos de sesión.',
      rollbackStrategy: 'Reinstaurar versión segura anterior tras validar bytes.',
      previousSafeVersion: overrides.previousSafeVersion ?? null,
    },
    distribution: {
      updatePolicy: 'manual-approval',
      packageFiles: files,
      packageSha256: digest.packageSha256,
      fileSha256s: digest.fileSha256s,
    },
  };
}

test('E6-1: acepta IDs dinámicos y rechaza fail-closed omisiones o violaciones de seguridad en los 10 bloques (§13.5)', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e61-schema-'));
  try {
    const pkgDir = createPackageFixture(root, 'pkg-valid', {
      'index.mjs': 'export const run = () => "ok";\n',
      LICENSE: 'MIT License\n',
    });
    const baseManifest = buildValidManifest(pkgDir, { id: 'parquet-inspector' });
    const validated = validateCapabilityManifest(baseManifest);
    assert.equal(validated.identity.id, 'parquet-inspector');

    // Rechaza ID inválido
    const badId = structuredClone(baseManifest);
    badId.identity.id = 'Invalid ID With Spaces';
    assert.throws(
      () => validateCapabilityManifest(badId),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );

    // Omisión de cualquiera de los 10 bloques falla fail-closed
    const requiredBlocks: Array<keyof CapabilityManifest> = [
      'identity',
      'provenance',
      'licensing',
      'runtime',
      'actions',
      'permissions',
      'uiExtensions',
      'qaEvidence',
      'lifecycle',
      'distribution',
    ];
    for (const block of requiredBlocks) {
      const partial = structuredClone(baseManifest) as unknown as Record<string, unknown>;
      delete partial[block];
      assert.throws(
        () => validateCapabilityManifest(partial),
        (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
        `Faltar ${block} debe fallar`,
      );
    }

    // Seguridad §14.2.6 y §13.5: prohíbe inyección privilegiada, escalación o acceso a energía
    const unsafeRenderer = structuredClone(baseManifest) as unknown as Record<string, Record<string, unknown>>;
    unsafeRenderer.uiExtensions!.injectsIntoPrivilegedRenderer = true;
    assert.throws(
      () => validateCapabilityManifest(unsafeRenderer),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );

    const unsafePriv = structuredClone(baseManifest) as unknown as Record<string, Record<string, unknown>>;
    unsafePriv.permissions!.allowPrivilegeEscalation = true;
    assert.throws(
      () => validateCapabilityManifest(unsafePriv),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );

    const unsafePower = structuredClone(baseManifest) as unknown as Record<string, Record<string, unknown>>;
    unsafePower.permissions!.allowPowerControl = true;
    assert.throws(
      () => validateCapabilityManifest(unsafePower),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );

    // Entrypoint fuera de packageFiles
    const missingEntry = structuredClone(baseManifest);
    missingEntry.runtime.entrypoint = 'other-entry.mjs';
    assert.throws(
      () => validateCapabilityManifest(missingEntry),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-1: SHA-256 sobre bytes reales detecta mutación de 1 byte en disco y rechaza symlinks o traversal', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e61-bytes-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const pkgDir = createPackageFixture(root, 'pkg-bytes', {
      'index.mjs': 'export function run() { return 1; }\n',
      LICENSE: 'MIT\n',
    });

    const manifest = buildValidManifest(pkgDir, { id: 'json-canon' });
    const { registry, approve } = signedForgeFixture(dataRoot);

    const reg = await registry.registerCapabilityRelease({ manifest, packageDir: pkgDir });
    assert.equal(reg.release.status, 'verified');

    const activated = await registry.activateRelease({
      approvalId: await approve(manifest),
      capabilityId: 'json-canon',
      version: '1.0.0',
      expectedPackageSha256: manifest.distribution.packageSha256,
      packageDir: pkgDir,
      approvedBy: 'usuario-local',
    });
    assert.equal(activated.release.status, 'active');

    // Alterar 1 byte en disco -> verifyReleaseOnDisk detecta deriva y activateRelease bloquea
    writeFileSync(join(pkgDir, 'index.mjs'), 'export function run() { return 2; }\n', 'utf8');
    const diskCheck = await registry.verifyReleaseOnDisk('json-canon', '1.0.0', pkgDir);
    assert.equal(diskCheck.intact, false);
    assert.deepEqual(diskCheck.mismatchedFiles, ['index.mjs']);
    assert.notEqual(diskCheck.actualSha256, diskCheck.expectedSha256);

    await assert.rejects(
      () =>
        registry.activateRelease({
          capabilityId: 'json-canon',
          version: '1.0.0',
          expectedPackageSha256: manifest.distribution.packageSha256,
          packageDir: pkgDir,
          approvedBy: 'usuario-local',
        }),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'hash-mismatch',
    );

    // Traversal ".." en packageFiles rechazado fail-closed
    assert.throws(
      () => computePackageFilesDigest(pkgDir, ['../outside.txt']),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'unsafe-path',
    );

    // Symlink / junction dentro de packageFiles rechazado fail-closed
    await t.test('rechaza enlace simbólico dentro de packageFiles', st => {
      const outsideFile = join(root, 'outside.mjs');
      writeFileSync(outsideFile, 'export const evil = true;\n', 'utf8');
      const symlinkTarget = join(pkgDir, 'linked.mjs');
      if (!createTestSymlink(st, outsideFile, symlinkTarget, 'file')) {
        return;
      }
      assert.throws(
        () => computePackageFilesDigest(pkgDir, ['linked.mjs']),
        (err: unknown) => err instanceof CapabilityManifestError && err.code === 'unsafe-path',
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-5 (§13.7): permite investigación y bloquea distribución/activación cuando falta licencia, hay copyleft sin resolver, falta atribución o solo análisis binario', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e65-licenses-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const registry = new ForgeManifestRegistry(dataRoot);

    // Casos válidos: Apache-2.0 y disyunción MIT OR GPL-3.0-only
    const validDual = evaluateCapabilityLicensingAndProvenance(
      {
        sourceKind: 'git-repository',
        location: 'https://example.org/repo',
        commitOrHash: 'abc1234',
        adaptationMethod: 'Integrado directo',
        authors: ['Author'],
      },
      {
        spdxExpression: 'MIT OR GPL-3.0-only',
        notices: ['Copyright (c) 2026 Author'],
        attributionPreserved: true,
        dependencies: [{ name: 'dep-ok', version: '1.0.0', license: 'Apache-2.0' }],
        compatibilityResolved: false,
      },
    );
    assert.equal(validDual.canDistribute, true);
    assert.equal(validDual.distributionBlocked, false);
    assert.equal(validDual.classification, 'permissive');

    const blockedScenarios: Array<{
      label: string;
      opts: Parameters<typeof buildValidManifest>[1];
      expectedIssue: string;
    }> = [
      {
        label: 'sin-licencia',
        opts: { spdxExpression: '', compatibilityResolved: true },
        expectedIssue: 'missing-license',
      },
      {
        label: 'copyleft-sin-resolver',
        opts: { spdxExpression: 'GPL-3.0-only', compatibilityResolved: false },
        expectedIssue: 'copyleft-unresolved',
      },
      {
        label: 'dep-sin-licencia',
        opts: {
          spdxExpression: 'MIT',
          dependencies: [{ name: 'unlicensed-subdep', version: '0.1.0', license: '' }],
        },
        expectedIssue: 'dependency-license-blocked',
      },
      {
        label: 'sin-atribucion',
        opts: { spdxExpression: 'MIT', attributionPreserved: false, notices: [] },
        expectedIssue: 'missing-attribution',
      },
      {
        label: 'analisis-binario',
        opts: { spdxExpression: 'MIT', binaryAnalysisOnly: true },
        expectedIssue: 'binary-analysis-not-license',
      },
    ];

    for (const scenario of blockedScenarios) {
      const pkgDir = createPackageFixture(root, `pkg-${scenario.label}`, {
        'index.mjs': `export const tag = "${scenario.label}";\n`,
        LICENSE: 'Notice placeholder\n',
      });
      const manifest = buildValidManifest(pkgDir, {
        id: `cap-${scenario.label}`,
        ...scenario.opts,
      });

      const registered = await registry.registerCapabilityRelease({ manifest, packageDir: pkgDir });
      assert.equal(registered.release.status, 'research-only', `${scenario.label}: debe quedar en research-only`);
      assert.equal(registered.release.licenseEvaluation.canResearch, true);
      assert.equal(registered.release.licenseEvaluation.canDistribute, false);
      assert.equal(registered.release.licenseEvaluation.distributionBlocked, true);
      assert.ok(
        registered.release.licenseEvaluation.issues.some(i => i.kind === scenario.expectedIssue),
        `${scenario.label}: falta issue ${scenario.expectedIssue}`,
      );

      await assert.rejects(
        () =>
          registry.activateRelease({
            capabilityId: `cap-${scenario.label}`,
            version: '1.0.0',
            expectedPackageSha256: manifest.distribution.packageSha256,
            packageDir: pkgDir,
            approvedBy: 'usuario-local',
          }),
        (err: unknown) => err instanceof CapabilityManifestError && err.code === 'license-blocked',
        `${scenario.label}: activateRelease debe bloquearse por E6-5`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-1 ciclo completo: múltiples versiones, rollback ante fallo en disco, revocación y compatibilidad con catálogo externo', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e61-lifecycle-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const { registry, approve } = signedForgeFixture(dataRoot);

    const v1Dir = createPackageFixture(root, 'v1', {
      'index.mjs': 'export const ver = "1.0.0";\n',
      LICENSE: 'MIT\n',
    });
    const m1 = buildValidManifest(v1Dir, {
      id: 'markdown-lint',
      version: '1.0.0',
      qaPassed: false,
      mandatoryChecksPassed: false,
    });
    const r1 = await registry.registerCapabilityRelease({ manifest: m1, packageDir: v1Dir });
    assert.equal(r1.release.status, 'draft');

    // No puede activarse sin QA aprobado
    await assert.rejects(
      () =>
        registry.activateRelease({
          capabilityId: 'markdown-lint',
          version: '1.0.0',
          expectedPackageSha256: m1.distribution.packageSha256,
          packageDir: v1Dir,
          approvedBy: 'usuario-local',
        }),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'qa-required',
    );

    // Registrar evidencia QA para v1.0.0 y activar
    const verified = await registry.recordQaVerification('markdown-lint', '1.0.0', {
      examinedVersion: '1.0.0',
      examinedPackageSha256: m1.distribution.packageSha256,
      runId: 'qa-v1',
      passed: true,
      mandatoryChecksPassed: true,
      artifactSha256s: m1.distribution.fileSha256s,
    });
    await registry.activateRelease({
      approvalId: await approve(verified.release.manifest),
      capabilityId: 'markdown-lint',
      version: '1.0.0',
      expectedPackageSha256: m1.distribution.packageSha256,
      packageDir: v1Dir,
      approvedBy: 'usuario-local',
    });

    // Publicar y activar v1.1.0
    const v2Dir = createPackageFixture(root, 'v2', {
      'index.mjs': 'export const ver = "1.1.0";\n',
      LICENSE: 'MIT\n',
    });
    const m2 = buildValidManifest(v2Dir, {
      id: 'markdown-lint',
      version: '1.1.0',
      previousSafeVersion: '1.0.0',
    });
    await registry.registerCapabilityRelease({ manifest: m2, packageDir: v2Dir });
    await registry.activateRelease({
      approvalId: await approve(m2),
      capabilityId: 'markdown-lint',
      version: '1.1.0',
      expectedPackageSha256: m2.distribution.packageSha256,
      packageDir: v2Dir,
      approvedBy: 'usuario-local',
    });

    // Rollback a v1.0.0 verificando bytes intactos en v1Dir
    const rolled = await registry.rollbackCapability('markdown-lint', '1.0.0', v1Dir, 'Regresión en 1.1.0');
    assert.equal(rolled.release.manifest.identity.version, '1.0.0');
    assert.equal(rolled.release.status, 'active');

    // Catálogo externo (sheetjs-crc32) genera manifiesto válido de 10 campos y aprueba E6-5
    const catalogPkgDir = join(root, 'catalog-crc32');
    const catalogManifest = buildExternalCatalogManifest(catalogPkgDir);
    const catalogReg = await registry.registerCapabilityRelease({
      manifest: catalogManifest,
      packageDir: catalogPkgDir,
    });
    assert.equal(catalogReg.release.status, 'verified');
    assert.equal(catalogReg.release.licenseEvaluation.canDistribute, true);
    await registry.activateRelease({
      approvalId: await approve(catalogManifest),
      capabilityId: 'sheetjs-crc32',
      version: catalogManifest.identity.version,
      expectedPackageSha256: catalogManifest.distribution.packageSha256,
      packageDir: catalogPkgDir,
      approvedBy: 'usuario-local',
    });

    // Revocar detiene el estado activo y persiste al reabrir desde disco
    await registry.revokeOrDisable('sheetjs-crc32', 'revoked', 'Revocación de prueba');
    const reopened = new ForgeManifestRegistry(dataRoot);
    const snap = await reopened.getSnapshot();
    const crcEntry = snap.capabilities.find(c => c.id === 'sheetjs-crc32')!;
    assert.equal(crcEntry.status, 'revoked');
    assert.equal(crcEntry.activeVersion, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-1 y E6-5 endurecimiento (P1/P2): SPDX con paréntesis/WITH, notas obligatorias, rollback aprobado, sin resurrección revocada y validación de store', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e6-hardening-'));
  try {
    // P1-6 & P2-7: Precedencia real de paréntesis, WITH, NONE compuesto y barras legacy
    assert.equal(classifySpdxExpression('GPL-3.0-only AND (MIT OR Apache-2.0)'), 'copyleft');
    assert.equal(classifySpdxExpression('PROPRIETARY AND (MIT OR Apache-2.0)'), 'proprietary-or-restricted');
    assert.equal(classifySpdxExpression('MIT AND NONE'), 'missing');
    assert.equal(classifySpdxExpression('Proprietary/MIT'), 'proprietary-or-restricted');
    assert.equal(classifySpdxExpression('Apache-2.0 WITH LLVM-exception'), 'permissive');
    assert.equal(classifySpdxExpression('GPLv3'), 'copyleft');
    assert.equal(classifySpdxExpression('MPL-2.0'), 'copyleft');

    // P1-7: compatibilityResolved=true sin compatibilityNotes no desbloquea copyleft ni unknown
    const copyleftWithoutNotes = evaluateCapabilityLicensingAndProvenance(
      {
        sourceKind: 'git-repository',
        location: 'https://example.org/gpl',
        commitOrHash: 'abc1234',
        adaptationMethod: 'Subproceso separado',
        authors: ['Autor'],
      },
      {
        spdxExpression: 'GPL-3.0-only',
        notices: ['Copyright (c) 2026 Autor'],
        attributionPreserved: true,
        dependencies: [],
        compatibilityResolved: true,
      },
    );
    assert.equal(copyleftWithoutNotes.canDistribute, false);
    assert.ok(copyleftWithoutNotes.issues.some(i => i.kind === 'copyleft-unresolved'));

    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const { registry, approve } = signedForgeFixture(dataRoot);

    const v1Dir = createPackageFixture(root, 'v1', {
      'index.mjs': 'export const ver = "1.0.0";\n',
      LICENSE: 'MIT\n',
    });
    const m1 = buildValidManifest(v1Dir, { id: 'schema-guard', version: '1.0.0' });

    // P2-1 & P2-2: Rechaza comodines en permisos y claves huérfanas en fileSha256s
    const wildPerm = structuredClone(m1);
    wildPerm.permissions.files = ['*'];
    assert.throws(
      () => validateCapabilityManifest(wildPerm),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );
    const orphanSha = structuredClone(m1);
    orphanSha.distribution.fileSha256s['extra.js'] = 'a'.repeat(64);
    assert.throws(
      () => validateCapabilityManifest(orphanSha),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );

    await registry.registerCapabilityRelease({ manifest: m1, packageDir: v1Dir });

    // P1-1: activateRelease falla con ruta vacía
    await assert.rejects(
      () =>
        registry.activateRelease({
          capabilityId: 'schema-guard',
          version: '1.0.0',
          expectedPackageSha256: m1.distribution.packageSha256,
          packageDir: '',
          approvedBy: 'usuario-local',
        }),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'unsafe-path',
    );

    // P1-2: rollbackCapability no puede saltar aprobación activando versión nunca aprobada
    await assert.rejects(
      () => registry.rollbackCapability('schema-guard', '1.0.0', v1Dir, 'Salto indebido'),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-transition',
    );

    // Activar v1.0.0 legítimamente y verificar P1-4 (recordQaVerification rechazado sobre versión activa o flags no booleanos)
    await registry.activateRelease({
      approvalId: await approve(m1),
      capabilityId: 'schema-guard',
      version: '1.0.0',
      expectedPackageSha256: m1.distribution.packageSha256,
      packageDir: v1Dir,
      approvedBy: 'usuario-local',
    });

    await assert.rejects(
      () =>
        registry.recordQaVerification('schema-guard', '1.0.0', {
          examinedVersion: '1.0.0',
          examinedPackageSha256: m1.distribution.packageSha256,
          runId: 'qa-overwrite',
          passed: false,
          mandatoryChecksPassed: false,
          artifactSha256s: {},
        }),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-transition',
    );

    await assert.rejects(
      () =>
        registry.recordQaVerification('schema-guard', '1.0.0', {
          examinedVersion: '1.0.0',
          examinedPackageSha256: m1.distribution.packageSha256,
          runId: 'qa-bad-bool',
          passed: 'yes' as unknown as boolean,
          mandatoryChecksPassed: true,
          artifactSha256s: {},
        }),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-manifest',
    );

    // P1-3: Revocar versión impide resucitarla con registerCapabilityRelease
    await registry.revokeOrDisable('schema-guard', 'revoked', 'Fallo crítico');
    await assert.rejects(
      () => registry.registerCapabilityRelease({ manifest: m1, packageDir: v1Dir }),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'invalid-transition',
    );

    // P1-5: Store manipulado / corrupto en capabilities[] falla con incompatible-store
    const rawStore = JSON.parse(readFileSync(registry.statePath, 'utf8')) as {
      capabilities: Array<Record<string, unknown>>;
    };
    rawStore.capabilities[0]!.activeVersion = '9.9.9';
    writeFileSync(registry.statePath, JSON.stringify(rawStore, null, 2), 'utf8');
    await assert.rejects(
      () => new ForgeManifestRegistry(dataRoot).getSnapshot(),
      (err: unknown) => err instanceof CapabilityManifestError && err.code === 'incompatible-store',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
