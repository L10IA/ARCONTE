import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync,
  readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync, type BigIntStats,
} from 'node:fs';
import { devNull, homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export function isUncOrDevicePath(value: string): boolean {
  return /^[/\\]{2}|^[/\\](?:\?\?|device)[/\\]/i.test(value.trim());
}

/** Validate the original input before normalization or filesystem access. */
export function assertLocalPath(value: string): void {
  if (!value.trim() || /[\0\r\n]/.test(value)) throw unsafeFile('Ruta local inválida.');
  if (isUncOrDevicePath(value)) throw unsafeFile('No se permiten rutas UNC ni espacios de dispositivo.');
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function unsafeFile(message: string) {
  return Object.assign(new Error(message), { code: 'ERR_UNSAFE_FILE' });
}

export function assertNoSymlinkSegments(targetPath: string, options: { allowMissingSuffix?: boolean } = {}): void {
  assertLocalPath(targetPath);
  // Keep ".." until the preceding component has been inspected. On POSIX a link
  // followed by ".." resolves relative to the link target's physical parent.
  const supplied = process.platform === 'win32' ? targetPath.replaceAll('/', sep) : targetPath;
  const suppliedRoot = parse(supplied).root;
  const base = resolve(suppliedRoot || '.');
  assertLocalPath(base);
  let current = parse(base).root;
  const parts = [...base.slice(current.length).split(sep), ...supplied.slice(suppliedRoot.length).split(sep)].filter(Boolean);
  for (let index = 0; ; index++) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (options.allowMissingSuffix && errorCode(error) === 'ENOENT' && !parts.slice(index).includes('..')) return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw unsafeFile('No se permiten enlaces simbólicos en la ruta: ' + current);
    const next = parts[index];
    if (next === undefined) return;
    if (!stat.isDirectory()) throw unsafeFile('Un componente de la ruta no es un directorio.');
    current = join(current, next);
  }
}

export function ensurePlainDirectory(path: string): void {
  assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  mkdirSync(path, { recursive: true });
  assertNoSymlinkSegments(path);
  if (!lstatSync(path).isDirectory()) throw unsafeFile('Se requiere un directorio real.');
}

/** Resolve existing ancestors physically, preserving the suffix of a prospective output. */
export function canonicalPath(path: string): string {
  if (path.split(process.platform === 'win32' ? /[/\\]/ : '/').includes('..')) {
    assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  }
  let current = resolve(path);
  assertLocalPath(current);
  const missing: string[] = [];
  for (;;) {
    try {
      lstatSync(current);
      break;
    } catch (error) {
      const parent = dirname(current);
      if (errorCode(error) !== 'ENOENT' || current === parent) throw error;
      missing.push(basename(current));
      current = parent;
    }
  }
  const ancestor = realpathSync.native(current);
  assertLocalPath(ancestor);
  if (missing.length && !lstatSync(ancestor).isDirectory()) throw unsafeFile('El padre no es un directorio.');
  const canonical = join(ancestor, ...missing.reverse());
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export function isPathWithinRoot(rootPath: string, candidatePath: string, options: { allowRoot?: boolean } = {}): boolean {
  try {
    assertLocalPath(rootPath);
    assertLocalPath(candidatePath);
    const rel = relative(canonicalPath(rootPath), canonicalPath(candidatePath));
    if (rel === '') return options.allowRoot === true;
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
  } catch {
    return false;
  }
}

const SENSITIVE_PROJECT_SEGMENTS = new Set(['.git', '.claude', '.codex', '.ssh', '.aws', '.gnupg', '.vscode', '.arconte']);
const SENSITIVE_PROJECT_FILES = new Set(['.npmrc', '.netrc', '.pypirc', 'id_rsa', 'id_ed25519']);

/**
 * Rutas del proyecto que ningún canal del renderer debe leer, buscar, copiar ni escribir:
 * configuración de Git y de agentes, credenciales y llaves. Se evalúa segmento a segmento
 * sobre la ruta relativa tal como llega; combínese con `assertCanonicalProjectPath` para
 * que un alias del sistema de archivos (nombre corto 8.3) no la eluda.
 */
export function isSensitiveProjectPath(relativePath: unknown): boolean {
  if (typeof relativePath !== 'string') return false;
  return relativePath.trim().replace(/\\/g, '/').toLowerCase().split('/').map(segment => segment.trim()).some(segment =>
    SENSITIVE_PROJECT_SEGMENTS.has(segment) || segment === '.env' || segment.startsWith('.env.') ||
    SENSITIVE_PROJECT_FILES.has(segment) || /\.(pem|key|p12|pfx)$/.test(segment));
}

/**
 * Exige que la parte existente de `path` se llame en disco igual que en la ruta pedida.
 * Windows resuelve `GIT~1` a `.git`: sin esta comprobación un nombre corto 8.3 atraviesa
 * cualquier lista de segmentos prohibidos. `root` debe ser la raíz real del proyecto.
 */
export function assertCanonicalProjectPath(root: string, path: string): void {
  assertLocalPath(root);
  assertLocalPath(path);
  const rel = relative(root, path);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw unsafeFile('Ruta fuera del proyecto.');
  const expected = rel ? join(canonicalPath(root), rel) : canonicalPath(root);
  const actual = canonicalPath(path);
  const same = process.platform === 'win32' ? expected.toLowerCase() === actual.toLowerCase() : expected === actual;
  if (!same) throw unsafeFile('La ruta usa un alias del sistema de archivos.');
}

interface BoundedReadOptions {
  projectRoot?: string;
}

function bindProjectPath(root: string, path: string): () => void {
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || rel.includes(':') || isAbsolute(rel)) {
    throw unsafeFile('Ruta fuera del proyecto.');
  }
  assertNoSymlinkSegments(root);
  const canonical = realpathSync.native(root);
  const before = lstatSync(root, { bigint: true });
  if (!before.isDirectory() || !before.ino) throw unsafeFile('La raíz del proyecto debe ser una carpeta real.');
  return () => {
    const now = lstatSync(root, { bigint: true });
    if (now.dev !== before.dev || now.ino !== before.ino || relative(canonical, realpathSync.native(root)) ||
        relative(join(canonical, rel), realpathSync.native(path))) throw changedFile();
  };
}

function changedFile() {
  return Object.assign(new Error('La identidad o el contenido cambió durante la lectura.'), { code: 'ERR_FILE_CHANGED' });
}

function sameFile(before: BigIntStats, current: BigIntStats): boolean {
  // ctime can change during OneDrive synchronization without changing the content.
  return current.isFile() && current.nlink === 1n && current.dev === before.dev && current.ino === before.ino &&
    current.size === before.size && current.mtimeNs === before.mtimeNs;
}

function consumeBoundedFile(
  targetPath: string, maxBytes: number, options: BoundedReadOptions,
  consume: (chunk: Buffer) => void,
): number {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Límite de lectura inválido.');
  assertLocalPath(targetPath);
  const root = options.projectRoot;
  if (root !== undefined) assertLocalPath(root);
  const path = root === undefined ? resolve(targetPath) : resolve(root, targetPath);
  const validateProject = root === undefined ? undefined : bindProjectPath(root, path);
  function inspect() {
    assertNoSymlinkSegments(path);
    validateProject?.();
    return lstatSync(path, { bigint: true });
  }
  const before = inspect();
  if (!before.isFile() || !before.ino || before.nlink !== 1n) throw unsafeFile('Se requiere un archivo regular único.');
  if (before.size > BigInt(maxBytes)) {
    throw Object.assign(new Error('El archivo supera el límite de lectura.'), { code: 'ERR_FILE_TOO_LARGE' });
  }
  const size = Number(before.size);
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(path, flags);
  try {
    function revalidate() {
      if (!sameFile(before, fstatSync(fd, { bigint: true })) || !sameFile(before, inspect())) throw changedFile();
    }
    revalidate();
    const chunk = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
    for (let offset = 0; offset < size;) {
      const length = readSync(fd, chunk, 0, Math.min(chunk.length, size - offset), offset);
      if (!length) throw changedFile();
      consume(chunk.subarray(0, length));
      offset += length;
    }
    revalidate();
    return size;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw changedFile();
    throw error;
  } finally {
    closeSync(fd);
  }
}

export function readBoundedFileByFd(targetPath: string, maxBytes: number, options: BoundedReadOptions = {}): Buffer {
  const chunks: Buffer[] = [];
  const size = consumeBoundedFile(targetPath, maxBytes, options, chunk => chunks.push(Buffer.from(chunk)));
  return Buffer.concat(chunks, size);
}

export function hashAndReadBoundedFileByFd(targetPath: string, maxBytes: number, options: BoundedReadOptions = {}) {
  const content = readBoundedFileByFd(targetPath, maxBytes, options);
  return { content, sha256: createHash('sha256').update(content).digest('hex') };
}

export function hashBoundedFileByFd(targetPath: string, maxBytes: number, options: BoundedReadOptions = {}) {
  const hash = createHash('sha256');
  const size = consumeBoundedFile(targetPath, maxBytes, options, chunk => hash.update(chunk));
  return { size, sha256: hash.digest('hex') };
}

function publishAtomic(targetPath: string, write: (fd: number) => void, replaceFile: typeof renameSync): void {
  assertLocalPath(targetPath);
  const path = resolve(targetPath);
  const parent = dirname(path);
  assertNoSymlinkSegments(parent);
  const directory = lstatSync(parent, { bigint: true });
  if (!directory.isDirectory()) throw unsafeFile('La carpeta debe ser real, sin enlaces ni junctions.');
  function validateDestination() {
    assertNoSymlinkSegments(parent);
    const current = lstatSync(parent, { bigint: true });
    if (!current.isDirectory() || current.dev !== directory.dev || current.ino !== directory.ino) throw changedFile();
    const item = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (item && (!item.isFile() || item.nlink !== 1n)) throw unsafeFile('El destino debe ser un archivo regular único.');
  }
  validateDestination();
  const temporary = path + '.' + randomUUID() + '.tmp';
  const fd = openSync(temporary, 'wx', 0o600);
  let created: BigIntStats | undefined;
  try {
    let written: BigIntStats;
    try {
      created = fstatSync(fd, { bigint: true });
      write(fd);
      fsyncSync(fd);
      written = fstatSync(fd, { bigint: true });
    } finally {
      closeSync(fd);
    }
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (let retries = 0; ; retries++) {
      validateDestination();
      if (!sameFile(written, lstatSync(temporary, { bigint: true }))) throw changedFile();
      try {
        replaceFile(temporary, path);
        return;
      } catch (error) {
        if (retries >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(errorCode(error) ?? '')) throw error;
        Atomics.wait(wait, 0, 0, 20);
      }
    }
  } catch (error) {
    try {
      assertNoSymlinkSegments(parent);
      const current = lstatSync(parent, { bigint: true });
      const entry = lstatSync(temporary, { bigint: true });
      if (current.dev === directory.dev && current.ino === directory.ino &&
          (!created || (created.dev === entry.dev && created.ino === entry.ino))) unlinkSync(temporary);
    } catch { /* Preserve the write failure. */ }
    throw error;
  }
}

export function writeBytesAtomic(
  targetPath: string, content: Uint8Array | string, options: { replaceFile?: typeof renameSync } = {},
): void {
  publishAtomic(targetPath, fd => writeFileSync(fd, content), options.replaceFile ?? renameSync);
}

export function copyFileAtomicByFd(sourcePath: string, targetPath: string, maxBytes: number): void {
  assertLocalPath(sourcePath);
  publishAtomic(targetPath, fd => {
    consumeBoundedFile(sourcePath, maxBytes, {}, chunk => writeFileSync(fd, chunk));
  }, renameSync);
}

export function isLocalAbsolutePath(value: unknown): value is string {
  if (typeof value !== 'string' || !isAbsolute(value)) return false;
  try {
    assertLocalPath(value);
    return process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value);
  } catch {
    return false;
  }
}

