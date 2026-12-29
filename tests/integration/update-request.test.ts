import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { openUpdate, type UpdateNet } from '../../apps/desktop/src/main/update-request.ts';
import { DesktopCheckpointAdmission } from '../../apps/desktop/src/main/quota-checkpoint-admission.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';
import { PreferencesService } from '../../packages/core/src/preferences-service.ts';
import { UPDATE_MANIFEST_URL } from '../../packages/core/src/update-channel.ts';

class FakeRequest extends EventEmitter {
  headers: Record<string, string> = {};
  aborted = false;
  followed = 0;
  sent = false;
  setHeader(name: string, value: string) { this.headers[name] = value; }
  followRedirect() { this.followed++; }
  abort() { this.aborted = true; }
  end() { this.sent = true; }
}

function open(url = UPDATE_MANIFEST_URL, signal = new AbortController().signal) {
  const request = new FakeRequest();
  const asked: Array<Record<string, unknown>> = [];
  const net = { request: (options: Record<string, unknown>) => { asked.push(options); return request; } } as unknown as UpdateNet;
  return { request, asked, answer: openUpdate(net, {} as never, url, signal) };
}

test('Red: pide sin cookies ni identificadores y sigue solo los saltos de GitHub', async () => {
  const { request, asked, answer } = open();
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0]!.redirect, asked[0]!.credentials, asked[0]!.cache], ['manual', 'omit', 'no-store']);
  assert.deepEqual(request.headers, { 'User-Agent': 'ARCONTE' });
  request.emit('redirect', 302, 'GET', 'https://github.com/L10IA/ARCONTE/releases/download/v1.1.0/latest.json');
  request.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/x?sig=1');
  assert.equal(request.followed, 2);
  request.emit('response', Object.assign(Readable.from([Buffer.from('ok')]), { statusCode: 200 }));
  const response = await answer;
  assert.equal(response.status, 200);
  const parts: Uint8Array[] = [];
  for await (const part of response.body) parts.push(part);
  assert.equal(Buffer.concat(parts).toString(), 'ok');
});

test('Red: corta una redirección a otro servidor, un bucle y una dirección inicial ajena', async () => {
  const other = open();
  other.request.emit('redirect', 302, 'GET', 'https://ejemplo.test/ARCONTE-Setup-x64.exe');
  await assert.rejects(other.answer);
  assert.deepEqual([other.request.aborted, other.request.followed], [true, 0]);

  const loop = open();
  for (let i = 0; i < 6; i++) loop.request.emit('redirect', 302, 'GET', UPDATE_MANIFEST_URL);
  await assert.rejects(loop.answer);
  assert.equal(loop.request.followed, 5);

  const foreign = open('https://ejemplo.test/latest.json');
  await assert.rejects(foreign.answer);
  assert.equal(foreign.asked.length, 0);
});

test('Red: cancelar corta la petición y un proxy con contraseña no la pide', async () => {
  const abort = new AbortController();
  const { request, answer } = open(UPDATE_MANIFEST_URL, abort.signal);
  let login: unknown[] = ['sin llamar'];
  request.emit('login', {}, (...args: unknown[]) => { login = args; });
  assert.deepEqual(login, []);
  abort.abort();
  await assert.rejects(answer);
  assert.equal(request.aborted, true);
});

test('Preferencias: buscar versiones empieza sin responder y no altera los demás ajustes', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-pref-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const service = new PreferencesService(root);
  assert.equal(service.get().updateChecks, 'ask');
  const notifications = { enabled: true, task: false, question: true, permission: true, update: true };
  service.update({ notifications, language: 'en' });
  const old = JSON.parse(readFileSync(service.statePath, 'utf8'));
  delete old.updateChecks; // Así lo dejó la 1.0.0.
  writeFileSync(service.statePath, JSON.stringify(old));
  assert.equal(service.get().updateChecks, 'ask');
  assert.deepEqual(service.update({ updateChecks: 'on' }).notifications, notifications);
  assert.equal(service.get().language, 'en');
  assert.equal(service.update({ language: 'es' }).updateChecks, 'on');
  assert.throws(() => service.update({ updateChecks: 'siempre' as 'on' }));
  old.updateChecks = true;
  writeFileSync(service.statePath, JSON.stringify(old));
  assert.equal(service.get().updateChecks, 'ask');
});

test('Pausa de cuota: se puede leer el estado de la actualización, pero no iniciarla', async () => {
  const gate = new DesktopCheckpointAdmission();
  gate.bind(() => true);
  assert.equal(await gate.run(desktopChannels.desktopUpdate, 'get', () => 1), 1);
  await assert.rejects(gate.run(desktopChannels.desktopUpdate, 'update', () => 1));
});
