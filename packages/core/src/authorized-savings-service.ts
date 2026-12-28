import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
  type PathLike,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  authorizedSavingsSchemaVersion,
  AuthorizedSavingsError,
  functionalOutcomes,
  savingsPermissionStatuses,
  savingsTechniqueIds,
  type AuthorizedSavingsApi,
  type AuthorizedSavingsSnapshot,
  type FunctionalOutcome,
  type GrantSavingsAuthorizationInput,
  type RecordSavingsComparisonInput,
  type RevokeSavingsAuthorizationInput,
  type SavingsAuthorizationRecord,
  type SavingsComparisonRecord,
  type SavingsObservedRunSource,
  type SavingsParityEvaluationSource,
  type SavingsPermissionStatus,
  type SavingsRunMeasurement,
  type SavingsSummaryReport,
  type SavingsTechniqueDefinition,
  type SavingsTechniqueId,
  type SavingsTechniqueSummary,
} from '../../contracts/src/authorized-savings.ts';
import { maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, readBoundedFileByFd } from './security-primitives.ts';

const STATE_FORMAT = 'arconte-authorized-savings' as const;
const VALID_TECHNIQUES = new Set<SavingsTechniqueId>(savingsTechniqueIds);
const VALID_STATUSES = new Set<SavingsPermissionStatus>(savingsPermissionStatuses);
const VALID_OUTCOMES = new Set<FunctionalOutcome>(functionalOutcomes);
const PATH_QUEUES = new Map<string, Promise<void>>();

/**
 * Un bloqueo cuyo PID ya murió se recupera al momento. Si el PID sigue vivo (o lo reutilizó otro
 * programa) o el contenido es ilegible, solo se recupera cuando el archivo lleva más de este TTL sin
 * cambios. Cada sección crítica lee, valida y reemplaza un JSON acotado (segundos en el peor caso)
 * y quien espera se rinde a los 5 s por omisión: un titular vivo no llega a 2 minutos.
 */
const ORPHAN_LOCK_TTL_MS = 2 * 60 * 1000;
const MAX_LOCK_FILE_BYTES = 256;
// `pid:marca-de-tiempo`, con el testigo aleatorio que añaden las versiones nuevas.
const LOCK_OWNER_PATTERN = /^(\d{1,10}):\d{1,16}(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\n?$/;

export interface LockFileSnapshot {
  content: string;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  mtimeMs: number;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/** Lee identidad y contenido (acotado) del archivo de bloqueo; `undefined` si no existe. */
function readLockFileSnapshot(path: string): LockFileSnapshot | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new Error('El bloqueo del almacén de ahorro no es un archivo regular.');
    // Un byte de más basta para que un archivo sobredimensionado no encaje en el patrón y cuente como corrupto.
    const content = Buffer.alloc(Math.min(Number(stat.size), MAX_LOCK_FILE_BYTES + 1));
    const read = readSync(fd, content, 0, content.length, 0);
    return {
      content: content.subarray(0, read).toString('latin1'),
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeNs: stat.mtimeNs,
      mtimeMs: Number(stat.mtimeMs),
    };
  } finally {
    closeSync(fd);
  }
}

function parseLockOwnerPid(content: string): number | undefined {
  const match = LOCK_OWNER_PATTERN.exec(content);
  return match?.[1] ? Number(match[1]) : undefined;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Solo ESRCH prueba que el proceso ya no vive. EPERM (existe pero no podemos señalarlo) o un PID
    // que Node rechaza por estar fuera de rango cuentan como vivos: en la duda decide el TTL.
    return errorCode(error) !== 'ESRCH';
  }
}

function isOrphanLock(lock: LockFileSnapshot, nowMs: number): boolean {
  if (nowMs - lock.mtimeMs > ORPHAN_LOCK_TTL_MS) return true;
  // Contenido ilegible o corrupto: solo el TTL lo libera.
  const pid = parseLockOwnerPid(lock.content);
  return pid !== undefined && !isProcessAlive(pid);
}

function isSameLockFile(a: LockFileSnapshot, b: LockFileSnapshot): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.content === b.content;
}

const RECLAIM_GUARD_TTL_MS = 15_000;
const RETRY_WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function unlinkWithWindowsRetry(targetPath: string, ignoreMissing = true): boolean {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      unlinkSync(targetPath);
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') return ignoreMissing;
      if (attempt < 4 && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) {
        Atomics.wait(RETRY_WAIT_ARRAY, 0, 0, 15);
        continue;
      }
      return false;
    }
  }
  return false;
}

function withReclaimGuard<T>(lockPath: string, fn: () => T): { acquired: true; value: T } | { acquired: false } {
  const guardPath = `${lockPath}.reclaim-guard`;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const fd = openSync(guardPath, 'wx', 0o600);
      closeSync(fd);
      try {
        return { acquired: true, value: fn() };
      } finally {
        unlinkWithWindowsRetry(guardPath);
      }
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') return { acquired: false };
      try {
        const stat = lstatSync(guardPath, { throwIfNoEntry: false });
        if (stat && Date.now() - stat.mtimeMs > RECLAIM_GUARD_TTL_MS) {
          unlinkWithWindowsRetry(guardPath);
        }
      } catch {
        /* Reintentar en la siguiente iteración breve. */
      }
      Atomics.wait(RETRY_WAIT_ARRAY, 0, 0, 20);
    }
  }
  return { acquired: false };
}

