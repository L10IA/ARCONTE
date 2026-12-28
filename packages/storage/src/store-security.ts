import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';

/** Cipher contract compatible with main-process Electron safeStorage/DPAPI without depending on Electron. */
export interface StoreSecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

export interface EncryptedStoreEnvelope {
  format: 'arconte-encrypted-store';
  version: 1;
  encoding: 'enc:v1';
  ciphertext: string;
}

export type StoreCriticality = 'critical' | 'cache';

export const STORE_CRITICALITY_POLICY: Readonly<Record<string, StoreCriticality>> = Object.freeze({
  'acp/workspace-v1.json': 'critical',
  'governance/side-chat-v1.json': 'critical',
  'context-memory/context-memory-v1.json': 'critical',
  'local-extensions/catalog-v1.json': 'critical',
  'policy/policy-broker-v1.json': 'critical',
  'deliverables/deliverables-v1.json': 'critical',
  'work-queue/work-queue-v1.json': 'critical',
  'workflows/workflow-studio-v1.json': 'critical',
  'governance/profiles-security-v1.json': 'critical',
  'governance/coordinated-release-v1.json': 'critical',
  'governance/diagnostics-portable-v1.json': 'critical',
  'governance/power-and-alerts-v1.json': 'critical',
  'governance/shutdown-drain-v1.json': 'critical',
  'governance/event-queue-v1.json': 'critical',
  'api-workers/connections-v1.json': 'critical',
  'authorized-savings-v1.json': 'critical',
  'artifacts/registry-v1.json': 'critical',
  'lienzo/state-v1.json': 'critical',
  'project-editor/history-v1.json': 'critical',
  'cli-agents/project-runs-v1.json': 'critical',
  'codex/project-runs-v1.json': 'critical',
  'team-execution/team-runs-v1.json': 'critical',
  'collaboration/collaboration-v1.json': 'critical',
  'preferences/user-preferences-v1.json': 'critical',
  'arconte-preferences/user-preferences-v1.json': 'critical',
  'local-bridge/local-bridge-v1.json': 'critical',
  'visual-studio/visual-studio-v1.json': 'critical',
  'team-templates/templates-v1.json': 'critical',
  'forge/forge-state-v1.json': 'cache',
  'forge-suggestions-v1.json': 'cache',
  'forge/activation-gate-v1.json': 'cache',
  'forge/capability-registry-v1.json': 'cache',
  'forge/acquisitions/acquisitions-v1.json': 'cache',
  'qa/qa-factory-v1.json': 'cache',
  'qa/evaluation-v1.json': 'cache',
  'research-experiments-v1.json': 'cache',
  'global-quota-coverage-v1.json': 'cache',
  'chat-inbox-v1.json': 'critical',
  'chat-work-v1.json': 'cache',
  'drafts-v1.json': 'cache',
});

export class StoreDecryptionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StoreDecryptionError';
  }
}

export class StoreCorruptQuarantinedError extends Error {
  readonly filePath: string;
  readonly quarantinedPath: string;

  constructor(filePath: string, quarantinedPath: string, message?: string) {
    super(
      message ??
        `El almacén crítico ${basename(filePath)} estaba corrupto y fue puesto en cuarentena en ${basename(quarantinedPath)}.`,
    );
    this.name = 'StoreCorruptQuarantinedError';
    this.filePath = filePath;
    this.quarantinedPath = quarantinedPath;
  }
}

export interface ReadJsonStoreOptions {
  cipher?: StoreSecretCipher;
  maxBytes?: number;
}

export interface WriteJsonStoreOptions {
  cipher?: StoreSecretCipher;
  keepBackups?: number;
  maxBytes?: number;
  replaceFile?: typeof renameSync;
  retryDelayMs?: number;
}

export interface QuarantineCorruptOptions {
  criticality: StoreCriticality;
  maxCopies?: number;
}

const DEFAULT_MAX_STORE_BYTES = 32 * 1024 * 1024;
const DEFAULT_KEEP_BACKUPS = 5;
const DEFAULT_MAX_CORRUPT_COPIES = 5;
const ENVELOPE_FORMAT = 'arconte-encrypted-store';
const ENVELOPE_ENCODING = 'enc:v1';
const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function unsafeFileError(message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_UNSAFE_FILE' });
}

