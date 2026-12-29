// Firma el aviso de una versión ya calificada. Lo ejecuta la persona que tiene la clave:
//   node build/sign-update.mjs <carpeta de la candidata> <archivo de la clave>
// Lee el recibo de verificación, escribe latest.json junto al instalador y no publica nada.
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyUpdateNotice } from '../packages/core/src/local-update-notice.ts';
import { UPDATE_ARTIFACT, UPDATE_NOTICE_KEYS } from '../packages/core/src/update-channel.ts';
import { signUpdateManifest } from '../packages/core/src/verified-updater-service.ts';
import { askPhrase } from './update-keys.mjs';

const DAYS = 365;

export function createNotice({ folder, keyFile, passphrase, pins, now = new Date() }) {
  const receipt = JSON.parse(readFileSync(join(folder, 'installer-verification.json'), 'utf8'));
  const bytes = readFileSync(join(folder, UPDATE_ARTIFACT));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (receipt.installer !== UPDATE_ARTIFACT || String(receipt.sha256).toLowerCase() !== sha256) {
    throw new Error('La huella del instalador no coincide con su recibo de verificación.');
  }
  let key;
  try { key = createPrivateKey({ key: readFileSync(keyFile), passphrase }); }
  catch { throw new Error('No se pudo abrir la clave. Revisa el archivo y la frase.'); }
  if (!pins.includes(createPublicKey(key).export({ type: 'spki', format: 'pem' }))) {
    throw new Error('Esta clave no está entre las claves que acepta ARCONTE.');
  }
  const notice = signUpdateManifest({
    version: receipt.version,
    publishedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + DAYS * 86_400_000).toISOString(),
    artifactName: UPDATE_ARTIFACT,
    artifactSha256: sha256,
    artifactSizeBytes: bytes.length,
    channel: 'stable',
    releaseNotes: 'ARCONTE ' + receipt.version,
  }, key.export({ type: 'pkcs8', format: 'pem' }));
  const check = verifyUpdateNotice(Buffer.from(JSON.stringify(notice)), { currentVersion: '0.0.0', pinnedPublicKeys: pins });
  if (check.status !== 'available') throw new Error('ARCONTE no aceptaría este aviso. No se escribió nada.');
  return notice;
}

export function writeNotice(folder, notice) {
  const path = join(folder, 'latest.json');
  writeFileSync(path, JSON.stringify(notice, null, 2) + '\n');
  return path;
}

async function main() {
  const [folder, keyFile] = process.argv.slice(2);
  if (!folder || !keyFile) throw new Error('Uso: node build/sign-update.mjs <carpeta de la candidata> <archivo de la clave>');
  const passphrase = await askPhrase('Frase de la clave: ');
  const notice = createNotice({ folder: resolve(folder), keyFile: resolve(keyFile), passphrase, pins: UPDATE_NOTICE_KEYS });
  const path = writeNotice(resolve(folder), notice);
  console.log(`Aviso firmado para ARCONTE ${notice.version}: ${path}`);
  console.log(`SHA-256 del instalador: ${notice.artifactSha256}. Caduca el ${notice.expiresAt.slice(0, 10)}.`);
}

if (import.meta.main) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
