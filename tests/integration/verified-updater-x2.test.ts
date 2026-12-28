import assert from 'node:assert/strict';
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  VerifiedUpdaterError,
  type SignedUpdateManifest,
  type UpdateManifestPayload,
} from '../../packages/contracts/src/updater.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import {
  compareSemver,
  signRollbackAuthorization,
  signUpdateManifest,
  VerifiedUpdaterService,
} from '../../packages/core/src/verified-updater-service.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

function createEd25519Pair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeHarness(t: test.TestContext, options: { currentVersion?: string; nowIso?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-x2-updater-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataRoot = join(root, 'data');
  const stagingDir = join(root, 'staging');
  const sourceDir = join(root, 'downloads');
  mkdirSync(join(dataRoot, 'preferences'), { recursive: true });
  mkdirSync(join(dataRoot, 'forge'), { recursive: true });
  mkdirSync(stagingDir, { recursive: true });
  mkdirSync(sourceDir, { recursive: true });

  const initialPrefs = JSON.stringify({ theme: 'dark', channel: 'stable', schema: 1 });
  const initialForge = JSON.stringify({ activeCapabilities: ['doc-helper'], version: 1 });
  writeFileSync(join(dataRoot, 'preferences', 'user-preferences-v1.json'), initialPrefs, 'utf8');
  writeFileSync(join(dataRoot, 'forge', 'forge-state-v1.json'), initialForge, 'utf8');

  const keys = createEd25519Pair();
  const currentVersion = options.currentVersion ?? '0.1.17';
  const nowDate = new Date(options.nowIso ?? '2026-12-08T18:00:00.000Z');
  const backupService = new ContinuityBackupService(dataRoot, { appVersion: currentVersion });

  return {
    root,
    dataRoot,
    stagingDir,
    sourceDir,
    initialPrefs,
    initialForge,
    keys,
    currentVersion,
    nowDate,
    backupService,
  };
}

function writeArtifactAndManifest(
  sourceDir: string,
  privateKeyPem: string,
  overrides: Partial<UpdateManifestPayload> & { content?: Buffer } = {},
): { artifactPath: string; manifest: SignedUpdateManifest; payload: UpdateManifestPayload } {
  const artifactName = overrides.artifactName ?? 'ARCONTE-Setup-0.1.18-x64.exe';
  const content = overrides.content ?? Buffer.from('ARCONTE-OFFLINE-PACKAGE-PAYLOAD-V0.1.18', 'utf8');
  const artifactPath = join(sourceDir, artifactName);
  writeFileSync(artifactPath, content);

  const payload: UpdateManifestPayload = {
    version: overrides.version ?? '0.1.18',
    publishedAt: overrides.publishedAt ?? '2026-12-08T17:00:00.000Z',
    expiresAt: overrides.expiresAt ?? '2026-12-15T17:00:00.000Z',
    artifactName,
    artifactSha256: overrides.artifactSha256 ?? sha256Buffer(content),
    artifactSizeBytes: overrides.artifactSizeBytes ?? content.byteLength,
    channel: overrides.channel ?? 'stable',
    releaseNotes: overrides.releaseNotes ?? 'Offline verified release 0.1.18',
  };
  const manifest = signUpdateManifest(payload, privateKeyPem);
  return { artifactPath, manifest, payload };
}

test('X-2 (a): happy path verifies Ed25519 manifest, SHA-256, safe point, pre-update backup, and applies staged package', async t => {
  const h = makeHarness(t);
  const { artifactPath, manifest } = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem);

  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    allowedSourceRoot: h.sourceDir,
    backupService: h.backupService,
    now: () => h.nowDate,
    isSafePoint: () => ({ safe: true }),
  });

  let appliedStagedPath = '';
  let seenBackupId = '';
  const result = await updater.applyVerifiedUpdate({
    manifest,
    artifactPath,
    applyStagedPackage: async (receipt, ctx) => {
      appliedStagedPath = receipt.stagedPath;
      seenBackupId = ctx.backupManifest.backupId;
      assert.equal(receipt.artifactSha256, manifest.artifactSha256);
      assert.equal(sha256Buffer(readFileSync(receipt.stagedPath)), manifest.artifactSha256);
      writeFileSync(
        join(h.dataRoot, 'preferences', 'user-preferences-v1.json'),
        JSON.stringify({ theme: 'dark', channel: 'stable', schema: 2 }),
        'utf8',
      );
    },
  });

  assert.equal(result.status, 'applied');
  assert.equal(result.applied, true);
  assert.equal(result.safePoint.safe, true);
  assert.equal(result.rollback, null);
  assert.ok(result.stagingReceipt);
  assert.equal(appliedStagedPath, result.stagingReceipt.stagedPath);
  assert.ok(existsSync(appliedStagedPath));
  assert.ok(result.backupManifest);
  assert.equal(seenBackupId, result.backupManifest.backupId);

  const backupVerification = await h.backupService.verifyBackup(result.backupManifest.backupId);
  assert.equal(backupVerification.valid, true);
  assert.equal(backupVerification.status, 'verified');
});

