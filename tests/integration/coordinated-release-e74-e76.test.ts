import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoordinatedReleaseError } from '../../packages/contracts/src/coordinated-release.ts';
import { CoordinatedReleaseService } from '../../packages/core/src/coordinated-release-service.ts';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { resolveGitExecutable } from '../../packages/core/src/project-git.ts';

function git(repoPath: string, args: readonly string[]): string {
  const exe = resolveGitExecutable(repoPath);
  assert.ok(exe, 'git executable required');
  return execFileSync(exe, ['-C', repoPath, ...args], {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 5000,
    env: {
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
      PATH: process.env.PATH ?? '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
  }).trim();
}

function initTempGitRepo(repoPath: string, files: Record<string, string | Buffer>): string {
  mkdirSync(repoPath, { recursive: true });
  git(repoPath, ['init', '-b', 'main']);
  git(repoPath, ['config', 'user.name', 'Test Builder']);
  git(repoPath, ['config', 'user.email', 'builder@example.invalid']);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repoPath, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  git(repoPath, ['add', '.']);
  git(repoPath, ['commit', '-m', 'initial commit']);
  return git(repoPath, ['rev-parse', 'HEAD']);
}

test('E7-4: entregas coordinadas multi-repo detectan cambios de artefacto, dirty-repo, commit-moved, branch y contratos', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e74-'));
  const dataRoot = join(root, 'data');
  const repoCore = join(root, 'repo-core');
  const repoUi = join(root, 'repo-ui');
  mkdirSync(dataRoot, { recursive: true });

  try {
    const shaCore = initTempGitRepo(repoCore, { 'dist/core.js': 'export const api = "v1";\n' });
    const shaUi = initTempGitRepo(repoUi, { 'dist/ui.js': 'export const ui = "v1";\n' });

    const service = new CoordinatedReleaseService(dataRoot);
    const created = await service.createCoordinatedDeliverySet({
      releaseId: 'rel-2026-12',
      name: 'Entrega coordinada v1.2',
      version: '1.2.0',
      repos: [
        {
          repoId: 'core',
          repoPath: repoCore,
          expectedBranch: 'main',
          expectedCommitSha: shaCore,
          artifactPaths: ['dist/core.js'],
          contractVersion: 'contracts@2.0',
        },
        {
          repoId: 'ui',
          repoPath: repoUi,
          expectedBranch: 'main',
          expectedCommitSha: shaUi,
          artifactPaths: ['dist/ui.js'],
          contractVersion: 'ui@1.0',
          dependsOnContracts: { core: 'contracts@2.0' },
        },
      ],
    });

    assert.equal(created.lastCompatibility?.compatible, true);
    assert.equal(created.lastCompatibility?.conflicts.length, 0);

    const verifiedClean = await service.verifyCoordinatedCompatibility('rel-2026-12');
    assert.equal(verifiedClean.compatible, true);

    // Modificar artefacto y ensuciar árbol -> dirty-repo + artifact-mismatch
    writeFileSync(join(repoCore, 'dist/core.js'), 'export const api = "mutated";\n', 'utf8');
    const afterDirty = await service.verifyCoordinatedCompatibility('rel-2026-12');
    assert.equal(afterDirty.compatible, false);
    const dirtyKinds = new Set(afterDirty.conflicts.map(c => c.kind));
    assert.ok(dirtyKinds.has('dirty-repo'));
    assert.ok(dirtyKinds.has('artifact-mismatch'));

    // Commitear cambio en core y cambiar rama en ui -> commit-moved + branch-mismatch
    git(repoCore, ['add', '.']);
    git(repoCore, ['commit', '-m', 'bump core']);
    git(repoUi, ['checkout', '-b', 'feature/unpinned']);
    const afterMove = await service.verifyCoordinatedCompatibility('rel-2026-12');
    assert.equal(afterMove.compatible, false);
    const movedKinds = new Set(afterMove.conflicts.map(c => c.kind));
    assert.ok(movedKinds.has('commit-moved'));
    assert.ok(movedKinds.has('branch-mismatch'));

    // Borrar artefacto -> missing-artifact verificado explícitamente + unsafe-repo si desaparece carpeta + contrato incompatible entre hermanos
    rmSync(join(repoUi, 'dist/ui.js'));
    const afterMissing = await service.verifyCoordinatedCompatibility('rel-2026-12');
    assert.equal(afterMissing.compatible, false);
    assert.ok(afterMissing.conflicts.some(c => c.kind === 'missing-artifact' && c.repoId === 'ui'));

    // Subcarpeta dentro de un repo Git sin .git propio debe fallar con git-error (--show-toplevel)
    const nestedDir = join(repoCore, 'nested-subdir');
    mkdirSync(nestedDir, { recursive: true });
    await assert.rejects(
      () =>
        service.createCoordinatedDeliverySet({
          releaseId: 'rel-subdir-rejected',
          name: 'Subcarpeta rechazada',
          version: '1.2.0',
          repos: [{ repoId: 'nested', repoPath: nestedDir }],
        }),
      err => err instanceof CoordinatedReleaseError && err.code === 'git-error',
    );

    const incompatibleSet = await service.createCoordinatedDeliverySet({
      releaseId: 'rel-bad-contract',
      name: 'Contrato incompatible',
      version: '1.2.1',
      repos: [
        { repoId: 'core', repoPath: repoCore, contractVersion: 'contracts@3.0' },
        { repoId: 'ui', repoPath: repoUi, dependsOnContracts: { core: 'contracts@2.0' } },
      ],
    });
    assert.equal(incompatibleSet.lastCompatibility?.compatible, false);
    assert.ok(incompatibleSet.lastCompatibility?.conflicts.some(c => c.kind === 'contract-incompatible'));

    // Recarga desde disco en nueva instancia y detección de unsafe-repo tras borrar repoCore
    rmSync(repoCore, { recursive: true, force: true });
    const reloaded = new CoordinatedReleaseService(dataRoot);
    const afterMissingRepo = await reloaded.verifyCoordinatedCompatibility('rel-2026-12');
    assert.equal(afterMissingRepo.compatible, false);
    assert.ok(afterMissingRepo.conflicts.some(c => c.kind === 'unsafe-repo' && c.repoId === 'core'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E7-6: coherencia ampliada sobre las 5 familias detecta imagen corrupta, dimensiones, versión, referencia rota, ausencia y traversal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e76-'));
  const dataRoot = join(root, 'data');
  const scopeDir = join(root, 'bundle');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(scopeDir, 'src'), { recursive: true });
  mkdirSync(join(scopeDir, 'content'), { recursive: true });
  mkdirSync(join(scopeDir, 'docs'), { recursive: true });
  mkdirSync(join(scopeDir, 'assets'), { recursive: true });
  mkdirSync(join(scopeDir, 'prompts'), { recursive: true });

  try {
    writeFileSync(join(scopeDir, 'src', 'app.ts'), '// v1.4.0\nexport const v = "1.4.0";\n', 'utf8');
    writeFileSync(join(scopeDir, 'content', 'copy.md'), 'Novedades release 1.4.0\n', 'utf8');
    writeFileSync(join(scopeDir, 'docs', 'manual.txt'), 'Manual oficial 1.4.0\n', 'utf8');
    writeFileSync(join(scopeDir, 'assets', 'hero.png'), createSolidPngBuffer(64, 32, [20, 40, 80, 255]));
    writeFileSync(join(scopeDir, 'prompts', 'system.md'), 'Instrucciones v1.4.0 para el agente.\n', 'utf8');

    const service = new CoordinatedReleaseService(dataRoot);

    const coherentReport = await service.evaluateExtendedCoherence({
      scopeId: 'release-1.4.0',
      rootDir: scopeDir,
      expectedVersion: '1.4.0',
      assets: [
        { id: 'code-app', kind: 'code', relativePath: 'src/app.ts', referencedIds: ['doc-manual'] },
        { id: 'content-copy', kind: 'content', relativePath: 'content/copy.md', referencedIds: ['img-hero'] },
        { id: 'doc-manual', kind: 'document', relativePath: 'docs/manual.txt', referencedIds: ['instr-sys'] },
        {
          id: 'img-hero',
          kind: 'image',
          relativePath: 'assets/hero.png',
          expectedMinWidth: 64,
          expectedMinHeight: 32,
        },
        { id: 'instr-sys', kind: 'instruction', relativePath: 'prompts/system.md', referencedIds: ['code-app'] },
      ],
    });

    assert.equal(coherentReport.coherent, true);
    assert.equal(coherentReport.assetCount, 5);
    assert.equal(coherentReport.divergences.length, 0);
    assert.equal(Object.keys(coherentReport.assetSha256s).length, 5);

    // Introducir divergencias reales en todas las categorías + archivo que supera 10 MiB
    writeFileSync(join(scopeDir, 'content', 'copy.md'), 'Sin versión actual\n', 'utf8');
    writeFileSync(join(scopeDir, 'assets', 'corrupt.png'), Buffer.from('NOT_A_PNG', 'utf8'));
    writeFileSync(join(scopeDir, 'docs', 'oversize.bin'), Buffer.alloc(10 * 1024 * 1024 + 16, 0x41));

    const divergentReport = await service.evaluateExtendedCoherence({
      scopeId: 'release-1.4.0-bad',
      rootDir: scopeDir,
      expectedVersion: '1.4.0',
      assets: [
        {
          id: 'code-app',
          kind: 'code',
          relativePath: 'src/app.ts',
          referencedIds: ['missing-target', 'doc-missing', 'img-corrupt'],
        },
        { id: 'content-copy', kind: 'content', relativePath: 'content/copy.md' },
        { id: 'doc-missing', kind: 'document', relativePath: 'docs/does-not-exist.txt' },
        {
          id: 'img-small',
          kind: 'image',
          relativePath: 'assets/hero.png',
          expectedMinWidth: 128,
          expectedMinHeight: 32,
        },
        { id: 'img-corrupt', kind: 'image', relativePath: 'assets/corrupt.png' },
        { id: 'doc-oversize', kind: 'document', relativePath: 'docs/oversize.bin' },
        { id: 'instr-unsafe', kind: 'instruction', relativePath: '../escape.md' },
      ],
    });

    assert.equal(divergentReport.coherent, false);
    const divKinds = new Set(divergentReport.divergences.map(d => d.kind));
    assert.ok(divKinds.has('version-mismatch'));
    assert.ok(divKinds.has('broken-reference'));
    assert.ok(divKinds.has('missing-asset'));
    assert.ok(divKinds.has('image-bounds'));
    assert.ok(divKinds.has('corrupt-image'));
    assert.ok(divKinds.has('unsafe-asset'));
    const brokenRefs = divergentReport.divergences.filter(d => d.kind === 'broken-reference');
    assert.equal(brokenRefs.length, 3);
    assert.ok(divergentReport.divergences.some(d => d.assetId === 'doc-oversize' && d.kind === 'unsafe-asset'));

    // Recarga en nueva instancia y almacén corrupto/malformado falla cerrado con incompatible-store
    const reloaded = new CoordinatedReleaseService(dataRoot);
    const snap = await reloaded.getSnapshot();
    assert.equal(snap.coherenceReports.length, 2);

    writeFileSync(
      snap.statePath,
      JSON.stringify({ format: 'arconte-coordinated-release', version: 1, deliverySets: [null], coherenceReports: [] }),
      'utf8',
    );
    await assert.rejects(
      () => reloaded.getSnapshot(),
      err => err instanceof CoordinatedReleaseError && err.code === 'incompatible-store',
    );

    writeFileSync(snap.statePath, '{"format":"bad"}', 'utf8');
    await assert.rejects(
      () => reloaded.getSnapshot(),
      err => err instanceof CoordinatedReleaseError && err.code === 'incompatible-store',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