/**
 * Serializa la retirada de un bloqueo mediante un archivo guardián sin desplazar nunca `lockPath`:
 * si el contenido o identidad cambió tras inspeccionarlo, no se toca el archivo vivo en `lockPath`.
 */
function removeLockFileIfExpected(
  lockPath: string,
  isExpected: (current: LockFileSnapshot) => boolean,
): 'removed' | 'missing' | 'kept' {
  const guarded = withReclaimGuard(lockPath, (): 'removed' | 'missing' | 'kept' => {
    let current: LockFileSnapshot | undefined;
    try {
      current = readLockFileSnapshot(lockPath);
    } catch {
      return 'kept';
    }
    if (!current) return 'missing';
    if (!isExpected(current)) return 'kept';
    return unlinkWithWindowsRetry(lockPath) ? 'removed' : 'kept';
  });
  return guarded.acquired ? guarded.value : 'kept';
}

/**
 * Retira el bloqueo huérfano `inspected` solo si la ruta sigue ocupada por ese mismo archivo, sin
 * cambios desde la inspección. Se exporta para las pruebas de carreras; no forma parte de la API
 * del servicio.
 */
export function reclaimOrphanLockFile(lockPath: string, inspected: LockFileSnapshot): 'removed' | 'missing' | 'kept' {
  return removeLockFileIfExpected(lockPath, parked => isSameLockFile(parked, inspected));
}

const TECHNIQUE_CATALOG: readonly SavingsTechniqueDefinition[] = [
  {
    id: 'prompt-deduplication',
    name: 'Deduplicación de prompts repetidos',
    description: 'Representa repeticiones exactas del contexto una sola vez e indica cuántas había. Conserva tu instrucción.',
    riskLevel: 'low',
    reversible: true,
    requiresExplicitAuthorization: true,
  },
  {
    id: 'verified-resume-summary',
    name: 'Resumen verificado para reanudación',
    description: 'Propone en Chat hasta dos referencias pertinentes del proyecto, contrastadas con archivos y Git. Revisa el texto antes de compartirlo.',
    riskLevel: 'low',
    reversible: true,
    requiresExplicitAuthorization: true,
  },
  {
    id: 'demonstration-replay',
    name: 'Reuso determinista de demostraciones',
    description: 'Ejecuta utilidades deterministas derivadas de demostraciones observadas sin reenviar prompts.',
    riskLevel: 'medium',
    reversible: true,
    requiresExplicitAuthorization: true,
  },
  {
    id: 'context-window-trim',
    name: 'Recorte acotado de contexto en línea',
    description: 'Limita fragmentos redundantes adjuntos respetando el umbral máximo autorizado por el proyecto.',
    riskLevel: 'medium',
    reversible: true,
    requiresExplicitAuthorization: true,
  },
  {
    id: 'worker-offload-routing',
    name: 'Descarga supervisada a obreros económicos',
    description: 'Delega borradores acotados y pruebas unitarias a obreros configurados manteniendo auditoría superior.',
    riskLevel: 'low',
    reversible: true,
    requiresExplicitAuthorization: true,
  },
];

interface PersistedAuthorizedSavingsState {
  format: typeof STATE_FORMAT;
  version: typeof authorizedSavingsSchemaVersion;
  updatedAt: string;
  authorizations: SavingsAuthorizationRecord[];
  comparisons: SavingsComparisonRecord[];
}