test('X-2 (b): fail-closed on missing/invalid pinned public key, invalid signature, and tampered manifest', async t => {
  const h = makeHarness(t);
  const { artifactPath, manifest } = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem);

  assert.throws(
    () =>
      new VerifiedUpdaterService({
        currentVersion: h.currentVersion,
        pinnedPublicKeyPem: '',
        dataRoot: h.dataRoot,
        stagingDir: h.stagingDir,
        now: () => h.nowDate,
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'invalid-public-key',
  );

  const otherKeys = createEd25519Pair();
  const wrongKeyUpdater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: otherKeys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    backupService: h.backupService,
    now: () => h.nowDate,
  });

  await assert.rejects(
    () =>
      wrongKeyUpdater.applyVerifiedUpdate({
        manifest,
        artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'invalid-signature',
  );

  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    backupService: h.backupService,
    now: () => h.nowDate,
  });

  const tamperedManifest: SignedUpdateManifest = {
    ...manifest,
    releaseNotes: 'Tampered release notes',
  };
  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest: tamperedManifest,
        artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'invalid-signature',
  );
});

test('X-2 (c): rejects expired metadata (expiresAt <= now) and invalid non-UTC publishedAt', async t => {
  const h = makeHarness(t, { nowIso: '2026-12-15T17:00:00.000Z' });
  const { artifactPath, manifest } = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem, {
    publishedAt: '2026-12-08T17:00:00.000Z',
    expiresAt: '2026-12-15T17:00:00.000Z',
  });

  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    backupService: h.backupService,
    now: () => h.nowDate,
  });

  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest,
        artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'expired-manifest',
  );

  const nonUtcPayload: UpdateManifestPayload = {
    version: '0.1.18',
    publishedAt: '2026-12-08T17:00:00-06:00',
    expiresAt: '2026-12-20T17:00:00.000Z',
    artifactName: 'ARCONTE-Setup-0.1.18-nonutc.exe',
    artifactSha256: manifest.artifactSha256,
    artifactSizeBytes: manifest.artifactSizeBytes,
    channel: 'stable',
    releaseNotes: 'Non-UTC timestamp test',
  };
  const nonUtcArtifactPath = join(h.sourceDir, nonUtcPayload.artifactName);
  writeFileSync(nonUtcArtifactPath, readFileSync(artifactPath));
  const canonicalNonUtc = JSON.stringify(
    Object.fromEntries(Object.entries(nonUtcPayload).sort(([a], [b]) => a.localeCompare(b))),
  );
  const nonUtcManifest: SignedUpdateManifest = {
    ...nonUtcPayload,
    signatureBase64: sign(
      null,
      Buffer.from(canonicalNonUtc, 'utf8'),
      createPrivateKey(h.keys.privateKeyPem),
    ).toString('base64'),
  };

  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest: nonUtcManifest,
        artifactPath: nonUtcArtifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'invalid-timestamp',
  );
});

