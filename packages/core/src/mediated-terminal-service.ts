import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { terminateCliProcessTree } from '../../agents/src/process-tree.ts';
import {
  MediatedTerminalError,
  type MediatedTerminalActivityFilter,
  type MediatedTerminalRunHandle,
  type MediatedTerminalRunRecord,
  type MediatedTerminalStatus,
  type StartMediatedTerminalRunInput,
} from '../../contracts/src/mediated-terminal.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  buildCleanChildEnv,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isPathWithinRoot,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 128 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const SHELL_META_PATTERN = /[|&;<>`$\r\n]/;
const SAFE_ENV_KEYS = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec', 'TEMP', 'TMP'];

interface TerminalActivityStoreState {
  schemaVersion: 1;
  runs: MediatedTerminalRunRecord[];
}

export class MediatedTerminalService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly now: () => Date;
  private readonly activeProcesses = new Map<string, { child: ChildProcessWithoutNullStreams; markInterrupted: () => void }>();

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new MediatedTerminalError('invalid-input', 'MediatedTerminalService requiere dataRoot absoluto y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'mediated-terminal');
    this.statePath = join(this.baseDir, 'activity-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): TerminalActivityStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, runs: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as TerminalActivityStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.runs)) {
      throw new MediatedTerminalError('invalid-state', 'Registro de terminal mediada corrupto.');
    }
    return parsed;
  }

  private saveState(state: TerminalActivityStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  private upsertRun(record: MediatedTerminalRunRecord): void {
    const state = this.loadState();
    const index = state.runs.findIndex(r => r.runId === record.runId);
    if (index >= 0) state.runs[index] = record;
    else state.runs.push(record);
    this.saveState(state);
  }

  getRun(runId: string): MediatedTerminalRunRecord {
    const found = this.loadState().runs.find(r => r.runId === runId);
    if (!found) throw new MediatedTerminalError('not-found', `Ejecución no encontrada: ${runId}`);
    return structuredClone(found);
  }

  listActivity(filter: MediatedTerminalActivityFilter = {}): MediatedTerminalRunRecord[] {
    return structuredClone(
      this.loadState().runs.filter(run => {
        if (filter.projectId && run.projectId !== filter.projectId) return false;
        if (filter.status && run.status !== filter.status) return false;
        return true;
      }),
    );
  }

  startRun(input: StartMediatedTerminalRunInput): MediatedTerminalRunHandle {
    const projectId = input.projectId?.trim();
    if (!projectId || !isLocalAbsolutePath(input.projectRoot)) {
      throw new MediatedTerminalError('invalid-input', 'projectId y projectRoot absoluto/local son obligatorios.');
    }
    const projectRoot = resolve(input.projectRoot);
    assertCanonicalProjectPath(projectRoot, projectRoot);

    const cwd = input.cwd ? resolve(projectRoot, input.cwd) : projectRoot;
    if (!isPathWithinRoot(projectRoot, cwd, { allowRoot: true })) {
      throw new MediatedTerminalError('unsafe-command', 'El directorio de ejecución escapa de projectRoot.');
    }
    assertCanonicalProjectPath(projectRoot, cwd);

    const command = input.command?.trim();
    if (!command || SHELL_META_PATTERN.test(command)) {
      throw new MediatedTerminalError('unsafe-command', 'Comando inválido o con metacaracteres de shell.');
    }
    if (!Array.isArray(input.args) || input.args.some(arg => typeof arg !== 'string' || SHELL_META_PATTERN.test(arg))) {
      throw new MediatedTerminalError('unsafe-command', 'Los argumentos no admiten metacaracteres de shell.');
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 50 || timeoutMs > 600_000) {
      throw new MediatedTerminalError('invalid-input', 'timeoutMs fuera de rango (50..600000).');
    }

    const runId = randomUUID();
    const startedAtMs = Date.now();
    const record: MediatedTerminalRunRecord = {
      runId,
      projectId,
      projectRoot,
      cwd,
      command,
      args: [...input.args],
      status: 'running',
      exitCode: null,
      durationMs: 0,
      outputExcerpt: '',
      outputSha256: createHash('sha256').update('').digest('hex'),
      truncated: false,
      startedAt: this.now().toISOString(),
      finishedAt: null,
    };
    this.upsertRun(record);

    const child = spawn(command, [...input.args], {
      cwd,
      env: buildCleanChildEnv({ allowedKeys: SAFE_ENV_KEYS, baseEnv: process.env }),
      shell: false,
      windowsHide: true,
      stdio: 'pipe',
    });

    let interrupted = false;
    let timedOut = false;
    let outputText = '';
    let truncated = false;

    const appendChunk = (stream: 'stdout' | 'stderr', rawChunk: Buffer | string) => {
      const safeText = redactSensitiveText(String(rawChunk));
      try {
        input.onOutput?.({ stream, text: safeText, timestamp: this.now().toISOString() });
      } catch {
        /* Un error del observador no debe interrumpir el registro del proceso. */
      }
      if (truncated) return;
      const candidate = outputText + safeText;
      if (Buffer.byteLength(candidate, 'utf8') > MAX_OUTPUT_BYTES) {
        outputText = Buffer.from(candidate, 'utf8').subarray(0, MAX_OUTPUT_BYTES).toString('utf8');
        truncated = true;
      } else {
        outputText = candidate;
      }
    };

    child.stdout.on('data', chunk => appendChunk('stdout', chunk));
    child.stderr.on('data', chunk => appendChunk('stderr', chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      terminateCliProcessTree(child);
    }, timeoutMs);
    timer.unref?.();

    this.activeProcesses.set(runId, {
      child,
      markInterrupted: () => {
        interrupted = true;
      },
    });

    const completion = new Promise<MediatedTerminalRunRecord>(resolveRun => {
      let settled = false;
      const finalize = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeProcesses.delete(runId);

        const finalStatus: MediatedTerminalStatus = interrupted
          ? 'interrupted'
          : timedOut
            ? 'timed-out'
            : code === 0
              ? 'completed'
              : 'failed';
        const finalized: MediatedTerminalRunRecord = {
          ...record,
          status: finalStatus,
          exitCode: code,
          durationMs: Date.now() - startedAtMs,
          outputExcerpt: outputText,
          outputSha256: createHash('sha256').update(outputText, 'utf8').digest('hex'),
          truncated,
          finishedAt: this.now().toISOString(),
        };
        this.upsertRun(finalized);
        resolveRun(structuredClone(finalized));
      };

      child.once('error', err => {
        appendChunk('stderr', err.message);
        finalize(1);
      });
      child.once('close', code => finalize(code));
    });

    return { runId, completion };
  }

  interruptRun(runId: string): boolean {
    const active = this.activeProcesses.get(runId);
    if (!active) return false;
    active.markInterrupted();
    terminateCliProcessTree(active.child);
    return true;
  }
}