export interface AuthorizedSavingsServiceOptions {
  now?: () => Date;
  lockTimeoutMs?: number;
  getObservedRuns?: () => readonly SavingsObservedRunSource[] | Promise<readonly SavingsObservedRunSource[]>;
  getParityEvaluations?: () => readonly SavingsParityEvaluationSource[] | Promise<readonly SavingsParityEvaluationSource[]>;
  replaceFile?: (from: PathLike, to: PathLike) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function sanitizeText(value: unknown, maxLen = 280): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanIdentity(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new AuthorizedSavingsError('invalid-input', `Se requiere ${fieldName} válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed || sanitizeText(trimmed, 140) !== trimmed) {
    throw new AuthorizedSavingsError('invalid-input', `${fieldName} contiene caracteres inválidos o está vacío.`);
  }
  return trimmed;
}

function validateNonNegInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new AuthorizedSavingsError('invalid-input', `${fieldName} debe ser un entero finito >= 0.`);
  }
  return value;
}

function computeTokenSavingsPct(totalTokensBaseline: number, totalTokensOptimized: number): number {
  return Number((((totalTokensBaseline - totalTokensOptimized) / totalTokensBaseline) * 100).toFixed(4));
}

function isCleanPersistedIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value && sanitizeText(value, 140) === value;
}

function validateMeasurement(raw: unknown, label: string): SavingsRunMeasurement {
  if (!isRecord(raw)) {
    throw new AuthorizedSavingsError('invalid-input', `Medición ${label} inválida.`);
  }
  const runId = cleanIdentity(raw.runId, `${label}.runId`);
  const inputTokens = validateNonNegInt(raw.inputTokens, `${label}.inputTokens`);
  const outputTokens = validateNonNegInt(raw.outputTokens, `${label}.outputTokens`);
  const durationMs = validateNonNegInt(raw.durationMs, `${label}.durationMs`);
  if (typeof raw.functionalOutcome !== 'string' || !VALID_OUTCOMES.has(raw.functionalOutcome as FunctionalOutcome)) {
    throw new AuthorizedSavingsError('invalid-input', `${label}.functionalOutcome inválido.`);
  }
  if (typeof raw.evidenceRef !== 'string' || !raw.evidenceRef.trim() || sanitizeText(raw.evidenceRef, 200) !== raw.evidenceRef.trim()) {
    throw new AuthorizedSavingsError('invalid-input', `${label}.evidenceRef debe referenciar una medición real verificable.`);
  }
  const measurement: SavingsRunMeasurement = {
    runId,
    inputTokens,
    outputTokens,
    durationMs,
    functionalOutcome: raw.functionalOutcome as FunctionalOutcome,
    evidenceRef: raw.evidenceRef.trim(),
  };
  if (raw.cachedTokens !== undefined) {
    measurement.cachedTokens = validateNonNegInt(raw.cachedTokens, `${label}.cachedTokens`);
  }
  return measurement;
}

function isValidPersistedMeasurement(raw: unknown): raw is SavingsRunMeasurement {
  if (!isRecord(raw)) return false;
  if (!isCleanPersistedIdentity(raw.runId)) return false;
  if (typeof raw.inputTokens !== 'number' || !Number.isSafeInteger(raw.inputTokens) || raw.inputTokens < 0) return false;
  if (typeof raw.outputTokens !== 'number' || !Number.isSafeInteger(raw.outputTokens) || raw.outputTokens < 0) return false;
  if (typeof raw.durationMs !== 'number' || !Number.isSafeInteger(raw.durationMs) || raw.durationMs < 0) return false;
  if (raw.cachedTokens !== undefined && (typeof raw.cachedTokens !== 'number' || !Number.isSafeInteger(raw.cachedTokens) || raw.cachedTokens < 0)) return false;
  if (
    typeof raw.evidenceRef !== 'string' ||
    !raw.evidenceRef ||
    raw.evidenceRef.trim() !== raw.evidenceRef ||
    sanitizeText(raw.evidenceRef, 200) !== raw.evidenceRef
  ) {
    return false;
  }
  if (typeof raw.functionalOutcome !== 'string' || !VALID_OUTCOMES.has(raw.functionalOutcome as FunctionalOutcome)) return false;
  return true;
}

function isValidPersistedState(value: unknown): value is PersistedAuthorizedSavingsState {
  if (!isRecord(value)) return false;
  if (value.format !== STATE_FORMAT || value.version !== authorizedSavingsSchemaVersion) return false;
  if (!isIsoDate(value.updatedAt)) return false;
  if (!Array.isArray(value.authorizations) || !Array.isArray(value.comparisons)) return false;

  const activeKeys = new Set<string>();
  const authById = new Map<string, SavingsAuthorizationRecord>();
  for (const auth of value.authorizations) {
    if (!isRecord(auth)) return false;
    if (!isCleanPersistedIdentity(auth.authorizationId) || authById.has(auth.authorizationId)) return false;
    if (!isCleanPersistedIdentity(auth.projectId)) return false;
    if (typeof auth.techniqueId !== 'string' || !VALID_TECHNIQUES.has(auth.techniqueId as SavingsTechniqueId)) return false;
    if (typeof auth.status !== 'string' || !VALID_STATUSES.has(auth.status as SavingsPermissionStatus)) return false;
    if (typeof auth.grantedBy !== 'string' || !auth.grantedBy.trim()) return false;
    if (!isIsoDate(auth.grantedAt)) return false;
    if (auth.revokedAt !== null && !isIsoDate(auth.revokedAt)) return false;
    if (auth.revokeReason !== null && typeof auth.revokeReason !== 'string') return false;
    if (
      auth.maxContextTrimRatio !== null &&
      (typeof auth.maxContextTrimRatio !== 'number' || !Number.isFinite(auth.maxContextTrimRatio) || auth.maxContextTrimRatio <= 0 || auth.maxContextTrimRatio > 0.9)
    ) {
      return false;
    }
    if (auth.status === 'authorized') {
      if (auth.revokedAt !== null) return false;
      const key = JSON.stringify([auth.projectId, auth.techniqueId]);
      if (activeKeys.has(key)) return false;
      activeKeys.add(key);
    } else if (auth.revokedAt === null) {
      return false;
    }
    authById.set(auth.authorizationId, auth as unknown as SavingsAuthorizationRecord);
  }

  for (const cmp of value.comparisons) {
    if (!isRecord(cmp)) return false;
    if (!isCleanPersistedIdentity(cmp.comparisonId)) return false;
    if (!isCleanPersistedIdentity(cmp.projectId)) return false;
    if (typeof cmp.techniqueId !== 'string' || !VALID_TECHNIQUES.has(cmp.techniqueId as SavingsTechniqueId)) return false;
    if (!isCleanPersistedIdentity(cmp.authorizationId)) return false;
    const linkedAuth = authById.get(cmp.authorizationId);
    if (!linkedAuth || linkedAuth.projectId !== cmp.projectId || linkedAuth.techniqueId !== cmp.techniqueId) return false;
    if (!isCleanPersistedIdentity(cmp.evaluationSuiteId)) return false;
    if (!isValidPersistedMeasurement(cmp.baseline) || !isValidPersistedMeasurement(cmp.optimized)) return false;
    if (cmp.baseline.runId === cmp.optimized.runId) return false;
    if (cmp.baseline.evidenceRef === cmp.optimized.evidenceRef) return false;
    const expectedBase = cmp.baseline.inputTokens + cmp.baseline.outputTokens;
    const expectedOpt = cmp.optimized.inputTokens + cmp.optimized.outputTokens;
    if (expectedBase <= 0 || expectedOpt <= 0 || cmp.totalTokensBaseline !== expectedBase || cmp.totalTokensOptimized !== expectedOpt) return false;
    if (cmp.tokensSaved !== expectedBase - expectedOpt) return false;
    if (cmp.tokenSavingsPct !== computeTokenSavingsPct(expectedBase, expectedOpt)) return false;
    if (cmp.durationDeltaMs !== cmp.optimized.durationMs - cmp.baseline.durationMs) return false;
    const expectedParity = cmp.baseline.functionalOutcome === 'passed' && cmp.optimized.functionalOutcome === 'passed';
    if (cmp.functionalParityPreserved !== expectedParity) return false;
    if (!isIsoDate(cmp.recordedAt) || typeof cmp.notes !== 'string') return false;
  }

  return true;
}

export class AuthorizedSavingsService implements AuthorizedSavingsApi {
  readonly statePath: string;
  private readonly dataRoot: string;
  private readonly lockPath: string;
  private readonly lockTimeoutMs: number;
  private readonly nowOption?: () => Date;
  private readonly getObservedRunsOption?: AuthorizedSavingsServiceOptions['getObservedRuns'];
  private readonly getParityEvaluationsOption?: AuthorizedSavingsServiceOptions['getParityEvaluations'];
  private readonly replaceFileOption?: (from: PathLike, to: PathLike) => void;
  private state: PersistedAuthorizedSavingsState;

  constructor(dataRoot: string, options: AuthorizedSavingsServiceOptions = {}) {
    if (typeof dataRoot !== 'string' || !dataRoot.trim()) {
      throw new AuthorizedSavingsError('invalid-input', 'Se requiere una carpeta dataRoot válida.');
    }
    this.dataRoot = resolve(dataRoot);
    ensurePlainDirectory(this.dataRoot);
    this.nowOption = options.now;
    this.lockTimeoutMs =
      typeof options.lockTimeoutMs === 'number' && Number.isFinite(options.lockTimeoutMs) && options.lockTimeoutMs > 0
        ? options.lockTimeoutMs
        : 5000;
    this.getObservedRunsOption = options.getObservedRuns;
    this.getParityEvaluationsOption = options.getParityEvaluations;
    this.replaceFileOption = options.replaceFile;
    this.statePath = join(this.dataRoot, 'authorized-savings-v1.json');
    this.lockPath = `${this.statePath}.lock`;
    this.state = this.loadState();
  }

  private nowIso(): string {
    const now = this.nowOption ? this.nowOption() : new Date();
    if (!Number.isFinite(now.getTime())) {
      throw new AuthorizedSavingsError('invalid-input', 'Reloj del servicio inválido.');
    }
    return now.toISOString();
  }

  private loadState(): PersistedAuthorizedSavingsState {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    let stat;
    try {
      stat = lstatSync(this.statePath, { bigint: true, throwIfNoEntry: false });
    } catch (error) {
      throw new AuthorizedSavingsError('unsafe-state', `No se pudo inspeccionar el almacén de ahorro: ${sanitizeText(error instanceof Error ? error.message : String(error), 160)}`);
    }
    if (!stat) {
      return {
        format: STATE_FORMAT,
        version: authorizedSavingsSchemaVersion,
        updatedAt: this.nowIso(),
        authorizations: [],
        comparisons: [],
      };
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
      throw new AuthorizedSavingsError('unsafe-state', 'El archivo de ahorro autorizado debe ser un archivo regular sin enlaces.');
    }
    let raw: string;
    try {
      raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes).toString('utf8');
    } catch (error) {
      throw new AuthorizedSavingsError('unsafe-state', `Lectura insegura del almacén de ahorro: ${sanitizeText(error instanceof Error ? error.message : String(error), 160)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AuthorizedSavingsError('incompatible-store', 'El almacén de ahorro autorizado está corrupto (JSON inválido).');
    }
    if (!isValidPersistedState(parsed)) {
      throw new AuthorizedSavingsError('incompatible-store', 'Esquema incompatible en el almacén de ahorro autorizado.');
    }
    return parsed;
  }

  private commitCandidateState(candidate: PersistedAuthorizedSavingsState): void {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    writeProjectState(this.statePath, candidate, this.replaceFileOption);
    this.state = candidate;
  }

  private async acquireCrossProcessLock(): Promise<() => void> {
    const deadline = Date.now() + this.lockTimeoutMs;
    const token = randomUUID();
    let sharingRetries = 0;
    for (;;) {
      assertNoSymlinkSegments(this.lockPath, { allowMissingSuffix: true });
      const ownerRecord = `${process.pid}:${Date.now()}:${token}\n`;
      let opening = true;
      try {
        const fd = openSync(this.lockPath, 'wx', 0o600);
        opening = false;
        try {
          writeSync(fd, ownerRecord);
        } finally {
          closeSync(fd);
        }
        // Solo se retira si sigue siendo el nuestro: si otro proceso lo dio por huérfano, no se borra el suyo.
        return () => {
          removeLockFileIfExpected(this.lockPath, parked => parked.content === ownerRecord);
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        // Windows can briefly deny exclusive creation while a sibling removes
        // its lock. Never reclaim an inaccessible file or retry a failed write.
        if (opening && process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY') &&
            sharingRetries < 4 && Date.now() + 15 < deadline) {
          sharingRetries++;
          await new Promise(resolveWait => setTimeout(resolveWait, 15));
          continue;
        }
        if (code !== 'EEXIST') {
          throw new AuthorizedSavingsError(
            'unsafe-state',
            `No se pudo bloquear el almacén de ahorro: ${sanitizeText(error instanceof Error ? error.message : String(error), 160)}`,
          );
        }
        if (this.reclaimOrphanLock()) {
          if (Date.now() >= deadline) {
            throw new AuthorizedSavingsError('unsafe-state', 'El almacén de ahorro autorizado está bloqueado por otro proceso.');
          }
          await new Promise(resolveWait => setTimeout(resolveWait, 10));
          continue;
        }
        if (Date.now() >= deadline) {
          throw new AuthorizedSavingsError('unsafe-state', 'El almacén de ahorro autorizado está bloqueado por otro proceso.');
        }
        await new Promise(resolveWait => setTimeout(resolveWait, 10));
      }
    }
  }

  /**
   * Retira el bloqueo si su dueño murió o venció el TTL. Devuelve `true` cuando la ruta quedó libre
   * y conviene reintentar ya; ante cualquier duda deja el bloqueo como está.
   */
  private reclaimOrphanLock(): boolean {
    try {
      const inspected = readLockFileSnapshot(this.lockPath);
      if (!inspected) return true;
      if (!isOrphanLock(inspected, Date.now())) return false;
      return reclaimOrphanLockFile(this.lockPath, inspected) !== 'kept';
    } catch {
      return false;
    }
  }

  private async loadObservedRuns(): Promise<SavingsObservedRunSource[]> {
    if (this.getObservedRunsOption) {
      return [...(await this.getObservedRunsOption())];
    }
    // Reading a context permission must not initialize clients or their history readers.
    // Load these only for an explicit comparison, outside the dispatch import graph.
    const { resolveObservedRuns } = await import('./observed-run-samples.ts');
    const samples = resolveObservedRuns(this.dataRoot);
    const out: SavingsObservedRunSource[] = [];
    for (const sample of samples) {
      if (
        typeof sample.inputTokens === 'number' &&
        Number.isSafeInteger(sample.inputTokens) &&
        sample.inputTokens >= 0 &&
        typeof sample.outputTokens === 'number' &&
        Number.isSafeInteger(sample.outputTokens) &&
        sample.outputTokens >= 0
      ) {
        out.push({
          runId: sample.id,
          projectId: sample.projectId,
          inputTokens: sample.inputTokens,
          outputTokens: sample.outputTokens,
          evidenceRef: `${sample.provenance}#${sample.id}`,
        });
      }
    }
    return out;
  }

  private async loadParityEvaluations(observedRuns: readonly SavingsObservedRunSource[]): Promise<SavingsParityEvaluationSource[]> {
    if (this.getParityEvaluationsOption) {
      return [...(await this.getParityEvaluationsOption())];
    }
    const qaStateFile = join(this.dataRoot, 'qa', 'evaluation-v1.json');
    if (!existsSync(qaStateFile)) return [];
    const { QaEvaluationService } = await import('./qa-evaluation-service.ts');
    const qa = await new QaEvaluationService(this.dataRoot).getSnapshot();
    const obsByRun = new Map(observedRuns.map(item => [item.runId, item]));
    const out: SavingsParityEvaluationSource[] = [];
    for (const cmp of qa.comparisons) {
      out.push({
        evaluationRef: `qa:cmp:${cmp.id}`,
        suiteId: cmp.taskKey,
        projectId: obsByRun.get(cmp.baseline.evidenceRunId)?.projectId ?? '',
        runId: cmp.baseline.evidenceRunId,
        outcome: cmp.baseline.functionalTestPassed ? 'passed' : 'failed',
        contaminated: !cmp.comparable,
      });
      out.push({
        evaluationRef: `qa:cmp:${cmp.id}`,
        suiteId: cmp.taskKey,
        projectId: obsByRun.get(cmp.candidate.evidenceRunId)?.projectId ?? '',
        runId: cmp.candidate.evidenceRunId,
        outcome: cmp.candidate.functionalTestPassed ? 'passed' : 'failed',
        contaminated: !cmp.comparable,
      });
    }
    for (const run of qa.runs) {
      out.push({
        evaluationRef: `qa:run:${run.id}`,
        suiteId: run.datasetId,
        projectId: obsByRun.get(run.id)?.projectId ?? '',
        runId: run.id,
        outcome: run.passed ? 'passed' : 'failed',
        contaminated: run.contaminated,
      });
    }
    return out;
  }

  private async withStateLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const prior = PATH_QUEUES.get(this.statePath) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolveLock => {
      release = resolveLock;
    });
    const tail = prior.then(() => current, () => current);
    PATH_QUEUES.set(this.statePath, tail);
    try {
      await prior;
      const releaseFileLock = await this.acquireCrossProcessLock();
      try {
        this.state = this.loadState();
        return await fn();
      } finally {
        releaseFileLock();
      }
    } finally {
      release();
      if (PATH_QUEUES.get(this.statePath) === tail) {
        PATH_QUEUES.delete(this.statePath);
      }
    }
  }

