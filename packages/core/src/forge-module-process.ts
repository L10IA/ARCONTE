import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModuleHostErrorCode, ModuleHostOperationReply, ModuleHostStartMessage } from '../../contracts/src/module-host.ts';
import { object } from './forge-module-schema.ts';
import { assertNoSymlinkSegments, isLocalAbsolutePath } from './security-primitives.ts';

export class ModuleHostFailure extends Error {
  readonly code: ModuleHostErrorCode;

  constructor(code: ModuleHostErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const windowsInheritedKeys = [
  'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'SYSTEMDRIVE', 'SYSTEMROOT',
  'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
];
const runtimeChecks = new Map<string, Promise<void>>();

function moduleEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (process.platform === 'win32') {
    // libuv repone estas variables al lanzar procesos en Windows si se omiten.
    for (const key of windowsInheritedKeys) env[key] = '';
    if (isLocalAbsolutePath(process.env.SystemRoot)) env.SYSTEMROOT = process.env.SystemRoot;
  }
  return env;
}

function moduleArguments(cwd: string, entrypoint: string): string[] {
  return [
    '--permission', '--no-allow-net', '--no-experimental-sqlite', '--no-global-search-paths', '--max-old-space-size=128',
    `--allow-fs-read=${cwd}`, `--allow-fs-read=${join(cwd, '*')}`, '--', join(cwd, entrypoint),
  ];
}

export function nodeModuleTempBase(): string {
  const base = tmpdir();
  assertNoSymlinkSegments(base);
  if (/[*?,]/.test(base)) throw new ModuleHostFailure('process-failed', 'Ruta base de trabajo incompatible con los permisos de Node.');
  return base;
}

const runtimeProbe = `
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
function denied(run, permission) {
  try { run(); } catch (error) {
    return error.code === 'ERR_ACCESS_DENIED' && error.permission === permission;
  }
  return false;
}
const outside = path.join(process.cwd(), '..', 'sentinel');
if (fs.readFileSync('allowed', 'utf8') !== 'FORJA' ||
    !denied(() => fs.readFileSync(outside), 'FileSystemRead') ||
    !denied(() => fs.writeFileSync(outside, 'FORJA'), 'FileSystemWrite') ||
    !denied(() => fs.writeFileSync('allowed', 'FORJA'), 'FileSystemWrite') ||
    process.permission?.has('child') !== false ||
    !denied(() => spawnSync(path.join(process.cwd(), 'no-executable')), 'ChildProcess') ||
    process.permission?.has('net') !== false) throw new Error('permission');

// Una dirección inválida permite comprobar la denegación del bind sin escuchar en la red.
if (!denied(() => net._createServerHandle('invalid-ip', 0, 4, -1), 'Net')) throw new Error('network');
try {
  require('node:sqlite');
  throw new Error('sqlite');
} catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
}
process.stdout.write('forja-node-runtime-ok');
`;

async function probeNodeRuntime(executable: string): Promise<void> {
  const root = mkdtempSync(join(nodeModuleTempBase(), 'arconte-forja-runtime-'));
  try {
    const cwd = join(root, 'work');
    mkdirSync(cwd);
    writeFileSync(join(root, 'sentinel'), 'FORJA');
    writeFileSync(join(cwd, 'allowed'), 'FORJA');
    writeFileSync(join(cwd, 'probe.cjs'), runtimeProbe);
    await new Promise<void>((resolve, reject) => {
      execFile(executable, moduleArguments(cwd, 'probe.cjs'), {
        cwd, env: moduleEnvironment(), shell: false, windowsHide: true, timeout: 5_000, maxBuffer: 8_192,
      }, (error, stdout) => {
        if (error || stdout !== 'forja-node-runtime-ok') reject(error ?? new Error());
        else resolve();
      });
    });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function verifyNodeModuleRuntime(executable: string): Promise<void> {
  let check = runtimeChecks.get(executable);
  if (!check) {
    check = probeNodeRuntime(executable).catch(() => {
      throw new ModuleHostFailure('runtime-unsupported',
        'El ejecutable Node no superó la comprobación de banderas y restricciones de archivos, procesos, red y SQLite.');
    });
    runtimeChecks.set(executable, check);
  }
  return check;
}

export function parseModuleJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new SyntaxError('Número fuera de rango.');
    return value;
  });
}

async function stopTree(child: ChildProcess, env: NodeJS.ProcessEnv): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch { child.kill('SIGKILL'); }
    return;
  }
  const systemRoot = env.SYSTEMROOT;
  if (systemRoot) {
    await new Promise<void>(resolve => {
      execFile(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
        env, shell: false, windowsHide: true, timeout: 3_000,
      }, () => resolve());
    });
  }
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

export async function runNodeModule(
  executable: string, cwd: string, entrypoint: string, start: ModuleHostStartMessage, maxOutputBytes: number,
  operation: (message: unknown) => Promise<ModuleHostOperationReply>, signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const env = moduleEnvironment();
  const child = spawn(executable, moduleArguments(cwd, entrypoint), {
    cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let spawnFailed = false;
  let streamFailed = false;
  let totalBytes = 0;
  let exceeded = false;
  let result: string | undefined;
  let remainder: Buffer = Buffer.alloc(0);
  let stopping: Promise<void> | undefined;
  const stop = () => { stopping ??= stopTree(child, env); };
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  child.on('error', () => { spawnFailed = true; });
  child.stdin.on('error', () => { streamFailed = true; stop(); });
  child.stderr.on('error', () => { streamFailed = true; stop(); });
  signal.addEventListener('abort', stop, { once: true });
  const count = (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > maxOutputBytes) {
      exceeded = true;
      stop();
    }
  };
  child.stderr.on('data', count);
  const check = () => {
    signal.throwIfAborted();
    if (exceeded) throw new ModuleHostFailure('output-limit', 'El proceso excedió el límite de salida.');
  };
  const consume = async (bytes: Buffer, atEof = false) => {
    check();
    let text: string;
    let message: unknown;
    try {
      text = decoder.decode(bytes);
      message = parseModuleJson(text);
    } catch {
      throw new ModuleHostFailure('invalid-message', 'El proceso emitió un mensaje JSON no válido.');
    }
    if (result !== undefined) throw new ModuleHostFailure('invalid-message', 'El proceso emitió un mensaje después del resultado.');
    if (object(message)?.type === 'result') {
      result = text;
      child.stdin.end();
      return;
    }
    if (atEof) throw new ModuleHostFailure('invalid-message', 'El proceso terminó con una operación incompleta.');
    const reply = await operation(message);
    check();
    child.stdin.write(JSON.stringify(reply) + '\n');
  };

  try {
    check();
    child.stdin.write(JSON.stringify(start) + '\n');
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      count(chunk);
      check();
      const bytes = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      let from = 0;
      for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, from)) {
        await consume(bytes.subarray(from, end));
        from = end + 1;
      }
      remainder = bytes.subarray(from);
    }
    const exitCode = await closed;
    check();
    if (spawnFailed || streamFailed || exitCode !== 0) {
      throw new ModuleHostFailure('process-failed', 'Falló el proceso Node del módulo.');
    }
    if (remainder.length) await consume(remainder, true);
    if (result === undefined) throw new ModuleHostFailure('invalid-output', 'El módulo terminó sin emitir un resultado.');
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
    if (child.exitCode === null && child.signalCode === null) stop();
    await stopping;
    await closed;
  }
}
