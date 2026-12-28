import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { once } from 'node:events';

export const BRIDGE_VERSION = '1.0.0';
export const MAX_MESSAGE_BYTES = 256 * 1024;
export const MAX_IN_FLIGHT = 4;
// Un registro dañado solo se aparta cuando su mtime supera este plazo: antes puede
// ser una escritura en curso de otro proceso (createLock publica el archivo vacío).
const CORRUPT_LOCK_SETTLE_MS = 2000;
const MAX_CORRUPT_LOCK_COPIES = 5;
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isUncOrNtPath(value) {
  return /^[/\\]{2}|^[/\\](?:\?\?|device)(?:[/\\]|$)/i.test(value);
}

function isValidJsonRpcId(id) {
  if (id === null) return true;
  if (typeof id === 'string') return id.length <= 128 && !containsPrivateData(id);
  return typeof id === 'number' && Number.isFinite(id);
}

function jsonRpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

function assertNoSymlinksToTarget(resolvedPath) {
  const parsed = parse(resolvedPath);
  const remainder = resolvedPath.slice(parsed.root.length);
  const segments = remainder.split(sep).filter(Boolean);
  let cursor = parsed.root;

  try {
    const rootStat = lstatSync(cursor);
    if (rootStat.isSymbolicLink()) {
      throw new BridgeError('No se permiten enlaces simbólicos en la raíz.');
    }
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new BridgeError('La ruta no existe.');
    }
    throw error;
  }

  for (const segment of segments) {
    cursor = resolve(cursor, segment);
    let stat;
    try {
      stat = lstatSync(cursor);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        throw new BridgeError('La ruta no existe.');
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new BridgeError('No se permiten enlaces simbólicos o junctions en la ruta.');
    }
  }
}

function isSafeExecutableFile(candidatePath) {
  if (typeof candidatePath !== 'string') return null;
  const trimmed = candidatePath.trim();
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed) || /\.(?:cmd|bat)$/i.test(trimmed)) return null;
  if (isUncOrNtPath(trimmed) || !isAbsolute(trimmed)) return null;

  const resolved = resolve(trimmed);
  if (isUncOrNtPath(resolved) || !existsSync(resolved)) return null;

  try {
    assertNoSymlinksToTarget(resolved);
    const stat = lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return null;
    const real = realpathSync(resolved);
    if (isUncOrNtPath(real)) return null;
    return resolved;
  } catch {
    return null;
  }
}

export function assertNativeExecutable(executable) {
  if (typeof executable !== 'string' || !executable.trim() || /\.(?:cmd|bat)\s*$/i.test(executable)) {
    throw new BridgeError('El ejecutable debe ser nativo; no se permiten archivos .cmd ni .bat.');
  }
  return executable.trim();
}