function changedFileError(): Error {
  return Object.assign(new Error('La identidad o el contenido del archivo cambió durante la operación.'), {
    code: 'ERR_FILE_CHANGED',
  });
}

function assertLocalTarget(filePath: string): string {
  if (typeof filePath !== 'string' || !filePath.trim() || /[\0\r\n]/.test(filePath)) {
    throw unsafeFileError('Ruta de almacén local inválida.');
  }
  if (/^[/\\]{2}|^[/\\](?:\?\?|device)[/\\]/i.test(filePath.trim())) {
    throw unsafeFileError('No se permiten rutas UNC ni espacios de dispositivo.');
  }
  return resolve(filePath);
}

function assertNoSymlinkAncestors(targetPath: string, allowMissingLeaf = false): void {
  const supplied = process.platform === 'win32' ? targetPath.replaceAll('/', sep) : targetPath;
  const suppliedRoot = parse(supplied).root;
  const base = resolve(suppliedRoot || '.');
  let current = parse(base).root;
  const parts = [
    ...base.slice(current.length).split(sep),
    ...supplied.slice(suppliedRoot.length).split(sep),
  ].filter(Boolean);

  for (let index = 0; ; index++) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (allowMissingLeaf && errorCode(error) === 'ENOENT' && index === parts.length) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw unsafeFileError('No se permiten enlaces simbólicos en la ruta: ' + current);
    }
    const next = parts[index];
    if (next === undefined) return;
    if (!stat.isDirectory()) {
      throw unsafeFileError('Un componente de la ruta no es un directorio.');
    }
    current = join(current, next);
  }
}

function assertPlainDir(dirPath: string): BigIntStats {
  assertNoSymlinkAncestors(dirPath, false);
  const stat = lstatSync(dirPath, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw unsafeFileError('La carpeta del almacén debe ser un directorio real sin enlaces.');
  }
  return stat;
}

function assertPlainTargetIfExists(filePath: string, maxBytes: number): BigIntStats | null {
  const stat = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) {
    throw unsafeFileError('El almacén debe ser un archivo regular único sin enlaces.');
  }
  if (stat.size > BigInt(maxBytes)) {
    throw Object.assign(new Error('El archivo del almacén supera el límite permitido.'), {
      code: 'ERR_FILE_TOO_LARGE',
    });
  }
  return stat;
}

function sameRegularFile(a: BigIntStats, b: BigIntStats): boolean {
  return (
    a.isFile() &&
    b.isFile() &&
    !a.isSymbolicLink() &&
    !b.isSymbolicLink() &&
    a.nlink === 1n &&
    b.nlink === 1n &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs
  );
}

