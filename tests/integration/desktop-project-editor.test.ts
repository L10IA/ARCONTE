import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectEditorService } from '../../packages/core/src/project-editor-service.ts';
import { acquireLease, openHarnessDatabase, releaseLease } from '../../packages/storage/src/harness-store.ts';
import { createHarnessLeaseChecker, createProjectEditorHandler, registerProjectEditor } from '../../apps/desktop/src/main/governance/project-editor.ts';
import { projectEditorMaxBytes } from '../../packages/contracts/src/project-editor.ts';
import type { ProjectEditorApi, ProjectEditorDocument, ProjectEditorSaveResult, ProjectEditorRestoreResult, ProjectEditorSearchResult, ProjectEditorVersionEntry, ProjectEditorValidationResult, ProjectEditorDiffResult } from '../../packages/contracts/src/project-editor.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-editor-'));
  const project = join(root, 'project'); const data = join(root, 'data');
  mkdirSync(project); mkdirSync(data);
  writeFileSync(join(project, 'note.txt'), 'initial needle\n');
  const resolve = (id: string) => id === 'p' ? project : null;
  const service = new ProjectEditorService(data, { resolveProjectRoot: resolve });
  return { root, project, data, resolve, service, close: () => rmSync(root, { recursive: true, force: true }) };
}
const base = { projectId: 'p', relativePath: 'note.txt' };

test('IPC completo: abrir, validar, diff, guardar, historial, restaurar y buscar; autor sellado', async () => {
  const f = fixture();
  try {
    let listener: ((event: any, method: unknown, input: unknown) => Promise<unknown>) | undefined;
    const ipc = { handle: (_channel: string, callback: typeof listener) => { listener = callback; } };
    registerProjectEditor(() => {}, f.service, f.resolve, undefined, ipc as any);
    assert.ok(listener);
    const call = (method: string, input: unknown) => listener!({}, method, input);
    const doc = await call('openDocument', base) as ProjectEditorDocument;
    assert.equal(doc.content, 'initial needle\n');
    assert.equal((await call('validateContent', { format: 'json', content: '{' }) as ProjectEditorValidationResult).valid, false);
    const diff = await call('diffContent', { before: doc.content, after: 'updated needle\n', relativePath: base.relativePath }) as ProjectEditorDiffResult;
    assert.equal(diff.addedLines, 1); assert.equal(diff.removedLines, 1);
    const saved = await call('saveDocument', { ...base, content: 'updated needle\n', expectedBaseSha256: doc.sha256, author: 'agent', summary: 'edit' }) as ProjectEditorSaveResult;
    assert.equal(saved.version.author, 'user');
    const history = await call('listHistory', base) as ProjectEditorVersionEntry[];
    assert.equal(history.length, 2); assert.equal(history.find(entry => entry.versionId === saved.version.versionId)?.author, 'user');
    const search = await call('searchProject', { projectId: 'p', query: 'updated' }) as ProjectEditorSearchResult;
    assert.equal(search.matches[0]?.relativePath, 'note.txt');
    const restored = await call('restoreVersion', { ...base, versionId: history.find(entry => entry.versionId !== saved.version.versionId)!.versionId, expectedCurrentSha256: saved.document.sha256, author: 'disk' }) as ProjectEditorRestoreResult;
    assert.equal(restored.newVersion.author, 'user'); assert.equal(restored.document.content, doc.content);
    assert.equal((await call('openDocument', base) as ProjectEditorDocument).content, restored.document.content);
    assert.equal((await call('listHistory', base) as ProjectEditorVersionEntry[])[0]?.author, 'user');
  } finally { f.close(); }
});

