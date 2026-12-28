import { spawn } from 'node:child_process';
import { systemTaskkillPath } from '../../agents/src/process-tree.ts';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, resolve, win32 } from 'node:path';
import type { QaOutcome } from '../../contracts/src/qa.ts';
import { assertNoSymlinkSegments, buildCleanChildEnv, hashBoundedFileByFd, isLocalAbsolutePath } from './security-primitives.ts';

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_WATCHED_FILES = 128;
const MAX_OUTPUT_BYTES = 8_000;
const INVALID_TOKEN = /[\x00-\x1f\x7f;&|<>$`"'!*?^()%]/;
const NODE_MODES = new Set(['--check', '--test']);

export interface QaTargetFingerprint {
  targetVersion: string | null;
  targetFingerprintSha256: string;
  watchedFileSha256s: Record<string, string>;
  unavailableFiles: string[];
}

export function validateQaRoot(root: string): string {
  if (!isLocalAbsolutePath(root) || root.split(/[/\\]/).some(part => part === '..' || part === '.')) {
    throw new Error('[qa-runner:unsafe-root] Se requiere una raíz local absoluta sin segmentos "." ni "..".');
  }
  assertNoSymlinkSegments(root);
  if (!lstatSync(root).isDirectory()) throw new Error('[qa-runner:unsafe-root] La raíz debe ser una carpeta real.');
  return realpathSync.native(root);
}

function relativeFile(raw: string): string {
  if (typeof raw !== 'string' || raw.length > 512 || win32.isAbsolute(raw) || INVALID_TOKEN.test(raw)) {
    throw new Error('[qa-runner:unsafe-path] Se requiere una ruta de archivo relativa al proyecto.');
  }
  const parts = raw.replaceAll('\\', '/').replace(/^\.\//, '').split('/');
  if (parts.some(part => !part || /^\s|[.\s]$|:/.test(part) || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('[qa-runner:unsafe-path] Ruta relativa con segmentos inválidos.');
  }
  return parts.join('/');
}

export function normalizeQaWatchedFiles(files: readonly string[]): string[] {
  if (!Array.isArray(files) || files.length > MAX_WATCHED_FILES) {
    throw new Error('[qa-runner:invalid-watch-list] Se permiten hasta 128 archivos vigilados por caso.');
  }
  return [...new Set(files.map(relativeFile))].sort();
}

export function qaTimeout(timeoutMs = 30_000): number {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
    throw new Error('[qa-runner:invalid-timeout] El timeout debe estar entre 1 y 300000 ms.');
  }
  return timeoutMs;
}

export interface QaNodeCheck {
  args: string[];
  files: string[];
}

export function prepareQaNodeCheck(command: string, args: readonly string[]): QaNodeCheck {
  if (!['node', 'node.exe', process.execPath].includes(command) || !/^node(?:\.exe)?$/i.test(basename(process.execPath))) {
    throw new Error('[qa-runner:unsafe-command] Solo se permite el binario de Node del proceso anfitrión.');
  }
  if (!Array.isArray(args) || args.length > 32 || args.some(arg =>
    typeof arg !== 'string' || !arg.trim() || arg.length > 512 || INVALID_TOKEN.test(arg))) {
    throw new Error('[qa-runner:unsafe-argument] Argumentos de Node inválidos.');
  }
  const mode = args[0] && NODE_MODES.has(args[0]) ? args[0] : null;
  const [entry, ...params] = mode ? args.slice(1) : args;
  if (!entry || entry.startsWith('-') || !/\.(?:[cm]?[jt]s)$/i.test(entry) || (mode && params.length)) {
    throw new Error('[qa-runner:unsafe-argument] Indica un script local de Node con un modo admitido (script, --check o --test).');
  }
  const script = relativeFile(entry);
  const files = [script];
  const argv = params.map(arg => {
    if (/^[\p{L}\p{N}_ +,-]+$/u.test(arg)) return arg;
    const file = relativeFile(arg);
    files.push(file);
    return './' + file;
  });
  return { args: [...(mode ? [mode] : []), './' + script, ...argv], files };
}

export function fingerprintQaTarget(
  root: string, files: readonly string[], targetVersion: string | null,
  revisionSha256: string | null, check: QaNodeCheck | null, allowUnavailable = false,
): QaTargetFingerprint {
  const projectRoot = validateQaRoot(root);
  const entries: [string, string | null][] = normalizeQaWatchedFiles([...new Set([...files, ...(check?.files ?? [])])]).map(file => {
    try {
      const { sha256 } = hashBoundedFileByFd(resolve(projectRoot, file), MAX_FILE_BYTES, { projectRoot });
      return [file, sha256];
    } catch (error) {
      if (!allowUnavailable && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return [file, null];
    }
  });
  return {
    targetVersion,
    targetFingerprintSha256: createHash('sha256').update(JSON.stringify([targetVersion, revisionSha256, check?.args ?? null, entries])).digest('hex'),
    watchedFileSha256s: Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== null)),
    unavailableFiles: entries.filter(([, digest]) => digest === null).map(([file]) => file),
  };
}

export interface QaProcessResult {
  outcome: QaOutcome;
  exitCode: number | null;
  durationMs: number;
  outputExcerpt: string | null;
}

/** Only trusted project scripts may run here. The path checks bind the launch inputs. */
export async function runQaCheck(root: string, check: QaNodeCheck, timeoutMs: number): Promise<QaProcessResult> {
  const cwd = validateQaRoot(root);
  const validated = prepareQaNodeCheck('node', check.args);
  const target = fingerprintQaTarget(cwd, [], null, null, validated);
  if (target.unavailableFiles.length) throw new Error('[qa-runner:missing-file] El script o una ruta de argv no está disponible.');
  const deadline = qaTimeout(timeoutMs);
  const started = performance.now();
  const args = validated.args[0] === '--test' ? ['--test-isolation=none', ...validated.args] : validated.args;
  const child = spawn(process.execPath, args, {
    cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: buildCleanChildEnv({ allowedKeys: ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'] }),
  });
  return new Promise(resolveResult => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    let killFallbackTimer: NodeJS.Timeout | null = null;
    const capture = (chunk: Buffer) => {
      const count = Math.min(chunk.length, MAX_OUTPUT_BYTES - bytes);
      if (count > 0) chunks.push(Buffer.from(chunk.subarray(0, count)));
      bytes += count;
      truncated ||= count < chunk.length;
    };
    const finish = (outcome: QaOutcome, exitCode: number | null, note = '') => {
      clearTimeout(timer);
      if (killFallbackTimer) {
        clearTimeout(killFallbackTimer);
        killFallbackTimer = null;
      }
      const suffix = (truncated ? '\n[Salida recortada]' : '') + (note ? '\n' + note : '');
      const content = Buffer.concat(chunks).subarray(0, MAX_OUTPUT_BYTES - Buffer.byteLength(suffix));
      resolveResult({
        outcome, exitCode, durationMs: performance.now() - started,
        outputExcerpt: (new TextDecoder().decode(content, { stream: true }) + suffix).trim() || null,
      });
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    let killDispatched = false;
    const forceKill = () => {
      if (killDispatched) return;
      killDispatched = true;
      if (killFallbackTimer) {
        clearTimeout(killFallbackTimer);
        killFallbackTimer = null;
      }
      if (!child.killed && child.exitCode === null) child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn(systemTaskkillPath(), ['/PID', String(child.pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.once('close', forceKill);
        killer.once('error', forceKill);
        killFallbackTimer = setTimeout(forceKill, 300);
        killFallbackTimer.unref?.();
        return;
      }
      forceKill();
    }, deadline);
    child.once('error', (error: NodeJS.ErrnoException) => finish('blocked', null, `No se inició Node (${error.code ?? 'error'}).`));
    child.once('close', (code, signal) => {
      if (timedOut) finish('blocked', code, `Tiempo límite excedido (${deadline} ms).`);
      else finish(code === 0 ? 'passed' : 'failed', code, signal ? `Proceso terminado por ${signal}.` : '');
    });
  });
}