  private validateTechniqueId(value: unknown): SavingsTechniqueId {
    if (typeof value !== 'string' || !VALID_TECHNIQUES.has(value as SavingsTechniqueId)) {
      throw new AuthorizedSavingsError('invalid-input', 'Técnica de ahorro desconocida.');
    }
    return value as SavingsTechniqueId;
  }

  private findActiveAuthorizationIn(
    state: PersistedAuthorizedSavingsState,
    projectId: string,
    techniqueId: SavingsTechniqueId,
  ): SavingsAuthorizationRecord | undefined {
    return state.authorizations.find(
      auth => auth.projectId === projectId && auth.techniqueId === techniqueId && auth.status === 'authorized',
    );
  }

  async listTechniques(): Promise<SavingsTechniqueDefinition[]> {
    return TECHNIQUE_CATALOG.map(item => structuredClone(item));
  }

  /** Main only. Re-read the atomically replaced store at the final synchronous send barrier. */
  contextPermissions(projectId: string): SavingsAuthorizationRecord[] {
    return this.loadState().authorizations.filter(a => a.projectId === projectId && a.status === 'authorized' &&
      ['prompt-deduplication', 'verified-resume-summary', 'context-window-trim'].includes(a.techniqueId));
  }

  async getSnapshot(projectId?: string): Promise<AuthorizedSavingsSnapshot> {
    const filterPid = projectId !== undefined ? cleanIdentity(projectId, 'projectId') : null;
    return this.withStateLock(() => {
      const authorizations = this.state.authorizations
        .filter(a => !filterPid || a.projectId === filterPid)
        .map(a => structuredClone(a));
      const comparisons = this.state.comparisons
        .filter(c => !filterPid || c.projectId === filterPid)
        .map(c => structuredClone(c));
      return {
        schemaVersion: authorizedSavingsSchemaVersion,
        statePath: this.statePath,
        updatedAt: this.state.updatedAt,
        techniques: TECHNIQUE_CATALOG.map(item => structuredClone(item)),
        authorizations,
        comparisons,
      };
    });
  }