/** Todos los escritores registrados para una raíz del proyecto comparten un cerrojo. */
export async function withCwdWriteLock(root, server, action, lockDir) {
  const boundary = assertPlainCwd(root);
  if (typeof lockDir !== 'string' || !isAbsolute(lockDir)) {
    throw new BridgeError('El directorio de cerrojos debe ser absoluto y estar fuera del proyecto.');
  }
  const directory = resolve(lockDir);
  const inside = relative(boundary, directory);
  if (!inside || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside))) {
    throw new BridgeError('El directorio de cerrojos debe estar fuera del cwd.');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertPlainCwd(directory);
  const realBoundary = realpathSync(boundary);
  const key = process.platform === 'win32' ? realBoundary.toLowerCase() : realBoundary;
  const path = join(directory, `${createHash('sha256').update(key).digest('hex')}.lock`);
  const recoveryPath = `${path}.recovery`;
  const owner = { pid: process.pid, servidor: server, hora: new Date().toISOString(), token: randomUUID() };
  // El nombre del cerrojo no revela rutas personales y permite guiar la limpieza manual;
  // la ruta absoluta nunca entra al mensaje (el filtro de privacidad lo sustituiría entero).
  const lockBase = parse(path).base;
  const occupied = (record, detail = null) => {
    if (record?.unterminatedTree === true) return new BridgeError(`Un escritor previo agotó el tiempo sin confirmar la terminación del árbol de procesos. Se requiere revisión y limpieza manual del cerrojo ${lockBase} antes de continuar.`);
    if (detail?.kind === 'quarantined') return new BridgeError(`El cerrojo ${lockBase} tenía un registro dañado y no pudo verificarse. Se conservó una copia como ${detail.name}; esta llamada no escribió nada. Vuelve a intentarlo para continuar.`);
    if (detail?.kind === 'recent') return new BridgeError(`El cerrojo ${lockBase} tiene un registro dañado reciente y no puede verificarse; puede tratarse de una escritura en curso. Espera unos segundos y vuelve a intentarlo. Si persiste, elimina ese cerrojo en la carpeta de cerrojos de ARCONTE (%LOCALAPPDATA%\\ARCONTE\\mcp-state\\locks).`);
    if (detail?.kind === 'manual') return new BridgeError(`El cerrojo ${lockBase} tiene un registro dañado que no puede verificarse y esta llamada no escribió nada. Elimínalo en la carpeta de cerrojos de ARCONTE (%LOCALAPPDATA%\\ARCONTE\\mcp-state\\locks) antes de volver a intentarlo.`);
    return new BridgeError('El cwd ya tiene un escritor activo o un cerrojo que no puede verificarse.');
  };

  function createLock() {
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(owner), 'utf8');
    } catch (error) {
      try { unlinkSync(path); } catch { /* conservar el error original */ }
      throw error;
    } finally {
      closeSync(fd);
    }
  }
  // Distingue ausente, vacío/parcial, ilegible y dañado: solo el dañado antiguo se aparta.
  function readLockState() {
    let raw;
    try {
      raw = readFileSync(path, 'utf8');
    } catch (error) {
      return { state: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    if (!raw.trim()) return { state: 'partial' };
    try {
      return { state: 'ok', record: JSON.parse(raw) };
    } catch {
      let mtimeMs;
      try {
        mtimeMs = lstatSync(path).mtimeMs;
      } catch {
        return { state: 'unreadable' };
      }
      return { state: 'corrupt', mtimeMs };
    }
  }
  function readLock() {
    const state = readLockState();
    return state.state === 'ok' ? state.record : null;
  }
  // Aparta el registro dañado en el mismo directorio privado: lo mueve integro, sin
  // borrarlo ni reescribirlo, y poda las copias antiguas a MAX_CORRUPT_LOCK_COPIES.
  function quarantineCorruptLock() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (let seq = 1; seq <= 100; seq++) {
      const candidate = `${path}.corrupt-${stamp}-${String(seq).padStart(3, '0')}`;
      if (existsSync(candidate)) continue;
      try {
        renameSync(path, candidate);
      } catch {
        return null;
      }
      pruneCorruptLockCopies();
      return parse(candidate).base;
    }
    return null;
  }
  function pruneCorruptLockCopies() {
    let names;
    try {
      names = readdirSync(directory);
    } catch {
      return;
    }
    const copies = names.filter(name => name.startsWith(`${lockBase}.corrupt-`)).sort();
    for (const name of copies.slice(0, Math.max(0, copies.length - MAX_CORRUPT_LOCK_COPIES))) {
      try {
        unlinkSync(join(directory, name));
      } catch { /* conservar la evidencia */ }
    }
  }
  function isOrphan(record) {
    if (record?.unterminatedTree === true) return false;
    if (!Number.isInteger(record?.pid) || record.pid <= 0 ||
        (record.childPid !== undefined && (!Number.isInteger(record.childPid) || record.childPid <= 0))) return false;
    for (const pid of [record.pid, record.childPid].filter(value => value !== undefined)) {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (error?.code !== 'ESRCH') return false;
      }
    }
    return true;
  }

  function updateLock() {
    const current = readLock();
    if (current?.token !== owner.token) throw new BridgeError('El cerrojo del cwd ya no pertenece a este proceso.');
    // Si el puente se interrumpe durante una actualización, el registro anterior sigue siendo legible.
    const pending = `${path}.${randomUUID()}.tmp`;
    let created = false;
    try {
      const fd = openSync(pending, 'wx', 0o600);
      created = true;
      try {
        writeFileSync(fd, JSON.stringify(owner), 'utf8');
      } finally {
        closeSync(fd);
      }
      renameSync(pending, path);
      created = false;
    } finally {
      if (created) unlinkSync(pending);
    }
  }

  let acquired = false;
  try {
    try {
      createLock();
      acquired = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const lockState = readLockState();
      const record = lockState.state === 'ok' ? lockState.record : null;
      if (!isOrphan(record)) {
        let detail = null;
        if (lockState.state === 'corrupt' && Date.now() - lockState.mtimeMs >= CORRUPT_LOCK_SETTLE_MS) {
          const quarantined = quarantineCorruptLock();
          detail = quarantined ? { kind: 'quarantined', name: quarantined } : { kind: 'manual' };
        } else if (lockState.state === 'corrupt' || lockState.state === 'partial') {
          detail = { kind: 'recent' };
        } else if (lockState.state !== 'ok') {
          detail = { kind: 'manual' };
        }
        throw occupied(record, detail);
      }
      let recoveryFd;
      try {
        recoveryFd = openSync(recoveryPath, 'wx', 0o600);
      } catch (recoveryError) {
        if (recoveryError?.code === 'EEXIST') throw occupied(readLock());
        throw recoveryError;
      }
      try {
        const current = readLock();
        if (!isOrphan(current)) throw occupied(current);
        unlinkSync(path);
        try {
          createLock();
          acquired = true;
        } catch (createError) {
          if (createError?.code === 'EEXIST') throw occupied(readLock());
          throw createError;
        }
      } finally {
        closeSync(recoveryFd);
        unlinkSync(recoveryPath);
      }
    }

    return await action({
      registerChild(pid) {
        if (!Number.isInteger(pid) || pid <= 0) throw new BridgeError('No se pudo registrar el PID del proceso escritor.');
        owner.childPid = pid;
        updateLock();
      },
      markTreeUnterminated() {
        owner.unterminatedTree = true;
        updateLock();
      },
    });
  } finally {
    if (acquired && !owner.unterminatedTree) {
      try {
        const current = JSON.parse(readFileSync(path, 'utf8'));
        if (current.token === owner.token) unlinkSync(path);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
  }
}

/** En Windows solicita terminar el árbol completo y espera de forma acotada. */
export async function terminateProcessTree(child, {
  platform = process.platform,
  spawnProcess = spawn,
  systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows',
  timeoutMs = 5000,
} = {}) {
  // Una señal al proceso principal no confirma que sus descendientes hayan terminado.
  let treeTerminated = false;
  if (platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
    treeTerminated = await new Promise(done => {
      let finished = false;
      let killer;
      const finish = success => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(success);
      };
      const timer = setTimeout(() => {
        try { killer?.kill(); } catch { /* mejor esfuerzo */ }
        finish(false);
      }, timeoutMs);
      try {
        killer = spawnProcess(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true, env: buildCliEnv(),
        });
        killer.once('error', () => finish(false));
        killer.once('exit', code => finish(code === 0));
      } catch {
        finish(false);
      }
    });
  }
  try { child.kill(); } catch { /* mejor esfuerzo */ }
  return treeTerminated;
}

