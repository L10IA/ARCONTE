import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ContextMemoryError,
  type ContextMemoryImportInput,
  type ContextMemoryImportResult,
  type ContextMemoryProject,
  type ContextMemorySnapshot,
  type ContextMemorySourceInput,
} from '../../contracts/src/context-memory.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { isLocalAbsolutePath } from './security-primitives.ts';

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_BATCH_SIZE = 2;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const DEFAULT_BACKOFF_FACTOR = 2;
const MAX_CODEX_DEPTH = 8;

export interface ContextMemorySyncTarget {
  importIncremental(input?: ContextMemoryImportInput): ContextMemoryImportResult | Promise<ContextMemoryImportResult>;
  getSnapshot?(): ContextMemorySnapshot | Promise<ContextMemorySnapshot>;
}

export interface ContextMemorySyncSchedulerOptions {
  /** Nominal interval between completed sync cycles in milliseconds. Defaults to 60_000 ms. */
  intervalMs?: number;
  /** Delay before the first scheduled tick after start(). Defaults to `intervalMs` (or 0 when `runOnStart` is true). */
  initialDelayMs?: number;
  /** When true and `initialDelayMs` is omitted, schedules the first tick at 0 ms on start(). */
  runOnStart?: boolean;
  /** Maximum number of source files processed per synchronous batch before yielding with setImmediate. Defaults to 2. */
  batchSize?: number;
  /** Initial retry delay in milliseconds after a transient failure. Defaults to 1_000 ms. */
  baseBackoffMs?: number;
  /** Upper bound for exponential backoff in milliseconds. Defaults to 60_000 ms. */
  maxBackoffMs?: number;
  /** Multiplier applied per consecutive failure. Defaults to 2. */
  backoffFactor?: number;
  /** Optional random jitter ratio in [0, 0.5] applied to backoff delays. Defaults to 0. */
  jitterRatio?: number;
  /** Optional import input passed to the sync target and used for batched source discovery. */
  importInput?: ContextMemoryImportInput;
  claudeRoot?: string | null;
  codexRoot?: string | null;
  antigravityRoot?: string | null;
  sources?: readonly ContextMemorySourceInput[];
  projects?: readonly ContextMemoryProject[];
  /** Optional custom source discovery hook for cooperative batching. */
  discoverSources?: () => readonly ContextMemorySourceInput[] | Promise<readonly ContextMemorySourceInput[]>;
  onCycleComplete?: (result: ContextMemorySyncCycleResult) => void;
  onCycleError?: (error: Error, status: ContextMemorySyncStatus) => void;
  now?: () => Date;
  monotonicNow?: () => number;
  random?: () => number;
}

export interface ContextMemorySyncStatus {
  running: boolean;
  inFlight: boolean;
  disposed: boolean;
  completedCycles: number;
  failedCycles: number;
  skippedOverlaps: number;
  consecutiveFailures: number;
  lastSyncAt: string | null;
  lastDurationMs: number | null;
  maxYieldLagMs: number;
  lastError: string | null;
  currentBackoffMs: number | null;
  nextScheduledDelayMs: number | null;
}

export interface ContextMemorySyncCycleResult {
  executed: boolean;
  coalesced: boolean;
  ok: boolean;
  batches: number;
  yields: number;
  maxYieldLagMs: number;
  durationMs: number;
  result: ContextMemoryImportResult | null;
  error: string | null;
}

type EntryType = 'directory' | 'file' | 'missing' | 'other';

function roundMs(value: number): number {
  return Math.round(Math.max(0, value) * 100) / 100;
}

function normalizePathKey(filePath: string): string {
  const resolved = resolve(filePath).replace(/[\\/]+/g, '/');
  return process.platform === 'win32' || /^[a-zA-Z]:\//.test(resolved) ? resolved.toLowerCase() : resolved;
}

