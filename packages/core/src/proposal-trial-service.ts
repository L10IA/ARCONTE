import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import {
  proposalEditActions,
  ProposalTrialError,
  type ApplyProposalTrialInput,
  type ApplyProposalTrialResult,
  type ProposalEditAction,
  type ProposalFileEdit,
  type ProposalTrialRecord,
  type ProposalTrialRequest,
  type ProposalTrialRunResult,
} from '../../contracts/src/proposal-trial.ts';
import type { QaCheckExecutor } from '../../contracts/src/qa.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  maxProjectStateBytes,
  readAcpWorkspaceSources,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import { QaFactoryService } from './qa-factory-service.ts';
import { validateQaRoot } from './qa-runner.ts';
import {
  assertCanonicalProjectPath,
  assertLocalPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';
import { assertSafeProjectRelativePath, normalizeLookupKey } from './visual-studio-paths.ts';
import type { WorkflowProjectInfo } from './workflow-studio-service.ts';

const MAX_TRIAL_FILE_BYTES = 32 * 1024 * 1024;
const MAX_RELATIVE_PATH_CHARS = 512;
const SHA256_RE = /^[a-f0-9]{64}$/;
const EDIT_ACTION_SET = new Set<ProposalEditAction>(proposalEditActions);
const IGNORED_COPY_DIRS = new Set(['.git', 'node_modules']);
const EXTRA_SENSITIVE_FILES = new Set(['id_ecdsa', 'id_dsa']);
const EXTRA_SENSITIVE_EXT_RE = /\.(?:jks|keystore|kdbx)$/i;
const activeTrialOps = new Map<string, Promise<void>>();

interface PersistedProposalTrialsState {
  version: 1;
  updatedAt: string;
  records: ProposalTrialRecord[];
}

interface NormalizedEdit {
  action: ProposalEditAction;
  relativePath: string;
  segments: string[];
  absPath: string;
  content?: string;
}

interface UndoEntry {
  kind: 'created-file' | 'created-dir' | 'restored-file';
  absPath: string;
  originalContent?: Buffer;
}

export interface ProposalTrialServiceOptions {
  getProjects?: () => readonly WorkflowProjectInfo[];
  now?: () => Date;
  checkExecutor?: QaCheckExecutor;
  allowedCommands?: readonly string[];
  trialTempRoot?: string;
}

function sha256Buffer(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function isExtraSensitiveRelativePath(relPosix: string): boolean {
  if (isSensitiveProjectPath(relPosix)) return true;
  const segments = relPosix.toLowerCase().split('/');
  return segments.some(
    seg =>
      seg === 'node_modules' ||
      EXTRA_SENSITIVE_FILES.has(seg) ||
      EXTRA_SENSITIVE_EXT_RE.test(seg),
  );
}

function writeNewFileExclusive(absPath: string, data: Buffer): void {
  const fd = openSync(absPath, 'wx', 0o600);
  let complete = false;
  try {
    let offset = 0;
    while (offset < data.length) {
      offset += writeSync(fd, data, offset, data.length - offset, offset);
    }
    fsyncSync(fd);
    complete = true;
  } finally {
    closeSync(fd);
    if (!complete) {
      try {
        unlinkSync(absPath);
      } catch {
        /* Preserve the original write failure. */
      }
    }
  }
}

function createPlainParentDirs(dirPath: string, projectRoot: string): string[] {
  const rel = relative(projectRoot, dirPath);
  if (!rel || rel === '.') return [];
  const parts = rel.split(/[\\/]/).filter(Boolean);
  const createdDirs: string[] = [];
  let current = projectRoot;
  for (const part of parts) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new ProposalTrialError(
          'unsafe-path',
          `Un componente padre de destino no es un directorio seguro: ${part}.`,
        );
      }
      continue;
    }
    mkdirSync(current);
    createdDirs.push(current);
  }
  return createdDirs;
}

