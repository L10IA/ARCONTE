import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { terminateCliProcessTree } from '../../agents/src/process-tree.ts';
import {
  CodeRuntimeError,
  type CodeEditReceipt,
  type CodeExecutionRecord,
  type CodeExecutionStatus,
  type CodeFileEffect,
  type DetectedRuntimeId,
  type DetectedRuntimeInfo,
  type EditCodeFileInput,
  type ExecuteCodeFileInput,
  type RevertCodeEditInput,
} from '../../contracts/src/code-runtime.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  buildCleanChildEnv,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';
import { findUserNode, NODE_NOT_FOUND } from './user-node.ts';

const MAX_STATE_BYTES = 4 * 1024 * 1024;
const MAX_CODE_FILE_BYTES = 512 * 1024;
const MAX_OUTPUT_BYTES = 128 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const DEFAULT_RUN_TIMEOUT_MS = 15_000;
const MAX_RUN_TIMEOUT_MS = 60_000;
const ALLOWED_CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.py', '.ps1', '.json']);
const SAFE_ENV_KEYS = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec', 'TEMP', 'TMP'];
const SKIP_SNAPSHOT_DIRS = new Set(['.git', 'node_modules', '.arconte']);

interface CodeRuntimeStoreState {
  schemaVersion: 1;
  edits: CodeEditReceipt[];
  executions: CodeExecutionRecord[];
}

export type RuntimeProbeOverride = Partial<Record<DetectedRuntimeId, { executablePath?: string; argsPrefix?: string[] }>>;

function normalizeRelative(rel: string): string {
  return rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

function sha256Buffer(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertCodeProjectPath(
  projectRoot: string,
  relativePath: string,
  mustExist: boolean,
): { rel: string; resolvedRoot: string; resolvedPath: string; ext: string } {
  if (!isLocalAbsolutePath(projectRoot)) {
    throw new CodeRuntimeError('path-rejected', 'projectRoot debe ser una ruta local absoluta.');
  }
  const rel = normalizeRelative(relativePath);
  if (!rel || isSensitiveProjectPath(rel)) {
    throw new CodeRuntimeError('path-rejected', `Ruta de código prohibida o inválida: ${relativePath}`);
  }
  const ext = extname(rel).toLowerCase();
  if (!ALLOWED_CODE_EXTENSIONS.has(ext)) {
    throw new CodeRuntimeError('path-rejected', `Extensión no permitida para edición/ejecución: ${ext || '(sin extensión)'}`);
  }
  const resolvedRoot = resolve(projectRoot);
  const resolvedPath = resolve(resolvedRoot, rel);
  if (!isPathWithinRoot(resolvedRoot, resolvedPath)) {
    throw new CodeRuntimeError('path-rejected', `La ruta escapa de projectRoot: ${relativePath}`);
  }
  assertCanonicalProjectPath(resolvedRoot, resolvedPath);
  assertNoSymlinkSegments(resolvedPath, { allowMissingSuffix: !mustExist });
  if (mustExist && !existsSync(resolvedPath)) {
    throw new CodeRuntimeError('not-found', `No existe el archivo: ${rel}`);
  }
  return { rel, resolvedRoot, resolvedPath, ext };
}

function snapshotProjectTree(projectRoot: string, maxFiles = 500): Map<string, string> {
  const result = new Map<string, string>();
  const resolvedRoot = resolve(projectRoot);
  const stack: string[] = [resolvedRoot];
  while (stack.length > 0 && result.size < maxFiles) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (result.size >= maxFiles) break;
      const fullPath = join(dir, entry.name);
      const rel = relative(resolvedRoot, fullPath).replace(/\\/g, '/');
      if (entry.isSymbolicLink() || isSensitiveProjectPath(rel)) continue;
      if (entry.isDirectory()) {
        if (SKIP_SNAPSHOT_DIRS.has(entry.name.toLowerCase())) continue;
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const stat = lstatSync(fullPath);
        if (stat.size > 2 * 1024 * 1024) continue;
        const buf = readBoundedFileByFd(fullPath, 2 * 1024 * 1024, { projectRoot: resolvedRoot });
        result.set(rel, sha256Buffer(buf));
      } catch {
        // Omit unreadable or raced entries without failing telemetry
      }
    }
  }
  return result;
}

