import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  NativeParityError,
  type NativeParityComparisonRecord,
  type ParityCheckOutcome,
  type ParityCheckSpec,
  type ParityRunnerFn,
  type ParityRunnerOutcome,
  type ParityTokenComparison,
  type ParityVerdict,
  type RunParityComparisonInput,
} from '../../contracts/src/native-parity.ts';
import { clampText, serializeWithinLimit } from './bounded-json-store.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_DIRS = 5000;
const MAX_SUMMARY_CHARS = 4000;
const MAX_CHECK_DETAIL_CHARS = 2000;
const MAX_FREE_TEXT_SCAN_CHARS = 16_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.arconte', 'dist', 'out']);
const SNAPSHOT_LIMITS_TEXT = `más de ${MAX_SNAPSHOT_FILES} archivos, alguno mayor de ${MAX_FILE_BYTES / (1024 * 1024)} MiB o una carpeta ilegible`;

interface TreeSnapshot {
  hashes: Map<string, string>;
  /** `false` cuando algo del árbol quedó fuera de la instantánea; nunca se trata como árbol verificado. */
  complete: boolean;
}

function sanitizeRunnerOutcome(raw: unknown): ParityRunnerOutcome {
  const candidate = raw as Record<string, unknown> | null;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    !Number.isInteger(candidate.exitCode) ||
    typeof candidate.durationMs !== 'number' ||
    !Number.isFinite(candidate.durationMs) ||
    candidate.durationMs < 0 ||
    typeof candidate.summary !== 'string'
  ) {
    throw new NativeParityError('invalid-input', 'El ejecutor devolvió un resultado inválido: exitCode entero, durationMs y summary son obligatorios.');
  }
  // Solo se conservan los campos del contrato. Un conteo de tokens que no sea un entero no negativo
  // se registra como no medido (null), nunca como cero ni como NaN.
  const tokenCount = (value: unknown): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  return {
    exitCode: candidate.exitCode as number,
    durationMs: candidate.durationMs,
    inputTokens: tokenCount(candidate.inputTokens),
    outputTokens: tokenCount(candidate.outputTokens),
    summary: clampText(redactSensitiveText(candidate.summary.slice(0, MAX_FREE_TEXT_SCAN_CHARS)), MAX_SUMMARY_CHARS),
  };
}

interface NativeParityStoreState {
  schemaVersion: 1;
  comparisons: NativeParityComparisonRecord[];
}

function sha256Buffer(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function snapshotTreeHashes(rootPath: string): TreeSnapshot {
  const root = resolve(rootPath);
  const hashes = new Map<string, string>();
  const stack: string[] = [root];
  let complete = true;
  let visitedDirs = 0;
  while (stack.length > 0) {
    const dir = stack.pop()!;
    visitedDirs += 1;
    if (visitedDirs > MAX_SNAPSHOT_DIRS) return { hashes, complete: false };
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      complete = false;
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).replace(/\\/g, '/');
      if (entry.isSymbolicLink() || isSensitiveProjectPath(rel)) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      // Un archivo de más: la instantánea ya no cubre el árbol y se dice, en lugar de cortar en silencio.
      if (hashes.size >= MAX_SNAPSHOT_FILES) return { hashes, complete: false };
      const stat = lstatSync(full);
      if (stat.size > MAX_FILE_BYTES) {
        complete = false;
        continue;
      }
      const buf = readBoundedFileByFd(full, MAX_FILE_BYTES, { projectRoot: root });
      hashes.set(rel, sha256Buffer(buf));
    }
  }
  return { hashes, complete };
}

function treeDigest(hashes: Map<string, string>): string {
  const sorted = Array.from(hashes.entries()).sort(([a], [b]) => a.localeCompare(b));
  return sha256Buffer(Buffer.from(JSON.stringify(sorted), 'utf8'));
}

function diffChangedFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed = new Set<string>();
  for (const [rel, hash] of after.entries()) {
    if (before.get(rel) !== hash) changed.add(rel);
  }
  for (const rel of before.keys()) {
    if (!after.has(rel)) changed.add(rel);
  }
  return Array.from(changed).sort();
}

function copyCleanWorkspace(sourceRoot: string, destRoot: string): void {
  const resolvedSource = resolve(sourceRoot);
  ensurePlainDirectory(destRoot);
  cpSync(resolvedSource, destRoot, {
    recursive: true,
    dereference: false,
    filter: src => {
      const rel = relative(resolvedSource, src).replace(/\\/g, '/');
      if (!rel) return true;
      const base = src.split(/[\\/]/).pop()?.toLowerCase() ?? '';
      if (SKIP_DIRS.has(base) || isSensitiveProjectPath(rel)) return false;
      try {
        if (lstatSync(src).isSymbolicLink()) return false;
      } catch {
        return false;
      }
      return true;
    },
  });
}

