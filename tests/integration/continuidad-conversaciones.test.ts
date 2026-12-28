import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ChatInboxService } from '../../packages/core/src/chat-inbox-service.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { DraftVault } from '../../packages/core/src/draft-vault.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

const cipher = {
  isAvailable: () => true,
  encrypt: (text: string) => Buffer.from(text).reverse(),
  decrypt: (bytes: Buffer) => Buffer.from(bytes).reverse().toString(),
};

test('Una copia de continuidad incluye las conversaciones libres y lo que quedó sin enviar', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-continuidad-chat-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3 }));
  const open = () => new ChatInboxService({ dataRoot, cipher, queue: new WorkQueueService(dataRoot),
    project: () => assert.fail('sin proyecto'), admission: () => () => {}, execute: () => assert.fail('sin envío') });
  const id = crypto.randomUUID();
  await open().importThread(id, null, [{ client: 'codex', text: 'Conversación anterior', output: 'Respuesta anterior' }]);
  const vault = new DraftVault(dataRoot, cipher);
  vault.save([['chat', '"sin enviar"']]);
  vault.flush();

  const backups = new ContinuityBackupService(dataRoot, '1.0.0', { cipher });
  const { manifest } = await backups.createBackup({ label: 'Antes del cambio' });
  const saved = manifest.files.map(file => file.relativePath);
  assert.ok(saved.includes('chat-inbox-v1.json'), 'faltan las conversaciones');
  assert.ok(saved.includes('drafts-v1.json'), 'falta lo que quedó sin enviar');

  const files = ['chat-inbox-v1.json', 'drafts-v1.json'].map(name => join(dataRoot, name));
  const before = files.map(file => readFileSync(file));
  for (const file of files) writeFileSync(file, 'perdido');
  await backups.restoreBackup(manifest.backupId);
  assert.deepEqual(files.map(file => readFileSync(file)), before);
  assert.equal((await open().list())[0]?.turns[0]?.output, 'Respuesta anterior');
  assert.deepEqual(new DraftVault(dataRoot, cipher).load().entries, [['chat', '"sin enviar"']]);
});
