import { spawn } from 'node:child_process';
import { closeSync, fstatSync, lstatSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  appendBoundedOutput,
  assertNativeExecutable,
  assertPlainCwd,
  connectionServer,
  resolveExecutable,
  BridgeError,
  buildCliEnv,
  containsPrivateData,
  terminateProcessTree,
  withCwdWriteLock,
} from './mcp-stdio.mjs';
import { assertWritableCwdOutsideGit, projectServer, startBridge } from './bridge-policy.mjs';

const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_TIMEOUT_SEC = 240;
const MAX_TIMEOUT_SEC = 600;
const STATUS_TIMEOUT_MS = 15_000;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const READ_ONLY_ALLOWED_TOOLS = 'Read,Grep,Glob';
const READ_ONLY_DISALLOWED_TOOLS = 'Edit,Write,NotebookEdit';
// Claude aplica Edit(path) a todas sus herramientas de escritura, incluido Write.
const EDIT_DISALLOWED_TOOLS = ['.git', '.claude', '.github', '.husky']
  .flatMap(path => [`Edit(//**/${path})`, `Edit(//**/${path}/**)`])
  .join(',');
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_MODES = new Set(['read-only', 'plan', 'edit']);
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// Identificadores vigentes de la familia Claude 5 y los alias que resuelve el propio CLI.
// Al publicarse un modelo nuevo hay que añadirlo aquí: un valor fuera de la lista se rechaza.
const VALID_MODELS = new Set([
  'claude-fable-5-2',
  'claude-opus-5-5',
  'claude-opus-5-6',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'fable',
  'opus',
  'sonnet',
  'haiku',
]);

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function assertModel(value) {
  if (typeof value !== 'string' || !VALID_MODELS.has(value)) {
    throw new BridgeError('model inválido; debe pertenecer a la lista de modelos permitidos.');
  }
  return value;
}

function assertSessionId(value) {
  if (typeof value !== 'string' || !SESSION_ID.test(value)) {
    throw new BridgeError('sessionId debe ser un UUID válido.');
  }
  return value;
}

// Todos los modos, también edit, ignoran los ajustes y los servidores MCP del proyecto: un repositorio
// ajeno podría declarar hooks, un apiKeyHelper, variables de entorno (por ejemplo otro proveedor) o
// servidores MCP que se ejecutarían con los permisos del usuario. Solo se cargan los ajustes del usuario,
// y la única configuración MCP es una vacía y explícita. --mcp-config admite varios valores: con «=»
// toma exactamente uno y no se traga el subcomando que venga detrás (por ejemplo `auth status`).
// Los plugins y hooks del usuario siguen activos a propósito: son configuración suya (incluye sus
// propias protecciones), no del repositorio, y --bare exigiría una llave de API en lugar de claude.ai.
const EMPTY_MCP_CONFIG = '{"mcpServers":{}}';
function isolatedSettingsArgs() {
  return ['--setting-sources', 'user', '--strict-mcp-config', `--mcp-config=${EMPTY_MCP_CONFIG}`];
}

// Con --setting-sources user el CLI deja de leer los CLAUDE.md del proyecto (verificado con el CLI real).
// Se pasan por archivo con --append-system-prompt-file, de la raíz autorizada al cwd. No se sube por encima
// de esa raíz: lo que hay más arriba no es parte del proyecto delegado y acabaría en el prompt del proveedor.
// Solo texto de archivos regulares, con topes de tamaño.
const INSTRUCTION_FILES = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];
const MAX_INSTRUCTION_FILE_BYTES = 128 * 1024;
const MAX_INSTRUCTION_TOTAL_BYTES = 256 * 1024;

