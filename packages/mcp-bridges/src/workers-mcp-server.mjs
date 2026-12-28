import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertPlainCwd, BRIDGE_VERSION, BridgeError, containsPrivateData, MAX_MESSAGE_BYTES, PRIVACY_MESSAGE, PRIVACY_WITHHELD_MESSAGE, withCwdWriteLock } from './mcp-stdio.mjs';
import { projectServer, startBridge } from './bridge-policy.mjs';

// Puente hacia obreros compatibles con la API de OpenAI. La conexión, la llave y los modelos son del usuario.
export const SERVER_NAME = 'workers-local';
export const MAX_PROVIDER_BYTES = 2 * 1024 * 1024;
export const MAX_RESULT_BYTES = MAX_MESSAGE_BYTES;
export const MAX_INPUT_FILES = 8;
export const MAX_INPUT_FILE_BYTES = 256 * 1024;
export const MAX_INPUT_TOTAL_BYTES = 1024 * 1024;
export const MAX_BATCH_TASKS = 8;
export const MAX_BATCH_CONCURRENCY = 4;
const MAX_KEY_FILE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_SEC = 300;
const DEFAULT_MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 30_000;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const KEY_TEXT = /^[\x21-\x7E]{8,1024}$/;
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const SYSTEM_PROMPT = 'Eres un obrero supervisado. Responde solo con lo que se te pide, dentro del alcance indicado. No inventes dependencias ni API externas.';

export const WORKER_MODES = Object.freeze({
  code: Object.freeze({
    temperature: 0.1,
    systemPrompt: 'Eres un obrero de código supervisado. Genera únicamente el código o archivo completo solicitado, sin inventar dependencias, imports ni APIs que no existan en inputFiles o en Node.js estándar. Si se indica outputFile, responde solo con el contenido final del archivo sin explicaciones ni texto adicional.',
  }),
  test: Object.freeze({
    temperature: 0.1,
    systemPrompt: 'Eres un obrero de pruebas supervisado. Genera pruebas deterministas usando node:test y node:assert/strict, sin red externa ni secretos reales, respetando exactamente las firmas y contratos presentes en inputFiles.',
  }),
  refactor: Object.freeze({
    temperature: 0.1,
    systemPrompt: 'Eres un obrero de refactorización supervisado. Preserva todas las firmas públicas, contratos y comportamiento observable; aplica únicamente el refactor solicitado sin inventar símbolos ajenos a inputFiles.',
  }),
  'second-opinion': Object.freeze({
    temperature: 0.2,
    systemPrompt: 'Eres un revisor de segunda opinión no vinculante acotado exclusivamente a inputFiles. Prohibido reportar como P0/P1 o defecto confirmado cualquier símbolo, import, validación o archivo que no aparezca en inputFiles. Cita ruta literal y fragmento verificable, y divide tu respuesta en "Hallazgos verificados" y "No verificable sin contexto externo".',
  }),
  docs: Object.freeze({
    temperature: 0.2,
    systemPrompt: 'Eres un obrero de documentación técnica supervisado. Redacta documentación clara y precisa sustentada únicamente en los archivos de inputFiles, sin asumir comportamientos ni rutas no visibles.',
  }),
});

const notConfigured = () => new BridgeError('El puente workers-local no está configurado. Define ARCONTE_WORKER_BASE_URL y una llave del usuario en el entorno del cliente MCP.');
const invalidConfig = field => new BridgeError(`La configuración de workers-local es inválida (${field}). Revisa las variables ARCONTE_WORKER_*.`);

class WorkerFailure extends BridgeError {
  constructor(message, { retryable = false, status = null, retryAfterMs = null, fallbackToNextModel = false } = {}) {
    super(message);
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.fallbackToNextModel = fallbackToNextModel;
  }
}

function inside(root, candidate) {
  const rest = relative(root, candidate);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

function integerEnv(value, min, max, fallback, field) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw invalidConfig(field);
  return Number(value);
}

function parseBaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw invalidConfig('ARCONTE_WORKER_BASE_URL'); }
  const loopback = LOOPBACK.has(url.hostname.toLowerCase());
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || !url.hostname) throw invalidConfig('ARCONTE_WORKER_BASE_URL');
  return { base: url.origin + url.pathname.replace(/\/+$/, ''), origin: url.origin, host: url.host };
}

function parseProfiles(value) {
  if (value === undefined || value === '') return {};
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw invalidConfig('ARCONTE_WORKER_PROFILES'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length > 16) throw invalidConfig('ARCONTE_WORKER_PROFILES');
  const profiles = {};
  for (const [name, chain] of Object.entries(parsed)) {
    if (!PROFILE_NAME.test(name) || !Array.isArray(chain) || !chain.length || chain.length > 8 ||
        chain.some(model => typeof model !== 'string' || !MODEL_ID.test(model)) || new Set(chain).size !== chain.length) {
      throw invalidConfig('ARCONTE_WORKER_PROFILES');
    }
    profiles[name] = Object.freeze([...chain]);
  }
  return Object.freeze(profiles);
}

