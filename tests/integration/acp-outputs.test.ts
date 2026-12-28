import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { listTaskOutputs, resolveTextOutput } from '../../packages/storage/src/acp-outputs.ts';
import type { AcpTask } from '../../packages/contracts/src/acp-workspace.ts';
import { workspaceError } from '../../apps/desktop/src/renderer/acp-feedback.ts';

test('discovers completed edit results and revalidates missing, external and linked paths', t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-ux-outputs-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), resolve(tmpdir()));
    assert.ok(base.includes('arconte-ux-outputs-'));
    rmSync(base, { recursive: true, force: true });
  });
  const root = join(base, 'project'); mkdirSync(root);
  for (const file of ['resumen.md', 'resumen.json', 'data.csv', 'unsafe.exe', 'page.html']) writeFileSync(join(root, file), 'fixture');
  writeFileSync(join(base, 'external.md'), 'outside');
  const linked = join(root, 'linked');
  symlinkSync(base, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const entries = [
    ...['resumen.md', 'resumen.json', 'missing.txt', 'unsafe.exe', 'page.html', '../external.md', 'linked/external.md'].map(path => ({ kind: 'tool', data: { kind: 'edit', status: 'completed', rawInput: { Path: path } } })),
    { kind: 'tool', data: { kind: 'read', status: 'completed', locations: [{ path: join(root, 'data.csv') }] } },
    { kind: 'tool', data: { kind: 'edit', status: 'failed', locations: [{ path: join(root, 'data.csv') }] } },
    { kind: 'tool', data: { kind: 'edit', status: 'completed', locations: [{ path: process.platform === 'win32' ? '/' + join(root, 'resumen.md').replaceAll('\\', '/') : join(root, 'resumen.md') }] } },
  ];
  const task: AcpTask = { id: 'task', projectId: 'project', title: 'Outputs', createdAt: new Date().toISOString(), sessionId: null, state: 'completed', stopReason: 'end_turn', requestedModel: null, confirmedModel: null,
    history: entries.map((entry, index) => ({ ...entry, kind: 'tool', id: `entry-${index}`, at: new Date().toISOString(), turnId: 'turn', text: 'fixture' })) };
  const outputs = listTaskOutputs(root, task);
  assert.deepEqual(outputs.map(file => file.relativePath), ['resumen.md', 'resumen.json']);
  assert.ok(outputs.every(file => file.fileUrl.startsWith('file:///')));
  assert.equal(resolveTextOutput(root, 'resumen.json'), join(root, 'resumen.json'));
  for (const path of ['../external.md', 'linked/external.md', 'unsafe.exe', 'page.html', join(base, 'external.md'), 'resumen.md:stream.txt']) assert.throws(() => resolveTextOutput(root, path));
  unlinkSync(join(root, 'resumen.md'));
  assert.throws(() => resolveTextOutput(root, 'resumen.md'), /ENOENT/);
  assert.deepEqual(listTaskOutputs(root, task).map(file => file.relativePath), ['resumen.json']);
});

test('folder and removed-output errors provide actionable Spanish without exposing IPC in the main message', () => {
  const raw = new Error("Error invoking remote method 'arconte:acp': Error: ENOENT: no such file or directory, lstat 'X:/missing'");
  const folder = workspaceError(raw, 'Guardando proyecto…');
  assert.equal(folder.field, 'folder');
  assert.match(folder.message, /Elige una carpeta existente/);
  assert.doesNotMatch(folder.message, /ENOENT|IPC|lstat/);
  assert.equal(folder.detail, raw.message);
  assert.match(workspaceError(raw, 'Abriendo resultado…').message, /Actualiza la lista/);
  assert.match(workspaceError(new Error('EPERM'), 'Guardando proyecto…').message, /permiso/);
  assert.match(workspaceError(new Error('Transport closed')).message, /Vuelve a intentarlo/);
  assert.equal(workspaceError(new Error('El modelo solicitado no fue confirmado.')).message, 'El modelo solicitado no fue confirmado.');
  assert.match(workspaceError(new Error('Esta carpeta ya pertenece a un proyecto.'), 'Guardando proyecto…').message, /lista de proyectos/);
});
