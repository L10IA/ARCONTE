import { createPublicKey, verify } from 'node:crypto';
import { join, parse } from 'node:path';
import type { SignedUpdateManifest } from '../../contracts/src/updater.ts';
import { isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';
import { canonicalizeUpdateManifestPayload, compareSemver } from './verified-updater-service.ts';

// Ancla de distribución de ARCONTE. Nunca se obtiene del manifiesto, el perfil o FORJA.
export const UPDATE_NOTICE_KEY: string | null = null;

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

/**
 * Solo para Main, tras consentimiento. Lee el aviso local de 32 KiB como máximo.
 * No crea las carpetas de preparación de VerifiedUpdaterService. La huella es la
 * declarada por el firmante. Ni abre el instalador ni autoriza su instalación.
 */
export function inspectLocalUpdate(options: {
  dataRoot: string;
  currentVersion: string;
  pinnedPublicKeyPem: string | null;
}): LocalUpdateNotice {
  const pem = options.pinnedPublicKeyPem;
  if (pem == null) return { status: 'unconfigured' };
  try {
    if (!pem.startsWith('-----BEGIN PUBLIC KEY-----') || pem.length > 256) return { status: 'invalid' };
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519' ||
        key.export({ type: 'spki', format: 'pem' }).trim() !== pem.replaceAll('\r\n', '\n').trim()) {
      return { status: 'invalid' };
    }
    const root = options.dataRoot;
    if (!isLocalAbsolutePath(root) || root !== root.trim() ||
        root.slice(parse(root).root.length).split(/[/\\]/).some(part =>
          part === '..' || part === '.' || part.includes(':') || /\.asar$/i.test(part))) return { status: 'invalid' };

    let bytes: Buffer;
    try {
      bytes = readBoundedFileByFd(join('updates', 'latest.json'), 32 * 1024, { projectRoot: root });
    } catch (error) {
      return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' };
    }
    const manifest = decode(bytes);
    if (!manifest || manifest.channel !== 'stable' || manifest.artifactName !== 'ARCONTE-Setup-x64.exe' ||
        typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
        typeof manifest.signatureBase64 !== 'string' || manifest.signatureBase64.length !== 88) {
      return { status: 'invalid' };
    }
    const canonical = canonicalizeUpdateManifestPayload(manifest);
    const signature = Buffer.from(manifest.signatureBase64, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== manifest.signatureBase64 ||
        !verify(null, Buffer.from(canonical), key, signature)) return { status: 'invalid' };
    const now = Date.now();
    if (Date.parse(manifest.publishedAt) > now || Date.parse(manifest.expiresAt) <= now) return { status: 'invalid' };
    if (compareSemver(manifest.version, options.currentVersion) <= 0) return { status: 'not-newer' };
    return {
      status: 'available',
      version: manifest.version,
      sha256: manifest.artifactSha256,
      expiresAt: manifest.expiresAt,
    };
  } catch {
    return { status: 'invalid' };
  }
}