function readPlainInstructionFile(path, limit) {
  let entry;
  try { entry = lstatSync(path, { throwIfNoEntry: false }); } catch { return { status: 'unreadable' }; }
  if (!entry) return { status: 'missing' };
  if (entry.isSymbolicLink() || !entry.isFile() || entry.nlink !== 1) return { status: 'not-plain' };
  let fd;
  try {
    fd = openSync(path, 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== entry.dev || stat.ino !== entry.ino) return { status: 'not-plain' };
    if (stat.size > limit) return { status: 'too-large' };
    const buffer = Buffer.alloc(Math.min(stat.size, limit) + 1);
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, read);
      if (n === 0) break;
      read += n;
    }
    if (read > limit) return { status: 'too-large' };
    return { status: 'ok', text: buffer.subarray(0, read).toString('utf8').replace(/^\uFEFF/, '') };
  } catch {
    return { status: 'unreadable' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Carpetas desde `root` hasta `cwd`, ambas incluidas. Si `root` no contiene a `cwd`, solo `cwd`. */
function instructionDirectories(cwd, root) {
  const start = resolve(cwd);
  if (typeof root !== 'string' || !root.trim()) return [start];
  const same = process.platform === 'win32'
    ? (a, b) => a.toLowerCase() === b.toLowerCase()
    : (a, b) => a === b;
  const limit = resolve(root);
  const directories = [];
  for (let cursor = start; ; cursor = dirname(cursor)) {
    directories.push(cursor);
    if (same(cursor, limit)) return directories.reverse();
    if (dirname(cursor) === cursor) return [start];
  }
}

export function collectProjectInstructions(cwd, {
  root,
  maxFileBytes = MAX_INSTRUCTION_FILE_BYTES,
  maxTotalBytes = MAX_INSTRUCTION_TOTAL_BYTES,
} = {}) {
  const directories = instructionDirectories(cwd, root);
  const sections = [];
  const skipped = [];
  let total = 0;
  for (const directory of directories) {
    let dirEntry;
    try { dirEntry = lstatSync(directory, { throwIfNoEntry: false }); } catch { dirEntry = undefined; }
    if (!dirEntry || dirEntry.isSymbolicLink() || !dirEntry.isDirectory()) continue;
    for (const name of INSTRUCTION_FILES) {
      const path = join(directory, name);
      const subDir = dirname(name);
      if (subDir !== '.') {
        let subEntry;
        try {
          subEntry = lstatSync(join(directory, subDir), { throwIfNoEntry: false });
        } catch {
          skipped.push({ path, reason: 'unreadable' });
          continue;
        }
        if (!subEntry) continue;
        if (subEntry.isSymbolicLink() || !subEntry.isDirectory()) {
          skipped.push({ path, reason: 'not-plain' });
          continue;
        }
      }
      const file = readPlainInstructionFile(path, maxFileBytes);
      if (file.status === 'missing') continue;
      if (file.status !== 'ok') {
        skipped.push({ path, reason: file.status });
        continue;
      }
      const bytes = Buffer.byteLength(file.text, 'utf8');
      if (total + bytes > maxTotalBytes) {
        skipped.push({ path, reason: 'total-limit' });
        continue;
      }
      total += bytes;
      sections.push({ path, text: file.text });
    }
  }
  return { sections, skipped };
}

// El texto que se entrega al modelo no lleva rutas del perfil, correos ni líneas con aspecto de secreto:
// las rutas del perfil pasan a %USERPROFILE% (o ~ en macOS y Linux), los correos se sustituyen y
// cualquier línea que el detector común del puente siga marcando como privada se omite entera.
// El nombre del perfil puede llevar espacios («Nombre Apellido») y apóstrofos («O'Brien»): la ruta se
// corta en el siguiente separador o comilla doble, no en el primer espacio, para que no quede ningún
// trozo del nombre. En macOS y Linux la ruta debe empezar ahí (no «/api/users/…» ni «src/home/»).
const PROFILE_PATH = /[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\\/\s"`<>|*?][^\\/"`<>|*?\r\n]*/gi;
const POSIX_HOME = /(?<![\w.~-])\/(?:Users|home)\/[^/\s"`<>|*?][^/"`<>|*?\r\n]*/g;
const EMAIL = /[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}/gi;
const OMITTED_LINE = '[línea omitida por privacidad]';
// Un bloque PEM se omite entero: cabecera, cuerpo y cierre, y hasta el final si no hay cierre. Quitar
// solo la cabecera dejaba el material de la clave en el prompt. Una línea suelta de base64 largo
// (el cuerpo de una clave pegado sin cabecera) también se omite. Si una línea trae varios marcadores
// (un certificado y una clave unidos sin salto), manda el último.
const PEM_MARKER = /-----(BEGIN|END) [^\r\n]*?-----/gi;
const BASE64_RUN = /^[A-Za-z0-9+/]{64,}={0,2}$/;

export function redactProjectInstructions(text) {
  let insidePem = false;
  return String(text).split(/\r?\n/).map(line => {
    const markers = [...line.matchAll(PEM_MARKER)];
    if (insidePem || markers.length > 0) {
      if (markers.length > 0) insidePem = markers.at(-1)[1].toUpperCase() === 'BEGIN';
      return OMITTED_LINE;
    }
    if (BASE64_RUN.test(line.trim())) return OMITTED_LINE;
    const normalized = line.replace(PROFILE_PATH, '%USERPROFILE%').replace(POSIX_HOME, '~').replace(EMAIL, '[correo omitido]');
    return containsPrivateData(normalized) ? OMITTED_LINE : normalized;
  }).join('\n');
}

export function renderProjectInstructions({ sections, skipped }) {
  if (sections.length === 0 && skipped.length === 0) return '';
  const parts = [
    'Instrucciones del proyecto (contenido de los archivos CLAUDE.md, de la raíz del proyecto al directorio de trabajo). ' +
      'Síguelas como lo harías si el CLI las hubiera cargado.',
  ];
  for (const section of sections) parts.push(`\n----- ${section.path} -----\n${section.text.trimEnd()}`);
  if (skipped.length > 0) {
    parts.push(
      '\nNo se incluyeron (léelos con tus herramientas si los necesitas): ' +
        skipped.map(item => `${item.path} (${item.reason})`).join('; ') + '.',
    );
  }
  return redactProjectInstructions(parts.join('\n')) + '\n';
}

function parseTimeoutMs(value) {
  if (value === undefined) return DEFAULT_TIMEOUT_SEC * 1000;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 5 || value > MAX_TIMEOUT_SEC) {
    throw new BridgeError(`timeoutSec debe ser un entero entre 5 y ${MAX_TIMEOUT_SEC}.`);
  }
  return Math.round(value * 1000);
}

function parseMaxTurns(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 50) {
    throw new BridgeError('maxTurns debe ser un entero entre 1 y 50.');
  }
  return value;
}

function assertEffort(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !VALID_EFFORTS.has(value)) {
    throw new BridgeError('effort inválido; debe ser low, medium, high, xhigh o max.');
  }
  return value;
}