function normalizeProposalRelativePath(projectRoot: string, rawRelativePath: unknown): {
  relPath: string;
  segments: string[];
  absPath: string;
} {
  if (typeof rawRelativePath !== 'string') {
    throw new ProposalTrialError('invalid-input', 'La ruta relativa de cada cambio propuesto es obligatoria.');
  }
  if (rawRelativePath.length === 0 || rawRelativePath.length > MAX_RELATIVE_PATH_CHARS) {
    throw new ProposalTrialError('unsafe-path', 'La ruta del archivo propuesto tiene longitud inválida.');
  }
  if (rawRelativePath !== rawRelativePath.trim()) {
    throw new ProposalTrialError('unsafe-path', 'La ruta del archivo propuesto no puede tener espacios extremos.');
  }

  try {
    assertLocalPath(rawRelativePath);
  } catch (error) {
    throw new ProposalTrialError(
      'unsafe-path',
      error instanceof Error ? error.message : 'Ruta local inválida.',
      { cause: error },
    );
  }

  if (isAbsolute(rawRelativePath) || win32.isAbsolute(rawRelativePath) || rawRelativePath.includes(':')) {
    throw new ProposalTrialError(
      'unsafe-path',
      `La ruta propuesta debe ser relativa al proyecto: "${rawRelativePath}".`,
    );
  }

  const slashNormalized = rawRelativePath.replaceAll('\\', '/');
  const rawSegments = slashNormalized.split('/');
  if (rawSegments.some(seg => !seg || seg === '.' || seg === '..' || /~\d/.test(seg))) {
    throw new ProposalTrialError(
      'unsafe-path',
      `Ruta propuesta insegura (traversal, segmento vacío o alias 8.3): "${rawRelativePath}".`,
    );
  }

  const normalizedRel = rawSegments.join('/');
  if (isExtraSensitiveRelativePath(normalizedRel)) {
    throw new ProposalTrialError(
      'unsafe-path',
      `No se permite modificar rutas sensibles o reservadas del proyecto: "${normalizedRel}".`,
    );
  }

  const absPath = resolve(projectRoot, ...rawSegments);
  try {
    assertSafeProjectRelativePath(projectRoot, normalizedRel, absPath);
  } catch (error) {
    throw new ProposalTrialError(
      'unsafe-path',
      error instanceof Error ? error.message : `Ruta propuesta rechazada: "${normalizedRel}".`,
      { cause: error },
    );
  }

  return { relPath: normalizedRel, segments: rawSegments, absPath };
}