function computeTokenComparison(arconte: ParityRunnerOutcome, native: ParityRunnerOutcome): ParityTokenComparison {
  const arconteTotal =
    arconte.inputTokens !== null && arconte.outputTokens !== null
      ? arconte.inputTokens + arconte.outputTokens
      : null;
  const nativeTotal =
    native.inputTokens !== null && native.outputTokens !== null
      ? native.inputTokens + native.outputTokens
      : null;
  return {
    arconteTotalTokens: arconteTotal,
    nativeTotalTokens: nativeTotal,
    deltaTokens: arconteTotal !== null && nativeTotal !== null ? arconteTotal - nativeTotal : null,
  };
}

export class NativeParityService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly scratchDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new NativeParityError('invalid-input', 'NativeParityService requiere dataRoot local absoluto.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'native-parity');
    this.scratchDir = join(this.baseDir, 'scratch');
    this.statePath = join(this.baseDir, 'comparisons-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): NativeParityStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, comparisons: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as NativeParityStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.comparisons)) {
      throw new NativeParityError('invalid-state', 'Registro de NativeParityService corrupto.');
    }
    return parsed;
  }

  private saveState(state: NativeParityStoreState): void {
    ensurePlainDirectory(this.baseDir);
    let json: string;
    try {
      // Es un historial de comparativas: si no cabe, se retira la más antigua y se conserva la reciente.
      json = serializeWithinLimit(state, MAX_STORE_BYTES, current => {
        if (current.comparisons.length <= 1) return false;
        current.comparisons.shift();
        return true;
      });
    } catch {
      throw new NativeParityError('invalid-state', 'La comparativa no cabe en el registro de NativeParityService.');
    }
    writeBytesAtomic(this.statePath, json);
  }

  private async evaluateSide(
    workspaceRoot: string,
    baseHashes: Map<string, string>,
    runner: ParityRunnerFn,
    checks: ParityCheckSpec[],
    context: { accountId: string; modelId: string; taskPrompt: string },
  ) {
    const outcome = sanitizeRunnerOutcome(await runner(workspaceRoot, context));
    const after = snapshotTreeHashes(workspaceRoot);
    const afterHashes = after.hashes;
    const changedFiles = diffChangedFiles(baseHashes, afterHashes);
    const checkOutcomes: ParityCheckOutcome[] = [];
    for (const check of checks) {
      const res = await check.verify(workspaceRoot);
      checkOutcomes.push({
        checkId: check.checkId,
        passed: res?.passed === true,
        detail: clampText(redactSensitiveText(String(res?.detail ?? '').slice(0, MAX_FREE_TEXT_SCAN_CHARS)), MAX_CHECK_DETAIL_CHARS),
      });
    }
    return {
      outcome,
      changedFiles,
      checks: checkOutcomes,
      allChecksPassed: checkOutcomes.every(c => c.passed),
      workspaceSha256After: treeDigest(afterHashes),
      snapshotComplete: after.complete,
    };
  }

  async runParityComparison(input: RunParityComparisonInput): Promise<NativeParityComparisonRecord> {
    if (!input.projectId.trim() || !input.accountId.trim() || !input.modelId.trim() || !input.taskPrompt.trim()) {
      throw new NativeParityError('invalid-input', 'projectId, accountId, modelId y taskPrompt son obligatorios.');
    }
    if (!Array.isArray(input.checks) || input.checks.length === 0) {
      throw new NativeParityError('invalid-input', 'Se requiere al menos una comprobación determinista.');
    }
    if (!isLocalAbsolutePath(input.baseWorkspaceRoot) || !existsSync(input.baseWorkspaceRoot)) {
      throw new NativeParityError('path-rejected', 'baseWorkspaceRoot debe existir localmente y ser absoluto.');
    }
    const baseRoot = resolve(input.baseWorkspaceRoot);
    assertNoSymlinkSegments(baseRoot);
    if (!lstatSync(baseRoot).isDirectory()) {
      throw new NativeParityError('path-rejected', 'baseWorkspaceRoot debe ser un directorio real.');
    }

    const base = snapshotTreeHashes(baseRoot);
    if (!base.complete) {
      // Sin una base cubierta por completo no hay `baseTreeSha256` que respalde clones limpios.
      throw new NativeParityError(
        'path-rejected',
        `baseWorkspaceRoot excede lo que la comparativa puede verificar completo (${SNAPSHOT_LIMITS_TEXT}).`,
      );
    }
    const baseHashes = base.hashes;
    const baseTreeSha256 = treeDigest(baseHashes);
    const comparisonId = `par-${randomUUID().slice(0, 12)}`;
    const runScratch = join(this.scratchDir, comparisonId);
    const arconteWs = join(runScratch, 'arconte-ws');
    const nativeWs = join(runScratch, 'native-ws');

    try {
      copyCleanWorkspace(baseRoot, arconteWs);
      copyCleanWorkspace(baseRoot, nativeWs);
      const arconteClone = snapshotTreeHashes(arconteWs);
      const nativeClone = snapshotTreeHashes(nativeWs);
      if (
        !arconteClone.complete ||
        !nativeClone.complete ||
        treeDigest(arconteClone.hashes) !== baseTreeSha256 ||
        treeDigest(nativeClone.hashes) !== baseTreeSha256
      ) {
        throw new NativeParityError('drift-detected', 'Las copias aisladas no coinciden con baseTreeSha256.');
      }

      const context = {
        accountId: input.accountId,
        modelId: input.modelId,
        taskPrompt: input.taskPrompt,
      };
      const arconte = await this.evaluateSide(arconteWs, baseHashes, input.arconteRunner, input.checks, context);
      const native = await this.evaluateSide(nativeWs, baseHashes, input.nativeRunner, input.checks, context);

      const arconteSet = new Set(arconte.changedFiles);
      const nativeSet = new Set(native.changedFiles);
      const union = new Set([...arconte.changedFiles, ...native.changedFiles]);
      const intersectionCount = arconte.changedFiles.filter(f => nativeSet.has(f)).length;
      const fileOverlapRatio = union.size === 0 ? 1 : Number((intersectionCount / union.size).toFixed(4));
      const onlyInArconte = arconte.changedFiles.filter(f => !nativeSet.has(f));
      const onlyInNative = native.changedFiles.filter(f => !arconteSet.has(f));

      const arconteOk = arconte.allChecksPassed && arconte.outcome.exitCode === 0;
      const nativeOk = native.allChecksPassed && native.outcome.exitCode === 0;
      let verdict: ParityVerdict;
      if (arconteOk && nativeOk) verdict = 'equivalent';
      else if (arconteOk && !nativeOk) verdict = 'arconte-better';
      else if (!arconteOk && nativeOk) verdict = 'native-better';
      else verdict = 'both-failed';

      if (verdict === 'equivalent' && fileOverlapRatio === 0 && union.size > 0) {
        verdict = 'divergent';
      }
      // Con una instantánea parcial no se puede afirmar que ambos lados tocaron lo mismo.
      if (verdict === 'equivalent' && (!arconte.snapshotComplete || !native.snapshotComplete)) {
        verdict = 'divergent';
      }

      const tokenComparison = computeTokenComparison(arconte.outcome, native.outcome);
      const evidenceSha256 = sha256Buffer(
        Buffer.from(
          JSON.stringify({
            comparisonId,
            baseTreeSha256,
            verdict,
            arconteAfter: arconte.workspaceSha256After,
            nativeAfter: native.workspaceSha256After,
            arconte: { exitCode: arconte.outcome.exitCode, changedFiles: arconte.changedFiles, checks: arconte.checks, snapshotComplete: arconte.snapshotComplete },
            native: { exitCode: native.outcome.exitCode, changedFiles: native.changedFiles, checks: native.checks, snapshotComplete: native.snapshotComplete },
            tokenComparison,
          }),
          'utf8',
        ),
      );

      const record: NativeParityComparisonRecord = {
        comparisonId,
        projectId: input.projectId,
        accountId: input.accountId,
        modelId: input.modelId,
        taskPrompt: redactSensitiveText(input.taskPrompt),
        executionMode: input.executionMode,
        baseTreeSha256,
        verdict,
        fileOverlapRatio,
        onlyInArconte,
        onlyInNative,
        tokenComparison,
        arconte,
        native,
        evidenceSha256,
        createdAt: this.now().toISOString(),
      };

      const state = this.loadState();
      state.comparisons.push(record);
      this.saveState(state);
      return structuredClone(record);
    } finally {
      try {
        rmSync(runScratch, { recursive: true, force: true });
      } catch {
        // Mejor esfuerzo en limpieza temporal
      }
    }
  }

  getComparison(comparisonId: string): NativeParityComparisonRecord {
    const found = this.loadState().comparisons.find(c => c.comparisonId === comparisonId);
    if (!found) {
      throw new NativeParityError('not-found', `Comparativa no encontrada: ${comparisonId}`);
    }
    return structuredClone(found);
  }

  listComparisons(projectId?: string): NativeParityComparisonRecord[] {
    return structuredClone(this.loadState().comparisons.filter(c => !projectId || c.projectId === projectId));
  }
}
