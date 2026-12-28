import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify, type KeyObject } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { BackupManifest } from '../../contracts/src/continuity-backup.ts';
import {
  VerifiedUpdaterError,
  type ManifestVerificationResult,
  type RollbackAuthorizationPayload,
  type RollbackResult,
  type SafePointCheckResult,
  type SignedRollbackAuthorization,
  type SignedUpdateManifest,
  type StagingReceipt,
  type UpdateChannel,
  type UpdateManifestPayload,
  type VerifiedUpdateApplyResult,
} from '../../contracts/src/updater.ts';
import { ContinuityBackupService } from './continuity-backup-service.ts';
import {
  assertCanonicalProjectPath,
  assertLocalPath,
  assertNoSymlinkSegments,
  copyFileAtomicByFd,
  ensurePlainDirectory,
  hashBoundedFileByFd,
  isLocalAbsolutePath,
  isPathWithinRoot,
} from './security-primitives.ts';

const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/;
const SEMVER_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9])(?:\.|$)/i;
const VALID_CHANNELS = new Set<UpdateChannel>(['stable', 'beta', 'rc', 'canary', 'offline']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RELEASE_NOTES_LENGTH = 64 * 1024;
const DEFAULT_MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;
const ED25519_SIGNATURE_BYTES = 64;

const MANIFEST_PAYLOAD_KEYS: ReadonlyArray<keyof UpdateManifestPayload> = [
  'version',
  'publishedAt',
  'expiresAt',
  'artifactName',
  'artifactSha256',
  'artifactSizeBytes',
  'channel',
  'releaseNotes',
];
const SIGNED_MANIFEST_KEYS = new Set<string>([...MANIFEST_PAYLOAD_KEYS, 'signatureBase64']);

const ROLLBACK_PAYLOAD_KEYS: ReadonlyArray<keyof RollbackAuthorizationPayload> = [
  'targetVersion',
  'currentVersion',
  'artifactSha256',
  'reason',
  'authorizedBy',
  'issuedAt',
  'expiresAt',
];
const SIGNED_ROLLBACK_KEYS = new Set<string>([...ROLLBACK_PAYLOAD_KEYS, 'signatureBase64']);

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  errorCode: 'invalid-manifest' | 'invalid-rollback-authorization',
  context: string,
): void {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
      throw new VerifiedUpdaterError(errorCode, `Campo no permitido en ${context}: ${key}`);
    }
  }
}

function normalizeJsonValue(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new VerifiedUpdaterError('invalid-manifest', 'Valor numérico no finito en JSON canónico.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new VerifiedUpdaterError('invalid-manifest', 'Referencia circular en JSON canónico.');
    }
    seen.add(value);
    const out = value.map(item => (item === undefined ? null : normalizeJsonValue(item, seen)));
    seen.delete(value);
    return out;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) {
      throw new VerifiedUpdaterError('invalid-manifest', 'Referencia circular en JSON canónico.');
    }
    seen.add(obj);
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(obj).sort()) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new VerifiedUpdaterError('invalid-manifest', `Clave prohibida en JSON canónico: ${key}`);
      }
      const prop = obj[key];
      if (prop !== undefined) {
        sorted[key] = normalizeJsonValue(prop, seen);
      }
    }
    seen.delete(obj);
    return sorted;
  }
  throw new VerifiedUpdaterError('invalid-manifest', `Tipo no serializable en JSON canónico: ${typeof value}`);
}

function canonicalizeJson(value: unknown): string {
  return JSON.stringify(normalizeJsonValue(value));
}

function isNonEmptyControlFreeString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !/[\0\r\n]/.test(value);
}

function parseIsoUtcMs(
  value: unknown,
  fieldName: string,
  errorCode: 'invalid-timestamp' | 'invalid-rollback-authorization' = 'invalid-timestamp',
): number {
  if (typeof value !== 'string') {
    throw new VerifiedUpdaterError(errorCode, `${fieldName} debe ser una marca ISO UTC.`);
  }
  const match = ISO_UTC_RE.exec(value);
  if (!match) {
    throw new VerifiedUpdaterError(errorCode, `${fieldName} no tiene formato ISO-8601 UTC válido.`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new VerifiedUpdaterError(errorCode, `${fieldName} no representa una fecha válida.`);
  }
  const parsed = new Date(ms);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute ||
    parsed.getUTCSeconds() !== second
  ) {
    throw new VerifiedUpdaterError(errorCode, `${fieldName} contiene una fecha calendario inválida.`);
  }
  return ms;
}

