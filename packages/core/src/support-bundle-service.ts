import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import {
  SupportBundleError,
  supportBundleIncludeSections,
  supportBundleSchemaVersion,
  supportLogLevels,
  type ExportSupportBundleInput,
  type ExportSupportBundleResult,
  type PreviewSupportBundleInput,
  type SupportBundleFileExcerpt,
  type SupportBundleFileManifestEntry,
  type SupportBundleIncludeSection,
  type SupportBundlePayload,
  type SupportBundlePreview,
  type SupportBundleRedactionSummary,
  type SupportLogEntry,
  type SupportLogLevel,
  type SupportRetentionPolicy,
  type SupportRetentionReport,
} from '../../contracts/src/support-bundle.ts';
import {
  assertOutputPathOutsideDataRoot,
  PRIVACY_PATTERNS_DISCLAIMER,
  redactSensitiveText,
  redactSensitiveValue,
  verifyNoKnownSensitivePatterns,
  type RedactionStats,
} from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
} from './security-primitives.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';

const MAX_HARD_ACTIVE_LOG_BYTES = 32 * 1024 * 1024;
const MAX_READ_FILE_BYTES = 4 * 1024 * 1024;
const MAX_EXCERPT_CHARS = 16 * 1024;
const MAX_NOTES_CHARS = 2000;
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

const DEFAULT_RETENTION: SupportRetentionPolicy = {
  maxLogFiles: 10,
  maxLogBytes: 5 * 1024 * 1024,
  maxTraceAgeDays: 14,
  maxArtifactBytes: 25 * 1024 * 1024,
  maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES,
  maxEntryBytes: DEFAULT_MAX_ENTRY_BYTES,
};

const VALID_PREVIEW_ID = /^[a-zA-Z0-9_-]{8,128}$/;
const SECTION_SET = new Set<string>(supportBundleIncludeSections);
const LOG_LEVEL_SET = new Set<string>(supportLogLevels);
const ACTIVE_LOG_NAME = 'arconte-support.jsonl';

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function mergeRedactionStats(summary: SupportBundleRedactionSummary, stats: RedactionStats): void {
  summary.totalRedactions += stats.redactionCount;
  for (const [k, v] of Object.entries(stats.summary)) {
    summary.byCategory[k] = (summary.byCategory[k] ?? 0) + v;
  }
}

function redactTextTracked(input: string, summary: SupportBundleRedactionSummary): string {
  const stats: RedactionStats = { redactionCount: 0, summary: {} };
  const redacted = redactSensitiveText(input, stats);
  mergeRedactionStats(summary, stats);
  return redacted;
}

function redactValueTracked<T>(value: T, summary: SupportBundleRedactionSummary): T {
  const result = redactSensitiveValue(value);
  mergeRedactionStats(summary, { redactionCount: result.redactionCount, summary: result.summary });
  return result.value;
}

function normalizePathForCompare(targetPath: string): string {
  const resolved = resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function assertSafeLocalOutputPath(rawPath: string, label: string, dataRoot: string): string {
  if (typeof rawPath !== 'string' || !rawPath.trim() || /[\0\r\n]/.test(rawPath)) {
    throw new SupportBundleError('invalid-input', `${label} debe ser una ruta local válida.`);
  }
  const trimmed = rawPath.trim();
  if (!isLocalAbsolutePath(trimmed)) {
    throw new SupportBundleError('unsafe-path', `${label} debe ser una ruta local absoluta sin UNC ni dispositivo.`);
  }
  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.includes('..')) {
    throw new SupportBundleError('unsafe-path', `${label} no admite segmentos '..'.`);
  }
  const resolved = resolve(trimmed);
  if (extname(resolved).toLowerCase() !== '.json') {
    throw new SupportBundleError('invalid-input', `${label} debe terminar en .json.`);
  }
  try {
    assertNoSymlinkSegments(resolved, { allowMissingSuffix: true });
    assertOutputPathOutsideDataRoot(resolved, dataRoot);
  } catch (error) {
    throw new SupportBundleError(
      'unsafe-path',
      `${label} es inseguro o apunta dentro de dataRoot: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (existsSync(resolved)) {
    const stat = lstatSync(resolved);
    if (stat.isSymbolicLink() || stat.isDirectory()) {
      throw new SupportBundleError('unsafe-path', `${label} no puede ser enlace simbólico ni carpeta.`);
    }
    throw new SupportBundleError(
      'unsafe-path',
      `${label} ya existe; no se permite sobrescribir archivos existentes.`,
    );
  }
  return resolved;
}

function assertPlainRegularLogFile(filePath: string): void {
  try {
    assertNoSymlinkSegments(filePath, { allowMissingSuffix: true });
  } catch (error) {
    throw new SupportBundleError(
      'unsafe-path',
      `Ruta insegura en archivo de log: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!existsSync(filePath)) return;
  const st = lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    throw new SupportBundleError(
      'unsafe-path',
      `El archivo de log activo debe ser un archivo regular único sin enlaces: ${filePath}`,
    );
  }
}