// La llave se lee en cada llamada. Ningún mensaje incluye su valor ni la ruta del archivo.
function readKeyFile(path, projectRoot) {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    /^[/\\]{2}|^[/\\](?:\?\?|device)(?:[/\\]|$)/i.test(path.trim()) ||
    path.includes('\0') ||
    /[\r\n]/.test(path)
  ) {
    throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE');
  }
  const file = resolve(path.trim());
  try {
    assertPlainCwd(dirname(file));
  } catch {
    throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE');
  }
  let real;
  try { real = realpathSync.native(file); } catch { throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE'); }
  if (inside(projectRoot, file) || inside(projectRoot, real)) throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE');
  const stat = lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > BigInt(MAX_KEY_FILE_BYTES)) {
    throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE');
  }
  let text;
  let fd;
  try {
    fd = openSync(file, 'r');
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > BigInt(MAX_KEY_FILE_BYTES)) {
      throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE');
    }
    text = readFileSync(fd, 'utf8');
  } catch {
    throw invalidConfig('ARCONTE_WORKER_API_KEY_FILE');
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ya cerrado */ }
    }
  }
  return text.split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? '';
}

/** Lee la configuración del entorno. Lanza BridgeError sin rutas ni llaves cuando falta o es inválida. */
export function readWorkerConfig(env, projectRoot) {
  const rawUrl = env.ARCONTE_WORKER_BASE_URL;
  const rawKey = env.ARCONTE_WORKER_API_KEY;
  const keyFile = env.ARCONTE_WORKER_API_KEY_FILE;
  if (!rawUrl || (!rawKey && !keyFile)) throw notConfigured();
  if (rawKey && keyFile) throw invalidConfig('define solo ARCONTE_WORKER_API_KEY o ARCONTE_WORKER_API_KEY_FILE');
  const target = parseBaseUrl(rawUrl);
  const profiles = parseProfiles(env.ARCONTE_WORKER_PROFILES);
  const timeoutSec = integerEnv(env.ARCONTE_WORKER_TIMEOUT_SEC, 5, 600, DEFAULT_TIMEOUT_SEC, 'ARCONTE_WORKER_TIMEOUT_SEC');
  const maxRetries = integerEnv(env.ARCONTE_WORKER_MAX_RETRIES, 0, 5, DEFAULT_MAX_RETRIES, 'ARCONTE_WORKER_MAX_RETRIES');
  const keySource = rawKey ? 'env' : 'file';
  const key = rawKey ? rawKey.trim() : readKeyFile(keyFile, projectRoot);
  if (!KEY_TEXT.test(key)) throw invalidConfig(keySource === 'env' ? 'ARCONTE_WORKER_API_KEY' : 'ARCONTE_WORKER_API_KEY_FILE');
  return { ...target, key, keySource, profiles, timeoutMs: timeoutSec * 1000, maxRetries };
}

/** Elimina bloques `<think>...</think>` y cualquier bloque `<think>` abierto sin cierre por truncamiento. */
/** Ventana mínima de la llave que se busca suelta: atrapa la llave recortada o partida. */
const KEY_REFLECTION_WINDOW = 16;

/**
 * `true` si la respuesta del proveedor repite la llave: literal, con escapes JSON, codificada en
 * URL, en base64 o recortada. Misma lógica que `assertResponseDoesNotReflectKey` del núcleo
 * (packages/core/src/api-worker-client.ts); el puente no puede importarla porque se instala solo.
 */
export function responseReflectsKey(text, key) {
  if (typeof key !== 'string' || key.length === 0) return false;
  if (text.includes(key)) return true;
  if (key.length < 8) return false;
  const haystacks = [text];
  // Los escapes JSON (\uXXXX) se deshacen al interpretar: se revisa también el JSON ya interpretado.
  try { haystacks.push(JSON.stringify(JSON.parse(text))); } catch { /* no es JSON: basta el texto crudo */ }
  const variants = [
    encodeURIComponent(key),
    Buffer.from(key, 'utf8').toString('base64'),
    Buffer.from(key, 'utf8').toString('base64url'),
  ];
  for (let start = 0; start + KEY_REFLECTION_WINDOW <= key.length; start += 8) {
    variants.push(key.slice(start, start + KEY_REFLECTION_WINDOW));
  }
  if (key.length > KEY_REFLECTION_WINDOW) variants.push(key.slice(-KEY_REFLECTION_WINDOW));
  return haystacks.some(haystack => variants.some(candidate => candidate && haystack.includes(candidate)));
}

export function stripReasoningBlocks(text) {
  let cleaned = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trimStart();
  if (/^<think\b[^>]*>/i.test(cleaned)) return '';
  const openIdx = cleaned.search(/<think\b[^>]*>/i);
  if (openIdx >= 0) cleaned = cleaned.slice(0, openIdx).trimEnd();
  return cleaned.trimStart();
}