function entryType(targetPath: string): EntryType {
  if (!isLocalAbsolutePath(targetPath)) {
    throw new ContextMemoryError('invalid-input', 'Se necesita una ruta local absoluta.');
  }
  let stat;
  try {
    stat = lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
  if (stat.isSymbolicLink()) return 'other';
  return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
}

function isPlainDirectory(directory: string): boolean {
  const type = entryType(directory);
  if (type === 'missing') return false;
  if (type !== 'directory') return false;
  try {
    assertPlainDirectory(directory);
    return true;
  } catch {
    return false;
  }
}

function listPlainEntries(directory: string): { path: string; name: string; type: EntryType }[] {
  let names: string[];
  try {
    names = readdirSync(directory).sort();
  } catch {
    return [];
  }
  const entries: { path: string; name: string; type: EntryType }[] = [];
  for (const name of names) {
    const entryPath = join(directory, name);
    let type: EntryType;
    try {
      type = entryType(entryPath);
    } catch {
      type = 'other';
    }
    if (type === 'directory' || type === 'file') {
      entries.push({ path: entryPath, name, type });
    }
  }
  return entries;
}

function discoverSafeSourceTargets(
  claudeRoot: string | null | undefined,
  codexRoot: string | null | undefined,
  antigravityRoot: string | null | undefined,
  explicitSources: readonly ContextMemorySourceInput[] | undefined,
): ContextMemorySourceInput[] {
  const targets = new Map<string, ContextMemorySourceInput>();
  const addTarget = (target: ContextMemorySourceInput): void => {
    const key = normalizePathKey(target.filePath);
    if (!targets.has(key)) targets.set(key, target);
  };

  if (typeof claudeRoot === 'string') {
    if (!isLocalAbsolutePath(claudeRoot)) {
      throw new ContextMemoryError('invalid-input', 'Las carpetas de historial deben indicarse mediante rutas locales absolutas.');
    }
    const projectsDir = join(resolve(claudeRoot), 'projects');
    if (isPlainDirectory(projectsDir)) {
      for (const folder of listPlainEntries(projectsDir)) {
        if (folder.type !== 'directory') continue;
        for (const file of listPlainEntries(folder.path)) {
          if (file.type === 'file' && file.name.endsWith('.jsonl')) {
            addTarget({ provider: 'claude-code', filePath: file.path, projectSlug: folder.name });
          }
        }
      }
    }
  }

  if (typeof codexRoot === 'string') {
    if (!isLocalAbsolutePath(codexRoot)) {
      throw new ContextMemoryError('invalid-input', 'Las carpetas de historial deben indicarse mediante rutas locales absolutas.');
    }
    const sessionsDir = join(resolve(codexRoot), 'sessions');
    const walk = (directory: string, depth: number): void => {
      for (const entry of listPlainEntries(directory)) {
        if (entry.type === 'file' && entry.name.endsWith('.jsonl')) {
          addTarget({ provider: 'codex', filePath: entry.path });
        } else if (entry.type === 'directory' && depth < MAX_CODEX_DEPTH) {
          walk(entry.path, depth + 1);
        }
      }
    };
    if (isPlainDirectory(sessionsDir)) walk(sessionsDir, 0);
  }

  if (typeof antigravityRoot === 'string') {
    if (!isLocalAbsolutePath(antigravityRoot)) {
      throw new ContextMemoryError('invalid-input', 'Las carpetas de historial deben indicarse mediante rutas locales absolutas.');
    }
    const brainDir = join(resolve(antigravityRoot), 'brain');
    if (isPlainDirectory(brainDir)) {
      for (const convFolder of listPlainEntries(brainDir)) {
        if (convFolder.type !== 'directory') continue;
        const rootTranscript = join(convFolder.path, 'transcript.jsonl');
        if (entryType(rootTranscript) === 'file') {
          addTarget({ provider: 'antigravity', filePath: rootTranscript, projectSlug: convFolder.name });
        }
        const sysGenDir = join(convFolder.path, '.system_generated');
        const logsDir = join(sysGenDir, 'logs');
        if (isPlainDirectory(sysGenDir) && isPlainDirectory(logsDir)) {
          const logTranscript = join(logsDir, 'transcript.jsonl');
          if (entryType(logTranscript) === 'file') {
            addTarget({ provider: 'antigravity', filePath: logTranscript, projectSlug: convFolder.name });
          }
        }
      }
    }
  }

  for (const source of explicitSources ?? []) {
    if (!isLocalAbsolutePath(source.filePath)) {
      throw new ContextMemoryError('invalid-input', 'Las fuentes de historial deben indicarse mediante rutas locales absolutas.');
    }
    const filePath = resolve(source.filePath);
    let projectSlug = source.projectSlug;
    if (!projectSlug && source.provider === 'claude-code' && basename(dirname(dirname(filePath))) === 'projects') {
      projectSlug = basename(dirname(filePath));
    }
    addTarget(projectSlug !== undefined ? { provider: source.provider, filePath, projectSlug } : { provider: source.provider, filePath });
  }

  return [...targets.values()];
}

function yieldImmediate(): Promise<void> {
  return new Promise<void>(resolveYield => {
    setImmediate(resolveYield);
  });
}

function validatePositiveFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ContextMemoryError('invalid-input', `${name} debe ser un número finito mayor que cero.`);
  }
  return value;
}

function validateNonNegativeFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new ContextMemoryError('invalid-input', `${name} debe ser un número finito mayor o igual que cero.`);
  }
  return value;
}

function mergeImportResults(
  accumulated: ContextMemoryImportResult | null,
  next: ContextMemoryImportResult,
  options: { countScannedFiles: boolean } = { countScannedFiles: true },
): ContextMemoryImportResult {
  if (!accumulated) {
    return {
      ...next,
      skipped: [...next.skipped],
    };
  }
  return {
    startedAt: accumulated.startedAt,
    finishedAt: next.finishedAt,
    filesScanned: accumulated.filesScanned + (options.countScannedFiles ? next.filesScanned : 0),
    filesUnchanged: accumulated.filesUnchanged + (options.countScannedFiles ? next.filesUnchanged : 0),
    filesRead: accumulated.filesRead + next.filesRead,
    filesReset: accumulated.filesReset + next.filesReset,
    bytesParsed: accumulated.bytesParsed + next.bytesParsed,
    messagesImported: accumulated.messagesImported + next.messagesImported,
    duplicatesSkipped: accumulated.duplicatesSkipped + next.duplicatesSkipped,
    linesMalformed: accumulated.linesMalformed + next.linesMalformed,
    conversationsCreated: accumulated.conversationsCreated + next.conversationsCreated,
    conversationsReclassified: accumulated.conversationsReclassified + next.conversationsReclassified,
    skipped: [...accumulated.skipped, ...next.skipped],
    budgetExhausted: accumulated.budgetExhausted || next.budgetExhausted,
    stateWritten: accumulated.stateWritten || next.stateWritten,
    snapshot: next.snapshot,
  };
}

/**
 * Non-blocking background scheduler for incremental context memory imports.
 * Uses chained `setTimeout` (`unref()`), single-flight concurrency protection,
 * cooperative `setImmediate` yielding across source batches, and bounded exponential backoff.
 */
export class ContextMemorySyncScheduler {
  private readonly target: ContextMemorySyncTarget;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly batchSize: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly backoffFactor: number;
  private readonly jitterRatio: number;
  private readonly configuredInput: ContextMemoryImportInput | undefined;
  private readonly discoverHook: ContextMemorySyncSchedulerOptions['discoverSources'];
  private readonly onCycleComplete: ContextMemorySyncSchedulerOptions['onCycleComplete'];
  private readonly onCycleError: ContextMemorySyncSchedulerOptions['onCycleError'];
  private readonly now: () => Date;
  private readonly monotonicNow: () => number;
  private readonly random: () => number;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private activeCyclePromise: Promise<ContextMemorySyncCycleResult> | null = null;
  private running = false;
  private disposed = false;
  private completedCycles = 0;
  private failedCycles = 0;
  private skippedOverlaps = 0;
  private consecutiveFailures = 0;
  private lastSyncAt: string | null = null;
  private lastDurationMs: number | null = null;
  private maxYieldLagMs = 0;
  private lastError: string | null = null;
  private currentBackoffMs: number | null = null;
  private nextScheduledDelayMs: number | null = null;