test('sender y entradas IPC se rechazan antes del servicio o resolución no autorizada', async () => {
  let calls = 0; let resolutions = 0;
  const service = new Proxy({}, { get: () => () => { calls++; throw new Error('service accessed'); } }) as ProjectEditorApi;
  let listener: ((event: any, method: unknown, input: unknown) => Promise<unknown>) | undefined;
  const resolve = (_id: string) => { resolutions++; return null; };
  registerProjectEditor(() => { throw new Error('sender rejected'); }, service, resolve, undefined, { handle: (_channel: string, cb: typeof listener) => { listener = cb; } } as any);
  assert.ok(listener);
  await assert.rejects(() => listener!({}, 'openDocument', base), /sender rejected/);
  assert.equal(calls, 0); assert.equal(resolutions, 0);
  const handler = createProjectEditorHandler(service, resolve);
  await assert.rejects(() => handler('unknown', {}), /desconocida/);
  for (const input of [null, 'bad', 42, [], { projectId: '' }, {}]) await assert.rejects(() => handler('openDocument', input));
  for (const field of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir']) await assert.rejects(() => handler('openDocument', { ...base, [field]: 'secret' }), /IPC prohibido/);
  await assert.rejects(() => handler('openDocument', { ...base, projectId: 'unknown' }), /Proyecto desconocido/);
  await assert.rejects(() => handler('openDocument', base), /Proyecto desconocido/);
  assert.equal(calls, 0);
});

test('rutas sensibles se bloquean en todas las operaciones y no aparecen en búsqueda', async () => {
  const f = fixture();
  try {
    const handler = createProjectEditorHandler(f.service, f.resolve);
    const paths = ['.env', '.env.local', 'certs/dev.pem', 'keys/priv.key', '.npmrc', '.claude/settings.json', '.git/config', ' .env ', 'certs/ dev.PEM ', 'docs/ .CLAUDE /settings.json', 'keys/secret.P12 ', '  .GIT\\config', 'certs\\ dev.PEM '];
    for (const relativePath of paths) {
      for (const method of ['openDocument', 'saveDocument', 'listHistory', 'restoreVersion']) {
        await assert.rejects(() => handler(method, { projectId: 'p', relativePath, content: 'x', expectedBaseSha256: null, versionId: 'v', expectedCurrentSha256: '0'.repeat(64) }), /prohibida/);
      }
      await assert.rejects(() => handler('searchProject', { projectId: 'p', query: 'needle', pathPrefix: relativePath }), /prohibida/);
    }
    mkdirSync(join(f.project, 'certs')); writeFileSync(join(f.project, '.env'), 'needle'); writeFileSync(join(f.project, 'certs', 'dev.pem'), 'needle');
    const result = await handler('searchProject', { projectId: 'p', query: 'needle' }) as ProjectEditorSearchResult;
    assert.ok(result.matches.some(match => match.relativePath === 'note.txt'));
    assert.ok(result.matches.every(match => !/\.env|\.pem/i.test(match.relativePath)));
  } finally { f.close(); }
});

test('leases bloquean guardar y restaurar, y SQLite permite guardar tras liberar', async () => {
  const f = fixture();
  const db = openHarnessDatabase(join(f.data, 'harness-v1.sqlite'));
  try {
    const blocked = createProjectEditorHandler(f.service, f.resolve, () => true);
    for (const method of ['saveDocument', 'restoreVersion']) await assert.rejects(() => blocked(method, base), /lease/);
    const checker = createHarnessLeaseChecker(f.data);
    assert.equal(checker(f.project), false);
    const handler = createProjectEditorHandler(f.service, f.resolve, checker);
    const doc = await handler('openDocument', base) as ProjectEditorDocument;
    const first = await handler('saveDocument', { ...base, content: 'saved before lease\n', expectedBaseSha256: doc.sha256 }) as ProjectEditorSaveResult;
    const history = await handler('listHistory', base) as ProjectEditorVersionEntry[];
    const restoreInput = { ...base, versionId: history.find(entry => entry.versionId !== first.version.versionId)!.versionId, expectedCurrentSha256: first.document.sha256 };
    const now = Date.now();
    const lease = acquireLease(db, { workspaceId: 'ws', projectRoot: f.project, runId: 'run', agentId: 'agent', ttlMs: 60000 }, now, 1);
    assert.equal(checker(f.project), true);
    await assert.rejects(() => handler('saveDocument', { ...base, content: 'blocked', expectedBaseSha256: first.document.sha256 }), /lease/);
    await assert.rejects(() => handler('restoreVersion', restoreInput), /lease/);
    db.prepare('UPDATE workspace_leases SET expiresAt=? WHERE fencingToken=?').run(Date.now() - 1, lease.fencingToken);
    assert.equal(checker(f.project), false);
    const restored = await handler('restoreVersion', restoreInput) as ProjectEditorRestoreResult;
    assert.equal(restored.document.content, doc.content);
    const second = acquireLease(db, { workspaceId: 'ws', projectRoot: f.project, runId: 'run2', agentId: 'agent', ttlMs: 60000 }, Date.now(), 1);
    assert.equal(checker(f.project), true);
    releaseLease(db, second, Date.now());
    assert.equal(checker(f.project), false);
    const input = { ...base, content: 'saved after lease\n', expectedBaseSha256: restored.document.sha256 };
    assert.equal((await handler('saveDocument', input) as ProjectEditorSaveResult).document.content, input.content);
  } finally { db.close(); f.close(); }
});

test('guardados concurrentes serializados detectan SHA obsoleto y errores ocultan rutas absolutas', async () => {
  const f = fixture();
  try {
    const handler = createProjectEditorHandler(f.service, f.resolve);
    const doc = await handler('openDocument', base) as ProjectEditorDocument;
    const results = await Promise.allSettled(['one\n', 'two\n'].map(content => handler('saveDocument', { ...base, content, expectedBaseSha256: doc.sha256 })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = results.find(result => result.status === 'rejected');
    assert.ok(rejected && rejected.status === 'rejected'); assert.match(String(rejected.reason), /cambi|conflict/i);
    assert.equal(readFileSync(join(f.project, 'note.txt'), 'utf8'), 'one\n');
    const throwing = new Proxy({}, { get: () => () => { throw new Error(`failure ${f.project} and C:\\private\\secret.txt /tmp/private`); } }) as ProjectEditorApi;
    const safe = createProjectEditorHandler(throwing, f.resolve);
    await assert.rejects(() => safe('openDocument', base), (error: Error) => {
      assert.ok(!error.message.includes(f.project)); assert.ok(!error.message.includes('C:\\private')); assert.ok(!error.message.includes('/tmp/private')); return true;
    });
  } finally { f.close(); }
});


test('cola por proyecto se recupera tras excepción y limita contenido IPC', async () => {
  let attempts = 0;
  const service = { openDocument: async () => { if (++attempts === 1) throw new Error('first failure'); return 'ok'; } } as unknown as ProjectEditorApi;
  const handler = createProjectEditorHandler(service, () => 'root');
  const [first, second] = await Promise.allSettled([handler('openDocument', base), handler('openDocument', base)]);
  assert.equal(first.status, 'rejected'); assert.equal(second.status, 'fulfilled');
  if (second.status === 'fulfilled') assert.equal(second.value, 'ok');
  const tooLarge = 'x'.repeat(projectEditorMaxBytes + 1);
  await assert.rejects(() => handler('validateContent', { format: 'text', content: tooLarge }), /demasiado grande/i);
  for (const key of ['before', 'after']) await assert.rejects(() => handler('diffContent', { before: '', after: '', [key]: tooLarge }), /demasiado grande/i);
});

test('redacta rutas entrecomilladas con espacios y variantes de separador', async () => {
  const root = ['C:', 'folder with spaces', 'project'].join('\\');
  const win = ['D:', 'private folder', 'secret file.txt'].join('\\');
  const posix = ['', 'private folder', 'secret file.txt'].join('/');
  const service = { openDocument: async () => { throw new Error(`lstat '${win}' and "${posix}" path=/secret/file root=${root.replace(/\\/g, '/')}`); } } as unknown as ProjectEditorApi;
  const handler = createProjectEditorHandler(service, () => root);
  await assert.rejects(() => handler('openDocument', base), (error: Error) => {
    for (const secret of [win, posix, 'private folder', 'secret file.txt', '/secret/file', 'folder with spaces']) assert.ok(!error.message.includes(secret));
    assert.match(error.message, /ruta oculta/); return true;
  });
});
