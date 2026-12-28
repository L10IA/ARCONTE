import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as forge from '../../packages/core/src/forge-virtualbox.ts';

const vmId = '11111111-0000-0000-0000-000000000000';
const snapshotId = '22222222-0000-0000-0000-000000000000';
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-vm-guards-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function testClone(root, overrides = {}, extraLine = '') {
  const dir = join(root, 'clone');
  mkdirSync(dir, { recursive: true });
  const config = join(dir, 'clone.vbox'), disk = join(dir, 'base.vdi');
  writeFileSync(config, 'fixture'); writeFileSync(disk, 'fixture');
  const info = {
    UUID: vmId, CurrentSnapshotUUID: snapshotId, CfgFile: config, VMState: 'poweroff', memory: '2048',
    storagecontrollername0: 'SATA', 'SATA-0-0': disk,
    clipboard: 'disabled', clipboard_file_transfers: 'off', draganddrop: 'disabled', audio: 'none',
    ...Object.fromEntries(['usb', 'ehci', 'xhci', 'vrde', 'audio_in', 'audio_out', 'teleporterenabled', 'autostart-enabled',
      'recording_enabled', 'recording_started', 'uart1', 'uart2', 'uart3', 'uart4', 'lpt1', 'lpt2'].map(name => [name, 'off'])),
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => ['nic' + (i + 1), 'none'])),
    ...overrides,
  };
  // No se construye ni invoca ningún ejecutable del sistema. Las guardas reales leen esta salida.
  const backend = Object.create(forge.ForgeVirtualBoxBackend.prototype);
  backend.config = { vmId, snapshotId };
  const calls = [];
  backend.command = async args => {
    calls.push(args[0]);
    if (args[0] === 'showvminfo') return Object.entries(info).map(([k, v]) => k + '=' + JSON.stringify(v)).join('\n') + extraLine;
    if (args[0] === 'showmediuminfo') return 'Storage format: VDI\nParent UUID: base';
    if (args[0] === 'list' || args[0] === 'snapshot') return '';
    if (args[0] === 'startvm') { info.VMState = 'running'; throw new Error('arranque sintético interrumpido'); }
    throw new Error('operación simulada fallida: ' + args[0]);
  };
  backend.waitForRam = async () => [{ elapsedMs: 45_000, freeBytes: 8 * 1024 ** 3 }];
  const run = () => backend.execute({ script: 'Write-Output ok', inputBase64: null, resources: [] }, new AbortController().signal);
  return { run, calls, lock: join(dir, '.arconte-forge.lock') };
}

test('las guardas de VirtualBox rechazan configuraciones sin aislamiento antes del primer cambio', async t => {
  const root = workspace(t);
  for (const [name, properties, extra] of [
    ['NIC', { nic2: 'nat' }], ['carpeta compartida', { SharedFolderNameMachineMapping1: 'datos' }],
    ['medio óptico', { 'SATA-1-0': join(root, 'cd.iso') }], ['instantánea', { CurrentSnapshotUUID: vmId }],
    ['disco fuera del clon', { 'SATA-0-0': join(root, 'externo.vdi') }], ['clave duplicada', {}, '\nnic1="none"'],
  ]) {
    const { run, calls } = testClone(root, properties, extra);
    await assert.rejects(run(), /\[forge:isolation\]/, name);
    assert.deepEqual(calls, ['showvminfo'], name);
  }
});

test('un fallo al limpiar mantiene el bloqueo y el rechazo posterior oculta su ruta', async t => {
  const root = workspace(t);
  const ram = t.mock.method(os, 'freemem', () => 8 * 1024 ** 3);
  syncBuiltinESMExports();
  t.after(() => { ram.mock.restore(); syncBuiltinESMExports(); });
  const first = testClone(root);
  await assert.rejects(first.run(), /\[forge:cleanup\]/);
  assert.ok(first.calls.includes('controlvm'));
  assert.ok(existsSync(first.lock));
  const second = testClone(root);
  await assert.rejects(second.run(), error => /^\[forge:lock\]/.test(error.message) && !error.message.includes(root));
  assert.ok(existsSync(first.lock));
  assert.deepEqual(second.calls, ['showvminfo', 'showmediuminfo']);
});

