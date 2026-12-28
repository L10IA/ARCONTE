import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { AcpWorkspaceStore, readAcpWorkspaceSources } from '../../packages/storage/src/acp-workspace-store.ts';

function fixture(t: TestContext) {
  const base = resolve(tmpdir());
  const root = mkdtempSync(join(base, 'arconte-source-snapshot-'));
  assert.equal(dirname(root), base);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function stored(root: string) {
  const createdAt = '2026-11-17T12:00:00.000Z';
  return {
    format: 'arconte-acp-workspace', version: 1,
    projects: [{ id: 'legacy\tproject', name: 'Proyecto existente', root, createdAt,
      requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null }],
    tasks: ['running', 'waiting-permission', 'cancelling'].map((state, index) => ({
      id: `legacy\ntask-${index}`, projectId: 'legacy\tproject', title: `Tarea ${index}`, createdAt,
      state, sessionId: 'existing-session', requestedModel: null, confirmedModel: null, stopReason: null,
      history: [{ id: `message-${index}`, at: createdAt, kind: 'user', text: 'No reenviar esta instrucción', turnId: 'existing-turn' }],
    })),
  };
}

test('source reader leaves missing ACP state absent instead of creating a store', t => {
  const root = fixture(t);
  assert.deepEqual(readAcpWorkspaceSources(root), { projects: [], tasks: [] });
  assert.deepEqual(readdirSync(root), []);
  mkdirSync(join(root, 'acp'));
  assert.deepEqual(readAcpWorkspaceSources(root), { projects: [], tasks: [] });
  assert.deepEqual(readdirSync(join(root, 'acp')), []);
});

test('organization source reads never interrupt live ACP tasks or rewrite history', t => {
  const root = fixture(t);
  mkdirSync(join(root, 'acp'));
  const path = join(root, 'acp', 'workspace-v1.json');
  const value = stored(root);
  const bytes = JSON.stringify(value, null, 2) + '\n';
  writeFileSync(path, bytes);
  const first = readAcpWorkspaceSources(root);
  assert.deepEqual(first.tasks.map(task => task.state), ['running', 'waiting-permission', 'cancelling']);
  assert.deepEqual(first.projects, value.projects);
  assert.deepEqual(first.tasks, value.tasks);
  first.tasks[0]!.history[0]!.text = 'Mutation of returned object only';
  const second = readAcpWorkspaceSources(root);
  assert.equal(second.tasks[0]!.history[0]!.text, 'No reenviar esta instrucción');
  assert.equal(readFileSync(path, 'utf8'), bytes);
  // Real restart still owns recovery; extracting a reader must not remove it.
  const reopened = new AcpWorkspaceStore(root);
  assert.ok(reopened.state.tasks.every(task => task.state === 'interrupted' && task.history.length === 2));
});

test('invalid ACP sources fail without replacing them with an empty snapshot', t => {
  const root = fixture(t);
  mkdirSync(join(root, 'acp'));
  const path = join(root, 'acp', 'workspace-v1.json');
  const value = stored(root);
  value.tasks[0]!.projectId = 'missing-project';
  const invalid = JSON.stringify(value);
  writeFileSync(path, invalid);
  assert.throws(() => readAcpWorkspaceSources(root), /Tarea guardada inválida/);
  assert.equal(readFileSync(path, 'utf8'), invalid);
  writeFileSync(path, '{partial');
  assert.throws(() => readAcpWorkspaceSources(root), SyntaxError);
  assert.equal(readFileSync(path, 'utf8'), '{partial');
});

test('ACP reader rejects a linked source directory without reading or modifying its target', t => {
  const root = fixture(t);
  const outside = fixture(t);
  const bytes = JSON.stringify(stored(outside));
  writeFileSync(join(outside, 'workspace-v1.json'), bytes);
  symlinkSync(outside, join(root, 'acp'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => readAcpWorkspaceSources(root), /enlaces|junctions/);
  assert.equal(readFileSync(join(outside, 'workspace-v1.json'), 'utf8'), bytes);
});

test('full task snapshot includes every historical workspace without normalizing its identifiers', t => {
  const root = fixture(t);
  const service = new TaskService(join(root, 'arconte.sqlite'));
  try {
    const first = service.createTask({ title: 'Local', workspaceId: 'local' });
    const second = service.createTask({ title: 'Historical', workspaceId: 'legacy\nworkspace\tA' });
    const third = service.createTask({ title: 'Other', workspaceId: 'legacy\nworkspace\tB' });
    assert.deepEqual(new Set(service.listAllTasks().map(task => task.id)), new Set([first.id, second.id, third.id]));
    assert.equal(service.listAllTasks().find(task => task.id === second.id)!.workspaceId, 'legacy\nworkspace\tA');
    assert.deepEqual(service.listTasks('legacy\nworkspace\tA').map(task => ({ ...task })), [second]);
    assert.deepEqual(service.listTasks('local').map(task => ({ ...task })), [first]);
  } finally { service.close(); }
});
