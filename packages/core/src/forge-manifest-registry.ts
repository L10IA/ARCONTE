import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  CapabilityManifestError,
  capabilityUiExtensionPoints,
  type CapabilityEntrySummary,
  type CapabilityManifest,
  type CapabilityQaEvidenceRef,
  type CapabilityRegistrySnapshot,
  type CapabilityReleaseRecord,
  type CapabilityReleaseStatus,
  type CapabilityUiExtensionPoint,
  type DiskVerificationResult,
  type PackageDigestResult,
} from '../../contracts/src/capability.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import { externalRelease } from './forge-external-catalog.ts';
import type { TrustedPublicKeyMap } from '../../contracts/src/forge-verifier.ts';
import type { ForgeActivationGateService } from './forge-independent-verifier.ts';
import { evaluateCapabilityLicensingAndProvenance } from './license-analyzer.ts';
import {
  assertLocalPath,
  assertNoSymlinkSegments,
  hashBoundedFileByFd,
  isLocalAbsolutePath,
  isPathWithinRoot,
  writeBytesAtomic,
} from './security-primitives.ts';

const STATE_FORMAT = 'arconte-capability-registry' as const;
const MAX_PACKAGE_FILE_BYTES = 64 * 1024 * 1024;
const CAPABILITY_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const VALID_UI_POINTS = new Set<string>(capabilityUiExtensionPoints);
const VALID_ENGINES = new Set(['node', 'powershell', 'cscript', 'python', 'native', 'wasm']);
const VALID_SOURCE_KINDS = new Set([
  'local-workspace',
  'git-repository',
  'archive-file',
  'built-in-forge',
  'imported-untrusted',
]);
const VALID_UPDATE_POLICIES = new Set(['manual-approval', 'pinned-release', 'disabled']);
const VALID_ACTION_EFFECTS = new Set([
  'read-project-files',
  'write-declared-output',
  'process-execution',
  'network-allowlisted',
  'ui-extension',
]);
const VALID_RELEASE_STATUSES = new Set<CapabilityReleaseStatus>([
  'research-only',
  'draft',
  'verified',
  'active',
  'disabled',
  'revoked',
]);
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface PersistedCapabilityRegistry {
  format: typeof STATE_FORMAT;
  version: 1;
  updatedAt: string;
  capabilities: StoredCapabilityEntry[];
}

type InvalidReleaseSummary = NonNullable<CapabilityEntrySummary['invalidReleases']>[number];

interface StoredCapabilityEntry extends CapabilityEntrySummary {
  invalidReleases?: Array<InvalidReleaseSummary & { raw: unknown }>;
}

export interface ForgeManifestRegistryOptions {
  now?: () => Date;
  verification?: {
    gate: ForgeActivationGateService;
    getTrustedKeys: () => TrustedPublicKeyMap;
  };
}

export interface RegisterCapabilityReleaseInput {
  manifest: CapabilityManifest;
  packageDir: string;
}

export interface ActivateCapabilityReleaseInput {
  approvalId?: string;
  capabilityId: string;
  version: string;
  expectedPackageSha256: string;
  approvedBy: string;
  packageDir: string;
}

export interface RollbackCapabilityOptions {
  reason?: string;
  expectedPackageSha256?: string;
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function assertSafeRecordKey(key: string, label: string): void {
  if (FORBIDDEN_RECORD_KEYS.has(key)) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      `Clave reservada no permitida en ${label}: ${key}`,
    );
  }
}

function caseKey(relPath: string): string {
  return process.platform === 'win32' ? relPath.toLowerCase() : relPath;
}

function normalizeRelativePackagePath(rawPath: string): string {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed || trimmed.includes('\0') || trimmed.includes(':') || isAbsolute(trimmed)) {
    throw new CapabilityManifestError(
      'unsafe-path',
      `Ruta relativa inválida en paquete de capacidad: ${String(rawPath)}`,
    );
  }
  const normalized = trimmed.replaceAll('\\', '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some(seg => seg === '.' || seg === '..')) {
    throw new CapabilityManifestError(
      'unsafe-path',
      `La ruta "${rawPath}" no puede contener "." ni "..".`,
    );
  }
  const joined = segments.join('/');
  assertSafeRecordKey(joined, 'packagePath');
  return joined;
}

function validateDeclaredPermissionScope(values: readonly string[], field: string): string[] {
  const cleaned: string[] = [];
  for (const raw of values) {
    const val = raw.trim();
    if (
      !val ||
      val.includes('\0') ||
      val === '*' ||
      val === '**' ||
      val === '*.*' ||
      val.includes('**') ||
      val.startsWith('\\\\') ||
      val.startsWith('//')
    ) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Alcance demasiado amplio o inseguro en ${field}: "${raw}".`,
      );
    }
    const segments = val.replaceAll('\\', '/').split('/');
    if (segments.some(seg => seg === '..')) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `No se permite traversal ".." en ${field}: "${raw}".`,
      );
    }
    if (field === 'permissions.files' && (isAbsolute(val) || /^[a-zA-Z]:/.test(val))) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `permissions.files solo acepta rutas o patrones relativos al alcance autorizado: "${raw}".`,
      );
    }
    cleaned.push(val);
  }
  return cleaned;
}

function assertSafePackageDirectory(packageDir: string): string {
  if (!isLocalAbsolutePath(packageDir)) {
    throw new CapabilityManifestError(
      'unsafe-path',
      `El directorio del paquete debe ser una ruta local absoluta: ${String(packageDir)}`,
    );
  }
  try {
    assertLocalPath(packageDir);
    assertNoSymlinkSegments(packageDir);
    const resolved = resolve(packageDir);
    assertNoSymlinkSegments(resolved);
    assertPlainDirectory(resolved);
    return resolved;
  } catch (error) {
    throw new CapabilityManifestError(
      'unsafe-path',
      error instanceof Error ? error.message : 'Directorio de paquete inseguro.',
    );
  }
}

function resolvePackageEntryPath(safePackageDir: string, rawRelativePath: string): {
  relPath: string;
  absPath: string;
} {
  const relPath = normalizeRelativePackagePath(rawRelativePath);
  const absPath = resolve(safePackageDir, ...relPath.split('/'));
  try {
    assertLocalPath(absPath);
    assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
  } catch (error) {
    throw new CapabilityManifestError(
      'unsafe-path',
      error instanceof Error ? error.message : `Ruta insegura en paquete: ${relPath}`,
    );
  }
  if (!isPathWithinRoot(safePackageDir, absPath)) {
    throw new CapabilityManifestError(
      'unsafe-path',
      `La ruta "${relPath}" escapa del directorio raíz del paquete.`,
    );
  }
  return { relPath, absPath };
}

function computeCanonicalBundleSha256(
  entries: ReadonlyArray<{ relPath: string; size: number; sha256: string }>,
): string {
  const sorted = [...entries].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return sha256Text(JSON.stringify(sorted.map(entry => [entry.relPath, entry.size, entry.sha256])));
}

/**
 * Calcula la huella SHA-256 determinista sobre los bytes reales en disco de todos
 * los archivos declarados en el paquete, rechazando symlinks, junctions, colisiones o escape.
 */
export function computePackageFilesDigest(
  packageDir: string,
  declaredFiles: readonly string[],
  maxTotalBytes = Number.MAX_SAFE_INTEGER,
): PackageDigestResult {
  if (!Array.isArray(declaredFiles) || declaredFiles.length === 0) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'El paquete debe declarar al menos un archivo para calcular su huella SHA-256.',
    );
  }

  const safeDir = assertSafePackageDirectory(packageDir);
  const seen = new Set<string>();
  const fileSha256s: Record<string, string> = {};
  const entries: Array<{ relPath: string; size: number; sha256: string }> = [];
  let totalBytes = 0;

  for (const rawFile of declaredFiles) {
    const { relPath, absPath } = resolvePackageEntryPath(safeDir, rawFile);
    const dedupeKey = caseKey(relPath);
    if (seen.has(dedupeKey)) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Archivo duplicado en distribution.packageFiles: ${relPath}`,
      );
    }
    seen.add(dedupeKey);

    if (!existsSync(absPath)) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `Archivo declarado faltante en el paquete: ${relPath}`,
      );
    }

    const stat = lstatSync(absPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new CapabilityManifestError(
        'unsafe-path',
        `El archivo del paquete debe ser un archivo regular único sin enlaces simbólicos: ${relPath}`,
      );
    }

    const budget = Math.min(MAX_PACKAGE_FILE_BYTES, maxTotalBytes - totalBytes);
    const hashed = hashBoundedFileByFd(absPath, budget, { projectRoot: safeDir });
    Object.defineProperty(fileSha256s, relPath, {
      value: hashed.sha256,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    entries.push({ relPath, size: hashed.size, sha256: hashed.sha256 });
    totalBytes += hashed.size;
  }

  return {
    packageSha256: computeCanonicalBundleSha256(entries),
    fileSha256s,
    totalBytes,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function assertKnownKeys(record: Record<string, unknown>, keys: readonly string[], label: string): void {
  const unknown = Object.keys(record).find(key => !keys.includes(key));
  if (unknown !== undefined) {
    throw new CapabilityManifestError('invalid-manifest', `Clave desconocida en ${label}: ${JSON.stringify(unknown)}.`);
  }
}

function activationDigest(release: CapabilityReleaseRecord): string {
  return sha256Text(JSON.stringify([release.manifest, release.registeredPackageDir, release.approvedBy, release.approvedAt,
    ...(release.verification ? [release.verification] : [])]));
}

function assertActivationDigest(release: CapabilityReleaseRecord): void {
  if (release.activationSha256 !== activationDigest(release)) {
    throw new CapabilityManifestError('hash-mismatch', 'El manifiesto activo no coincide con su aprobación.');
  }
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CapabilityManifestError('invalid-manifest', `Campo obligatorio ausente o vacío: ${label}.`);
  }
  return value.trim();
}

function requireStringArray(value: unknown, label: string, options: { allowEmpty?: boolean } = {}): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new CapabilityManifestError('invalid-manifest', `El campo ${label} debe ser un arreglo de cadenas.`);
  }
  const normalized = value.map(item => item.trim());
  if (normalized.some(item => item.length === 0)) {
    throw new CapabilityManifestError('invalid-manifest', `El campo ${label} contiene elementos vacíos.`);
  }
  if (!options.allowEmpty && normalized.length === 0) {
    throw new CapabilityManifestError('invalid-manifest', `El campo ${label} no puede estar vacío.`);
  }
  return normalized;
}

