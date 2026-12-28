import assert from 'node:assert/strict';
import { createPackage } from '@electron/asar';
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { scanSingleArtifactPrivacy, verifyDistPrivacy } from '../../build/verify-dist-privacy.cjs';
import afterAllArtifactBuild, { verifyInstallerRecord } from '../../build/verify-installer-build.cjs';
import { usePrivacyFixture } from './privacy-fixture.ts';

const setup = 'ARCONTE-Setup-x64.exe';
function fixture(t) {
  const list = usePrivacyFixture(t);
  const root = mkdtempSync(join(tmpdir(), 'arconte-artefacto-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, setup);
  writeFileSync(file, 'contenido limpio');
  return { root, file, list };
}

function rejectsPrivately(error) {
  const report = error.message + JSON.stringify(error);
  assert.doesNotMatch(report, /n[eé]bula|muestra\.7|perfil_sintetico|privado-no-mostrar/i);
  assert.match(error.message, /private-identifier|ARCONTE_PRIVACY_IDENTIFIERS/);
  return true;
}

test('sin lista externa no se verifica el paquete, la DLL, el Setup ni un recibo existente', async t => {
  const { root, file, list } = fixture(t);
  writeFileSync(join(root, 'installer-verification.json'), '{}');
  for (const value of [undefined, '', '  ', 'lista.json', list + '-privado-no-mostrar', dirname(list)]) {
    if (value === undefined) delete process.env.ARCONTE_PRIVACY_IDENTIFIERS;
    else process.env.ARCONTE_PRIVACY_IDENTIFIERS = value;
    await assert.rejects(verifyDistPrivacy(root, { identifiersPath: null }), rejectsPrivately);
    assert.throws(() => scanSingleArtifactPrivacy(file, 'ArconteProgress.dll'), rejectsPrivately);
    assert.throws(() => scanSingleArtifactPrivacy(file, setup, { skipGenericEmails: true, identifiersPath: '' }), rejectsPrivately);
    await assert.rejects(verifyInstallerRecord(root, { nativeProgressSha256: 'B'.repeat(64) }), rejectsPrivately);
  }
});

test('rechaza listas vacías, truncadas, excesivas o de otro formato sin exponer sus valores', t => {
  const { list, file } = fixture(t);
  for (const data of ['privado-no-mostrar{', 'null', '{"version":2,"terms":["perfil_sintetico"]}',
    ...[[], [false], ['a b'], ['abc\nxyz'], ['a'.repeat(97)], Array(257).fill('valido')]
      .map(terms => JSON.stringify({ version: 1, terms }))]) {
    writeFileSync(list, data);
    assert.throws(() => scanSingleArtifactPrivacy(file), rejectsPrivately);
  }
});

test('rechaza la lista situada dentro del repositorio, la entrega o un enlace físico', async t => {
  const { root, file, list } = fixture(t);
  const local = join(root, 'privado-no-mostrar.json');
  copyFileSync(list, local);
  for (const candidate of [local, join(import.meta.dirname, '../../package.json')]) {
    process.env.ARCONTE_PRIVACY_IDENTIFIERS = candidate;
    assert.throws(() => scanSingleArtifactPrivacy(file), /fuera del repositorio/);
    await assert.rejects(verifyDistPrivacy(root), /fuera del repositorio/);
  }
  linkSync(list, join(root, 'alias.json'));
  process.env.ARCONTE_PRIVACY_IDENTIFIERS = list;
  assert.throws(() => scanSingleArtifactPrivacy(file), rejectsPrivately);
});

test('mantiene las marcas retiradas y los alias, sin confundir palabras ni formatos con guiones', t => {
  const { file, list } = fixture(t);
  writeFileSync(list, '\uFEFF' + JSON.stringify({ version: 1, terms: ['Néxo', 'modelo local', 'muestra.7+demo'] }));
  writeFileSync(file, 'anexo inconexo modelo-local-bridge muestraX777demo');
  assert.equal(scanSingleArtifactPrivacy(file).identifiersChecked, true);
  for (const text of ['Néxo', 'ne\u0301xo', 'NEXO_Hub', 'nexo-bar', 'NexoBar', 'prefijoNéxoClipboard',
    'nexo hub', 'nexohub', 'modelo local', 'preMuestra.7+demopost']) {
    writeFileSync(file, text);
    assert.throws(() => scanSingleArtifactPrivacy(file, setup, { skipGenericEmails: true }), /private-identifier/);
  }
});

test('la verificación privada cubre ambas alineaciones UTF-16LE en el límite de bloque', t => {
  const { file } = fixture(t);
  for (const offset of [8, 9]) {
    const bytes = Buffer.alloc(4 * 1024 * 1024 + 40);
    bytes.write('NÉBULA_HUB', 4 * 1024 * 1024 - offset, 'utf16le');
    writeFileSync(file, bytes);
    assert.throws(() => scanSingleArtifactPrivacy(file, setup, { skipGenericEmails: true }), error => {
      assert.equal(error.findings[0].encoding, offset === 9 ? 'utf16le-odd' : 'utf16le');
      return rejectsPrivately(error);
    });
  }
});

test('detecta nombres incluso vacíos, bajo ASAR y en la etiqueta del artefacto sin registrarlos', async t => {
  const { root, file } = fixture(t);
  const hidden = join(root, 'perfil_sintetico.txt');
  writeFileSync(hidden, '');
  assert.throws(() => scanSingleArtifactPrivacy(hidden, 'limpio'), rejectsPrivately);
  assert.throws(() => scanSingleArtifactPrivacy(file, 'perfil_sintetico'), rejectsPrivately);
  await assert.rejects(verifyDistPrivacy(root), rejectsPrivately);
  rmSync(hidden);
  const out = join(root, 'resources');
  mkdirSync(out);
  const src = mkdtempSync(join(tmpdir(), 'arconte-src-'));
  t.after(() => rmSync(src, { recursive: true, force: true }));
  writeFileSync(join(src, 'Nébula-Hub.js'), 'contenido limpio');
  await createPackage(src, join(out, 'app.asar'));
  await assert.rejects(verifyDistPrivacy(root), rejectsPrivately);
});

test('ni el aviso de terceros ni el recibo NSIS omiten la comprobación privada', async t => {
  const { root, file } = fixture(t);
  writeFileSync(join(root, 'LICENSE'), 'perfil_sintetico');
  await assert.rejects(verifyDistPrivacy(root), rejectsPrivately);
  writeFileSync(file, 'muestra.7+demo');
  writeFileSync(join(root, 'installer-verification.json'), '{}');
  await assert.rejects(verifyInstallerRecord(root, { nativeProgressSha256: 'B'.repeat(64) }), rejectsPrivately);
});

test('NSIS exige el instalador y rechaza un binario vacío', async t => {
  const { root, file } = fixture(t);
  for (const artifactPaths of [[], [file + '.blockmap']]) {
    await assert.rejects(afterAllArtifactBuild({ artifactPaths, outDir: root }), /Falta el instalador/);
  }
  writeFileSync(file, '');
  assert.throws(() => scanSingleArtifactPrivacy(file, setup, { skipGenericEmails: true }), /vacío/);
});
