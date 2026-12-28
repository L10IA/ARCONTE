import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerCoordinatedRelease } from '../../apps/desktop/src/main/governance/coordinated-release.ts';
import { registerQaEvaluation } from '../../apps/desktop/src/main/governance/qa-evaluation.ts';
import { registerArtifactRegistry } from '../../apps/desktop/src/main/governance/artifact-registry.ts';
import { createCoordinatedReleaseHandler } from '../../apps/desktop/src/main/governance/coordinated-release-handler.ts';
import { createQaEvaluationHandler } from '../../apps/desktop/src/main/governance/qa-evaluation-handler.ts';
import { createArtifactRegistryHandler } from '../../apps/desktop/src/main/governance/artifact-registry-handler.ts';
import { CoordinatedReleaseService } from '../../packages/core/src/coordinated-release-service.ts';
import { QaEvaluationService } from '../../packages/core/src/qa-evaluation-service.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { resolveGitExecutable } from '../../packages/core/src/project-git.ts';
import { buildCleanGitEnv } from '../../packages/core/src/security-primitives.ts';

test('coordinated release IPC resolves projects, checks git and evaluates all asset families', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-release-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const gitExe = resolveGitExecutable(repo);
    assert.ok(gitExe);
    const git = (...args: string[]) => execFileSync(gitExe, ['-C', repo, ...args], { env: buildCleanGitEnv(), encoding: 'utf8', windowsHide: true }).trim();
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    writeFileSync(join(repo, 'code.ts'), 'version 1.0.0');
    git('add', '.');
    git('commit', '-m', 'initial');
    const service = new CoordinatedReleaseService(join(root, 'data'));
    const handler = createCoordinatedReleaseHandler(service, id => id === 'project' ? repo : null);
    const input = { releaseId: 'release', name: 'Release', version: '1.0.0', repos: [{ repoId: 'repo', projectId: 'project', expectedBranch: 'main', expectedCommitSha: git('rev-parse', 'HEAD'), artifactPaths: ['code.ts'] }] };
    const created = await handler('createCoordinatedDeliverySet', input) as Awaited<ReturnType<typeof service.createCoordinatedDeliverySet>>;
    assert.equal(created.lastCompatibility?.compatible, true);
    assert.equal((await handler('getSnapshot', undefined) as Awaited<ReturnType<typeof service.getSnapshot>>).deliverySets.length, 1);
    await assert.rejects(() => handler('createCoordinatedDeliverySet', { ...input, releaseId: 'unsafe', repos: [{ ...input.repos[0], artifactPaths: ['../outside.txt'] }] }));
    const unsafe = await handler('evaluateExtendedCoherence', { projectId: 'project', scopeId: 'unsafe', assets: [{ id: 'bad', kind: 'code', relativePath: '../outside.txt' }] }) as Awaited<ReturnType<typeof service.evaluateExtendedCoherence>>;
    assert.ok(unsafe.divergences.some(d => d.kind === 'unsafe-asset'));
    try {
      symlinkSync(join(repo, 'code.ts'), join(repo, 'link.ts'), 'file');
      await assert.rejects(() => handler('createCoordinatedDeliverySet', { ...input, releaseId: 'symlink', repos: [{ ...input.repos[0], artifactPaths: ['link.ts'] }] }));
      const linked = await handler('evaluateExtendedCoherence', { projectId: 'project', scopeId: 'linked', assets: [{ id: 'link', kind: 'code', relativePath: 'link.ts' }] }) as Awaited<ReturnType<typeof service.evaluateExtendedCoherence>>;
      assert.ok(linked.divergences.some(d => d.kind === 'unsafe-asset'));
    } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err; }
    rmSync(join(repo, 'link.ts'), { force: true });
    const clean = await handler('verifyCoordinatedCompatibility', 'release') as Awaited<ReturnType<typeof service.verifyCoordinatedCompatibility>>;
    assert.equal(clean.compatible, true);
    writeFileSync(join(repo, 'code.ts'), 'changed version 1.0.0');
    const dirty = await handler('verifyCoordinatedCompatibility', { releaseId: 'release' }) as Awaited<ReturnType<typeof service.verifyCoordinatedCompatibility>>;
    assert.equal(dirty.compatible, false);
    assert.ok(dirty.conflicts.some(c => c.kind === 'dirty-repo'));
    for (const file of ['content.md', 'document.txt', 'instruction.md']) writeFileSync(join(repo, file), 'version 1.0.0');
    writeFileSync(join(repo, 'image.png'), createSolidPngBuffer(2, 2, [20, 40, 80, 255]));
    const report = await handler('evaluateExtendedCoherence', { projectId: 'project', scopeId: 'scope', expectedVersion: '1.0.0', assets: [
      { id: 'code', kind: 'code', relativePath: 'code.ts' }, { id: 'content', kind: 'content', relativePath: 'content.md' },
      { id: 'document', kind: 'document', relativePath: 'document.txt' }, { id: 'image', kind: 'image', relativePath: 'image.png', expectedMinWidth: 2, expectedMinHeight: 2 },
      { id: 'instruction', kind: 'instruction', relativePath: 'instruction.md' },
    ] }) as Awaited<ReturnType<typeof service.evaluateExtendedCoherence>>;
    assert.equal(report.coherent, true);
    assert.equal(report.assetCount, 5);
    for (const field of ['repoPath', 'rootDir', 'projectRoot']) {
      await assert.rejects(() => handler('createCoordinatedDeliverySet', { ...input, repos: [{ ...input.repos[0], [field]: repo }] }), /IPC prohibido/);
    }
    for (const field of ['rootDir', 'projectRoot']) await assert.rejects(() => handler('evaluateExtendedCoherence', { projectId: 'project', [field]: repo }), /IPC prohibido/);
    await assert.rejects(() => handler('createCoordinatedDeliverySet', { ...input, repos: [{ repoId: 'repo', projectId: 'missing' }] }), /Proyecto desconocido/);
    await assert.rejects(() => handler('evaluateExtendedCoherence', { projectId: 'missing' }), /Proyecto desconocido/);
    await assert.rejects(() => handler('unknown', {}), /desconocida/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('QA evaluation IPC registers datasets, detects contamination and compares variants', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-qa-'));
  try {
    const service = new QaEvaluationService(root);
    const handler = createQaEvaluationHandler(service);
    await handler('registerRubric', { id: 'rubric', version: '1.0.0', criteria: [{ id: 'accuracy', description: 'Accuracy', weight: 1, mandatory: true, passThreshold: 0.8 }] });
    assert.equal((await handler('getSnapshot', undefined) as Awaited<ReturnType<typeof service.getSnapshot>>).rubrics.length, 1);
    await assert.rejects(() => handler('registerRubric', { id: 'rubric', version: '1.0.0', criteria: [{ id: 'accuracy', description: 'Accuracy', weight: 1, mandatory: true, passThreshold: 0.8 }] }), (err: any) => err.code === 'duplicate-version');
    await assert.rejects(() => handler('recordEvalRun', { datasetId: 'missing', datasetVersion: '1', rubricId: 'rubric', rubricVersion: '1.0.0', evaluatorId: 'judge', evaluatorVersion: '1', modelId: 'model', caseResults: [] }), (err: any) => err.code === 'not-found');
    await assert.rejects(() => handler('registerRubric', JSON.parse('{"__proto__":{"polluted":true},"id":"bad","version":"1","criteria":[]}')));
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
    const dev = await handler('registerDataset', { id: 'dev', version: '1.0.0', split: 'dev', cases: [{ id: 'shared', inputHash: 'a'.repeat(64), label: 'Case', tags: [] }, { id: 'other', inputHash: 'b'.repeat(64), label: 'Case', tags: [] }] }) as Awaited<ReturnType<typeof service.registerDataset>>;
    assert.equal(dev.contaminationEvents.length, 0);
    const evalSet = await handler('registerDataset', { id: 'eval', version: '1.0.0', split: 'eval', cases: [{ id: 'shared', inputHash: 'c'.repeat(64), label: 'Case', tags: [] }, { id: 'eval-2', inputHash: 'b'.repeat(64), label: 'Case', tags: [] }] }) as Awaited<ReturnType<typeof service.registerDataset>>;
    assert.ok(evalSet.contaminationEvents.some(e => e.kind === 'cross-split-id-overlap'));
    assert.ok(evalSet.contaminationEvents.some(e => e.kind === 'cross-split-input-overlap'));
    const run = await handler('recordEvalRun', { datasetId: 'eval', datasetVersion: '1.0.0', rubricId: 'rubric', rubricVersion: '1.0.0', evaluatorId: 'judge', evaluatorVersion: '1.0', modelId: 'model', caseResults: [{ caseId: 'shared', criterionScores: { accuracy: 0.9 } }, { caseId: 'eval-2', criterionScores: { accuracy: 0.9 } }] }) as Awaited<ReturnType<typeof service.recordEvalRun>>;
    assert.equal(run.contaminated, true);
    const base = { variantId: 'base', label: 'Base', taskKey: 'task', modelId: 'model', tools: ['read'], inputTokens: 100, outputTokens: 50, totalTokens: 150, durationMs: 1000, confirmationsCount: 1, functionalTestPassed: true, functionalPassCount: 10, functionalTotalCount: 10, evidenceRunId: 'run-base' };
    for (const [verdict, changes] of [
      ['improved', { totalTokens: 100 }], ['regressed-quality', { functionalTestPassed: false, functionalPassCount: 9 }], ['not-comparable', { modelId: 'other' }],
    ] as const) {
      const comparison = await handler('compareVariants', { baseline: base, candidate: { ...base, variantId: verdict, evidenceRunId: `run-${verdict}`, ...changes } }) as Awaited<ReturnType<typeof service.compareVariants>>;
      assert.equal(comparison.verdict, verdict);
    }
    await assert.rejects(() => handler('unknown', {}), /desconocida/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('artifact registry IPC confines project files and detects corrupted blobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-artifacts-'));
  try {
    const project = join(root, 'project');
    mkdirSync(project);
    writeFileSync(join(project, 'report.txt'), 'artifact contents');
    const service = new ArtifactRegistryService(join(root, 'data'));
    const handler = createArtifactRegistryHandler(service, id => id === 'project' ? project : null);
    const input = { projectId: 'project', relativePath: 'report.txt', kind: 'report', mimeType: 'text/plain' };
    const stored = await handler('storeProjectFile', input) as Awaited<ReturnType<typeof service.storeFromFile>>;
    assert.equal((await handler('getSnapshot', undefined) as Awaited<ReturnType<typeof service.getSnapshot>>).artifacts.length, 1);
    assert.equal((await handler('listArtifacts', { sha256: stored.artifact.sha256 }) as Awaited<ReturnType<typeof service.listArtifacts>>).length, 1);
    assert.equal((await handler('getArtifact', stored.artifact.id) as Awaited<ReturnType<typeof service.getArtifact>>)?.id, stored.artifact.id);
    await assert.rejects(() => handler('listArtifacts', { sha256: 123 }));
    for (const method of ['readArtifactBytes', 'storeFromFile', 'storeFromBytes']) await assert.rejects(() => handler(method, {}));
    try {
      symlinkSync(join(project, 'report.txt'), join(project, 'link.txt'), 'file');
      await assert.rejects(() => handler('storeProjectFile', { ...input, relativePath: 'link.txt' }));
    } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err; }
    const valid = await handler('verifyArtifact', stored.artifact.id) as Awaited<ReturnType<typeof service.verifyArtifact>>;
    assert.equal(valid.valid, true);
    assert.equal(valid.actualSha256, stored.artifact.sha256);
    writeFileSync(join(service.blobsDir, stored.artifact.blobRelativePath), 'tampered');
    const invalid = await handler('verifyArtifact', { id: stored.artifact.id }) as Awaited<ReturnType<typeof service.verifyArtifact>>;
    assert.equal(invalid.valid, false);
    const deleted = await handler('deleteArtifact', stored.artifact.id) as Awaited<ReturnType<typeof service.deleteArtifact>>;
    assert.equal(deleted.removedBlob, true);
    const orphan = join(service.blobsDir, 'ff', `${'f'.repeat(64)}.blob`);
    mkdirSync(join(service.blobsDir, 'ff'), { recursive: true });
    writeFileSync(orphan, 'orphan');
    const pruned = await handler('pruneOrphanBlobs', undefined) as Awaited<ReturnType<typeof service.pruneOrphanBlobs>>;
    assert.deepEqual(pruned.removedOrphanBlobs, [`ff/${'f'.repeat(64)}.blob`]);
    for (const field of ['filePath', 'projectRoot', 'rootDir']) await assert.rejects(() => handler('storeProjectFile', { ...input, [field]: project }), /IPC prohibido/);
    for (const relativePath of [join(project, 'report.txt'), '  ' + join(project, 'report.txt'), '../secret.txt', '.']) await assert.rejects(() => handler('storeProjectFile', { ...input, relativePath }), /relativePath seguro|Ruta fuera del proyecto/);
    await assert.rejects(() => handler('storeProjectFile', { ...input, projectId: 'missing' }), /Proyecto desconocido/);
    await assert.rejects(() => handler('unknown', {}), /desconocida/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('IPC registrations reject foreign senders before dispatch', async () => {
  for (const register of [
    (assertSender: any, service: any, ipc: any) => registerCoordinatedRelease(assertSender, service, () => null, ipc),
    (assertSender: any, service: any, ipc: any) => registerQaEvaluation(assertSender, service, ipc),
    (assertSender: any, service: any, ipc: any) => registerArtifactRegistry(assertSender, service, () => null, ipc),
  ]) {
    let listener: ((event: any, method: string, input: unknown) => Promise<unknown>) | undefined;
    let serviceCalls = 0;
    let senderCalls = 0;
    const ipc = { handle: (_channel: string, callback: typeof listener) => { listener = callback; } };
    const service = { getSnapshot: () => { serviceCalls++; return 'snapshot'; } };
    const assertSender = (event: { sender: string }) => { senderCalls++; if (event.sender !== 'trusted') throw new Error('Untrusted sender'); };
    register(assertSender, service, ipc);
    assert.ok(listener);
    await assert.rejects(() => listener!({ sender: 'foreign' }, 'getSnapshot', undefined), /Untrusted sender/);
    assert.equal(serviceCalls, 0);
    assert.equal(await listener({ sender: 'trusted' }, 'getSnapshot', undefined), 'snapshot');
    assert.equal(serviceCalls, 1);
    assert.equal(senderCalls, 2);
  }
});