export function validateQaEvidenceRef(qaRaw: unknown): CapabilityQaEvidenceRef {
  if (!isPlainRecord(qaRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio qaEvidence.');
  }
  const examinedVersion = requireNonEmptyString(qaRaw.examinedVersion, 'qaEvidence.examinedVersion');
  if (!SEMVER_RE.test(examinedVersion)) {
    throw new CapabilityManifestError('invalid-manifest', `qaEvidence.examinedVersion inválida: ${examinedVersion}`);
  }
  const examinedPackageSha256 = requireNonEmptyString(
    qaRaw.examinedPackageSha256,
    'qaEvidence.examinedPackageSha256',
  ).toLowerCase();
  if (!SHA256_RE.test(examinedPackageSha256)) {
    throw new CapabilityManifestError('invalid-manifest', 'qaEvidence.examinedPackageSha256 debe ser SHA-256 hex.');
  }
  if (typeof qaRaw.passed !== 'boolean' || typeof qaRaw.mandatoryChecksPassed !== 'boolean') {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'qaEvidence.passed y qaEvidence.mandatoryChecksPassed deben ser lógicos (true/false).',
    );
  }
  if (!isPlainRecord(qaRaw.artifactSha256s)) {
    throw new CapabilityManifestError('invalid-manifest', 'qaEvidence.artifactSha256s debe ser un objeto.');
  }
  const artifactSha256s: Record<string, string> = {};
  for (const [k, v] of Object.entries(qaRaw.artifactSha256s)) {
    assertSafeRecordKey(k, 'qaEvidence.artifactSha256s');
    if (typeof v !== 'string' || !SHA256_RE.test(v.trim())) {
      throw new CapabilityManifestError('invalid-manifest', `Digest inválido en qaEvidence.artifactSha256s.${k}`);
    }
    artifactSha256s[k] = v.trim().toLowerCase();
  }
  return {
    examinedVersion,
    examinedPackageSha256,
    runId: requireNonEmptyString(qaRaw.runId, 'qaEvidence.runId'),
    passed: qaRaw.passed,
    mandatoryChecksPassed: qaRaw.mandatoryChecksPassed,
    artifactSha256s,
    ...(typeof qaRaw.notes === 'string' && qaRaw.notes.trim() ? { notes: qaRaw.notes.trim() } : {}),
  };
}