function parseSemver(version: string, context: string): ParsedSemver {
  if (typeof version !== 'string' || /[\0\r\n]/.test(version)) {
    throw new VerifiedUpdaterError('invalid-manifest', `Versión SemVer inválida en ${context}.`);
  }
  const match = SEMVER_RE.exec(version);
  if (!match) {
    throw new VerifiedUpdaterError('invalid-manifest', `Versión SemVer inválida en ${context}: ${version}`);
  }
  const majorStr = match[1]!;
  const minorStr = match[2]!;
  const patchStr = match[3]!;
  for (const part of [majorStr, minorStr, patchStr]) {
    if (part.length > 1 && part.startsWith('0')) {
      throw new VerifiedUpdaterError('invalid-manifest', `Versión SemVer con ceros iniciales no válida: ${version}`);
    }
  }
  const major = Number(majorStr);
  const minor = Number(minorStr);
  const patch = Number(patchStr);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    throw new VerifiedUpdaterError('invalid-manifest', `Componentes SemVer fuera de rango seguro: ${version}`);
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  for (const id of prerelease) {
    if (/^\d+$/.test(id) && id.length > 1 && id.startsWith('0')) {
      throw new VerifiedUpdaterError('invalid-manifest', `Identificador prerelease numérico inválido: ${version}`);
    }
  }
  return { major, minor, patch, prerelease };
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const left = parseSemver(a, 'compareSemver(a)');
  const right = parseSemver(b, 'compareSemver(b)');
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;

  const leftPre = left.prerelease;
  const rightPre = right.prerelease;
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;

  const limit = Math.max(leftPre.length, rightPre.length);
  for (let i = 0; i < limit; i++) {
    const l = leftPre[i];
    const r = rightPre[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) {
      const ln = BigInt(l);
      const rn = BigInt(r);
      return ln < rn ? -1 : 1;
    }
    if (lNum !== rNum) return lNum ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

function assertValidArtifactName(artifactName: unknown): asserts artifactName is string {
  if (
    typeof artifactName !== 'string' ||
    !artifactName ||
    artifactName === '.' ||
    artifactName === '..' ||
    /[\\/:*?"<>|\x00-\x1f]/.test(artifactName) ||
    /[. ]$/.test(artifactName) ||
    WINDOWS_RESERVED_NAME_RE.test(artifactName)
  ) {
    throw new VerifiedUpdaterError('invalid-manifest', 'artifactName inválido en el manifiesto de actualización.');
  }
}

function extractManifestPayload(manifest: UpdateManifestPayload): UpdateManifestPayload {
  return {
    version: manifest.version,
    publishedAt: manifest.publishedAt,
    expiresAt: manifest.expiresAt,
    artifactName: manifest.artifactName,
    artifactSha256: manifest.artifactSha256,
    artifactSizeBytes: manifest.artifactSizeBytes,
    channel: manifest.channel,
    releaseNotes: manifest.releaseNotes,
  };
}

function validateManifestPayload(payload: UpdateManifestPayload): { publishedMs: number; expiresMs: number } {
  if (!isPlainRecord(payload)) {
    throw new VerifiedUpdaterError('invalid-manifest', 'El payload del manifiesto debe ser un objeto plano.');
  }
  parseSemver(payload.version, 'manifest.version');
  const publishedMs = parseIsoUtcMs(payload.publishedAt, 'publishedAt');
  const expiresMs = parseIsoUtcMs(payload.expiresAt, 'expiresAt');
  if (expiresMs <= publishedMs) {
    throw new VerifiedUpdaterError('invalid-timestamp', 'expiresAt debe ser posterior a publishedAt.');
  }
  assertValidArtifactName(payload.artifactName);
  if (typeof payload.artifactSha256 !== 'string' || !SHA256_RE.test(payload.artifactSha256)) {
    throw new VerifiedUpdaterError('invalid-manifest', 'artifactSha256 debe ser un SHA-256 hexadecimal en minúsculas.');
  }
  if (
    typeof payload.artifactSizeBytes !== 'number' ||
    !Number.isSafeInteger(payload.artifactSizeBytes) ||
    payload.artifactSizeBytes <= 0
  ) {
    throw new VerifiedUpdaterError('invalid-manifest', 'artifactSizeBytes debe ser un entero positivo seguro.');
  }
  if (typeof payload.channel !== 'string' || !VALID_CHANNELS.has(payload.channel)) {
    throw new VerifiedUpdaterError('invalid-manifest', 'channel inválido en el manifiesto de actualización.');
  }
  if (
    typeof payload.releaseNotes !== 'string' ||
    payload.releaseNotes.includes('\0') ||
    payload.releaseNotes.length > MAX_RELEASE_NOTES_LENGTH
  ) {
    throw new VerifiedUpdaterError('invalid-manifest', 'releaseNotes inválido o excede el tamaño máximo permitido.');
  }
  return { publishedMs, expiresMs };
}

export function canonicalizeUpdateManifestPayload(payload: UpdateManifestPayload): string {
  validateManifestPayload(payload);
  return canonicalizeJson(extractManifestPayload(payload));
}

function parsePinnedEd25519PublicKey(publicKeyPem: unknown): KeyObject {
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim() || publicKeyPem.includes('\0')) {
    throw new VerifiedUpdaterError('invalid-public-key', 'Se requiere una llave pública Ed25519 fijada.');
  }
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new VerifiedUpdaterError('invalid-public-key', 'La llave pública fijada debe ser de tipo Ed25519.');
    }
    return key;
  } catch (error) {
    if (error instanceof VerifiedUpdaterError) throw error;
    throw new VerifiedUpdaterError('invalid-public-key', 'Llave pública Ed25519 fijada inválida.', { cause: error });
  }
}

