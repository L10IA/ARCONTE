import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  consumeCodexUsageReset,
  discoverCodexDesktopExecutable,
  validateCodexCallArgs,
} from './codex-mcp-server.mjs';
import { assertPlainCwd, buildCliEnv, resolveExecutable } from './mcp-stdio.mjs';

const MAX_CONFIRMED_CODEX_REASONING = 'ultra';
const DEFAULT_CALL_TIMEOUT_MS = 630_000;
// Una respuesta JSON-RPC llega en una sola línea. Los puentes acotan sus resultados muy por debajo de este tope;
// una línea mayor indica un servidor averiado y se corta en lugar de crecer sin límite en memoria.
const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;
const ACCESS_MODES = new Set(['read-only', 'read-write']);
export const DEFAULT_QUOTA_AUTO_RESET_ENABLED = false;
export const DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT = 99;
const MIN_QUOTA_AUTO_RESET_USED_PERCENT = 1;
const MAX_QUOTA_AUTO_RESET_USED_PERCENT = 99;
const MAX_PREFERENCES_FILE_BYTES = 256 * 1024;

export const CLI_USAGE =
  'Uso: node mcp-call-cli.mjs <codex|claude> <toolName> [jsonArgsOrFilePath] --project-root <raíz-del-worktree> [--access read-only|read-write] [--auto-reset|--no-auto-reset] [--auto-reset-used-percent <1..99>]';

function parseQuotaUsedPercent(value, label) {
  const num = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(num) || num < MIN_QUOTA_AUTO_RESET_USED_PERCENT || num > MAX_QUOTA_AUTO_RESET_USED_PERCENT) {
    throw new Error(`${label} debe ser un entero entre ${MIN_QUOTA_AUTO_RESET_USED_PERCENT} y ${MAX_QUOTA_AUTO_RESET_USED_PERCENT}.`);
  }
  return num;
}

function parseAutoResetBoolean(value, label) {
  if (typeof value === 'boolean') return value;
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false') return false;
  throw new Error(`${label} debe ser true/false o 1/0.`);
}

function assertAccessMode(access, label) {
  if (typeof access !== 'string' || !ACCESS_MODES.has(access)) {
    throw new Error(`${label} debe ser read-only o read-write.`);
  }
  return access;
}

/**
 * La raíz delimita lo que el servidor MCP puede leer y, con permiso expreso, escribir. Tiene que ser la carpeta
 * de un worktree concreto: la carpeta que agrupa varios worktrees daría alcance sobre todos a la vez.
 */