/** Valida estrictamente los 10 bloques obligatorios del manifiesto de capacidad (§13.5). */
export function validateCapabilityManifest(rawManifest: unknown): CapabilityManifest {
  if (!isPlainRecord(rawManifest) || rawManifest.schemaVersion !== 1) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'El manifiesto de capacidad requiere schemaVersion: 1.',
    );
  }
  assertKnownKeys(rawManifest, [
    'schemaVersion', 'identity', 'provenance', 'licensing', 'runtime', 'actions', 'permissions',
    'uiExtensions', 'qaEvidence', 'lifecycle', 'distribution',
  ], 'manifest');

  // 1. Identidad, versión y versión del contrato de ARCONTE
  const identityRaw = rawManifest.identity;
  if (!isPlainRecord(identityRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio identity.');
  }
  const id = requireNonEmptyString(identityRaw.id, 'identity.id');
  if (!CAPABILITY_ID_RE.test(id)) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      `Identificador de capacidad inválido (${id}). Usa 2–64 caracteres [a-z0-9._-].`,
    );
  }
  const version = requireNonEmptyString(identityRaw.version, 'identity.version');
  if (!SEMVER_RE.test(version)) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      `Versión semver inválida en identity.version: ${version}`,
    );
  }
  const arconteContractVersion = requireNonEmptyString(
    identityRaw.arconteContractVersion,
    'identity.arconteContractVersion',
  );

  // 2. Procedencia
  const provenanceRaw = rawManifest.provenance;
  if (!isPlainRecord(provenanceRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio provenance.');
  }
  if (
    provenanceRaw.binaryAnalysisOnly !== undefined &&
    typeof provenanceRaw.binaryAnalysisOnly !== 'boolean'
  ) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'provenance.binaryAnalysisOnly debe ser booleano cuando se declare.',
    );
  }
  const sourceKind = requireNonEmptyString(provenanceRaw.sourceKind, 'provenance.sourceKind');
  if (!VALID_SOURCE_KINDS.has(sourceKind)) {
    throw new CapabilityManifestError('invalid-manifest', `sourceKind no soportado: ${sourceKind}`);
  }
  const location = requireNonEmptyString(provenanceRaw.location, 'provenance.location');
  const commitOrHash = requireNonEmptyString(provenanceRaw.commitOrHash, 'provenance.commitOrHash');
  const adaptationMethod = requireNonEmptyString(
    provenanceRaw.adaptationMethod,
    'provenance.adaptationMethod',
  );
  const authors = requireStringArray(provenanceRaw.authors, 'provenance.authors', { allowEmpty: true });

  // 3. Licencias, avisos, atribuciones y dependencias
  const licensingRaw = rawManifest.licensing;
  if (!isPlainRecord(licensingRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio licensing.');
  }
  if (typeof licensingRaw.spdxExpression !== 'string') {
    throw new CapabilityManifestError('invalid-manifest', 'licensing.spdxExpression debe ser cadena.');
  }
  if (typeof licensingRaw.attributionPreserved !== 'boolean') {
    throw new CapabilityManifestError('invalid-manifest', 'licensing.attributionPreserved debe ser booleano.');
  }
  if (typeof licensingRaw.compatibilityResolved !== 'boolean') {
    throw new CapabilityManifestError('invalid-manifest', 'licensing.compatibilityResolved debe ser booleano.');
  }
  const notices = requireStringArray(licensingRaw.notices, 'licensing.notices', { allowEmpty: true });
  if (!Array.isArray(licensingRaw.dependencies)) {
    throw new CapabilityManifestError('invalid-manifest', 'licensing.dependencies debe ser un arreglo.');
  }
  const dependencies = licensingRaw.dependencies.map((dep, idx) => {
    if (!isPlainRecord(dep)) {
      throw new CapabilityManifestError('invalid-manifest', `Dependencia inválida en índice ${idx}.`);
    }
    if (typeof dep.license !== 'string') {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `licensing.dependencies[${idx}].license debe ser cadena.`,
      );
    }
    const depSha =
      dep.sha256 === undefined
        ? undefined
        : (() => {
            const hex = requireNonEmptyString(dep.sha256, `licensing.dependencies[${idx}].sha256`);
            if (!SHA256_RE.test(hex)) {
              throw new CapabilityManifestError('invalid-manifest', `SHA-256 inválido en dependencia ${idx}.`);
            }
            return hex.toLowerCase();
          })();
    return {
      name: requireNonEmptyString(dep.name, `licensing.dependencies[${idx}].name`),
      version: requireNonEmptyString(dep.version, `licensing.dependencies[${idx}].version`),
      license: dep.license.trim(),
      ...(depSha ? { sha256: depSha } : {}),
    };
  });

  // 4. Entrypoint y runtime
  const runtimeRaw = rawManifest.runtime;
  if (!isPlainRecord(runtimeRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio runtime.');
  }
  const entrypoint = normalizeRelativePackagePath(
    requireNonEmptyString(runtimeRaw.entrypoint, 'runtime.entrypoint'),
  );
  const engine = requireNonEmptyString(runtimeRaw.engine, 'runtime.engine');
  if (!VALID_ENGINES.has(engine)) {
    throw new CapabilityManifestError('invalid-manifest', `runtime.engine no soportado: ${engine}`);
  }
  const platforms = requireStringArray(runtimeRaw.platforms, 'runtime.platforms');
  const runtimeVersionRange = requireNonEmptyString(
    runtimeRaw.runtimeVersionRange,
    'runtime.runtimeVersionRange',
  );
  if (!isPlainRecord(runtimeRaw.compatibleDependencies)) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'runtime.compatibleDependencies debe ser un objeto.',
    );
  }
  const compatibleDependencies: Record<string, string> = {};
  for (const [k, v] of Object.entries(runtimeRaw.compatibleDependencies)) {
    assertSafeRecordKey(k, 'runtime.compatibleDependencies');
    if (typeof v !== 'string' || !v.trim()) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Versión compatible inválida para dependencia de runtime ${k}.`,
      );
    }
    compatibleDependencies[k] = v.trim();
  }

  // 5. Acciones, esquemas de entrada/salida y efectos
  if (!Array.isArray(rawManifest.actions) || rawManifest.actions.length === 0) {
    throw new CapabilityManifestError('invalid-manifest', 'El bloque actions debe declarar al menos una acción.');
  }
  const seenActions = new Set<string>();
  const actions = rawManifest.actions.map((actionRaw, idx) => {
    if (!isPlainRecord(actionRaw)) {
      throw new CapabilityManifestError('invalid-manifest', `Acción inválida en índice ${idx}.`);
    }
    assertKnownKeys(actionRaw, ['id', 'description', 'inputSchema', 'outputSchema', 'effects'], `actions[${idx}]`);
    const actionId = requireNonEmptyString(actionRaw.id, `actions[${idx}].id`);
    if (seenActions.has(actionId)) {
      throw new CapabilityManifestError('invalid-manifest', `Acción duplicada en manifiesto: ${actionId}`);
    }
    seenActions.add(actionId);
    if (!isPlainRecord(actionRaw.inputSchema) || !isPlainRecord(actionRaw.outputSchema)) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `La acción ${actionId} requiere esquemas inputSchema y outputSchema.`,
      );
    }
    const effects = requireStringArray(actionRaw.effects, `actions[${idx}].effects`);
    for (const effect of effects) {
      if (!VALID_ACTION_EFFECTS.has(effect)) {
        throw new CapabilityManifestError(
          'invalid-manifest',
          `Efecto no soportado en acción ${actionId}: ${effect}`,
        );
      }
    }
    return {
      id: actionId,
      description: requireNonEmptyString(actionRaw.description, `actions[${idx}].description`),
      inputSchema: structuredClone(actionRaw.inputSchema),
      outputSchema: structuredClone(actionRaw.outputSchema),
      effects: effects as CapabilityManifest['actions'][number]['effects'],
    };
  });

  // 6. Permisos exactos (con invariantes fail-closed de seguridad y alcance acotado)
  const permissionsRaw = rawManifest.permissions;
  if (!isPlainRecord(permissionsRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio permissions.');
  }
  assertKnownKeys(permissionsRaw, [
    'files', 'processes', 'network', 'accounts', 'allowPrivilegeEscalation', 'allowPowerControl',
  ], 'permissions');
  if (permissionsRaw.allowPrivilegeEscalation !== false) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'Un manifiesto no puede solicitar allowPrivilegeEscalation distinto de false.',
    );
  }
  if (permissionsRaw.allowPowerControl !== false) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'Un manifiesto no puede solicitar acceso al control de energía (allowPowerControl debe ser false).',
    );
  }
  const permissions: CapabilityManifest['permissions'] = {
    files: validateDeclaredPermissionScope(
      requireStringArray(permissionsRaw.files, 'permissions.files', { allowEmpty: true }),
      'permissions.files',
    ),
    processes: validateDeclaredPermissionScope(
      requireStringArray(permissionsRaw.processes, 'permissions.processes', { allowEmpty: true }),
      'permissions.processes',
    ),
    network: validateDeclaredPermissionScope(
      requireStringArray(permissionsRaw.network, 'permissions.network', { allowEmpty: true }),
      'permissions.network',
    ),
    accounts: validateDeclaredPermissionScope(
      requireStringArray(permissionsRaw.accounts, 'permissions.accounts', { allowEmpty: true }),
      'permissions.accounts',
    ),
    allowPrivilegeEscalation: false,
    allowPowerControl: false,
  };

  // 7. Puntos de extensión UI y documentos asociados
  const uiRaw = rawManifest.uiExtensions;
  if (!isPlainRecord(uiRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio uiExtensions.');
  }
  if (uiRaw.injectsIntoPrivilegedRenderer !== false) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      'El código externo nunca puede inyectarse en el renderer privilegiado (injectsIntoPrivilegedRenderer debe ser false).',
    );
  }
  const extensionPoints = requireStringArray(uiRaw.extensionPoints, 'uiExtensions.extensionPoints', {
    allowEmpty: true,
  });
  for (const point of extensionPoints) {
    if (!VALID_UI_POINTS.has(point)) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Punto de extensión UI no permitido: ${point}`,
      );
    }
  }
  const associatedDocuments = requireStringArray(
    uiRaw.associatedDocuments,
    'uiExtensions.associatedDocuments',
    { allowEmpty: true },
  ).map(normalizeRelativePackagePath);

  // 8. Evidencias de QA y versión examinada
  const qaEvidence = validateQaEvidenceRef(rawManifest.qaEvidence);

  // 9. Ciclo de vida, migraciones y reversión
  const lifecycleRaw = rawManifest.lifecycle;
  if (!isPlainRecord(lifecycleRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio lifecycle.');
  }
  assertKnownKeys(lifecycleRaw, ['migrations', 'disableStrategy', 'rollbackStrategy', 'previousSafeVersion'], 'lifecycle');
  const previousSafeVersion =
    lifecycleRaw.previousSafeVersion === null
      ? null
      : (() => {
          const prev = requireNonEmptyString(
            lifecycleRaw.previousSafeVersion,
            'lifecycle.previousSafeVersion',
          );
          if (!SEMVER_RE.test(prev)) {
            throw new CapabilityManifestError('invalid-manifest', `previousSafeVersion inválida: ${prev}`);
          }
          return prev;
        })();

  // 10. Política de actualización y huella del paquete
  const distRaw = rawManifest.distribution;
  if (!isPlainRecord(distRaw)) {
    throw new CapabilityManifestError('invalid-manifest', 'Falta bloque obligatorio distribution.');
  }
  const updatePolicy = requireNonEmptyString(distRaw.updatePolicy, 'distribution.updatePolicy');
  if (!VALID_UPDATE_POLICIES.has(updatePolicy)) {
    throw new CapabilityManifestError('invalid-manifest', `updatePolicy inválida: ${updatePolicy}`);
  }
  const rawPackageFiles = requireStringArray(distRaw.packageFiles, 'distribution.packageFiles');
  const packageFiles = rawPackageFiles.map(normalizeRelativePackagePath);

  const seenPackageFiles = new Set<string>();
  for (const relFile of packageFiles) {
    const key = caseKey(relFile);
    if (seenPackageFiles.has(key)) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Archivo duplicado o en colisión en distribution.packageFiles: ${relFile}`,
      );
    }
    seenPackageFiles.add(key);
  }

  if (!packageFiles.includes(entrypoint)) {
    throw new CapabilityManifestError(
      'invalid-manifest',
      `runtime.entrypoint (${entrypoint}) debe formar parte de distribution.packageFiles.`,
    );
  }
  const packageSha256 = requireNonEmptyString(distRaw.packageSha256, 'distribution.packageSha256').toLowerCase();
  if (!SHA256_RE.test(packageSha256)) {
    throw new CapabilityManifestError('invalid-manifest', 'distribution.packageSha256 debe ser SHA-256 hex.');
  }
  if (!isPlainRecord(distRaw.fileSha256s)) {
    throw new CapabilityManifestError('invalid-manifest', 'distribution.fileSha256s debe ser un objeto.');
  }
  const fileSha256s: Record<string, string> = {};
  const packageFileSet = new Set(packageFiles);
  for (const [k, v] of Object.entries(distRaw.fileSha256s)) {
    const normKey = normalizeRelativePackagePath(k);
    assertSafeRecordKey(normKey, 'distribution.fileSha256s');
    if (!packageFileSet.has(normKey)) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Clave huérfana en distribution.fileSha256s fuera de packageFiles: ${normKey}`,
      );
    }
    if (typeof v !== 'string' || !SHA256_RE.test(v.trim())) {
      throw new CapabilityManifestError('invalid-manifest', `SHA-256 inválido para archivo ${k}.`);
    }
    Object.defineProperty(fileSha256s, normKey, {
      value: v.trim().toLowerCase(),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const relFile of packageFiles) {
    if (!Object.prototype.hasOwnProperty.call(fileSha256s, relFile)) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        `Falta huella SHA-256 declarada en distribution.fileSha256s para ${relFile}.`,
      );
    }
  }

  return {
    schemaVersion: 1,
    identity: {
      id,
      version,
      arconteContractVersion,
      ...(typeof identityRaw.name === 'string' && identityRaw.name.trim()
        ? { name: identityRaw.name.trim() }
        : {}),
    },
    provenance: {
      sourceKind: sourceKind as CapabilityManifest['provenance']['sourceKind'],
      location,
      commitOrHash,
      adaptationMethod,
      authors,
      ...(provenanceRaw.binaryAnalysisOnly === true ? { binaryAnalysisOnly: true } : {}),
    },
    licensing: {
      spdxExpression: licensingRaw.spdxExpression.trim(),
      notices,
      attributionPreserved: licensingRaw.attributionPreserved,
      dependencies,
      compatibilityResolved: licensingRaw.compatibilityResolved,
      ...(typeof licensingRaw.compatibilityNotes === 'string' && licensingRaw.compatibilityNotes.trim()
        ? { compatibilityNotes: licensingRaw.compatibilityNotes.trim() }
        : {}),
    },
    runtime: {
      entrypoint,
      engine: engine as CapabilityManifest['runtime']['engine'],
      platforms,
      runtimeVersionRange,
      compatibleDependencies,
    },
    actions,
    permissions,
    uiExtensions: {
      extensionPoints: extensionPoints as CapabilityUiExtensionPoint[],
      associatedDocuments,
      injectsIntoPrivilegedRenderer: false,
    },
    qaEvidence,
    lifecycle: {
      migrations: requireStringArray(lifecycleRaw.migrations, 'lifecycle.migrations', { allowEmpty: true }),
      disableStrategy: requireNonEmptyString(lifecycleRaw.disableStrategy, 'lifecycle.disableStrategy'),
      rollbackStrategy: requireNonEmptyString(lifecycleRaw.rollbackStrategy, 'lifecycle.rollbackStrategy'),
      previousSafeVersion,
    },
    distribution: {
      updatePolicy: updatePolicy as CapabilityManifest['distribution']['updatePolicy'],
      packageFiles,
      packageSha256,
      fileSha256s,
    },
  };
}