test('la limpieza de inicio elimina solo trabajos abandonados con la estructura esperada', t => {
  const root = workspace(t), state = join(root, 'forge');
  mkdirSync(state);
  const outside = join(root, 'datos');
  mkdirSync(outside);
  const kept = join(outside, 'module.ps1');
  writeFileSync(kept, 'conservar');
  const previous = join(state, 'vm-job-aBc123'), odd = join(state, 'vm-job-XYZ789');
  mkdirSync(previous); mkdirSync(odd);
  const active = join(state, 'vm-job-' + process.pid + '-ABC234');
  mkdirSync(active);
  writeFileSync(join(active, 'payload.json'), '{}');
  writeFileSync(join(previous, 'module.ps1'), 'synthetic');
  writeFileSync(join(previous, 'payload.json'), '{}');
  writeFileSync(join(odd, 'datos.txt'), 'propiedad del usuario');
  symlinkSync(outside, join(state, 'vm-job-ABC456'), process.platform === 'win32' ? 'junction' : 'dir');
  forge.cleanupForgeTemporaryJobs(root);
  assert.ok(!existsSync(previous));
  assert.ok(existsSync(join(odd, 'datos.txt')));
  assert.ok(existsSync(join(active, 'payload.json')));
  assert.equal(readFileSync(kept, 'utf8'), 'conservar');
  assert.ok(existsSync(join(state, 'vm-job-ABC456')));
});

