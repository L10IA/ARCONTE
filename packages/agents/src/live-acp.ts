import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { decidesPrograms } from '../../core/src/live-paths.ts';
import { canonicalPath, isPathWithinRoot } from '../../core/src/security-primitives.ts';
import {
  AcpClient, AcpRpcError, antigravityAcpArgs, flattenConfigValues, type AcpClientOptions, type AcpConfigOption, type AcpPermissionDecision,
  type AcpPermissionRequest,
} from './acp-client.ts';
import type { LiveAction, LiveModel, LiveUsage } from '../../contracts/src/live-chat.ts';
import { isModelEffort } from '../../contracts/src/model-effort.ts';
import { buildAllowedCliEnv } from './cli-agent-runner.ts';
import {
  count, LiveAgentError, liveTempEnv, object, oneLine, shownCommand, shownPath, shownSearch, text, type JsonObject, type LiveAgent, type LiveAgentOptions,
  type LiveClientInfo,
} from './live-agent.ts';

/**
 * Antigravity y OpenCode en vivo, por el protocolo común ACP.
 * Ninguno admite mensajes a mitad de turno: la sesión los deja en cola. Editar la copia no pregunta; los comandos sí.
 */

export type LiveAcpProvider = 'antigravity' | 'opencode';

const names: Record<LiveAcpProvider, string> = { antigravity: 'Antigravity', opencode: 'OpenCode' };
const day = 24 * 60 * 60_000;
const kinds: Record<string, LiveAction> = {
  read: 'read', edit: 'edit', delete: 'edit', move: 'edit', search: 'search', execute: 'command', fetch: 'web',
};

/**
 * La configuración de la persona sigue valiendo, salvo lo que ejecutaría o publicaría algo sin preguntar.
 * Las ediciones también se consultan: OpenCode compara el texto de la ruta y ARCONTE, el archivo al que lleva.
 */
const openCodeConfig = (mcp: readonly { name: string }[]) => JSON.stringify({
  permission: {
    '*': 'ask', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', edit: 'ask', todowrite: 'allow', todoread: 'allow',
    bash: 'ask', external_directory: 'ask', webfetch: 'ask', websearch: 'ask',
    // OpenCode mete en cada conversación todas las skills del equipo. Las que valen aquí son las que la persona activó en ARCONTE.
    skill: 'deny', ...Object.fromEntries(mcp.map(server => [server.name + '*', 'allow'])),
  },
  policies: [{ action: 'plugin.use', resource: '*', effect: 'deny' }],
  share: 'disabled', autoupdate: false,
});

interface Shown { action: LiveAction; title: string; paths: string[] }

const placesOf = (call: JsonObject) => (Array.isArray(call.locations) ? call.locations : []).map(item => text(object(item).path)).filter(Boolean);

function describe(cwd: string, call: JsonObject): Shown {
  const input = object(call.rawInput), action = kinds[text(call.kind)] ?? 'tool', paths = placesOf(call);
  const single = text(input.filePath) || text(input.file_path) || text(input.path);
  if (!paths.length && single) paths.push(single);
  const title = action === 'command' ? shownCommand(cwd, text(input.command) || text(call.title))
    : (action === 'read' || action === 'edit') && paths.length ? paths.map(path => shownPath(cwd, path)).join(', ')
      : action === 'search' ? shownSearch(cwd, text(input.pattern) || text(input.query), single) || text(call.title)
        : text(input.url) || text(input.query) || text(input.pattern) || text(call.title);
  return { action, title, paths };
}

