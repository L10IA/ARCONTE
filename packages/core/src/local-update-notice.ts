import { createPublicKey, verify } from 'node:crypto';
import { join, parse } from 'node:path';
import type { SignedUpdateManifest } from '../../contracts/src/updater.ts';
import { UPDATE_ARTIFACT } from './update-channel.ts';
import { isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';
import { canonicalizeUpdateManifestPayload, compareSemver } from './verified-updater-service.ts';

export type LocalUpdateNotice =
  | { status: 'available'; version: string; sha256: string; expiresAt: string }
  | { status: 'unconfigured' | 'invalid' | 'not-newer' | 'missing' };

const fields = new Set<keyof SignedUpdateManifest>([
  'version', 'publishedAt', 'expiresAt', 'channel', 'artifactName',
  'artifactSizeBytes', 'artifactSha256', 'releaseNotes', 'signatureBase64',
]);

function decode(bytes: Buffer): SignedUpdateManifest | null {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).length !== fields.size || ![...fields].every(field => Object.hasOwn(value, field))) return null;
  // X-2 es plano. JSON.parse oculta las claves repetidas, incluso con escapes
  // diferentes. Cada campo debe tener un único separador fuera de los textos.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length !== fields.size + 1) return null;
  // Los tipos y límites del contenido se comprueban al canonizarlo con X-2.
  return value as SignedUpdateManifest;
}

const MAX_NOTICE_BYTES = 32 * 1024;

export type UpdateNotice =
  | { status: 'available' | 'not-newer'; manifest: SignedUpdateManifest; key: string }
  | { status: 'unconfigured' | 'invalid' };

function pinnedKeys(pems: readonly string[]) {
  return pems.map(pem => {
    if (!pem.startsWith('-----BEGIN PUBLIC KEY-----') || pem.length > 256) return null;
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519' ||
        key.export({ type: 'spki', format: 'pem' }).trim() !== pem.replaceAll('\r\n', '\n').trim()) return null;
    return { pem, key };
  });
}

/** Comprueba en memoria un aviso recibido. No lee ni escribe nada. */
export function verifyUpdateNotice(bytes: Buffer, options: {
  currentVersion: string;
  pinnedPublicKeys: readonly string[];
}): UpdateNotice {
  if (!options.pinnedPublicKeys.length) return { status: 'unconfigured' };
  try {
    const keys = pinnedKeys(options.pinnedPublicKeys);
    if (bytes.length > MAX_NOTICE_BYTES || keys.includes(null)) return { status: 'invalid' };
    const manifest = decode(bytes);
    if (!manifest || manifest.channel !== 'stable' || manifest.artifactName !== UPDATE_ARTIFACT ||
        typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
        typeof manifest.signatureBase64 !== 'string' || manifest.signatureBase64.length !== 88) {
      return { status: 'invalid' };
    }
    const canonical = Buffer.from(canonicalizeUpdateManifestPayload(manifest));
    const signature = Buffer.from(manifest.signatureBase64, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== manifest.signatureBase64) return { status: 'invalid' };
    const signer = keys.find(item => verify(null, canonical, item!.key, signature));
    if (!signer) return { status: 'invalid' };
    const now = Date.now();
    if (Date.parse(manifest.publishedAt) > now || Date.parse(manifest.expiresAt) <= now) return { status: 'invalid' };
    return {
      status: compareSemver(manifest.version, options.currentVersion) > 0 ? 'available' : 'not-newer',
      manifest, key: signer.pem,
    };
  } catch {
    return { status: 'invalid' };
  }
}

/**
 * Solo para Main, tras consentimiento. Lee el aviso local de 32 KiB como máximo.
 * No crea carpetas. La huella es la declarada por el firmante. Ni abre el instalador
 * ni autoriza su instalación.
 */
export function inspectLocalUpdate(options: {
  dataRoot: string;
  currentVersion: string;
  pinnedPublicKeys: readonly string[];
}): LocalUpdateNotice {
  if (!options.pinnedPublicKeys.length) return { status: 'unconfigured' };
  try {
    const root = options.dataRoot;
    if (!isLocalAbsolutePath(root) || root !== root.trim() ||
        root.slice(parse(root).root.length).split(/[/\\]/).some(part =>
          part === '..' || part === '.' || part.includes(':') || /\.asar$/i.test(part))) return { status: 'invalid' };
    let bytes: Buffer;
    try {
      bytes = readBoundedFileByFd(join('updates', 'latest.json'), MAX_NOTICE_BYTES, { projectRoot: root });
    } catch (error) {
      return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' };
    }
    const notice = verifyUpdateNotice(bytes, options);
    if (notice.status !== 'available') return { status: notice.status };
    const { version, artifactSha256, expiresAt } = notice.manifest;
    return { status: 'available', version, sha256: artifactSha256, expiresAt };
  } catch {
    return { status: 'invalid' };
  }
}