test('assertCold y guestDirectory acotan sus timeouts al tiempo restante del presupuesto', async t => {
  const root = workspace(t);
  const dir = join(root, 'clone');
  mkdirSync(dir, { recursive: true });
  const config = join(dir, 'clone.vbox');
  const childDisk = join(dir, 'diff.vdi');
  const baseDisk = join(dir, 'base.vdi');
  writeFileSync(config, 'fixture');
  writeFileSync(childDisk, 'fixture');
  writeFileSync(baseDisk, 'fixture');
  const baseUuid = '33333333-0000-0000-0000-000000000000';
  const info = {
    UUID: vmId, CurrentSnapshotUUID: snapshotId, CfgFile: config, VMState: 'poweroff', memory: '2048',
    storagecontrollername0: 'SATA', 'SATA-0-0': childDisk, GuestAdditionsRunLevel: '2',
    clipboard: 'disabled', clipboard_file_transfers: 'off', draganddrop: 'disabled', audio: 'none',
    ...Object.fromEntries(['usb', 'ehci', 'xhci', 'vrde', 'audio_in', 'audio_out', 'teleporterenabled', 'autostart-enabled',
      'recording_enabled', 'recording_started', 'uart1', 'uart2', 'uart3', 'uart4', 'lpt1', 'lpt2'].map(name => [name, 'off'])),
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => ['nic' + (i + 1), 'none'])),
  };

  let fakeNow = 0;
  const nowMock = t.mock.method(performance, 'now', () => fakeNow);
  t.after(() => nowMock.mock.restore());

  const backend = Object.create(forge.ForgeVirtualBoxBackend.prototype);
  backend.config = { vmId, snapshotId, username: 'lab', passwordFile: config };
  backend.guestAccess = ['--username', 'lab', '--passwordfile', config];

  const coldTimeouts = [];
  backend.command = async (args, timeout) => {
    coldTimeouts.push([args[0], timeout]);
    if (args[0] === 'showvminfo') {
      fakeNow += 12_000;
      return Object.entries(info).map(([k, v]) => k + '=' + JSON.stringify(v)).join('\n');
    }
    if (args[0] === 'showmediuminfo' && args[2] === childDisk) {
      fakeNow += 12_000;
      return `Storage format: VDI\nParent UUID: ${baseUuid}`;
    }
    if (args[0] === 'showmediuminfo' && args[2] === baseUuid) {
      fakeNow += 6_000;
      return `Location: ${baseDisk}`;
    }
    return 'Storage format: VDI\nParent UUID: base';
  };
  await assert.rejects(backend.assertCold(), /Se agotó el tiempo al verificar el clon/);
  assert.deepEqual(coldTimeouts, [
    ['showvminfo', forge.FORGE_VM_INSPECT_TIMEOUT_MS],
    ['showmediuminfo', forge.FORGE_VM_MEDIUM_INFO_TIMEOUT_MS],
    ['showmediuminfo', 6_000],
  ]);

  fakeNow = 0;
  const guestCalls = [];
  backend.command = async (args, timeout) => {
    guestCalls.push([args[0], args[2] ?? '', timeout]);
    if (args[0] === 'showvminfo') {
      fakeNow += forge.FORGE_VM_GUEST_DIRECTORY_TIMEOUT_MS - forge.FORGE_VM_GUEST_TIMEOUT_MARGIN_MS;
      return Object.entries(info).map(([k, v]) => k + '=' + JSON.stringify(v)).join('\n');
    }
    return '';
  };
  await assert.rejects(backend.guestDirectory(new AbortController().signal), /\[forge:guest\]/);
  assert.deepEqual(guestCalls, [['showvminfo', '--machinereadable', forge.FORGE_VM_INSPECT_TIMEOUT_MS]]);

  // Caso intermedio: tiempo restante entre 501 ms y 34_999 ms -> guest() recibe el timeout recortado.
  fakeNow = 0;
  const trimmedCalls = [];
  backend.command = async (args, timeout) => {
    trimmedCalls.push([args[0], args[2] ?? '', timeout, args.includes('--timeout') ? args[args.indexOf('--timeout') + 1] : null]);
    if (args[0] === 'showvminfo') {
      fakeNow += forge.FORGE_VM_GUEST_DIRECTORY_TIMEOUT_MS - 12_000;
      return Object.entries(info).map(([k, v]) => k + '=' + JSON.stringify(v)).join('\n');
    }
    if (args[0] === 'guestcontrol' && args[2] === 'run') {
      fakeNow += 12_000;
      return '';
    }
    return '';
  };
  await assert.rejects(backend.guestDirectory(new AbortController().signal), /\[forge:guest\]/);
  assert.deepEqual(trimmedCalls, [
    ['showvminfo', '--machinereadable', forge.FORGE_VM_INSPECT_TIMEOUT_MS, null],
    ['guestcontrol', 'run', 12_000, String(12_000 - forge.FORGE_VM_GUEST_TIMEOUT_MARGIN_MS)],
  ]);

  // restoreAfterShutdown acota el total de reintentos a FORGE_VM_RESTORE_AFTER_SHUTDOWN_TIMEOUT_MS.
  fakeNow = 0;
  const restoreCalls = [];
  backend.command = async (args, timeout) => {
    restoreCalls.push([args[0], timeout]);
    if (args[0] === 'snapshot') {
      fakeNow += 55_000;
      throw new Error('session locked');
    }
    if (args[0] === 'showvminfo') {
      fakeNow += 5_000;
      return Object.entries(info).map(([k, v]) => k + '=' + JSON.stringify(v)).join('\n');
    }
    return '';
  };
  await assert.rejects(backend.restoreAfterShutdown(), /session locked|Se agotó el tiempo al restaurar/);
  assert.deepEqual(restoreCalls, [
    ['snapshot', forge.FORGE_VM_SNAPSHOT_RESTORE_TIMEOUT_MS],
    ['showvminfo', forge.FORGE_VM_INSPECT_TIMEOUT_MS],
    ['snapshot', forge.FORGE_VM_SNAPSHOT_RESTORE_TIMEOUT_MS],
    ['showvminfo', 5_000],
  ]);
});