/** Acumula como máximo maxBytes por flujo, incluso con fragmentos grandes. */
export function appendBoundedOutput(state, chunk, maxBytes) {
  if (state.truncated) return;
  const bytes = Buffer.from(chunk, 'utf8');
  const remaining = Math.max(0, maxBytes - state.bytes);
  if (bytes.length > remaining) state.truncated = true;
  if (remaining > 0) {
    let end = Math.min(remaining, bytes.length);
    if (end < bytes.length) {
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
    }
    const kept = bytes.subarray(0, end);
    state.text += kept.toString('utf8');
    state.bytes += kept.length;
  }
}

/**
 * Validates that `cwd` is an existing non-UNC absolute real directory without
 * symbolic links or junctions anywhere in its path chain.
 */
export function assertPlainCwd(cwd) {
  if (typeof cwd !== 'string') {
    throw new BridgeError('cwd debe ser una cadena de ruta absoluta.');
  }
  const trimmed = cwd.trim();
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    throw new BridgeError('cwd contiene caracteres inválidos o está vacío.');
  }
  if (isUncOrNtPath(trimmed) || !isAbsolute(trimmed)) {
    throw new BridgeError('cwd debe ser una ruta absoluta local sin prefijo UNC.');
  }

  const resolved = resolve(trimmed);
  if (isUncOrNtPath(resolved)) {
    throw new BridgeError('cwd resuelto no puede ser una ruta UNC.');
  }

  assertNoSymlinksToTarget(resolved);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new BridgeError('cwd debe ser un directorio real sin enlaces simbólicos.');
  }
  return resolved;
}