test('X-2 (d): blocks downgrades and equal versions unless valid signed rollback authorization is provided', async t => {
  assert.equal(compareSemver('0.1.18', '0.1.17'), 1);
  assert.equal(compareSemver('0.1.17', '0.1.17'), 0);
  assert.equal(compareSemver('0.1.16', '0.1.17'), -1);
  assert.equal(compareSemver('0.1.17-rc.1', '0.1.17'), -1);

  const h = makeHarness(t, { currentVersion: '0.1.17' });
  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    backupService: h.backupService,
    now: () => h.nowDate,
  });

  const downgrade = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem, {
    version: '0.1.16',
    artifactName: 'ARCONTE-Setup-0.1.16-x64.exe',
  });

  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest: downgrade.manifest,
        artifactPath: downgrade.artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'downgrade-blocked',
  );

  const sameVersion = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem, {
    version: '0.1.17',
    artifactName: 'ARCONTE-Setup-0.1.17-x64.exe',
  });

  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest: sameVersion.manifest,
        artifactPath: sameVersion.artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'downgrade-blocked',
  );

  const badAuth = signRollbackAuthorization(
    {
      targetVersion: '0.1.16',
      currentVersion: '0.1.17',
      artifactSha256: downgrade.manifest.artifactSha256,
      reason: 'Emergency revert',
      authorizedBy: 'release-operator',
      issuedAt: '2026-12-08T17:30:00.000Z',
      expiresAt: '2026-12-09T17:30:00.000Z',
    },
    createEd25519Pair().privateKeyPem,
  );

  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest: downgrade.manifest,
        artifactPath: downgrade.artifactPath,
        rollbackAuthorization: badAuth,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'invalid-rollback-authorization',
  );

  const validAuth = signRollbackAuthorization(
    {
      targetVersion: '0.1.16',
      currentVersion: '0.1.17',
      artifactSha256: downgrade.manifest.artifactSha256,
      reason: 'Authorized rollback test',
      authorizedBy: 'release-operator',
      issuedAt: '2026-12-08T17:30:00.000Z',
      expiresAt: '2026-12-09T17:30:00.000Z',
    },
    h.keys.privateKeyPem,
  );

  const authorizedResult = await updater.applyVerifiedUpdate({
    manifest: downgrade.manifest,
    artifactPath: downgrade.artifactPath,
    rollbackAuthorization: validAuth,
    applyStagedPackage: () => {},
  });
  assert.equal(authorizedResult.status, 'applied');
  assert.equal(authorizedResult.verification.downgradeBypassAuthorized, true);
});

test('X-2 (e): rejects tampered artifact SHA-256, size mismatch, traversal paths, and symlinks', async t => {
  const h = makeHarness(t);
  const original = Buffer.from('ARCONTE-CLEAN-BINARY-0123456789', 'utf8');
  const { artifactPath, manifest } = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem, {
    content: original,
  });

  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    allowedSourceRoot: h.sourceDir,
    backupService: h.backupService,
    now: () => h.nowDate,
  });

  // Same byte length, different content -> hash-mismatch
  const tamperedSameLength = Buffer.from('ARCONTE-TAMPERED-FILE-012345678', 'utf8');
  assert.equal(tamperedSameLength.byteLength, original.byteLength);
  writeFileSync(artifactPath, tamperedSameLength);

  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest,
        artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'hash-mismatch',
  );

  // Different length -> size-mismatch
  writeFileSync(artifactPath, Buffer.from('SHORT', 'utf8'));
  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest,
        artifactPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'size-mismatch',
  );

  // Restore clean artifact, test literal '..' traversal rejection (not normalized by path.join)
  writeFileSync(artifactPath, original);
  const traversalPath = `${h.sourceDir}/../downloads/${manifest.artifactName}`;
  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest,
        artifactPath: traversalPath,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'unsafe-path',
  );

  // Out-of-root artifact path is rejected even if file exists and matches SHA-256
  const outsideArtifact = join(h.root, manifest.artifactName);
  writeFileSync(outsideArtifact, original);
  await assert.rejects(
    () =>
      updater.applyVerifiedUpdate({
        manifest,
        artifactPath: outsideArtifact,
        applyStagedPackage: () => {
          throw new Error('Must not run');
        },
      }),
    error => error instanceof VerifiedUpdaterError && error.code === 'unsafe-path',
  );

  // Symlink rejection (skips cleanly if OS lacks symlink privilege)
  const linkDir = join(h.root, 'linked-downloads');
  await t.test('symlink artifact path is rejected fail-closed', async st => {
    if (!createTestSymlink(st, h.sourceDir, linkDir, 'junction')) return;
    await assert.rejects(
      () =>
        updater.applyVerifiedUpdate({
          manifest,
          artifactPath: join(linkDir, manifest.artifactName),
          applyStagedPackage: () => {
            throw new Error('Must not run');
          },
        }),
      error => error instanceof VerifiedUpdaterError && error.code === 'unsafe-path',
    );
  });
});

