import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { UpdateManifestPayload } from '../../packages/contracts/src/updater.ts';
import type { UpdateChoice } from '../../packages/contracts/src/desktop-update.ts';
import { UpdateService, type UpdateServiceOptions } from '../../packages/core/src/update-service.ts';
import { UPDATE_MANIFEST_URL, updateArtifactUrl } from '../../packages/core/src/update-channel.ts';
import { signUpdateManifest } from '../../packages/core/src/verified-updater-service.ts';

const DAY = 86_400_000;
const setup = Buffer.alloc(300_000, 'ARCONTE');

function fixture(t: TestContext, choice: UpdateChoice = 'on') {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-actualiza-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3 }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const sign = (patch: Partial<UpdateManifestPayload> = {}) => Buffer.from(JSON.stringify(signUpdateManifest({
    version: '1.1.0', publishedAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + DAY).toISOString(), artifactName: 'ARCONTE-Setup-x64.exe',
    artifactSha256: createHash('sha256').update(setup).digest('hex'), artifactSizeBytes: setup.length,
    channel: 'stable', releaseNotes: 'ARCONTE 1.1.0', ...patch,
  }, privateKey)));
  const h = {
    dataRoot, sign, choice, asked: [] as string[], steps: [] as string[], busy: [] as string[], clock: Date.now(),
    launched: [] as string[], files: new Map<string, Buffer | (() => AsyncIterable<Uint8Array>)>([
      [UPDATE_MANIFEST_URL, sign()], [updateArtifactUrl('1.1.0'), setup],
    ]),
    download: join(dataRoot, 'updates', 'download'),
    make(patch: Partial<UpdateServiceOptions> = {}) {
      const service = new UpdateService({
        dataRoot, currentVersion: '1.0.1', keys: [publicKey], now: () => new Date(h.clock),
        choice: { get: () => h.choice, set: value => { h.choice = value; } },
        async open(url) {
          h.asked.push(url);
          const file = h.files.get(url);
          if (!file) return { status: 404, body: (async function* () {})() };
          return { status: 200, body: typeof file === 'function' ? file() : (async function* () {
            for (let at = 0; at < file.length; at += 64_000) yield file.subarray(at, at + 64_000);
          })() };
        },
        freeBytes: () => 10 ** 12, busy: () => h.busy,
        backup: async () => { h.steps.push('respaldo'); },
        quit: () => { h.steps.push('cierre'); return true; },
        launch: path => { h.launched.push(path); return true; },
        changed() {}, ...patch,
      });
      t.after(() => service.dispose());
      return service;
    },
  };
  return h;
}

test('Actualizador: sin consentimiento, o con el canal vacío, no hace ninguna petición', async t => {
  for (const choice of ['ask', 'off'] as const) {
    const h = fixture(t, choice);
    const service = h.make();
    service.start();
    await service.tick();
    assert.deepEqual(h.asked, []);
    assert.equal(service.state().choice, choice);
    assert.deepEqual(readdirSync(h.dataRoot), []);
  }
  const h = fixture(t);
  const service = h.make({ keys: [] });
  service.start();
  await service.tick();
  await service.check();
  await service.update();
  assert.deepEqual(h.asked, []);
  assert.equal(service.state().configured, false);
});

test('Actualizador: con permiso mira una vez al día y reintenta antes si falló', async t => {
  const h = fixture(t);
  const service = h.make();
  service.start();
  await service.tick();
  await service.tick();
  assert.equal(h.asked.length, 1);
  assert.equal(service.state().available?.version, '1.1.0');
  const again = h.make();
  again.start();
  await again.tick();
  assert.equal(h.asked.length, 1, 'La fecha se conserva al volver a abrir.');
  assert.equal(again.state().available?.version, '1.1.0');
  h.clock += DAY;
  h.files.delete(UPDATE_MANIFEST_URL);
  await again.tick();
  assert.equal(h.asked.length, 2);
  assert.equal(again.state().lastCheck?.result, 'failed');
  h.clock += 30 * 60_000;
  await again.tick();
  assert.equal(h.asked.length, 2);
  h.clock += 31 * 60_000;
  await again.tick();
  assert.equal(h.asked.length, 3);
});

test('Actualizador: aceptar busca en ese momento y rechazar no', async t => {
  const h = fixture(t, 'ask');
  const service = h.make();
  await service.choose('off');
  assert.deepEqual([h.choice, h.asked.length], ['off', 0]);
  await service.choose('on');
  assert.deepEqual([h.choice, h.asked.length], ['on', 1]);
});