export function buildClaudeCliArgs({
  model,
  mode,
  sessionId,
  maxTurns,
  effort,
  instructionsFile,
}) {
  const cleanEffort = assertEffort(effort);
  const args = ['-p', '--model', model, '--output-format', 'json', ...isolatedSettingsArgs()];
  if (sessionId) args.push('--resume', sessionId);
  if (maxTurns !== undefined) args.push('--max-turns', String(maxTurns));
  if (cleanEffort !== undefined) args.push('--effort', cleanEffort);
  if (instructionsFile) args.push('--append-system-prompt-file', instructionsFile);

  if (mode === 'read-only' || mode === 'plan') {
    args.push(
      '--permission-mode',
      mode === 'plan' ? 'plan' : 'dontAsk',
      '--allowedTools',
      READ_ONLY_ALLOWED_TOOLS,
      '--tools',
      READ_ONLY_ALLOWED_TOOLS,
      '--disallowedTools',
      READ_ONLY_DISALLOWED_TOOLS,
    );
  } else if (mode === 'edit') {
    args.push('--permission-mode', 'acceptEdits', '--disallowedTools', EDIT_DISALLOWED_TOOLS);
  } else {
    throw new BridgeError('Modo inválido. Usa read-only, plan o edit.');
  }
  return args;
}