  constructor(target: ContextMemorySyncTarget, options: ContextMemorySyncSchedulerOptions = {}) {
    if (!target || typeof target.importIncremental !== 'function') {
      throw new ContextMemoryError('invalid-input', 'El destino de sincronización debe exponer importIncremental().');
    }
    this.target = target;
    this.intervalMs = validatePositiveFinite(options.intervalMs ?? DEFAULT_INTERVAL_MS, 'intervalMs');
    const defaultInitial = options.runOnStart ? 0 : this.intervalMs;
    this.initialDelayMs = validateNonNegativeFinite(options.initialDelayMs ?? defaultInitial, 'initialDelayMs');

    const rawBatchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    if (!Number.isSafeInteger(rawBatchSize) || rawBatchSize < 1) {
      throw new ContextMemoryError('invalid-input', 'batchSize debe ser un entero positivo.');
    }
    this.batchSize = rawBatchSize;

    this.baseBackoffMs = validatePositiveFinite(options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS, 'baseBackoffMs');
    this.maxBackoffMs = validatePositiveFinite(options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS, 'maxBackoffMs');
    if (this.maxBackoffMs < this.baseBackoffMs) {
      throw new ContextMemoryError('invalid-input', 'maxBackoffMs debe ser mayor o igual que baseBackoffMs.');
    }
    this.backoffFactor = options.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
    if (!Number.isFinite(this.backoffFactor) || this.backoffFactor < 1) {
      throw new ContextMemoryError('invalid-input', 'backoffFactor debe ser mayor o igual que 1.');
    }
    this.jitterRatio = options.jitterRatio ?? 0;
    if (!Number.isFinite(this.jitterRatio) || this.jitterRatio < 0 || this.jitterRatio > 0.5) {
      throw new ContextMemoryError('invalid-input', 'jitterRatio debe estar entre 0 y 0.5.');
    }

    const base = options.importInput;
    const merged: ContextMemoryImportInput = {
      ...(base?.claudeRoot !== undefined ? { claudeRoot: base.claudeRoot } : {}),
      ...(base?.codexRoot !== undefined ? { codexRoot: base.codexRoot } : {}),
      ...(base?.antigravityRoot !== undefined ? { antigravityRoot: base.antigravityRoot } : {}),
      ...(base?.sources !== undefined ? { sources: base.sources } : {}),
      ...(base?.projects !== undefined ? { projects: base.projects } : {}),
      ...(options.claudeRoot !== undefined ? { claudeRoot: options.claudeRoot } : {}),
      ...(options.codexRoot !== undefined ? { codexRoot: options.codexRoot } : {}),
      ...(options.antigravityRoot !== undefined ? { antigravityRoot: options.antigravityRoot } : {}),
      ...(options.sources !== undefined ? { sources: options.sources } : {}),
      ...(options.projects !== undefined ? { projects: options.projects } : {}),
    };
    this.configuredInput = Object.keys(merged).length > 0 ? merged : undefined;
    this.discoverHook = options.discoverSources;
    this.onCycleComplete = options.onCycleComplete;
    this.onCycleError = options.onCycleError;
    this.now = options.now ?? (() => new Date());
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.random = options.random ?? (() => Math.random());
  }

  start(): void {
    if (this.disposed) {
      throw new Error('ContextMemorySyncScheduler has been disposed.');
    }
    if (this.running) return;
    this.running = true;
    if (!this.activeCyclePromise && !this.timer) {
      this.scheduleNext(this.initialDelayMs);
    }
  }

  stop(): void {
    this.running = false;
    this.clearTimer();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
  }

  async waitForIdle(): Promise<void> {
    while (this.activeCyclePromise) {
      await this.activeCyclePromise;
    }
  }

  getStatus(): ContextMemorySyncStatus {
    return {
      running: this.running,
      inFlight: this.activeCyclePromise !== null,
      disposed: this.disposed,
      completedCycles: this.completedCycles,
      failedCycles: this.failedCycles,
      skippedOverlaps: this.skippedOverlaps,
      consecutiveFailures: this.consecutiveFailures,
      lastSyncAt: this.lastSyncAt,
      lastDurationMs: this.lastDurationMs,
      maxYieldLagMs: this.maxYieldLagMs,
      lastError: this.lastError,
      currentBackoffMs: this.currentBackoffMs,
      nextScheduledDelayMs: this.nextScheduledDelayMs,
    };
  }

  async triggerNow(): Promise<ContextMemorySyncCycleResult> {
    if (this.disposed) {
      throw new Error('ContextMemorySyncScheduler has been disposed.');
    }
    if (this.activeCyclePromise) {
      this.skippedOverlaps += 1;
      const shared = await this.activeCyclePromise;
      return {
        ...shared,
        executed: false,
        coalesced: true,
      };
    }
    this.clearTimer();
    return this.launchCycle();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextScheduledDelayMs = null;
  }