test('Actualizador: solo dice «al día» con un aviso firmado, y no guarda uno que no lo está', async t => {
  const h = fixture(t);
  const service = h.make();
  h.files.set(UPDATE_MANIFEST_URL, h.sign({ version: '1.0.1' }));
  await service.check();
  assert.equal(service.state().lastCheck?.result, 'current');
  const saved = readFileSync(join(h.dataRoot, 'updates', 'latest.json'));
  for (const bytes of [
    Buffer.from('<html>portal del hotel</html>'), Buffer.alloc(33 * 1024, 32),
    Buffer.from(h.sign().toString().replace('1.1.0', '9.9.9')), h.sign({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
  ]) {
    h.files.set(UPDATE_MANIFEST_URL, bytes);
    await service.check();
    assert.equal(service.state().lastCheck?.result, 'failed');
    assert.equal(service.state().available, undefined);
    assert.deepEqual(readFileSync(join(h.dataRoot, 'updates', 'latest.json')), saved);
  }
});

test('Actualizador: descarga, comprueba, respalda, cierra y solo entonces abre el instalador', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  await service.update();
  assert.deepEqual(h.steps, ['respaldo', 'cierre']);
  assert.equal(service.state().phase, 'closing');
  assert.deepEqual(h.launched, []);
  assert.equal(service.launchPending(), 'launched');
  assert.deepEqual(h.launched, [join(h.download, 'ARCONTE-Setup-x64.exe')]);
  assert.deepEqual(readFileSync(h.launched[0]!), setup);
  assert.deepEqual(readdirSync(h.download), ['ARCONTE-Setup-x64.exe']);
});

test('Actualizador: un instalador alterado, corto o largo se borra y no cierra ARCONTE', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  const altered = Buffer.from(setup);
  altered[5] = 0;
  for (const bytes of [altered, setup.subarray(0, 100), Buffer.concat([setup, Buffer.of(1)])]) {
    h.files.set(updateArtifactUrl('1.1.0'), bytes);
    await service.update();
    assert.equal(service.state().problem, 'verification');
    assert.deepEqual([service.state().phase, h.steps.length], ['idle', 0]);
    assert.deepEqual(readdirSync(h.download), []);
  }
});

test('Actualizador: si el archivo cambia después de comprobarlo, no se abre', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  await service.update();
  writeFileSync(join(h.download, 'ARCONTE-Setup-x64.exe'), 'otro programa');
  assert.equal(service.launchPending(), 'failed');
  assert.deepEqual(h.launched, []);
});

test('Actualizador: no abre el instalador si hay otro archivo en su carpeta', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  await service.update();
  writeFileSync(join(h.download, 'version.dll'), 'x');
  assert.equal(service.launchPending(), 'failed');
  assert.deepEqual(h.launched, []);
});

test('Actualizador: con agentes trabajando conserva la descarga y espera a la persona', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  h.busy = ['Codex'];
  await service.update();
  assert.deepEqual([service.state().phase, service.state().busyWith], ['ready', ['Codex']]);
  assert.deepEqual(h.steps, []);
  assert.equal(service.launchPending(), 'none');
  h.busy = [];
  await service.update();
  assert.equal(h.asked.filter(url => url === updateArtifactUrl('1.1.0')).length, 1, 'No vuelve a descargar.');
  assert.deepEqual(h.steps, ['respaldo', 'cierre']);
});

test('Actualizador: el trabajo que empieza durante el respaldo también detiene el cierre', async t => {
  const h = fixture(t);
  const service = h.make({ backup: async () => { h.busy = ['Codex']; } });
  await service.check();
  await service.update();
  assert.equal(service.state().phase, 'ready');
  assert.deepEqual(h.steps, []);
});

test('Actualizador: si la persona vuelve a LIENZO al cerrar, un cierre posterior no abre el instalador', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  await service.update();
  service.disarm();
  assert.equal(service.state().phase, 'ready');
  assert.equal(service.launchPending(), 'none');
  assert.deepEqual(h.launched, []);
});

test('Actualizador: cancelar corta la descarga, borra lo parcial y conserva el aviso', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  h.files.set(updateArtifactUrl('1.1.0'), async function* () {
    yield setup.subarray(0, 1000);
    service.cancel();
    yield setup.subarray(1000, 2000);
  });
  await service.update();
  assert.deepEqual([service.state().phase, service.state().problem], ['idle', undefined]);
  assert.equal(service.state().available?.version, '1.1.0');
  assert.deepEqual(readdirSync(h.download), []);
});

