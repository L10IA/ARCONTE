import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CapabilityPermissionsSpec, CapabilityReleaseRecord } from '../../contracts/src/capability.ts';
import type { ActivationProposal } from '../../contracts/src/forge-acquisition.ts';
import {
  ForgeVerifierError,
  type ForgeActivationAuditEntry,
  type ForgeActivationGateSnapshot,
  type ForgeActivationReviewPacket,
  type ForgePackageDiffEntry,
  type ForgeVerifierAttestationPayload,
  type ForgeVerifierErrorCode,
  type HumanActivationApproval,
  type RecordHumanApprovalInput,
  type SignedForgeAttestation,
  type TrustedPublicKeyMap,
  type VerifyAndActivateResult,
} from '../../contracts/src/forge-verifier.ts';
import { assertPlainDirectory, maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { computePackageFilesDigest, ForgeManifestRegistry } from './forge-manifest-registry.ts';
import type { ForgeRunApproval } from './forge-isolated-executor.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';

const STATE_FORMAT = 'arconte-forge-activation-gate' as const;
const SHA256_RE = /^[0-9a-f]{64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !/[\0\r\n]/.test(value);
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function normalizeJsonValue(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ForgeVerifierError('invalid-input', 'Valor numérico no finito en carga canónica.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new ForgeVerifierError('invalid-input', 'Referencia circular en carga canónica.');
    }
    seen.add(value);
    const out = value.map(item => (item === undefined ? null : normalizeJsonValue(item, seen)));
    seen.delete(value);
    return out;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) {
      throw new ForgeVerifierError('invalid-input', 'Referencia circular en carga canónica.');
    }
    seen.add(obj);
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(obj).sort()) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new ForgeVerifierError('invalid-input', `Clave prohibida en carga canónica: ${key}`);
      }
      const prop = obj[key];
      if (prop !== undefined) {
        sorted[key] = normalizeJsonValue(prop, seen);
      }
    }
    seen.delete(obj);
    return sorted;
  }
  throw new ForgeVerifierError('invalid-input', `Tipo no serializable en carga canónica: ${typeof value}`);
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(normalizeJsonValue(value));
}

export function computeCanonicalSha256(value: unknown): string {
  return createHash('sha256').update(canonicalizeJson(value), 'utf8').digest('hex');
}

export function computePackageDiff(
  previousFileSha256s: Readonly<Record<string, string>> | null,
  nextFileSha256s: Readonly<Record<string, string>>,
): ForgePackageDiffEntry[] {
  const prev = previousFileSha256s ?? {};
  const allPaths = new Set<string>([...Object.keys(prev), ...Object.keys(nextFileSha256s)]);
  const entries: ForgePackageDiffEntry[] = [];
  for (const relPath of [...allPaths].sort()) {
    if (FORBIDDEN_KEYS.has(relPath)) {
      throw new ForgeVerifierError('invalid-input', `Ruta prohibida en diff de paquete: ${relPath}`);
    }
    const prevHash = Object.prototype.hasOwnProperty.call(prev, relPath) ? prev[relPath]! : null;
    const nextHash = Object.prototype.hasOwnProperty.call(nextFileSha256s, relPath) ? nextFileSha256s[relPath]! : null;
    if (prevHash === null && nextHash !== null) {
      entries.push({ path: relPath, change: 'added', previousSha256: null, nextSha256: nextHash });
    } else if (prevHash !== null && nextHash === null) {
      entries.push({ path: relPath, change: 'removed', previousSha256: prevHash, nextSha256: null });
    } else if (prevHash !== null && nextHash !== null && prevHash !== nextHash) {
      entries.push({ path: relPath, change: 'modified', previousSha256: prevHash, nextSha256: nextHash });
    }
  }
  return entries;
}