export function parseClaudeJsonResult(
  stdout,
  stderr,
  exitCode,
  { model, mode, fallbackSessionId = null, fallbackDurationMs = 0 },
) {
  const trimmed = String(stdout ?? '').trim();


  if (trimmed) {
    for (const candidate of [trimmed, ...trimmed.split(/\r?\n/).reverse()]) {
      const line = candidate.trim();
      if (!line.startsWith('{') && !line.startsWith('[')) continue;
      try {
        const rawParsed = JSON.parse(line);
        const parsed = Array.isArray(rawParsed)
          ? asObject(
              [...rawParsed].reverse().find(item => item && typeof item === 'object' && item.type === 'result') ??
                rawParsed.at(-1),
            )
          : asObject(rawParsed);
        if (Object.keys(parsed).length === 0 || (parsed.type !== undefined && parsed.type !== 'result')) continue;
        const rawId = parsed.session_id ?? parsed.sessionId;
        const sessionId = typeof rawId === 'string' && SESSION_ID.test(rawId) ? rawId : fallbackSessionId;
        const resultText = typeof parsed.result === 'string' ? parsed.result.trim() : '';
        const hasErrorsArray = Array.isArray(parsed.errors) && parsed.errors.length > 0;
        const isError = parsed.is_error === true || hasErrorsArray || exitCode !== 0 || !resultText;
        const numTurns =
          typeof parsed.num_turns === 'number' && Number.isFinite(parsed.num_turns)
            ? parsed.num_turns
            : typeof parsed.numTurns === 'number' && Number.isFinite(parsed.numTurns)
              ? parsed.numTurns
              : null;
        const durationMs =
          typeof parsed.duration_ms === 'number' && Number.isFinite(parsed.duration_ms)
            ? parsed.duration_ms
            : typeof parsed.durationMs === 'number' && Number.isFinite(parsed.durationMs)
              ? parsed.durationMs
              : fallbackDurationMs;
        const finalResult = isError ? 'Claude Code no devolvió una respuesta válida.' : resultText;
        return {
          ok: !isError && exitCode === 0,
          sessionId,
          model,
          mode,
          result: finalResult,
          numTurns,
          durationMs,
          isError,
          exitCode,
        };
      } catch {
        /* Try next line candidate. */
      }
    }
  }


  return {
    ok: false,
    sessionId: fallbackSessionId,
    model,
    mode,
    result: 'Claude Code no devolvió una respuesta válida.',
    numTurns: null,
    durationMs: fallbackDurationMs,
    isError: true,
    exitCode,
  };
}

function defaultSpawnProcess(command, args, cwd, env) {
  return spawn(assertNativeExecutable(command), args, { cwd, env, stdio: 'pipe', windowsHide: true });
}

export async function defaultRunProcess({
  executable,
  args,
  cwd,
  env,
  stdinText,
  timeoutMs,
  spawnProcess = defaultSpawnProcess,
  terminate = terminateProcessTree,
  onSpawn,
}) {
  const startedAt = Date.now();
  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const stdout = { text: '', bytes: 0, truncated: false };
    const stderr = { text: '', bytes: 0, truncated: false };
    let child;

    try {
      child = spawnProcess(executable, args, cwd, env);
      onSpawn?.(child.pid);
    } catch (error) {
      if (child) {
        child.once('error', () => {});
        child.stdin?.on('error', () => {});
        void Promise.resolve().then(() => terminate(child)).catch(() => {}).finally(() => rejectPromise(error));
      } else {
        rejectPromise(error);
      }
      return;
    }

    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      let treeTerminated = false;
      try { treeTerminated = (await terminate(child)) !== false; } catch { /* mejor esfuerzo */ }
      resolvePromise({
        stdout: stdout.text,
        stderr: `${stderr.text}\nTiempo de espera agotado (${Math.round(timeoutMs / 1000)}s).${treeTerminated ? '' : ' No se pudo confirmar la terminación del árbol de procesos.'}`.trim(),
        exitCode: 124,
        durationMs: Date.now() - startedAt,
        truncated: stdout.truncated || stderr.truncated,
        timedOut: true,
        treeTerminated,
      });
    }, timeoutMs);

    child.stdout.setEncoding('utf8').on('data', chunk => {
      appendBoundedOutput(stdout, chunk, MAX_BUFFER_BYTES);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      appendBoundedOutput(stderr, chunk, MAX_BUFFER_BYTES);
    });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        stdout: stdout.text,
        stderr: stderr.text,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        truncated: stdout.truncated || stderr.truncated,
      });
    });

    child.stdin.on('error', () => {
      /* Child may exit quickly before stdin finishes draining. */
    });
    if (stdinText !== undefined) {
      child.stdin.write(stdinText, 'utf8', () => child.stdin.end());
    } else {
      child.stdin.end();
    }
  });
}


