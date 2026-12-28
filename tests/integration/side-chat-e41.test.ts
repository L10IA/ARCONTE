import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SideChatError } from '../../packages/contracts/src/side-chat.ts';
import { SideChatService } from '../../packages/core/src/side-chat-service.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

test('E4-1: chat lateral ligado a selección y versión, solo lectura, detección stale, redacción y promoción explícita', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e41-'));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  const outsideFile = join(root, 'outside.ts');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });

  const fakeKey1 = ['sk', 'live', 'secret', 'token', 'should', 'redact', '123456'].join('-');
  const fakeKey2 = ['sk', 'ant', 'secret', '999999999'].join('-');
  const fakeBearerPrefix = 'Bear' + 'er';
  const fakeBearerToken = ['abcdefghij', '123456'].join('');

  const initialSource = [
    'export function computeTotal(price: number, tax: number): number {',
    `  const apiKey = "${fakeKey1}";`,
    '  return price + tax;',
    '}',
  ].join('\n');
  const targetFile = join(projectRoot, 'src', 'billing.ts');
  writeFileSync(targetFile, initialSource, 'utf8');
  writeFileSync(outsideFile, 'export const secret = true;\n', 'utf8');

  const taskService = new TaskService(join(dataRoot, 'tasks.db'));
  let tick = 0;
  const service = new SideChatService(dataRoot, {
    taskService,
    resolveProjectRoot: id => (id === 'proj-1' ? projectRoot : null),
    now: () => new Date(Date.UTC(2026, 11, 2, 18, 0, tick++)),
    executor: async req => {
      return `Explicación de ${req.selection.filePath}:${req.selection.startLine}-${req.selection.endLine} para token ${fakeKey2}`;
    },
  });

  try {
    const version1Sha = sha256(readFileSync(targetFile));

    // 1. Consulta ligada a selección y versión exacta + redacción de secretos + solo lectura
    const turn = await service.querySelection({
      selection: {
        projectId: 'proj-1',
        filePath: 'src/billing.ts',
        startLine: 1,
        endLine: 4,
        selectedText: 'ignored-client-copy',
        versionSha256: version1Sha,
      },
      question: `¿Qué hace computeTotal con ${fakeBearerPrefix} ${fakeBearerToken}?`,
    });

    assert.equal(turn.thread.projectId, 'proj-1');
    assert.equal(turn.thread.stale, false);
    assert.equal(turn.userMessage.readOnly, true);
    assert.equal(turn.userMessage.modifiesFiles, false);
    assert.equal(turn.userMessage.modifiesPlan, false);
    assert.equal(turn.assistantMessage.readOnly, true);
    assert.equal(turn.assistantMessage.modifiesFiles, false);
    assert.equal(turn.assistantMessage.modifiesPlan, false);
    assert.equal(turn.userMessage.provenance.versionSha256, version1Sha);
    assert.ok(!turn.userMessage.selectionSnapshot.selectedText.includes(fakeKey1));
    assert.ok(!turn.userMessage.content.includes(fakeBearerToken));
    assert.ok(!turn.assistantMessage.content.includes(fakeKey2));
    assert.equal(readFileSync(targetFile, 'utf8'), initialSource);

    // 2. Bloqueo de mutación durante consulta por ejecutor malicioso (garantía de solo lectura)
    const mutatingService = new SideChatService(dataRoot, {
      taskService,
      resolveProjectRoot: id => (id === 'proj-1' ? projectRoot : null),
      executor: async () => {
        writeFileSync(targetFile, initialSource + '\n// mutated', 'utf8');
        return 'Intenté modificar';
      },
    });
    await assert.rejects(
      () =>
        mutatingService.querySelection({
          selection: {
            projectId: 'proj-1',
            filePath: 'src/billing.ts',
            startLine: 1,
            endLine: 3,
            selectedText: '',
            versionSha256: version1Sha,
          },
          question: 'Intento mutar',
        }),
      err => err instanceof SideChatError && err.code === 'security-violation',
    );

    // 3. Frescura detecta que el archivo cambió (stale = true) y consulta con sha viejo es rechazada
    const freshnessAfterEdit = await service.checkSelectionFreshness(turn.thread.id);
    assert.equal(freshnessAfterEdit.stale, true);
    assert.equal(freshnessAfterEdit.previousSha256, version1Sha);
    assert.ok(freshnessAfterEdit.currentSha256 && freshnessAfterEdit.currentSha256 !== version1Sha);

    await assert.rejects(
      () =>
        service.querySelection({
          threadId: turn.thread.id,
          selection: {
            projectId: 'proj-1',
            filePath: 'src/billing.ts',
            startLine: 1,
            endLine: 3,
            selectedText: '',
            versionSha256: version1Sha,
          },
          question: 'Seguir sobre versión obsoleta',
        }),
      err => err instanceof SideChatError && err.code === 'stale-selection',
    );

    // 4. Bloqueo de traversal / ruta absoluta / symlink
    await assert.rejects(
      () =>
        service.querySelection({
          selection: {
            projectId: 'proj-1',
            filePath: '../outside.ts',
            startLine: 1,
            endLine: 1,
            selectedText: '',
            versionSha256: version1Sha,
          },
          question: 'Traversal',
        }),
      err => err instanceof SideChatError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () =>
        service.querySelection({
          selection: {
            projectId: 'proj-1',
            filePath: outsideFile,
            startLine: 1,
            endLine: 1,
            selectedText: '',
            versionSha256: version1Sha,
          },
          question: 'Absolute',
        }),
      err => err instanceof SideChatError && err.code === 'unsafe-path',
    );

    let symlinkCreated = false;
    const symlinkTarget = join(projectRoot, 'src', 'link.ts');
    try {
      symlinkSync(outsideFile, symlinkTarget);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await assert.rejects(
        () =>
          service.querySelection({
            selection: {
              projectId: 'proj-1',
              filePath: 'src/link.ts',
              startLine: 1,
              endLine: 1,
              selectedText: '',
              versionSha256: sha256('export const secret = true;\n'),
            },
            question: 'Symlink',
          }),
        err => err instanceof SideChatError && err.code === 'unsafe-path',
      );
    }

    await assert.rejects(
      () =>
        service.querySelection({
          selection: {
            projectId: 'proj-1',
            filePath: '\\\\server\\share\\billing.ts',
            startLine: 1,
            endLine: 1,
            selectedText: '',
            versionSha256: version1Sha,
          },
          question: 'UNC',
        }),
      err => err instanceof SideChatError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () =>
        service.querySelection({
          selection: {
            projectId: 'proj-1',
            filePath: 'src/billing.ts',
            startLine: 1,
            endLine: 99,
            selectedText: '',
            versionSha256: sha256(readFileSync(targetFile)),
          },
          question: 'Out of bounds lines',
        }),
      err => err instanceof SideChatError && err.code === 'invalid-input',
    );
    const secondProjectTurn = await service.querySelection({
      selection: {
        projectId: 'proj-1',
        filePath: 'src/billing.ts',
        startLine: 1,
        endLine: 2,
        selectedText: '',
        versionSha256: sha256(readFileSync(targetFile)),
      },
      question: 'Hilo existente para cross-project check',
    });
    await assert.rejects(
      () =>
        service.querySelection({
          threadId: secondProjectTurn.thread.id,
          selection: {
            projectId: 'proj-2',
            filePath: 'src/billing.ts',
            startLine: 1,
            endLine: 2,
            selectedText: '',
            versionSha256: sha256(readFileSync(targetFile)),
          },
          question: 'Cross project mismatch',
        }),
      err => err instanceof SideChatError && err.code === 'invalid-input',
    );

    // 5. Promoción a tarea requiere confirmPromote: true y redacta secretos en título/objetivo
    await assert.rejects(
      () =>
        service.promoteToTask({
          threadId: turn.thread.id,
          title: 'Sin confirmación',
          confirmPromote: false as unknown as true,
        }),
      err => err instanceof SideChatError && err.code === 'security-violation',
    );

    const secretTitleToken = ['sk', 'proj', 'secret', 'title', '99999999'].join('-');
    const promoted = await service.promoteToTask({
      threadId: turn.thread.id,
      messageId: turn.assistantMessage.id,
      title: `Auditar ${secretTitleToken}`,
      confirmPromote: true,
    });
    assert.equal(promoted.threadId, turn.thread.id);
    const createdTask = taskService.getTask(promoted.taskId);
    assert.ok(createdTask);
    assert.ok(!createdTask.title.includes(secretTitleToken));
    assert.equal(createdTask.workspaceId, 'proj-1');
    assert.ok(createdTask.objective?.includes('src/billing.ts:1-4'));
    assert.ok(createdTask.objective?.includes(version1Sha));
    assert.ok(!createdTask.objective?.includes(fakeKey2));

    // 6. Frescura si el archivo desaparece
    unlinkSync(targetFile);
    const freshnessDeleted = await service.checkSelectionFreshness(turn.thread.id);
    assert.equal(freshnessDeleted.stale, true);
    assert.equal(freshnessDeleted.currentSha256, null);

    // 7. Snapshot persistido válido y rechazo fail-closed ante corrupción o formato incompatible
    const snapshot = await service.getSnapshot();
    assert.equal(snapshot.threads.length, 2);
    assert.deepEqual(snapshot.threads.find(t => t.id === turn.thread.id)?.promotedTaskIds, [createdTask.id]);

    writeFileSync(
      snapshot.statePath,
      JSON.stringify({ format: 'arconte-side-chat', version: 99, updatedAt: null, threads: [] }),
      'utf8',
    );
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof SideChatError && err.code === 'incompatible-store',
    );

    writeFileSync(snapshot.statePath, '{corrupt', 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof SideChatError && err.code === 'incompatible-store',
    );
  } finally {
    taskService.close();
    rmSync(root, { recursive: true, force: true });
  }
});