function validateAttestationPayload(payload: ForgeVerifierAttestationPayload): void {
  if (!isPlainRecord(payload) || payload.schemaVersion !== 1) {
    throw new ForgeVerifierError('invalid-input', 'Payload de atestación inválido.');
  }
  if (
    !isNonEmptyString(payload.attestationId) ||
    !isNonEmptyString(payload.verifierId) ||
    !isNonEmptyString(payload.keyId) ||
    FORBIDDEN_KEYS.has(payload.keyId) ||
    !isNonEmptyString(payload.authorAgentId) ||
    !isNonEmptyString(payload.acquisitionId) ||
    !isNonEmptyString(payload.capabilityId) ||
    !isNonEmptyString(payload.version) ||
    typeof payload.packageSha256 !== 'string' ||
    !SHA256_RE.test(payload.packageSha256) ||
    !isPlainRecord(payload.fileSha256s) ||
    Object.keys(payload.fileSha256s).length === 0 ||
    !isNonEmptyString(payload.qaRunId) ||
    payload.qaPassed !== true ||
    payload.mandatoryChecksPassed !== true ||
    !isPlainRecord(payload.effectivePermissions) ||
    !Array.isArray(payload.diffEntries) ||
    !isValidIsoTimestamp(payload.issuedAt) ||
    !isValidIsoTimestamp(payload.expiresAt)
  ) {
    throw new ForgeVerifierError('invalid-input', 'Campos obligatorios inválidos en la atestación del verificador.');
  }
  for (const [k, v] of Object.entries(payload.fileSha256s)) {
    if (FORBIDDEN_KEYS.has(k) || !isNonEmptyString(k) || typeof v !== 'string' || !SHA256_RE.test(v)) {
      throw new ForgeVerifierError('invalid-input', `Digest de archivo inválido en atestación: ${k}`);
    }
  }
  for (const entry of payload.diffEntries) {
    if (
      !isPlainRecord(entry) ||
      !isNonEmptyString(entry.path) ||
      (entry.change !== 'added' && entry.change !== 'modified' && entry.change !== 'removed') ||
      (entry.previousSha256 !== null && (typeof entry.previousSha256 !== 'string' || !SHA256_RE.test(entry.previousSha256))) ||
      (entry.nextSha256 !== null && (typeof entry.nextSha256 !== 'string' || !SHA256_RE.test(entry.nextSha256)))
    ) {
      throw new ForgeVerifierError('invalid-input', 'Entrada de diff inválida en la atestación.');
    }
  }
  if (Date.parse(payload.expiresAt) <= Date.parse(payload.issuedAt)) {
    throw new ForgeVerifierError('invalid-input', 'La fecha de expiración de la atestación debe ser posterior a issuedAt.');
  }
  if (payload.verifierId.trim().toLowerCase() === payload.authorAgentId.trim().toLowerCase()) {
    throw new ForgeVerifierError('author-conflict', 'El verificador independiente debe ser distinto al agente autor.');
  }
  const perms = payload.effectivePermissions as CapabilityPermissionsSpec;
  if (
    !Array.isArray(perms.files) ||
    !perms.files.every(isNonEmptyString) ||
    !Array.isArray(perms.processes) ||
    !perms.processes.every(isNonEmptyString) ||
    !Array.isArray(perms.network) ||
    !perms.network.every(isNonEmptyString) ||
    !Array.isArray(perms.accounts) ||
    !perms.accounts.every(isNonEmptyString)
  ) {
    throw new ForgeVerifierError('invalid-input', 'Estructura de effectivePermissions inválida en la atestación.');
  }
  if (perms.allowPrivilegeEscalation !== false || perms.allowPowerControl !== false) {
    throw new ForgeVerifierError('scope-mismatch', 'Las permisos efectivos de la atestación violan las restricciones de seguridad.');
  }
}

