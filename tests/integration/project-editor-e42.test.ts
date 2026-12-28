import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ProjectEditorError, projectEditorMaxBytes } from '../../packages/contracts/src/project-editor.ts';
import { ProjectEditorService } from '../../packages/core/src/project-editor-service.ts';

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

describe('E4-2 ProjectEditorService', () => {
  const tempRoots: string[] = [];

  function createHarness(
    options: { maxHistoryPerFile?: number; persistState?: (statePath: string, state: unknown) => void } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), 'arconte-e42-'));
    tempRoots.push(root);
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    let tick = 0;
    const service = new ProjectEditorService(dataRoot, {
      resolveProjectRoot: id => (id === 'proj-1' ? projectRoot : null),
      now: () => new Date(Date.UTC(2026, 11, 2, 20, 0, tick++)),
      ...options,
    });
    return { root, dataRoot, projectRoot, service };
  }

  after(() => {
    for (const dir of tempRoots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('opens and saves text, markdown, json, and yaml files with format inference and SHA-256 tracking', async () => {
    const { projectRoot, service } = createHarness();
    writeFileSync(join(projectRoot, 'notes.md'), '# Titulo\n\nTexto inicial\n', 'utf8');
    writeFileSync(join(projectRoot, 'config.json'), '{"name":"arconte","version":1}\n', 'utf8');
    writeFileSync(
      join(projectRoot, 'pipeline.yaml'),
      [
        'name: arconte',
        'note: see "docs" and it\'s ok',
        'flowNull: {implicitNull}',
        'offset: -5',
        'url: https://example.test:8443/path',
        'steps:',
        '  - build',
        '  - test',
        'services:',
        '  - name: api',
        '    port: 8080',
        '  - name: worker',
        '    port: 8081',
        'script: |',
        '  echo "hello"',
        '  exit 0',
        'multi: "line one',
        '  line two"',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(projectRoot, 'readme.txt'), 'linea 1\nlinea 2\n', 'utf8');

    const md = await service.openDocument({ projectId: 'proj-1', relativePath: 'notes.md' });
    assert.equal(md.format, 'markdown');
    assert.equal(md.sha256, sha256('# Titulo\n\nTexto inicial\n'));
    assert.equal(md.lineCount, 3);
    assert.equal(md.validation.valid, true);

    const jsonDoc = await service.openDocument({ projectId: 'proj-1', relativePath: 'config.json' });
    assert.equal(jsonDoc.format, 'json');
    assert.equal(jsonDoc.validation.valid, true);

    const yamlDoc = await service.openDocument({ projectId: 'proj-1', relativePath: 'pipeline.yaml' });
    assert.equal(yamlDoc.format, 'yaml');
    assert.equal(yamlDoc.validation.valid, true, JSON.stringify(yamlDoc.validation.issues));

    const txtDoc = await service.openDocument({ projectId: 'proj-1', relativePath: 'readme.txt' });
    assert.equal(txtDoc.format, 'text');
    assert.equal(txtDoc.lineCount, 2);

    const saved = await service.saveDocument({
      projectId: 'proj-1',
      relativePath: 'config.json',
      content: '{\n  "name": "arconte",\n  "version": 2\n}\n',
      expectedBaseSha256: jsonDoc.sha256,
      author: 'tester',
      summary: 'Bump version to 2',
    });
    assert.equal(saved.validation.valid, true);
    assert.equal(saved.document.historyCount, 2);
    assert.equal(saved.version.previousSha256, jsonDoc.sha256);
    assert.equal(readFileSync(join(projectRoot, 'config.json'), 'utf8'), saved.document.content);
  });

  it('rejects invalid JSON and YAML before modifying disk', async () => {
    const { projectRoot, service } = createHarness();
    const validJson = '{"ok": true}\n';
    const validYaml = 'app: arconte\nport: 3000\n';
    writeFileSync(join(projectRoot, 'settings.json'), validJson, 'utf8');
    writeFileSync(join(projectRoot, 'settings.yaml'), validYaml, 'utf8');

    const jsonDoc = await service.openDocument({ projectId: 'proj-1', relativePath: 'settings.json' });
    await assert.rejects(
      () =>
        service.saveDocument({
          projectId: 'proj-1',
          relativePath: 'settings.json',
          content: '{"ok": true,}',
          expectedBaseSha256: jsonDoc.sha256,
        }),
      err => err instanceof ProjectEditorError && err.code === 'validation-failed' && err.validation?.valid === false,
    );
    assert.equal(readFileSync(join(projectRoot, 'settings.json'), 'utf8'), validJson);

    const yamlDoc = await service.openDocument({ projectId: 'proj-1', relativePath: 'settings.yaml' });
    for (const badYaml of [
      'app: arconte\n\tport: 3000\n',
      'app: arconte\napp: duplicate\n',
      'items: [1, 2\n',
      'items: [a,,b]\n',
      'obj: {,a: 1}\n',
      'obj: {: 1}\n',
      'app: "unclosed\n',
      'app: arconte\n  orphan_line_without_colon\n',
    ]) {
      await assert.rejects(
        () =>
          service.saveDocument({
            projectId: 'proj-1',
            relativePath: 'settings.yaml',
            content: badYaml,
            expectedBaseSha256: yamlDoc.sha256,
          }),
        err => err instanceof ProjectEditorError && err.code === 'validation-failed',
      );
      assert.equal(readFileSync(join(projectRoot, 'settings.yaml'), 'utf8'), validYaml);
    }

    const mdWarning = await service.validateContent({ format: 'markdown', content: '# Hi\n```ts\nconst x = 1;\n' });
    assert.equal(mdWarning.valid, true);
    assert.equal(mdWarning.issues.length, 1);
    assert.equal(mdWarning.issues[0]?.severity, 'warning');
  });

  it('enforces optimistic SHA-256 concurrency and rolls back cleanly when state persistence fails', async () => {
    const { projectRoot, service } = createHarness();
    writeFileSync(join(projectRoot, 'doc.txt'), 'v1\n', 'utf8');
    const opened = await service.openDocument({ projectId: 'proj-1', relativePath: 'doc.txt' });

    await assert.rejects(
      () =>
        service.saveDocument({
          projectId: 'proj-1',
          relativePath: 'doc.txt',
          content: 'overwrite\n',
          expectedBaseSha256: null,
        }),
      err => err instanceof ProjectEditorError && err.code === 'conflict',
    );

    const s1 = await service.saveDocument({
      projectId: 'proj-1',
      relativePath: 'doc.txt',
      content: 'v2\n',
      expectedBaseSha256: opened.sha256,
    });

    writeFileSync(join(projectRoot, 'doc.txt'), 'external-change\n', 'utf8');

    await assert.rejects(
      () =>
        service.saveDocument({
          projectId: 'proj-1',
          relativePath: 'doc.txt',
          content: 'v3\n',
          expectedBaseSha256: s1.document.sha256,
        }),
      err => err instanceof ProjectEditorError && err.code === 'conflict',
    );

    await assert.rejects(
      () =>
        service.restoreVersion({
          projectId: 'proj-1',
          relativePath: 'doc.txt',
          versionId: s1.version.versionId,
          expectedCurrentSha256: s1.document.sha256,
        }),
      err => err instanceof ProjectEditorError && err.code === 'conflict',
    );

    // Rollback on persistState failure restores prior file and leaves zero orphan blobs
    const failing = createHarness({
      persistState: () => {
        throw new Error('simulated disk full');
      },
    });
    writeFileSync(join(failing.projectRoot, 'safe.txt'), 'original\n', 'utf8');
    const baseDoc = await failing.service.openDocument({ projectId: 'proj-1', relativePath: 'safe.txt' });
    await assert.rejects(
      () =>
        failing.service.saveDocument({
          projectId: 'proj-1',
          relativePath: 'safe.txt',
          content: 'mutated\n',
          expectedBaseSha256: baseDoc.sha256,
        }),
      err => err instanceof ProjectEditorError && err.code === 'incompatible-store',
    );
    assert.equal(readFileSync(join(failing.projectRoot, 'safe.txt'), 'utf8'), 'original\n');
    assert.equal(readdirSync(failing.service.snapshotsDir).length, 0);
  });

  it('computes diffs faithfully (CRLF, trailing newline, empty side, huge bounds), restores baseline, and prunes snapshots', async () => {
    const { projectRoot, service } = createHarness({ maxHistoryPerFile: 2 });
    const diff = await service.diffContent({
      before: 'alpha\nbeta\ngamma\n',
      after: 'alpha\nbeta-updated\ngamma\ndelta\n',
      relativePath: 'guide.md',
    });
    assert.equal(diff.addedLines, 2);
    assert.equal(diff.removedLines, 1);
    assert.ok(diff.unifiedDiff.includes('--- a/guide.md'));
    assert.ok(diff.unifiedDiff.includes('+delta'));

    const emptyDiff = await service.diffContent({
      before: '',
      after: 'line1\nline2\n',
      relativePath: 'new.txt',
    });
    assert.equal(emptyDiff.addedLines, 2);
    assert.equal(emptyDiff.removedLines, 0);
    assert.ok(emptyDiff.unifiedDiff.includes('@@ -0,0 +1,2 @@'));

    const crlfDiff = await service.diffContent({
      before: 'line1\nline2\n',
      after: 'line1\r\nline2\r\n',
      relativePath: 'eol.txt',
    });
    assert.equal(crlfDiff.addedLines, 2);
    assert.equal(crlfDiff.removedLines, 2);
    assert.ok(crlfDiff.unifiedDiff.includes('+line1\r'));

    const trailingNewlineDiff = await service.diffContent({
      before: 'line1\n',
      after: 'line1',
      relativePath: 'eof.txt',
    });
    assert.equal(trailingNewlineDiff.addedLines, 1);
    assert.equal(trailingNewlineDiff.removedLines, 1);
    assert.ok(trailingNewlineDiff.unifiedDiff.includes('No newline at end of file'));

    // Earlier change + distant trailing newline change produces 2 hunks with EOL marker
    const multiHunkEol = await service.diffContent({
      before: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n',
      after: 'a-mod\nb\nc\nd\ne\nf\ng\nh\ni\nj',
      relativePath: 'multi-eol.txt',
    });
    assert.equal(multiHunkEol.hunks.length, 2);
    assert.ok(multiHunkEol.unifiedDiff.includes('No newline at end of file'));

    const nearEndEol = await service.diffContent({
      before: 'one\ntwo\nthree\n',
      after: 'one-mod\ntwo\nthree',
      relativePath: 'near-end-eol.txt',
    });
    assert.equal(nearEndEol.addedLines, 2);
    assert.equal(nearEndEol.removedLines, 2);
    assert.ok(nearEndEol.unifiedDiff.includes('No newline at end of file'));

    // Appending lines after a line that previously lacked a trailing newline emits No newline marker
    const appendAfterNoEol = await service.diffContent({
      before: 'line1',
      after: 'line1\nline2\n',
      relativePath: 'append-eol.txt',
    });
    assert.ok(appendAfterNoEol.unifiedDiff.includes('\\ No newline at end of file'));

    // Changes at BOTH ends force >4000 middle lines into O(N) emitBoundedGreedyDiff
    const repeatedBefore = Array.from({ length: 4200 }, (_, i) => (i === 0 ? 'head-a' : i === 4199 ? 'tail-a' : 'same-line')).join('\n') + '\n';
    const repeatedAfter = Array.from({ length: 4200 }, (_, i) => (i === 0 ? 'head-b' : i === 4199 ? 'tail-b' : 'same-line')).join('\n') + '\n';
    const largeDiff = await service.diffContent({ before: repeatedBefore, after: repeatedAfter, relativePath: 'big.txt' });
    assert.equal(largeDiff.addedLines, 2);
    assert.equal(largeDiff.removedLines, 2);
    assert.equal(largeDiff.unchangedLines, 4198);

    await assert.rejects(
      () => service.diffContent({ before: 'a'.repeat(projectEditorMaxBytes * 2 + 1), after: '' }),
      err => err instanceof ProjectEditorError && err.code === 'too-large',
    );

    writeFileSync(join(projectRoot, 'docs.md'), '# Original\n', 'utf8');
    const initial = await service.openDocument({ projectId: 'proj-1', relativePath: 'docs.md' });
    const edit1 = await service.saveDocument({
      projectId: 'proj-1',
      relativePath: 'docs.md',
      content: '# Edit 1\n',
      expectedBaseSha256: initial.sha256,
    });
    const history1 = await service.listHistory({ projectId: 'proj-1', relativePath: 'docs.md' });
    assert.equal(history1.length, 2);
    const baseline = history1[1]!;
    assert.equal(baseline.nextSha256, initial.sha256);

    const restoredBase = await service.restoreVersion({
      projectId: 'proj-1',
      relativePath: 'docs.md',
      versionId: baseline.versionId,
      expectedCurrentSha256: edit1.document.sha256,
    });
    assert.equal(restoredBase.document.content, '# Original\n');

    await service.saveDocument({
      projectId: 'proj-1',
      relativePath: 'docs.md',
      content: '# Edit 3\n',
      expectedBaseSha256: restoredBase.document.sha256,
    });
    const trimmedHistory = await service.listHistory({ projectId: 'proj-1', relativePath: 'docs.md' });
    assert.equal(trimmedHistory.length, 2);
    assert.ok(readdirSync(service.snapshotsDir).length <= 3);

    // Dead-PID stale lock recovery succeeds cleanly
    writeFileSync(service.lockPath, JSON.stringify({ pid: 999999, token: 'dead' }), 'utf8');
    const lockRecovered = await service.saveDocument({
      projectId: 'proj-1',
      relativePath: 'lock-test.txt',
      content: 'recovered\n',
      expectedBaseSha256: null,
    });
    assert.equal(lockRecovered.document.content, 'recovered\n');

    // Un cuerpo incompleto se recupera solo después del plazo.
    writeFileSync(service.lockPath, '{}', 'utf8');
    const expired = new Date(Date.now() - 60_000);
    utimesSync(service.lockPath, expired, expired);
    const malformedRecovered = await service.saveDocument({
      projectId: 'proj-1',
      relativePath: 'recovered-malformed-lock.txt',
      content: 'recovered\n',
      expectedBaseSha256: null,
    });
    assert.equal(malformedRecovered.document.content, 'recovered\n');

    // Abandoned .recovery + stale lock NEVER runs unlocked; must fail with conflict
    writeFileSync(service.lockPath, JSON.stringify({ pid: 999999, token: 'dead' }), 'utf8');
    writeFileSync(`${service.lockPath}.recovery`, 'abandoned', 'utf8');
    await assert.rejects(
      () =>
        service.saveDocument({
          projectId: 'proj-1',
          relativePath: 'blocked-by-recovery.txt',
          content: 'must-not-write\n',
          expectedBaseSha256: null,
        }),
      err => err instanceof ProjectEditorError && err.code === 'conflict',
    );
    rmSync(`${service.lockPath}.recovery`, { force: true });
    rmSync(service.lockPath, { force: true });
  });

  it('searches project files and rejects ReDoS patterns including ungrouped consecutive quantifiers', async () => {
    const { projectRoot, service } = createHarness();
    mkdirSync(join(projectRoot, 'src'), { recursive: true });
    mkdirSync(join(projectRoot, '.git'), { recursive: true });
    mkdirSync(join(projectRoot, 'node_modules/pkg'), { recursive: true });

    writeFileSync(join(projectRoot, 'src/app.ts'), 'const tokenName = "AlphaToken";\nconst second = "alphatoken";\n', 'utf8');
    writeFileSync(join(projectRoot, 'src/spec.md'), '# AlphaToken spec\n', 'utf8');
    writeFileSync(join(projectRoot, '.git/config'), 'AlphaToken should be ignored\n', 'utf8');
    writeFileSync(join(projectRoot, 'node_modules/pkg/index.txt'), 'AlphaToken ignored\n', 'utf8');

    const insensitive = await service.searchProject({ projectId: 'proj-1', query: 'alphatoken' });
    assert.equal(insensitive.matches.length, 3);
    assert.equal(insensitive.matches.some(m => m.relativePath.includes('.git') || m.relativePath.includes('node_modules')), false);

    const sensitive = await service.searchProject({ projectId: 'proj-1', query: 'AlphaToken', caseSensitive: true });
    assert.equal(sensitive.matches.length, 2);

    const mdOnly = await service.searchProject({
      projectId: 'proj-1',
      query: 'Alpha.*spec',
      regex: true,
      formats: ['markdown'],
      pathPrefix: 'src',
    });
    assert.equal(mdOnly.matches.length, 1);
    assert.equal(mdOnly.matches[0]?.relativePath, 'src/spec.md');

    const capped = await service.searchProject({ projectId: 'proj-1', query: 'alphatoken', maxResults: 1 });
    assert.equal(capped.matches.length, 1);
    assert.equal(capped.truncated, true);

    // CRLF file must NOT match literal '\\r' in searchProject
    writeFileSync(join(projectRoot, 'src/crlf.txt'), 'hello\r\nworld\r\n', 'utf8');
    const noFakeSlashR = await service.searchProject({ projectId: 'proj-1', query: '\\r' });
    assert.equal(noFakeSlashR.matches.length, 0);

    for (const unsafePattern of ['(a+)+', '(a|aa)+', '(.*a){3}', '(a)\\1', 'a+a+a+a+b', 'a?a?a?a?a?b']) {
      await assert.rejects(
        () => service.searchProject({ projectId: 'proj-1', query: unsafePattern, regex: true }),
        err => err instanceof ProjectEditorError && err.code === 'invalid-input',
      );
    }
  });

  it('rejects incompatible store schemas (including invalid numeric fields), traversal, binary NUL, oversized, and symlinks', async () => {
    const { root, projectRoot, service } = createHarness();
    const outside = join(root, 'secret.txt');
    writeFileSync(outside, 'top-secret', 'utf8');
    writeFileSync(join(projectRoot, 'binary.txt'), Buffer.from([0x61, 0x00, 0x62]));

    for (const badPath of ['../secret.txt', 'C:\\Windows\\win.ini', '/etc/passwd', '.git/config', 'node_modules/a.txt']) {
      await assert.rejects(
        () => service.openDocument({ projectId: 'proj-1', relativePath: badPath }),
        err => err instanceof ProjectEditorError && err.code === 'unsafe-path',
      );
    }

    await assert.rejects(
      () => service.openDocument({ projectId: 'missing-proj', relativePath: 'notes.md' }),
      err => err instanceof ProjectEditorError && err.code === 'not-found',
    );

    await assert.rejects(
      () => service.openDocument({ projectId: 'proj-1', relativePath: 'binary.txt' }),
      err => err instanceof ProjectEditorError && err.code === 'invalid-input',
    );

    await assert.rejects(
      () =>
        service.saveDocument({
          projectId: 'proj-1',
          relativePath: 'huge.txt',
          content: 'x'.repeat(projectEditorMaxBytes + 1),
          expectedBaseSha256: null,
        }),
      err => err instanceof ProjectEditorError && err.code === 'too-large',
    );

    const linkPath = join(projectRoot, 'linked.txt');
    let linkCreated = false;
    try {
      symlinkSync(outside, linkPath);
      linkCreated = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
    }
    if (linkCreated) {
      await assert.rejects(
        () => service.openDocument({ projectId: 'proj-1', relativePath: 'linked.txt' }),
        err => err instanceof ProjectEditorError && err.code === 'unsafe-path',
      );
    }

    const validSha = sha256('x');
    const badEntry = {
      versionId: 'pever-1',
      projectId: 'proj-1',
      relativePath: 'notes.md',
      format: 'markdown',
      previousSha256: null,
      nextSha256: validSha,
      savedAt: '2026-12-02T20:00:00.000Z',
      author: 'user',
      summary: 'bad',
      byteSize: 'not-a-number',
      addedLines: 1,
      removedLines: 0,
      previousBlobRelPath: null,
      nextBlobRelPath: `${validSha}.txt`,
    };
    writeFileSync(
      service.statePath,
      JSON.stringify({ format: 'arconte-project-editor', version: 1, updatedAt: null, entries: [badEntry] }),
      'utf8',
    );
    await assert.rejects(
      () => service.listHistory({ projectId: 'proj-1', relativePath: 'notes.md' }),
      err => err instanceof ProjectEditorError && err.code === 'incompatible-store',
    );
  });
});