function readBoundedByFd(filePath: string, maxBytes: number, knownPrefix?: Buffer): Buffer {
  const resolved = assertLocalTarget(filePath);
  assertNoSymlinkAncestors(resolved, false);
  const lstatBefore = lstatSync(resolved, { bigint: true });
  if (lstatBefore.isSymbolicLink() || !lstatBefore.isFile() || lstatBefore.nlink !== 1n) {
    throw unsafeFileError('El almacén no es un archivo regular seguro.');
  }
  if (lstatBefore.size > BigInt(maxBytes)) {
    throw Object.assign(new Error('El archivo supera el límite de lectura.'), {
      code: 'ERR_FILE_TOO_LARGE',
    });
  }
  const size = Number(lstatBefore.size);
  const fd = openSync(resolved, 'r');
  try {
    const fdStat = fstatSync(fd, { bigint: true });
    if (
      !fdStat.isFile() ||
      fdStat.nlink !== 1n ||
      fdStat.dev !== lstatBefore.dev ||
      fdStat.ino !== lstatBefore.ino ||
      fdStat.size !== lstatBefore.size
    ) {
      throw changedFileError();
    }
    if (fdStat.size > BigInt(maxBytes)) {
      throw Object.assign(new Error('El archivo supera el límite de lectura.'), {
        code: 'ERR_FILE_TOO_LARGE',
      });
    }
    function readInto(buffer: Buffer, offset: number): void {
      while (offset < buffer.length) {
        const read = readSync(fd, buffer, offset, buffer.length - offset, offset);
        if (read <= 0) throw changedFileError();
        offset += read;
      }
    }
    const prefix = knownPrefix && knownPrefix.length <= size ? Buffer.allocUnsafe(knownPrefix.length) : undefined;
    if (prefix) readInto(prefix, 0);
    let buffer: Buffer;
    if (knownPrefix && prefix?.equals(knownPrefix)) {
      buffer = prefix;
    } else {
      buffer = Buffer.allocUnsafe(size);
      prefix?.copy(buffer);
      readInto(buffer, prefix?.length ?? 0);
    }
    const lstatAfter = lstatSync(resolved, { bigint: true });
    if (!sameRegularFile(fdStat, lstatAfter)) {
      throw changedFileError();
    }
    return buffer;
  } finally {
    closeSync(fd);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEncryptedEnvelope(value: unknown): value is EncryptedStoreEnvelope {
  return (
    isRecord(value) &&
    value.format === ENVELOPE_FORMAT &&
    value.version === 1 &&
    value.encoding === ENVELOPE_ENCODING
  );
}

function isUnsupportedEncryptedEnvelope(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.format === ENVELOPE_FORMAT &&
    (value.version !== 1 || value.encoding !== ENVELOPE_ENCODING)
  );
}

/**
 * Reads a JSON store safely by fd (rejecting symlinks/hardlinks/oversized files) with
 * dual support for `enc:v1` encrypted envelopes and legacy plaintext JSON.
 * Fails closed with `StoreDecryptionError` without altering the file on disk.
 */
export function readPossiblyEncryptedJsonFile(
  filePath: string,
  options: ReadJsonStoreOptions = {},
): { raw: string; wasEncrypted: boolean } {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_STORE_BYTES;
  const raw = readBoundedByFd(filePath, maxBytes).toString('utf8');

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { raw, wasEncrypted: false };
  }

  if (isEncryptedEnvelope(parsed)) {
    if (!options.cipher || !options.cipher.isAvailable()) {
      throw new StoreDecryptionError(
        'El almacén está cifrado (enc:v1) pero el cifrador del sistema no está disponible.',
      );
    }
    if (
      typeof parsed.ciphertext !== 'string' ||
      !parsed.ciphertext ||
      !/^[A-Za-z0-9+/=]+$/.test(parsed.ciphertext)
    ) {
      throw new StoreDecryptionError('El sobre cifrado enc:v1 tiene un ciphertext inválido.');
    }
    const blob = Buffer.from(parsed.ciphertext, 'base64');
    if (blob.length === 0) {
      throw new StoreDecryptionError('El sobre cifrado enc:v1 está vacío.');
    }
    try {
      const decrypted = options.cipher.decrypt(blob);
      if (typeof decrypted !== 'string') {
        throw new Error('decrypt devolvió un valor no textual');
      }
      return { raw: decrypted, wasEncrypted: true };
    } catch (error) {
      if (error instanceof StoreDecryptionError) throw error;
      throw new StoreDecryptionError(
        `No se pudo descifrar el almacén cifrado (enc:v1): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  if (isUnsupportedEncryptedEnvelope(parsed)) {
    throw new StoreDecryptionError('Versión o codificación de almacén cifrado incompatible.');
  }

  return { raw, wasEncrypted: false };
}

function pruneRotatedFiles(dirPath: string, prefix: string, maxKeep: number): void {
  const entries = readdirSync(dirPath)
    .filter(name => name.startsWith(prefix))
    .map(name => {
      const full = join(dirPath, name);
      try {
        const stat = lstatSync(full);
        if (!stat.isFile() || stat.isSymbolicLink()) return null;
        return { full, name, mtimeMs: stat.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { full: string; name: string; mtimeMs: number } => entry !== null);

  if (entries.length <= maxKeep) return;
  entries.sort((a, b) => a.name.localeCompare(b.name) || a.mtimeMs - b.mtimeMs);
  const toDelete = entries.slice(0, entries.length - maxKeep);
  for (const item of toDelete) {
    try {
      unlinkSync(item.full);
    } catch {
      /* Best-effort pruning of rotated copies. */
    }
  }
}

function rotateBackup(resolvedPath: string, keepBackups: number, prevBytes: Buffer | undefined): void {
  if (!prevBytes) return;
  const dir = dirname(resolvedPath);
  const base = basename(resolvedPath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  let bakPath = '';
  let bakFd: number | undefined;
  for (let seq = 0; seq < 1000; seq++) {
    const suffix = seq === 0 ? '' : '-' + String(seq).padStart(3, '0');
    const candidate = join(dir, `${base}.bak-${stamp}${suffix}`);
    try {
      bakFd = openSync(candidate, 'wx', 0o600);
      bakPath = candidate;
      break;
    } catch (error) {
      if (errorCode(error) === 'EEXIST') continue;
      throw error;
    }
  }
  if (bakFd === undefined || !bakPath) {
    throw new Error('No se pudo asignar nombre único para la copia de respaldo .bak.');
  }

  try {
    writeFileSync(bakFd, prevBytes);
    fsyncSync(bakFd);
  } catch (error) {
    try {
      closeSync(bakFd);
    } catch {
      /* ignore close error */
    }
    try {
      unlinkSync(bakPath);
    } catch {
      /* ignore unlink error */
    }
    throw error;
  }
  closeSync(bakFd);

  pruneRotatedFiles(dir, `${base}.bak-`, keepBackups);
}

function serializePayload(state: unknown, cipher: StoreSecretCipher | undefined, maxBytes: number): string {
  const plain = JSON.stringify(state, null, 2) + '\n';
  let output = plain;
  if (cipher) {
    const blob = cipher.encrypt(plain);
    const envelope: EncryptedStoreEnvelope = {
      format: ENVELOPE_FORMAT,
      version: 1,
      encoding: ENVELOPE_ENCODING,
      ciphertext: blob.toString('base64'),
    };
    output = JSON.stringify(envelope, null, 2) + '\n';
  }
  if (Buffer.byteLength(output, 'utf8') > maxBytes) {
    throw new Error('El historial supera el límite de esta versión; no se sobrescribió el archivo.');
  }
  return output;
}

interface PreparedWrite {
  resolvedPath: string;
  parentDir: string;
  dirStat: BigIntStats;
  temporary: string;
  writtenStat: BigIntStats;
  maxBytes: number;
  replaceFile: typeof renameSync;
  previousStat: BigIntStats | null;
  backup: Buffer | undefined;
  migratingToEncrypted: boolean;
}

function prepareAtomicWrite(
  filePath: string,
  state: unknown,
  options: WriteJsonStoreOptions,
): PreparedWrite {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_STORE_BYTES;
  const replaceFile = options.replaceFile ?? renameSync;

  const resolvedPath = assertLocalTarget(filePath);
  const parentDir = dirname(resolvedPath);
  const dirStat = assertPlainDir(parentDir);
  const previousStat = assertPlainTargetIfExists(resolvedPath, maxBytes);
  const cipher = options.cipher?.isAvailable() ? options.cipher : undefined;
  const keepBackups = options.keepBackups ?? DEFAULT_KEEP_BACKUPS;
  const previous = previousStat ? inspectStore(resolvedPath, maxBytes, keepBackups > 0) : undefined;
  if (!cipher && previous?.encoding === 'encrypted') {
    throw new StoreDecryptionError('El almacén está cifrado y el cifrador del sistema no está disponible; no se escribió en claro.');
  }

  const data = serializePayload(state, cipher, maxBytes);
  const backup = keepBackups > 0 && previous?.encoding === (cipher ? 'encrypted' : 'plaintext')
    ? previous.bytes
    : undefined;

  const temporary = resolvedPath + '.' + randomUUID() + '.tmp';
  const handle = openSync(temporary, 'wx', 0o600);
  let writtenStat: BigIntStats;
  try {
    try {
      writeFileSync(handle, data, 'utf8');
      fsyncSync(handle);
      writtenStat = fstatSync(handle, { bigint: true });
    } finally {
      closeSync(handle);
    }
  } catch (error) {
    cleanupTemporary(parentDir, dirStat, temporary);
    throw error;
  }

  return { resolvedPath, parentDir, dirStat, temporary, writtenStat, maxBytes, replaceFile,
    previousStat, backup, migratingToEncrypted: Boolean(cipher && previous?.encoding !== 'encrypted') };
}

// Coincide con el inicio de los sobres generados por serializePayload. Los sobres válidos con
// otro orden o formato de espacios se comprueban analizando el JSON completo.
const ENCRYPTED_PREFIX = Buffer.from(`{\n  "format": "${ENVELOPE_FORMAT}",\n`);

function inspectStore(path: string, maxBytes: number, needBackupBytes: boolean): {
  encoding: 'plaintext' | 'encrypted' | 'unknown'; bytes?: Buffer;
} {
  const bytes = readBoundedByFd(path, maxBytes, needBackupBytes ? undefined : ENCRYPTED_PREFIX);
  if (!needBackupBytes && bytes.equals(ENCRYPTED_PREFIX)) return { encoding: 'encrypted' };
  try {
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    if (isEncryptedEnvelope(parsed)) return { encoding: 'encrypted', bytes };
    if (isUnsupportedEncryptedEnvelope(parsed)) return { encoding: 'encrypted' };
    return { encoding: 'plaintext', bytes };
  } catch {
    return { encoding: bytes.subarray(0, ENCRYPTED_PREFIX.length).equals(ENCRYPTED_PREFIX) ? 'encrypted' : 'unknown' };
  }
}

/**
 * Al pasar un almacén de claro a cifrado, las copias `.bak-` anteriores siguen en claro. Se
 * retiran las que no son un sobre cifrado; las cifradas se conservan como respaldo.
 */
function purgePlaintextBackups(resolvedPath: string, maxBytes: number): void {
  const dir = dirname(resolvedPath);
  const prefix = `${basename(resolvedPath)}.bak-`;
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const full = join(dir, name);
    try {
      const stat = assertPlainTargetIfExists(full, maxBytes);
      if (stat && inspectStore(full, maxBytes, false).encoding === 'plaintext' &&
          sameRegularFile(stat, lstatSync(full, { bigint: true }))) unlinkSync(full);
    } catch {
      /* Mejor esfuerzo: una copia que no se pudo retirar no bloquea la escritura. */
    }
  }
}

function validateBeforeReplace(prepared: PreparedWrite): void {
  const currentDir = assertPlainDir(prepared.parentDir);
  if (currentDir.dev !== prepared.dirStat.dev || currentDir.ino !== prepared.dirStat.ino) {
    throw changedFileError();
  }
  const current = assertPlainTargetIfExists(prepared.resolvedPath, prepared.maxBytes);
  if (prepared.previousStat ? !current || !sameRegularFile(prepared.previousStat, current) : current) {
    throw changedFileError();
  }
  const tempStat = lstatSync(prepared.temporary, { bigint: true });
  if (!sameRegularFile(prepared.writtenStat, tempStat)) {
    throw changedFileError();
  }
}

function cleanupTemporary(parentDir: string, dirStat: BigIntStats, temporary: string, writtenStat?: BigIntStats): void {
  try {
    const currentDir = assertPlainDir(parentDir);
    const entry = lstatSync(temporary, { bigint: true });
    if (
      currentDir.dev === dirStat.dev &&
      currentDir.ino === dirStat.ino &&
      (!writtenStat || (entry.dev === writtenStat.dev && entry.ino === writtenStat.ino))
    ) {
      unlinkSync(temporary);
    }
  } catch {
    /* Preserve original write/rename failure. */
  }
}

/**
 * Synchronous atomic JSON writer with optional `enc:v1` encryption, `.bak-<timestamp>`
 * rotation (max 5), `0o600` temp file + `fsyncSync`, and `dev`/`ino` revalidation.
 */
export function writePossiblyEncryptedJsonFile(
  filePath: string,
  state: unknown,
  options: WriteJsonStoreOptions = {},
): void {
  const keepBackups = options.keepBackups ?? DEFAULT_KEEP_BACKUPS;
  const prepared = prepareAtomicWrite(filePath, state, options);
  try {
    validateBeforeReplace(prepared);
    rotateBackup(prepared.resolvedPath, keepBackups, prepared.backup);
    for (let attempt = 0; ; attempt++) {
      validateBeforeReplace(prepared);
      try {
        prepared.replaceFile(prepared.temporary, prepared.resolvedPath);
        break;
      } catch (error) {
        if (attempt >= 49 || !TRANSIENT_LOCK_CODES.has(errorCode(error) ?? '')) {
          throw error;
        }
      }
    }
  } catch (error) {
    cleanupTemporary(prepared.parentDir, prepared.dirStat, prepared.temporary, prepared.writtenStat);
    throw error;
  }
  if (prepared.migratingToEncrypted) purgePlaintextBackups(prepared.resolvedPath, prepared.maxBytes);
}

/**
 * Asynchronous atomic JSON writer using `setTimeout` backoff on transient locks
 * (without blocking the thread), with optional `enc:v1` encryption and `.bak-<timestamp>` rotation.
 */
export async function writePossiblyEncryptedJsonFileAsync(
  filePath: string,
  state: unknown,
  options: WriteJsonStoreOptions = {},
): Promise<void> {
  const retryDelayMs = options.retryDelayMs ?? 20;
  const keepBackups = options.keepBackups ?? DEFAULT_KEEP_BACKUPS;
  const prepared = prepareAtomicWrite(filePath, state, options);
  try {
    validateBeforeReplace(prepared);
    rotateBackup(prepared.resolvedPath, keepBackups, prepared.backup);
    for (let attempt = 0; ; attempt++) {
      validateBeforeReplace(prepared);
      try {
        prepared.replaceFile(prepared.temporary, prepared.resolvedPath);
        break;
      } catch (error) {
        if (attempt >= 49 || !TRANSIENT_LOCK_CODES.has(errorCode(error) ?? '')) {
          throw error;
        }
        await new Promise<void>(resolveDelay => setTimeout(resolveDelay, retryDelayMs));
      }
    }
  } catch (error) {
    cleanupTemporary(prepared.parentDir, prepared.dirStat, prepared.temporary, prepared.writtenStat);
    throw error;
  }
  if (prepared.migratingToEncrypted) purgePlaintextBackups(prepared.resolvedPath, prepared.maxBytes);
}

/**
 * Quarantines a corrupt JSON store to `${filePath}.corrupt-${timestamp}-${seq}` (pruning to
 * at most `maxCopies`, default 5). Critical stores fail closed (`StoreCorruptQuarantinedError`);
 * cache stores return `{ quarantinedPath, recoveredClean: true }`.
 */
export function quarantineCorruptJsonStore(
  filePath: string,
  options: QuarantineCorruptOptions & { criticality: 'critical' },
): never;
export function quarantineCorruptJsonStore(
  filePath: string,
  options: QuarantineCorruptOptions & { criticality: 'cache' },
): { quarantinedPath: string; recoveredClean: true };
export function quarantineCorruptJsonStore(
  filePath: string,
  options: QuarantineCorruptOptions,
): { quarantinedPath: string; recoveredClean: true };
export function quarantineCorruptJsonStore(
  filePath: string,
  options: QuarantineCorruptOptions,
): { quarantinedPath: string; recoveredClean: true } {
  const maxCopies = options.maxCopies ?? DEFAULT_MAX_CORRUPT_COPIES;
  const resolved = assertLocalTarget(filePath);
  const parentDir = dirname(resolved);
  assertPlainDir(parentDir);

  const stat = lstatSync(resolved, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
    throw unsafeFileError('No se puede poner en cuarentena un archivo que no es regular único.');
  }

  const base = basename(resolved);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let quarantinedPath = '';
  for (let seq = 1; seq <= 1000; seq++) {
    const candidate = join(parentDir, `${base}.corrupt-${stamp}-${String(seq).padStart(3, '0')}`);
    if (!lstatSync(candidate, { throwIfNoEntry: false })) {
      renameSync(resolved, candidate);
      quarantinedPath = candidate;
      break;
    }
  }
  if (!quarantinedPath) {
    throw new Error('No se pudo asignar un archivo de cuarentena único.');
  }

  pruneRotatedFiles(parentDir, `${base}.corrupt-`, maxCopies);

  if (options.criticality === 'critical') {
    throw new StoreCorruptQuarantinedError(resolved, quarantinedPath);
  }
  return { quarantinedPath, recoveredClean: true };
}