  private computeNextDelayMs(): number {
    if (this.consecutiveFailures === 0) return this.intervalMs;
    const raw = this.baseBackoffMs * Math.pow(this.backoffFactor, this.consecutiveFailures - 1);
    const bounded = Math.min(this.maxBackoffMs, raw);
    if (this.jitterRatio === 0) return Math.round(bounded);
    const spread = bounded * this.jitterRatio;
    const offset = (this.random() * 2 - 1) * spread;
    return Math.max(1, Math.min(this.maxBackoffMs, Math.round(bounded + offset)));
  }

  private scheduleNext(delayMs: number): void {
    this.clearTimer();
    if (!this.running || this.disposed) return;
    const normalizedDelay = Math.max(0, Math.round(delayMs));
    this.nextScheduledDelayMs = normalizedDelay;
    const timer = setTimeout(() => {
      this.timer = null;
      this.nextScheduledDelayMs = null;
      void this.executeScheduledTick();
    }, normalizedDelay);
    timer.unref?.();
    this.timer = timer;
  }

  private async executeScheduledTick(): Promise<void> {
    if (!this.running || this.disposed) return;
    if (this.activeCyclePromise) {
      this.skippedOverlaps += 1;
      await this.activeCyclePromise;
      return;
    }
    await this.launchCycle();
  }

  private launchCycle(): Promise<ContextMemorySyncCycleResult> {
    let resolveCycle!: (result: ContextMemorySyncCycleResult) => void;
    const gatePromise = new Promise<ContextMemorySyncCycleResult>(resolve => {
      resolveCycle = resolve;
    });
    this.activeCyclePromise = gatePromise;

    void this.runCycle().then(({ cycleResult, errorObj }) => {
      this.activeCyclePromise = null;
      if (this.running && !this.disposed) {
        const nextDelay = this.consecutiveFailures > 0
          ? (this.currentBackoffMs ?? this.computeNextDelayMs())
          : this.intervalMs;
        this.scheduleNext(nextDelay);
      }
      if (errorObj) {
        this.onCycleError?.(errorObj, this.getStatus());
      } else {
        this.onCycleComplete?.(cycleResult);
      }
      resolveCycle(cycleResult);
    });

    return gatePromise;
  }

  private async filterChangedTargets(discovered: readonly ContextMemorySourceInput[]): Promise<ContextMemorySourceInput[]> {
    if (discovered.length === 0 || typeof this.target.getSnapshot !== 'function') {
      return [...discovered];
    }
    const snapshot = await this.target.getSnapshot();
    const cursorByPath = new Map(snapshot.files.map(cursor => [normalizePathKey(cursor.filePath), cursor]));
    const changed: ContextMemorySourceInput[] = [];
    for (const target of discovered) {
      const cursor = cursorByPath.get(normalizePathKey(target.filePath));
      if (!cursor || cursor.pending) {
        changed.push(target);
        continue;
      }
      try {
        const stat = lstatSync(target.filePath);
        if (stat.isFile() && stat.size === cursor.sizeBytes && stat.mtimeMs === cursor.mtimeMs) {
          continue;
        }
      } catch {
        // Missing or unreadable file is passed through so importIncremental handles/skips it cleanly.
      }
      changed.push(target);
    }
    return changed;
  }

