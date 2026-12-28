import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('Borradores · Main solo atiende a la ventana, valida lo que recibe y conserva lo escrito', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-borradores-main-'));
  const handlers = new Map();
  globalThis.draftFixture = { handle: (channel, listener) => handlers.set(channel, listener) };
  const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id !== 'electron') return next(id, ctx);
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(
      `export const ipcMain = { handle: (...args) => globalThis.draftFixture.handle(...args) };
       export const safeStorage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).reverse(),
         decryptString: bytes => Buffer.from(bytes).reverse().toString() };`) };
  } });
  t.after(() => {
    hooks.deregister();
    delete globalThis.draftFixture;
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3 });
  });
  const { registerDrafts } = await import('../../apps/desktop/src/main/governance/drafts.ts');
  const { desktopChannels } = await import('../../apps/desktop/src/desktop-api.ts');
  const own = {};
  const vault = registerDrafts(dataRoot, event => assert.equal(event, own, 'remitente ajeno'));
  assert.deepEqual([...handlers.keys()], [desktopChannels.drafts]);
  const invoke = (...args) => handlers.get(desktopChannels.drafts)(own, ...args);

  await assert.rejects(handlers.get(desktopChannels.drafts)({}, 'load'), /remitente ajeno/);
  assert.deepEqual(await invoke('load'), { entries: [], kept: true });
  assert.deepEqual(await invoke('save', [['chat', '"hola"']]), { kept: true });
  for (const args of [['load', 1], ['save'], ['save', [['chat', { path: dataRoot }]]], ['save', [], 1], ['flush'], ['read', 'chat'], []]) {
    await assert.rejects(invoke(...args), /Borradores|borrador/);
  }
  assert.equal(vault.flush(), true);
  const again = registerDrafts(dataRoot, () => {});
  assert.deepEqual(again.load().entries, [['chat', '"hola"']]);
});