function computeCanonicalPreviewSha256(data: {
  outputPath: string;
  files: SupportBundleFileManifestEntry[];
  redactions: SupportBundleRedactionSummary;
  notes: string | null;
  logExcerpt: SupportLogEntry[];
  fileExcerpts: SupportBundleFileExcerpt[];
  privacyDisclaimer?: string;
}): string {
  return sha256Hex(
    JSON.stringify({
      schemaVersion: supportBundleSchemaVersion,
      approvedByUser: true,
      privacyDisclaimer: data.privacyDisclaimer ?? PRIVACY_PATTERNS_DISCLAIMER,
      outputPath: data.outputPath,
      files: data.files,
      redactions: data.redactions,
      notes: data.notes,
      logExcerpt: data.logExcerpt,
      fileExcerpts: data.fileExcerpts,
    }),
  );
}

// «head» conserva el principio del archivo; «tail» conserva el final. Un registro JSONL crece por
// el final, así que sus entradas más recientes están en la cola. Al truncar, se descarta la línea
// cortada antes de decodificar y redactar: podría contener una credencial o un carácter incompleto.
function readBoundedUtf8(
  fullPath: string,
  maxBytes: number,
  keep: 'head' | 'tail' = 'head',
): { text: string; truncated: boolean } {
  const st = lstatSync(fullPath);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    throw new SupportBundleError('unsafe-path', `Archivo inseguro o con enlace en soporte: ${fullPath}`);
  }
  const fd = openSync(fullPath, 'r');
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.nlink !== 1 || fst.dev !== st.dev || fst.ino !== st.ino) {
      throw new SupportBundleError('unsafe-path', `Archivo cambió durante la lectura en soporte: ${fullPath}`);
    }
    const length = Math.min(fst.size, maxBytes);
    const truncated = fst.size > length;
    const start = keep === 'tail' ? fst.size - length : 0;
    const buf = Buffer.alloc(length);
    let bytesRead = 0;
    while (bytesRead < length) {
      const n = readSync(fd, buf, bytesRead, length - bytesRead, start + bytesRead);
      if (n <= 0) throw new SupportBundleError('unsafe-path', `Archivo cambió durante la lectura en soporte: ${fullPath}`);
      bytesRead += n;
    }
    if (!truncated) return { text: buf.toString('utf8'), truncated: false };
    if (keep === 'tail') {
      const firstBreak = buf.indexOf(0x0a);
      return { text: firstBreak < 0 ? '' : buf.subarray(firstBreak + 1).toString('utf8'), truncated: true };
    }
    const lastBreak = buf.lastIndexOf(0x0a);
    return { text: buf.subarray(0, lastBreak + 1).toString('utf8'), truncated: true };
  } finally {
    closeSync(fd);
  }
}