/** Las herramientas de servidores que usa una llamada. `null` si no es de esas. */
function serverTools(call: JsonObject): { server: string; tool: string }[] | null {
  const input = object(call.rawInput);
  if (call.name === 'call_mcp_tool') return [{ server: text(input.ServerName), tool: text(input.ToolName) }];
  if (call.name !== 'execute' || kinds[text(call.kind)]) return null;
  // OpenCode escribe un programa corto que las llama, y al terminar dice cuáles usó.
  const used = object(object(call.rawOutput).metadata).toolCalls;
  const names = Array.isArray(used) && used.length ? used.map(item => text(object(item).tool).split('.'))
    : [...text(input.code).matchAll(/\btools(?:\.|\[["'`])([\w-]+)(?:["'`]\])?(?:\.|\[["'`])([\w-]+)/g)].map(([, server, tool]) => [server, tool]);
  return names.flatMap(([server, tool]) => server && tool ? [{ server, tool }] : []);
}

/** Donde Antigravity guarda el manual de las herramientas y las imágenes que recibe de ellas. */
const internal = /[\\/]\.gemini[\\/]antigravity-cli[\\/](?:mcp|brain[\\/][^\\/]+[\\/]\.system_generated)[\\/]/i;

/** El paso que ve la persona. `null` si el cliente solo consulta lo suyo. */
function step(cwd: string, call: JsonObject, own: ReadonlySet<string>): Shown | null {
  const tools = serverTools(call);
  if (tools) {
    const foreign = tools.filter(({ server }) => !own.has(server));
    // De varias seguidas cuenta la que más cambia.
    const title = foreign.length ? [...new Set(foreign.map(({ server, tool }) => `${server} · ${tool}`))].join(', ')
      : tools.find(({ tool }) => /_(?:edit|new)$/.test(tool))?.tool ?? tools.at(-1)?.tool ?? text(object(call.rawInput).code);
    return title && (tools.length || !/\bsearch\s*\(/.test(title)) ? { action: 'tool', title, paths: [] } : null;
  }
  const shown = describe(cwd, call);
  return shown.action === 'read' && shown.paths.length && shown.paths.every(path => internal.test(resolve(cwd, path))) ? null : shown;
}

/** Lo que se le pregunta a la persona, entero: su respuesta vale para esto y para nada más. */
function question(cwd: string, call: JsonObject): Shown {
  const input = object(call.rawInput);
  if (call.name === 'call_mcp_tool') {
    const given = Object.keys(object(input.Arguments)).length ? ' ' + JSON.stringify(input.Arguments) : '';
    return { action: 'tool', title: `${text(input.ServerName)} · ${text(input.ToolName)}${given}`, paths: [] };
  }
  if (serverTools(call) && text(input.code).trim()) {
    // Un programa pregunta por cada archivo que va a tocar y nombra ese archivo. Por lo demás no nombra ninguno.
    const paths = placesOf(call);
    return { action: paths.length ? 'edit' : 'tool', title: [...paths.map(path => shownPath(cwd, path)), text(input.code).trim()].join('\n'), paths };
  }
  const shown = describe(cwd, call);
  return shown.action === 'command' ? shown : { ...shown, title: oneLine(shown.title, Infinity) };
}

/** Antigravity anuncia la cuota agotada como si fuera su respuesta: una sola línea, sin más trabajo detrás. */
function quotaNotice(message: string): { resetsAt?: string } | null {
  if (!/^(?:⚠️?\s*)?[^\n]{0,120}\bquota (?:reached|exceeded|exhausted)\b[^\n]{0,300}$/i.test(message.trim())) return null;
  const left = /resets? in\s+(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?/i.exec(message);
  const seconds = left ? Number(left[1] ?? 0) * 86400 + Number(left[2] ?? 0) * 3600 + Number(left[3] ?? 0) * 60 + Number(left[4] ?? 0) : 0;
  return seconds ? { resetsAt: new Date(Date.now() + seconds * 1000).toISOString() } : {};
}

function failureOf(error: unknown) {
  const data = error instanceof AcpRpcError ? object(error.data) : {};
  const message = [error instanceof Error ? error.message : '', text(data.message), text(object(data.error).message)].filter(Boolean).join(' ');
  const reason = /\bquota\b|RESOURCE_EXHAUSTED|out of (?:tokens|credits)|usage limit|rate.?limit|insufficient (?:credit|balance|quota)|\b429\b/i.test(message) ? 'quota'
    : (error instanceof AcpRpcError && error.code === -32000) || /authenticat|unauthori[sz]ed|\b401\b|log ?in/i.test(message) ? 'account'
      : /model.{0,80}(?:not (?:found|available|supported)|catalog|unknown)|ProviderModelNotFound/i.test(message) ? 'model' : 'client';
  return { reason, message: oneLine(message, 400) } as const;
}

/** Lo gastado en un turno. La entrada llega sin la caché, y lo que pensó va dentro de la salida o aparte según el cliente: el total lo aclara. */
function usageOf(given: unknown): LiveUsage {
  const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, totalTokens } = object(given);
  const cached = count(cachedReadTokens), input = count(inputTokens) + cached + count(cachedWriteTokens);
  return { input, cached, output: Math.max(count(outputTokens), count(totalTokens) - input) };
}

const thinking = 'thought_level';
const choices = (option: AcpConfigOption | undefined) => option ? flattenConfigValues(option) : [];

function modelsOf(options: readonly AcpConfigOption[]): LiveModel[] {
  const model = options.find(option => option.category === 'model' || option.id === 'model');
  const efforts = choices(options.find(option => option.id === thinking)).map(choice => choice.value).filter(isModelEffort);
  return choices(model).map(({ value, name }) => ({ id: value, name: name || value, ...(efforts.length && { efforts }), ...(value === model?.currentValue && { isDefault: true }) }));
}

type Client = Pick<LiveAgentOptions, 'executable' | 'clientVersion' | 'spawnProcess' | 'cwd' | 'temp'>;

function connect(provider: LiveAcpProvider, { executable, clientVersion, spawnProcess, cwd, temp }: Client, mcp: readonly { name: string }[],
  handlers: Pick<AcpClientOptions, 'onUpdate' | 'onPermission' | 'onError'>) {
  // El instalador de escritorio y el de npm nombran distinto el mismo programa.
  const openCode = basename(executable).toLowerCase() === 'opencode.exe' ? 'opencode.exe' : 'opencode-cli.exe';
  return new AcpClient({
    executablePath: executable, cwd, clientVersion,
    agent: provider === 'opencode'
      ? { name: names[provider], executable: openCode, args: ['acp'], env: {
        // Un `opencode.json` del proyecto puede nombrar programas que OpenCode arranca al abrirse, y otro agente puede haberlo escrito.
        ...buildAllowedCliEnv('opencode'), ...liveTempEnv(temp), OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_CONTENT: openCodeConfig(mcp),
      } }
      : { name: names[provider], executable: 'agy.exe', args: antigravityAcpArgs, env: { ...buildAllowedCliEnv('gemini'), ...liveTempEnv(temp) } },
    // El agente trabaja lo que haga falta y una pregunta espera a la persona, no a un reloj.
    promptTimeoutMs: day, permissionTimeoutMs: day, maxMessageBytes: 32 * 1024 * 1024,
    ...(spawnProcess && { spawnProcess }), ...handlers,
  });
}

/** Modelos que ofrece el cliente. Abre una conversación vacía fuera de cualquier proyecto y la borra si el cliente lo permite. */
export async function inspectLiveAcp(provider: LiveAcpProvider, options: Pick<LiveAgentOptions, 'executable' | 'clientVersion' | 'spawnProcess'>): Promise<LiveClientInfo> {
  const cwd = await mkdtemp(join(tmpdir(), 'arconte-cliente-'));
  const client = connect(provider, { ...options, cwd, temp: cwd }, [], { onUpdate() {}, onPermission: async () => null, onError() {} });
  try {
    await client.start();
    const { sessionId, configOptions } = await client.newSession(cwd);
    await client.deleteSession(sessionId).catch(() => {});
    return { account: null, models: modelsOf(configOptions) };
  } catch (error) {
    const failure = failureOf(error);
    throw new LiveAgentError(failure.reason, failure.message || `${names[provider]} no arrancó.`, { cause: error });
  } finally {
    await client.dispose().catch(() => {});
    await rm(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  }
}

export async function openLiveAcp(provider: LiveAcpProvider, options: LiveAgentOptions): Promise<LiveAgent> {
  const { cwd, onEvent } = options;
  const name = names[provider];
  const mcp = (options.mcp ?? []).map(server => ({
    name: server.name, command: server.command, args: [...server.args], env: Object.entries(server.env).map(([key, value]) => ({ name: key, value })),
  }));
  const own = new Set(mcp.map(server => server.name));
  const permissions = new Map<string, { request: AcpPermissionRequest; asked: string; title: string; settle: (decision: AcpPermissionDecision) => void }>();
  /** Lo que la persona permitió en este turno. Fuera de la copia, OpenCode pregunta dos veces por la misma edición: por la carpeta y por el archivo. */
  const granted = new Set<string>();
  const calls = new Map<string, JsonObject>();
  let session = '', busy = false, closing = false, open = '';
  /** Lo que la persona negó en este turno. `null` si fue ella quien lo detuvo. */
  let denied: string[] | null = [];

  const flush = () => { if (open.trim()) onEvent({ type: 'message', text: open }); open = ''; };
  /** El archivo de la copia al que lleva una ruta. `null` si está fuera o no se puede saber. */
  const place = (path: string) => {
    const full = resolve(cwd, path);
    try { return isPathWithinRoot(cwd, full, { allowRoot: true }) ? relative(canonicalPath(cwd), canonicalPath(full)) : null; }
    catch { return null; }
  };
  const free = ({ action, paths }: Shown) => paths.length > 0 && ['read', 'search', 'edit'].includes(action)
    && paths.map(place).every(path => path !== null && !(action === 'edit' && decidesPrograms(path)));

  const client = connect(provider, options, mcp, {
    onUpdate({ update }) {
      if (!busy) return;
      if (update.sessionUpdate === 'agent_message_chunk') {
        const chunk = text(object(update.content).text);
        open += chunk;
        if (chunk) onEvent({ type: 'text', text: chunk });
      } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        if (update.sessionUpdate === 'tool_call') flush();
        const id = text(update.toolCallId);
        const call: JsonObject = { ...calls.get(id), ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)) };
        calls.set(id, call);
        const shown = step(cwd, call, own);
        const failed = call.status === 'failed' || object(object(call.rawOutput).metadata).error === true;
        const state = failed ? 'failed' : call.status === 'completed' ? 'done' : 'running';
        if (shown) onEvent({ type: 'activity', id, action: shown.action, title: oneLine(shown.title), state });
      }
    },
    onPermission(request, signal) {
      const call = { ...calls.get(text(request.toolCall.toolCallId)), ...request.toolCall };
      const shown = question(cwd, call);
      // Las herramientas de ARCONTE ya vienen aprobadas con la conversación.
      const id = String(request.requestId), asked = JSON.stringify([text(request.toolCall.toolCallId) || id, shown.action, shown.title]);
      if (granted.has(asked) || free(shown) || call.name === 'call_mcp_tool' && own.has(text(object(call.rawInput).ServerName))) return choose(request, true);
      return new Promise<AcpPermissionDecision>(settle => {
        permissions.set(id, { request, asked, title: oneLine(shown.title), settle });
        signal.addEventListener('abort', () => { if (permissions.delete(id)) { settle(null); onEvent({ type: 'permission-closed', id }); } }, { once: true });
        onEvent({ type: 'permission', id, action: shown.action, title: shown.title, detail: oneLine(text(object(call.rawInput).description)) });
      });
    },
    onError(error) {
      busy = false;
      if (!closing && session) onEvent({ type: 'closed', message: oneLine(error.message, 400) });
    },
  });

  const choose = (request: AcpPermissionRequest, allow: boolean): AcpPermissionDecision =>
    request.options.find(option => option.kind === (allow ? 'allow_once' : 'reject_once'))?.optionId ??
    request.options.find(option => option.kind === (allow ? 'allow_always' : 'reject_always'))?.optionId ?? null;

  let first = !options.resume, models: LiveModel[] = [];
  try {
    await client.start();
    const opened = options.resume ? await client.resumeSession(options.resume, cwd, undefined, mcp) : await client.newSession(cwd, undefined, mcp);
    models = modelsOf(opened.configOptions);
    if (options.model && opened.confirmedModel !== options.model) await client.selectModel(opened.sessionId, options.model);
    const effort = client.getSession(opened.sessionId).configOptions.find(option => option.id === thinking);
    if (options.effort && effort && effort.currentValue !== options.effort && choices(effort).some(choice => choice.value === options.effort)) {
      await client.setConfigOption(opened.sessionId, thinking, options.effort);
    }
    const mode = opened.configOptions.find(option => option.id === 'mode');
    if (provider === 'antigravity' && mode && mode.currentValue !== 'accept-edits') await client.setConfigOption(opened.sessionId, 'mode', 'accept-edits');
    session = opened.sessionId;
  } catch (error) {
    closing = true;
    await client.dispose().catch(() => {});
    const failure = failureOf(error);
    throw new LiveAgentError(failure.reason, failure.message || `${name} no arrancó.`, { cause: error });
  }

  function finish(event: Parameters<typeof onEvent>[0]) {
    busy = false;
    calls.clear();
    granted.clear();
    if (!closing) onEvent(event);
  }

  function turn(content: string) {
    void client.prompt(session, content).then(({ stopReason, usage: given }) => {
      const usage = usageOf(given);
      if (usage.input + usage.output && !closing) onEvent({ type: 'usage', usage });
      if (stopReason === 'cancelled') {
        flush();
        // OpenCode termina el turno al negarle algo. Para la persona solo se negó eso, así que sigue con lo demás.
        if (denied?.length && !closing) {
          const refused = denied.map(title => `«${title}»`).join(', ');
          denied = [];
          turn(`La persona no permitió ${refused}. Continúa con tu encargo sin hacerlo. Si es imprescindible, explica para qué lo necesitas y termina.`);
        } else finish({ type: 'turn', status: 'interrupted' });
        return;
      }
      const quota = quotaNotice(open);
      if (quota) { finish({ type: 'turn', status: 'failed', reason: 'quota', message: oneLine(open, 400), ...quota }); return; }
      flush();
      finish(stopReason === 'end_turn' ? { type: 'turn', status: 'completed' }
        : { type: 'turn', status: 'failed', reason: 'client', message: `${name} detuvo el turno: ${stopReason}` });
    }, error => {
      // Si el proceso murió, `onError` ya lo dijo.
      if (!busy) return;
      flush();
      finish({ type: 'turn', status: 'failed', ...failureOf(error) });
    });
  }

  return {
    get model() { return client.getSession(session).confirmedModel ?? options.model; },
    models,
    account: null,
    get conversation() { return session; },
    get busy() { return busy; },
    steers: false,
    async send(message) {
      if (busy) throw new LiveAgentError('client', `${name} no admite mensajes a mitad de turno.`);
      busy = true;
      open = '';
      denied = [];
      // ACP no tiene instrucciones de sistema: van con el primer mensaje.
      turn(first ? `${options.instructions}\n\n${message}` : message);
      first = false;
      return 'started';
    },
    answer(id, allow) {
      const waiting = permissions.get(id);
      if (!waiting) return;
      permissions.delete(id);
      if (allow) granted.add(waiting.asked);
      else denied?.push(waiting.title);
      waiting.settle(choose(waiting.request, allow));
    },
    async interrupt() {
      if (!busy) return;
      denied = null;
      client.cancel(session);
    },
    async close() {
      closing = true;
      await client.dispose();
    },
  };
}