export function sanitizeProxyUrl(value: string): string | undefined {
  if (/[\x00-\x1f\x7f\\]/.test(value)) return undefined;
  const input = value.trim();
  if (!input) return undefined;
  const explicitScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(input);
  if (!explicitScheme && input.includes(':/')) return undefined;
  try {
    const url = new URL(explicitScheme ? input : 'http://' + input);
    if (!url.host) return undefined;
    if (!url.username && !url.password) return input;
    url.username = '';
    url.password = '';
    return explicitScheme ? url.href : url.href.slice('http://'.length);
  } catch {
    return undefined;
  }
}

export function buildCleanChildEnv(options: {
  allowedKeys: Iterable<string>;
  baseEnv?: NodeJS.ProcessEnv;
  extraEnv?: NodeJS.ProcessEnv;
  stripProxyCredentials?: boolean;
}): NodeJS.ProcessEnv {
  const allowed = new Set(Array.from(options.allowedKeys, key => key.toUpperCase()));
  const variables = new Map<string, [string, string]>();
  const set = (key: string, value: string | undefined) => {
    const upper = key.toUpperCase();
    const clean = value !== undefined && options.stripProxyCredentials !== false && /^(?:HTTP|HTTPS|ALL)_PROXY$/.test(upper)
      ? sanitizeProxyUrl(value) : value;
    if (clean === undefined) variables.delete(upper);
    else variables.set(upper, [key, clean]);
  };
  for (const [key, value] of Object.entries(options.baseEnv ?? process.env)) {
    if (allowed.has(key.toUpperCase())) set(key, value);
  }
  for (const [key, value] of Object.entries(options.extraEnv ?? {})) set(key, value);
  return Object.fromEntries(variables.values());
}

