import { ForgeVerifierError, type SignedForgeAttestation } from './forge-verifier.ts';

export const maxForgeAttestationBytes = 256 * 1024;
const sha256 = /^[a-f0-9]{64}$/;
const forbidden = /^(?:__proto__|constructor|prototype|privateKey(?:Pem)?|trustedKeys|publicKey(?:Pem)?)$/i;

function invalid(): never {
  throw new ForgeVerifierError('invalid-input', 'Elige una atestación pública de FORJA en JSON, sin claves ni campos adicionales.');
}

function safeText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && value.trim().length > 0 &&
    !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]|-----BEGIN\b/i.test(value);
}

function record(value: unknown, fields?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  const keys = Reflect.ownKeys(value);
  if (!keys.length || (fields && keys.length !== fields.length)) invalid();
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!safeText(key) || forbidden.test(key) || (fields && !fields.includes(key)) ||
        !desc?.enumerable || !('value' in desc)) invalid();
  }
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 4096 || Reflect.ownKeys(value).length !== value.length + 1) invalid();
  return value;
}

/** Tanto el selector local como Main limitan el documento público. La firma solo se valida en Main. */
export function assertPublicForgeAttestation(value: unknown): asserts value is SignedForgeAttestation {
  const signed = record(value, ['payload', 'signatureAlgorithm', 'signatureBase64', 'payloadSha256']);
  if (signed.signatureAlgorithm !== 'ed25519' || typeof signed.signatureBase64 !== 'string' ||
      !/^[A-Za-z0-9+/]{85}[AQgw]==$/.test(signed.signatureBase64)) {
    throw new ForgeVerifierError('invalid-signature', 'El archivo no contiene una firma Ed25519 válida.');
  }
  const strings = ['attestationId', 'verifierId', 'keyId', 'authorAgentId', 'acquisitionId', 'capabilityId',
    'version', 'qaRunId', 'issuedAt', 'expiresAt'];
  const payload = record(signed.payload, [...strings, 'schemaVersion', 'packageSha256', 'fileSha256s', 'qaPassed',
    'mandatoryChecksPassed', 'effectivePermissions', 'diffEntries']);
  const hash = (item: unknown) => typeof item === 'string' && sha256.test(item);
  if (!hash(signed.payloadSha256) || !hash(payload.packageSha256) || payload.schemaVersion !== 1 ||
      payload.qaPassed !== true || payload.mandatoryChecksPassed !== true || !strings.every(key => safeText(payload[key])) ||
      !(Date.parse(String(payload.issuedAt)) < Date.parse(String(payload.expiresAt)))) invalid();
  if (!Object.values(record(payload.fileSha256s)).every(hash)) invalid();
  const groups = ['files', 'processes', 'network', 'accounts'];
  const permissions = record(payload.effectivePermissions, [...groups, 'allowPrivilegeEscalation', 'allowPowerControl']);
  if (permissions.allowPrivilegeEscalation !== false || permissions.allowPowerControl !== false) invalid();
  for (const key of groups) for (const item of list(permissions[key])) if (!safeText(item)) invalid();
  for (const item of list(payload.diffEntries)) {
    const diff = record(item, ['path', 'change', 'previousSha256', 'nextSha256']);
    if (!safeText(diff.path) || (diff.change !== 'added' && diff.change !== 'removed' && diff.change !== 'modified') ||
        (diff.change === 'added' ? diff.previousSha256 !== null : !hash(diff.previousSha256)) ||
        (diff.change === 'removed' ? diff.nextSha256 !== null : !hash(diff.nextSha256))) invalid();
  }
  if (new TextEncoder().encode(JSON.stringify(signed)).length > maxForgeAttestationBytes) invalid();
}

export async function readPublicForgeAttestation(file: File): Promise<SignedForgeAttestation> {
  if (!/\.json$/i.test(file.name) || file.size <= 0 || file.size > maxForgeAttestationBytes) {
    throw new ForgeVerifierError('invalid-input', 'Elige un archivo .json de hasta 256 KiB.');
  }
  let parsed: unknown;
  try {
    const bytes = await file.slice(0, maxForgeAttestationBytes + 1).arrayBuffer();
    if (bytes.byteLength !== file.size) invalid();
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { invalid(); }
  assertPublicForgeAttestation(parsed);
  return parsed;
}