function computeFileEffects(before: Map<string, string>, after: Map<string, string>): CodeFileEffect[] {
  const effects: CodeFileEffect[] = [];
  for (const [rel, afterHash] of after.entries()) {
    const beforeHash = before.get(rel) ?? null;
    if (beforeHash === null) {
      effects.push({ relativePath: rel, change: 'created', beforeSha256: null, afterSha256: afterHash });
    } else if (beforeHash !== afterHash) {
      effects.push({ relativePath: rel, change: 'modified', beforeSha256: beforeHash, afterSha256: afterHash });
    }
  }
  for (const [rel, beforeHash] of before.entries()) {
    if (!after.has(rel)) {
      effects.push({ relativePath: rel, change: 'deleted', beforeSha256: beforeHash, afterSha256: null });
    }
  }
  effects.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return effects;
}

function probeExecutable(executable: string, args: string[]): Promise<{ available: boolean; version?: string; reason?: string }> {
  return new Promise(resolveProbe => {
    execFile(
      executable,
      args,
      {
        env: buildCleanChildEnv({ allowedKeys: SAFE_ENV_KEYS }),
        timeout: DEFAULT_PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          resolveProbe({ available: false, reason: redactSensitiveText(error.message) });
          return;
        }
        const raw = `${stdout}\n${stderr}`.trim().split(/\r?\n/)[0] ?? '';
        resolveProbe({ available: true, version: redactSensitiveText(raw.slice(0, 120)) });
      },
    );
  });
}