function validateStoredReleaseRecord(raw: unknown, entryId: string): CapabilityReleaseRecord {
  if (!isPlainRecord(raw)) {
    throw new CapabilityManifestError('incompatible-store', 'Registro de versión inválido en registro FORJA.');
  }
  let manifest: CapabilityManifest;
  try {
    manifest = validateCapabilityManifest(raw.manifest);
  } catch (error) {
    throw new CapabilityManifestError(
      'incompatible-store',
      `Manifiesto persistido inválido en registro FORJA: ${error instanceof Error ? error.message : 'inválido'}`,
    );
  }
  if (manifest.identity.id !== entryId) {
    throw new CapabilityManifestError(
      'incompatible-store',
      `ID inconsistente en registro FORJA (${manifest.identity.id} != ${entryId}).`,
    );
  }
  if (typeof raw.registeredPackageDir !== 'string' || !isLocalAbsolutePath(raw.registeredPackageDir)) {
    throw new CapabilityManifestError(
      'incompatible-store',
      'registeredPackageDir inválido o faltante en registro FORJA.',
    );
  }
  if (typeof raw.status !== 'string' || !VALID_RELEASE_STATUSES.has(raw.status as CapabilityReleaseStatus)) {
    throw new CapabilityManifestError('incompatible-store', `Estado inválido en registro FORJA: ${String(raw.status)}`);
  }
  if (typeof raw.registeredAt !== 'string' || !Number.isFinite(Date.parse(raw.registeredAt))) {
    throw new CapabilityManifestError('incompatible-store', 'registeredAt inválido en registro FORJA.');
  }
  if (typeof raw.updatedAt !== 'string' || !Number.isFinite(Date.parse(raw.updatedAt))) {
    throw new CapabilityManifestError('incompatible-store', 'updatedAt inválido en registro FORJA.');
  }
  const approvedBy = raw.approvedBy === null ? null : typeof raw.approvedBy === 'string' && raw.approvedBy.trim() ? raw.approvedBy : undefined;
  const approvedAt = raw.approvedAt === null ? null : typeof raw.approvedAt === 'string' && Number.isFinite(Date.parse(raw.approvedAt)) ? raw.approvedAt : undefined;
  if (approvedBy === undefined || approvedAt === undefined) {
    throw new CapabilityManifestError('incompatible-store', 'Metadatos de aprobación inválidos en registro FORJA.');
  }
  const licenseEvaluation = evaluateCapabilityLicensingAndProvenance(manifest.provenance, manifest.licensing);
  const statusReason =
    raw.statusReason === null || typeof raw.statusReason === 'string' ? raw.statusReason : null;
  if (raw.activationSha256 !== undefined && (typeof raw.activationSha256 !== 'string' || !SHA256_RE.test(raw.activationSha256))) {
    throw new CapabilityManifestError('incompatible-store', 'Sello de activación inválido.');
  }
  if (raw.verification !== undefined && (!isPlainRecord(raw.verification) ||
      typeof raw.verification.approvalId !== 'string' || !raw.verification.approvalId ||
      typeof raw.verification.approvalSha256 !== 'string' || !SHA256_RE.test(raw.verification.approvalSha256))) {
    throw new CapabilityManifestError('incompatible-store', 'Referencia de verificación inválida.');
  }

  return {
    manifest,
    registeredPackageDir: raw.registeredPackageDir,
    status: raw.status as CapabilityReleaseStatus,
    licenseEvaluation,
    registeredAt: raw.registeredAt,
    updatedAt: raw.updatedAt,
    approvedBy,
    approvedAt,
    ...(raw.activationSha256 !== undefined ? { activationSha256: raw.activationSha256 } : {}),
    ...(raw.verification !== undefined ? { verification: raw.verification as CapabilityReleaseRecord['verification'] } : {}),
    statusReason,
  };
}