export function buildCleanGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return buildCleanChildEnv({
    baseEnv,
    allowedKeys: ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'TMPDIR'],
    extraEnv: {
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull,
      GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
    },
  });
}

export const SECRET_RULES = [
  { kind: 'AWS Access Key', category: 'awsKeys', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, replacement: '[REDACTED:AWS_KEY]' },
  { kind: 'GitHub Token', category: 'githubTokens', pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]+)/, replacement: '[REDACTED:GITHUB_TOKEN]' },
  { kind: 'Provider API Key', category: 'apiKeys', pattern: /\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{10,}|nvapi-[A-Za-z0-9_-]{20,})/, replacement: '[REDACTED:API_KEY]' },
  { kind: 'Private Key PEM', category: 'privateKeys', pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----(?:[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|[\s\S]*$)/i, replacement: '[REDACTED:PRIVATE_KEY]' },
  { kind: 'Bearer Token', category: 'bearerTokens', pattern: /\bBearer\s+(?!\[REDACTED:TOKEN\])[A-Za-z0-9._~+/=-]{8,}/i, replacement: 'Bearer [REDACTED:TOKEN]' },
  { kind: 'Slack Token', category: 'slackTokens', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/, replacement: '[REDACTED:SLACK_TOKEN]' },
] as const;

