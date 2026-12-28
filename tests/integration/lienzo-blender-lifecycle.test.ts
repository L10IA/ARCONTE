import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { lstatSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const path = join(tmpdir(), 'muestra.blend');
const accepted = { canceled: false, filePaths: [path] };
const fixture = { choose: () => Promise.resolve(accepted) };
const globals = globalThis as Record<string, unknown>;
globals.lienzoBlenderElectron = {
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showOpenDialog: () => fixture.choose() },
  nativeImage: {},
};
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== 'electron' || !/\/governance\/lienzo-(?:blender|image)\.ts$/.test(context.parentURL ?? '')) {
      return next(name, context);
    }
    const source = 'export const { BrowserWindow, dialog, nativeImage } = globalThis.lienzoBlenderElectron;';
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  },
});
test.after(() => { hooks.deregister(); delete globals.lienzoBlenderElectron; });
const { createLienzoBlenderConnector } = await import('../../apps/desktop/src/main/governance/lienzo-blender.ts');

function setup() {
  let received: AbortSignal | undefined;
  const blender = createLienzoBlenderConnector(projectId => projectId === 'proyecto' ? tmpdir() : null, {
    openScene: path => ({ path, name: 'muestra.blend', identity: lstatSync(import.meta.filename, { bigint: true }) }),
    renderFrame: async (_scene, _frame, signal) => {
      received = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Render cancelado.')), { once: true });
      });
    },
  }, { registerImageVersion: async () => { throw new Error('No debe registrar un render cancelado.'); } });
  const sender = Object.assign(new EventEmitter(), { id: 1 });
  const event = { sender } as unknown as Parameters<typeof blender.openScene>[0];
  return { blender, sender, event, signal: () => received };
}

test('LIENZO Blender cancela y revoca su escena al sustituir el documento del renderer', async () => {
  const { blender, sender, event, signal } = setup();
  const scene = await blender.openScene(event, 'proyecto');
  const ref = { projectId: 'proyecto', sceneId: scene!.id };
  const render = blender.renderFrame(event, { ...ref, frame: 2 });
  const cancelled = assert.rejects(render, /Render cancelado/);
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  sender.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  assert.equal(signal()?.aborted, false);
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(signal()?.aborted, true);
  await cancelled;
  await assert.rejects(blender.renderFrame(event, { ...ref, frame: 2 }), /Vuelve a abrir la escena/);
  assert.equal(sender.eventNames().length, 0);

  assert.ok(await blender.openScene(event, 'proyecto'));
  sender.emit('render-process-gone');
  assert.equal(sender.eventNames().length, 0);
  blender.dispose();
});

test('LIENZO Blender descarta un diálogo nativo cuyo renderer desaparece', async () => {
  const { blender, sender, event } = setup();
  const choice = Promise.withResolvers<typeof accepted>();
  fixture.choose = () => choice.promise;
  try {
    const pending = blender.openScene(event, 'proyecto');
    sender.emit('destroyed');
    choice.resolve(accepted);
    assert.equal(await pending, null);
    assert.equal(sender.eventNames().length, 0);
  } finally {
    fixture.choose = () => Promise.resolve(accepted);
    blender.dispose();
  }
});