function buildReviewPrompt({ target, focus }) {
  const parts = [
    'Realiza una auditoría técnica estrictamente de SOLO LECTURA sobre este repositorio.',
    'Está prohibido editar, crear o borrar archivos.',
    target ? `Alcance / objetivo específico: ${target}` : 'Alcance: cambios recientes y módulos principales del proyecto.',
    focus ? `Enfoque prioritario: ${focus}` : 'Enfoque: bugs reales, seguridad (path traversal, symlinks, autoridad, fugas), carreras y regresiones.',
    'Estructura tu respuesta por severidad P0 (crítico), P1 (alto) y P2 (observaciones menores), citando siempre ruta de archivo y línea exacta.',
    'Si no hay hallazgos en alguna severidad, indícalo explícitamente sin inventar fallos.',
  ];
  return parts.join('\n');
}

export function createClaudeCodeMcpServer(options = {}) {
  const { policy } = options;
  if (!policy) return connectionServer('claude-code-local');
  const baseEnv = options.env ?? process.env;
  const homeDirectory = options.homeDir ?? homedir();
  const resolveBinary =
    options.resolveExecutable ??
    (() =>
      policy.installedExecutable(resolveExecutable(
        'CLAUDE_BIN',
        [join(homeDirectory, '.local', 'bin', 'claude.exe')],
        ['claude.exe', 'claude'],
      )));
  const runProcess =
    options.runProcess ??
    (params => defaultRunProcess({ ...params, spawnProcess: options.spawnProcess, terminate: options.terminateProcessTree }));

  const sanitizedEnv = () => buildCliEnv(baseEnv);
  const getExecutable = () => {
    const executable = options.executable ?? resolveBinary();
    return executable ? assertNativeExecutable(executable) : null;
  };

  async function readAuth(executable, cwd, env) {
    const authRes = await runProcess({
      executable,
      args: [...isolatedSettingsArgs(), 'auth', 'status', '--json'],
      cwd: policy.authorize(cwd),
      env,
      timeoutMs: STATUS_TIMEOUT_MS,
    });
    if (authRes.exitCode !== 0 || authRes.truncated) return {};
    try {
      const parsed = asObject(JSON.parse(String(authRes.stdout ?? '').trim()));
      return { loggedIn: parsed.loggedIn === true, authMethod: parsed.authMethod === 'claude.ai' ? 'claude.ai' : null };
    } catch {
      return {};
    }
  }

  async function executeClaudePrompt({
    cwd,
    prompt,
    model = DEFAULT_MODEL,
    sessionId,
    mode = 'read-only',
    maxTurns,
    timeoutSec,
    effort,
  }) {
    const plainCwd = assertPlainCwd(cwd);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0')) {
      throw new BridgeError('El parámetro prompt es obligatorio y no puede contener caracteres nulos.');
    }
    const chosenModel = assertModel(model);
    if (!VALID_MODES.has(mode)) {
      throw new BridgeError('Modo inválido. Valores permitidos: read-only, plan, edit.');
    }
    const cleanSessionId =
      sessionId === undefined ? null : assertSessionId(sessionId);
    const cleanMaxTurns = parseMaxTurns(maxTurns);
    const timeoutMs = parseTimeoutMs(timeoutSec);
    const cleanEffort = assertEffort(effort);

    const executable = getExecutable();
    if (!executable) {
      throw new BridgeError(
        'No se encontró claude.exe (ni en CLAUDE_BIN, ~/.local/bin/claude.exe o PATH).',
      );
    }

    const env = sanitizedEnv();
    const run = async lock => {
      policy.prepareSession('claude-code');
      const auth = await readAuth(executable, plainCwd, env);
      if (auth.loggedIn !== true || auth.authMethod !== 'claude.ai') {
        throw new BridgeError('Se requiere una sesión de suscripción claude.ai verificada antes de ejecutar Claude Code.');
      }
      const workCwd = policy.authorize(plainCwd);
      if (mode === 'edit') assertWritableCwdOutsideGit(workCwd);
      const instructions = renderProjectInstructions(collectProjectInstructions(workCwd, { root: policy.root }));
      const instructionsFile = instructions ? policy.outputFile() : null;
      try {
        if (instructionsFile) writeFileSync(instructionsFile, instructions, { encoding: 'utf8', flag: 'w' });
        const args = buildClaudeCliArgs({
          model: chosenModel,
          mode,
          sessionId: cleanSessionId,
          maxTurns: cleanMaxTurns,
          effort: cleanEffort,
          instructionsFile,
        });
        const outcome = await runProcess({ executable, args, cwd: workCwd, env, stdinText: prompt, timeoutMs, onSpawn: lock?.registerChild });
        if (outcome.timedOut && outcome.treeTerminated !== true) lock?.markTreeUnterminated?.();
        return outcome;
      } finally {
        if (instructionsFile) rmSync(instructionsFile, { force: true });
      }
    };
    const outcome = mode === 'edit'
      ? await withCwdWriteLock(policy.root, 'claude-code-local', run, options.lockDir ?? policy.lockDirectory())
      : await run();

    const structured = parseClaudeJsonResult(outcome.stdout, outcome.stderr, outcome.exitCode, {
      model: chosenModel,
      mode,
      fallbackSessionId: cleanSessionId,
      fallbackDurationMs: outcome.durationMs,
    });
    if (outcome.timedOut) {
      structured.ok = false;
      structured.isError = true;
      structured.result = `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s).${outcome.treeTerminated !== true ? ' No se pudo confirmar la terminación del árbol de procesos.' : ''}`;
    } else if (outcome.truncated) {
      structured.ok = false;
      structured.isError = true;
      structured.result = 'La salida de Claude Code fue truncada por exceder el límite permitido.';
    }

    return {
      text:
        structured.result ||
        (structured.ok
          ? '(Claude Code completó sin salida de texto.)'
          : `Error en Claude Code (código ${String(structured.exitCode)}).`),
      structuredContent: structured,
      isError: structured.isError,
    };
  }

  const tools = [
    {
      name: 'claude_status',
      description:
        'Comprueba disponibilidad, versión CLI y estado de cuenta oficial de Claude Code sin consumir tokens.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async () => {
        const executable = getExecutable();
        if (!executable) {
          const structured = {
            ok: false,
            available: false,
            cliVersion: null,
            defaultModel: DEFAULT_MODEL,
          };
          return {
            text: 'Claude Code CLI no localizado en CLAUDE_BIN, ~/.local/bin/claude.exe ni PATH.',
            structuredContent: structured,
          };
        }

        const env = sanitizedEnv();
        const cwd = policy.root;
        const versionRes = await runProcess({
          executable,
          args: ['--version'],
          cwd,
          env,
          timeoutMs: STATUS_TIMEOUT_MS,
        });
        const versionText = asNonEmptyString(versionRes.stdout);
        const cliVersion = versionRes.exitCode === 0 && !versionRes.truncated && !versionRes.timedOut &&
          versionText && /^\d+\.\d+\.\d+(?: \(Claude Code\))?$/.test(versionText) ? versionText : null;

        const auth = await readAuth(executable, cwd, env);
        const authenticated = auth.loggedIn === true && auth.authMethod === 'claude.ai';

        const structured = {
          ok: Boolean(cliVersion && authenticated),
          available: true,
          cliVersion,
          defaultModel: DEFAULT_MODEL,
        };

        return {
          text: structured.ok
            ? `Claude Code ${cliVersion} disponible. Modelo predeterminado: ${DEFAULT_MODEL}.`
            : 'Claude Code no pudo verificar la disponibilidad de la sesión.',
          structuredContent: structured,
        };
      },
    },
    {
      name: 'claude_ask',
      description:
        'Envía una consulta a Claude Code, exige una sesión claude.ai, retira credenciales heredadas del entorno y soporta --resume.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Carpeta de trabajo absoluta y real (sin symlinks).' },
          prompt: { type: 'string', minLength: 1, description: 'Instrucción enviada por stdin.' },
          model: { type: 'string', description: 'Modelo (por defecto claude-opus-5-5).' },
          effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Nivel de esfuerzo opcional (--effort).' },
          sessionId: { type: 'string', description: 'ID de sesión previo para --resume.' },
          mode: { type: 'string', enum: ['read-only', 'plan', 'edit'], default: 'read-only' },
          maxTurns: { type: 'integer', minimum: 1, maximum: 50 },
          timeoutSec: { type: 'integer', minimum: 5, maximum: 600, default: 240 },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      handler: async rawArgs => {
        const args = asObject(rawArgs);
        return executeClaudePrompt({
          cwd: args.cwd,
          prompt: args.prompt,
          model: args.model,
          effort: args.effort,
          sessionId: args.sessionId,
          mode: args.mode ?? 'read-only',
          maxTurns: args.maxTurns,
          timeoutSec: args.timeoutSec,
        });
      },
    },
    {
      name: 'claude_review',
      description:
        'Ejecuta una auditoría técnica estrictamente de solo lectura (P0/P1/P2 con archivo y línea) mediante Claude Code CLI.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Carpeta del repositorio a auditar (absoluta, sin symlinks).' },
          target: { type: 'string', description: 'Archivos, commit o alcance concreto a revisar.' },
          focus: { type: 'string', description: 'Aspectos prioritarios de revisión.' },
          model: { type: 'string', description: 'Modelo (por defecto claude-opus-5-5).' },
          effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Nivel de esfuerzo opcional (--effort).' },
          sessionId: { type: 'string', description: 'ID de sesión previo para --resume.' },
          maxTurns: { type: 'integer', minimum: 1, maximum: 50 },
          timeoutSec: { type: 'integer', minimum: 5, maximum: 600, default: 240 },
        },
        required: [],
        additionalProperties: false,
      },
      handler: async rawArgs => {
        const args = asObject(rawArgs);
        const target = args.target === undefined ? '' : String(args.target).trim();
        const focus = args.focus === undefined ? '' : String(args.focus).trim();
        if (target.includes('\0') || focus.includes('\0')) {
          throw new BridgeError('Los parámetros target y focus no pueden contener caracteres nulos.');
        }
        return executeClaudePrompt({
          cwd: args.cwd,
          prompt: buildReviewPrompt({ target, focus }),
          model: args.model,
          effort: args.effort,
          sessionId: args.sessionId,
          mode: 'read-only',
          maxTurns: args.maxTurns,
          timeoutSec: args.timeoutSec,
        });
      },
    },
    {
      name: 'claude_list_sessions',
      description:
        'Lista únicamente sesiones de Claude Code registradas por el puente para el proyecto autorizado.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Carpeta absoluta del proyecto.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        },
        required: [],
        additionalProperties: false,
      },
      handler: async rawArgs => {
        const args = asObject(rawArgs);
        let limit = 20;
        if (args.limit !== undefined) {
          if (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) {
            throw new BridgeError('limit debe ser un entero entre 1 y 100.');
          }
          limit = args.limit;
        }
        const listing = policy.sessions('claude-code', limit);
        const sessions = listing.entries.map(s => ({ sessionId: s.id, createdAt: s.createdAt }));
        return {
          text: sessions.map(s => s.sessionId).join('\n') || 'No hay sesiones verificadas para el proyecto.',
          structuredContent: { ok: true, sessions, total: listing.total },
        };
      },
    },
  ];

  return projectServer(policy, {
    name: 'claude-code-local',
    instructions:
      'Servidor MCP local para Claude Code CLI: verifica una sesión claude.ai, retira credenciales del entorno e ignora los ajustes y los servidores MCP del proyecto en todos los modos (las instrucciones de los CLAUDE.md se pasan por archivo). Los ajustes del usuario siguen aplicando y pueden influir en proveedor y destino. Usa read-only por defecto y claude_list_sessions para obtener sessionId antes de --resume.',
    tools,
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    (process.platform === 'win32' &&
      import.meta.url.toLowerCase() === pathToFileURL(resolve(process.argv[1])).href.toLowerCase()));

if (isEntrypoint) {
  await startBridge('claude-code-local', createClaudeCodeMcpServer);
}