test('X-2 (f): unsafe point defers cleanly without creating backup, staging files, or applying update', async t => {
  const h = makeHarness(t);
  const { artifactPath, manifest } = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem);

  let applyCalled = false;
  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    allowedSourceRoot: h.sourceDir,
    backupService: h.backupService,
    now: () => h.nowDate,
    isSafePoint: () => ({ safe: false, reason: 'Active workflow execution in progress' }),
  });

  const result = await updater.applyVerifiedUpdate({
    manifest,
    artifactPath,
    applyStagedPackage: () => {
      applyCalled = true;
    },
  });

  assert.equal(result.status, 'deferred');
  assert.equal(result.applied, false);
  assert.equal(result.safePoint.safe, false);
  assert.equal(result.safePoint.reason, 'Active workflow execution in progress');
  assert.equal(result.stagingReceipt, null);
  assert.equal(result.backupManifest, null);
  assert.equal(result.rollback, null);
  assert.equal(applyCalled, false);
  assert.equal(readdirSync(h.stagingDir).length, 0);
  assert.equal(existsSync(join(h.dataRoot, 'backups')), false);
});

test('X-2 (g): failed apply automatically triggers ContinuityBackupService rollback and restores prior state cleanly', async t => {
  const h = makeHarness(t);
  const { artifactPath, manifest } = writeArtifactAndManifest(h.sourceDir, h.keys.privateKeyPem);

  const prefsPath = join(h.dataRoot, 'preferences', 'user-preferences-v1.json');
  const forgePath = join(h.dataRoot, 'forge', 'forge-state-v1.json');

  const updater = new VerifiedUpdaterService({
    currentVersion: h.currentVersion,
    pinnedPublicKeyPem: h.keys.publicKeyPem,
    dataRoot: h.dataRoot,
    stagingDir: h.stagingDir,
    allowedSourceRoot: h.sourceDir,
    backupService: h.backupService,
    now: () => h.nowDate,
    isSafePoint: async () => ({ safe: true }),
  });

  const result = await updater.applyVerifiedUpdate({
    manifest,
    artifactPath,
    applyStagedPackage: async () => {
      writeFileSync(prefsPath, JSON.stringify({ theme: 'corrupted-by-failed-update', schema: 999 }), 'utf8');
      writeFileSync(forgePath, JSON.stringify({ activeCapabilities: [], version: 999 }), 'utf8');
      throw new Error('Simulated installer extraction failure');
    },
  });

  assert.equal(result.status, 'rolled-back');
  assert.equal(result.applied, false);
  assert.equal(result.failureReason, 'Simulated installer extraction failure');
  assert.ok(result.backupManifest);
  assert.ok(result.rollback);
  assert.equal(result.rollback.attempted, true);
  assert.equal(result.rollback.succeeded, true);
  assert.equal(result.rollback.backupId, result.backupManifest.backupId);
  assert.ok(result.rollback.restoreResult);
  assert.equal(result.rollback.restoreResult.backupId, result.backupManifest.backupId);

  assert.equal(readFileSync(prefsPath, 'utf8'), h.initialPrefs);
  assert.equal(readFileSync(forgePath, 'utf8'), h.initialForge);
});