  async isAuthorized(projectId: string, techniqueId: SavingsTechniqueId): Promise<boolean> {
    const pid = cleanIdentity(projectId, 'projectId');
    const tid = this.validateTechniqueId(techniqueId);
    return this.withStateLock(() => Boolean(this.findActiveAuthorizationIn(this.state, pid, tid)));
  }

  async grantAuthorization(input: GrantSavingsAuthorizationInput): Promise<SavingsAuthorizationRecord> {
    if (!isRecord(input as unknown)) throw new AuthorizedSavingsError('invalid-input', 'Entrada de autorización inválida.');
    const projectId = cleanIdentity(input.projectId, 'projectId');
    const techniqueId = this.validateTechniqueId(input.techniqueId);
    const grantedBy = input.grantedBy !== undefined ? sanitizeText(input.grantedBy, 120) || 'user' : 'user';
    let maxContextTrimRatio: number | null = null;
    if (input.maxContextTrimRatio !== undefined) {
      if (
        typeof input.maxContextTrimRatio !== 'number' ||
        !Number.isFinite(input.maxContextTrimRatio) ||
        input.maxContextTrimRatio <= 0 ||
        input.maxContextTrimRatio > 0.9
      ) {
        throw new AuthorizedSavingsError('invalid-input', 'maxContextTrimRatio debe estar en el rango (0, 0.9].');
      }
      maxContextTrimRatio = input.maxContextTrimRatio;
    }

    return this.withStateLock(() => {
      const candidate = structuredClone(this.state);
      const now = this.nowIso();
      const existingActive = this.findActiveAuthorizationIn(candidate, projectId, techniqueId);
      if (existingActive) {
        existingActive.status = 'revoked';
        existingActive.revokedAt = now;
        existingActive.revokeReason = 'Reemplazada por nueva autorización';
      }

      const record: SavingsAuthorizationRecord = {
        authorizationId: `sauth-${randomUUID()}`,
        projectId,
        techniqueId,
        status: 'authorized',
        grantedBy,
        grantedAt: now,
        revokedAt: null,
        revokeReason: null,
        maxContextTrimRatio,
      };
      candidate.authorizations.push(record);
      candidate.updatedAt = now;
      this.commitCandidateState(candidate);
      return structuredClone(record);
    });
  }