/** User and environment settings historically allow padding around install paths. */
function localSetting(value: unknown): string | null {
  if (typeof value !== 'string' || /[\0\r\n]/.test(value)) return null;
  const path = value.trim();
  return isLocalAbsolutePath(path) ? path : null;
}

export function validateNativeExecutable(candidate: unknown, expectedName?: string): string | null {
  const setting = localSetting(candidate);
  if (!setting) return null;
  const path = resolve(setting);
  const name = basename(path).toLowerCase();
  if (/\.(?:cmd|bat)$/i.test(name) || (expectedName && name !== expectedName.toLowerCase())) return null;
  try {
    assertNoSymlinkSegments(path);
    return lstatSync(path).isFile() && isLocalAbsolutePath(realpathSync.native(path)) ? path : null;
  } catch {
    return null;
  }
}

export function executablePathDirectories(pathEnv: string): string[] {
  return pathEnv.split(delimiter).map(entry => localSetting(entry.replace(/^ *"|\" *$/g, ''))).filter(path => path !== null);
}

interface ExecutableLocations {
  env?: NodeJS.ProcessEnv;
  appDataFallback?: string;
}

export function resolveAgyExecutable(options: ExecutableLocations = {}): string | null {
  const env = options.env ?? process.env;
  const base = localSetting(env.LOCALAPPDATA?.trim() ? env.LOCALAPPDATA : options.appDataFallback);
  const directories = [
    ...(base ? [join(base, 'agy', 'bin'), join(base, 'Programs', 'Antigravity', 'bin')] : []),
    ...executablePathDirectories(env.PATH ?? ''),
  ];
  for (const directory of directories) {
    const executable = validateNativeExecutable(join(directory, 'agy.exe'), 'agy.exe');
    if (executable) return executable;
  }
  return null;
}

function codexFromConfig(home: string): string | null {
  if (!isLocalAbsolutePath(home)) return null;
  try {
    const content = readBoundedFileByFd(join(home, '.codex', 'config.toml'), 512 * 1024).toString('utf8').replace(/^\uFEFF/, '');
    const decode = (match: RegExpExecArray) => match[1] ?? (match[2] ?? '').replace(/\\\\/g, '\\').replace(/\\"/g, '"');
    for (const match of content.matchAll(/^[ \t]*CODEX_CLI_PATH[ \t]*=[ \t]*(?:'([^'\r\n]+)'|"([^"\r\n]+)")/gm)) {
      const found = validateNativeExecutable(decode(match), 'codex.exe');
      if (found) return found;
    }
    for (const match of content.matchAll(/^[ \t]*notify[ \t]*=[ \t]*\[\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)")/gm)) {
      const resources = /^(.*?[\\/]+app[\\/]+resources)(?:[\\/]|$)/i.exec(decode(match))?.[1];
      if (isLocalAbsolutePath(resources)) {
        const found = validateNativeExecutable(join(resources, 'codex.exe'), 'codex.exe');
        if (found) return found;
      }
    }
  } catch { /* The user may have no Codex configuration. */ }
  return null;
}

function codexInWindowsApps(directory: string): string | null {
  try {
    assertNoSymlinkSegments(directory);
    for (const name of readdirSync(directory)) {
      if (!/^openai\.codex_/i.test(name)) continue;
      for (const parts of [['app', 'resources', 'codex.exe'], ['codex.exe']]) {
        const found = validateNativeExecutable(join(directory, name, ...parts), 'codex.exe');
        if (found) return found;
      }
    }
  } catch { /* WindowsApps may deny enumeration. */ }
  return null;
}

export function resolveCodexExecutable(options: ExecutableLocations & { homeDir?: string; requireExisting?: boolean } = {}): string {
  const env = options.env ?? process.env;
  const explicit = validateNativeExecutable(env.CODEX_BIN, 'codex.exe') ?? codexFromConfig(options.homeDir ?? homedir());
  if (explicit) return explicit;
  const base = localSetting(env.LOCALAPPDATA?.trim() ? env.LOCALAPPDATA : options.appDataFallback);
  const standard = base ? join(base, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe') : null;
  const installed = validateNativeExecutable(standard, 'codex.exe');
  if (installed) return installed;
  if (base) {
    const resources = validateNativeExecutable(join(base, 'Programs', 'OpenAI', 'Codex', 'resources', 'app', 'resources', 'codex.exe'), 'codex.exe');
    if (resources) return resources;
  }
  if (process.platform === 'win32') {
    const appDirs = [
      ...(base ? [join(base, 'Microsoft', 'WindowsApps')] : []),
      ...[env.ProgramFiles, env['ProgramFiles(x86)']].filter(isLocalAbsolutePath).map(dir => join(dir, 'WindowsApps')),
    ];
    for (const dir of appDirs) {
      const found = codexInWindowsApps(dir);
      if (found) return found;
    }
  }
  for (const dir of executablePathDirectories(env.PATH ?? '')) {
    const found = validateNativeExecutable(join(dir, 'codex.exe'), 'codex.exe');
    if (found) return found;
  }
  // Existing callers use the expected install path to report a missing installation.
  if (!options.requireExisting && standard) {
    try {
      assertNoSymlinkSegments(standard, { allowMissingSuffix: true });
      if (!lstatSync(standard, { throwIfNoEntry: false })) return standard;
    } catch { /* An unsafe installation path is never returned. */ }
  }
  return '';
}
