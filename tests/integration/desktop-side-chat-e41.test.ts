import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SideChatError } from '../../packages/contracts/src/side-chat.ts';
import { SideChatService } from '../../packages/core/src/side-chat-service.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { createSideChatHandler } from '../../apps/desktop/src/main/governance/side-chat-handler.ts';

test('E4-1 Desktop IPC: inspectSelection, querySelection, checkSelectionFreshness y promoteToTask crean tarea real', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-desktop-e41-'));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  writeFileSync(
    join(projectRoot, 'src', 'sample.ts'),
    [
      'export function sum(a: number, b: number): number {',
      `  const tok = "${['sk', 'live', 'desktop', 'redact', '12345678'].join('-')}";`,
      '  void tok;',
      '  return a + b;',
      '}',
    ].join('\n'),
    'utf8',
  );

  const taskService = new TaskService(join(dataRoot, 'tasks.db'));
  const service = new SideChatService(dataRoot, {
    taskService,
    resolveProjectRoot: id => (id === 'proj-ipc' ? projectRoot : null),
  });
  const handle = createSideChatHandler(service);

  try {
    await assert.rejects(() => handle('unknownMethod', {}), /desconocida/i);
    await assert.rejects(
      () => handle('inspectSelection', { projectId: 'proj-ipc', projectRoot: 'C:\\evil', filePath: 'src/sample.ts' }),
      /projectRoot/i,
    );
    await assert.rejects(
      () => handle('inspectSelection', { projectId: 'proj-ipc', filePath: '../escape.ts' }),
      err => err instanceof SideChatError && err.code === 'unsafe-path',
    );

    const inspected = (await handle('inspectSelection', {
      projectId: 'proj-ipc',
      filePath: 'src/sample.ts',
      startLine: 1,
      endLine: 5,
    })) as Awaited<ReturnType<SideChatService['inspectSelection']>>;
    assert.equal(inspected.lineCount, 5);
    assert.equal(inspected.versionSha256.length, 64);
    assert.ok(inspected.selectedText.includes('function sum'));
    assert.ok(!inspected.selectedText.includes('12345678'));

    await assert.rejects(
      () =>
        handle('querySelection', {
          selection: {
            projectId: 'proj-ipc',
            projectRoot: 'C:\\evil',
            filePath: inspected.filePath,
            startLine: inspected.startLine,
            endLine: inspected.endLine,
            selectedText: inspected.selectedText,
            versionSha256: inspected.versionSha256,
          },
          question: 'Injected root',
        }),
      /projectRoot/i,
    );

    const queried = (await handle('querySelection', {
      selection: {
        projectId: 'proj-ipc',
        filePath: inspected.filePath,
        startLine: inspected.startLine,
        endLine: inspected.endLine,
        selectedText: inspected.selectedText,
        versionSha256: inspected.versionSha256,
      },
      question: '¿Es pura esta función?',
    })) as Awaited<ReturnType<SideChatService['querySelection']>>;
    assert.equal(queried.assistantMessage.readOnly, true);
    assert.equal(queried.assistantMessage.modifiesFiles, false);

    const freshness = (await handle('checkSelectionFreshness', {
      threadId: queried.thread.id,
    })) as Awaited<ReturnType<SideChatService['checkSelectionFreshness']>>;
    assert.equal(freshness.stale, false);

    await assert.rejects(
      () =>
        handle('promoteToTask', {
          threadId: queried.thread.id,
          title: 'Sin confirmación',
          confirmPromote: false,
        }),
      err => err instanceof SideChatError && err.code === 'security-violation',
    );

    const promoted = (await handle('promoteToTask', {
      threadId: queried.thread.id,
      title: 'Documentar sum()',
      confirmPromote: true,
    })) as Awaited<ReturnType<SideChatService['promoteToTask']>>;
    const storedTask = taskService.getTask(promoted.taskId);
    assert.ok(storedTask);
    assert.equal(storedTask.title, 'Documentar sum()');
  } finally {
    taskService.close();
    rmSync(root, { recursive: true, force: true });
  }
});