  async revokeAuthorization(input: RevokeSavingsAuthorizationInput): Promise<SavingsAuthorizationRecord> {
    if (!isRecord(input as unknown)) throw new AuthorizedSavingsError('invalid-input', 'Entrada de revocación inválida.');
    const projectId = cleanIdentity(input.projectId, 'projectId');
    const techniqueId = this.validateTechniqueId(input.techniqueId);
    const reason = input.reason !== undefined ? sanitizeText(input.reason, 240) || null : null;

    return this.withStateLock(() => {
      const candidate = structuredClone(this.state);
      const active = this.findActiveAuthorizationIn(candidate, projectId, techniqueId);
      if (!active) {
        throw new AuthorizedSavingsError('not-found', 'No hay autorización activa para revocar en ese proyecto/técnica.');
      }
      const now = this.nowIso();
      active.status = 'revoked';
      active.revokedAt = now;
      active.revokeReason = reason;
      candidate.updatedAt = now;
      this.commitCandidateState(candidate);
      return structuredClone(active);
    });
  }

  async recordComparison(input: RecordSavingsComparisonInput): Promise<SavingsComparisonRecord> {
    if (!isRecord(input as unknown)) throw new AuthorizedSavingsError('invalid-input', 'Entrada de comparación inválida.');
    const projectId = cleanIdentity(input.projectId, 'projectId');
    const techniqueId = this.validateTechniqueId(input.techniqueId);
    const evaluationSuiteId = cleanIdentity(input.evaluationSuiteId, 'evaluationSuiteId');
    const baseline = validateMeasurement(input.baseline, 'baseline');
    const optimized = validateMeasurement(input.optimized, 'optimized');
    if (baseline.runId === optimized.runId) {
      throw new AuthorizedSavingsError('invalid-input', 'baseline.runId y optimized.runId deben ser ejecuciones distintas.');
    }
    if (baseline.evidenceRef === optimized.evidenceRef) {
      throw new AuthorizedSavingsError('invalid-input', 'baseline.evidenceRef y optimized.evidenceRef deben ser evidencias distintas.');
    }
    const totalTokensBaseline = baseline.inputTokens + baseline.outputTokens;
    const totalTokensOptimized = optimized.inputTokens + optimized.outputTokens;
    if (totalTokensBaseline <= 0 || totalTokensOptimized <= 0) {
      throw new AuthorizedSavingsError('invalid-input', 'baseline y optimized deben tener tokens reales medidos mayores que 0.');
    }

    const tokensSaved = totalTokensBaseline - totalTokensOptimized;
    const tokenSavingsPct = computeTokenSavingsPct(totalTokensBaseline, totalTokensOptimized);
    const durationDeltaMs = optimized.durationMs - baseline.durationMs;
    const functionalParityPreserved =
      baseline.functionalOutcome === 'passed' && optimized.functionalOutcome === 'passed';
    const notes = sanitizeText(input.notes ?? '', 400);

    const observedRuns = await this.loadObservedRuns();
    const obsBase = observedRuns.find(r => r.projectId === projectId && r.runId === baseline.runId);
    const obsOpt = observedRuns.find(r => r.projectId === projectId && r.runId === optimized.runId);
    if (!obsBase || !obsOpt) {
      throw new AuthorizedSavingsError(
        'invalid-input',
        'Las ejecuciones baseline y optimized deben existir en registros observados reales del proyecto.',
      );
    }
    if (
      obsBase.inputTokens !== baseline.inputTokens ||
      obsBase.outputTokens !== baseline.outputTokens ||
      obsOpt.inputTokens !== optimized.inputTokens ||
      obsOpt.outputTokens !== optimized.outputTokens
    ) {
      throw new AuthorizedSavingsError(
        'invalid-input',
        'Los tokens reportados no coinciden con las mediciones observadas reales.',
      );
    }

    const parityEvaluations = await this.loadParityEvaluations(observedRuns);
    const findEvals = (runId: string) => {
      const matches = parityEvaluations.filter(
        ev => ev.projectId === projectId && ev.suiteId === evaluationSuiteId && ev.runId === runId,
      );
      if (matches.some(ev => ev.contaminated === true)) {
        throw new AuthorizedSavingsError('invalid-input', 'Paridad funcional no verificada contra una evaluación comparable válida.');
      }
      return matches;
    };
    const evalsBase = findEvals(baseline.runId);
    const evalsOpt = findEvals(optimized.runId);

    const evidenceValid = (
      measurement: SavingsRunMeasurement,
      obs: SavingsObservedRunSource,
      evals: readonly SavingsParityEvaluationSource[],
    ) => measurement.evidenceRef === obs.evidenceRef || evals.some(ev => ev.evaluationRef === measurement.evidenceRef);
    if (!evidenceValid(baseline, obsBase, evalsBase) || !evidenceValid(optimized, obsOpt, evalsOpt)) {
      throw new AuthorizedSavingsError(
        'invalid-input',
        'La referencia de evidencia no coincide con el origen observado ni con una evaluación verificada.',
      );
    }

    if (
      evalsBase.some(ev => ev.outcome !== baseline.functionalOutcome) ||
      evalsOpt.some(ev => ev.outcome !== optimized.functionalOutcome)
    ) {
      throw new AuthorizedSavingsError('invalid-input', 'El resultado funcional declarado contradice la evaluación verificada.');
    }

    if (functionalParityPreserved && (evalsBase.length === 0 || evalsOpt.length === 0)) {
      throw new AuthorizedSavingsError(
        'invalid-input',
        'Paridad funcional no verificada contra una evaluación comparable válida.',
      );
    }

    return this.withStateLock(async () => {
      const activeAuth = this.findActiveAuthorizationIn(this.state, projectId, techniqueId);
      if (!activeAuth) {
        throw new AuthorizedSavingsError('not-authorized', `La técnica "${techniqueId}" no está autorizada o fue revocada para "${projectId}".`);
      }

      const candidate = structuredClone(this.state);
      const now = this.nowIso();
      const record: SavingsComparisonRecord = {
        comparisonId: `scmp-${randomUUID()}`,
        projectId,
        techniqueId,
        authorizationId: activeAuth.authorizationId,
        evaluationSuiteId,
        baseline,
        optimized,
        totalTokensBaseline,
        totalTokensOptimized,
        tokensSaved,
        tokenSavingsPct,
        durationDeltaMs,
        functionalParityPreserved,
        recordedAt: now,
        notes,
      };

      candidate.comparisons.push(record);
      candidate.updatedAt = now;
      this.commitCandidateState(candidate);
      return structuredClone(record);
    });
  }

