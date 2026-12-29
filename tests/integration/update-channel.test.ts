import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import test from 'node:test';
import {
  isUpdateAddress, UPDATE_MANIFEST_URL, UPDATE_NOTICE_KEYS, updateArtifactUrl, updateNotesUrl,
} from '../../packages/core/src/update-channel.ts';

test('Canal: las direcciones propias y los dos saltos reales de GitHub se admiten', () => {
  for (const url of [
    UPDATE_MANIFEST_URL, updateArtifactUrl('1.1.0'), updateNotesUrl('1.1.0'),
    'https://release-assets.githubusercontent.com/github-production-release-asset/1/a?sig=x',
  ]) assert.equal(isUpdateAddress(url), true, url);
  assert.equal(updateArtifactUrl('1.1.0'), 'https://github.com/L10IA/ARCONTE/releases/download/v1.1.0/ARCONTE-Setup-x64.exe');
});

test('Canal: rechaza otro repositorio, otro servidor, http, puerto y credenciales', () => {
  for (const url of [
    'https://github.com/otro/ARCONTE/releases/latest/download/latest.json',
    'https://github.com/L10IA/ARCONTE-otro/releases', 'https://github.com/L10IA/ARCONTE/../../otro/x',
    'https://github.com.ejemplo.test/L10IA/ARCONTE/x', 'https://raw.githubusercontent.com/L10IA/ARCONTE/x',
    'http://github.com/L10IA/ARCONTE/x', 'https://github.com:8443/L10IA/ARCONTE/x',
    'https://a:b@github.com/L10IA/ARCONTE/x', 'file:///C:/x', '',
  ]) assert.equal(isUpdateAddress(url), false, url);
});

test('Canal: una versión con forma extraña no llega a una dirección', () => {
  for (const version of ['1.1', '1.1.0-rc.1', '../1.1.0', '1.1.0/..', '']) {
    assert.throws(() => updateArtifactUrl(version));
    assert.throws(() => updateNotesUrl(version));
  }
});

test('La aplicación publicada fija dos claves Ed25519 distintas, solo públicas', () => {
  assert.equal(new Set(UPDATE_NOTICE_KEYS).size, 2);
  for (const pem of UPDATE_NOTICE_KEYS) {
    const key = createPublicKey(pem);
    assert.equal(key.asymmetricKeyType, 'ed25519');
    assert.equal(key.export({ type: 'spki', format: 'pem' }), pem);
    assert.ok(pem.startsWith('-----BEGIN PUBLIC KEY-----\n'));
  }
});
