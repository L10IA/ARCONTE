import { createHash, createPublicKey } from 'node:crypto';
import type { TrustedPublicKeyMap } from '../../../../packages/contracts/src/forge-verifier.ts';

interface ForgePublicSigner {
  keyId: string;
  spkiBase64: string;
  sha256: string;
}

// Only the public SPKI confirmed by the custodian is embedded in this build.
// Rotation requires release review. Never load trust from a project,
// renderer, environment variable or writable Desktop profile.
const approvedSigners: readonly ForgePublicSigner[] = [{
  keyId: 'forja-f92f1c1be171ba85',
  spkiBase64: 'MCowBQYDK2VwAyEAq5TLO6r2rLp8/E69NWyNYtj0Jd9grAEFpa18eZG1v4E=',
  sha256: 'f92f1c1be171ba851adc2e645652f9d513c789b4cb302ab2609a5ab87b25b673',
}];

export function buildForgeTrust(signers: readonly ForgePublicSigner[]): TrustedPublicKeyMap {
  const keys: Record<string, string> = Object.create(null);
  for (const { keyId, spkiBase64, sha256 } of signers) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(keyId) ||
        Object.hasOwn(Object.prototype, keyId) || Object.hasOwn(keys, keyId)) {
      throw new Error('Identificador de verificador de FORJA inválido o repetido.');
    }
    const der = Buffer.from(spkiBase64, 'base64');
    if (der.toString('base64') !== spkiBase64 || createHash('sha256').update(der).digest('hex') !== sha256) {
      throw new Error('La huella pública de FORJA no coincide.');
    }
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519' || !key.export({ format: 'der', type: 'spki' }).equals(der)) {
      throw new Error('FORJA requiere una clave pública Ed25519 en formato SPKI canónico.');
    }
    keys[keyId] = key.export({ type: 'spki', format: 'pem' }).toString();
  }
  return Object.freeze(keys);
}

const trusted = buildForgeTrust(approvedSigners);
export const getForgeVerifierTrustedKeys = (): TrustedPublicKeyMap => trusted;