function computeProposalSha256(
  projectId: string,
  edits: readonly NormalizedEdit[],
  baseFileHashes: Record<string, string | null>,
): string {
  const sortedEdits = [...edits]
    .sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
    .map(edit => ({
      action: edit.action,
      relativePath: edit.relativePath,
      contentSha256: edit.content === undefined ? null : sha256Buffer(Buffer.from(edit.content, 'utf8')),
    }));

  const sortedBaseHashes = Object.fromEntries(
    Object.entries(baseFileHashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

  const canonicalPayload = {
    schemaVersion: 1,
    projectId,
    edits: sortedEdits,
    baseFileHashes: sortedBaseHashes,
  };
  return sha256Buffer(JSON.stringify(canonicalPayload));
}

function copyAuthorizedProjectFiles(sourceRoot: string, trialRoot: string): void {
  const walk = (currentSourceDir: string, currentTrialDir: string, relPrefix: string): void => {
    const entries = readdirSync(currentSourceDir).sort((a, b) => a.localeCompare(b));
    for (const name of entries) {
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
      if (IGNORED_COPY_DIRS.has(name) || isExtraSensitiveRelativePath(relPosix)) {
        continue;
      }

      const srcAbs = join(currentSourceDir, name);
      const stat = lstatSync(srcAbs);
      if (stat.isSymbolicLink()) {
        continue;
      }

      const dstAbs = join(currentTrialDir, name);
      if (stat.isDirectory()) {
        ensurePlainDirectory(dstAbs);
        walk(srcAbs, dstAbs, relPosix);
        continue;
      }

      if (!stat.isFile() || stat.nlink !== 1) {
        continue;
      }

      assertCanonicalProjectPath(sourceRoot, srcAbs);
      const bytes = readBoundedFileByFd(srcAbs, MAX_TRIAL_FILE_BYTES, { projectRoot: sourceRoot });
      writeFileSync(dstAbs, bytes);
    }
  };

  walk(sourceRoot, trialRoot, '');
}

/**
 * Isolated copy-and-QA proposal trial service (E7-3).
 *
 * Applies proposed edits strictly inside a disposable temp copy of non-sensitive project
 * files, runs `QaFactoryService.executeQaPlan` + `evaluateAcceptanceGate`, cleans up the
 * temp copy in `finally`, and gates `applyApprovedTrial` on QA acceptance, matching user
 * approval SHA-256, and zero drift against `baseFileHashes` on `projectRoot`.
 */
export class ProposalTrialService {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: ProposalTrialServiceOptions;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: ProposalTrialServiceOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new ProposalTrialError(
        'invalid-input',
        'ProposalTrialService requiere una ruta dataRoot local y absoluta.',
      );
    }
    this.dataRoot = resolve(dataRoot);
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.statePath = join(this.dataRoot, 'proposal-trials', 'proposal-trials-v1.json');
  }

  private withSerializedState<T>(work: () => Promise<T> | T): Promise<T> {
    const key = process.platform === 'win32' ? resolve(this.statePath).toLowerCase() : resolve(this.statePath);
    const result = (activeTrialOps.get(key) ?? Promise.resolve()).then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    activeTrialOps.set(key, tail);
    return result.finally(() => {
      if (activeTrialOps.get(key) === tail) activeTrialOps.delete(key);
    });
  }

  private loadState(): PersistedProposalTrialsState {
    assertPlainDirectory(this.dataRoot);
    const dir = join(this.dataRoot, 'proposal-trials');
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (existsSync(dir)) assertPlainDirectory(dir);
    assertPlainFile(this.statePath);

    if (!existsSync(this.statePath)) {
      const empty: PersistedProposalTrialsState = {
        version: 1,
        updatedAt: this.now().toISOString(),
        records: [],
      };
      mkdirSync(dir, { recursive: true });
      writeProjectState(this.statePath, empty);
      return empty;
    }

    const raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot });
    const parsed = JSON.parse(raw.toString('utf8')) as Partial<PersistedProposalTrialsState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records)) {
      throw new ProposalTrialError('invalid-input', 'El estado de pruebas de propuestas es incompatible.');
    }
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.now().toISOString(),
      records: parsed.records,
    };
  }

  private saveState(state: PersistedProposalTrialsState): void {
    state.updatedAt = this.now().toISOString();
    const dir = join(this.dataRoot, 'proposal-trials');
    mkdirSync(dir, { recursive: true });
    assertPlainDirectory(dir);
    writeProjectState(this.statePath, state);
  }

  private resolveAuthorizedProjectRoot(projectId: string, requestedRoot?: string): string {
    const registered = this.registeredProjectRoot(projectId);
    const candidate = registered ?? requestedRoot;
    if (!candidate) {
      throw new ProposalTrialError(
        'project-not-found',
        `No se encontró una carpeta raíz autorizada para el proyecto "${projectId}".`,
      );
    }

    let canonicalCandidate: string;
    try {
      canonicalCandidate = validateQaRoot(candidate);
    } catch (error) {
      throw new ProposalTrialError(
        'unsafe-path',
        error instanceof Error ? error.message : 'La carpeta del proyecto no es válida.',
        { cause: error },
      );
    }

    if (requestedRoot !== undefined) {
      let canonicalRequested: string;
      try {
        canonicalRequested = validateQaRoot(requestedRoot);
      } catch (error) {
        throw new ProposalTrialError(
          'unsafe-path',
          error instanceof Error ? error.message : 'La carpeta projectRoot solicitada no es válida.',
          { cause: error },
        );
      }
      if (relative(canonicalCandidate, canonicalRequested) !== '') {
        throw new ProposalTrialError(
          'unsafe-path',
          'La carpeta projectRoot solicitada no coincide con la raíz registrada del proyecto.',
        );
      }
    }

    return canonicalCandidate;
  }

  private registeredProjectRoot(projectId: string): string | undefined {
    const custom = this.options.getProjects?.().find(p => p.id === projectId && p.root)?.root;
    if (custom) return custom;
    try {
      return readAcpWorkspaceSources(this.dataRoot).projects.find(p => p.id === projectId)?.root ?? undefined;
    } catch {
      return undefined;
    }
  }

  private resolveTrialTempParent(): string {
    const rawParent = this.options.trialTempRoot
      ? resolve(this.options.trialTempRoot)
      : realpathSync.native(resolve(tmpdir()));
    assertPlainDirectory(rawParent);
    return realpathSync.native(rawParent);
  }

  private validateAndPrepareEdits(
    canonicalProjectRoot: string,
    rawEdits: readonly ProposalFileEdit[],
  ): { normalizedEdits: NormalizedEdit[]; baseFileHashes: Record<string, string | null> } {
    if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
      throw new ProposalTrialError('invalid-input', 'La propuesta debe incluir al menos un cambio de archivo.');
    }

    const seenKeys = new Set<string>();
    const normalizedEdits: NormalizedEdit[] = [];
    const baseFileHashes: Record<string, string | null> = {};

    for (const rawEdit of rawEdits) {
      if (!rawEdit || typeof rawEdit !== 'object' || !EDIT_ACTION_SET.has(rawEdit.action)) {
        throw new ProposalTrialError(
          'invalid-input',
          `Acción de cambio propuesta inválida: ${String((rawEdit as { action?: unknown })?.action)}.`,
        );
      }

      const { relPath, segments, absPath } = normalizeProposalRelativePath(
        canonicalProjectRoot,
        rawEdit.relativePath,
      );
      const dedupKey = normalizeLookupKey(relPath);
      if (seenKeys.has(dedupKey)) {
        throw new ProposalTrialError(
          'invalid-input',
          `La propuesta contiene más de una operación para la misma ruta: "${relPath}".`,
        );
      }
      seenKeys.add(dedupKey);

      const existingStat = lstatSync(absPath, { throwIfNoEntry: false });
      if (existingStat?.isSymbolicLink()) {
        throw new ProposalTrialError(
          'unsafe-path',
          `La ruta objetivo es un enlace simbólico rechazado: "${relPath}".`,
        );
      }

      if (rawEdit.action === 'create') {
        if (typeof rawEdit.content !== 'string') {
          throw new ProposalTrialError(
            'invalid-input',
            `La operación create requiere contenido textual en "${relPath}".`,
          );
        }
        if (existingStat) {
          throw new ProposalTrialError(
            'conflict',
            `No se puede crear "${relPath}" porque ya existe en el proyecto.`,
          );
        }
        baseFileHashes[relPath] = null;
        normalizedEdits.push({
          action: 'create',
          relativePath: relPath,
          segments,
          absPath,
          content: rawEdit.content,
        });
        continue;
      }

      if (!existingStat || !existingStat.isFile() || existingStat.nlink !== 1) {
        throw new ProposalTrialError(
          'invalid-input',
          `La ruta "${relPath}" no existe como archivo regular único para ${rawEdit.action}.`,
        );
      }
      if (rawEdit.action === 'modify' && typeof rawEdit.content !== 'string') {
        throw new ProposalTrialError(
          'invalid-input',
          `La operación modify requiere contenido textual en "${relPath}".`,
        );
      }
      if (rawEdit.action === 'delete' && rawEdit.content !== undefined) {
        throw new ProposalTrialError(
          'invalid-input',
          `La operación delete no admite content en "${relPath}".`,
        );
      }

      const { sha256 } = hashBoundedFileByFd(absPath, MAX_TRIAL_FILE_BYTES, {
        projectRoot: canonicalProjectRoot,
      });
      baseFileHashes[relPath] = sha256;
      normalizedEdits.push({
        action: rawEdit.action,
        relativePath: relPath,
        segments,
        absPath,
        ...(rawEdit.action === 'modify' ? { content: rawEdit.content } : {}),
      });
    }

    return { normalizedEdits, baseFileHashes };
  }

  private applyEditsInsideTrialCopy(trialRoot: string, edits: readonly NormalizedEdit[]): void {
    for (const edit of edits) {
      const trialTarget = resolve(trialRoot, ...edit.segments);
      if (!isPathWithinRoot(trialRoot, trialTarget)) {
        throw new ProposalTrialError(
          'unsafe-path',
          `La ruta de prueba escapa del directorio aislado: "${edit.relativePath}".`,
        );
      }
      assertNoSymlinkSegments(trialTarget, { allowMissingSuffix: true });

      if (edit.action === 'delete') {
        if (existsSync(trialTarget)) {
          const stat = lstatSync(trialTarget);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new ProposalTrialError(
              'unsafe-path',
              `El archivo a eliminar en la copia aislada no es un archivo regular: "${edit.relativePath}".`,
            );
          }
          unlinkSync(trialTarget);
        }
        continue;
      }

      ensurePlainDirectory(dirname(trialTarget));
      writeBytesAtomic(trialTarget, Buffer.from(edit.content ?? '', 'utf8'));
    }
  }

  getTrialRecord(trialId: string): ProposalTrialRecord | null {
    const state = this.loadState();
    const found = state.records.find(item => item.trialId === trialId);
    return found ? structuredClone(found) : null;
  }

  listTrialRecords(projectId?: string): ProposalTrialRecord[] {
    const state = this.loadState();
    const filtered = projectId
      ? state.records.filter(item => item.projectId === projectId)
      : state.records;
    return structuredClone(filtered);
  }

  async runProposalTrial(request: ProposalTrialRequest): Promise<ProposalTrialRunResult> {
    return this.withSerializedState(async () => {
      const projectId = request.projectId?.trim();
      if (!projectId) {
        throw new ProposalTrialError('invalid-input', 'Indica el projectId de la propuesta.');
      }
      if (!Array.isArray(request.qaCriteria) || request.qaCriteria.length === 0) {
        throw new ProposalTrialError(
          'invalid-input',
          'La prueba de propuesta requiere al menos un criterio de QA verificable.',
        );
      }

      const trialId = request.trialId?.trim() || `ptrial-${Date.now()}-${randomUUID().slice(0, 8)}`;
      const existingState = this.loadState();
      if (existingState.records.some(r => r.trialId === trialId)) {
        throw new ProposalTrialError('conflict', `Ya existe un registro de prueba con trialId "${trialId}".`);
      }

      // 1. Resolve canonical projectRoot and validate ALL paths/symlinks/8.3/sensitive BEFORE any copy.
      const canonicalProjectRoot = this.resolveAuthorizedProjectRoot(projectId, request.projectRoot);
      const { normalizedEdits, baseFileHashes } = this.validateAndPrepareEdits(
        canonicalProjectRoot,
        request.edits,
      );
      const proposalSha256 = computeProposalSha256(projectId, normalizedEdits, baseFileHashes);
      const objective = request.objective?.trim() || `Prueba aislada de propuesta ${trialId}`;

      // 2. Copy non-sensitive project files to disposable mkdtemp dir and apply edits ONLY in the copy.
      const tempParent = this.resolveTrialTempParent();
      const trialRoot = realpathSync.native(mkdtempSync(join(tempParent, 'arconte-proposal-trial-')));
      if (!isPathWithinRoot(tempParent, trialRoot) || relative(canonicalProjectRoot, trialRoot) === '') {
        throw new ProposalTrialError('unsafe-path', 'El directorio temporal de prueba no está aislado del proyecto.');
      }

      let trialCleanedUp = false;
      let qaPlanResult: ProposalTrialRunResult['qaPlan'];
      let qaRunResult: ProposalTrialRunResult['qaRun'];
      let qaGateResult: ProposalTrialRunResult['qaGate'];

      try {
        copyAuthorizedProjectFiles(canonicalProjectRoot, trialRoot);
        this.applyEditsInsideTrialCopy(trialRoot, normalizedEdits);

        const trialProjectId = `${projectId}::trial::${trialId}`;
        const effectiveExecutor = request.checkExecutor ?? this.options.checkExecutor;
        const qa = new QaFactoryService(this.dataRoot, {
          getProjects: () => [{ id: trialProjectId, name: `Trial ${trialId}`, root: trialRoot }],
          now: this.now,
          ...(effectiveExecutor ? { checkExecutor: effectiveExecutor } : {}),
          ...(this.options.allowedCommands ? { allowedCommands: this.options.allowedCommands } : {}),
        });

        const createdPlan = await qa.createQaPlan({
          projectId: trialProjectId,
          taskId: request.taskId ?? null,
          objective,
          criteria: request.qaCriteria,
        });
        qaPlanResult = createdPlan.plan;

        const runId = `qarun-trial-${trialId}`;
        const executed = await qa.executeQaPlan({
          planId: createdPlan.plan.id,
          runId,
          projectRoot: trialRoot,
          snapshot: `Ejecución aislada de propuesta ${trialId}`,
          ...(request.qaCases ? { cases: request.qaCases } : {}),
          ...(request.targetRevision !== undefined ? { targetRevision: request.targetRevision } : {}),
          ...(request.targetVersion !== undefined ? { targetVersion: request.targetVersion } : {}),
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(effectiveExecutor ? { checkExecutor: effectiveExecutor } : {}),
        });
        qaRunResult = executed.run;

        const evaluated = await qa.evaluateAcceptanceGate({
          planId: createdPlan.plan.id,
          projectRoot: trialRoot,
        });
        qaGateResult = evaluated.gate;
        qaPlanResult = evaluated.plan;
      } finally {
        if (isPathWithinRoot(tempParent, trialRoot) && relative(canonicalProjectRoot, trialRoot) !== '') {
          rmSync(trialRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
        trialCleanedUp = !existsSync(trialRoot);
      }

      const nowIso = this.now().toISOString();
      const qaAccepted = qaGateResult.accepted === true && qaRunResult.overallOutcome === 'passed';
      const record: ProposalTrialRecord = {
        schemaVersion: 1,
        trialId,
        projectId,
        projectRoot: canonicalProjectRoot,
        taskId: request.taskId?.trim() || null,
        objective,
        edits: normalizedEdits.map(edit => ({
          action: edit.action,
          relativePath: edit.relativePath,
          ...(edit.content !== undefined ? { content: edit.content } : {}),
        })),
        proposalSha256,
        baseFileHashes,
        qaPlanId: qaPlanResult.id,
        qaRunId: qaRunResult.runId,
        qaAccepted,
        qaBlockedReasons: [...qaGateResult.blockedReasons],
        qaRunOutcome: qaRunResult.overallOutcome,
        status: qaAccepted ? 'trial-passed' : 'trial-failed',
        trialCleanedUp,
        appliedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const state = this.loadState();
      state.records.unshift(record);
      this.saveState(state);

      return {
        record: structuredClone(record),
        qaPlan: structuredClone(qaPlanResult),
        qaRun: structuredClone(qaRunResult),
        qaGate: structuredClone(qaGateResult),
      };
    });
  }

  async applyApprovedTrial(input: ApplyProposalTrialInput): Promise<ApplyProposalTrialResult> {
    return this.withSerializedState(async () => {
      const trialId = input.trialId?.trim();
      if (!trialId) {
        throw new ProposalTrialError('invalid-input', 'El campo trialId es obligatorio.');
      }

      const state = this.loadState();
      const record = state.records.find(item => item.trialId === trialId);
      if (!record) {
        throw new ProposalTrialError('trial-not-found', `No existe la prueba de propuesta "${trialId}".`);
      }
      if (record.status === 'applied') {
        throw new ProposalTrialError('already-applied', `La propuesta "${trialId}" ya fue aplicada.`);
      }

      // Gate (a): QA acceptance gate passed strictly.
      if (record.qaAccepted !== true || record.qaRunOutcome !== 'passed') {
        record.status = 'apply-blocked';
        record.updatedAt = this.now().toISOString();
        this.saveState(state);
        throw new ProposalTrialError(
          'qa-gate-blocked',
          `La propuesta "${trialId}" no superó la compuerta de QA (${record.qaBlockedReasons.join('; ') || record.qaRunOutcome || 'sin evidencia'}).`,
        );
      }

      // Gate (b): Explicit user approval and exact proposalSha256 match.
      if (input.approvedByUser !== true) {
        throw new ProposalTrialError(
          'approval-rejected',
          'Se requiere aprobación explícita del usuario (approvedByUser === true) para aplicar cambios.',
        );
      }
      const approvedHash =
        typeof input.approvedProposalSha256 === 'string'
          ? input.approvedProposalSha256.trim().toLowerCase()
          : '';
      if (!SHA256_RE.test(approvedHash) || approvedHash !== record.proposalSha256) {
        throw new ProposalTrialError(
          'approval-rejected',
          'El hash approvedProposalSha256 no coincide con el proposalSha256 verificado en la prueba.',
        );
      }

      // Re-verify canonical projectRoot and all target paths before checking drift and writing.
      const canonicalProjectRoot = this.resolveAuthorizedProjectRoot(record.projectId, record.projectRoot);
      const prepared = record.edits.map(edit => {
        const { relPath, absPath } = normalizeProposalRelativePath(canonicalProjectRoot, edit.relativePath);
        return { edit, relPath, absPath };
      });

      // Gate (c): Zero drift check against baseFileHashes right before atomic write.
      const originals = new Map<string, Buffer>();
      for (const { relPath, absPath } of prepared) {
        if (!(relPath in record.baseFileHashes)) {
          throw new ProposalTrialError(
            'base-drift',
            `Falta el hash base esperado para "${relPath}".`,
          );
        }
        const expectedBaseHash = record.baseFileHashes[relPath] ?? null;
        const stat = lstatSync(absPath, { throwIfNoEntry: false });
        if (stat?.isSymbolicLink()) {
          throw new ProposalTrialError(
            'unsafe-path',
            `La ruta destino se convirtió en un enlace simbólico: "${relPath}".`,
          );
        }

        if (expectedBaseHash === null) {
          if (stat) {
            record.status = 'apply-blocked';
            record.updatedAt = this.now().toISOString();
            this.saveState(state);
            throw new ProposalTrialError(
              'base-drift',
              `Deriva detectada en "${relPath}": el archivo no existía en la prueba y ahora existe en disco.`,
            );
          }
          continue;
        }

        if (!stat || !stat.isFile() || stat.nlink !== 1) {
          record.status = 'apply-blocked';
          record.updatedAt = this.now().toISOString();
          this.saveState(state);
          throw new ProposalTrialError(
            'base-drift',
            `Deriva detectada en "${relPath}": el archivo base fue eliminado o reemplazado.`,
          );
        }

        const current = hashAndReadBoundedFileByFd(absPath, MAX_TRIAL_FILE_BYTES, {
          projectRoot: canonicalProjectRoot,
        });
        if (current.sha256 !== expectedBaseHash) {
          record.status = 'apply-blocked';
          record.updatedAt = this.now().toISOString();
          this.saveState(state);
          throw new ProposalTrialError(
            'base-drift',
            `Deriva SHA-256 detectada en "${relPath}": el archivo cambió después de la prueba aislada.`,
          );
        }
        originals.set(relPath, current.content);
      }

      // Apply all edits atomically with rollback on failure.
      const undoStack: UndoEntry[] = [];
      const appliedPaths: string[] = [];
      try {
        for (const { edit, relPath, absPath } of prepared) {
          if (edit.action === 'create') {
            const createdDirs = createPlainParentDirs(dirname(absPath), canonicalProjectRoot);
            for (const dir of createdDirs) {
              undoStack.push({ kind: 'created-dir', absPath: dir });
            }
            writeNewFileExclusive(absPath, Buffer.from(edit.content ?? '', 'utf8'));
            undoStack.push({ kind: 'created-file', absPath });
            appliedPaths.push(relPath);
            continue;
          }

          const expectedHash = record.baseFileHashes[relPath];
          const recheck = hashBoundedFileByFd(absPath, MAX_TRIAL_FILE_BYTES, {
            projectRoot: canonicalProjectRoot,
          });
          if (recheck.sha256 !== expectedHash) {
            throw new ProposalTrialError(
              'base-drift',
              `Deriva concurrente detectada justo antes de escribir "${relPath}".`,
            );
          }

          const originalContent = originals.get(relPath)!;
          if (edit.action === 'modify') {
            writeBytesAtomic(absPath, Buffer.from(edit.content ?? '', 'utf8'));
            undoStack.push({ kind: 'restored-file', absPath, originalContent });
            appliedPaths.push(relPath);
          } else {
            unlinkSync(absPath);
            undoStack.push({ kind: 'restored-file', absPath, originalContent });
            appliedPaths.push(relPath);
          }
        }
      } catch (error) {
        for (let i = undoStack.length - 1; i >= 0; i--) {
          const entry = undoStack[i]!;
          try {
            if (entry.kind === 'created-file') {
              if (existsSync(entry.absPath)) unlinkSync(entry.absPath);
            } else if (entry.kind === 'created-dir') {
              if (existsSync(entry.absPath)) rmdirSync(entry.absPath);
            } else if (entry.originalContent !== undefined) {
              writeBytesAtomic(entry.absPath, entry.originalContent);
            }
          } catch {
            /* Best-effort rollback preserving the original apply error. */
          }
        }
        if (error instanceof ProposalTrialError) {
          if (error.code === 'base-drift') {
            record.status = 'apply-blocked';
            record.updatedAt = this.now().toISOString();
            this.saveState(state);
          }
          throw error;
        }
        throw new ProposalTrialError(
          'conflict',
          error instanceof Error ? error.message : 'Fallo al aplicar los cambios aprobados al proyecto.',
          { cause: error },
        );
      }

      const appliedAt = this.now().toISOString();
      record.status = 'applied';
      record.appliedAt = appliedAt;
      record.updatedAt = appliedAt;
      this.saveState(state);

      return {
        record: structuredClone(record),
        appliedPaths,
      };
    });
  }
}