/**
 * Resolves a local executable strictly as an existing non-UNC absolute regular
 * file, checking `env[envVar]`, `candidatePaths`, and then `PATH`.
 */
export function resolveExecutable(envVar, candidatePaths = [], commandNames = [], env = process.env) {
  if (typeof envVar === 'string' && envVar.trim()) {
    const fromEnv = env[envVar.trim()];
    if (typeof fromEnv === 'string' && fromEnv.trim()) {
      const verified = isSafeExecutableFile(fromEnv);
      if (verified) return verified;
    }
  }

  if (Array.isArray(candidatePaths)) {
    for (const candidate of candidatePaths) {
      const verified = isSafeExecutableFile(candidate);
      if (verified) return verified;
    }
  }

  const names = Array.isArray(commandNames)
    ? commandNames.filter(
        name => typeof name === 'string' && name.trim() && !/[\\/\0\r\n]/.test(name) && name !== '.' && name !== '..',
      )
    : [];
  // Un PATH vacío o ausente en un entorno explícito nunca hereda el del anfitrión.
  const rawPath = env.PATH ?? (process.platform === 'win32' ? env.Path : undefined) ?? '';
  if (typeof rawPath !== 'string') return null;
  const pathDirs = rawPath.split(delimiter).map(part => part.trim()).filter(Boolean);

  for (const dir of pathDirs) {
    if (isUncOrNtPath(dir) || !isAbsolute(dir) || dir.includes('\0') || /[\r\n]/.test(dir)) {
      continue;
    }
    const resolvedDir = resolve(dir);
    if (isUncOrNtPath(resolvedDir)) continue;
    for (const name of names) {
      const verified = isSafeExecutableFile(join(resolvedDir, name));
      if (verified) return verified;
    }
  }

  return null;
}
// Las CLI necesitan rutas locales del sistema y del perfil para localizar su propia sesión.
const CLI_ENV_KEYS = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
]);

export function buildCliEnv(baseEnv = process.env) {
  return Object.fromEntries(Object.entries(baseEnv).filter(
    ([key, value]) => typeof value === 'string' && CLI_ENV_KEYS.has(key.toUpperCase()),
  ));
}

// Solo los errores redactados por el puente pueden llegar al cliente MCP.
export class BridgeError extends Error {}

export function connectionServer(name) {
  return createMcpStdioServer({
    name,
    version: BRIDGE_VERSION,
    instructions: 'Conexión local de ARCONTE. Llama a bridge_ping sin argumentos.',
    tools: [{
      name: 'bridge_ping',
      description: 'Comprueba el transporte MCP con una respuesta fija local.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler(args) {
        if (Object.keys(args).length) throw new BridgeError('bridge_ping se llama sin argumentos.');
        return { text: 'ARCONTE_OK', structuredContent: { ok: true, mode: 'connection-only' } };
      },
    }],
  });
}