test('Actualizador: distingue corte de red, falta de espacio y respaldo fallido', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  h.files.set(updateArtifactUrl('1.1.0'), async function* () { yield setup.subarray(0, 10); throw new Error('ECONNRESET'); });
  await service.update();
  assert.equal(service.state().problem, 'network');
  assert.deepEqual(readdirSync(h.download), []);

  const full = h.make({ freeBytes: () => 1000 });
  full.start();
  await full.update();
  assert.equal(full.state().problem, 'space');

  h.files.set(updateArtifactUrl('1.1.0'), setup);
  const unsaved = h.make({ backup: async () => { throw new Error('disco'); } });
  unsaved.start();
  await unsaved.update();
  assert.deepEqual([unsaved.state().problem, unsaved.state().phase], ['backup', 'ready']);
  assert.equal(unsaved.launchPending(), 'none');
});

test('Actualizador: una descarga parada termina sin esperar para siempre', async t => {
  const h = fixture(t);
  const service = h.make({ stallMs: 30 });
  await service.check();
  h.files.set(updateArtifactUrl('1.1.0'), async function* () { yield setup.subarray(0, 10); await new Promise(() => {}); });
  await service.update();
  assert.equal(service.state().problem, 'network');
});

test('Actualizador: al volver dice si la versión cambió y limpia la descarga', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  await service.update();
  service.launchPending();

  const same = h.make();
  same.start();
  assert.deepEqual(same.state().outcome, { result: 'incomplete', version: '1.1.0' });
  assert.equal(same.state().available?.version, '1.1.0');

  await same.update();
  same.launchPending();
  const next = h.make({ currentVersion: '1.1.0' });
  next.start();
  assert.deepEqual(next.state().outcome, { result: 'updated', version: '1.1.0' });
  assert.equal(next.state().available, undefined);
  assert.equal(next.version, '1.1.0');
  assert.equal(existsSync(h.download), false);
  next.dismiss();
  const later = h.make({ currentVersion: '1.1.0' });
  later.start();
  assert.equal(later.state().outcome, undefined);
});

test('Actualizador: «Más tarde» oculta el aviso un día, también al volver a abrir', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  assert.equal(service.state().postponed, false);
  service.later();
  const again = h.make();
  again.start();
  assert.equal(again.state().postponed, true);
  h.clock += DAY;
  assert.equal(again.state().postponed, false);
});

test('Actualizador: un estado guardado dañado no impide abrir ni buscar', async t => {
  const h = fixture(t);
  await h.make().check();
  writeFileSync(join(h.dataRoot, 'updates', 'state-v1.json'), '{"lastCheck":{"at":5},"pending":[]');
  const service = h.make();
  service.start();
  assert.equal(service.state().outcome, undefined);
  await service.check();
  assert.equal(service.state().lastCheck?.result, 'available');
});

test('Actualizador: dos pulsaciones hacen una sola descarga', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  await Promise.all([service.update(), service.update(), service.check()]);
  assert.equal(h.asked.filter(url => url === updateArtifactUrl('1.1.0')).length, 1);
  assert.deepEqual(h.steps, ['respaldo', 'cierre']);
});

test('Actualizador: una descarga que quedó sin uso se borra al abrir', async t => {
  const h = fixture(t);
  const service = h.make();
  await service.check();
  h.busy = ['Codex'];
  await service.update();
  assert.equal(existsSync(h.download), true);
  h.make({ currentVersion: '1.1.0' }).start();
  assert.equal(existsSync(h.download), false);
});

test('Actualizador: borra el instalador ya usado cuando deja de estar abierto', async t => {
  const h = fixture(t);
  const service = h.make();
  service.start();
  await service.check();
  await service.update();
  service.launchPending();
  const updated = h.make({ currentVersion: '1.1.0' });
  const path = join(h.download, 'ARCONTE-Setup-x64.exe');
  // La ventana final del instalador es la que abre ARCONTE: su archivo sigue en uso en ese momento.
  const held = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: h.download, stdio: 'ignore' });
  await once(held, 'spawn');
  updated.start();
  assert.equal(updated.state().outcome?.result, 'updated');
  writeFileSync(path, 'usado');
  held.kill();
  await once(held, 'exit');
  h.choice = 'off';
  await updated.tick();
  assert.equal(existsSync(h.download), false);
});

test('Actualizador: si no se puede guardar la respuesta, no busca', t => {
  const h = fixture(t, 'ask');
  const service = h.make({ choice: { get: () => 'ask', set: () => { throw new Error('disco'); } } });
  assert.throws(() => service.choose('on'), /disco/);
  assert.deepEqual(h.asked, []);
});