/** Quita una sola valla de código exterior. */
export function stripOuterFence(text) {
  const match = /^```[^\n`]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text.trim());
  // Con varios bloques no hay una valla exterior única y el texto se conserva.
  return match && !/^```/m.test(match[1]) ? match[1] : text;
}

const MARKDOWN_TARGET = /\.(?:md|mdx|markdown)$/i;
const MAX_WRAPPER_LINES = 2;
const MAX_WRAPPER_CHARS = 240;

// Un saludo o cierre de cortesía ocupa una o dos líneas breves; más texto ya es contenido del documento.
function isShortWrapperText(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.length <= MAX_WRAPPER_LINES && lines.join(' ').length <= MAX_WRAPPER_CHARS;
}

/**
 * Limpia bloques `<think>` y extrae el contenido limpio para `outputFile` sin adivinar ante varios bloques.
 * `targetName` es el nombre del archivo de destino: en Markdown una valla es contenido legítimo del documento.
 */
export function extractDraftForFile(text, targetName = '') {
  const noThink = stripReasoningBlocks(text);
  const trimmed = noThink.trim();
  if (MARKDOWN_TARGET.test(String(targetName ?? '').trim())) {
    // Un documento Markdown con un ejemplo de código conserva toda su prosa. Solo se retira el envoltorio
    // inequívoco: la respuesta entera es una valla etiquetada como Markdown y sin vallas dentro.
    const wrapper = /^```(?:markdown|mdx|md)[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(trimmed);
    return wrapper && !/^```/m.test(wrapper[1]) ? wrapper[1] : noThink;
  }
  const stripped = stripOuterFence(noThink);
  if (stripped !== noThink) return stripped;
  const fencePattern = /```[^\n`]*\r?\n([\s\S]*?)\r?\n?```/g;
  const matches = [...trimmed.matchAll(fencePattern)];
  if (matches.length === 1) {
    const match = matches[0];
    const before = trimmed.slice(0, match.index);
    const after = trimmed.slice(match.index + match[0].length);
    // Solo se desenvuelve cuando la valla es prácticamente toda la respuesta: fuera de ella queda, como mucho,
    // una presentación y un cierre de una o dos líneas. Con más prosa se escribe la respuesta completa.
    if (match[1].trim().length > 0 && isShortWrapperText(before) && isShortWrapperText(after)) return match[1];
  }
  return noThink;
}

function countLines(text) {
  if (!text) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

// Ruta relativa al cwd autorizado: componentes simples, sin unidad, UNC, `..` ni nombres reservados de Windows.
function relativeParts(value, field) {
  const bad = () => new BridgeError(`${field} debe ser una ruta relativa simple dentro del cwd autorizado.`);
  if (typeof value !== 'string' || !value || value.length > 512 || value.includes('\0') || /[\r\n]/.test(value) ||
      isAbsolute(value) || /^[/\\]/.test(value) || /^[a-z]:/i.test(value)) throw bad();
  const parts = value.split(/[/\\]/);
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[:*?"<>|]/.test(part) ||
        (process.platform === 'win32' && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) throw bad();
  }
  return parts;
}

const SENSITIVE_PROJECT_SEGMENTS = new Set([
  '.git', '.claude', '.codex', '.gemini', '.ssh', '.aws', '.gnupg', '.vscode', '.arconte',
  '.azure', '.docker', '.kube', '.terraform',
]);
const SENSITIVE_PROJECT_FILES = new Set([
  '.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials', 'id_rsa', 'id_ed25519',
  'application_default_credentials.json', 'credentials.json', 'secrets.json',
]);

function isSensitiveSegment(segment) {
  const normalized = segment.trim().toLowerCase();
  if (!normalized) return false;
  return (
    SENSITIVE_PROJECT_SEGMENTS.has(normalized) ||
    // Toda la familia: .env, .env.local, .envrc, .env-production, .env_local, .env~…
    normalized.startsWith('.env') ||
    SENSITIVE_PROJECT_FILES.has(normalized) ||
    /\.(?:pem|key|p12|pfx|jks|tfstate(?:\.backup)?)$/.test(normalized)
  );
}

export function isSensitiveProjectPath(relativePath) {
  if (typeof relativePath !== 'string') return false;
  return relativePath
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .some(segment => isSensitiveSegment(segment));
}

function resolveCanonicalPath(targetPath) {
  let current = resolve(targetPath);
  const missing = [];
  for (;;) {
    let stat;
    try {
      stat = lstatSync(current, { throwIfNoEntry: false });
    } catch {
      throw new BridgeError('La ruta del proyecto no es accesible.');
    }
    if (stat) break;
    const parent = dirname(current);
    if (current === parent) {
      throw new BridgeError('La ruta del proyecto no es accesible.');
    }
    missing.push(basename(current));
    current = parent;
  }
  let ancestor;
  try {
    ancestor = realpathSync.native(current);
  } catch {
    throw new BridgeError('La ruta del proyecto no es accesible.');
  }
  if (missing.length && !lstatSync(ancestor).isDirectory()) {
    throw new BridgeError('La ruta del proyecto requiere un directorio real.');
  }
  return join(ancestor, ...missing.reverse());
}

function assertSafeProjectPath(policy, targetPath, field) {
  let canonicalRoot;
  try {
    canonicalRoot = realpathSync.native(policy.root);
  } catch {
    throw new BridgeError('La raíz del proyecto no es accesible.');
  }
  const canonicalTarget = resolveCanonicalPath(targetPath);
  if (!inside(canonicalRoot, canonicalTarget)) {
    throw new BridgeError(`${field} queda fuera del proyecto autorizado.`);
  }
  const canonicalRel = relative(canonicalRoot, canonicalTarget);
  if (!canonicalRel || isSensitiveProjectPath(canonicalRel)) {
    throw new BridgeError(`${field} apunta a una ruta sensible protegida.`);
  }
}

function locate(policy, cwd, value, field) {
  const parts = relativeParts(value, field);
  const label = parts.join('/');
  if (isSensitiveProjectPath(label)) {
    throw new BridgeError(`${field} apunta a una ruta sensible protegida.`);
  }
  let directory;
  try { directory = policy.authorize(join(cwd, ...parts.slice(0, -1))); }
  catch (error) {
    if (error instanceof BridgeError) throw error;
    throw new BridgeError(`La carpeta de ${field} no existe o no es accesible.`);
  }
  assertSafeProjectPath(policy, join(directory, parts[parts.length - 1]), field);
  return { directory, name: parts[parts.length - 1], label };
}

function regularFile(stat) {
  return Boolean(stat && stat.isFile() && !stat.isSymbolicLink() && Number(stat.nlink) === 1);
}

function readInputFile(policy, cwd, value) {
  const { directory, name, label } = locate(policy, cwd, value, 'inputFiles');
  const path = join(directory, name);
  assertSafeProjectPath(policy, path, 'inputFiles');
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!regularFile(stat)) throw new BridgeError('Cada archivo de inputFiles debe ser un archivo regular, sin enlaces.');
  if (stat.size > BigInt(MAX_INPUT_FILE_BYTES)) throw new BridgeError(`Cada archivo de inputFiles admite hasta ${MAX_INPUT_FILE_BYTES} bytes.`);
  const fd = openSync(path, 'r');
  let bytes;
  try {
    // El descriptor debe corresponder al mismo archivo que se validó.
    const opened = fstatSync(fd, { bigint: true });
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || !opened.isFile() || opened.nlink !== 1n ||
        opened.size > BigInt(MAX_INPUT_FILE_BYTES)) throw new BridgeError('Un archivo de inputFiles cambió durante la lectura.');
    bytes = readFileSync(fd);
  } finally { closeSync(fd); }
  if (bytes.length > MAX_INPUT_FILE_BYTES) throw new BridgeError(`Cada archivo de inputFiles admite hasta ${MAX_INPUT_FILE_BYTES} bytes.`);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new BridgeError('Los archivos de inputFiles deben ser texto UTF-8.'); }
  // createMcpStdioServer no ve este contenido. El filtro se aplica aquí y falla cerrado.
  if (containsPrivateData(text)) throw new BridgeError(PRIVACY_MESSAGE);
  return { label, text, bytes: bytes.length };
}