// Rechaza la operación completa antes de delegar o persistir el valor.
// Un texto confidencial en lenguaje corriente requiere una decisión humana.
const PRIVATE_TEXT = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/i,
  /\b(?:nvapi-[A-Za-z0-9_-]{12,}|sk-(?:ant-|proj-|live-|test-|or-v1-)?[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9_-]{12,}|pplx-[A-Za-z0-9_-]{12,}|r8_[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9._-]{12,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[A-Za-z0-9_-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b|xox[baprs]-[A-Za-z0-9-]{10,})/,
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9_+/=.-]{8,}/i,
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret(?:_?access_?key)?|private[-_]?key|password|passwd|contrase(?:ñ|n)a|passphrase|token|cookie)["']?\s*(?:=\s*["']?[^\s"',;}]+|:\s*(?!(?:string|number|boolean|unknown|never|null|undefined|void|any)\b(?:\s*(?:[|&,;})\[\r\n]|\/\/)|$))["']?[^\s"',;}]+)/i,
  /\b[a-z][a-z0-9+.-]{0,24}:\/\/[^/\s@]+:[^/\s@]+@/i,
  /\bfile:\/\/\/?(?:[A-Z]:[\\/]|(?:Users|home)\/)/i,
  /(?:[A-Z]:[\\/]+(?:Users|Documents and Settings)[\\/]+|\/(?:Users|home)\/+|[A-Z]%3A(?:%5C|%2F)+(?:Users|Documents%20and%20Settings)(?:%5C|%2F)+|(?<!\\)\\\\(?!\\)[^\\/\s.?\[\](){}'"`$*+|^<>,;:=!#%&@~-][^\\/\s'"`\[\](){}<>|*?]*\\(?!\\)|(?<!\\)\\\\\\\\(?!\\)[^\\/\s.?\[\](){}'"`$*+|^<>,;:=!#%&@~-][^\\/\s'"`\[\](){}<>|*?]*\\\\(?!\\)|(?<!\\)\\\\\?\\UNC\\(?!\\)[^\\/\s]+\\(?!\\))[^\\/\s\[\]*?<>|]+/i,
];

export const PRIVACY_MESSAGE = 'El puente bloqueó datos potencialmente sensibles.';
/**
 * Bloqueo posterior a la ejecución: la herramienta ya corrió y solo se retiene su respuesta.
 * Es distinto de PRIVACY_MESSAGE (bloqueo previo, nada se envió) para que quien orquesta no repita una escritura.
 */
export const PRIVACY_WITHHELD_MESSAGE = 'La operación SÍ se ejecutó y pudo haber modificado archivos, pero el filtro de privacidad del puente retuvo la respuesta. No la reintentes a ciegas: revisa primero el estado del directorio de trabajo.';

export function containsPrivateData(value) {
  if (typeof value === 'string') {
    if (value.includes('@') && /[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}/i.test(value)) return true;
    return PRIVATE_TEXT.some(pattern => pattern.test(value));
  }
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) => containsPrivateData(key) || containsPrivateData(item));
}

/**
 * Creates a newline-delimited JSON-RPC 2.0 MCP stdio server.
 */