function assertWorktreeRoot(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Falta --project-root (o ARCONTE_MCP_PROJECT_ROOT). ${CLI_USAGE}`);
  }
  if (!isAbsolute(value.trim())) {
    throw new Error('--project-root debe ser una ruta absoluta local.');
  }
  const root = assertPlainCwd(value);
  if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })) {
    throw new Error('--project-root debe ser la raíz de un worktree (la carpeta que contiene .git), no una carpeta que agrupe varios.');
  }
  return root;
}

/**
 * Interpreta la línea de órdenes. El permiso de escritura solo se concede con `--access read-write` en la propia
 * llamada: una variable de entorno lo volvería permanente sin que nadie lo pida.
 */
export function parseCliInvocation(argv, env = process.env) {
  const [provider, toolName, ...rest] = argv;
  if (!provider || !toolName) throw new Error(CLI_USAGE);
  const options = new Map();
  const positional = [];
  let autoResetEnabled;
  let autoResetUsedPercent;
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--project-root' || token === '--access') {
      const value = rest[i + 1];
      if (options.has(token) || value === undefined || value.startsWith('--')) {
        throw new Error(`${token} requiere un valor. ${CLI_USAGE}`);
      }
      options.set(token, value);
      i += 1;
    } else if (token === '--auto-reset') {
      if (autoResetEnabled === false) {
        throw new Error('No puedes combinar --auto-reset y --no-auto-reset.');
      }
      autoResetEnabled = true;
    } else if (token === '--no-auto-reset') {
      if (autoResetEnabled === true) {
        throw new Error('No puedes combinar --auto-reset y --no-auto-reset.');
      }
      autoResetEnabled = false;
    } else if (token === '--auto-reset-used-percent') {
      const value = rest[i + 1];
      if (autoResetUsedPercent !== undefined || value === undefined || value.startsWith('--')) {
        throw new Error(`${token} requiere un valor entero entre 1 y 99. ${CLI_USAGE}`);
      }
      autoResetUsedPercent = parseQuotaUsedPercent(value, '--auto-reset-used-percent');
      i += 1;
    } else if (token.startsWith('--')) {
      throw new Error(CLI_USAGE);
    } else {
      positional.push(token);
    }
  }
  if (positional.length > 1) throw new Error(CLI_USAGE);
  const access = options.has('--access') ? assertAccessMode(options.get('--access'), '--access') : 'read-only';
  const projectRoot = assertWorktreeRoot(options.get('--project-root') ?? env.ARCONTE_MCP_PROJECT_ROOT);
  return {
    provider,
    toolName,
    rawArgsInput: positional[0],
    projectRoot,
    access,
    ...(autoResetEnabled !== undefined ? { autoResetEnabled } : {}),
    ...(autoResetUsedPercent !== undefined ? { autoResetUsedPercent } : {}),
  };
}

function getDefaultDataRoot(env = process.env, homeDir = homedir()) {
  if (env.ARCONTE_DATA_DIR && env.ARCONTE_DATA_DIR.trim()) {
    return resolve(env.ARCONTE_DATA_DIR.trim());
  }
  const localAppData = env.LOCALAPPDATA && env.LOCALAPPDATA.trim()
    ? env.LOCALAPPDATA.trim()
    : join(homeDir, 'AppData', 'Local');
  return join(localAppData, 'ARCONTE');
}

function getDefaultDiagnosticsDir(env = process.env, homeDir = homedir()) {
  if (env.ARCONTE_DIAGNOSTICS_DIR && env.ARCONTE_DIAGNOSTICS_DIR.trim()) {
    return resolve(env.ARCONTE_DIAGNOSTICS_DIR.trim());
  }
  return join(getDefaultDataRoot(env, homeDir), 'diagnostics');
}

export function resolveQuotaAutoResetPolicy({
  env = process.env,
  homeDir = homedir(),
  dataRoot,
  autoResetEnabled,
  autoResetUsedPercent,
} = {}) {
  let enabled = DEFAULT_QUOTA_AUTO_RESET_ENABLED;
  let triggerUsedPercent = DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT;
  let source = 'default';

  const resolvedDataRoot = dataRoot ? resolve(dataRoot) : getDefaultDataRoot(env, homeDir);
  const current = lstatSync(join(resolvedDataRoot, 'arconte-preferences'), { throwIfNoEntry: false });
  const legacy = lstatSync(join(resolvedDataRoot, 'preferences'), { throwIfNoEntry: false });
  const folder = legacy?.isDirectory() && (!current || (current.isDirectory() &&
    !lstatSync(join(resolvedDataRoot, 'arconte-preferences', 'user-preferences-v1.json'), { throwIfNoEntry: false })))
    ? 'preferences' : 'arconte-preferences';
  if (current?.isSymbolicLink()) throw new Error('Ruta de preferencias no válida.');
  const prefsPath = join(resolvedDataRoot, folder, 'user-preferences-v1.json');
  const prefsStat = lstatSync(prefsPath, { throwIfNoEntry: false });
  if (prefsStat && !prefsStat.isSymbolicLink() && prefsStat.isFile() && prefsStat.size <= MAX_PREFERENCES_FILE_BYTES) {
    try {
      const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.quotaAutoResetEnabled === 'boolean') {
          enabled = parsed.quotaAutoResetEnabled;
          source = 'preferences';
        }
        const rawThreshold = parsed.quotaAutoResetTriggerUsedPercent;
        if (
          typeof rawThreshold === 'number' &&
          Number.isInteger(rawThreshold) &&
          rawThreshold >= MIN_QUOTA_AUTO_RESET_USED_PERCENT &&
          rawThreshold <= MAX_QUOTA_AUTO_RESET_USED_PERCENT
        ) {
          triggerUsedPercent = rawThreshold;
          source = 'preferences';
        }
      }
    } catch {
      /* Si el archivo está corrupto o ilegible, se conserva el valor seguro (desactivado). */
    }
  }

  if (env.ARCONTE_AUTO_QUOTA_RESET !== undefined && String(env.ARCONTE_AUTO_QUOTA_RESET).trim() !== '') {
    enabled = parseAutoResetBoolean(env.ARCONTE_AUTO_QUOTA_RESET, 'ARCONTE_AUTO_QUOTA_RESET');
    source = 'env';
  }
  if (
    env.ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT !== undefined &&
    String(env.ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT).trim() !== ''
  ) {
    triggerUsedPercent = parseQuotaUsedPercent(
      env.ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT,
      'ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT',
    );
    source = 'env';
  }

  if (autoResetEnabled !== undefined) {
    if (typeof autoResetEnabled !== 'boolean') {
      throw new Error('autoResetEnabled debe ser booleano.');
    }
    enabled = autoResetEnabled;
    source = 'cli';
  }
  if (autoResetUsedPercent !== undefined) {
    triggerUsedPercent = parseQuotaUsedPercent(autoResetUsedPercent, 'autoResetUsedPercent');
    source = 'cli';
  }

  return { enabled, triggerUsedPercent, source };
}

export function applyProviderDefaults(provider, toolName, rawArgs = {}) {
  const args = { ...(rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}) };
  if (provider === 'claude' && (toolName === 'claude_ask' || toolName === 'claude_review')) {
    if (args.model === undefined) args.model = 'claude-opus-5-5';
    if (args.effort === undefined) args.effort = 'xhigh';
  } else if (provider === 'codex' && (toolName === 'codex_ask' || toolName === 'codex_review')) {
    if (args.model === undefined) args.model = 'gpt-6.2-astra';
    if (args.reasoningEffort === undefined) args.reasoningEffort = MAX_CONFIRMED_CODEX_REASONING;
    // serviceTier y multiAgent gastan más cuota y abren más agentes: solo se activan si la llamada los pide.
  }
  return args;
}

export function parseJsonArgsOrFile(rawInput) {
  if (rawInput === undefined || rawInput === '') return {};
  let text;
  if (rawInput === '-') {
    text = readFileSync(0, 'utf8');
  } else {
    const trimmed = String(rawInput).trim();
    if (trimmed.startsWith('{')) {
      text = trimmed;
    } else {
      const filePath = resolve(trimmed);
      if (!existsSync(filePath)) {
        throw new Error(`No se encontró el archivo de argumentos JSON: ${rawInput}`);
      }
      text = readFileSync(filePath, 'utf8');
    }
  }
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  const parsed = cleaned ? JSON.parse(cleaned) : {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Los argumentos JSON deben representar un objeto.');
  }
  return parsed;
}

export function resolveCodexBinaryPath(env = process.env, homeDir = homedir()) {
  if (typeof env.CODEX_BIN === 'string' && env.CODEX_BIN.trim()) {
    const fromEnv = resolveExecutable('', [env.CODEX_BIN.trim()], [], env);
    if (fromEnv) return fromEnv;
  }
  const desktopExe = discoverCodexDesktopExecutable(homeDir);
  if (desktopExe) return desktopExe;
  const localAppData = env.LOCALAPPDATA ?? '';
  const candidates = localAppData
    ? [join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')]
    : [];
  return resolveExecutable('', candidates, ['codex.exe', 'codex'], env);
}

export function createStdioMcpClient({
  serverPath,
  projectRoot,
  access = 'read-only',
  env = process.env,
  spawnProcess = spawn,
  timeoutMs = DEFAULT_CALL_TIMEOUT_MS,
  maxLineBytes = DEFAULT_MAX_LINE_BYTES,
}) {
  assertAccessMode(access, 'access');
  const child = spawnProcess(
    process.execPath,
    [serverPath, '--allow-project-data', '--project-root', projectRoot, '--access', access],
    {
      cwd: projectRoot,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

  let buffer = '';
  let stderrText = '';
  let overflowed = false;
  let closed = false;
  let seq = 0;
  const pending = new Map();

  const failAll = err => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (stderrText.length < 16384) stderrText += chunk;
  });
  child.stdin.on('error', err => failAll(err));
  child.once('error', err => failAll(err));
  child.once('close', code => {
    closed = true;
    failAll(new Error(`El servidor MCP terminó antes de responder (exit=${code ?? 'null'}). ${stderrText.trim()}`.trim()));
  });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    if (overflowed) return;
    buffer += chunk;
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl < 0) {
        // Lo que queda es una línea sin terminar. Se mide en bytes solo al acercarse al tope.
        if (buffer.length * 3 > maxLineBytes && Buffer.byteLength(buffer, 'utf8') > maxLineBytes) {
          overflowed = true;
          buffer = '';
          failAll(new Error(`La respuesta del servidor MCP supera el límite de ${maxLineBytes} bytes por mensaje.`));
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        }
        break;
      }
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`Error JSON-RPC (${msg.error.code}): ${msg.error.message}`));
        } else {
          entry.resolve(msg.result ?? {});
        }
      }
    }
  });

  function sendRaw(payload) {
    if (closed) throw new Error('El servidor MCP ya cerró.');
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function request(method, params = {}) {
    const id = ++seq;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new Error(`Tiempo agotado en ${method}.`));
      }, timeoutMs);
      pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      sendRaw({ jsonrpc: '2.0', id, method, params });
    });
  }

  async function initialize() {
    await request('initialize', {
      protocolVersion: '2025-03-26',
      clientInfo: { name: 'arconte-mcp-call-cli', version: '1.0.0' },
    });
    sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  function callTool(name, args = {}) {
    return request('tools/call', { name, arguments: args });
  }

  async function close() {
    if (closed) return;
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
    await new Promise(resolveClose => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        resolveClose();
      }, 2000);
      child.once('close', () => {
        clearTimeout(timer);
        resolveClose();
      });
    });
  }

  return { initialize, callTool, close };
}

function appendQuotaLine(quotaLogPath, entry) {
  mkdirSync(dirname(quotaLogPath), { recursive: true });
  appendFileSync(quotaLogPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

function redactArgsForOutput(args) {
  if (!args || typeof args !== 'object') return {};
  const copy = { ...args };
  if (typeof copy.cwd === 'string') {
    copy.cwd = '<project-cwd>';
  }
  if (typeof copy.prompt === 'string') {
    copy.prompt = `<prompt:${copy.prompt.length}c>`;
  }
  return copy;
}

export function needsQuotaReset(quotaSnapshot, policy = { enabled: DEFAULT_QUOTA_AUTO_RESET_ENABLED, triggerUsedPercent: DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT }) {
  if (!policy?.enabled) return false;
  const triggerUsedPercent =
    typeof policy.triggerUsedPercent === 'number' ? policy.triggerUsedPercent : DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT;
  let usedPercent = null;
  if (typeof quotaSnapshot?.usedPercent === 'number' && Number.isFinite(quotaSnapshot.usedPercent)) {
    usedPercent = quotaSnapshot.usedPercent;
  } else if (typeof quotaSnapshot?.remainingPercent === 'number' && Number.isFinite(quotaSnapshot.remainingPercent)) {
    usedPercent = 100 - quotaSnapshot.remainingPercent;
  }
  return usedPercent !== null && usedPercent >= triggerUsedPercent;
}

export async function runMcpCallCli({
  provider,
  toolName,
  rawArgs,
  projectRoot,
  access = 'read-only',
  diagnosticsDir = getDefaultDiagnosticsDir(),
  dataRoot,
  autoResetEnabled,
  autoResetUsedPercent,
  env = process.env,
  bridgeSrcDir = import.meta.dirname,
  createClient = createStdioMcpClient,
  consumeReset = consumeCodexUsageReset,
  resolveCodexBin = resolveCodexBinaryPath,
} = {}) {
  if (provider !== 'codex' && provider !== 'claude') {
    throw new Error('Proveedor inválido. Usa "codex" o "claude".');
  }
  if (typeof toolName !== 'string' || !toolName.trim()) {
    throw new Error('toolName es obligatorio.');
  }
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new Error('projectRoot es obligatorio: indica la raíz del worktree sobre el que se trabaja.');
  }
  assertAccessMode(access, 'access');

  const normalizedArgs = applyProviderDefaults(provider, toolName, rawArgs);
  const resolvedRoot = resolve(projectRoot);
  const needsQuotaGuard = provider === 'codex' && (toolName === 'codex_ask' || toolName === 'codex_review');
  if (needsQuotaGuard) {
    validateCodexCallArgs(toolName, normalizedArgs, resolvedRoot);
  }

  const serverFile = provider === 'codex' ? 'codex-mcp-server.mjs' : 'claude-code-mcp-server.mjs';
  const serverPath = join(bridgeSrcDir, serverFile);
  const codexBin = provider === 'codex' ? resolveCodexBin(env) : null;
  const childEnv = provider === 'codex' && codexBin && !env.CODEX_BIN
    ? { ...env, CODEX_BIN: codexBin }
    : env;

  const client = createClient({
    serverPath,
    projectRoot: resolvedRoot,
    access,
    env: childEnv,
  });

  const quotaLogPath = join(diagnosticsDir, 'codex-quota-20261126.jsonl');
  const usageResetPath = join(diagnosticsDir, 'usage-reset-20261126.json');
  const quotaPolicy = resolveQuotaAutoResetPolicy({
    env,
    dataRoot,
    autoResetEnabled,
    autoResetUsedPercent,
  });

  const performSingleResetIfNeeded = async (quotaSnapshot, phase) => {
    if (!needsQuotaReset(quotaSnapshot, quotaPolicy)) {
      return { resetPerformed: false };
    }
    if (!codexBin) {
      return {
        blocked: true,
        reason: 'No se encontró codex.exe para ejecutar consume_usage_reset. Avisa a @coordinator [blocked].',
      };
    }

    mkdirSync(diagnosticsDir, { recursive: true });
    const idempotencyKey = randomUUID();
    try {
      // Reserva atómica antes de invocar el canje para evitar doble consumo concurrente o en reintento tras fallo incierto.
      writeFileSync(
        usageResetPath,
        JSON.stringify(
          {
            status: 'pending',
            timestamp: new Date().toISOString(),
            triggeredAtPhase: phase,
            idempotencyKey,
            preQuota: quotaSnapshot,
          },
          null,
          2,
        ) + '\n',
        { encoding: 'utf8', flag: 'wx' },
      );
    } catch (lockErr) {
      if (lockErr && typeof lockErr === 'object' && lockErr.code === 'EEXIST') {
        return {
          blocked: true,
          reason: `Cuota Codex en ${String(quotaSnapshot?.usedPercent ?? (typeof quotaSnapshot?.remainingPercent === 'number' ? 100 - quotaSnapshot.remainingPercent : '?'))}% usado (umbral >= ${quotaPolicy.triggerUsedPercent}%) y usage-reset-20261126.json ya existe o está en curso; no se repite consume_usage_reset. Avisa a @coordinator [blocked].`,
        };
      }
      throw lockErr;
    }

    let resetResult;
    try {
      resetResult = await consumeReset(codexBin, buildCliEnv(childEnv), resolvedRoot, { idempotencyKey });
    } catch (err) {
      const reason = `Falló consume_usage_reset (${err instanceof Error ? err.message : String(err)}). Si exige UI de Desktop, detén despacho y avisa a @coordinator [blocked].`;
      writeFileSync(
        usageResetPath,
        JSON.stringify(
          {
            status: 'uncertain',
            timestamp: new Date().toISOString(),
            triggeredAtPhase: phase,
            idempotencyKey,
            preQuota: quotaSnapshot,
            error: reason,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
      return { blocked: true, reason };
    }

    if (resetResult?.alreadyRecovered === true) {
      try {
        unlinkSync(usageResetPath);
      } catch {
        /* ignore */
      }
      return { resetPerformed: false, alreadyRecovered: true };
    }

    if (
      resetResult?.outcome === 'noCredit' ||
      resetResult?.outcome === 'unreadableQuota' ||
      resetResult?.outcome === 'notEligibleForReset'
    ) {
      try {
        unlinkSync(usageResetPath);
      } catch {
        /* ignore */
      }
      return {
        blocked: true,
        reason: resetResult.reason || `No se consumió crédito de reinicio (outcome=${String(resetResult.outcome)}). Detén despacho y avisa a @coordinator [blocked].`,
      };
    }

    const verifiedOk =
      resetResult?.ok === true &&
      resetResult?.postSummary?.usedPercent === 0 &&
      resetResult?.ordinaryUsageAllowed !== false;
    if (!verifiedOk) {
      const reason = `consume_usage_reset no confirmó recuperación (outcome=${String(resetResult?.outcome)}, usedPercent=${String(resetResult?.postSummary?.usedPercent)}, ordinaryUsageAllowed=${String(resetResult?.ordinaryUsageAllowed)}). Detén despacho y avisa a @coordinator [blocked].`;
      writeFileSync(
        usageResetPath,
        JSON.stringify(
          {
            status: 'failed',
            timestamp: new Date().toISOString(),
            triggeredAtPhase: phase,
            idempotencyKey,
            outcome: resetResult?.outcome ?? null,
            creditId: resetResult?.creditId ?? null,
            ordinaryUsageAllowed: resetResult?.ordinaryUsageAllowed ?? null,
            preQuota: quotaSnapshot,
            postQuota: resetResult?.postSummary ?? null,
            reason,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
      return { blocked: true, reason };
    }

    writeFileSync(
      usageResetPath,
      JSON.stringify(
        {
          status: 'completed',
          timestamp: new Date().toISOString(),
          triggeredAtPhase: phase,
          idempotencyKey,
          outcome: resetResult.outcome,
          creditId: resetResult.creditId,
          ordinaryUsageAllowed: resetResult.ordinaryUsageAllowed,
          preQuota: quotaSnapshot,
          postQuota: resetResult.postSummary,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    appendQuotaLine(quotaLogPath, {
      timestamp: new Date().toISOString(),
      phase: 'post-reset',
      toolName,
      ok: true,
      cliVersion: quotaSnapshot.cliVersion ?? null,
      ...resetResult.postSummary,
    });
    return { resetPerformed: true, postResetQuota: resetResult.postSummary };
  };

  try {
    await client.initialize();

    let preQuota = null;
    let postQuota = null;
    let resetInfo = null;

    if (needsQuotaGuard) {
      const preRes = await client.callTool('codex_quota', {});
      preQuota = preRes?.structuredContent ?? { ok: false, usedPercent: null, remainingPercent: null };
      appendQuotaLine(quotaLogPath, {
        timestamp: new Date().toISOString(),
        phase: 'pre',
        toolName,
        autoResetEnabled: quotaPolicy.enabled,
        triggerUsedPercent: quotaPolicy.triggerUsedPercent,
        ...preQuota,
      });

      const preReadFailed =
        preQuota.usedPercent === null ||
        preQuota.usedPercent === undefined ||
        (!preQuota.ok && preQuota.ordinaryUsageAllowed !== false);
      if (preReadFailed) {
        return {
          exitCode: 3,
          output: {
            ok: false,
            blocked: true,
            provider,
            toolName,
            reason: 'codex_quota falló antes del despacho a Codex. Avisa a @coordinator [blocked].',
            preQuota,
          },
        };
      }

      if (needsQuotaReset(preQuota, quotaPolicy)) {
        const guardCheck = await performSingleResetIfNeeded(preQuota, 'pre');
        if (guardCheck.blocked) {
          return {
            exitCode: 3,
            output: {
              ok: false,
              blocked: true,
              provider,
              toolName,
              reason: guardCheck.reason,
              preQuota,
            },
          };
        }
        if (guardCheck.resetPerformed) resetInfo = guardCheck;
      } else if (preQuota.ordinaryUsageAllowed === false) {
        return {
          exitCode: 3,
          output: {
            ok: false,
            blocked: true,
            provider,
            toolName,
            reason: quotaPolicy.enabled
              ? `codex_quota indicó ordinaryUsageAllowed=false por debajo del umbral (${quotaPolicy.triggerUsedPercent} % usado); no se despacha ni se consume crédito. Avisa a @coordinator [blocked].`
              : 'codex_quota indicó ordinaryUsageAllowed=false con reinicio automático desactivado; no se despacha ni se consume crédito sin autorización del usuario. Avisa a @coordinator [blocked].',
            preQuota,
          },
        };
      }
    }

    let toolResult = null;
    let toolError = null;
    let postGuard = null;
    try {
      toolResult = await client.callTool(toolName, normalizedArgs);
    } catch (err) {
      toolError = err;
    } finally {
      if (needsQuotaGuard) {
        try {
          const postRes = await client.callTool('codex_quota', {});
          postQuota = postRes?.structuredContent ?? { ok: false, usedPercent: null, remainingPercent: null };
          try {
            appendQuotaLine(quotaLogPath, {
              timestamp: new Date().toISOString(),
              phase: 'post',
              toolName,
              ...postQuota,
            });
          } catch {
            /* conservar resultado y bloqueo aunque falle el registro en disco */
          }
          const postReadFailed =
            postQuota.usedPercent === null ||
            postQuota.usedPercent === undefined ||
            (!postQuota.ok && postQuota.ordinaryUsageAllowed !== false);
          if (postReadFailed) {
            postGuard = {
              blocked: true,
              reason: 'codex_quota post-turno falló; el turno ejecutado se conserva pero el siguiente despacho queda bloqueado. Avisa a @coordinator [blocked].',
            };
          } else if (needsQuotaReset(postQuota, quotaPolicy)) {
            const evaluated = await performSingleResetIfNeeded(postQuota, 'post');
            if (evaluated.resetPerformed || evaluated.blocked) {
              postGuard = evaluated;
              if (!resetInfo) resetInfo = evaluated;
            }
          } else if (postQuota.ordinaryUsageAllowed === false) {
            postGuard = {
              blocked: true,
              reason: 'codex_quota post-turno indicó ordinaryUsageAllowed=false; el turno ejecutado se conserva pero el siguiente despacho queda bloqueado. Avisa a @coordinator [blocked].',
            };
          }
        } catch (postErr) {
          try {
            appendQuotaLine(quotaLogPath, {
              timestamp: new Date().toISOString(),
              phase: 'post',
              toolName,
              ok: false,
              error: postErr instanceof Error ? postErr.message : String(postErr),
            });
          } catch {
            /* conservar resultado y bloqueo aunque falle el registro en disco */
          }
          postGuard = {
            blocked: true,
            reason: `Falló codex_quota post-turno (${postErr instanceof Error ? postErr.message : String(postErr)}). Avisa a @coordinator [blocked].`,
          };
        }
      }
    }

    const postBlocked = Boolean(postGuard?.blocked);
    if (toolError) {
      const errorMessage = toolError instanceof Error ? toolError.message : String(toolError);
      if (postBlocked) {
        return {
          exitCode: 3,
          output: {
            ok: false,
            blocked: true,
            reason: postGuard.reason,
            error: errorMessage,
            provider,
            toolName,
            args: redactArgsForOutput(normalizedArgs),
            result: null,
            text: '',
            ...(needsQuotaGuard ? { quota: { pre: preQuota, post: postQuota, ...(resetInfo ? { reset: resetInfo } : {}) } } : {}),
          },
        };
      }
      throw toolError;
    }

    const toolOk = !toolResult?.isError && toolResult?.structuredContent?.ok !== false;
    return {
      exitCode: postBlocked ? 3 : toolOk ? 0 : 1,
      output: {
        ok: toolOk && !postBlocked,
        ...(postBlocked ? { blocked: true, reason: postGuard.reason } : {}),
        provider,
        toolName,
        args: redactArgsForOutput(normalizedArgs),
        result: toolResult?.structuredContent ?? null,
        text: toolResult?.content?.[0]?.text ?? '',
        ...(needsQuotaGuard ? { quota: { pre: preQuota, post: postQuota, ...(resetInfo ? { reset: resetInfo } : {}) } } : {}),
      },
    };
  } finally {
    await client.close();
  }
}

function writeAndExit(stream, payload, code) {
  const drained = stream.write(payload);
  if (drained) {
    process.exit(code);
  } else {
    stream.once('drain', () => process.exit(code));
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    (process.platform === 'win32' &&
      import.meta.url.toLowerCase() === pathToFileURL(resolve(process.argv[1])).href.toLowerCase()));

if (isEntrypoint) {
  let invocation;
  try {
    invocation = parseCliInvocation(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  try {
    const { provider, toolName, rawArgsInput, projectRoot, access, autoResetEnabled, autoResetUsedPercent } = invocation;
    const rawArgs = parseJsonArgsOrFile(rawArgsInput);
    const { exitCode, output } = await runMcpCallCli({
      provider,
      toolName,
      rawArgs,
      projectRoot,
      access,
      autoResetEnabled,
      autoResetUsedPercent,
    });
    writeAndExit(process.stdout, `${JSON.stringify(output, null, 2)}\n`, exitCode);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    writeAndExit(process.stdout, `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`, 1);
  }
}