export class CodeRuntimeService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly snapshotsDir: string;
  readonly statePath: string;
  private readonly now: () => Date;
  private readonly runtimeOverrides: RuntimeProbeOverride;
  private readonly findNode: () => string | null;

  constructor(
    dataRoot: string,
    options: { now?: () => Date; runtimeOverrides?: RuntimeProbeOverride; findNode?: () => string | null } = {},
  ) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new CodeRuntimeError('invalid-input', 'CodeRuntimeService requiere dataRoot local absoluto.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'code-runtime');
    this.snapshotsDir = join(this.baseDir, 'snapshots');
    this.statePath = join(this.baseDir, 'state-v1.json');
    this.now = options.now ?? (() => new Date());
    this.runtimeOverrides = options.runtimeOverrides ?? {};
    this.findNode = options.findNode ?? findUserNode;
  }

  private loadState(): CodeRuntimeStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, edits: [], executions: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STATE_BYTES).toString('utf8')) as CodeRuntimeStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.edits) || !Array.isArray(parsed.executions)) {
      throw new CodeRuntimeError('invalid-state', 'Estado de CodeRuntimeService corrupto.');
    }
    return parsed;
  }

  private saveState(state: CodeRuntimeStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  async detectRuntimes(options: { runtimes?: DetectedRuntimeId[] } = {}): Promise<DetectedRuntimeInfo[]> {
    const requested: DetectedRuntimeId[] = options.runtimes?.length ? options.runtimes : ['node', 'python', 'powershell'];
    const candidates: Record<DetectedRuntimeId, { executable: string | null; versionArgs: string[] }> = {
      node: { executable: this.runtimeOverrides.node?.executablePath ?? this.findNode(), versionArgs: ['--version'] },
      python: { executable: this.runtimeOverrides.python?.executablePath ?? 'python', versionArgs: ['--version'] },
      powershell: {
        executable: this.runtimeOverrides.powershell?.executablePath ?? (process.platform === 'win32' ? 'powershell.exe' : 'pwsh'),
        versionArgs: ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'],
      },
    };

    const results: DetectedRuntimeInfo[] = [];
    for (const id of requested) {
      const { executable, versionArgs } = candidates[id];
      if (executable === null) {
        results.push({ runtime: id, available: false, reason: NODE_NOT_FOUND });
        continue;
      }
      const probe = await probeExecutable(executable, versionArgs);
      results.push({
        runtime: id,
        available: probe.available,
        ...(probe.available ? { executablePath: executable, version: probe.version } : { reason: probe.reason }),
      });
    }
    return results;
  }

  editCodeFile(input: EditCodeFileInput): CodeEditReceipt {
    if (!input.projectId.trim()) {
      throw new CodeRuntimeError('invalid-input', 'projectId es obligatorio.');
    }
    const contentBytes = Buffer.from(input.content, 'utf8');
    if (contentBytes.length > MAX_CODE_FILE_BYTES) {
      throw new CodeRuntimeError('invalid-input', `Contenido excede el máximo de ${MAX_CODE_FILE_BYTES} bytes.`);
    }
    const { rel, resolvedRoot, resolvedPath } = assertCodeProjectPath(input.projectRoot, input.relativePath, false);
    const existed = existsSync(resolvedPath);
    let beforeSha256: string | null = null;
    let beforeBytes: Buffer | null = null;
    if (existed) {
      beforeBytes = readBoundedFileByFd(resolvedPath, MAX_CODE_FILE_BYTES, { projectRoot: resolvedRoot });
      beforeSha256 = sha256Buffer(beforeBytes);
    }
    if (input.expectedSha256 !== undefined && input.expectedSha256 !== beforeSha256) {
      throw new CodeRuntimeError('stale-file', `Deriva en disco para ${rel}: esperado ${input.expectedSha256}, actual ${beforeSha256}.`);
    }

    let backupName: string | null = null;
    const editId = `edit-${randomUUID().slice(0, 12)}`;
    if (beforeBytes !== null) {
      ensurePlainDirectory(this.snapshotsDir);
      backupName = `${editId}.bak`;
      writeBytesAtomic(join(this.snapshotsDir, backupName), beforeBytes);
    }

    ensurePlainDirectory(resolve(resolvedPath, '..'));
    writeBytesAtomic(resolvedPath, contentBytes);
    const afterSha256 = sha256Buffer(contentBytes);

    const receipt: CodeEditReceipt = {
      editId,
      projectId: input.projectId,
      relativePath: rel,
      beforeSha256,
      afterSha256,
      bytesWritten: contentBytes.length,
      backupName,
      reason: redactSensitiveText((input.reason ?? 'edición mediada').trim()),
      revertedAt: null,
      createdAt: this.now().toISOString(),
    };
    const state = this.loadState();
    state.edits.push(receipt);
    this.saveState(state);
    return structuredClone(receipt);
  }

  revertEdit(input: RevertCodeEditInput): CodeEditReceipt {
    const state = this.loadState();
    const edit = state.edits.find(e => e.editId === input.editId);
    if (!edit) {
      throw new CodeRuntimeError('not-found', `Edición no encontrada: ${input.editId}`);
    }
    if (edit.revertedAt) {
      throw new CodeRuntimeError('invalid-state', `La edición ${edit.editId} ya fue revertida.`);
    }
    if (!edit.backupName) {
      throw new CodeRuntimeError('invalid-state', `La edición ${edit.editId} creó un archivo nuevo sin instantánea previa.`);
    }
    const { resolvedRoot, resolvedPath } = assertCodeProjectPath(input.projectRoot, edit.relativePath, true);
    const currentBytes = readBoundedFileByFd(resolvedPath, MAX_CODE_FILE_BYTES, { projectRoot: resolvedRoot });
    const currentSha = sha256Buffer(currentBytes);
    if (currentSha !== edit.afterSha256) {
      throw new CodeRuntimeError('stale-file', `No se puede revertir ${edit.relativePath}: el archivo cambió fuera de esta edición.`);
    }
    const backupPath = join(this.snapshotsDir, edit.backupName);
    const backupBytes = readBoundedFileByFd(backupPath, MAX_CODE_FILE_BYTES);
    writeBytesAtomic(resolvedPath, backupBytes);
    edit.revertedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(edit);
  }

  private resolveRuntimeForExtension(ext: string, requested?: DetectedRuntimeId): DetectedRuntimeId {
    if (requested) return requested;
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'node';
    if (ext === '.py') return 'python';
    if (ext === '.ps1') return 'powershell';
    throw new CodeRuntimeError('runtime-unavailable', `No hay runtime directo por defecto para la extensión ${ext}.`);
  }

  async executeCodeFile(input: ExecuteCodeFileInput): Promise<CodeExecutionRecord> {
    if (!input.projectId.trim()) {
      throw new CodeRuntimeError('invalid-input', 'projectId es obligatorio.');
    }
    const { rel, resolvedRoot, resolvedPath, ext } = assertCodeProjectPath(input.projectRoot, input.relativePath, true);
    const runtimeId = this.resolveRuntimeForExtension(ext, input.runtime);
    const detected = (await this.detectRuntimes({ runtimes: [runtimeId] }))[0];
    if (!detected || !detected.available || !detected.executablePath) {
      throw new CodeRuntimeError('runtime-unavailable', `Runtime '${runtimeId}' no disponible: ${detected?.reason ?? 'no encontrado'}`);
    }

    const scriptBytes = readBoundedFileByFd(resolvedPath, MAX_CODE_FILE_BYTES, { projectRoot: resolvedRoot });
    const scriptSha256 = sha256Buffer(scriptBytes);
    const userArgs = (input.args ?? []).map(a => {
      if (typeof a !== 'string' || /[\0\r\n]/.test(a)) {
        throw new CodeRuntimeError('invalid-input', 'Argumento inválido para ejecución.');
      }
      return a;
    });

    const beforeTree = input.captureEffects !== false ? snapshotProjectTree(resolvedRoot) : new Map<string, string>();
    const spawnArgs =
      runtimeId === 'powershell'
        ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolvedPath, ...userArgs]
        : [resolvedPath, ...userArgs];

    const timeoutMs = Math.min(Math.max(100, input.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS), MAX_RUN_TIMEOUT_MS);
    const startedAt = this.now().toISOString();

    const runOutcome = await new Promise<{
      status: CodeExecutionStatus;
      exitCode: number | null;
      signal: string | null;
      stdout: string;
      stderr: string;
      truncated: boolean;
    }>(resolveRun => {
      const child = spawn(detected.executablePath!, spawnArgs, {
        cwd: resolvedRoot,
        shell: false,
        windowsHide: true,
        env: buildCleanChildEnv({ allowedKeys: SAFE_ENV_KEYS }),
      });

      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      const timer = setTimeout(() => {
        timedOut = true;
        terminateCliProcessTree(child);
      }, timeoutMs);
      timer.unref?.();

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdoutBytes >= MAX_OUTPUT_BYTES) {
          truncated = true;
          return;
        }
        const slice = chunk.subarray(0, MAX_OUTPUT_BYTES - stdoutBytes);
        if (slice.length < chunk.length) truncated = true;
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBytes >= MAX_OUTPUT_BYTES) {
          truncated = true;
          return;
        }
        const slice = chunk.subarray(0, MAX_OUTPUT_BYTES - stderrBytes);
        if (slice.length < chunk.length) truncated = true;
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      });

      child.on('error', err => {
        clearTimeout(timer);
        resolveRun({
          status: 'failed',
          exitCode: null,
          signal: null,
          stdout: redactSensitiveText(Buffer.concat(stdoutChunks).toString('utf8')),
          stderr: redactSensitiveText(`${Buffer.concat(stderrChunks).toString('utf8')}\n${err.message}`.trim()),
          truncated,
        });
      });

      child.on('close', (code, signal) => {
        clearTimeout(timer);
        const status: CodeExecutionStatus = timedOut ? 'timed-out' : code === 0 ? 'completed' : 'failed';
        resolveRun({
          status,
          exitCode: code,
          signal: signal ?? null,
          stdout: redactSensitiveText(Buffer.concat(stdoutChunks).toString('utf8')),
          stderr: redactSensitiveText(Buffer.concat(stderrChunks).toString('utf8')),
          truncated,
        });
      });
    });

    const finishedAt = this.now().toISOString();
    const afterTree = input.captureEffects !== false ? snapshotProjectTree(resolvedRoot) : new Map<string, string>();
    const fileEffects = input.captureEffects !== false ? computeFileEffects(beforeTree, afterTree) : [];
    const runId = `run-${randomUUID().slice(0, 12)}`;
    const evidenceSha256 = sha256Buffer(
      Buffer.from(
        JSON.stringify({
          runId,
          scriptSha256,
          status: runOutcome.status,
          exitCode: runOutcome.exitCode,
          stdout: runOutcome.stdout,
          stderr: runOutcome.stderr,
          fileEffects,
        }),
        'utf8',
      ),
    );

    const record: CodeExecutionRecord = {
      runId,
      projectId: input.projectId,
      relativePath: rel,
      runtime: runtimeId,
      executablePath: detected.executablePath,
      args: userArgs,
      status: runOutcome.status,
      exitCode: runOutcome.exitCode,
      signal: runOutcome.signal,
      stdout: runOutcome.stdout,
      stderr: runOutcome.stderr,
      truncated: runOutcome.truncated,
      fileEffects,
      scriptSha256,
      evidenceSha256,
      startedAt,
      finishedAt,
    };

    const state = this.loadState();
    state.executions.push(record);
    this.saveState(state);
    return structuredClone(record);
  }

  listEdits(projectId?: string): CodeEditReceipt[] {
    return structuredClone(this.loadState().edits.filter(e => !projectId || e.projectId === projectId));
  }

  listExecutions(projectId?: string): CodeExecutionRecord[] {
    return structuredClone(this.loadState().executions.filter(e => !projectId || e.projectId === projectId));
  }
}
