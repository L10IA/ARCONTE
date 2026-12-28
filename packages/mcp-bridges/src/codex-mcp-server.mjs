import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  appendBoundedOutput,
  BRIDGE_VERSION,
  assertNativeExecutable,
  assertPlainCwd,
  connectionServer,
  resolveExecutable,
  BridgeError,
  buildCliEnv,
  terminateProcessTree,
  withCwdWriteLock,
} from './mcp-stdio.mjs';
import { assertWritableCwdOutsideGit, projectServer, startBridge } from './bridge-policy.mjs';

const SERVER_NAME = 'codex-local';
const ALLOWED_SANDBOXES = new Set(['read-only', 'workspace-write']);
const VALID_REASONING_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'ultra']);
const VALID_SERVICE_TIERS = new Set(['default', 'fast', 'flex']);
const DEFAULT_TIMEOUT_SEC = 240;
const MAX_TIMEOUT_SEC = 600;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

function assertNoSymlinksToFile(filePath) {
  const parsed = parse(filePath);
  const segments = filePath.slice(parsed.root.length).split(sep).filter(Boolean);
  let cursor = parsed.root;
  try {
    if (lstatSync(cursor).isSymbolicLink()) return false;
  } catch {
    return false;
  }
  for (const segment of segments) {
    cursor = resolve(cursor, segment);
    try {
      if (lstatSync(cursor).isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function validateCodexExePath(candidate) {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return null;
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//') || !isAbsolute(trimmed)) return null;
  const resolved = resolve(trimmed);
  if (resolved.startsWith('\\\\') || resolved.startsWith('//')) return null;
  if (!resolved.toLowerCase().endsWith(`${sep}codex.exe`)) {
    return null;
  }
  if (!existsSync(resolved) || !assertNoSymlinksToFile(resolved)) return null;
  try {
    const stat = lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const real = realpathSync(resolved);
    if (real.startsWith('\\\\') || real.startsWith('//')) return null;
    return resolved;
  } catch {
    return null;
  }
}

function unescapeTomlBasic(value) {
  return value.replace(/\\\\/g, '\\').replace(/\\"/g, '"');
}

/**
 * Reads `~/.codex/config.toml` strictly read-only to locate a verified newer
 * Codex Desktop CLI binary (`codex.exe`) without ever modifying user config.
 */
export function discoverCodexDesktopExecutable(homeDir = homedir()) {
  if (typeof homeDir !== 'string' || !homeDir.trim()) return null;
  const configPath = join(homeDir, '.codex', 'config.toml');
  try {
    if (!existsSync(configPath)) return null;
    const cfgStat = lstatSync(configPath);
    if (cfgStat.isSymbolicLink() || !cfgStat.isFile() || !assertNoSymlinksToFile(resolve(configPath))) {
      return null;
    }
    const content = readFileSync(configPath, 'utf8').split(/\r?\n/)
      .filter(line => !/^\s*#/.test(line)).join('\n');
    const candidates = [];

    for (const match of content.matchAll(/^[ \t]*CODEX_CLI_PATH[ \t]*=[ \t]*(?:'([^'\r\n]+)'|"([^"\r\n]+)")/gm)) {
      const raw = match[1] ?? (match[2] ? unescapeTomlBasic(match[2]) : '');
      if (raw) candidates.push(raw);
    }

    for (const match of content.matchAll(/^[ \t]*notify[ \t]*=[ \t]*\[\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)")/gm)) {
      const rawNotify = match[1] ?? (match[2] ? unescapeTomlBasic(match[2]) : '');
      const markerMatch = /^(.*?[\\/]+app[\\/]+resources)(?:[\\/]|$)/i.exec(rawNotify);
      if (markerMatch?.[1]) {
        candidates.push(join(markerMatch[1], 'codex.exe'));
      }
    }

    for (const candidate of candidates) {
      const validated = validateCodexExePath(candidate);
      if (validated) return validated;
    }
    return null;
  } catch {
    return null;
  }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function assertSafeCliValue(value, label) {
  if (typeof value !== 'string') {
    throw new BridgeError(`${label} debe ser texto.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || trimmed.startsWith('-') || /[\0\r\n]/.test(trimmed)) {
    throw new BridgeError(`${label} inválido.`);
  }
  return trimmed;
}

function assertEnumOption(value, allowed, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new BridgeError(`${label} inválido; valores permitidos: ${[...allowed].join(', ')}.`);
  }
  return value;
}

// Codex en workspace-write conserva la configuración del usuario (por ejemplo `[windows] sandbox`,
// que --ignore-user-config perdería), pero sin nada que ejecute código fuera del encargo: se apagan
// por nombre todos los MCP activos, `notify` y las mismas funciones que apaga
// packages/agents/src/codex-app-server.ts. multi_agent queda fuera porque codex_ask lo expone.
export const CODEX_DELEGATED_DISABLED_FEATURES = Object.freeze([
  'hooks', 'plugin_hooks', 'plugins', 'apps', 'browser_use', 'computer_use', 'in_app_browser', 'skill_search',
]);
const SAFE_MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_MCP_LIST_BYTES = 4 * 1024 * 1024;

// El perfil workspace-write se fija igual que en packages/agents/src/codex-app-server.ts, con la red
// apagada además: un .codex/config.toml de un proyecto de confianza podía ampliar writable_roots y
// Codex escribía fuera de la raíz (verificado en vivo con codex-cli 0.163.0).
export const CODEX_WORKSPACE_WRITE_SANDBOX_OVERRIDES = Object.freeze([
  'sandbox_workspace_write.writable_roots=[]',
  'sandbox_workspace_write.exclude_slash_tmp=true',
  'sandbox_workspace_write.exclude_tmpdir_env_var=true',
  'sandbox_workspace_write.network_access=false',
]);

// codex exec no carga las reglas .rules del usuario ni del proyecto: una regla `allow` del proyecto
// ejecutaba el comando fuera del sandbox (verificado en vivo). Se aplica en los dos modos. La opción
// solo existe en `exec`, no en `mcp list`.
export const CODEX_EXEC_ISOLATION_ARGS = Object.freeze(['--ignore-rules']);

// En solo lectura se ignora la configuración del usuario, pero un proyecto de confianza puede declarar
// `notify` o hooks en su .codex/config.toml. Son programas que Codex ejecuta fuera del sandbox, así que
// un turno de solo lectura tampoco los carga.
export const CODEX_READ_ONLY_ISOLATION_ARGS = Object.freeze([
  '--ignore-user-config',
  '-c', 'notify=[]',
  '--disable', 'hooks',
  '--disable', 'plugin_hooks',
  ...CODEX_EXEC_ISOLATION_ARGS,
]);

export function codexWorkspaceIsolationArgs(enabledMcpServers) {
  const overrides = [];
  for (const name of enabledMcpServers) {
    if (typeof name !== 'string' || !SAFE_MCP_SERVER_NAME.test(name)) {
      throw new BridgeError('Codex tiene un servidor MCP con un nombre que no se puede desactivar; no se ejecuta en workspace-write.');
    }
    overrides.push('-c', `mcp_servers.${name}.enabled=false`);
  }
  return [
    ...overrides,
    '-c', 'notify=[]',
    ...CODEX_WORKSPACE_WRITE_SANDBOX_OVERRIDES.flatMap(override => ['-c', override]),
    ...CODEX_DELEGATED_DISABLED_FEATURES.flatMap(feature => ['--disable', feature]),
  ];
}

/** Nombres de los MCP activos según `codex mcp list --json`; solo lee nombre y estado. */
export function parseEnabledCodexMcpServers(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout ?? '').trim());
  } catch {
    throw new BridgeError('codex mcp list no devolvió JSON válido.');
  }
  if (!Array.isArray(parsed)) throw new BridgeError('codex mcp list devolvió un formato inesperado.');
  const enabled = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') {
      throw new BridgeError('codex mcp list devolvió un servidor sin nombre.');
    }
    if (entry.enabled !== false) enabled.push(entry.name);
  }
  return enabled;
}

export function defaultListCodexMcpServers(executable, env, cwd, extraArgs = [], {
  spawnProcess = spawn,
  terminate = terminateProcessTree,
  timeoutMs = 20_000,
} = {}) {
  return new Promise((resolveList, rejectList) => {
    let settled = false;
    let stdout = '';
    let size = 0;
    const child = spawnProcess(executable, ['-C', cwd, ...extraArgs, 'mcp', 'list', '--json'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        // Por tiempo agotado o por exceso de salida el proceso sigue vivo: se termina su árbol y el
        // rechazo espera a que termine, para que nadie siga adelante con el listado aún en marcha.
        if (child.exitCode === null && child.signalCode === null) {
          void Promise.resolve().then(() => terminate(child)).catch(() => {}).finally(() => rejectList(error));
        } else {
          rejectList(error);
        }
      } else {
        resolveList(value);
      }
    };
    const timer = setTimeout(() => finish(new BridgeError('Tiempo agotado al listar los MCP de Codex.')), timeoutMs);
    child.stdout?.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_MCP_LIST_BYTES) finish(new BridgeError('La lista de MCP de Codex es demasiado grande.'));
      else stdout += chunk;
    });
    child.stderr?.on('data', () => {});
    child.on('error', () => finish(new BridgeError('No se pudo listar los MCP de Codex.')));
    child.on('close', code => {
      if (code !== 0) return finish(new BridgeError('codex mcp list terminó con error.'));
      try {
        finish(null, parseEnabledCodexMcpServers(stdout));
      } catch (error) {
        finish(error);
      }
    });
  });
}

function buildCodexFeatureArgs({ reasoningEffort, serviceTier, multiAgent = false }) {
  const args = [];
  if (reasoningEffort !== undefined) {
    args.push('-c', `model_reasoning_effort="${reasoningEffort}"`);
  }
  if (serviceTier !== undefined) {
    args.push('-c', `service_tier="${serviceTier}"`);
  }
  if (multiAgent === true) {
    args.push('--enable', 'multi_agent');
  }
  return args;
}

function normalizeTimeoutMs(timeoutSec) {
  if (timeoutSec === undefined) return DEFAULT_TIMEOUT_SEC * 1000;
  if (typeof timeoutSec !== 'number' || !Number.isFinite(timeoutSec) || timeoutSec < 1 || timeoutSec > MAX_TIMEOUT_SEC) {
    throw new BridgeError(`timeoutSec debe estar entre 1 y ${MAX_TIMEOUT_SEC} segundos.`);
  }
  return Math.round(timeoutSec * 1000);
}

function parseVisibleModels(rawResult) {
  const rawList = Array.isArray(rawResult?.data)
    ? rawResult.data
    : Array.isArray(rawResult?.models)
      ? rawResult.models
      : [];
  const all = rawList
    .map(item => {
      const obj = isPlainObject(item) ? item : {};
      const id = typeof obj.id === 'string' ? obj.id : typeof obj.model === 'string' ? obj.model : '';
      const model = typeof obj.model === 'string' ? obj.model : id;
      const displayName = typeof obj.displayName === 'string' ? obj.displayName : undefined;
      return {
        id,
        model,
        isDefault: obj.isDefault === true,
        hidden: obj.hidden === true,
        ...(displayName ? { displayName } : {}),
      };
    })
    .filter(entry => entry.id.length > 0 || entry.model.length > 0);
  const visible = all.filter(entry => !entry.hidden);
  return { all, visible };
}

export function resolveCompatibleCodexModel(configuredModel, modelListResult) {
  const { all, visible } = parseVisibleModels(modelListResult);
  const configured = typeof configuredModel === 'string' && configuredModel.trim() ? configuredModel.trim() : null;
  if (configured && all.some(entry => entry.id === configured || entry.model === configured)) {
    return {
      configuredModel: configured,
      effectiveDefaultModel: configured,
      visibleModels: visible,
    };
  }
  const preferred =
    visible.find(entry => entry.isDefault) ??
    all.find(entry => entry.isDefault) ??
    visible[0] ??
    all[0] ??
    null;
  return {
    configuredModel: configured,
    effectiveDefaultModel: preferred ? (preferred.model || preferred.id) : configured,
    visibleModels: visible,
  };
}

function parseCodexJsonl(stdoutText) {
  let sessionId = null;
  const messages = [];

  for (const rawLine of String(stdoutText ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isPlainObject(evt)) continue;
    if (evt.type === 'thread.started' && typeof evt.thread_id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(evt.thread_id)) {
      sessionId = evt.thread_id.trim();
    } else if (evt.type === 'item.completed' && isPlainObject(evt.item)) {
      if (evt.item.type === 'agent_message' && typeof evt.item.text === 'string' && evt.item.text.trim()) {
        messages.push(evt.item.text);
      }
    }
  }

  return { sessionId, messages };
}

async function defaultReadCliVersion(executable, env, cwd, spawnProcess = spawn, terminate = terminateProcessTree) {
  return new Promise(resolveVersion => {
    let stdout = '';
    let settled = false;
    const child = spawnProcess(executable, ['--version'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      try { await terminate(child); } catch { /* mejor esfuerzo */ }
      resolveVersion(null);
    }, 5000);
    child.stderr.resume();
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (stdout.length < 4096) stdout += chunk.slice(0, 4096 - stdout.length);
    });
    child.once('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveVersion(null);
    });
    child.once('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const firstLine = stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean) ?? null;
      resolveVersion(firstLine);
    });
  });
}

function formatResetsAt(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim().slice(0, 64);
  }
  return null;
}

function formatWindowLabel(mins, rateLimits) {
  if (mins === 300) return '5h';
  if (mins === 10080) return 'weekly';
  if (typeof mins === 'number' && Number.isInteger(mins) && mins > 0) return `${mins}m`;
  const rawName = typeof rateLimits?.limitName === 'string' && rateLimits.limitName.trim()
    ? rateLimits.limitName.trim()
    : typeof rateLimits?.limitId === 'string' && rateLimits.limitId.trim()
      ? rateLimits.limitId.trim()
      : null;
  return rawName;
}

export function normalizeRateLimitsSummary(rateLimitsRes) {
  const root = isPlainObject(rateLimitsRes) ? rateLimitsRes : {};
  const buckets = [];
  for (const candidate of [root.rateLimits, root.rate_limits]) {
    if (isPlainObject(candidate)) buckets.push(candidate);
  }
  for (const mapObj of [root.rateLimitsByLimitId, root.rate_limits_by_limit_id]) {
    if (isPlainObject(mapObj)) {
      for (const entry of Object.values(mapObj)) {
        if (isPlainObject(entry)) buckets.push(entry);
      }
    }
  }

  let chosen = null;
  let chosenBucket = null;
  let maxUsed = -1;
  for (const bucket of buckets) {
    for (const win of [bucket.primary, bucket.secondary]) {
      if (!isPlainObject(win)) continue;
      const raw = win.usedPercent ?? win.used_percent;
      const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : null;
      if (chosen === null || (num !== null && num > maxUsed)) {
        chosen = win;
        chosenBucket = bucket;
        if (num !== null) maxUsed = num;
      }
    }
  }

  const rawUsed = chosen?.usedPercent ?? chosen?.used_percent;
  const usedPercent = typeof rawUsed === 'number' && Number.isFinite(rawUsed)
    ? Math.max(0, Math.min(100, rawUsed))
    : null;
  const rawRemaining = usedPercent !== null ? Math.max(0, Math.min(100, 100 - usedPercent)) : null;
  const remainingPercent = rawRemaining !== null ? Number(rawRemaining.toFixed(2)) : null;
  const mins = chosen?.windowDurationMins ?? chosen?.window_minutes;
  const windowLabel = formatWindowLabel(mins, chosenBucket ?? {});
  const resetsAt = formatResetsAt(chosen?.resetsAt ?? chosen?.resets_at);
  const shouldReset = rawRemaining !== null && rawRemaining <= 1;
  const ordinaryUsageAllowed = typeof root.ordinaryUsageAllowed === 'boolean'
    ? root.ordinaryUsageAllowed
    : typeof root.ordinary_usage_allowed === 'boolean'
      ? root.ordinary_usage_allowed
      : null;
  return {
    usedPercent,
    remainingPercent,
    windowLabel,
    resetsAt,
    shouldReset,
    ordinaryUsageAllowed,
  };
}

function runAppServerSession(executable, env, cwd, onReady, { spawnProcess = spawn, terminate = terminateProcessTree } = {}) {
  return new Promise((resolveProbe, rejectProbe) => {
    const child = spawnProcess(executable, ['app-server', '--listen', 'stdio://'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let buffer = '';
    let settled = false;
    const pending = new Map();

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const req of pending.values()) {
        req.reject(err ?? new Error('Sonda app-server finalizada.'));
      }
      pending.clear();
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      if (err) rejectProbe(err);
      else resolveProbe(value);
    };

    const timer = setTimeout(async () => {
      try { await terminate(child); } catch { /* mejor esfuerzo */ }
      finish(new Error('Tiempo agotado al consultar codex app-server.'));
    }, 15000);

    let seq = 0;
    const send = payload => {
      if (!settled) {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      }
    };
    const request = (method, params) => {
      const id = ++seq;
      return new Promise((resolveReq, rejectReq) => {
        pending.set(id, { resolve: resolveReq, reject: rejectReq });
        send({ id, method, params });
      });
    };

    child.stderr.resume();
    child.stdin.on('error', error => finish(error));
    child.once('error', err => finish(err));
    child.once('exit', code => {
      if (!settled) {
        finish(new Error(`codex app-server terminó inesperadamente (exit=${code ?? 'null'}).`));
      }
    });
    child.stdout.setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_BUFFER_BYTES) {
        finish(new Error('La respuesta de la sonda Codex excedió el límite permitido.'));
        return;
      }
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error('Falló una consulta a codex app-server.'));
          } else {
            entry.resolve(isPlainObject(msg.result) ? msg.result : {});
          }
        }
      }
    });

    (async () => {
      await request('initialize', {
        clientInfo: { name: 'arconte-mcp', title: 'ARCONTE MCP', version: BRIDGE_VERSION },
        capabilities: { experimentalApi: true },
      });
      send({ method: 'initialized' });
      const result = await onReady({ request, send });
      finish(null, result);
    })().catch(err => finish(err));
  });
}

export async function defaultProbeAppServer(executable, env, cwd, { spawnProcess = spawn, terminate = terminateProcessTree } = {}) {
  const cliVersionPromise = defaultReadCliVersion(executable, env, cwd, spawnProcess, terminate);
  const probePromise = runAppServerSession(
    executable,
    env,
    cwd,
    async ({ request }) => {
      const [accountRes, configRes, modelListRes] = await Promise.all([
        request('account/read', { refreshToken: false }),
        request('config/read', { cwd }),
        request('model/list', {}).catch(() => ({ data: [] })),
      ]);
      const account = isPlainObject(accountRes.account) ? accountRes.account : {};
      const config = isPlainObject(configRes.config) ? configRes.config : {};
      const modelResolution = resolveCompatibleCodexModel(config.model, modelListRes);
      return {
        account: { type: account.type === 'chatgpt' ? 'chatgpt' : null },
        ...modelResolution,
      };
    },
    { spawnProcess, terminate },
  );

  const [cliVersion, probeData] = await Promise.all([cliVersionPromise, probePromise]);
  return {
    cliVersion,
    ...probeData,
  };
}

export async function defaultReadRateLimits(executable, env, cwd, { spawnProcess = spawn, terminate = terminateProcessTree } = {}) {
  const cliVersionPromise = defaultReadCliVersion(executable, env, cwd, spawnProcess, terminate);
  const limitsPromise = runAppServerSession(
    executable,
    env,
    cwd,
    async ({ request }) => request('account/rateLimits/read', {}),
    { spawnProcess, terminate },
  );
  const [cliVersion, rateLimitsRes] = await Promise.all([cliVersionPromise, limitsPromise]);
  return { cliVersion, rateLimitsRes };
}

export async function consumeCodexUsageReset(
  executable,
  env,
  cwd,
  { spawnProcess = spawn, terminate = terminateProcessTree, idempotencyKey = randomUUID() } = {},
) {
  return runAppServerSession(
    executable,
    env,
    cwd,
    async ({ request }) => {
      const preLimits = await request('account/rateLimits/read', {});
      const preSummary = normalizeRateLimitsSummary(preLimits);
      if (preSummary.usedPercent === null) {
        return {
          ok: false,
          outcome: 'unreadableQuota',
          reason: 'No se pudo leer usedPercent antes del canje; no se consume crédito.',
          preSummary,
        };
      }
      if (!preSummary.shouldReset) {
        if (preSummary.ordinaryUsageAllowed !== false) {
          return {
            ok: true,
            alreadyRecovered: true,
            outcome: 'skippedAboveThreshold',
            ordinaryUsageAllowed: preSummary.ordinaryUsageAllowed,
            preSummary,
            postSummary: preSummary,
          };
        }
        return {
          ok: false,
          outcome: 'notEligibleForReset',
          reason: 'La cuota supera el 1 % con ordinaryUsageAllowed=false; no se consume crédito.',
          ordinaryUsageAllowed: preSummary.ordinaryUsageAllowed,
          preSummary,
        };
      }
      const resetCredits = isPlainObject(preLimits.rateLimitResetCredits) ? preLimits.rateLimitResetCredits : {};
      const credits = Array.isArray(resetCredits.credits) ? resetCredits.credits : [];
      const availableCredit = credits.find(c => isPlainObject(c) && c.status === 'available' && typeof c.id === 'string' && c.id.trim());
      const hasAvailableCount = typeof resetCredits.availableCount === 'number' && resetCredits.availableCount > 0;
      if (!availableCredit && !hasAvailableCount) {
        return {
          ok: false,
          outcome: 'noCredit',
          reason: 'No hay créditos gratuitos de reinicio disponibles en la cuenta.',
          preSummary,
        };
      }
      const consumeRes = await request('account/rateLimitResetCredit/consume', {
        idempotencyKey,
        creditId: availableCredit ? availableCredit.id : null,
      });
      const outcome = typeof consumeRes?.outcome === 'string' ? consumeRes.outcome : null;
      const postLimits = await request('account/rateLimits/read', {});
      const postSummary = normalizeRateLimitsSummary(postLimits);
      const ordinaryUsageAllowed = postSummary.ordinaryUsageAllowed === true;
      const validOutcome = outcome === 'reset' || outcome === 'alreadyRedeemed';
      return {
        ok: validOutcome && postSummary.usedPercent === 0 && ordinaryUsageAllowed,
        outcome,
        ordinaryUsageAllowed,
        creditId: availableCredit ? availableCredit.id : null,
        idempotencyKey,
        preSummary,
        postSummary,
      };
    },
    { spawnProcess, terminate },
  );
}

export function validateCodexCallArgs(toolName, rawArgs, projectRoot) {
  const args = isPlainObject(rawArgs) ? rawArgs : {};
  const allowedKeys = toolName === 'codex_ask'
    ? new Set(['cwd', 'prompt', 'model', 'reasoningEffort', 'serviceTier', 'multiAgent', 'sandbox', 'sessionId', 'ephemeral', 'timeoutSec'])
    : toolName === 'codex_review'
      ? new Set(['cwd', 'prompt', 'base', 'uncommitted', 'model', 'reasoningEffort', 'serviceTier', 'timeoutSec'])
      : null;
  if (!allowedKeys) return args;

  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) {
      throw new BridgeError('Argumento no admitido por esta herramienta.');
    }
  }
  const targetCwd = args.cwd !== undefined ? assertPlainCwd(args.cwd) : assertPlainCwd(projectRoot);
  if (projectRoot) {
    const realRoot = realpathSync.native(assertPlainCwd(projectRoot));
    const realCwd = realpathSync.native(targetCwd);
    const rel = relative(realRoot, realCwd);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new BridgeError('La carpeta está fuera del proyecto autorizado.');
    }
  }
  if (toolName === 'codex_ask') {
    if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.includes('\0')) {
      throw new BridgeError('prompt es obligatorio y no puede estar vacío.');
    }
    if (args.sandbox !== undefined && !ALLOWED_SANDBOXES.has(args.sandbox)) {
      throw new BridgeError('Sandbox inválido. Usa read-only o workspace-write.');
    }
    if (args.multiAgent !== undefined && typeof args.multiAgent !== 'boolean') {
      throw new BridgeError('multiAgent debe ser booleano.');
    }
    if (args.ephemeral !== undefined && typeof args.ephemeral !== 'boolean') {
      throw new BridgeError('ephemeral debe ser booleano.');
    }
    if (args.sessionId !== undefined) {
      assertSafeCliValue(args.sessionId, 'sessionId');
    }
  } else if (toolName === 'codex_review') {
    if (args.uncommitted !== undefined && typeof args.uncommitted !== 'boolean') {
      throw new BridgeError('uncommitted debe ser booleano.');
    }
    if (args.uncommitted && args.base) {
      throw new BridgeError('Especifica uncommitted o base, no ambos a la vez.');
    }
    if (args.base !== undefined) {
      assertSafeCliValue(args.base, 'base');
    }
    if (args.prompt !== undefined && (typeof args.prompt !== 'string' || args.prompt.includes('\0'))) {
      throw new BridgeError('prompt debe ser texto válido.');
    }
  }
  if (args.model !== undefined) {
    assertSafeCliValue(args.model, 'model');
  }
  assertEnumOption(args.reasoningEffort, VALID_REASONING_EFFORTS, 'reasoningEffort');
  assertEnumOption(args.serviceTier, VALID_SERVICE_TIERS, 'serviceTier');
  normalizeTimeoutMs(args.timeoutSec);
  return args;
}

export async function defaultRunCodexExec({ executable, args, cwd, prompt, env, timeoutMs, tmpOutFile, spawnProcess = spawn, terminate = terminateProcessTree, onSpawn }) {
  const startedAt = Date.now();
  return new Promise((resolveExec, rejectExec) => {
    const child = spawnProcess(assertNativeExecutable(executable), args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    try {
      onSpawn?.(child.pid);
    } catch (error) {
      child.once('error', () => {});
      child.stdin?.on('error', () => {});
      void Promise.resolve().then(() => terminate(child)).catch(() => {}).finally(() => rejectExec(error));
      return;
    }

    const stdout = { text: '', bytes: 0, truncated: false };
    const stderr = { text: '', bytes: 0, truncated: false };
    let settled = false;

    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      let treeTerminated = false;
      try { treeTerminated = (await terminate(child)) !== false; } catch { /* mejor esfuerzo */ }
      resolveExec({ exitCode: 124, stdout: stdout.text, stderr: stderr.text,
        durationMs: Date.now() - startedAt, timedOut: true, outputFileText: '',
        truncated: stdout.truncated || stderr.truncated, treeTerminated });
    }, timeoutMs);

    child.stdout.setEncoding('utf8').on('data', chunk => {
      appendBoundedOutput(stdout, chunk, MAX_BUFFER_BYTES);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      appendBoundedOutput(stderr, chunk, MAX_BUFFER_BYTES);
    });
    child.stdin.on('error', () => {
      /* Process may exit before reading full stdin; handled on close. */
    });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectExec(error);
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let outputFileText = '';
      let fileTruncated = false;
      if (tmpOutFile && existsSync(tmpOutFile)) {
        let fd;
        try {
          fd = openSync(tmpOutFile, 'r');
          const buf = Buffer.alloc(MAX_BUFFER_BYTES + 1);
          let bytesRead = 0;
          while (bytesRead < buf.length) {
            const count = readSync(fd, buf, bytesRead, buf.length - bytesRead, bytesRead);
            if (count === 0) break;
            bytesRead += count;
          }
          fileTruncated = bytesRead > MAX_BUFFER_BYTES;
          outputFileText = buf.subarray(0, Math.min(bytesRead, MAX_BUFFER_BYTES)).toString('utf8');
        } catch {
          outputFileText = '';
        } finally {
          if (fd !== undefined) closeSync(fd);
        }
      }
      resolveExec({
        exitCode: typeof code === 'number' ? code : -1,
        stdout: stdout.text,
        stderr: stderr.text,
        durationMs: Date.now() - startedAt,
        timedOut: false,
        outputFileText,
        truncated: stdout.truncated || stderr.truncated || fileTruncated,
      });
    });

    if (typeof prompt === 'string' && prompt.length > 0) {
      child.stdin.write(prompt);
    }
    child.stdin.end();
  });
}

function buildReviewArgs({ cwd, model, uncommitted, base, hasPrompt, tmpOutFile, reasoningEffort, serviceTier }) {
  if (uncommitted && base) {
    throw new BridgeError('Especifica uncommitted o base, no ambos a la vez.');
  }

  const featureArgs = buildCodexFeatureArgs({ reasoningEffort, serviceTier });

  // Clap en codex exec review rechaza combinar --uncommitted o --base con [PROMPT].
  // Si llegan instrucciones personalizadas junto con uncommitted/base, usamos codex exec read-only.
  if (hasPrompt && (uncommitted || base)) {
    return {
      useGenericExec: true,
      args: [
        'exec',
        '-C',
        cwd,
        '-s',
        'read-only',
        ...(model ? ['-m', model] : []),
        ...featureArgs,
        ...CODEX_READ_ONLY_ISOLATION_ARGS,
        '--skip-git-repo-check',
        '--ephemeral',
        '--json',
        '-o',
        tmpOutFile,
        '-',
      ],
    };
  }

  const args = [
    'exec',
    '-C',
    cwd,
    '-s',
    'read-only',
    ...CODEX_READ_ONLY_ISOLATION_ARGS,
    'review',
    ...(model ? ['-m', model] : []),
    ...featureArgs,
    '--skip-git-repo-check',
    '--ephemeral',
    '--json',
    '-o',
    tmpOutFile,
  ];

  if (hasPrompt) {
    args.push('-');
  } else if (base) {
    args.push('--base', base);
  } else {
    args.push('--uncommitted');
  }

  return { useGenericExec: false, args };
}

export function createCodexMcpServer(options = {}) {
  const { policy } = options;
  if (!policy) return connectionServer(SERVER_NAME);
  const getBaseEnv = () => options.baseEnv ?? process.env;
  const getCleanEnv = () => buildCliEnv(getBaseEnv());
  const getDefaultCwd = () => policy.root;

  const resolveCodexBin = () => {
    if (options.resolveCodex) {
      const candidate = options.resolveCodex();
      return candidate ? assertNativeExecutable(candidate) : null;
    }
    if (typeof options.executable === 'string' && options.executable.trim()) {
      return assertNativeExecutable(options.executable);
    }
    const env = getBaseEnv();
    const envCodexBin = typeof env.CODEX_BIN === 'string' ? env.CODEX_BIN.trim() : '';
    const desktopExe = discoverCodexDesktopExecutable(options.homeDir ?? homedir());
    const localAppData = env.LOCALAPPDATA ?? '';
    const candidatePaths = [
      ...(localAppData ? [join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')] : []),
      ...(desktopExe ? [desktopExe] : []),
    ];
    if (envCodexBin) {
      const verifiedEnv = resolveExecutable('', [envCodexBin], [], env);
      if (verifiedEnv) return policy.installedExecutable(verifiedEnv);
    }
    return policy.installedExecutable(resolveExecutable('', candidatePaths, ['codex.exe', 'codex'], env));
  };

  const probeFn = options.probeCodex ?? ((exe, env, cwd) => defaultProbeAppServer(exe, env, cwd, {
    spawnProcess: options.spawnProcess, terminate: options.terminateProcessTree,
  }));
  const quotaFn = options.probeQuota ?? ((exe, env, cwd) => defaultReadRateLimits(exe, env, cwd, {
    spawnProcess: options.spawnProcess, terminate: options.terminateProcessTree,
  }));
  const execFn = options.runCodexExec ?? (params => defaultRunCodexExec({
    ...params, spawnProcess: options.spawnProcess, terminate: options.terminateProcessTree,
  }));
  const listMcpFn = options.listCodexMcpServers ?? ((exe, env, cwd, extraArgs) => defaultListCodexMcpServers(exe, env, cwd, extraArgs, {
    spawnProcess: options.spawnProcess, terminate: options.terminateProcessTree,
  }));

  // Primero se listan los MCP con notify, hooks y plugins ya apagados: los que aporta un plugin
  // desaparecen con él y no admiten anulación por nombre (Codex rechaza toda la configuración si se
  // intenta; verificado con codex-cli 0.163.0). Los que siguen activos (configuración del usuario o
  // del proyecto) se apagan por nombre y se vuelve a listar con las mismas anulaciones: si alguno
  // sigue activo (por ejemplo, uno administrado que no admite anulación), no se ejecuta.
  async function workspaceWriteIsolation(executablePath, cleanEnv, cwd) {
    const remaining = await listMcpFn(executablePath, cleanEnv, cwd, codexWorkspaceIsolationArgs([]));
    const isolation = codexWorkspaceIsolationArgs(remaining);
    const stillEnabled = await listMcpFn(executablePath, cleanEnv, cwd, isolation);
    if (stillEnabled.length > 0) {
      throw new BridgeError(`Codex mantiene MCP activos (${stillEnabled.length}) pese al aislamiento; no se ejecuta en workspace-write.`);
    }
    return isolation;
  }

  function parseValidCliVersion(version) {
    return typeof version === 'string' && /^(?:codex-cli )?\d+\.\d+\.\d+(?:-[a-z0-9][a-z0-9.-]*)?$/i.test(version)
      ? version
      : null;
  }

  async function readQuotaSafe(cwd, executablePath = resolveCodexBin(), cleanEnv = getCleanEnv()) {
    if (!executablePath) {
      return {
        ok: false,
        cliVersion: null,
        usedPercent: null,
        remainingPercent: null,
        windowLabel: null,
        resetsAt: null,
        shouldReset: false,
        ordinaryUsageAllowed: null,
      };
    }
    try {
      const probe = await quotaFn(executablePath, cleanEnv, policy.authorize(cwd));
      const cliVersion = parseValidCliVersion(probe?.cliVersion);
      const hasStructuredLimits = isPlainObject(probe?.rateLimitsRes) ||
        isPlainObject(probe?.rateLimits) ||
        isPlainObject(probe?.rate_limits) ||
        isPlainObject(probe?.rateLimitsByLimitId) ||
        isPlainObject(probe?.rate_limits_by_limit_id);
      const summary = hasStructuredLimits
        ? normalizeRateLimitsSummary(probe.rateLimitsRes ?? probe)
        : normalizeRateLimitsSummary({
            ordinaryUsageAllowed: probe?.ordinaryUsageAllowed,
            ordinary_usage_allowed: probe?.ordinary_usage_allowed,
            rateLimits: { primary: probe },
          });
      return {
        ok: summary.usedPercent !== null && summary.ordinaryUsageAllowed !== false,
        cliVersion,
        ...summary,
      };
    } catch {
      return {
        ok: false,
        cliVersion: null,
        usedPercent: null,
        remainingPercent: null,
        windowLabel: null,
        resetsAt: null,
        shouldReset: false,
        ordinaryUsageAllowed: null,
      };
    }
  }

  async function probeSafe(cwd, executablePath = resolveCodexBin(), cleanEnv = getCleanEnv()) {
    if (!executablePath) {
      return {
        executablePath: null,
        cliVersion: null,
        account: { type: null },
        configuredModel: null,
        effectiveDefaultModel: null,
        visibleModels: [],
        error: 'No se localizó codex.exe en CODEX_BIN, ruta estándar ni PATH.',
      };
    }
    try {
      const probe = await probeFn(executablePath, cleanEnv, policy.authorize(cwd));
      const modelResolution =
        Array.isArray(probe?.visibleModels) && probe.effectiveDefaultModel !== undefined
          ? {
              configuredModel: probe.configuredModel ?? null,
              effectiveDefaultModel: probe.effectiveDefaultModel ?? null,
              visibleModels: probe.visibleModels,
            }
          : resolveCompatibleCodexModel(probe?.configuredModel ?? null, probe?.modelList ?? probe?.models ?? {});
      const version = probe?.cliVersion;
      return {
        executablePath,
        cliVersion: parseValidCliVersion(version),
        account: { type: probe?.account?.type === 'chatgpt' ? 'chatgpt' : null },
        ...modelResolution,
        error: null,
      };
    } catch {
      return {
        executablePath,
        cliVersion: null,
        account: { type: null },
        configuredModel: null,
        effectiveDefaultModel: null,
        visibleModels: [],
        error: 'No se pudo consultar la instalación de Codex.',
      };
    }
  }

  const tools = [
    {
      name: 'codex_status',
      description: 'Inspecciona la instalación local de Codex CLI, cuenta ChatGPT y modelo efectivo sin consumir tokens.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async () => {
        const probe = await probeSafe(getDefaultCwd());
        const ok = Boolean(probe.executablePath && !probe.error && probe.account.type);
        const structuredContent = {
          ok,
          available: Boolean(probe.executablePath),
          cliVersion: probe.cliVersion,
          configuredModel: probe.configuredModel,
          effectiveDefaultModel: probe.effectiveDefaultModel,
          supportedModelCount: probe.visibleModels.length,
          ...(probe.error ? { error: probe.error } : {}),
        };
        return {
          text: ok
            ? [
                `Codex ${probe.cliVersion ?? 'disponible'}.`,
                `Modelo configurado: ${probe.configuredModel ?? 'n/a'} | Modelo efectivo: ${probe.effectiveDefaultModel ?? 'predeterminado'} | Modelos compatibles: ${probe.visibleModels.length}`,
              ].join('\n')
            : `Codex no disponible: ${probe.error ?? 'cuenta no verificada'}`,
          structuredContent,
          isError: !ok,
        };
      },
    },
    {
      name: 'codex_models',
      description: 'Lista los modelos compatibles reportados por codex app-server model/list sin consumir tokens.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async () => {
        const probe = await probeSafe(getDefaultCwd());
        const ok = Boolean(probe.executablePath && !probe.error);
        const models = probe.visibleModels.map(m => ({
          id: m.id,
          model: m.model,
          isDefault: Boolean(m.isDefault),
          ...(m.displayName ? { displayName: m.displayName } : {}),
        }));
        const structuredContent = {
          ok,
          configuredModel: probe.configuredModel,
          effectiveDefaultModel: probe.effectiveDefaultModel,
          models,
          ...(probe.error ? { error: probe.error } : {}),
        };
        const modelLines = models.map(
          m => `- ${m.model}${m.displayName ? ` (${m.displayName})` : ''}${m.isDefault ? ' · default' : ''}`,
        );
        return {
          text: ok
            ? [
                `${models.length} modelo(s) compatibles (configurado: ${probe.configuredModel ?? 'n/a'}, predeterminado efectivo: ${probe.effectiveDefaultModel ?? 'n/a'}):`,
                ...modelLines,
              ].join('\n')
            : `No se pudieron listar modelos de Codex: ${probe.error}`,
          structuredContent,
          isError: !ok,
        };
      },
    },
    {
      name: 'codex_quota',
      description: 'Consulta las cuotas y límites de uso de Codex mediante codex app-server sin consumir tokens.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async () => {
        const quota = await readQuotaSafe(getDefaultCwd());
        return {
          text: quota.ok
            ? `Cuota Codex (${quota.windowLabel ?? 'n/a'}): ${quota.usedPercent}% usada, ${quota.remainingPercent}% restante${quota.resetsAt ? `, reinicia ${quota.resetsAt}` : ''}${quota.shouldReset ? ' [shouldReset]' : ''}.`
            : 'No se pudo consultar la cuota actual de Codex.',
          structuredContent: quota,
          isError: !quota.ok,
        };
      },
    },
    {
      name: 'codex_ask',
      description: 'Consulta Codex con cuenta ChatGPT y prompt por stdin. En read-only se ignora la configuración del usuario y se apagan notify y hooks, pero los MCP de proyecto o administrados aún pueden ejecutarse fuera del sandbox. En workspace-write se apagan por nombre todos los MCP activos, notify, hooks y plugins, y no se ejecuta si alguno sigue activo.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Ruta absoluta real del directorio de trabajo (sin symlinks).' },
          prompt: { type: 'string', description: 'Instrucción enviada por stdin.' },
          model: { type: 'string', description: 'Modelo opcional a usar.' },
          reasoningEffort: {
            type: 'string',
            enum: ['low', 'medium', 'high', 'xhigh', 'ultra'],
            description: 'Nivel de razonamiento (-c model_reasoning_effort="<v>").',
          },
          serviceTier: {
            type: 'string',
            enum: ['default', 'fast', 'flex'],
            description: 'Nivel de velocidad/servicio (-c service_tier="<v>").',
          },
          multiAgent: {
            type: 'boolean',
            description: 'Habilita --enable multi_agent cuando es true.',
          },
          sandbox: {
            type: 'string',
            enum: ['read-only', 'workspace-write'],
            default: 'read-only',
          },
          sessionId: { type: 'string', description: 'ID de sesión previo para continuar con codex exec resume.' },
          ephemeral: { type: 'boolean', default: false },
          timeoutSec: { type: 'number', minimum: 1, maximum: MAX_TIMEOUT_SEC, default: DEFAULT_TIMEOUT_SEC },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      handler: async args => {
        const safeCwd = assertPlainCwd(args.cwd);
        if (typeof args.prompt !== 'string' || !args.prompt.trim()) {
          throw new BridgeError('prompt es obligatorio y no puede estar vacío.');
        }
        const sandbox = args.sandbox ?? 'read-only';
        if (!ALLOWED_SANDBOXES.has(sandbox)) {
          throw new BridgeError('Sandbox inválido. Usa read-only o workspace-write.');
        }
        const reasoningEffort = assertEnumOption(args.reasoningEffort, VALID_REASONING_EFFORTS, 'reasoningEffort');
        const serviceTier = assertEnumOption(args.serviceTier, VALID_SERVICE_TIERS, 'serviceTier');
        if (args.multiAgent !== undefined && typeof args.multiAgent !== 'boolean') {
          throw new BridgeError('multiAgent debe ser booleano.');
        }
        const multiAgent = args.multiAgent ?? false;
        const timeoutMs = normalizeTimeoutMs(args.timeoutSec);
        if (args.ephemeral !== undefined && typeof args.ephemeral !== 'boolean') {
          throw new BridgeError('ephemeral debe ser booleano.');
        }
        const ephemeral = args.ephemeral ?? false;
        const sessionId =
          args.sessionId !== undefined && args.sessionId !== null && args.sessionId !== ''
            ? assertSafeCliValue(args.sessionId, 'sessionId')
            : null;
        const explicitModel =
          args.model !== undefined && args.model !== null && args.model !== ''
            ? assertSafeCliValue(args.model, 'model')
            : null;

        const executablePath = resolveCodexBin();
        if (!executablePath) {
          throw new BridgeError('No se localizó codex.exe en el equipo.');
        }

        const cleanEnv = getCleanEnv();
        const featureArgs = buildCodexFeatureArgs({ reasoningEffort, serviceTier, multiAgent });
        const run = async lock => {
          if (!ephemeral) policy.prepareSession('codex');
          const probe = await probeSafe(safeCwd, executablePath, cleanEnv);
          if (probe.error || probe.account.type !== 'chatgpt') {
            throw new BridgeError('Se requiere una cuenta ChatGPT verificada antes de ejecutar Codex.');
          }
          const selectedModel = explicitModel ?? probe.effectiveDefaultModel;
          const cwd = policy.authorize(safeCwd);
          if (sandbox !== 'read-only') assertWritableCwdOutsideGit(cwd);
          const isolationArgs = sandbox === 'read-only'
            ? [...CODEX_READ_ONLY_ISOLATION_ARGS]
            : [...await workspaceWriteIsolation(executablePath, cleanEnv, cwd), ...CODEX_EXEC_ISOLATION_ARGS];
          const tmpOutFile = policy.outputFile();
          const execArgs = sessionId
            ? [
                'exec',
                '-C',
                cwd,
                '-s',
                sandbox,
                ...isolationArgs,
                'resume',
                ...(selectedModel ? ['-m', selectedModel] : []),
                ...featureArgs,
                '--skip-git-repo-check',
                ...(ephemeral ? ['--ephemeral'] : []),
                '--json',
                '-o',
                tmpOutFile,
                sessionId,
                '-',
              ]
            : [
                'exec',
                '-C',
                cwd,
                '-s',
                sandbox,
                ...(selectedModel ? ['-m', selectedModel] : []),
                ...featureArgs,
                ...isolationArgs,
                '--skip-git-repo-check',
                ...(ephemeral ? ['--ephemeral'] : []),
                '--json',
                '-o',
                tmpOutFile,
                '-',
              ];
          try {
            const outcome = await execFn({
              executable: executablePath,
              args: execArgs,
              cwd,
              prompt: args.prompt,
              env: cleanEnv,
              timeoutMs,
              tmpOutFile,
              onSpawn: lock?.registerChild,
            });
            if (outcome.timedOut && outcome.treeTerminated !== true) lock?.markTreeUnterminated?.();
            return { result: outcome, selectedModel };
          } finally {
            rmSync(tmpOutFile, { force: true });
          }
        };
        const { result, selectedModel } = sandbox === 'workspace-write'
          ? await withCwdWriteLock(policy.root, SERVER_NAME, run, options.lockDir ?? policy.lockDirectory())
          : await run();
        const parsed = parseCodexJsonl(result.stdout);
        const answer = (result.outputFileText ?? '').trim() || parsed.messages.join('\n\n').trim();
        const ok = result.exitCode === 0 && !result.timedOut && !result.truncated && answer.length > 0;
        const failureReason = result.timedOut
          ? `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s).${result.treeTerminated !== true ? ' No se pudo confirmar la terminación del árbol de procesos.' : ''}`
          : result.truncated ? 'La salida de Codex fue truncada por exceder el límite permitido.'
          : `Codex no completó la consulta (código ${result.exitCode}).`;

        const finalSessionId = ephemeral ? null : parsed.sessionId ?? sessionId;
        const structuredContent = {
          ok,
          sessionId: finalSessionId,
          model: selectedModel,
          sandbox,
          answer: ok ? answer : '',
          exitCode: result.exitCode,
          durationMs: result.durationMs,
        };

        const metaFooter = finalSessionId
          ? `\n\n[codex-local · model=${selectedModel ?? 'default'} · sessionId=${finalSessionId}]`
          : `\n\n[codex-local · model=${selectedModel ?? 'default'}]`;

        return {
          text: ok ? `${answer}${metaFooter}` : failureReason,
          structuredContent,
          isError: !ok,
        };
      },
    },
    {
      name: 'codex_review',
      description: 'Revisa código con sandbox read-only, ignora la configuración del usuario y apaga notify y hooks; los MCP de proyecto o administrados aún pueden ejecutarse fuera del sandbox.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Ruta absoluta real del repositorio o directorio.' },
          prompt: { type: 'string', description: 'Instrucciones opcionales de revisión.' },
          base: { type: 'string', description: 'Rama o commit base para revisar cambios.' },
          uncommitted: { type: 'boolean', description: 'Revisar cambios staged, unstaged y untracked.' },
          model: { type: 'string' },
          reasoningEffort: {
            type: 'string',
            enum: ['low', 'medium', 'high', 'xhigh', 'ultra'],
            description: 'Nivel de razonamiento (-c model_reasoning_effort="<v>").',
          },
          serviceTier: {
            type: 'string',
            enum: ['default', 'fast', 'flex'],
            description: 'Nivel de velocidad/servicio (-c service_tier="<v>").',
          },
          timeoutSec: { type: 'number', minimum: 1, maximum: MAX_TIMEOUT_SEC, default: DEFAULT_TIMEOUT_SEC },
        },
        required: [],
        additionalProperties: false,
      },
      handler: async args => {
        const safeCwd = assertPlainCwd(args.cwd);
        const timeoutMs = normalizeTimeoutMs(args.timeoutSec);
        const reasoningEffort = assertEnumOption(args.reasoningEffort, VALID_REASONING_EFFORTS, 'reasoningEffort');
        const serviceTier = assertEnumOption(args.serviceTier, VALID_SERVICE_TIERS, 'serviceTier');
        if (args.uncommitted !== undefined && typeof args.uncommitted !== 'boolean') {
          throw new BridgeError('uncommitted debe ser booleano.');
        }
        const uncommitted = args.uncommitted ?? false;
        if (uncommitted && args.base) throw new BridgeError('Especifica uncommitted o base, no ambos a la vez.');
        const base =
          args.base !== undefined && args.base !== null && args.base !== ''
            ? assertSafeCliValue(args.base, 'base')
            : null;
        const rawPrompt = typeof args.prompt === 'string' && args.prompt.trim() ? args.prompt.trim() : null;
        const explicitModel =
          args.model !== undefined && args.model !== null && args.model !== ''
            ? assertSafeCliValue(args.model, 'model')
            : null;

        const executablePath = resolveCodexBin();
        if (!executablePath) {
          throw new BridgeError('No se localizó codex.exe en el equipo.');
        }

        const cleanEnv = getCleanEnv();
        const probe = await probeSafe(safeCwd, executablePath, cleanEnv);
        if (probe.error || probe.account.type !== 'chatgpt') {
          throw new BridgeError('Se requiere una cuenta ChatGPT verificada antes de ejecutar Codex.');
        }
        const selectedModel = explicitModel ?? probe.effectiveDefaultModel;

        policy.authorize(safeCwd);
        const tmpOutFile = policy.outputFile();
        const { useGenericExec, args: reviewArgs } = buildReviewArgs({
          cwd: safeCwd,
          model: selectedModel,
          uncommitted,
          base,
          hasPrompt: Boolean(rawPrompt),
          tmpOutFile,
          reasoningEffort,
          serviceTier,
        });

        let stdinPrompt = rawPrompt ?? '';
        if (useGenericExec && rawPrompt) {
          const scopeLine = base
            ? `Revisa en modo solo lectura los cambios respecto a la referencia git "${base}".`
            : 'Revisa en modo solo lectura los cambios pendientes (uncommitted) del repositorio.';
          stdinPrompt = `${scopeLine}\n\nInstrucciones:\n${rawPrompt}`;
        }

        try {
          const result = await execFn({
            executable: executablePath,
            args: reviewArgs,
            cwd: safeCwd,
            prompt: stdinPrompt,
            env: cleanEnv,
            timeoutMs,
            tmpOutFile,
          });
          const parsed = parseCodexJsonl(result.stdout);
          const review = (result.outputFileText ?? '').trim() || parsed.messages.join('\n\n').trim();
          const ok = result.exitCode === 0 && !result.timedOut && !result.truncated && review.length > 0;
          const failureReason = result.timedOut
            ? `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s).${result.treeTerminated !== true ? ' No se pudo confirmar la terminación del árbol de procesos.' : ''}`
            : result.truncated ? 'La salida de Codex fue truncada por exceder el límite permitido.'
            : `Codex no completó la revisión (código ${result.exitCode}).`;

          const structuredContent = {
            ok,
            model: selectedModel,
            review: ok ? review : '',
            exitCode: result.exitCode,
            durationMs: result.durationMs,
          };

          return {
            text: ok ? review : failureReason,
            structuredContent,
            isError: !ok,
          };
        } finally {
          rmSync(tmpOutFile, { force: true });
        }
      },
    },
  ];

  return projectServer(policy, {
    name: SERVER_NAME,
    version: options.version,
    instructions:
      'Puente MCP local hacia Codex CLI: verifica una cuenta ChatGPT y retira credenciales del entorno. Otros ajustes del CLI pueden influir en proveedor y destino; no modifica ~/.codex/config.toml.',
    tools,
  });
}

const isEntrypoint = Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    (process.platform === 'win32' &&
      import.meta.url.toLowerCase() === pathToFileURL(resolve(process.argv[1])).href.toLowerCase()));

if (isEntrypoint) {
  await startBridge(SERVER_NAME, createCodexMcpServer);
}