test('Actualizador: no se cierra si el instalador no se podría abrir después', async t => {
  const h = fixture(t);
  const service = h.make();
  service.start();
  await service.check();
  mkdirSync(join(h.download, 'ajena'), { recursive: true });
  writeFileSync(join(h.download, 'ajena', 'nota.txt'), 'de otra persona');
  await service.update();
  assert.deepEqual(h.steps, []);
  assert.equal(service.state().problem, 'files');
  assert.equal(service.launchPending(), 'none');
  assert.equal(readFileSync(join(h.download, 'ajena', 'nota.txt'), 'utf8'), 'de otra persona');
  // Una carpeta vacía sí se puede retirar.
  rmSync(join(h.download, 'ajena', 'nota.txt'));
  await service.update();
  assert.deepEqual(h.steps, ['respaldo', 'cierre']);
  assert.equal(service.launchPending(), 'launched');
});

test('Actualizador: lo que cambia durante el respaldo también detiene el cierre', async t => {
  const h = fixture(t);
  const service = h.make({ backup: async () => { writeFileSync(join(h.download, 'version.dll'), 'ajena'); } });
  service.start();
  await service.check();
  await service.update();
  assert.deepEqual(h.steps, []);
  assert.equal(service.state().problem, 'verification');
  assert.equal(service.launchPending(), 'none');
});

test('Actualizador: un aviso que caduca antes de pulsar no cierra ARCONTE', async t => {
  const h = fixture(t);
  h.files.set(UPDATE_MANIFEST_URL, h.sign({ expiresAt: new Date(Date.now() + 400).toISOString() }));
  const service = h.make();
  service.start();
  await service.check();
  assert.equal(service.state().available?.version, '1.1.0');
  await new Promise(done => setTimeout(done, 450));
  await service.update();
  assert.deepEqual(h.steps, []);
  assert.equal(service.state().problem, 'verification');
});

test('Actualizador: una carpeta o un estado imposibles no impiden abrir ARCONTE', t => {
  const h = fixture(t);
  const other = mkdtempSync(join(tmpdir(), 'arconte-ajena-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  writeFileSync(join(other, 'suya.txt'), 'x');
  mkdirSync(join(h.dataRoot, 'updates'));
  symlinkSync(other, h.download, 'junction');
  writeFileSync(join(h.dataRoot, 'updates', 'state-v1.json'), JSON.stringify({ pending: { version: '01.1.0' } }));
  const service = h.make();
  assert.doesNotThrow(() => service.start());
  assert.equal(service.state().outcome, undefined);
  assert.deepEqual(readdirSync(other), ['suya.txt']);
  if (existsSync(h.download)) rmdirSync(h.download);
});

test('Actualizador: si el cierre se corta antes de abrir el instalador, lo dice al volver', async t => {
  const h = fixture(t);
  const service = h.make();
  service.start();
  await service.check();
  await service.update();
  const again = h.make();
  again.start();
  assert.deepEqual(again.state().outcome, { result: 'incomplete', version: '1.1.0' });

  const other = fixture(t);
  const cancelled = other.make();
  cancelled.start();
  await cancelled.check();
  await cancelled.update();
  cancelled.disarm();
  const later = other.make();
  later.start();
  assert.equal(later.state().outcome, undefined, 'Quien canceló el cierre no ve un fallo.');
});

test('Actualizador: un aviso firmado más antiguo no sustituye al último visto', async t => {
  const h = fixture(t);
  h.files.set(UPDATE_MANIFEST_URL, h.sign({ version: '1.3.0' }));
  const service = h.make();
  service.start();
  await service.check();
  for (const version of ['1.1.0', '1.0.1']) {
    h.files.set(UPDATE_MANIFEST_URL, h.sign({ version }));
    await service.check();
    assert.equal(service.state().lastCheck?.result, 'failed');
    assert.equal(service.state().available?.version, '1.3.0');
  }
  const again = h.make();
  again.start();
  await again.check();
  assert.equal(again.state().lastCheck?.result, 'failed', 'Se recuerda al volver a abrir.');
});

test('Actualizador: sin conexión conserva la versión que ya había encontrado', async t => {
  const h = fixture(t);
  const service = h.make();
  service.start();
  await service.check();
  h.files.delete(UPDATE_MANIFEST_URL);
  await service.check();
  assert.equal(service.state().lastCheck?.result, 'failed');
  assert.equal(service.state().available?.version, '1.1.0');
});

test('Actualizador: tras actualizar no sigue anunciando esa misma versión', async t => {
  const h = fixture(t);
  const service = h.make();
  service.start();
  await service.check();
  await service.update();
  service.launchPending();
  const updated = h.make({ currentVersion: '1.1.0' });
  updated.start();
  assert.equal(updated.state().outcome?.result, 'updated');
  assert.equal(updated.state().lastCheck, undefined);
});