function storedReleaseVersion(raw: unknown): string | null {
  const identity = isPlainRecord(raw) && isPlainRecord(raw.manifest) ? raw.manifest.identity : undefined;
  return isPlainRecord(identity) && typeof identity.version === 'string' && SEMVER_RE.test(identity.version)
    ? identity.version : null;
}

function invalidActiveReleaseReason(entry: StoredCapabilityEntry): string | undefined {
  const { activeVersion, invalidReleases } = entry;
  if (!activeVersion || !invalidReleases?.length) return undefined;
  const invalid = invalidReleases.find(release => release.version === activeVersion);
  if (invalid) return invalid.statusReason;
  if (!entry.releases.some(release => release.manifest.identity.version === activeVersion)) {
    return 'No se pudo identificar la versión activa entre las versiones válidas del registro FORJA.';
  }
}

function validateStoredCapabilityEntry(raw: unknown): StoredCapabilityEntry {
  if (!isPlainRecord(raw)) {
    throw new CapabilityManifestError('incompatible-store', 'Entrada de capacidad inválida en registro FORJA.');
  }
  if (typeof raw.id !== 'string' || !CAPABILITY_ID_RE.test(raw.id)) {
    throw new CapabilityManifestError('incompatible-store', `ID persistido inválido: ${String(raw.id)}`);
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    throw new CapabilityManifestError('incompatible-store', 'Nombre de capacidad inválido en registro FORJA.');
  }
  if (typeof raw.status !== 'string' || !VALID_RELEASE_STATUSES.has(raw.status as CapabilityReleaseStatus)) {
    throw new CapabilityManifestError('incompatible-store', `Estado de capacidad inválido: ${String(raw.status)}`);
  }
  if (!Array.isArray(raw.releases) || raw.releases.length === 0) {
    throw new CapabilityManifestError('incompatible-store', `Capacidad ${raw.id} sin lista válida de versiones.`);
  }
  const releases: CapabilityReleaseRecord[] = [];
  const invalidReleases: NonNullable<StoredCapabilityEntry['invalidReleases']> = [];
  for (const release of raw.releases) {
    try {
      releases.push(validateStoredReleaseRecord(release, raw.id));
    } catch (error) {
      if (!(error instanceof CapabilityManifestError)) throw error;
      invalidReleases.push({ version: storedReleaseVersion(release), statusReason: error.message, raw: release });
    }
  }

  const activeVersion =
    raw.activeVersion === null
      ? null
      : typeof raw.activeVersion === 'string' && SEMVER_RE.test(raw.activeVersion)
        ? raw.activeVersion
        : (() => {
            throw new CapabilityManifestError('incompatible-store', 'activeVersion inválida en registro FORJA.');
          })();
  const previousActiveVersion =
    raw.previousActiveVersion === null
      ? null
      : typeof raw.previousActiveVersion === 'string' && SEMVER_RE.test(raw.previousActiveVersion)
        ? raw.previousActiveVersion
        : (() => {
            throw new CapabilityManifestError(
              'incompatible-store',
              'previousActiveVersion inválida en registro FORJA.',
            );
          })();

  const entry: StoredCapabilityEntry = {
    id: raw.id,
    name: raw.name.trim(),
    activeVersion,
    previousActiveVersion,
    status: raw.status as CapabilityReleaseStatus,
    releases,
    ...(invalidReleases.length > 0 && { invalidReleases }),
  };
  if (activeVersion !== null && !invalidActiveReleaseReason(entry)) {
    const activeRel = releases.find(r => r.manifest.identity.version === activeVersion);
    if (!activeRel || activeRel.status !== 'active') {
      throw new CapabilityManifestError(
        'incompatible-store',
        `Inconsistencia de estado activo en capacidad ${raw.id}.`,
      );
    }
  }

  return entry;
}

/**
 * Gestor persistente de manifiestos de capacidades FORJA (§13.5 y §13.7):
 * admite IDs dinámicos, verifica huellas SHA-256 sobre bytes reales en disco,
 * bloquea activación ante licencias/procedencia no resueltas y soporta reversión segura.
 */
export class ForgeManifestRegistry {
  readonly dataRoot: string;
  readonly forgeDir: string;
  readonly statePath: string;
  private readonly now: () => Date;
  private readonly verification: ForgeManifestRegistryOptions['verification'];