export function createMcpStdioServer({
  name,
  version,
  instructions,
  tools = [],
  toolsAvailable,
  listTools,
  resolveTool,
  // Lo que no debe cruzar de un agente a otro. Un servidor que atiende a un agente con lo suyo decide el suyo.
  isPrivate = containsPrivateData,
}) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('createMcpStdioServer requiere `name` no vacío.');
  }
  if (typeof version !== 'string' || !version.trim()) {
    throw new Error('createMcpStdioServer requiere `version` no vacío.');
  }

  const normalizedTools = [];
  const toolMap = new Map();
  let activeCalls = 0;

  function normalizeToolDescriptor(tool) {
    if (!tool || typeof tool.name !== 'string' || !tool.name.trim()) {
      throw new BridgeError('Cada herramienta MCP requiere `name`.');
    }
    const descriptor = {
      name: tool.name.trim(),
      description: typeof tool.description === 'string' ? tool.description : '',
      inputSchema: isPlainObject(tool.inputSchema)
        ? tool.inputSchema
        : { type: 'object', properties: {} },
    };
    if (isPrivate(descriptor)) {
      throw new BridgeError(PRIVACY_MESSAGE);
    }
    return descriptor;
  }

  for (const tool of Array.isArray(tools) ? tools : []) {
    if (typeof tool?.handler !== 'function') {
      throw new Error('Cada herramienta MCP requiere `name` y `handler`.');
    }
    const descriptor = normalizeToolDescriptor(tool);
    if (toolMap.has(descriptor.name)) {
      throw new Error(`Herramienta MCP duplicada: ${descriptor.name}`);
    }
    normalizedTools.push(descriptor);
    toolMap.set(descriptor.name, tool.handler);
  }

  async function handleMessage(msg) {
    if (!isPlainObject(msg)) {
      return jsonRpcError(null, -32600, 'Invalid Request');
    }

    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
    if (hasId && !isValidJsonRpcId(msg.id)) {
      return jsonRpcError(null, -32600, 'Invalid Request');
    }

    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method.trim()) {
      return jsonRpcError(hasId ? msg.id : null, -32600, 'Invalid Request');
    }

    const method = msg.method;

    // Notifications must never emit a response.
    if (method === 'notifications/initialized' || !hasId) {
      return null;
    }

    const id = msg.id;

    switch (method) {
      case 'initialize': {
        if (msg.params !== undefined && !isPlainObject(msg.params)) {
          return jsonRpcError(id, -32602, 'Invalid params');
        }
        const requestedVersion =
          typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : DEFAULT_PROTOCOL_VERSION;

        const result = {
          protocolVersion,
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name,
            version,
          },
        };
        if (typeof instructions === 'string' && instructions.trim()) {
          result.instructions = instructions;
        }
        return { jsonrpc: '2.0', id, result };
      }

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list': {
        try {
          const available = !toolsAvailable || await toolsAvailable();
          if (!available) {
            return { jsonrpc: '2.0', id, result: { tools: [] } };
          }
          const dynamicTools = typeof listTools === 'function'
            ? (await listTools()).map(normalizeToolDescriptor)
            : [];
          const seenNames = new Set(normalizedTools.map(item => item.name));
          const combined = [...normalizedTools];
          for (const item of dynamicTools) {
            if (!seenNames.has(item.name)) {
              seenNames.add(item.name);
              combined.push(item);
            }
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              tools: combined,
            },
          };
        } catch (error) {
          const message = error instanceof BridgeError && !isPrivate(error.message)
            ? error.message
            : 'No se pudieron enumerar las herramientas MCP.';
          return jsonRpcError(id, -32000, message);
        }
      }

      case 'tools/call': {
        if (!isPlainObject(msg.params)) {
          return jsonRpcError(id, -32602, 'Invalid params: expected object');
        }
        const toolName = msg.params.name;
        if (typeof toolName !== 'string' || !toolName.trim()) {
          return jsonRpcError(id, -32602, 'Invalid params: missing tool name');
        }
        const rawArgs = msg.params.arguments;
        if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
          return jsonRpcError(id, -32602, 'Invalid params: arguments must be an object');
        }

        if (activeCalls >= MAX_IN_FLIGHT) return jsonRpcError(id, -32002, 'Servidor ocupado. Reintenta después.');
        activeCalls++;
        try {
          const handler = toolMap.get(toolName)
            ?? (typeof resolveTool === 'function' ? await resolveTool(toolName) : undefined);
          if (typeof handler !== 'function') {
            return jsonRpcError(id, -32602, 'Unknown tool');
          }
          // cwd solo sirve para dirigir la operación local. No se devuelve al cliente.
          const args = rawArgs ?? {};
          if (Object.entries(args).some(([key, value]) =>
            isPrivate(key) || (key !== 'cwd' && isPrivate(value)))) {
            throw new BridgeError(PRIVACY_MESSAGE);
          }
          const outcome = await handler(args);
          // La ejecución ya ocurrió: el contenido se retiene igual, pero con un aviso que no invita a reintentar.
          if (isPrivate(outcome)) throw new BridgeError(PRIVACY_WITHHELD_MESSAGE);
          const structuredContent =
            outcome && isPlainObject(outcome) ? outcome.structuredContent : undefined;
          const text =
            typeof outcome?.text === 'string'
              ? outcome.text
              : structuredContent !== undefined
                ? JSON.stringify(structuredContent, null, 2)
                : '';

          const result = {
            content: [
              { type: 'text', text },
              ...(Array.isArray(outcome?.images) ? outcome.images : []).map(({ data, mimeType }) => ({ type: 'image', data, mimeType })),
            ],
          };
          if (structuredContent !== undefined) {
            result.structuredContent = structuredContent;
          }
          if (outcome?.isError) {
            result.isError = true;
          }
          return { jsonrpc: '2.0', id, result };
        } catch (error) {
          const message = error instanceof BridgeError && !isPrivate(error.message)
            ? error.message : 'Falló la operación local del puente.';
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: message }],
              isError: true,
            },
          };
        } finally {
          activeCalls--;
        }
      }

      default:
        return jsonRpcError(id, -32601, 'Method not found');
    }
  }

  async function start(io = {}) {
    const input = io.input ?? process.stdin;
    const output = io.output ?? process.stdout;
    const err = io.err ?? process.stderr;
    const inFlight = new Set();
    const frame = Buffer.alloc(MAX_MESSAGE_BYTES);
    let used = 0;
    let discard = false;
    let drain = null;

    function send(payload) {
      if (payload && !output.write(JSON.stringify(payload) + '\n') && !drain) {
        drain = once(output, 'drain').finally(() => { drain = null; });
      }
      return drain;
    }
    async function dispatch() {
      const line = frame.toString('utf8', 0, used).trim();
      used = 0;
      if (!line) return;
      let msg;
      try { msg = JSON.parse(line); }
      catch { await send(jsonRpcError(null, -32700, 'Parse error')); return; }
      if (msg?.method !== 'tools/call' || !Object.hasOwn(msg, 'id')) {
        await send(await handleMessage(msg));
        return;
      }
      if (inFlight.size >= MAX_IN_FLIGHT) {
        await send(jsonRpcError(isValidJsonRpcId(msg.id) ? msg.id : null, -32002, 'Servidor ocupado. Reintenta después.'));
        return;
      }
      const pending = handleMessage(msg).then(send)
        .catch(() => { err.write('Error en el transporte MCP.\n'); })
        .finally(() => inFlight.delete(pending));
      inFlight.add(pending);
    }
    try {
      for await (const chunk of input) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        let pos = 0;
        while (pos < bytes.length) {
          const lf = bytes.indexOf(10, pos);
          const end = lf === -1 ? bytes.length : lf;
          if (!discard) {
            if (end - pos > MAX_MESSAGE_BYTES - used) {
              used = 0;
              discard = true;
              await send(jsonRpcError(null, -32001, 'Mensaje MCP demasiado grande.'));
            } else {
              bytes.copy(frame, used, pos, end);
              used += end - pos;
            }
          }
          if (lf === -1) break;
          if (!discard) await dispatch();
          discard = false;
          pos = end + 1;
          if (drain) await drain;
        }
      }
      if (!discard && used) await dispatch();
    } catch {
      err.write('Error en el transporte MCP.\n');
    } finally {
      await Promise.allSettled(inFlight);
    }
  }

  return {
    handleMessage,
    start,
  };
}