  async getProjectSummary(projectId: string): Promise<SavingsSummaryReport> {
    const pid = cleanIdentity(projectId, 'projectId');
    return this.withStateLock(() => {
      const records = this.state.comparisons.filter(c => c.projectId === pid);
      const byMap = new Map<SavingsTechniqueId, SavingsTechniqueSummary>();
      for (const id of savingsTechniqueIds) {
        byMap.set(id, {
          techniqueId: id,
          comparisonCount: 0,
          verifiedParityCount: 0,
          degradedOrFailedCount: 0,
          tokensSavedTotal: 0,
          tokensSavedWithParity: 0,
        });
      }

      let verifiedParityCount = 0;
      let degradedOrFailedCount = 0;
      let tokensSavedTotal = 0;
      let tokensSavedWithParity = 0;
      let pctSum = 0;
      let totalDurationDeltaMs = 0;

      for (const rec of records) {
        const bucket = byMap.get(rec.techniqueId)!;
        bucket.comparisonCount += 1;
        bucket.tokensSavedTotal += rec.tokensSaved;
        tokensSavedTotal += rec.tokensSaved;
        pctSum += rec.tokenSavingsPct;
        totalDurationDeltaMs += rec.durationDeltaMs;

        if (rec.functionalParityPreserved) {
          verifiedParityCount += 1;
          tokensSavedWithParity += rec.tokensSaved;
          bucket.verifiedParityCount += 1;
          bucket.tokensSavedWithParity += rec.tokensSaved;
        } else {
          degradedOrFailedCount += 1;
          bucket.degradedOrFailedCount += 1;
        }
      }

      return {
        projectId: pid,
        totalComparisons: records.length,
        verifiedParityCount,
        degradedOrFailedCount,
        tokensSavedTotal,
        tokensSavedWithParity,
        averageTokenSavingsPct: records.length > 0 ? Number((pctSum / records.length).toFixed(4)) : 0,
        totalDurationDeltaMs,
        byTechnique: savingsTechniqueIds.map(id => byMap.get(id)!),
      };
    });
  }
}