  private async runCycle(): Promise<{ cycleResult: ContextMemorySyncCycleResult; errorObj: Error | null }> {
    const cycleStart = this.monotonicNow();
    let cycleMaxYieldLag = 0;
    let batchesExecuted = 0;
    let yields = 0;
    let aggregated: ContextMemoryImportResult | null = null;
    let cycleError: string | null = null;
    let errorObj: Error | null = null;
    let ok = false;

    try {
      const input = this.configuredInput;
      const hasDiscoverableInput =
        this.discoverHook !== undefined ||
        (input !== undefined && (
          input.claudeRoot !== undefined ||
          input.codexRoot !== undefined ||
          input.antigravityRoot !== undefined ||
          input.sources !== undefined
        ));

      if (!hasDiscoverableInput) {
        const res = await this.target.importIncremental(input);
        batchesExecuted = 1;
        aggregated = res;
      } else {
        const hookSources = this.discoverHook ? await this.discoverHook() : [];
        const combinedSources = [...hookSources, ...(input?.sources ?? [])];
        const discovered = discoverSafeSourceTargets(
          input?.claudeRoot,
          input?.codexRoot,
          input?.antigravityRoot,
          combinedSources,
        );
        const changedTargets = await this.filterChangedTargets(discovered);
        const projectsField = input?.projects !== undefined ? { projects: input.projects } : {};

        if (changedTargets.length === 0) {
          const res = await this.target.importIncremental({
            claudeRoot: input?.claudeRoot ?? null,
            codexRoot: input?.codexRoot ?? null,
            antigravityRoot: input?.antigravityRoot ?? null,
            ...(input?.sources !== undefined ? { sources: input.sources } : {}),
            ...projectsField,
          });
          batchesExecuted = 1;
          aggregated = res;
        } else {
          const batches: ContextMemorySourceInput[][] = [];
          for (let index = 0; index < changedTargets.length; index += this.batchSize) {
            batches.push(changedTargets.slice(index, index + this.batchSize));
          }

          const hasHintRoots = typeof input?.claudeRoot === 'string' || typeof input?.antigravityRoot === 'string';
          const singleBatchWithHints = batches.length === 1 && hasHintRoots;

          for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
            if (this.disposed) break;
            const batch = batches[batchIndex]!;
            const batchInput: ContextMemoryImportInput = singleBatchWithHints
              ? {
                  claudeRoot: input?.claudeRoot ?? null,
                  codexRoot: null,
                  antigravityRoot: input?.antigravityRoot ?? null,
                  sources: batch,
                  ...projectsField,
                }
              : {
                  claudeRoot: null,
                  codexRoot: null,
                  antigravityRoot: null,
                  sources: batch,
                  ...projectsField,
                };
            const res = await this.target.importIncremental(batchInput);
            batchesExecuted += 1;
            aggregated = mergeImportResults(aggregated, res, { countScannedFiles: true });

            const hasMoreWork = batchIndex < batches.length - 1 || (!singleBatchWithHints && hasHintRoots);
            if (hasMoreWork && !this.disposed) {
              const yieldStart = this.monotonicNow();
              await yieldImmediate();
              const yieldLagMs = this.monotonicNow() - yieldStart;
              yields += 1;
              cycleMaxYieldLag = Math.max(cycleMaxYieldLag, yieldLagMs);
            }
          }

          if (!this.disposed && !singleBatchWithHints && hasHintRoots) {
            const hintsRes = await this.target.importIncremental({
              claudeRoot: input?.claudeRoot ?? null,
              codexRoot: null,
              antigravityRoot: input?.antigravityRoot ?? null,
              sources: [],
              ...projectsField,
            });
            aggregated = mergeImportResults(aggregated, hintsRes, { countScannedFiles: false });
          }
        }
      }

      ok = true;
      this.completedCycles += 1;
      this.consecutiveFailures = 0;
      this.currentBackoffMs = null;
      this.lastError = null;
      this.lastSyncAt = aggregated?.finishedAt ?? this.now().toISOString();
    } catch (error) {
      ok = false;
      errorObj = error instanceof Error ? error : new Error(String(error));
      cycleError = errorObj.message;
      this.failedCycles += 1;
      this.consecutiveFailures += 1;
      this.lastError = errorObj.message;
      this.currentBackoffMs = this.computeNextDelayMs();
    } finally {
      const durationMs = roundMs(this.monotonicNow() - cycleStart);
      const roundedLag = roundMs(cycleMaxYieldLag);
      this.lastDurationMs = durationMs;
      this.maxYieldLagMs = Math.max(this.maxYieldLagMs, roundedLag);
    }

    const cycleResult: ContextMemorySyncCycleResult = {
      executed: true,
      coalesced: false,
      ok,
      batches: batchesExecuted,
      yields,
      maxYieldLagMs: roundMs(cycleMaxYieldLag),
      durationMs: this.lastDurationMs ?? 0,
      result: aggregated,
      error: cycleError,
    };
    return { cycleResult, errorObj };
  }
}