  constructor(dataRoot: string, options: ForgeManifestRegistryOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new CapabilityManifestError(
        'unsafe-path',
        'ForgeManifestRegistry requiere una ruta local absoluta en dataRoot.',
      );
    }
    this.dataRoot = resolve(dataRoot);
    assertNoSymlinkSegments(this.dataRoot, { allowMissingSuffix: true });
    this.forgeDir = join(this.dataRoot, 'forge');
    this.statePath = join(this.forgeDir, 'capability-registry-v1.json');
    this.now = options.now ?? (() => new Date());
    this.verification = options.verification;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private defaultState(): PersistedCapabilityRegistry {
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: this.nowIso(),
      capabilities: [],
    };
  }

  private loadState(): PersistedCapabilityRegistry {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.forgeDir)) return this.defaultState();
    assertPlainDirectory(this.forgeDir);
    if (!existsSync(this.statePath)) return this.defaultState();
    assertPlainFile(this.statePath);

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
    } catch (error) {
      throw new CapabilityManifestError(
        'incompatible-store',
        `Registro de capacidades ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }
    if (
      !isPlainRecord(parsed) ||
      parsed.format !== STATE_FORMAT ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.capabilities)
    ) {
      throw new CapabilityManifestError('incompatible-store', 'Formato de registro de capacidades incompatible.');
    }

    const capabilities = parsed.capabilities.map(validateStoredCapabilityEntry);
    const seenIds = new Set<string>();
    for (const cap of capabilities) {
      if (seenIds.has(cap.id)) {
        throw new CapabilityManifestError('incompatible-store', `Capacidad duplicada en registro: ${cap.id}`);
      }
      seenIds.add(cap.id);
    }

    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.nowIso(),
      capabilities,
    };
  }

  private toSnapshot(state: PersistedCapabilityRegistry): CapabilityRegistrySnapshot {
    return structuredClone({
      schemaVersion: 1,
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      capabilities: state.capabilities.map(stored => {
        const { invalidReleases, ...entry } = stored;
        if (!invalidReleases) return entry;
        if (invalidActiveReleaseReason(stored)) {
          entry.activeVersion = null;
          if (entry.status === 'active') entry.status = 'disabled';
        }
        return { ...entry, invalidReleases: invalidReleases.map(({ version, statusReason }) => ({ version, statusReason })) };
      }),
    });
  }

  private saveState(state: PersistedCapabilityRegistry): CapabilityRegistrySnapshot {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.forgeDir, { recursive: true });
    assertPlainDirectory(this.forgeDir);
    state.updatedAt = this.nowIso();
    // Conservar los registros inválidos sin normalizarlos ni devolver datos crudos en el snapshot.
    const capabilities = state.capabilities.map(({ invalidReleases, ...entry }) =>
      invalidReleases ? { ...entry, releases: [...entry.releases, ...invalidReleases.map(release => release.raw)] } : entry);
    writeProjectState(this.statePath, { ...state, capabilities });
    return this.toSnapshot(state);
  }

  private findEntry(state: PersistedCapabilityRegistry, capabilityId: string): StoredCapabilityEntry {
    const entry = state.capabilities.find(c => c.id === capabilityId);
    if (!entry) {
      throw new CapabilityManifestError('not-found', `Capacidad no registrada: ${capabilityId}`);
    }
    return entry;
  }

  private findRelease(entry: StoredCapabilityEntry, version: string): CapabilityReleaseRecord {
    const invalid = entry.invalidReleases?.find(release => release.version === version);
    if (invalid) throw new CapabilityManifestError('invalid-manifest', invalid.statusReason);
    const rel = entry.releases.find(r => r.manifest.identity.version === version);
    if (!rel) {
      throw new CapabilityManifestError(
        'not-found',
        `Versión ${version} no encontrada para capacidad ${entry.id}.`,
      );
    }
    return rel;
  }

  async getSnapshot(): Promise<CapabilityRegistrySnapshot> {
    return this.toSnapshot(this.loadState());
  }

  private checkApproval(release: CapabilityReleaseRecord, activation?: {
    approvalId?: string; previousFiles: Record<string, string> | null;
  }): void {
    // Desktop exige la compuerta para todo el registro, incluso si el manifiesto se dice integrado.
    // El host local además exige su propia lista de huellas de módulos integrados.
    if (!this.verification && !release.verification && release.manifest.provenance.sourceKind === 'built-in-forge') return;
    const approvalId = activation ? activation.approvalId : release.verification?.approvalId;
    if (!this.verification || !approvalId || !release.approvedBy || this.verification.gate.dataRoot !== this.dataRoot) {
      throw new CapabilityManifestError('invalid-transition', 'Se requiere una versión firmada y aprobada en FORJA.');
    }
    const proof = this.verification.gate.requireReleaseApproval(
      release, approvalId, this.verification.getTrustedKeys(), activation?.previousFiles,
    );
    if (activation) release.verification = proof;
    else if (proof.approvalSha256 !== release.verification?.approvalSha256) {
      throw new CapabilityManifestError('invalid-transition', 'Cambió la aprobación de esta versión.');
    }
  }

  getActiveReleaseForInvocation(capabilityId: string): CapabilityReleaseRecord {
    const entry = this.findEntry(this.loadState(), capabilityId);
    const invalidReason = invalidActiveReleaseReason(entry);
    if (invalidReason) throw new CapabilityManifestError('invalid-manifest', invalidReason);
    if (entry.status !== 'active' || entry.activeVersion === null) {
      throw new CapabilityManifestError('invalid-transition', 'La capacidad no tiene una versión activa.');
    }
    const release = this.findRelease(entry, entry.activeVersion);
    if (release.status !== 'active' || !release.approvedBy || !release.approvedAt) {
      throw new CapabilityManifestError('invalid-transition', 'La versión no está aprobada y activa.');
    }
    assertActivationDigest(release);
    this.checkApproval(release);
    return release;
  }

  async registerCapabilityRelease(input: RegisterCapabilityReleaseInput): Promise<{
    snapshot: CapabilityRegistrySnapshot;
    release: CapabilityReleaseRecord;
  }> {
    const manifest = validateCapabilityManifest(input.manifest);
    const safePackageDir = assertSafePackageDirectory(input.packageDir);
    const actualDigest = computePackageFilesDigest(safePackageDir, manifest.distribution.packageFiles);

    if (actualDigest.packageSha256 !== manifest.distribution.packageSha256) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `Deriva de paquete en disco: esperado ${manifest.distribution.packageSha256.slice(0, 12)}, calculado ${actualDigest.packageSha256.slice(0, 12)}.`,
      );
    }
    for (const [relFile, actualHex] of Object.entries(actualDigest.fileSha256s)) {
      if (manifest.distribution.fileSha256s[relFile] !== actualHex) {
        throw new CapabilityManifestError(
          'hash-mismatch',
          `Deriva SHA-256 en archivo ${relFile}: el manifiesto no coincide con los bytes reales.`,
        );
      }
    }

    const licenseEvaluation = evaluateCapabilityLicensingAndProvenance(
      manifest.provenance,
      manifest.licensing,
    );

    const qaBoundAndPassed =
      manifest.qaEvidence.passed &&
      manifest.qaEvidence.mandatoryChecksPassed &&
      manifest.qaEvidence.examinedVersion === manifest.identity.version &&
      manifest.qaEvidence.examinedPackageSha256 === actualDigest.packageSha256;

    const status: CapabilityReleaseStatus = licenseEvaluation.distributionBlocked
      ? 'research-only'
      : qaBoundAndPassed
        ? 'verified'
        : 'draft';

    const statusReason = licenseEvaluation.distributionBlocked
      ? licenseEvaluation.issues.map(i => i.detail).join(' ')
      : null;

    const nowIso = this.nowIso();
    const record: CapabilityReleaseRecord = {
      manifest,
      registeredPackageDir: safePackageDir,
      status,
      licenseEvaluation,
      registeredAt: nowIso,
      updatedAt: nowIso,
      approvedBy: null,
      approvedAt: null,
      statusReason,
    };

    const state = this.loadState();
    let entry = state.capabilities.find(c => c.id === manifest.identity.id);
    if (!entry) {
      entry = {
        id: manifest.identity.id,
        name: manifest.identity.name ?? manifest.identity.id,
        activeVersion: null,
        previousActiveVersion: null,
        status,
        releases: [record],
      };
      state.capabilities.push(entry);
    } else {
      const invalid = entry.invalidReleases?.find(release => release.version === manifest.identity.version);
      if (invalid) throw new CapabilityManifestError('invalid-manifest', invalid.statusReason);
      const idx = entry.releases.findIndex(r => r.manifest.identity.version === manifest.identity.version);
      if (idx >= 0) {
        const currentStatus = entry.releases[idx]!.status;
        if (currentStatus === 'active' || currentStatus === 'revoked') {
          throw new CapabilityManifestError(
            'invalid-transition',
            `No se puede sobrescribir una versión en estado "${currentStatus}" (${manifest.identity.id}@${manifest.identity.version}).`,
          );
        }
        entry.releases[idx] = record;
      } else {
        entry.releases.push(record);
      }
      if (!entry.activeVersion && entry.status !== 'revoked') {
        entry.status = status;
      }
    }

    const snapshot = this.saveState(state);
    return { snapshot, release: structuredClone(record) };
  }

  async verifyReleaseOnDisk(
    capabilityId: string,
    version: string,
    packageDir: string,
  ): Promise<DiskVerificationResult> {
    const state = this.loadState();
    const entry = this.findEntry(state, capabilityId);
    const release = this.findRelease(entry, version);
    return this.verifyStoredReleaseOnDisk(release, assertSafePackageDirectory(packageDir));
  }

  private verifyStoredReleaseOnDisk(release: CapabilityReleaseRecord, safeDir: string): DiskVerificationResult {
    const expectedSha256 = release.manifest.distribution.packageSha256;
    const declaredFiles = release.manifest.distribution.packageFiles;
    const missingFiles: string[] = [];
    const mismatchedFiles: string[] = [];
    const entries: Array<{ relPath: string; size: number; sha256: string }> = [];

    for (const rel of declaredFiles) {
      const { relPath, absPath } = resolvePackageEntryPath(safeDir, rel);
      if (!existsSync(absPath)) {
        missingFiles.push(relPath);
        continue;
      }
      const stat = lstatSync(absPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
        throw new CapabilityManifestError(
          'unsafe-path',
          `Archivo no confiable durante verificación en disco: ${relPath}`,
        );
      }
      const hashed = hashBoundedFileByFd(absPath, MAX_PACKAGE_FILE_BYTES, { projectRoot: safeDir });
      if (hashed.sha256 !== release.manifest.distribution.fileSha256s[relPath]) {
        mismatchedFiles.push(relPath);
      }
      entries.push({ relPath, size: hashed.size, sha256: hashed.sha256 });
    }

    const actualSha256 =
      missingFiles.length === 0 ? computeCanonicalBundleSha256(entries) : null;
    const intact =
      missingFiles.length === 0 &&
      mismatchedFiles.length === 0 &&
      actualSha256 === expectedSha256;

    return {
      intact,
      expectedSha256,
      actualSha256,
      mismatchedFiles,
      missingFiles,
    };
  }

  async recordQaVerification(
    capabilityId: string,
    version: string,
    qaEvidence: CapabilityQaEvidenceRef,
  ): Promise<{ snapshot: CapabilityRegistrySnapshot; release: CapabilityReleaseRecord }> {
    const validatedQa = validateQaEvidenceRef(qaEvidence);
    const state = this.loadState();
    const entry = this.findEntry(state, capabilityId);
    const release = this.findRelease(entry, version);

    if (release.status === 'active' || release.status === 'revoked') {
      throw new CapabilityManifestError(
        'invalid-transition',
        `No se puede reescribir evidencia QA de una versión en estado "${release.status}" (${capabilityId}@${version}).`,
      );
    }

    if (
      validatedQa.examinedVersion !== version ||
      validatedQa.examinedPackageSha256 !== release.manifest.distribution.packageSha256
    ) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `La evidencia de QA debe corresponder exactamente a la versión ${version} y huella ${release.manifest.distribution.packageSha256.slice(0, 12)}.`,
      );
    }

    const liveLicenseEval = evaluateCapabilityLicensingAndProvenance(
      release.manifest.provenance,
      release.manifest.licensing,
    );
    release.licenseEvaluation = liveLicenseEval;
    if (release.activationSha256 !== undefined) assertActivationDigest(release);
    release.manifest.qaEvidence = validatedQa;
    if (release.activationSha256 !== undefined) release.activationSha256 = activationDigest(release);
    release.updatedAt = this.nowIso();

    if (!liveLicenseEval.distributionBlocked) {
      release.status = validatedQa.passed && validatedQa.mandatoryChecksPassed ? 'verified' : 'draft';
      if (entry.activeVersion === null && entry.status !== 'revoked') {
        entry.status = release.status;
      }
    }

    const snapshot = this.saveState(state);
    return { snapshot, release: structuredClone(release) };
  }

  async activateRelease(input: ActivateCapabilityReleaseInput): Promise<{
    snapshot: CapabilityRegistrySnapshot;
    release: CapabilityReleaseRecord;
  }> {
    const approvedBy = input.approvedBy?.trim();
    if (!approvedBy) {
      throw new CapabilityManifestError(
        'invalid-manifest',
        'La activación requiere identificar quién aprueba (approvedBy).',
      );
    }
    const expectedHash = input.expectedPackageSha256?.trim().toLowerCase();
    if (!SHA256_RE.test(expectedHash)) {
      throw new CapabilityManifestError('hash-mismatch', 'expectedPackageSha256 debe ser un SHA-256 válido.');
    }

    // Verifica ruta de paquete obligatoria desde el inicio (fail-closed)
    const safePackageDir = assertSafePackageDirectory(input.packageDir);

    const state = this.loadState();
    const entry = this.findEntry(state, input.capabilityId);
    const release = this.findRelease(entry, input.version);

    if (release.status === 'revoked') {
      throw new CapabilityManifestError(
        'invalid-transition',
        `No es posible activar la versión revocada ${input.version} de ${input.capabilityId}.`,
      );
    }
    if (expectedHash !== release.manifest.distribution.packageSha256) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `La aprobación no corresponde a la huella actual del paquete (${release.manifest.distribution.packageSha256.slice(0, 12)}).`,
      );
    }

    // Revaluar E6-5 en vivo sobre el manifiesto antes de activar
    const liveLicenseEval = evaluateCapabilityLicensingAndProvenance(
      release.manifest.provenance,
      release.manifest.licensing,
    );
    release.licenseEvaluation = liveLicenseEval;
    if (liveLicenseEval.distributionBlocked || !liveLicenseEval.canDistribute) {
      const reasons = liveLicenseEval.issues.map(i => i.detail).join(' ');
      throw new CapabilityManifestError(
        'license-blocked',
        `Activación y distribución bloqueadas por E6-5 (§13.7): ${reasons}`,
      );
    }

    if (
      !release.manifest.qaEvidence.passed ||
      !release.manifest.qaEvidence.mandatoryChecksPassed ||
      release.manifest.qaEvidence.examinedVersion !== input.version ||
      release.manifest.qaEvidence.examinedPackageSha256 !== release.manifest.distribution.packageSha256
    ) {
      throw new CapabilityManifestError(
        'qa-required',
        `La versión ${input.version} de ${input.capabilityId} requiere evidencia QA aprobada y vigente para su hash exacto.`,
      );
    }

    if (release.activationSha256 !== undefined) assertActivationDigest(release);
    const diskCheck = this.verifyStoredReleaseOnDisk(release, safePackageDir);
    if (!diskCheck.intact) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `Integridad en disco comprometida para ${input.capabilityId}@${input.version} (faltantes=${diskCheck.missingFiles.join(',') || 'ninguno'}, alterados=${diskCheck.mismatchedFiles.join(',') || 'ninguno'}).`,
      );
    }

    const nowIso = this.nowIso();
    const previousActive = entry.activeVersion;
    if (previousActive && previousActive !== input.version) {
      const prevRelease = entry.releases.find(r => r.manifest.identity.version === previousActive);
      if (prevRelease && prevRelease.status === 'active') {
        prevRelease.status = 'disabled';
        prevRelease.updatedAt = nowIso;
        prevRelease.statusReason = `Sustituida por versión ${input.version}.`;
      }
      entry.previousActiveVersion = previousActive;
    }

    release.status = 'active';
    release.approvedBy = approvedBy;
    release.approvedAt = nowIso;
    release.registeredPackageDir = safePackageDir;
    const previousFiles = entry.releases.find(item => item.manifest.identity.version === previousActive)
      ?.manifest.distribution.fileSha256s ?? null;
    this.checkApproval(release, { approvalId: input.approvalId, previousFiles });
    release.activationSha256 = activationDigest(release);
    release.updatedAt = nowIso;
    release.statusReason = null;

    entry.activeVersion = input.version;
    entry.status = 'active';

    const snapshot = this.saveState(state);
    return { snapshot, release: structuredClone(release) };
  }

  async revokeOrDisable(
    capabilityId: string,
    mode: 'disabled' | 'revoked',
    reason: string,
    version?: string,
  ): Promise<CapabilityRegistrySnapshot> {
    const cleanReason = reason?.trim() || `Marcada como ${mode}.`;
    const state = this.loadState();
    const entry = this.findEntry(state, capabilityId);
    const nowIso = this.nowIso();

    if (version !== undefined) {
      const rel = this.findRelease(entry, version);
      rel.status = mode;
      rel.updatedAt = nowIso;
      rel.statusReason = cleanReason;
      if (entry.activeVersion === version) {
        entry.activeVersion = null;
        entry.status = mode;
      }
      if (mode === 'revoked' && entry.previousActiveVersion === version) {
        entry.previousActiveVersion = null;
      }
      return this.saveState(state);
    }

    if (entry.activeVersion) {
      const activeRel = entry.releases.find(r => r.manifest.identity.version === entry.activeVersion);
      if (activeRel) {
        activeRel.status = mode;
        activeRel.updatedAt = nowIso;
        activeRel.statusReason = cleanReason;
      }
    }

    if (mode === 'revoked') {
      for (const rel of entry.releases) {
        if (rel.status !== 'research-only') {
          rel.status = 'revoked';
          rel.updatedAt = nowIso;
          rel.statusReason = cleanReason;
        }
      }
      entry.previousActiveVersion = null;
    }

    entry.activeVersion = null;
    entry.status = mode;
    return this.saveState(state);
  }

  async rollbackCapability(
    capabilityId: string,
    targetVersion: string,
    packageDir: string,
    reasonOrOptions?: string | RollbackCapabilityOptions,
  ): Promise<{ snapshot: CapabilityRegistrySnapshot; release: CapabilityReleaseRecord }> {
    const safePackageDir = assertSafePackageDirectory(packageDir);
    const opts: RollbackCapabilityOptions =
      typeof reasonOrOptions === 'string' ? { reason: reasonOrOptions } : (reasonOrOptions ?? {});

    const state = this.loadState();
    const entry = this.findEntry(state, capabilityId);
    const target = this.findRelease(entry, targetVersion);

    if (target.status === 'revoked') {
      throw new CapabilityManifestError(
        'invalid-transition',
        `No se puede revertir hacia una versión revocada (${targetVersion}).`,
      );
    }
    if (!target.approvedBy || !target.approvedAt || (target.status !== 'disabled' && target.status !== 'active')) {
      throw new CapabilityManifestError(
        'invalid-transition',
        `Solo se puede revertir a una versión previamente aprobada y activada (${targetVersion} no cuenta con aprobación histórica).`,
      );
    }
    if (
      opts.expectedPackageSha256 &&
      opts.expectedPackageSha256.trim().toLowerCase() !== target.manifest.distribution.packageSha256
    ) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `La huella esperada no coincide con la versión destino ${targetVersion}.`,
      );
    }

    const liveLicenseEval = evaluateCapabilityLicensingAndProvenance(
      target.manifest.provenance,
      target.manifest.licensing,
    );
    target.licenseEvaluation = liveLicenseEval;
    if (liveLicenseEval.distributionBlocked || !liveLicenseEval.canDistribute) {
      throw new CapabilityManifestError(
        'license-blocked',
        `La versión ${targetVersion} tiene bloqueo de licencia y no es restaurable para ejecución.`,
      );
    }
    if (
      !target.manifest.qaEvidence.passed ||
      !target.manifest.qaEvidence.mandatoryChecksPassed ||
      target.manifest.qaEvidence.examinedVersion !== targetVersion ||
      target.manifest.qaEvidence.examinedPackageSha256 !== target.manifest.distribution.packageSha256
    ) {
      throw new CapabilityManifestError(
        'qa-required',
        `La versión ${targetVersion} no conserva evidencia QA válida para su huella.`,
      );
    }

    if (target.activationSha256 !== undefined || this.verification || target.verification) assertActivationDigest(target);
    this.checkApproval(target);
    const diskCheck = this.verifyStoredReleaseOnDisk(target, safePackageDir);
    if (!diskCheck.intact) {
      throw new CapabilityManifestError(
        'hash-mismatch',
        `La versión destino ${targetVersion} no está íntegra en disco.`,
      );
    }

    const nowIso = this.nowIso();
    const currentActive = entry.activeVersion;
    if (currentActive && currentActive !== targetVersion) {
      const prevRel = entry.releases.find(r => r.manifest.identity.version === currentActive);
      if (prevRel && prevRel.status === 'active') {
        prevRel.status = 'disabled';
        prevRel.updatedAt = nowIso;
        prevRel.statusReason = opts.reason?.trim() || `Revertida hacia ${targetVersion}.`;
      }
      entry.previousActiveVersion = currentActive;
    }

    target.status = 'active';
    target.registeredPackageDir = safePackageDir;
    if (target.activationSha256 !== undefined) target.activationSha256 = activationDigest(target);
    target.updatedAt = nowIso;
    target.statusReason = opts.reason?.trim() || `Reversión verificada hacia ${targetVersion}.`;
    entry.activeVersion = targetVersion;
    entry.status = 'active';

    const snapshot = this.saveState(state);
    return { snapshot, release: structuredClone(target) };
  }
}

/**
 * Materializa en `packageDir` los artefactos reales de `externalRelease` (`sheetjs-crc32`)
 * y construye su manifiesto completo de 10 bloques (§13.5 + §13.7) con SHA-256 calculado
 * sobre los bytes reales escritos en disco.
 */
export function buildExternalCatalogManifest(packageDir: string): CapabilityManifest {
  if (!isLocalAbsolutePath(packageDir)) {
    throw new CapabilityManifestError(
      'unsafe-path',
      `El directorio del paquete debe ser una ruta local absoluta: ${String(packageDir)}`,
    );
  }
  assertLocalPath(packageDir);
  assertNoSymlinkSegments(packageDir, { allowMissingSuffix: true });
  const candidateDir = resolve(packageDir);
  assertNoSymlinkSegments(candidateDir, { allowMissingSuffix: true });
  mkdirSync(candidateDir, { recursive: true });
  const safeDir = assertSafePackageDirectory(candidateDir);

  const pkgFile = 'package.json';
  const licenseFile = 'LICENSE-Apache-2.0.txt';
  const pkgPath = join(safeDir, pkgFile);
  const licensePath = join(safeDir, licenseFile);

  const pkgBytes = externalRelease.packageBytes;
  const licenseContent = `${externalRelease.licenseNotice}\n\n${externalRelease.licenseText}\n`;

  writeBytesAtomic(pkgPath, pkgBytes);
  writeBytesAtomic(licensePath, Buffer.from(licenseContent, 'utf8'));

  const digest = computePackageFilesDigest(safeDir, [pkgFile, licenseFile]);
  return {
    schemaVersion: 1,
    identity: {
      id: externalRelease.id,
      version: externalRelease.version,
      arconteContractVersion: '1.0',
      name: externalRelease.name,
    },
    provenance: {
      sourceKind: 'git-repository',
      location: externalRelease.sourceUrl,
      commitOrHash: externalRelease.revision,
      adaptationMethod: 'Encapsulado como paquete offline verificable para entorno aislado VirtualBox.',
      authors: ['SheetJS LLC'],
    },
    licensing: {
      spdxExpression: externalRelease.license,
      notices: [externalRelease.licenseNotice],
      attributionPreserved: true,
      dependencies: [],
      compatibilityResolved: true,
      compatibilityNotes: 'Apache-2.0 compatible con preservación de NOTICE y términos completos.',
    },
    runtime: {
      entrypoint: pkgFile,
      engine: 'powershell',
      platforms: ['win32-guest-isolated'],
      runtimeVersionRange: '>=5.1',
      compatibleDependencies: { 'cscript.exe': 'windows-inbox' },
    },
    actions: [
      {
        id: externalRelease.action,
        description: 'Calcula CRC-32 IEEE sobre entrada UTF-8 dentro del invitado aislado.',
        inputSchema: { type: 'object', required: ['inputBase64'] },
        outputSchema: { type: 'string', pattern: '^[0-9A-F]{8}$' },
        effects: ['process-execution'],
      },
    ],
    permissions: {
      files: ['payload.json'],
      processes: ['cscript.exe'],
      network: [],
      accounts: [],
      allowPrivilegeEscalation: false,
      allowPowerControl: false,
    },
    uiExtensions: {
      extensionPoints: ['command'],
      associatedDocuments: [licenseFile],
      injectsIntoPrivilegedRenderer: false,
    },
    qaEvidence: {
      examinedVersion: externalRelease.version,
      examinedPackageSha256: digest.packageSha256,
      runId: 'catalog-vector-crc32',
      passed: true,
      mandatoryChecksPassed: true,
      artifactSha256s: {
        [pkgFile]: digest.fileSha256s[pkgFile]!,
        [licenseFile]: digest.fileSha256s[licenseFile]!,
      },
      notes: `Vector conocido ${externalRelease.qaInput} -> ${externalRelease.qaOutput}`,
    },
    lifecycle: {
      migrations: [],
      disableStrategy: 'Desactivar capacidad y revocar concesiones de FORJA en el broker.',
      rollbackStrategy: 'Restaurar última versión aprobada verificando su huella en disco.',
      previousSafeVersion: null,
    },
    distribution: {
      updatePolicy: 'manual-approval',
      packageFiles: [pkgFile, licenseFile],
      packageSha256: digest.packageSha256,
      fileSha256s: digest.fileSha256s,
    },
  };
}