function existingTarget(directory, name) {
  const stat = lstatSync(join(directory, name), { throwIfNoEntry: false });
  if (stat && !regularFile(stat)) throw new BridgeError('outputFile solo puede reemplazar un archivo regular, sin enlaces.');
}

function writeOutput(policy, target, content) {
  return withCwdWriteLock(policy.root, SERVER_NAME, async () => {
    const directory = policy.authorize(target.directory);
    if (directory !== target.directory) throw new BridgeError('La carpeta de outputFile cambió antes de escribir.');
    const targetPath = join(directory, target.name);
    assertSafeProjectPath(policy, targetPath, 'outputFile');
    existingTarget(directory, target.name);
    const temporary = join(directory, `.${target.name}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' });
      assertSafeProjectPath(policy, targetPath, 'outputFile');
      existingTarget(directory, target.name);
      renameSync(temporary, targetPath);
    } catch (error) {
      try { unlinkSync(temporary); } catch { /* el temporal ya no existe */ }
      if (error instanceof BridgeError) throw error;
      throw new BridgeError('No se pudo escribir outputFile.');
    }
  }, policy.lockDirectory());
}

function asOptionalString(value, field, max = 200_000) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BridgeError(`${field} debe ser texto no vacío.`);
  return value;
}

const taskProperties = {
  prompt: { type: 'string', minLength: 1, description: 'Encargo para el obrero.' },
  instructions: { type: 'string', description: 'Instrucciones de sistema opcionales.' },
  mode: { type: 'string', enum: Object.keys(WORKER_MODES), description: 'Preset de instrucciones y temperatura conservadora para el tipo de tarea.' },
  model: { type: 'string', description: 'Modelo explícito. Excluye profile.' },
  profile: { type: 'string', description: 'Perfil de ARCONTE_WORKER_PROFILES con su cadena de respaldo. Excluye model.' },
  inputFiles: { type: 'array', items: { type: 'string' }, maxItems: MAX_INPUT_FILES, description: 'Rutas relativas al cwd que se envían como contexto.' },
  outputFile: { type: 'string', description: 'Ruta relativa al cwd donde se escribe el borrador. Requiere --access read-write.' },
  maxTokens: { type: 'integer', minimum: 1, maximum: 65536 },
  temperature: { type: 'number', minimum: 0, maximum: 2 },
};

/** Crea el servidor de proyecto. `fetch`, `sleep` y `retryBaseMs` solo se sustituyen en pruebas. */
export function createWorkersMcpServer(options = {}) {
  const { policy } = options;
  if (!policy) throw new BridgeError('El servidor de obreros requiere una política de proyecto.');
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? (ms => new Promise(done => setTimeout(done, ms)));
  const retryBaseMs = options.retryBaseMs ?? 1000;

  function config() {
    return readWorkerConfig(env, policy.root);
  }

  // Las tareas de un mismo lote escriben de una en una. El cerrojo común rechaza, no espera.
  let writes = Promise.resolve();
  function serialWrite(target, content) {
    const next = writes.then(() => writeOutput(policy, target, content));
    writes = next.catch(() => {});
    return next;
  }

  async function readCapped(response) {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_PROVIDER_BYTES) {
      try { await response.body?.cancel(); } catch { /* sin cuerpo pendiente */ }
      throw new WorkerFailure('La respuesta del proveedor supera 2 MiB.');
    }
    const reader = response.body?.getReader();
    if (!reader) return '';
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_PROVIDER_BYTES) {
        try { await reader.cancel(); } catch { /* cierre de mejor esfuerzo */ }
        throw new WorkerFailure('La respuesta del proveedor supera 2 MiB.');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  function retryAfter(header) {
    if (!header) return null;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(MAX_RETRY_WAIT_MS, Math.round(seconds * 1000));
    const date = Date.parse(header);
    return Number.isFinite(date) ? Math.max(0, Math.min(MAX_RETRY_WAIT_MS, date - Date.now())) : null;
  }

  function statusFailure(status, header) {
    if (RETRYABLE.has(status)) return new WorkerFailure(`El proveedor respondió HTTP ${status}.`, { retryable: true, status, retryAfterMs: retryAfter(header) });
    if (status === 401 || status === 403) return new WorkerFailure(`El proveedor rechazó la llave (HTTP ${status}).`, { status });
    if (status === 404) return new WorkerFailure('El proveedor no encontró el modelo o la ruta (HTTP 404).', { status });
    return new WorkerFailure(`El proveedor respondió HTTP ${status}.`, { status });
  }

  // Una sola petición con reintentos. Solo se contacta la ruta fija bajo la URL configurada.
  async function request(cfg, method, path, body) {
    const url = cfg.base + path;
    if (new URL(url).origin !== cfg.origin) throw invalidConfig('ARCONTE_WORKER_BASE_URL');
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
      let failure;
      try {
        const response = await fetchImpl(url, {
          method, redirect: 'manual', signal: controller.signal,
          headers: { Authorization: 'Bearer ' + cfg.key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
          try { await response.body?.cancel(); } catch { /* sin cuerpo pendiente */ }
          throw new WorkerFailure('El proveedor respondió con una redirección. El puente solo habla con el host configurado.');
        }
        const text = await readCapped(response);
        if (response.ok) {
          // La llave no puede volver al cliente aunque el proveedor la repita.
          if (responseReflectsKey(text, cfg.key)) throw new WorkerFailure('La respuesta del proveedor contenía la llave y se descartó.');
          try { return { data: JSON.parse(text), retries: attempt }; }
          catch { throw new WorkerFailure('La respuesta del proveedor no es JSON válido.'); }
        }
        throw statusFailure(response.status, response.headers.get('retry-after'));
      } catch (error) {
        if (error instanceof WorkerFailure) {
          if (!error.retryable) throw error;
          failure = error;
        } else if (controller.signal.aborted) {
          failure = new WorkerFailure(`El proveedor no respondió en ${Math.round(cfg.timeoutMs / 1000)} s.`, { retryable: true });
        } else {
          throw new WorkerFailure('No se pudo conectar con el proveedor.');
        }
      } finally {
        clearTimeout(timer);
      }
      if (attempt >= cfg.maxRetries) throw failure;
      await sleep(failure.retryAfterMs ?? Math.min(MAX_RETRY_WAIT_MS, retryBaseMs * 2 ** attempt));
    }
  }

  // Valida el encargo y lee sus archivos. Ningún paso de aquí usa la red.
  function prepare(raw, cwd, label = '') {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BridgeError(`${label}Cada tarea debe ser un objeto.`);
    if (Object.keys(raw).some(key => !Object.hasOwn(taskProperties, key))) throw new BridgeError(`${label}Argumento no admitido por esta herramienta.`);
    if (raw.outputFile !== undefined && policy.access !== 'read-write') throw new BridgeError('Esta instancia solo permite lectura.');
    const prompt = asOptionalString(raw.prompt, 'prompt');
    if (!prompt) throw new BridgeError(`${label}prompt es obligatorio.`);
    const instructions = asOptionalString(raw.instructions, 'instructions', 50_000);
    if (raw.mode !== undefined && (typeof raw.mode !== 'string' || !Object.hasOwn(WORKER_MODES, raw.mode))) {
      throw new BridgeError(`${label}mode debe ser uno de: ${Object.keys(WORKER_MODES).join(', ')}.`);
    }
    if (raw.model !== undefined && raw.profile !== undefined) throw new BridgeError(`${label}Usa model o profile, no ambos.`);
    if (raw.model === undefined && raw.profile === undefined) throw new BridgeError(`${label}Indica model o profile. El puente no tiene modelos predeterminados.`);
    if (raw.model !== undefined && (typeof raw.model !== 'string' || !MODEL_ID.test(raw.model))) throw new BridgeError(`${label}model no es un identificador válido.`);
    if (raw.profile !== undefined && typeof raw.profile !== 'string') throw new BridgeError(`${label}profile debe ser texto.`);
    if (raw.maxTokens !== undefined && (!Number.isInteger(raw.maxTokens) || raw.maxTokens < 1 || raw.maxTokens > 65536)) throw new BridgeError(`${label}maxTokens debe ser un entero entre 1 y 65536.`);
    if (raw.temperature !== undefined && (typeof raw.temperature !== 'number' || !Number.isFinite(raw.temperature) || raw.temperature < 0 || raw.temperature > 2)) throw new BridgeError(`${label}temperature debe estar entre 0 y 2.`);
    if (raw.inputFiles !== undefined && (!Array.isArray(raw.inputFiles) || raw.inputFiles.length > MAX_INPUT_FILES)) throw new BridgeError(`${label}inputFiles admite hasta ${MAX_INPUT_FILES} rutas.`);
    const output = raw.outputFile === undefined ? null : locate(policy, cwd, raw.outputFile, 'outputFile');
    if (output) existingTarget(output.directory, output.name);
    const files = [];
    let total = 0;
    for (const value of raw.inputFiles ?? []) {
      const file = readInputFile(policy, cwd, value);
      total += file.bytes;
      if (total > MAX_INPUT_TOTAL_BYTES) throw new BridgeError(`inputFiles admite hasta ${MAX_INPUT_TOTAL_BYTES} bytes en total.`);
      files.push(file);
    }
    const context = files.map(file => `### Archivo: ${file.label}\n\`\`\`\n${file.text}\n\`\`\``).join('\n\n');
    return {
      prompt: context ? `${prompt}\n\n--- Archivos de contexto ---\n${context}` : prompt,
      instructions, mode: raw.mode, model: raw.model, profile: raw.profile, output, maxTokens: raw.maxTokens, temperature: raw.temperature,
    };
  }

  function chainFor(cfg, task) {
    if (task.model) return [task.model];
    const chain = Object.hasOwn(cfg.profiles, task.profile) ? cfg.profiles[task.profile] : null;
    if (!chain) throw new BridgeError('El perfil no existe en ARCONTE_WORKER_PROFILES.');
    return chain;
  }

  async function complete(cfg, task) {
    const chain = chainFor(cfg, task);
    const modeSpec = task.mode ? WORKER_MODES[task.mode] : null;
    const systemContent = modeSpec && task.instructions
      ? `${modeSpec.systemPrompt}\n\n${task.instructions}`
      : task.instructions ?? modeSpec?.systemPrompt ?? SYSTEM_PROMPT;
    const temperature = task.temperature !== undefined
      ? task.temperature
      : modeSpec
        ? modeSpec.temperature
        : task.output
          ? 0.15
          : undefined;
    const attempted = [];
    let retries = 0;
    let last;
    for (const model of chain) {
      attempted.push(model);
      try {
        const { data, retries: used } = await request(cfg, 'POST', '/chat/completions', {
          model, stream: false,
          messages: [{ role: 'system', content: systemContent }, { role: 'user', content: task.prompt }],
          ...(task.maxTokens !== undefined ? { max_tokens: task.maxTokens } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
        });
        retries += used;
        const choice = data?.choices?.[0];
        const rawContent = choice?.message?.content;
        const reasoning = choice?.message?.reasoning_content;
        if (typeof rawContent !== 'string' || !rawContent.trim()) {
          if (typeof reasoning === 'string' && reasoning.trim()) {
            throw new WorkerFailure(`El modelo ${model} agotó los tokens en razonamiento interno sin emitir respuesta final.`, { fallbackToNextModel: true });
          }
          throw new WorkerFailure(`El modelo ${model} devolvió una respuesta vacía.`, { fallbackToNextModel: true });
        }
        const content = stripReasoningBlocks(rawContent);
        if (!content.trim()) {
          throw new WorkerFailure(`El modelo ${model} solo emitió razonamiento o texto vacío sin respuesta final.`, { fallbackToNextModel: true });
        }
        const usage = data?.usage && typeof data.usage === 'object' ? {
          promptTokens: Number.isInteger(data.usage.prompt_tokens) ? data.usage.prompt_tokens : null,
          completionTokens: Number.isInteger(data.usage.completion_tokens) ? data.usage.completion_tokens : null,
        } : null;
        const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason.slice(0, 40) : null;
        return { content, model, attempted, retries, usage, finishReason, truncated: finishReason === 'length' };
      } catch (error) {
        last = error;
        retries += error instanceof WorkerFailure && error.retryable ? cfg.maxRetries : 0;
        const next = error instanceof WorkerFailure && (error.retryable || error.status === 404 || error.fallbackToNextModel);
        if (!next) throw error;
      }
    }
    throw new WorkerFailure(`${last.message} Se probaron ${attempted.length} modelos de la cadena.`);
  }

  async function run(cfg, task) {
    const result = await complete(cfg, task);
    const meta = {
      ok: true, origin: 'obrero', model: result.model, fallbackUsed: result.attempted.length > 1,
      attemptedModels: result.attempted, retries: result.retries, finishReason: result.finishReason,
      truncated: result.truncated, usage: result.usage,
    };
    if (task.output) {
      if (result.truncated) {
        throw new WorkerFailure('El borrador se truncó al alcanzar max_tokens (finish_reason=length). No se escribió outputFile para no corromper el archivo; aumenta maxTokens o divide la tarea.');
      }
      const content = extractDraftForFile(result.content, task.output.name);
      if (!content.trim()) {
        throw new WorkerFailure('El borrador quedó vacío tras limpiar vallas o razonamiento; no se escribió outputFile.');
      }
      if (task.output.name.toLowerCase().endsWith('.json')) {
        try { JSON.parse(content); }
        catch { throw new WorkerFailure('El borrador para un archivo .json no es JSON válido; no se escribió outputFile.'); }
      }
      await serialWrite(task.output, content);
      return { ...meta, written: true, bytes: Buffer.byteLength(content, 'utf8'), lines: countLines(content) };
    }
    return { ...meta, written: false, content: result.content };
  }

  const tooLarge = () => new BridgeError(`El borrador supera ${MAX_RESULT_BYTES} bytes. Usa outputFile para recibir solo un recibo.`);

  const tools = [
    {
      name: 'worker_status',
      description: 'Informa si la conexión del obrero está configurada, sin llamar al proveedor ni revelar la llave.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: async () => {
        const base = { ok: true, server: SERVER_NAME, version: BRIDGE_VERSION, access: policy.access,
          limits: { inputFiles: MAX_INPUT_FILES, inputFileBytes: MAX_INPUT_FILE_BYTES, inputTotalBytes: MAX_INPUT_TOTAL_BYTES,
            providerBytes: MAX_PROVIDER_BYTES, resultBytes: MAX_RESULT_BYTES, batchTasks: MAX_BATCH_TASKS, batchConcurrency: MAX_BATCH_CONCURRENCY } };
        let structured;
        try {
          const cfg = config();
          structured = { ...base, configured: true, host: cfg.host, keySource: cfg.keySource, profiles: cfg.profiles,
            timeoutSec: cfg.timeoutMs / 1000, maxRetries: cfg.maxRetries };
        } catch (error) {
          structured = { ...base, configured: false, problem: error instanceof BridgeError ? error.message : 'Configuración no disponible.' };
        }
        return { text: JSON.stringify(structured, null, 2), structuredContent: structured };
      },
    },
    {
      name: 'worker_models',
      description: 'Lista los modelos que ofrece la conexión configurada (GET /models).',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', maxLength: 128 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
        additionalProperties: false,
      },
      handler: async args => {
        if (args.query !== undefined && (typeof args.query !== 'string' || args.query.length > 128)) throw new BridgeError('query debe ser texto breve.');
        if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200)) throw new BridgeError('limit debe ser un entero entre 1 y 200.');
        const cfg = config();
        const { data } = await request(cfg, 'GET', '/models');
        const query = (args.query ?? '').trim().toLowerCase();
        const ids = (Array.isArray(data?.data) ? data.data : [])
          .map(item => item?.id).filter(id => typeof id === 'string' && MODEL_ID.test(id))
          .filter(id => !query || id.toLowerCase().includes(query)).sort((a, b) => a.localeCompare(b));
        const structured = { ok: true, total: ids.length, models: ids.slice(0, args.limit ?? 50) };
        return { text: structured.models.join('\n') || 'El proveedor no devolvió modelos.', structuredContent: structured };
      },
    },
    {
      name: 'worker_ask',
      description: 'Envía un encargo a un obrero. Con outputFile escribe el borrador en el proyecto y devuelve solo un recibo.',
      inputSchema: {
        type: 'object',
        properties: { cwd: { type: 'string', description: 'Subcarpeta real del proyecto autorizado.' }, ...taskProperties },
        required: ['prompt'],
        additionalProperties: false,
      },
      handler: async args => {
        const { cwd, ...raw } = args;
        const task = prepare(raw, cwd);
        const cfg = config();
        const result = await run(cfg, task);
        if (!result.written) {
          const { content, ...meta } = result;
          if (Buffer.byteLength(content, 'utf8') > MAX_RESULT_BYTES) throw tooLarge();
          return { text: content, structuredContent: meta };
        }
        return { text: `Borrador escrito: ${result.bytes} bytes, ${result.lines} líneas, modelo ${result.model}.`, structuredContent: result };
      },
    },
    {
      name: 'worker_batch',
      description: `Ejecuta hasta ${MAX_BATCH_TASKS} encargos con concurrencia acotada (máximo ${MAX_BATCH_CONCURRENCY}).`,
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Subcarpeta real del proyecto autorizado, común a todas las tareas.' },
          tasks: { type: 'array', minItems: 1, maxItems: MAX_BATCH_TASKS, items: { type: 'object', properties: taskProperties, required: ['prompt'], additionalProperties: false } },
          concurrency: { type: 'integer', minimum: 1, maximum: MAX_BATCH_CONCURRENCY, default: 2 },
        },
        required: ['tasks'],
        additionalProperties: false,
      },
      handler: async args => {
        if (!Array.isArray(args.tasks) || !args.tasks.length || args.tasks.length > MAX_BATCH_TASKS) {
          throw new BridgeError(`tasks debe tener entre 1 y ${MAX_BATCH_TASKS} encargos.`);
        }
        const concurrency = args.concurrency ?? 2;
        if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_BATCH_CONCURRENCY) {
          throw new BridgeError(`concurrency debe ser un entero entre 1 y ${MAX_BATCH_CONCURRENCY}.`);
        }
        // Todas las tareas se validan y leen antes de la primera llamada de red.
        if (args.tasks.some(task => task && typeof task === 'object' && task.outputFile !== undefined) && policy.access !== 'read-write') {
          throw new BridgeError('Esta instancia solo permite lectura.');
        }
        const tasks = args.tasks.map((task, index) => prepare(task, args.cwd, `Tarea ${index + 1}: `));
        const targets = tasks.filter(task => task.output).map(task => join(task.output.directory, task.output.name).toLowerCase());
        if (new Set(targets).size !== targets.length) throw new BridgeError('Dos tareas no pueden escribir el mismo outputFile.');
        const cfg = config();
        for (const task of tasks) chainFor(cfg, task);
        const results = new Array(tasks.length);
        let cursor = 0;
        async function lane() {
          while (cursor < tasks.length) {
            const index = cursor++;
            try { results[index] = { index, ...(await run(cfg, tasks[index])) }; }
            catch (error) {
              results[index] = { index, ok: false, error: error instanceof BridgeError ? error.message : 'Falló la tarea del obrero.' };
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, lane));
        // Se filtra cada resultado por separado: si una respuesta trae datos privados se retiene solo esa,
        // y los recibos de lo que ya se escribió siguen llegando al cliente para que no repita escrituras.
        for (const [index, result] of results.entries()) {
          if (containsPrivateData(result)) {
            results[index] = { index, ok: false, withheld: true, error: PRIVACY_WITHHELD_MESSAGE };
          }
        }
        let budget = MAX_RESULT_BYTES;
        for (const result of results) {
          if (!result.content) continue;
          const size = Buffer.byteLength(result.content, 'utf8');
          if (size > budget) {
            delete result.content;
            Object.assign(result, { ok: false, error: tooLarge().message });
          } else budget -= size;
        }
        const succeeded = results.filter(result => result.ok).length;
        const structured = { ok: succeeded > 0, total: results.length, succeeded, failed: results.length - succeeded, results };
        return { text: JSON.stringify(structured, null, 2), structuredContent: structured, ...(succeeded ? {} : { isError: true }) };
      },
    },
  ];

  return projectServer(policy, {
    name: SERVER_NAME,
    instructions: 'Servidor MCP local para obreros compatibles con la API de OpenAI. La conexión, la llave y los modelos los define el usuario por variables de entorno. La salida del obrero es una propuesta: revísala antes de integrarla. Usa outputFile para borradores y recibe solo un recibo.',
    tools,
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    (process.platform === 'win32' &&
      import.meta.url.toLowerCase() === pathToFileURL(resolve(process.argv[1])).href.toLowerCase()));

if (isEntrypoint) {
  await startBridge(SERVER_NAME, createWorkersMcpServer);
}