function readVerifiedFileByFd(fullPath: string): Buffer {
  const st = lstatSync(fullPath);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    throw new SupportBundleError('unsafe-path', `Archivo inseguro o con enlace en soporte: ${fullPath}`);
  }
  const fd = openSync(fullPath, 'r');
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.nlink !== 1 || fst.dev !== st.dev || fst.ino !== st.ino) {
      throw new SupportBundleError('unsafe-path', `Archivo cambió durante la lectura en soporte: ${fullPath}`);
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function unlinkIgnoreEnoent(filePath: string): boolean {
  try {
    unlinkSync(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function activeFileNeedsTrailingNewline(filePath: string): boolean {
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (!st) return false;
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    throw new SupportBundleError('unsafe-path', `Archivo de log inseguro o con enlace: ${filePath}`);
  }
  if (st.size === 0) return false;
  let fd: number;
  try {
    fd = openSync(filePath, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.nlink !== 1 || fst.dev !== st.dev || fst.ino !== st.ino) {
      throw new SupportBundleError('unsafe-path', `Archivo de log cambió durante inspección: ${filePath}`);
    }
    if (fst.size === 0) return false;
    const buf = Buffer.alloc(1);
    const n = readSync(fd, buf, 0, 1, fst.size - 1);
    return n === 1 && buf[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

function boundSerializedLogEntry(entry: SupportLogEntry, maxEntryBytes: number): SupportLogEntry {
  const initialBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
  if (initialBytes <= maxEntryBytes) return entry;

  const baseMeta = { truncated: true, originalBytes: initialBytes };
  const stripped: SupportLogEntry = {
    timestamp: entry.timestamp,
    level: entry.level,
    source: entry.source.slice(0, 128),
    message: entry.message,
    metadata: baseMeta,
  };
  let currentBytes = Buffer.byteLength(JSON.stringify(stripped), 'utf8');
  if (currentBytes <= maxEntryBytes) return stripped;

  const overhead = Buffer.byteLength(
    JSON.stringify({ ...stripped, message: '' }),
    'utf8',
  );
  const allowedMsgBytes = Math.max(16, maxEntryBytes - overhead - 32);
  let clipped = Buffer.from(entry.message, 'utf8').subarray(0, allowedMsgBytes).toString('utf8');
  if (clipped.endsWith('\ufffd')) clipped = clipped.slice(0, -1);
  const bounded: SupportLogEntry = {
    ...stripped,
    message: `${clipped}...[truncated]`,
  };
  currentBytes = Buffer.byteLength(JSON.stringify(bounded), 'utf8');
  if (currentBytes <= maxEntryBytes) return bounded;
  return {
    timestamp: entry.timestamp,
    level: entry.level,
    source: entry.source.slice(0, 64),
    message: '[truncated]',
    metadata: baseMeta,
  };
}

interface StoredPendingPreview {
  preview: SupportBundlePreview;
  payload: SupportBundlePayload;
}

/**
 * Servicio X-13: registro estructurado de eventos con rotación/retención configurable y
 * generación de paquetes de soporte sanitizados que requieren revisión explícita del usuario.
 */
export class SupportBundleService {
  readonly dataRoot: string;
  readonly supportRoot: string;
  readonly logsDir: string;
  readonly tracesDir: string;
  readonly testArtifactsDir: string;
  readonly diagnosticsDir: string;
  readonly previewsDir: string;

  private readonly now: () => Date;
  private readonly defaultRetention: SupportRetentionPolicy;

  constructor(
    dataRoot: string,
    options: { now?: () => Date; defaultRetention?: Partial<SupportRetentionPolicy> } = {},
  ) {
    if (typeof dataRoot !== 'string' || !isLocalAbsolutePath(dataRoot.trim())) {
      throw new SupportBundleError('unsafe-path', 'SupportBundleService requiere una ruta dataRoot local y absoluta.');
    }
    const resolvedRoot = resolve(dataRoot.trim());
    try {
      assertNoSymlinkSegments(resolvedRoot, { allowMissingSuffix: true });
      ensurePlainDirectory(resolvedRoot);
    } catch (error) {
      throw new SupportBundleError(
        'unsafe-path',
        `dataRoot inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.dataRoot = resolvedRoot;
    this.now = options.now ?? (() => new Date());
    this.defaultRetention = this.validatePolicy({ ...DEFAULT_RETENTION, ...(options.defaultRetention ?? {}) });

    this.supportRoot = join(this.dataRoot, 'support');
    this.logsDir = join(this.supportRoot, 'logs');
    this.tracesDir = join(this.supportRoot, 'traces');
    this.testArtifactsDir = join(this.supportRoot, 'test-artifacts');
    this.diagnosticsDir = join(this.supportRoot, 'diagnostics');
    this.previewsDir = join(this.supportRoot, 'previews');

    for (const dir of [
      this.supportRoot,
      this.logsDir,
      this.tracesDir,
      this.testArtifactsDir,
      this.diagnosticsDir,
      this.previewsDir,
    ]) {
      ensurePlainDirectory(dir);
    }
  }

  private validatePolicy(policy: SupportRetentionPolicy): SupportRetentionPolicy {
    if (!Number.isInteger(policy.maxLogFiles) || policy.maxLogFiles < 1) {
      throw new SupportBundleError('invalid-input', 'maxLogFiles debe ser un entero >= 1.');
    }
    if (!Number.isInteger(policy.maxLogBytes) || policy.maxLogBytes < 1024) {
      throw new SupportBundleError('invalid-input', 'maxLogBytes debe ser un entero >= 1024.');
    }
    if (typeof policy.maxTraceAgeDays !== 'number' || !Number.isFinite(policy.maxTraceAgeDays) || policy.maxTraceAgeDays < 0) {
      throw new SupportBundleError('invalid-input', 'maxTraceAgeDays debe ser un número >= 0.');
    }
    if (!Number.isInteger(policy.maxArtifactBytes) || policy.maxArtifactBytes < 0) {
      throw new SupportBundleError('invalid-input', 'maxArtifactBytes debe ser un entero >= 0.');
    }
    const maxTotalBytes = policy.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    if (!Number.isInteger(maxTotalBytes) || maxTotalBytes < 1024) {
      throw new SupportBundleError('invalid-input', 'maxTotalBytes debe ser un entero >= 1024.');
    }
    const maxEntryBytes = policy.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
    if (!Number.isInteger(maxEntryBytes) || maxEntryBytes < 512) {
      throw new SupportBundleError('invalid-input', 'maxEntryBytes debe ser un entero >= 512.');
    }
    return {
      ...policy,
      maxTotalBytes,
      maxEntryBytes: Math.min(maxEntryBytes, policy.maxLogBytes),
    };
  }

  private ensurePlainSubdirs(): void {
    try {
      assertPlainDirectory(this.dataRoot);
      assertPlainDirectory(this.supportRoot);
      assertPlainDirectory(this.logsDir);
      assertPlainDirectory(this.tracesDir);
      assertPlainDirectory(this.testArtifactsDir);
      assertPlainDirectory(this.diagnosticsDir);
      assertPlainDirectory(this.previewsDir);
    } catch (error) {
      throw new SupportBundleError(
        'unsafe-path',
        `Estructura de soporte insegura: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async recordLog(input: {
    level: SupportLogLevel;
    source: string;
    message: string;
    metadata?: unknown;
    timestamp?: string;
  }): Promise<SupportLogEntry> {
    if (!input || !LOG_LEVEL_SET.has(input.level)) {
      throw new SupportBundleError('invalid-input', `Nivel de log inválido: ${String(input?.level)}.`);
    }
    if (typeof input.source !== 'string' || !input.source.trim()) {
      throw new SupportBundleError('invalid-input', 'source es obligatorio en recordLog.');
    }
    if (typeof input.message !== 'string') {
      throw new SupportBundleError('invalid-input', 'message es obligatorio en recordLog.');
    }

    this.ensurePlainSubdirs();
    const summary: SupportBundleRedactionSummary = { totalRedactions: 0, byCategory: {} };
    const rawTimestamp =
      typeof input.timestamp === 'string' && input.timestamp ? input.timestamp : this.now().toISOString();

    let sanitizedMetadata: Record<string, unknown> | undefined;
    if (input.metadata !== undefined) {
      const redactedMeta = redactValueTracked(input.metadata, summary);
      sanitizedMetadata =
        redactedMeta && typeof redactedMeta === 'object' && !Array.isArray(redactedMeta)
          ? (redactedMeta as Record<string, unknown>)
          : { value: redactedMeta };
    }

    const sanitizedEntry = boundSerializedLogEntry(
      {
        timestamp: redactTextTracked(rawTimestamp, summary),
        level: input.level,
        source: redactTextTracked(input.source.trim(), summary),
        message: redactTextTracked(input.message, summary),
        ...(sanitizedMetadata !== undefined ? { metadata: sanitizedMetadata } : {}),
      },
      Math.min(this.defaultRetention.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES, this.defaultRetention.maxLogBytes),
    );

    const activePath = join(this.logsDir, ACTIVE_LOG_NAME);
    assertPlainRegularLogFile(activePath);

    const serializedLine = JSON.stringify(sanitizedEntry) + '\n';
    const entryBytes = Buffer.byteLength(serializedLine, 'utf8');
    const logCap = Math.min(this.defaultRetention.maxLogBytes, MAX_HARD_ACTIVE_LOG_BYTES);

    let rotatedBySize = false;
    const preStat = lstatSync(activePath, { throwIfNoEntry: false });
    if (preStat) {
      if (!preStat.isFile() || preStat.isSymbolicLink() || preStat.nlink !== 1) {
        throw new SupportBundleError('unsafe-path', `El archivo de log activo debe ser regular sin enlaces: ${activePath}`);
      }
      if (
        preStat.size > 0 &&
        (preStat.size >= MAX_HARD_ACTIVE_LOG_BYTES || preStat.size + entryBytes > logCap)
      ) {
        this.rotateActiveLog(this.defaultRetention.maxLogFiles);
        rotatedBySize = true;
      }
    }

    assertPlainRegularLogFile(activePath);
    const prefixNewline = activeFileNeedsTrailingNewline(activePath) ? '\n' : '';
    appendFileSync(activePath, prefixNewline + serializedLine, 'utf8');

    const postStat = lstatSync(activePath);
    if (postStat.size > logCap) {
      this.rotateActiveLog(this.defaultRetention.maxLogFiles);
      rotatedBySize = true;
    }
    if (rotatedBySize) {
      this.enforceRetentionSync(this.defaultRetention);
    }
    return sanitizedEntry;
  }

  async captureUnhandledError(
    kind: 'uncaughtException' | 'unhandledRejection',
    error: unknown,
  ): Promise<SupportLogEntry> {
    const summary: SupportBundleRedactionSummary = { totalRedactions: 0, byCategory: {} };
    let message: string;
    let metadata: Record<string, unknown>;
    try {
      if (error instanceof Error) {
        message = redactTextTracked(error.message, summary);
        const safeError = redactValueTracked<unknown>(error, summary) as Record<string, unknown>;
        metadata = { kind, error: safeError };
      } else {
        const redactedVal = redactValueTracked(error, summary);
        const rawMsg = typeof redactedVal === 'string' ? redactedVal : (JSON.stringify(redactedVal) ?? String(redactedVal));
        message = redactTextTracked(rawMsg, summary);
        metadata = { kind, value: redactedVal };
      }
    } catch {
      message = '[Error no serializable]';
      metadata = { kind };
    }
    return this.recordLog({
      level: 'error',
      source: kind,
      message,
      metadata,
    });
  }

  private rotateActiveLog(maxLogFiles: number): string[] {
    const activePath = join(this.logsDir, ACTIVE_LOG_NAME);
    const st = lstatSync(activePath, { throwIfNoEntry: false });
    if (!st) return [];
    assertPlainRegularLogFile(activePath);
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    const rotatedPath = join(this.logsDir, `arconte-support.${stamp}-${randomUUID().slice(0, 6)}.jsonl`);
    try {
      renameSync(activePath, rotatedPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return this.pruneRotatedLogFiles(maxLogFiles);
  }

  private pruneRotatedLogFiles(maxLogFiles: number): string[] {
    const removed: string[] = [];
    const rotated = readdirSync(this.logsDir, { withFileTypes: true })
      .filter(
        entry =>
          !entry.isSymbolicLink() &&
          entry.isFile() &&
          entry.name.startsWith('arconte-support.') &&
          entry.name !== ACTIVE_LOG_NAME &&
          entry.name.endsWith('.jsonl'),
      )
      .map(entry => {
        const full = join(this.logsDir, entry.name);
        const st = lstatSync(full, { throwIfNoEntry: false });
        if (!st) return null;
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
          throw new SupportBundleError('unsafe-path', `Archivo rotado inseguro o con enlace: ${full}`);
        }
        return { name: entry.name, full, mtimeMs: st.mtimeMs };
      })
      .filter((item): item is { name: string; full: string; mtimeMs: number } => item !== null)
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));

    while (rotated.length > maxLogFiles) {
      const oldest = rotated.shift()!;
      if (unlinkIgnoreEnoent(oldest.full)) {
        removed.push(relative(this.supportRoot, oldest.full).replace(/\\/g, '/'));
      }
    }
    return removed;
  }

  async applyRetention(partialPolicy?: Partial<SupportRetentionPolicy>): Promise<SupportRetentionReport> {
    this.ensurePlainSubdirs();
    const policy = this.validatePolicy({ ...this.defaultRetention, ...(partialPolicy ?? {}) });
    return this.enforceRetentionSync(policy);
  }

  private enforceRetentionSync(policy: SupportRetentionPolicy): SupportRetentionReport {
    let scannedFiles = 0;
    let removedFiles = 0;
    let removedBytes = 0;
    let remainingFiles = 0;
    let remainingBytes = 0;
    const removedRelativePaths: string[] = [];

    const checkNoSymlinksInDir = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          throw new SupportBundleError('unsafe-path', `Enlace simbólico detectado en soporte: ${full}`);
        }
        const st = lstatSync(full, { throwIfNoEntry: false });
        if (!st) continue;
        if (st.isSymbolicLink()) {
          throw new SupportBundleError('unsafe-path', `Enlace simbólico detectado en soporte: ${full}`);
        }
        if (st.isDirectory()) {
          checkNoSymlinksInDir(full);
        } else if (!st.isFile() || st.nlink !== 1) {
          throw new SupportBundleError('unsafe-path', `Archivo no regular o con enlace duro detectado en soporte: ${full}`);
        }
      }
    };
    for (const dir of [this.logsDir, this.tracesDir, this.testArtifactsDir, this.diagnosticsDir, this.previewsDir]) {
      checkNoSymlinksInDir(dir);
    }

    const activeLogPath = join(this.logsDir, ACTIVE_LOG_NAME);
    const logCap = Math.min(policy.maxLogBytes, MAX_HARD_ACTIVE_LOG_BYTES);
    const preActiveSt = lstatSync(activeLogPath, { throwIfNoEntry: false });
    if (preActiveSt) {
      if (!preActiveSt.isFile() || preActiveSt.isSymbolicLink() || preActiveSt.nlink !== 1) {
        throw new SupportBundleError('unsafe-path', `Archivo de log activo inseguro o con enlace: ${activeLogPath}`);
      }
      if (preActiveSt.size > logCap) {
        this.rotateActiveLog(policy.maxLogFiles);
      }
    }

    const keptEntries: Array<{ full: string; size: number; mtimeMs: number; rel: string; protectedActive: boolean }> = [];

    const rotatedAll = readdirSync(this.logsDir, { withFileTypes: true })
      .filter(
        e =>
          !e.isSymbolicLink() &&
          e.isFile() &&
          e.name.startsWith('arconte-support.') &&
          e.name !== ACTIVE_LOG_NAME &&
          e.name.endsWith('.jsonl'),
      )
      .map(e => {
        const full = join(this.logsDir, e.name);
        const st = lstatSync(full, { throwIfNoEntry: false });
        if (!st) return null;
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
          throw new SupportBundleError('unsafe-path', `Archivo rotado inseguro o con enlace: ${full}`);
        }
        return { full, size: st.size, mtimeMs: st.mtimeMs, name: e.name };
      })
      .filter((item): item is { full: string; size: number; mtimeMs: number; name: string } => item !== null)
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));

    const activeSt = lstatSync(activeLogPath, { throwIfNoEntry: false });
    scannedFiles += rotatedAll.length + (activeSt ? 1 : 0);
    if (activeSt) {
      if (!activeSt.isFile() || activeSt.isSymbolicLink() || activeSt.nlink !== 1) {
        throw new SupportBundleError('unsafe-path', `Archivo de log activo inseguro o con enlace: ${activeLogPath}`);
      }
      remainingFiles += 1;
      remainingBytes += activeSt.size;
      keptEntries.push({
        full: activeLogPath,
        size: activeSt.size,
        mtimeMs: activeSt.mtimeMs,
        rel: relative(this.supportRoot, activeLogPath).replace(/\\/g, '/'),
        protectedActive: true,
      });
    }

    const maxAgeMs = policy.maxTraceAgeDays * 24 * 60 * 60 * 1000;
    const nowMs = this.now().getTime();
    const excessCount = Math.max(0, rotatedAll.length - policy.maxLogFiles);
    for (let i = 0; i < rotatedAll.length; i++) {
      const item = rotatedAll[i]!;
      const rel = relative(this.supportRoot, item.full).replace(/\\/g, '/');
      if (i < excessCount || nowMs - item.mtimeMs > maxAgeMs) {
        if (unlinkIgnoreEnoent(item.full)) {
          removedFiles += 1;
          removedBytes += item.size;
          removedRelativePaths.push(rel);
        }
      } else {
        remainingFiles += 1;
        remainingBytes += item.size;
        keptEntries.push({ full: item.full, size: item.size, mtimeMs: item.mtimeMs, rel, protectedActive: false });
      }
    }

    const pruneDir = (dir: string, maxFileBytes: number) => {
      const dirSt = lstatSync(dir, { throwIfNoEntry: false });
      if (!dirSt || dirSt.isSymbolicLink() || !dirSt.isDirectory()) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          throw new SupportBundleError('unsafe-path', `Enlace simbólico detectado: ${full}`);
        }
        const st = lstatSync(full, { throwIfNoEntry: false });
        if (!st) continue;
        if (st.isSymbolicLink()) {
          throw new SupportBundleError('unsafe-path', `Enlace simbólico detectado: ${full}`);
        }
        if (st.isDirectory()) {
          pruneDir(full, maxFileBytes);
          continue;
        }
        if (!st.isFile() || st.nlink !== 1) {
          throw new SupportBundleError('unsafe-path', `Archivo no regular o con enlace duro detectado: ${full}`);
        }
        scannedFiles += 1;
        const rel = relative(this.supportRoot, full).replace(/\\/g, '/');
        const expired = nowMs - st.mtimeMs > maxAgeMs;
        const oversized = st.size > maxFileBytes;
        if (expired || oversized) {
          if (unlinkIgnoreEnoent(full)) {
            removedFiles += 1;
            removedBytes += st.size;
            removedRelativePaths.push(rel);
          }
        } else {
          remainingFiles += 1;
          remainingBytes += st.size;
          keptEntries.push({ full, size: st.size, mtimeMs: st.mtimeMs, rel, protectedActive: false });
        }
      }
    };

    pruneDir(this.tracesDir, policy.maxArtifactBytes);
    pruneDir(this.testArtifactsDir, policy.maxArtifactBytes);
    pruneDir(this.diagnosticsDir, policy.maxArtifactBytes);
    pruneDir(this.previewsDir, policy.maxArtifactBytes);

    // Presupuesto global en todas las subcarpetas de soporte
    const maxTotalBytes = policy.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    if (remainingBytes > maxTotalBytes) {
      const evictable = keptEntries
        .filter(item => !item.protectedActive)
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.rel.localeCompare(b.rel));
      for (const victim of evictable) {
        if (remainingBytes <= maxTotalBytes) break;
        if (unlinkIgnoreEnoent(victim.full)) {
          remainingFiles = Math.max(0, remainingFiles - 1);
          remainingBytes = Math.max(0, remainingBytes - victim.size);
          removedFiles += 1;
          removedBytes += victim.size;
          removedRelativePaths.push(victim.rel);
        }
      }
    }

    return {
      scannedFiles,
      removedFiles,
      removedBytes,
      remainingFiles,
      remainingBytes,
      removedRelativePaths,
    };
  }

  private sectionDir(section: SupportBundleIncludeSection): string {
    switch (section) {
      case 'logs':
        return this.logsDir;
      case 'traces':
        return this.tracesDir;
      case 'diagnostics':
        return this.diagnosticsDir;
      case 'test-artifacts':
        return this.testArtifactsDir;
    }
  }

  async previewSupportBundle(input: PreviewSupportBundleInput): Promise<SupportBundlePreview> {
    if (!input || typeof input.outputPath !== 'string') {
      throw new SupportBundleError('invalid-input', 'outputPath es obligatorio.');
    }
    this.ensurePlainSubdirs();
    const resolvedOutput = assertSafeLocalOutputPath(input.outputPath, 'outputPath', this.dataRoot);

    const requestedSections = input.includeSections ?? [...supportBundleIncludeSections];
    if (!Array.isArray(requestedSections) || requestedSections.length === 0) {
      throw new SupportBundleError('invalid-input', 'includeSections debe incluir al menos una sección.');
    }
    for (const sec of requestedSections) {
      if (!SECTION_SET.has(sec)) {
        throw new SupportBundleError('invalid-input', `Sección de soporte inválida: ${String(sec)}.`);
      }
    }

    const retentionApplied = input.retentionPolicy ? await this.applyRetention(input.retentionPolicy) : null;

    const redactions: SupportBundleRedactionSummary = { totalRedactions: 0, byCategory: {} };
    const files: SupportBundleFileManifestEntry[] = [];
    const fileExcerpts: SupportBundleFileExcerpt[] = [];
    const logExcerpt: SupportLogEntry[] = [];
    const warnings: string[] = [];

    const collectFiles = (dir: string, section: SupportBundleIncludeSection) => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= 500) { if (!warnings.includes('Se alcanzó el límite de archivos de la vista previa.')) warnings.push('Se alcanzó el límite de archivos de la vista previa.'); return; }
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          throw new SupportBundleError('unsafe-path', `Se rechazó enlace simbólico en sección ${section}: ${entry.name}`);
        }
        if (entry.isDirectory()) {
          collectFiles(full, section);
          continue;
        }
        if (!entry.isFile()) continue;

        const isJsonlLog = section === 'logs' && entry.name.endsWith('.jsonl');
        const { text: rawText, truncated: fileReadTruncated } = readBoundedUtf8(
          full,
          MAX_READ_FILE_BYTES,
          isJsonlLog ? 'tail' : 'head',
        );
        const rel = relative(this.supportRoot, full).replace(/\\/g, '/');
        if (fileReadTruncated) {
          warnings.push(
            isJsonlLog
              ? `Archivo ${rel} excedió 4 MiB y fue truncado al previsualizar: se conservan las entradas más recientes.`
              : `Archivo ${rel} excedió 4 MiB y fue truncado al previsualizar.`,
          );
        }

        if (isJsonlLog) {
          const lines = rawText.split(/\r?\n/);
          const sanitizedLines: string[] = [];
          for (let idx = 0; idx < lines.length; idx++) {
            const rawLine = lines[idx]!;
            if (!rawLine.trim()) continue;
            try {
              const parsed = JSON.parse(rawLine) as SupportLogEntry;
              const sanitized = redactValueTracked(parsed, redactions);
              logExcerpt.push(sanitized);
              if (logExcerpt.length > 200) logExcerpt.shift();
              sanitizedLines.push(JSON.stringify(sanitized));
            } catch {
              sanitizedLines.push(redactTextTracked(rawLine, redactions));
              warnings.push(`Línea JSONL no analizable omitida en ${rel} (línea ${idx + 1}).`);
            }
          }
          const sanitizedJsonl = sanitizedLines.join('\n');
          files.push({
            relativePath: rel,
            section,
            sizeBytes: Buffer.byteLength(sanitizedJsonl, 'utf8'),
            sha256: sha256Hex(sanitizedJsonl),
          });
        } else {
          const redactedText = redactTextTracked(rawText, redactions);
          files.push({
            relativePath: rel,
            section,
            sizeBytes: Buffer.byteLength(redactedText, 'utf8'),
            sha256: sha256Hex(redactedText),
          });
          const previewText = redactedText.slice(0, MAX_EXCERPT_CHARS);
          fileExcerpts.push({
            relativePath: rel,
            section,
            previewText,
            truncated: fileReadTruncated || redactedText.length > MAX_EXCERPT_CHARS,
          });
        }
      }
    };

    for (const sec of requestedSections) {
      collectFiles(this.sectionDir(sec), sec);
    }

    // X-13 P1-1: redactar notes ANTES de truncar para que secretos al final no se partan ni fuguen
    const trimmedNotes =
      typeof input.notes === 'string' && input.notes.trim()
        ? redactTextTracked(input.notes.trim(), redactions).slice(0, MAX_NOTES_CHARS)
        : null;

    const finalLogExcerpt = logExcerpt.slice(-200);
    const previewId = `sb_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const createdAt = this.now().toISOString();

    const payload: SupportBundlePayload = {
      format: 'arconte-support-bundle',
      schemaVersion: supportBundleSchemaVersion,
      exportedAt: createdAt,
      previewId,
      approvedByUser: true,
      privacyDisclaimer: PRIVACY_PATTERNS_DISCLAIMER,
      redactions,
      notes: trimmedNotes,
      files,
      fileExcerpts,
      logExcerpt: finalLogExcerpt,
    };

    const previewSha256 = computeCanonicalPreviewSha256({
      outputPath: resolvedOutput,
      files,
      redactions,
      notes: trimmedNotes,
      logExcerpt: finalLogExcerpt,
      fileExcerpts,
    });

    const preview: SupportBundlePreview = {
      schemaVersion: supportBundleSchemaVersion,
      previewId,
      createdAt,
      outputPath: resolvedOutput,
      previewSha256,
      requiresUserReview: true,
      privacyDisclaimer: PRIVACY_PATTERNS_DISCLAIMER,
      redactions,
      notes: trimmedNotes,
      files,
      fileExcerpts,
      logExcerpt: finalLogExcerpt,
      includedLogCount: finalLogExcerpt.length,
      retentionApplied,
      warnings,
    };

    const pendingPath = join(this.previewsDir, `${previewId}.json`);
    const stored: StoredPendingPreview = { preview, payload };
    writeProjectState(pendingPath, stored);
    this.enforceRetentionSync(this.defaultRetention);
    return preview;
  }

  async exportSupportBundle(input: ExportSupportBundleInput): Promise<ExportSupportBundleResult> {
    if (!input || input.userReviewedAndApproved !== true) {
      throw new SupportBundleError(
        'review-required',
        'El usuario debe revisar y aprobar la vista previa antes de exportar el paquete de soporte.',
      );
    }
    if (typeof input.previewId !== 'string' || !VALID_PREVIEW_ID.test(input.previewId)) {
      throw new SupportBundleError('invalid-input', 'previewId inválido.');
    }
    if (typeof input.previewSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(input.previewSha256)) {
      throw new SupportBundleError('security-violation', 'previewSha256 inválido o manipulado.');
    }

    this.ensurePlainSubdirs();
    const pendingPath = join(this.previewsDir, `${input.previewId}.json`);
    let pendingRaw: string;
    try {
      assertPlainFile(pendingPath);
      pendingRaw = readVerifiedFileByFd(pendingPath).toString('utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new SupportBundleError('not-found', `Vista previa no encontrada o ya consumida: ${input.previewId}`);
      }
      throw error;
    }

    let stored: StoredPendingPreview;
    try {
      stored = JSON.parse(pendingRaw) as StoredPendingPreview;
    } catch {
      throw new SupportBundleError('incompatible-store', 'Vista previa ilegible.');
    }

    if (
      !stored ||
      !stored.preview ||
      !stored.payload ||
      stored.preview.previewId !== input.previewId ||
      stored.payload.previewId !== input.previewId
    ) {
      throw new SupportBundleError('incompatible-store', 'Vista previa pendiente incompatible.');
    }

    const recomputedSha = computeCanonicalPreviewSha256({
      outputPath: stored.preview.outputPath,
      files: stored.payload.files ?? [],
      redactions: stored.payload.redactions,
      notes: stored.payload.notes ?? null,
      logExcerpt: stored.payload.logExcerpt ?? [],
      fileExcerpts: stored.payload.fileExcerpts ?? [],
      privacyDisclaimer: stored.payload.privacyDisclaimer ?? PRIVACY_PATTERNS_DISCLAIMER,
    });

    if (recomputedSha !== stored.preview.previewSha256 || recomputedSha !== input.previewSha256) {
      throw new SupportBundleError(
        'security-violation',
        'El SHA-256 de revisión no coincide con el contenido canónico congelado; exportación bloqueada.',
      );
    }

    const approvedOutputPath = assertSafeLocalOutputPath(stored.preview.outputPath, 'outputPath', this.dataRoot);
    if (input.destinationPath !== undefined) {
      const requestedDest = assertSafeLocalOutputPath(input.destinationPath, 'destinationPath', this.dataRoot);
      if (normalizePathForCompare(requestedDest) !== normalizePathForCompare(approvedOutputPath)) {
        throw new SupportBundleError(
          'security-violation',
          'destinationPath debe coincidir exactamente con la ruta aprobada en la vista previa.',
        );
      }
    }

    const finalPayload: SupportBundlePayload = {
      ...stored.payload,
      approvedByUser: true,
      exportedAt: this.now().toISOString(),
      privacyDisclaimer: stored.payload.privacyDisclaimer ?? PRIVACY_PATTERNS_DISCLAIMER,
    };

    const residualCheck = verifyNoKnownSensitivePatterns(finalPayload);
    if (!residualCheck.clean) {
      throw new SupportBundleError(
        'security-violation',
        `Se detectaron posibles patrones sensibles residuales (${residualCheck.hits.map(h => h.kind).slice(0, 4).join(', ')}); exportación bloqueada.`,
      );
    }

    mkdirSync(dirname(approvedOutputPath), { recursive: true });
    assertPlainDirectory(dirname(approvedOutputPath));
    writeProjectState(approvedOutputPath, finalPayload);
    unlinkIgnoreEnoent(pendingPath);

    const writtenBuf = readVerifiedFileByFd(approvedOutputPath);
    return {
      exportedPath: approvedOutputPath,
      bundleSha256: sha256Hex(writtenBuf),
      previewSha256: recomputedSha,
      bytesWritten: writtenBuf.length,
      redactions: finalPayload.redactions,
      payload: finalPayload,
    };
  }
}