export function signForgeAttestation(
  payload: ForgeVerifierAttestationPayload,
  privateKeyPem: string,
): SignedForgeAttestation {
  validateAttestationPayload(payload);
  if (typeof privateKeyPem !== 'string' || !privateKeyPem.trim() || privateKeyPem.includes('\0')) {
    throw new ForgeVerifierError('invalid-input', 'Llave de firma obligatoria.');
  }
  const normalizedPayload = structuredClone(payload);
  const canonicalPayload = canonicalizeJson(normalizedPayload);
  const payloadSha256 = createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
  let signatureBase64: string;
  try {
    const privKey = createPrivateKey(privateKeyPem);
    if (privKey.asymmetricKeyType !== 'ed25519') {
      throw new ForgeVerifierError('invalid-signature', 'La llave privada del verificador debe ser Ed25519.');
    }
    signatureBase64 = sign(null, Buffer.from(canonicalPayload, 'utf8'), privKey).toString('base64');
  } catch (error) {
    if (error instanceof ForgeVerifierError) throw error;
    throw new ForgeVerifierError(
      'invalid-signature',
      `No se pudo firmar la atestación Ed25519: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    payload: normalizedPayload,
    signatureAlgorithm: 'ed25519',
    signatureBase64,
    payloadSha256,
  };
}

export function verifyForgeAttestation(
  signed: SignedForgeAttestation,
  trustedPublicKeysByKeyId: TrustedPublicKeyMap,
  now: Date = new Date(),
): ForgeVerifierAttestationPayload {
  if (
    !isPlainRecord(signed) ||
    signed.signatureAlgorithm !== 'ed25519' ||
    !isNonEmptyString(signed.signatureBase64) ||
    typeof signed.payloadSha256 !== 'string' ||
    !SHA256_RE.test(signed.payloadSha256)
  ) {
    throw new ForgeVerifierError('invalid-signature', 'Estructura de atestación firmada inválida.');
  }
  validateAttestationPayload(signed.payload);

  if (
    !isPlainRecord(trustedPublicKeysByKeyId) ||
    !Object.prototype.hasOwnProperty.call(trustedPublicKeysByKeyId, signed.payload.keyId)
  ) {
    throw new ForgeVerifierError('invalid-signature', `Llave pública desconocida para keyId "${signed.payload.keyId}".`);
  }
  const publicKeyPem = trustedPublicKeysByKeyId[signed.payload.keyId];
  if (typeof publicKeyPem !== 'string' || !/^-----BEGIN PUBLIC KEY-----[a-zA-Z0-9+/=\r\n]+-----END PUBLIC KEY-----$/.test(publicKeyPem.trim())) {
    throw new ForgeVerifierError('invalid-signature', `Llave pública inválida para keyId "${signed.payload.keyId}".`);
  }

  const canonicalPayload = canonicalizeJson(signed.payload);
  const actualPayloadSha256 = createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
  if (actualPayloadSha256 !== signed.payloadSha256) {
    throw new ForgeVerifierError('hash-mismatch', 'El payloadSha256 de la atestación no coincide con su contenido.');
  }

  let validSig = false;
  try {
    const pubKey = createPublicKey(publicKeyPem);
    if (pubKey.asymmetricKeyType !== 'ed25519') {
      throw new ForgeVerifierError('invalid-signature', 'La llave pública del verificador debe ser Ed25519.');
    }
    validSig = verify(
      null,
      Buffer.from(canonicalPayload, 'utf8'),
      pubKey,
      Buffer.from(signed.signatureBase64, 'base64'),
    );
  } catch (error) {
    if (error instanceof ForgeVerifierError) throw error;
    validSig = false;
  }
  if (!validSig) {
    throw new ForgeVerifierError('invalid-signature', 'Firma Ed25519 inválida en la atestación del verificador.');
  }

  const issuedMs = Date.parse(signed.payload.issuedAt);
  const expiresMs = Date.parse(signed.payload.expiresAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs) || expiresMs <= issuedMs || nowMs < issuedMs || nowMs >= expiresMs) {
    throw new ForgeVerifierError('expired-attestation', 'La atestación del verificador expiró o aún no es vigente.');
  }

  return structuredClone(signed.payload);
}

interface PersistedActivationGateState {
  format: typeof STATE_FORMAT;
  version: 1;
  updatedAt: string | null;
  attestations: SignedForgeAttestation[];
  approvals: HumanActivationApproval[];
  activations: ForgeActivationAuditEntry[];
}

export interface ForgeActivationGateServiceOptions {
  now?: () => Date;
}

/** El ejecutor histórico consume un JSON único, no el directorio de un módulo Node.
 * Se firma el SHA-256 de esos bytes. El JSON incluye las huellas de todas sus fuentes. */
export function isolatedPackageEvidence(
  kind: 'catalog' | 'isolated-json',
  run: Pick<ForgeRunApproval, 'packageId' | 'version' | 'packageSha256' | 'sources'>,
) {
  const fileSha256s = { 'package.json': run.packageSha256 };
  const effectivePermissions: CapabilityPermissionsSpec = {
    files: ['payload.json'], processes: kind === 'catalog' ? ['powershell.exe', 'cscript.exe'] : ['powershell.exe'],
    network: run.sources.map(source => source.url), accounts: [],
    allowPrivilegeEscalation: false, allowPowerControl: false,
  };
  return {
    acquisitionId: `${kind}:${run.packageId}`, capabilityId: run.packageId, version: run.version,
    packageSha256: run.packageSha256, fileSha256s, effectivePermissions,
    diffEntries: computePackageDiff(null, fileSha256s),
  };
}

export class ForgeActivationGateService {
  readonly dataRoot: string;
  readonly forgeDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: ForgeActivationGateServiceOptions = {}) {
    if (
      typeof dataRoot !== 'string' ||
      !isLocalAbsolutePath(dataRoot.trim()) ||
      /[\0\r\n]/.test(dataRoot) ||
      dataRoot.trim().split(/[/\\]+/).includes('..')
    ) {
      throw new ForgeVerifierError('unsafe-path', 'dataRoot debe ser una ruta local absoluta válida.');
    }
    const rawRoot = dataRoot.trim();
    const resolvedRoot = resolve(rawRoot);
    try {
      assertNoSymlinkSegments(rawRoot, { allowMissingSuffix: true });
      assertNoSymlinkSegments(resolvedRoot, { allowMissingSuffix: true });
      ensurePlainDirectory(resolvedRoot);
    } catch (error) {
      throw new ForgeVerifierError(
        'unsafe-path',
        `dataRoot inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.dataRoot = resolvedRoot;
    this.forgeDir = join(this.dataRoot, 'forge');
    this.statePath = join(this.forgeDir, 'activation-gate-v1.json');
    this.now = options.now ?? (() => new Date());
    try {
      ensurePlainDirectory(this.forgeDir);
    } catch (error) {
      throw new ForgeVerifierError(
        'unsafe-path',
        `No se pudo preparar directorio FORJA: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private defaultState(): PersistedActivationGateState {
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: null,
      attestations: [],
      approvals: [],
      activations: [],
    };
  }

  private isValidStoredApproval(entry: unknown): entry is HumanActivationApproval {
    if (!isPlainRecord(entry)) return false;
    return (
      isNonEmptyString(entry.approvalId) &&
      isNonEmptyString(entry.approvedBy) &&
      isValidIsoTimestamp(entry.approvedAt) &&
      isNonEmptyString(entry.capabilityId) &&
      isNonEmptyString(entry.version) &&
      typeof entry.packageSha256 === 'string' &&
      SHA256_RE.test(entry.packageSha256) &&
      isNonEmptyString(entry.attestationId) &&
      typeof entry.attestationPayloadSha256 === 'string' &&
      SHA256_RE.test(entry.attestationPayloadSha256) &&
      typeof entry.effectivePermissionsSha256 === 'string' &&
      SHA256_RE.test(entry.effectivePermissionsSha256) &&
      typeof entry.rollbackPlanConfirmed === 'boolean' &&
      (entry.note === null || typeof entry.note === 'string')
    );
  }

  private isValidStoredActivation(entry: unknown): entry is ForgeActivationAuditEntry {
    if (!isPlainRecord(entry)) return false;
    return (
      isNonEmptyString(entry.activationId) &&
      isNonEmptyString(entry.capabilityId) &&
      isNonEmptyString(entry.version) &&
      typeof entry.packageSha256 === 'string' &&
      SHA256_RE.test(entry.packageSha256) &&
      isNonEmptyString(entry.attestationId) &&
      typeof entry.attestationPayloadSha256 === 'string' &&
      SHA256_RE.test(entry.attestationPayloadSha256) &&
      isNonEmptyString(entry.approvalId) &&
      isNonEmptyString(entry.approvedBy) &&
      isNonEmptyString(entry.verifierId) &&
      isValidIsoTimestamp(entry.activatedAt)
    );
  }

  private loadState(): PersistedActivationGateState {
    try {
      assertNoSymlinkSegments(this.dataRoot, { allowMissingSuffix: false });
      assertPlainDirectory(this.dataRoot);
      assertNoSymlinkSegments(this.forgeDir, { allowMissingSuffix: false });
      assertPlainDirectory(this.forgeDir);
    } catch (error) {
      throw new ForgeVerifierError(
        'unsafe-path',
        `Directorio de activación inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let raw: Buffer;
    try {
      raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.forgeDir });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') return this.defaultState();
      if (code === 'ERR_FILE_TOO_LARGE') {
        throw new ForgeVerifierError('incompatible-store', 'El estado de la compuerta de activación excede el tamaño máximo.');
      }
      throw new ForgeVerifierError(
        'unsafe-path',
        `Archivo de compuerta de activación inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ForgeVerifierError('incompatible-store', 'Estado de la compuerta de activación ilegible.');
    }
    if (!isPlainRecord(parsed)) {
      throw new ForgeVerifierError('incompatible-store', 'Estado de la compuerta de activación incompatible.');
    }
    if (
      parsed.format !== STATE_FORMAT ||
      parsed.version !== 1 ||
      (parsed.updatedAt !== null && !isValidIsoTimestamp(parsed.updatedAt)) ||
      !Array.isArray(parsed.attestations) ||
      !Array.isArray(parsed.approvals) ||
      !Array.isArray(parsed.activations)
    ) {
      throw new ForgeVerifierError('incompatible-store', 'Esquema inválido en activation-gate-v1.json.');
    }

    const seenAttIds = new Set<string>();
    for (const att of parsed.attestations) {
      if (
        !isPlainRecord(att) ||
        att.signatureAlgorithm !== 'ed25519' ||
        !isNonEmptyString(att.signatureBase64) ||
        typeof att.payloadSha256 !== 'string' ||
        !SHA256_RE.test(att.payloadSha256)
      ) {
        throw new ForgeVerifierError('incompatible-store', 'Atestación almacenada corrupta en activation-gate-v1.json.');
      }
      try {
        validateAttestationPayload(att.payload as unknown as ForgeVerifierAttestationPayload);
        if (computeCanonicalSha256(att.payload) !== att.payloadSha256) {
          throw new ForgeVerifierError('incompatible-store', 'Hash de atestación alterado en activation-gate-v1.json.');
        }
      } catch {
        throw new ForgeVerifierError('incompatible-store', 'Atestación inválida o alterada en activation-gate-v1.json.');
      }
      const attId = (att.payload as unknown as ForgeVerifierAttestationPayload).attestationId;
      if (seenAttIds.has(attId)) {
        throw new ForgeVerifierError('incompatible-store', 'ID de atestación duplicado en activation-gate-v1.json.');
      }
      seenAttIds.add(attId);
    }

    const seenAppIds = new Set<string>();
    for (const app of parsed.approvals) {
      if (!this.isValidStoredApproval(app) || seenAppIds.has(app.approvalId)) {
        throw new ForgeVerifierError('incompatible-store', 'Aprobación almacenada inválida o duplicada.');
      }
      seenAppIds.add(app.approvalId);
    }

    const seenActIds = new Set<string>();
    for (const act of parsed.activations) {
      if (!this.isValidStoredActivation(act) || seenActIds.has(act.activationId)) {
        throw new ForgeVerifierError('incompatible-store', 'Registro de activación inválido o duplicado.');
      }
      seenActIds.add(act.activationId);
    }

    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: (parsed.updatedAt as string | null) ?? null,
      attestations: parsed.attestations as SignedForgeAttestation[],
      approvals: parsed.approvals as HumanActivationApproval[],
      activations: parsed.activations as ForgeActivationAuditEntry[],
    };
  }

  private saveState(state: PersistedActivationGateState): void {
    state.updatedAt = this.nowIso();
    writeProjectState(this.statePath, state);
  }

  async getSnapshot(): Promise<ForgeActivationGateSnapshot> {
    const state = this.loadState();
    return structuredClone({
      schemaVersion: 1,
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      attestations: state.attestations,
      approvals: state.approvals,
      activations: state.activations,
    });
  }

  async recordAttestation(
    signed: SignedForgeAttestation,
    trustedKeys: TrustedPublicKeyMap,
  ): Promise<SignedForgeAttestation> {
    verifyForgeAttestation(signed, trustedKeys, this.now());
    const state = this.loadState();
    const existing = state.attestations.find(a => a.payload.attestationId === signed.payload.attestationId);
    if (existing) {
      if (!isDeepStrictEqual(existing, signed)) {
        throw new ForgeVerifierError('incompatible-store', 'Ya existe una atestación distinta con el mismo attestationId.');
      }
      return structuredClone(existing);
    }
    const stored = structuredClone(signed);
    state.attestations.push(stored);
    this.saveState(state);
    return structuredClone(stored);
  }

  /** La aprobación nativa del proyecto y la entrada se solicita aparte para estas ejecuciones. */
  requireIsolatedAttestation(expected: ReturnType<typeof isolatedPackageEvidence>, keys: TrustedPublicKeyMap): string {
    const now = this.now();
    for (const signed of this.loadState().attestations.reverse()) {
      const payload = signed.payload;
      if (payload.acquisitionId !== expected.acquisitionId || payload.capabilityId !== expected.capabilityId ||
          payload.version !== expected.version || payload.packageSha256 !== expected.packageSha256 ||
          !isDeepStrictEqual(payload.fileSha256s, expected.fileSha256s) ||
          !isDeepStrictEqual(payload.effectivePermissions, expected.effectivePermissions) ||
          !isDeepStrictEqual(payload.diffEntries, expected.diffEntries)) continue;
      verifyForgeAttestation(signed, keys, now);
      return signed.payloadSha256;
    }
    throw new ForgeVerifierError('invalid-signature', 'Se requiere la firma Ed25519 del paquete exacto y sus permisos antes de ejecutarlo.');
  }

  async recordHumanApproval(
    input: RecordHumanApprovalInput,
    trustedKeys: TrustedPublicKeyMap,
    expectedPayloadSha256?: string,
  ): Promise<HumanActivationApproval> {
    if (!isPlainRecord(input) || !isNonEmptyString(input.attestationId) || !isNonEmptyString(input.approvedBy)) {
      throw new ForgeVerifierError('invalid-input', 'attestationId y approvedBy son obligatorios para aprobar activación.');
    }
    if (input.rollbackPlanConfirmed !== true) {
      throw new ForgeVerifierError('invalid-input', 'El usuario debe confirmar el plan de rollback antes de aprobar.');
    }
    if (input.note !== undefined && input.note !== null && (typeof input.note !== 'string' || /[\0\r\n]/.test(input.note))) {
      throw new ForgeVerifierError('invalid-input', 'La nota de aprobación contiene caracteres inválidos.');
    }

    const state = this.loadState();
    const storedAtt = state.attestations.find(a => a.payload.attestationId === input.attestationId);
    if (!storedAtt) {
      throw new ForgeVerifierError('not-found', `No existe la atestación "${input.attestationId}".`);
    }
    const payload = verifyForgeAttestation(storedAtt, trustedKeys, this.now());
    if (expectedPayloadSha256 !== undefined && storedAtt.payloadSha256 !== expectedPayloadSha256) {
      throw new ForgeVerifierError('approval-invalidated', 'La atestación cambió durante la revisión.');
    }

    const approval: HumanActivationApproval = {
      approvalId: `app-${randomUUID()}`,
      approvedBy: input.approvedBy.trim(),
      approvedAt: this.nowIso(),
      capabilityId: payload.capabilityId,
      version: payload.version,
      packageSha256: payload.packageSha256,
      attestationId: payload.attestationId,
      attestationPayloadSha256: storedAtt.payloadSha256,
      effectivePermissionsSha256: computeCanonicalSha256(payload.effectivePermissions),
      rollbackPlanConfirmed: true,
      note: input.note ? input.note.trim() : null,
    };

    state.approvals.push(approval);
    this.saveState(state);
    return structuredClone(approval);
  }

  /** Relee la evidencia en cada transición. Un estado «active» por sí solo no autoriza ejecución. */
  requireReleaseApproval(
    release: CapabilityReleaseRecord, approvalId: string, trustedKeys: TrustedPublicKeyMap,
    previousFiles?: Record<string, string> | null,
  ): NonNullable<CapabilityReleaseRecord['verification']> {
    const state = this.loadState();
    const approval = state.approvals.find(item => item.approvalId === approvalId);
    const signed = state.attestations.find(item => item.payload.attestationId === approval?.attestationId);
    if (!approval || !signed) {
      throw new ForgeVerifierError('approval-invalidated', 'Falta la atestación o su aprobación humana.');
    }
    const now = this.now();
    const payload = verifyForgeAttestation(signed, trustedKeys, now);
    const { identity, distribution, permissions, qaEvidence } = release.manifest;
    if (identity.id !== payload.capabilityId || identity.version !== payload.version ||
        distribution.packageSha256 !== payload.packageSha256 ||
        !isDeepStrictEqual(distribution.fileSha256s, payload.fileSha256s) ||
        !isDeepStrictEqual(permissions, payload.effectivePermissions) ||
        qaEvidence.runId !== payload.qaRunId || !qaEvidence.passed || !qaEvidence.mandatoryChecksPassed ||
        qaEvidence.examinedVersion !== payload.version || qaEvidence.examinedPackageSha256 !== payload.packageSha256 ||
        (previousFiles !== undefined && !isDeepStrictEqual(payload.diffEntries, computePackageDiff(previousFiles, payload.fileSha256s)))) {
      throw new ForgeVerifierError('scope-mismatch', 'El paquete, los permisos o las pruebas no coinciden con la versión firmada.');
    }
    const approvedAt = Date.parse(approval.approvedAt);
    const activatedAt = Date.parse(release.approvedAt ?? '');
    if (approval.approvedBy !== release.approvedBy || !approval.rollbackPlanConfirmed ||
        approval.capabilityId !== payload.capabilityId || approval.version !== payload.version ||
        approval.packageSha256 !== payload.packageSha256 || approval.attestationPayloadSha256 !== signed.payloadSha256 ||
        approval.effectivePermissionsSha256 !== computeCanonicalSha256(permissions) ||
        !Number.isFinite(activatedAt) || approvedAt < Date.parse(payload.issuedAt) ||
        approvedAt > activatedAt || activatedAt > now.getTime()) {
      throw new ForgeVerifierError('approval-invalidated', 'La aprobación humana no corresponde a la versión firmada.');
    }
    return { approvalId, approvalSha256: computeCanonicalSha256({ approval, manifest: release.manifest }) };
  }

  private collectAlignmentReasons(params: {
    proposal: ActivationProposal;
    expectedDiff: ForgePackageDiffEntry[];
    attestation: SignedForgeAttestation | null;
    approval: HumanActivationApproval | null;
    trustedKeys: TrustedPublicKeyMap;
    now: Date;
  }): { reasons: string[]; firstErrorCode: ForgeVerifierErrorCode | null; approvalReady: boolean } {
    const { proposal, expectedDiff, attestation, approval, trustedKeys, now } = params;
    const reasons: string[] = [];
    let firstErrorCode: ForgeVerifierErrorCode | null = null;
    const addReason = (code: ForgeVerifierErrorCode, msg: string) => {
      if (!firstErrorCode) firstErrorCode = code;
      reasons.push(msg);
    };

    if (proposal.releaseStatus !== 'verified') {
      addReason('invalid-input', `La propuesta debe estar en estado verified (actual: ${proposal.releaseStatus}).`);
    }
    if (!isNonEmptyString(proposal.rollbackStrategy) || !isNonEmptyString(proposal.disableStrategy)) {
      addReason('invalid-input', 'Faltan estrategias obligatorias de desactivación o rollback.');
    }
    if (
      proposal.manifest.identity.id !== proposal.capabilityId ||
      proposal.manifest.identity.version !== proposal.version ||
      !isDeepStrictEqual(proposal.manifest.provenance, proposal.origin) ||
      !isDeepStrictEqual(proposal.manifest.licensing, proposal.licensing) ||
      proposal.manifest.lifecycle.rollbackStrategy !== proposal.rollbackStrategy ||
      proposal.manifest.lifecycle.disableStrategy !== proposal.disableStrategy ||
      proposal.manifest.lifecycle.previousSafeVersion !== proposal.previousSafeVersion
    ) {
      addReason('approval-invalidated', 'El manifiesto de la propuesta diverge de los metadatos declarados.');
    }
    if (!isDeepStrictEqual(proposal.manifest.permissions, proposal.effectivePermissions)) {
      addReason('scope-mismatch', 'Los permisos del manifiesto no coinciden con effectivePermissions de la propuesta.');
    }
    if (
      !proposal.manifest.qaEvidence.passed ||
      !proposal.manifest.qaEvidence.mandatoryChecksPassed ||
      proposal.manifest.qaEvidence.examinedVersion !== proposal.version ||
      proposal.manifest.qaEvidence.examinedPackageSha256 !== proposal.digests.packageSha256 ||
      proposal.manifest.qaEvidence.runId !== proposal.runId
    ) {
      addReason('invalid-input', 'La evidencia de QA obligatorio no corresponde exactamente a la versión, corrida y huella.');
    }

    if (!attestation) {
      addReason('invalid-signature', 'Falta la atestación firmada del verificador independiente.');
    } else {
      let verifiedPayload: ForgeVerifierAttestationPayload | null = null;
      try {
        verifiedPayload = verifyForgeAttestation(attestation, trustedKeys, now);
      } catch (error) {
        if (error instanceof ForgeVerifierError) {
          addReason(error.code, error.message);
        } else {
          addReason('invalid-signature', 'Error verificando la atestación.');
        }
      }
      if (verifiedPayload) {
        if (
          verifiedPayload.acquisitionId !== proposal.acquisitionId ||
          verifiedPayload.capabilityId !== proposal.capabilityId ||
          verifiedPayload.version !== proposal.version ||
          verifiedPayload.qaRunId !== proposal.runId
        ) {
          addReason('scope-mismatch', 'La atestación no corresponde a la adquisición, capacidad, versión o corrida de QA.');
        }
        if (
          verifiedPayload.packageSha256 !== proposal.digests.packageSha256 ||
          !isDeepStrictEqual(verifiedPayload.fileSha256s, proposal.digests.fileSha256s) ||
          !isDeepStrictEqual(verifiedPayload.diffEntries, expectedDiff)
        ) {
          addReason('hash-mismatch', 'Las huellas SHA-256 o el diff de la atestación no coinciden con la propuesta.');
        }
        if (
          !isDeepStrictEqual(verifiedPayload.effectivePermissions, proposal.effectivePermissions) ||
          !isDeepStrictEqual(verifiedPayload.effectivePermissions, proposal.manifest.permissions)
        ) {
          addReason('scope-mismatch', 'Los permisos efectivos de la atestación difieren de los de la propuesta o manifiesto.');
        }
      }
    }

    const approvalReady = reasons.length === 0;
    if (!approval) {
      addReason('approval-invalidated', 'Falta la aprobación humana vinculada a la versión y huella.');
    } else {
      if (
        !isNonEmptyString(approval.approvalId) ||
        !isValidIsoTimestamp(approval.approvedAt) ||
        !isNonEmptyString(approval.approvedBy) ||
        approval.rollbackPlanConfirmed !== true
      ) {
        addReason('approval-invalidated', 'La aprobación humana está incompleta o sin plan de rollback confirmado.');
      }
      if (
        approval.capabilityId !== proposal.capabilityId ||
        approval.version !== proposal.version ||
        approval.packageSha256 !== proposal.digests.packageSha256
      ) {
        addReason('approval-invalidated', 'La aprobación humana quedó invalidada por cambio de versión o paquete.');
      }
      const expectedPermsHash = computeCanonicalSha256(proposal.manifest.permissions);
      if (approval.effectivePermissionsSha256 !== expectedPermsHash) {
        addReason('scope-mismatch', 'Los permisos efectivos cambiaron respecto a la aprobación humana.');
      }
      if (
        attestation &&
        (approval.attestationId !== attestation.payload.attestationId ||
          approval.attestationPayloadSha256 !== attestation.payloadSha256)
      ) {
        addReason('approval-invalidated', 'La aprobación no coincide con la atestación del verificador.');
      }
    }

    return { reasons, firstErrorCode, approvalReady };
  }

  buildReviewPacket(params: {
    proposal: ActivationProposal;
    previousRelease?: CapabilityReleaseRecord | null;
    attestation: SignedForgeAttestation | null;
    approval?: HumanActivationApproval | null;
    trustedKeys: TrustedPublicKeyMap;
    now?: Date;
  }): ForgeActivationReviewPacket {
    const { proposal, previousRelease = null, attestation, approval = null, trustedKeys, now = this.now() } = params;
    const expectedDiff = computePackageDiff(
      previousRelease ? previousRelease.manifest.distribution.fileSha256s : null,
      proposal.digests.fileSha256s,
    );
    const { reasons, approvalReady } = this.collectAlignmentReasons({
      proposal,
      expectedDiff,
      attestation,
      approval,
      trustedKeys,
      now,
    });

    return {
      acquisitionId: proposal.acquisitionId,
      capabilityId: proposal.capabilityId,
      version: proposal.version,
      strategy: proposal.strategy,
      origin: structuredClone(proposal.origin),
      licensing: structuredClone(proposal.licensing),
      diffEntries: expectedDiff,
      effectivePermissions: structuredClone(proposal.effectivePermissions),
      qaSummary: structuredClone(proposal.manifest.qaEvidence),
      digests: structuredClone(proposal.digests),
      rollbackStrategy: proposal.rollbackStrategy,
      disableStrategy: proposal.disableStrategy,
      previousSafeVersion: proposal.previousSafeVersion,
      attestation: attestation ? structuredClone(attestation) : null,
      approval: approval ? structuredClone(approval) : null,
      approvalReady,
      activationReady: reasons.length === 0,
      blockingReasons: reasons,
    };
  }

  async verifyAndActivate(params: {
    registry: ForgeManifestRegistry;
    proposal: ActivationProposal;
    previousRelease?: CapabilityReleaseRecord | null;
    packageDir: string;
    attestation: SignedForgeAttestation;
    approval: HumanActivationApproval;
    trustedKeys: TrustedPublicKeyMap;
  }): Promise<VerifyAndActivateResult> {
    const { registry, proposal, previousRelease = null, packageDir, attestation, approval, trustedKeys } = params;
    const opNow = this.now();

    // 1. Validar almacén fail-closed y exigir atestación/aprobación persistidas ANTES de tocar el registro
    const state = this.loadState();
    const persistedAtt = state.attestations.find(a => a.payload.attestationId === attestation?.payload?.attestationId);
    const persistedApp = state.approvals.find(a => a.approvalId === approval?.approvalId);
    if (!persistedAtt || !isDeepStrictEqual(persistedAtt, attestation) || !persistedApp || !isDeepStrictEqual(persistedApp, approval)) {
      throw new ForgeVerifierError(
        'approval-invalidated',
        'La atestación y aprobación humana deben estar previamente registradas y sin alterar en la compuerta de activación.',
      );
    }

    // 2. Verificar firma independiente Ed25519 con un único instante opNow
    const verifiedPayload = verifyForgeAttestation(attestation, trustedKeys, opNow);

    // 3. Validar manifiesto y permisos persistidos en ForgeManifestRegistry (evita sobrescritura de manifiesto con mismos bytes)
    const regSnapshot = await registry.getSnapshot();
    const entry = regSnapshot.capabilities.find(c => c.id === proposal.capabilityId);
    const targetRelease = entry?.releases.find(r => r.manifest.identity.version === proposal.version);
    if (!targetRelease) {
      throw new ForgeVerifierError('not-found', `Versión ${proposal.capabilityId}@${proposal.version} no registrada en FORJA.`);
    }
    if (targetRelease.status !== 'verified') {
      throw new ForgeVerifierError(
        'approval-invalidated',
        `La versión ${proposal.capabilityId}@${proposal.version} no está en estado verified (actual: ${targetRelease.status}).`,
      );
    }
    if (!isDeepStrictEqual(targetRelease.manifest.permissions, verifiedPayload.effectivePermissions)) {
      throw new ForgeVerifierError(
        'scope-mismatch',
        'Los permisos del manifiesto persistido en el registro difieren de los permisos efectivos atestados.',
      );
    }
    if (!isDeepStrictEqual(targetRelease.manifest, proposal.manifest)) {
      throw new ForgeVerifierError(
        'approval-invalidated',
        'El manifiesto persistido en el registro cambió respecto a la propuesta aprobada.',
      );
    }
    const resolvedPrevious =
      previousRelease ??
      (entry?.activeVersion
        ? entry.releases.find(r => r.manifest.identity.version === entry.activeVersion) ?? null
        : null);

    // 4. Recalcular huella SHA-256 sobre bytes reales en disco
    const liveDigest = computePackageFilesDigest(packageDir, proposal.manifest.distribution.packageFiles);
    if (
      liveDigest.packageSha256 !== proposal.digests.packageSha256 ||
      !isDeepStrictEqual(liveDigest.fileSha256s, proposal.digests.fileSha256s) ||
      liveDigest.packageSha256 !== targetRelease.manifest.distribution.packageSha256 ||
      !isDeepStrictEqual(liveDigest.fileSha256s, targetRelease.manifest.distribution.fileSha256s) ||
      liveDigest.packageSha256 !== verifiedPayload.packageSha256 ||
      !isDeepStrictEqual(liveDigest.fileSha256s, verifiedPayload.fileSha256s)
    ) {
      throw new ForgeVerifierError(
        'hash-mismatch',
        'Los archivos del paquete en disco no coinciden con las huellas atestiguadas; activación abortada.',
      );
    }

    // 5. Verificar alineación completa y construir paquete de revisión en una sola pasada con opNow
    const expectedDiff = computePackageDiff(
      resolvedPrevious ? resolvedPrevious.manifest.distribution.fileSha256s : null,
      proposal.digests.fileSha256s,
    );
    const check = this.collectAlignmentReasons({
      proposal,
      expectedDiff,
      attestation,
      approval,
      trustedKeys,
      now: opNow,
    });
    if (check.reasons.length > 0) {
      throw new ForgeVerifierError(
        check.firstErrorCode ?? 'approval-invalidated',
        check.reasons.join(' '),
      );
    }

    const packet: ForgeActivationReviewPacket = {
      acquisitionId: proposal.acquisitionId,
      capabilityId: proposal.capabilityId,
      version: proposal.version,
      strategy: proposal.strategy,
      origin: structuredClone(proposal.origin),
      licensing: structuredClone(proposal.licensing),
      diffEntries: expectedDiff,
      effectivePermissions: structuredClone(proposal.effectivePermissions),
      qaSummary: structuredClone(proposal.manifest.qaEvidence),
      digests: structuredClone(proposal.digests),
      rollbackStrategy: proposal.rollbackStrategy,
      disableStrategy: proposal.disableStrategy,
      previousSafeVersion: proposal.previousSafeVersion,
      attestation: structuredClone(attestation),
      approval: structuredClone(approval),
      activationReady: true,
      blockingReasons: [],
    };

    // 6. Activar en el registro central de FORJA tras superar todas las comprobaciones
    const activated = await registry.activateRelease({
      approvalId: approval.approvalId,
      capabilityId: proposal.capabilityId,
      version: proposal.version,
      expectedPackageSha256: liveDigest.packageSha256,
      approvedBy: approval.approvedBy,
      packageDir,
    });

    const activatedAt = opNow.toISOString();
    // Las esperas del registro no deben restaurar aprobaciones retiradas ni borrar otras nuevas.
    const latest = this.loadState();
    latest.activations.push({
      activationId: `act-${randomUUID()}`,
      capabilityId: proposal.capabilityId,
      version: proposal.version,
      packageSha256: liveDigest.packageSha256,
      attestationId: verifiedPayload.attestationId,
      attestationPayloadSha256: attestation.payloadSha256,
      approvalId: approval.approvalId,
      approvedBy: approval.approvedBy,
      verifierId: verifiedPayload.verifierId,
      activatedAt,
    });
    latest.updatedAt = activatedAt;
    writeProjectState(this.statePath, latest);

    return {
      release: activated.release,
      reviewPacket: packet,
    };
  }
}
