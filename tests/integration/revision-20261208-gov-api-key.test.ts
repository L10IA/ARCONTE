import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ApiConnectionService, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';

// Llaves ficticias construidas por partes para que los escáneres no las confundan con secretos reales.
const FIRST_KEY = ['nv', 'api-', 'PRUEBA', 'primera', '0123456789abcdef'].join('');
const SECOND_KEY = ['nv', 'api-', 'PRUEBA', 'segunda', 'fedcba9876543210'].join('');

test('revisión 2026-12-08 · cambiar la llave no deja la conexión sin llave si la nueva no se puede guardar', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-apikey-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot);

  const mode = { available: true, failEncrypt: false };
  const cipher: SecretCipher = {
    isAvailable: () => mode.available,
    encrypt: plain => {
      if (mode.failEncrypt) throw new Error('cifrado no disponible en este momento');
      return Buffer.from('c:' + Buffer.from(plain, 'utf8').toString('base64'));
    },
    decrypt: blob => Buffer.from(blob.toString('utf8').slice(2), 'base64').toString('utf8'),
  };
  const service = new ApiConnectionService(dataRoot, { cipher, retryBaseMs: 1 });
  const id = (await service.create({ label: 'Local', preset: 'local', baseUrl: 'http://127.0.0.1:9/v1' })).connections[0]!.id;
  const state = async () => (await service.getSnapshot()).connections[0]!;

  // 1) Llave cifrada guardada; falla el cifrado de la nueva: se conserva la anterior.
  await service.setKey({ id, apiKey: FIRST_KEY });
  const firstSeal = service.seal(id)!.accountKey;
  mode.failEncrypt = true;
  await assert.rejects(service.setKey({ id, apiKey: SECOND_KEY }), /\[api-workers:storage\]/);
  mode.failEncrypt = false;
  assert.equal((await state()).keyStorage, 'encrypted');
  assert.equal(service.seal(id)!.accountKey, firstSeal, 'la llave anterior sigue siendo la vigente');

  // 2) Llave de sesión vigente; el sistema deja de ofrecer cifrado: el rechazo no la retira.
  await service.setKey({ id, apiKey: FIRST_KEY, sessionOnly: true });
  assert.equal((await state()).keyStorage, 'session');
  const sessionSeal = service.seal(id)!.accountKey;
  mode.available = false;
  await assert.rejects(service.setKey({ id, apiKey: SECOND_KEY }), /no ofrece cifrado/);
  assert.equal((await state()).keyStorage, 'session', 'la llave de sesión sigue en uso');
  // La huella depende del secreto del sistema: se compara con el cifrado otra vez disponible.
  mode.available = true;
  assert.equal(service.seal(id)!.accountKey, sessionSeal);

  // 3) Guardado correcto: la nueva sustituye a la anterior y la copia de sesión desaparece.
  await service.setKey({ id, apiKey: SECOND_KEY });
  assert.equal((await state()).keyStorage, 'encrypted');
  assert.notEqual(service.seal(id)!.accountKey, firstSeal);
  const reopened = new ApiConnectionService(dataRoot, { cipher, retryBaseMs: 1 });
  assert.equal(reopened.seal(id)!.accountKey, service.seal(id)!.accountKey, 'la llave nueva es la que queda en disco');

  // 4) Pasar a llave de sesión retira la copia cifrada.
  await service.setKey({ id, apiKey: FIRST_KEY, sessionOnly: true });
  assert.equal((await state()).keyStorage, 'session');
  assert.equal((await new ApiConnectionService(dataRoot, { cipher, retryBaseMs: 1 }).getSnapshot()).connections[0]!.hasKey, false);
});
