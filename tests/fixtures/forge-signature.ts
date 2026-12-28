import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { CapabilityManifest } from '../../packages/contracts/src/capability.ts';
import type { TrustedPublicKeyMap } from '../../packages/contracts/src/forge-verifier.ts';
import {
  computePackageDiff, ForgeActivationGateService, isolatedPackageEvidence, signForgeAttestation,
} from '../../packages/core/src/forge-independent-verifier.ts';
import { ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';

/** Claves efímeras exclusivas de cada prueba. El firmante nunca se pasa al registro o al host. */
export function signedForgeFixture(root: string, now = () => new Date()) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const keys = { synthetic: publicKey };
  let trustedKeys: TrustedPublicKeyMap = keys;
  const getTrustedKeys = () => trustedKeys;
  const setTrustedKeys = (value: TrustedPublicKeyMap) => { trustedKeys = value; };
  const gate = new ForgeActivationGateService(root, { now });
  const registry = new ForgeManifestRegistry(root, { now, verification: { gate, getTrustedKeys } });
  async function sign(evidence: ReturnType<typeof isolatedPackageEvidence> | {
    acquisitionId: string; capabilityId: string; version: string; packageSha256: string;
    fileSha256s: Record<string, string>; effectivePermissions: CapabilityManifest['permissions'];
    diffEntries: ReturnType<typeof computePackageDiff>;
  }, qaRunId = 'synthetic-qa', validForMs = 60_000) {
    const signed = signForgeAttestation({
      schemaVersion: 1, attestationId: randomUUID(), verifierId: 'reviewer', keyId: 'synthetic', authorAgentId: 'author',
      qaRunId, qaPassed: true, mandatoryChecksPassed: true,
      issuedAt: new Date(now().getTime() - 1_000).toISOString(), expiresAt: new Date(now().getTime() + validForMs).toISOString(),
      ...evidence,
    }, privateKey);
    return gate.recordAttestation(signed, keys);
  }
  async function approve(manifest: CapabilityManifest, approvedBy = 'usuario-local') {
    const { id, version } = manifest.identity;
    const entry = (await registry.getSnapshot()).capabilities.find(item => item.id === id);
    const previous = entry?.releases.find(item => item.manifest.identity.version === entry.activeVersion);
    const { fileSha256s, packageSha256 } = manifest.distribution;
    const signed = await sign({
      acquisitionId: randomUUID(), capabilityId: id, version, packageSha256, fileSha256s,
      effectivePermissions: manifest.permissions,
      diffEntries: computePackageDiff(previous?.manifest.distribution.fileSha256s ?? null, fileSha256s),
    }, manifest.qaEvidence.runId);
    return (await gate.recordHumanApproval({
      attestationId: signed.payload.attestationId, approvedBy, rollbackPlanConfirmed: true,
    }, keys)).approvalId;
  }
  return { registry, gate, keys, getTrustedKeys, setTrustedKeys, sign, approve };
}
