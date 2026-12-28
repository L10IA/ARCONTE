import { basename, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getForgeVerifierTrustedKeys } from '../../apps/desktop/src/main/forge-trust.ts';
import { maxForgeAttestationBytes, readPublicForgeAttestation } from '../../packages/contracts/src/forge-attestation-file.ts';
import type { ForgeVerifierAttestationPayload } from '../../packages/contracts/src/forge-verifier.ts';
import { isolatedPackageEvidence, verifyForgeAttestation } from '../../packages/core/src/forge-independent-verifier.ts';
import { isLocalAbsolutePath, readBoundedFileByFd } from '../../packages/core/src/security-primitives.ts';

type PackageEvidence = ReturnType<typeof isolatedPackageEvidence>;

export function requirePackageScope(payload: ForgeVerifierAttestationPayload, expected: PackageEvidence) {
  for (const field of Object.keys(expected) as (keyof PackageEvidence)[]) {
    if (!isDeepStrictEqual(payload[field], expected[field])) {
      throw new Error('La atestación no corresponde al paquete exacto y sus permisos.');
    }
  }
}

// Only the trust anchor reviewed for this revision is eligible, before any lab configuration is read.
export async function readLiveAttestation(path: string, expected: PackageEvidence) {
  const trusted = getForgeVerifierTrustedKeys();
  if (!Object.keys(trusted).length) {
    throw new Error('Esta compilación de FORJA no tiene firmantes de confianza. Laboratorio cerrado.');
  }
  const local = resolve(path);
  if (!isLocalAbsolutePath(local) || !/\.json$/i.test(local)) {
    throw new Error('Selecciona una atestación pública de FORJA en un archivo JSON local.');
  }
  const bytes = readBoundedFileByFd(local, maxForgeAttestationBytes);
  const signed = await readPublicForgeAttestation(new File([new Uint8Array(bytes)], basename(local)));
  requirePackageScope(verifyForgeAttestation(signed, trusted), expected);
  return signed;
}
