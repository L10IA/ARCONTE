import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopCheckpointAdmission, desktopCheckpointAdmission, handleDesktopIpc } from '../../apps/desktop/src/main/quota-checkpoint-admission.ts';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

test('El checkpoint espera las escrituras admitidas y bloquea todas las altas durante la pausa', async () => {
  const gate = new DesktopCheckpointAdmission();
  let paused = false;
  gate.bind(() => paused);
  const finish = Promise.withResolvers<void>();
  let written = false;
  const admitted = gate.run(desktopChannels.createTask, 'Primera', async () => {
    await finish.promise;
    written = true;
  });
  paused = true;
  await assert.rejects(gate.run(desktopChannels.createTask, 'Otra', () => assert.fail('admitida')), /pausa/);
  await assert.rejects(gate.run('desconocido', 'run', () => assert.fail()), /pausa/);
  await assert.rejects(gate.run(desktopChannels.inspect, { probeAuth: true }, () => assert.fail()), /pausa/);
  assert.equal(await gate.run(desktopChannels.inspect, undefined, () => 42), 42);
  // Guardar lo que se escribe no inicia trabajo: la pausa no debe hacer que se pierda.
  assert.equal(await gate.run(desktopChannels.drafts, 'save', () => 'guardado'), 'guardado');
  assert.equal(await gate.run(desktopChannels.drafts, 'load', () => 'leído'), 'leído');
  await assert.rejects(gate.waitForIdle(5), /pendientes: 1/);
  finish.resolve();
  await gate.waitForIdle();
  await admitted;
  assert.equal(written, true);
  paused = false;
  assert.equal(await gate.run(desktopChannels.createTask, 'Autorizada', () => 'creada'), 'creada');
});

test('Un error síncrono o asíncrono en un IPC libera su registro de actividad', async () => {
  const gate = new DesktopCheckpointAdmission();
  await assert.rejects(gate.run('a', '', () => { throw new Error('síncrono'); }));
  await assert.rejects(gate.run('b', '', async () => { throw new Error('asíncrono'); }));
  await gate.waitForIdle(5);
});

test('La identidad del remitente se comprueba antes de revelar la pausa o ejecutar un IPC', async t => {
  let callback!: Parameters<IpcMain['handle']>[1];
  const ipc: Pick<IpcMain, 'handle'> = { handle: (_channel, listener) => { callback = listener; } };
  const unknown = {} as IpcMainInvokeEvent, trusted = {} as IpcMainInvokeEvent;
  desktopCheckpointAdmission.bind(() => true);
  t.after(() => desktopCheckpointAdmission.bind(() => false));
  handleDesktopIpc(ipc, desktopChannels.createTask, event => {
    if (event !== trusted) throw new Error('remitente desconocido');
  }, () => assert.fail());
  await assert.rejects(() => callback(unknown, 'crear'), /remitente desconocido/);
  await assert.rejects(Promise.resolve(callback(trusted, 'crear')), /en pausa/);
});