function signCanonicalEd25519(canonicalPayload: string, privateKeyPem: string): string {
  if (typeof privateKeyPem !== 'string' || !privateKeyPem.trim() || privateKeyPem.includes('\0')) {
    throw new VerifiedUpdaterError('invalid-signature', 'Llave privada Ed25519 obligatoria para firmar.');
  }
  try {
    const key = createPrivateKey(privateKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new VerifiedUpdaterError('invalid-signature', 'La llave privada debe ser de tipo Ed25519.');
    }
    return sign(null, Buffer.from(canonicalPayload, 'utf8'), key).toString('base64');
  } catch (error) {
    if (error instanceof VerifiedUpdaterError) throw error;
    throw new VerifiedUpdaterError('invalid-signature', 'No se pudo firmar con la llave privada Ed25519.', {
      cause: error,
    });
  }
}

function verifyCanonicalEd25519(
  canonicalPayload: string,
  signatureBase64: unknown,
  publicKey: KeyObject,
  errorCode: 'invalid-signature' | 'invalid-rollback-authorization',
  message: string,
): void {
  if (!isNonEmptyControlFreeString(signatureBase64)) {
    throw new VerifiedUpdaterError(errorCode, message);
  }
  const normalizedB64 = signatureBase64.trim();
  const signatureBytes = Buffer.from(normalizedB64, 'base64');
  if (signatureBytes.length !== ED25519_SIGNATURE_BYTES || signatureBytes.toString('base64') !== normalizedB64) {
    throw new VerifiedUpdaterError(errorCode, message);
  }
  let valid = false;
  try {
    valid = verify(null, Buffer.from(canonicalPayload, 'utf8'), publicKey, signatureBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new VerifiedUpdaterError(errorCode, message);
  }
}

export function signUpdateManifest(payload: UpdateManifestPayload, privateKeyPem: string): SignedUpdateManifest {
  const normalized = extractManifestPayload(payload);
  const canonical = canonicalizeUpdateManifestPayload(normalized);
  return {
    ...normalized,
    signatureBase64: signCanonicalEd25519(canonical, privateKeyPem),
  };
}

function extractRollbackPayload(payload: RollbackAuthorizationPayload): RollbackAuthorizationPayload {
  return {
    targetVersion: payload.targetVersion,
    currentVersion: payload.currentVersion,
    artifactSha256: payload.artifactSha256,
    reason: payload.reason,
    authorizedBy: payload.authorizedBy,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  };
}

export function signRollbackAuthorization(
  payload: RollbackAuthorizationPayload,
  privateKeyPem: string,
): SignedRollbackAuthorization {
  if (!isPlainRecord(payload)) {
    throw new VerifiedUpdaterError('invalid-rollback-authorization', 'Autorización de rollback inválida.');
  }
  assertAllowedKeys(
    payload as unknown as Record<string, unknown>,
    new Set(ROLLBACK_PAYLOAD_KEYS),
    'invalid-rollback-authorization',
    'rollbackAuthorization',
  );
  const normalized = extractRollbackPayload(payload);
  parseSemver(normalized.targetVersion, 'rollbackAuthorization.targetVersion');
  parseSemver(normalized.currentVersion, 'rollbackAuthorization.currentVersion');
  if (!SHA256_RE.test(normalized.artifactSha256)) {
    throw new VerifiedUpdaterError('invalid-rollback-authorization', 'artifactSha256 inválido en rollback.');
  }
  if (!isNonEmptyControlFreeString(normalized.reason) || !isNonEmptyControlFreeString(normalized.authorizedBy)) {
    throw new VerifiedUpdaterError('invalid-rollback-authorization', 'reason y authorizedBy son obligatorios.');
  }
  const issuedMs = parseIsoUtcMs(normalized.issuedAt, 'issuedAt', 'invalid-rollback-authorization');
  const expiresMs = parseIsoUtcMs(normalized.expiresAt, 'expiresAt', 'invalid-rollback-authorization');
  if (expiresMs <= issuedMs) {
    throw new VerifiedUpdaterError('invalid-rollback-authorization', 'expiresAt de rollback debe superar issuedAt.');
  }
  const canonical = canonicalizeJson(normalized);
  return {
    ...normalized,
    signatureBase64: signCanonicalEd25519(canonical, privateKeyPem),
  };
}

function assertSafeLocalDirectory(dirPath: string, label: string): string {
  if (!isNonEmptyControlFreeString(dirPath) || !isLocalAbsolutePath(dirPath.trim())) {
    throw new VerifiedUpdaterError('unsafe-path', `${label} debe ser una ruta local absoluta válida.`);
  }
  const trimmed = dirPath.trim();
  if (trimmed.split(/[/\\]+/).includes('..')) {
    throw new VerifiedUpdaterError('unsafe-path', `${label} no puede contener segmentos de traversal (..).`);
  }
  const resolved = resolve(trimmed);
  try {
    assertNoSymlinkSegments(trimmed, { allowMissingSuffix: true });
    assertNoSymlinkSegments(resolved, { allowMissingSuffix: true });
    ensurePlainDirectory(resolved);
    const nativeReal = realpathSync.native(resolved);
    const same = process.platform === 'win32' ? nativeReal.toLowerCase() === resolved.toLowerCase() : nativeReal === resolved;
    if (!same) {
      throw new Error('La ruta real en disco difiere de la ruta solicitada.');
    }
    return resolved;
  } catch (error) {
    if (error instanceof VerifiedUpdaterError) throw error;
    throw new VerifiedUpdaterError(
      'unsafe-path',
      `${label} inseguro: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export interface VerifiedUpdaterServiceOptions {
  currentVersion: string;
  pinnedPublicKeyPem: string;
  dataRoot: string;
  stagingDir: string;
  allowedSourceRoot?: string;
  backupService?: ContinuityBackupService;
  isSafePoint?: () => SafePointCheckResult | Promise<SafePointCheckResult>;
  now?: () => Date;
  maxArtifactBytes?: number;
}

export interface VerifyManifestOptions {
  rollbackAuthorization?: SignedRollbackAuthorization;
}

export interface ApplyVerifiedUpdateInput {
  manifest: SignedUpdateManifest;
  artifactPath: string;
  rollbackAuthorization?: SignedRollbackAuthorization;
  isSafePoint?: () => SafePointCheckResult | Promise<SafePointCheckResult>;
  applyStagedPackage: (
    receipt: StagingReceipt,
    context: { backupManifest: BackupManifest; verification: ManifestVerificationResult },
  ) => void | Promise<void>;
}

/**
 * Offline/staged verified updater for ARCONTE (`publish: null` compliant).
 * Performs zero network calls: validates Ed25519 manifest signatures against
 * a pinned public key, enforces expiry and anti-downgrade rules, verifies local
 * artifact path safety and SHA-256/byte size before staging, honors safe-point
 * guards without mutating state, and creates/verifies a pre-update backup via
 * `ContinuityBackupService` with automatic rollback if package apply fails.
 */
export class VerifiedUpdaterService {
  readonly currentVersion: string;
  readonly dataRoot: string;
  readonly stagingDir: string;
  readonly allowedSourceRoot: string | null;
  readonly maxArtifactBytes: number;
  private readonly pinnedPublicKey: KeyObject;
  private readonly backupService: ContinuityBackupService;
  private readonly defaultIsSafePoint: () => SafePointCheckResult | Promise<SafePointCheckResult>;
  private readonly now: () => Date;

  constructor(options: VerifiedUpdaterServiceOptions) {
    if (!isPlainRecord(options)) {
      throw new VerifiedUpdaterError('invalid-manifest', 'Las opciones del actualizador verificado son obligatorias.');
    }
    parseSemver(options.currentVersion, 'options.currentVersion');
    this.currentVersion = options.currentVersion;
    this.pinnedPublicKey = parsePinnedEd25519PublicKey(options.pinnedPublicKeyPem);
    this.dataRoot = assertSafeLocalDirectory(options.dataRoot, 'dataRoot');
    this.stagingDir = assertSafeLocalDirectory(options.stagingDir, 'stagingDir');
    this.allowedSourceRoot =
      options.allowedSourceRoot !== undefined
        ? assertSafeLocalDirectory(options.allowedSourceRoot, 'allowedSourceRoot')
        : null;

    const maxBytes = options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new VerifiedUpdaterError('invalid-manifest', 'maxArtifactBytes debe ser un entero positivo seguro.');
    }
    this.maxArtifactBytes = maxBytes;
    this.now = options.now ?? (() => new Date());
    this.defaultIsSafePoint = options.isSafePoint ?? (() => ({ safe: true }));
    this.backupService =
      options.backupService ?? new ContinuityBackupService(this.dataRoot, { appVersion: this.currentVersion });
  }

  private currentNowMs(): { nowDate: Date; nowMs: number } {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    if (!Number.isFinite(nowMs)) {
      throw new VerifiedUpdaterError('invalid-timestamp', 'El reloj actual del actualizador es inválido.');
    }
    return { nowDate, nowMs };
  }

  private verifyRollbackAuthorization(
    manifest: UpdateManifestPayload,
    authorization: SignedRollbackAuthorization,
    nowMs: number,
  ): void {
    if (!isPlainRecord(authorization)) {
      throw new VerifiedUpdaterError('invalid-rollback-authorization', 'Autorización de rollback inválida.');
    }
    assertAllowedKeys(
      authorization as unknown as Record<string, unknown>,
      SIGNED_ROLLBACK_KEYS,
      'invalid-rollback-authorization',
      'rollbackAuthorization',
    );
    const payload = extractRollbackPayload(authorization);
    parseSemver(payload.targetVersion, 'rollbackAuthorization.targetVersion');
    parseSemver(payload.currentVersion, 'rollbackAuthorization.currentVersion');
    if (
      payload.targetVersion !== manifest.version ||
      payload.currentVersion !== this.currentVersion ||
      payload.artifactSha256 !== manifest.artifactSha256
    ) {
      throw new VerifiedUpdaterError(
        'invalid-rollback-authorization',
        'La autorización de rollback no coincide con la versión o el digest del manifiesto.',
      );
    }
    if (!isNonEmptyControlFreeString(payload.reason) || !isNonEmptyControlFreeString(payload.authorizedBy)) {
      throw new VerifiedUpdaterError(
        'invalid-rollback-authorization',
        'La autorización de rollback requiere reason y authorizedBy.',
      );
    }
    const issuedMs = parseIsoUtcMs(payload.issuedAt, 'rollbackAuthorization.issuedAt', 'invalid-rollback-authorization');
    const expiresMs = parseIsoUtcMs(
      payload.expiresAt,
      'rollbackAuthorization.expiresAt',
      'invalid-rollback-authorization',
    );
    if (expiresMs <= issuedMs || expiresMs <= nowMs) {
      throw new VerifiedUpdaterError('invalid-rollback-authorization', 'La autorización de rollback expiró o es inválida.');
    }
    const canonical = canonicalizeJson(payload);
    verifyCanonicalEd25519(
      canonical,
      authorization.signatureBase64,
      this.pinnedPublicKey,
      'invalid-rollback-authorization',
      'Firma Ed25519 inválida en la autorización de rollback.',
    );
  }

  verifyManifest(
    manifest: SignedUpdateManifest,
    options: VerifyManifestOptions = {},
  ): ManifestVerificationResult {
    if (!isPlainRecord(manifest)) {
      throw new VerifiedUpdaterError('invalid-manifest', 'El manifiesto firmado debe ser un objeto plano.');
    }
    assertAllowedKeys(
      manifest as unknown as Record<string, unknown>,
      SIGNED_MANIFEST_KEYS,
      'invalid-manifest',
      'SignedUpdateManifest',
    );
    const payload = extractManifestPayload(manifest);
    const { expiresMs } = validateManifestPayload(payload);
    const canonical = canonicalizeJson(payload);
    verifyCanonicalEd25519(
      canonical,
      manifest.signatureBase64,
      this.pinnedPublicKey,
      'invalid-signature',
      'Firma Ed25519 inválida en el manifiesto de actualización.',
    );

    const { nowDate, nowMs } = this.currentNowMs();
    if (expiresMs <= nowMs) {
      throw new VerifiedUpdaterError('expired-manifest', 'El manifiesto de actualización expiró.');
    }

    const versionComparison = compareSemver(payload.version, this.currentVersion);
    let downgradeBypassAuthorized = false;
    if (versionComparison <= 0) {
      if (!options.rollbackAuthorization) {
        throw new VerifiedUpdaterError(
          'downgrade-blocked',
          `Actualización bloqueada: ${payload.version} no supera la versión actual ${this.currentVersion}.`,
        );
      }
      this.verifyRollbackAuthorization(payload, options.rollbackAuthorization, nowMs);
      downgradeBypassAuthorized = true;
    }

    const manifestSha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');
    return {
      valid: true,
      version: payload.version,
      channel: payload.channel,
      publishedAt: payload.publishedAt,
      expiresAt: payload.expiresAt,
      manifestSha256,
      artifactName: payload.artifactName,
      artifactSha256: payload.artifactSha256,
      artifactSizeBytes: payload.artifactSizeBytes,
      downgradeBypassAuthorized,
      verifiedAt: nowDate.toISOString(),
    };
  }

  verifyArtifact(
    manifest: SignedUpdateManifest,
    artifactPath: string,
  ): { resolvedPath: string; sha256: string; sizeBytes: number } {
    assertValidArtifactName(manifest.artifactName);
    if (!isNonEmptyControlFreeString(artifactPath)) {
      throw new VerifiedUpdaterError('unsafe-path', 'La ruta del artefacto es obligatoria.');
    }
    const rawPath = artifactPath.trim();
    if (rawPath.split(/[/\\]+/).includes('..')) {
      throw new VerifiedUpdaterError('unsafe-path', 'No se permite traversal (..) en la ruta del artefacto.');
    }
    try {
      assertLocalPath(rawPath);
    } catch (error) {
      throw new VerifiedUpdaterError(
        'unsafe-path',
        `Ruta de artefacto rechazada: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!isLocalAbsolutePath(rawPath)) {
      throw new VerifiedUpdaterError('unsafe-path', 'El artefacto debe especificarse con una ruta local absoluta.');
    }

    const resolvedPath = resolve(rawPath);
    if (basename(resolvedPath) !== manifest.artifactName) {
      throw new VerifiedUpdaterError(
        'unsafe-path',
        `El nombre del artefacto (${basename(resolvedPath)}) no coincide con ${manifest.artifactName}.`,
      );
    }

    try {
      if (this.allowedSourceRoot !== null) {
        if (!isPathWithinRoot(this.allowedSourceRoot, resolvedPath)) {
          throw new Error('El artefacto está fuera de allowedSourceRoot.');
        }
        assertCanonicalProjectPath(this.allowedSourceRoot, resolvedPath);
      }
      assertNoSymlinkSegments(rawPath);
      assertNoSymlinkSegments(resolvedPath);
      const stat = lstatSync(resolvedPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
        throw new Error('El artefacto debe ser un archivo regular único sin enlaces.');
      }
      const nativeReal = realpathSync.native(resolvedPath);
      const sameReal =
        process.platform === 'win32'
          ? nativeReal.toLowerCase() === resolvedPath.toLowerCase()
          : nativeReal === resolvedPath;
      if (!sameReal) {
        throw new Error('La ruta real del artefacto difiere (posible alias 8.3 o reparse point).');
      }
    } catch (error) {
      throw new VerifiedUpdaterError(
        'unsafe-path',
        `Artefacto inseguro: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    if (manifest.artifactSizeBytes > this.maxArtifactBytes) {
      throw new VerifiedUpdaterError(
        'size-mismatch',
        `El tamaño declarado (${manifest.artifactSizeBytes}) supera maxArtifactBytes (${this.maxArtifactBytes}).`,
      );
    }

    const preStat = lstatSync(resolvedPath);
    if (preStat.size !== manifest.artifactSizeBytes) {
      throw new VerifiedUpdaterError(
        'size-mismatch',
        `Tamaño del artefacto inválido: esperado ${manifest.artifactSizeBytes} B, encontrado ${preStat.size} B.`,
      );
    }

    let hashed: { size: number; sha256: string };
    try {
      hashed = hashBoundedFileByFd(resolvedPath, this.maxArtifactBytes);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ERR_FILE_TOO_LARGE') {
        throw new VerifiedUpdaterError('size-mismatch', 'El artefacto excede maxArtifactBytes.', { cause: error });
      }
      throw new VerifiedUpdaterError(
        'unsafe-path',
        `No se pudo leer el artefacto de forma segura: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    if (hashed.size !== manifest.artifactSizeBytes) {
      throw new VerifiedUpdaterError(
        'size-mismatch',
        `Tamaño del artefacto inválido tras lectura segura: esperado ${manifest.artifactSizeBytes} B, leído ${hashed.size} B.`,
      );
    }
    if (hashed.sha256 !== manifest.artifactSha256) {
      throw new VerifiedUpdaterError(
        'hash-mismatch',
        `SHA-256 del artefacto no coincide: esperado ${manifest.artifactSha256}, obtenido ${hashed.sha256}.`,
      );
    }

    return { resolvedPath, sha256: hashed.sha256, sizeBytes: hashed.size };
  }

  private stageVerifiedArtifactInternal(
    verification: ManifestVerificationResult,
    sourcePath: string,
  ): StagingReceipt {
    const stagingId = `stg-${randomUUID()}`;
    const safeStagingRoot = assertSafeLocalDirectory(this.stagingDir, 'stagingDir');
    const batchDir = join(safeStagingRoot, stagingId);
    const stagedPath = join(batchDir, verification.artifactName);

    try {
      ensurePlainDirectory(batchDir);
      copyFileAtomicByFd(sourcePath, stagedPath, verification.artifactSizeBytes);
      const stagedHash = hashBoundedFileByFd(stagedPath, verification.artifactSizeBytes);
      if (
        stagedHash.size !== verification.artifactSizeBytes ||
        stagedHash.sha256 !== verification.artifactSha256
      ) {
        throw new VerifiedUpdaterError(
          'hash-mismatch',
          'La copia preparada en staging no coincide con el artefacto verificado.',
        );
      }
    } catch (error) {
      if (error instanceof VerifiedUpdaterError) throw error;
      throw new VerifiedUpdaterError(
        'unsafe-path',
        `Fallo al preparar el artefacto en staging: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    return {
      stagingId,
      version: verification.version,
      channel: verification.channel,
      artifactName: verification.artifactName,
      sourcePath,
      stagedPath,
      artifactSha256: verification.artifactSha256,
      artifactSizeBytes: verification.artifactSizeBytes,
      manifestSha256: verification.manifestSha256,
      stagedAt: this.now().toISOString(),
    };
  }

  stageVerifiedArtifact(
    manifest: SignedUpdateManifest,
    artifactPath: string,
    options: VerifyManifestOptions = {},
  ): { verification: ManifestVerificationResult; receipt: StagingReceipt } {
    const verification = this.verifyManifest(manifest, options);
    const artifact = this.verifyArtifact(manifest, artifactPath);
    const receipt = this.stageVerifiedArtifactInternal(verification, artifact.resolvedPath);
    return { verification, receipt };
  }

  private async evaluateSafePoint(
    predicate: () => SafePointCheckResult | Promise<SafePointCheckResult>,
  ): Promise<SafePointCheckResult> {
    let raw: SafePointCheckResult;
    try {
      raw = await predicate();
    } catch (error) {
      throw new VerifiedUpdaterError(
        'unsafe-state',
        `La verificación de punto seguro falló: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!raw || typeof raw.safe !== 'boolean') {
      throw new VerifiedUpdaterError('unsafe-state', 'El predicado isSafePoint() devolvió un resultado inválido.');
    }
    return raw.reason !== undefined ? { safe: raw.safe, reason: raw.reason } : { safe: raw.safe };
  }

  async applyVerifiedUpdate(input: ApplyVerifiedUpdateInput): Promise<VerifiedUpdateApplyResult> {
    if (!isPlainRecord(input) || typeof input.applyStagedPackage !== 'function') {
      throw new VerifiedUpdaterError('invalid-manifest', 'Se requiere applyStagedPackage para aplicar la actualización.');
    }

    const verification = this.verifyManifest(input.manifest, {
      rollbackAuthorization: input.rollbackAuthorization,
    });
    const verifiedArtifact = this.verifyArtifact(input.manifest, input.artifactPath);

    const safePoint = await this.evaluateSafePoint(input.isSafePoint ?? this.defaultIsSafePoint);
    if (!safePoint.safe) {
      return {
        status: 'deferred',
        applied: false,
        verification,
        safePoint,
        stagingReceipt: null,
        backupManifest: null,
        rollback: null,
        failureReason: safePoint.reason ?? 'Actualización diferida: el sistema no está en un punto seguro.',
        completedAt: this.now().toISOString(),
      };
    }

    const stagingReceipt = this.stageVerifiedArtifactInternal(verification, verifiedArtifact.resolvedPath);

    let backupManifest: BackupManifest;
    try {
      const created = await this.backupService.createBackup({
        label: `Pre-actualización ${this.currentVersion} -> ${verification.version}`,
      });
      const check = await this.backupService.verifyBackup(created.manifest.backupId);
      if (!check.valid) {
        throw new Error(`Respaldo previo no íntegro (${check.status}): ${check.detail}`);
      }
      backupManifest = created.manifest;
    } catch (error) {
      throw new VerifiedUpdaterError(
        'backup-failed',
        `No se pudo crear y verificar el respaldo previo: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    try {
      await input.applyStagedPackage(stagingReceipt, { backupManifest, verification });
      return {
        status: 'applied',
        applied: true,
        verification,
        safePoint,
        stagingReceipt,
        backupManifest,
        rollback: null,
        failureReason: null,
        completedAt: this.now().toISOString(),
      };
    } catch (applyError) {
      const failureReason = applyError instanceof Error ? applyError.message : String(applyError);
      try {
        const restored = await this.backupService.restoreBackup(backupManifest.backupId);
        const rollback: RollbackResult = {
          attempted: true,
          succeeded: true,
          backupId: backupManifest.backupId,
          restoreResult: restored.result,
          rolledBackAt: this.now().toISOString(),
          error: null,
        };
        return {
          status: 'rolled-back',
          applied: false,
          verification,
          safePoint,
          stagingReceipt,
          backupManifest,
          rollback,
          failureReason,
          completedAt: this.now().toISOString(),
        };
      } catch (rollbackError) {
        const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new VerifiedUpdaterError(
          'rollback-failed',
          `Fallo al aplicar (${failureReason}) y fallo al restaurar respaldo ${backupManifest.backupId} (${rollbackMessage}).`,
          { cause: rollbackError },
        );
      }
    }
  }
}
