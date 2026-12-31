import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import type { LiveAction, LiveModel, LiveUsage } from '../../contracts/src/live-chat.ts';
import { buildCleanChildEnv, validateNativeExecutable } from '../../core/src/security-primitives.ts';
import { homedir } from 'node:os';
import {
  activeMcp, AppServer, argsFor, closedPairing, codexAllowedEnvKeys, parseModelEntries, protocolVersion, resolveSupportedModel, validateProfile,
} from './codex-app-server.ts';
import {
  count, LiveAgentError, liveTempEnv, object, oneLine, resetTime, shownCommand, shownPath, text, type JsonObject, type LiveAgent, type LiveAgentOptions,
  type LiveClientInfo,
} from './live-agent.ts';

/**
 * Codex en vivo: `codex app-server` con un hilo que dura toda la sesión.
 * Los comandos corren en el entorno aislado de Windows de Codex o, si no lo tiene configurado, en el que trae Windows 11.
 * Salir de él, o no tenerlo, pregunta.
 */

const profile = { ephemeral: false, sandboxMode: 'workspace-write' } as const;
const lineLimit = 24 * 1024 * 1024;

export interface LiveCodexOptions extends LiveAgentOptions {
  /** Cuenta emparejada en ARCONTE. Sin ella se usa la de Codex, con las instrucciones que la persona tenga ahí. */
  home?: string;
}

const itemAction = (type: string): LiveAction | null => type === 'commandExecution' ? 'command' : type === 'fileChange' ? 'edit'
  : type === 'webSearch' ? 'web' : type === 'mcpToolCall' || type === 'dynamicToolCall' || type === 'imageView' ? 'tool' : null;

function itemTitle(cwd: string, item: JsonObject): string {
  if (item.type === 'commandExecution') return oneLine(shownCommand(cwd, text(item.command)));
  if (item.type === 'fileChange') return (Array.isArray(item.changes) ? item.changes : []).map(change => shownPath(cwd, text(object(change).path))).join(', ');
  return oneLine(text(item.query) || text(item.tool) || text(item.path));
}

function failureOf(error: JsonObject): { reason: 'quota' | 'account' | 'model' | 'client'; message: string } {
  const info = typeof error.codexErrorInfo === 'string' ? error.codexErrorInfo : Object.keys(object(error.codexErrorInfo))[0] ?? '';
  let message = text(error.message);
  // Algunos errores llegan como el cuerpo JSON de la respuesta.
  try { message = text(object(object(JSON.parse(message)).error).message) || text(object(JSON.parse(message)).detail) || message; } catch { /* Era texto. */ }
  const reason = /usageLimit|rateLimit|sessionBudget/i.test(info) || /usage limit|\bquota\b/i.test(message) ? 'quota'
    : info === 'unauthorized' ? 'account' : /model_not_found|not supported when using Codex|model .{0,80}(?:does not exist|not supported)/i.test(message) ? 'model' : 'client';
  return { reason, message: oneLine(message, 400) || 'Codex no completó el turno.' };
}

/** La entrada ya incluye lo que estaba en caché. */
function usageOf(given: unknown): LiveUsage {
  const { inputTokens, cachedInputTokens, outputTokens } = object(given);
  return { input: count(inputTokens), cached: count(cachedInputTokens), output: count(outputTokens) };
}

/**
 * Al abrir para escribir una carpeta de la que no sabe nada, Codex la da por fiable: la apunta en su configuración y carga
 * la que lleve dentro. Declararla evita las dos cosas. La busca por su ruta real y con las letras sin acento en minúscula;
 * las versiones anteriores, tal cual.
 */
function untrusted(cwd: string): string {
  let real = cwd;
  try { real = realpathSync.native(cwd); } catch { /* Sin carpeta, Codex tampoco arranca. */ }
  const names = new Set([cwd, real.replace(/[A-Z]+/g, letters => letters.toLowerCase())]);
  return `projects={${[...names].map(name => `${JSON.stringify(name)}={trust_level="untrusted"}`).join(',')}}`;
}

function startCodex(options: Pick<LiveCodexOptions, 'executable' | 'spawnProcess'>, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  if (options.spawnProcess) return options.spawnProcess(options.executable, args, cwd, env);
  const safe = validateNativeExecutable(options.executable, 'codex.exe');
  if (!safe) throw new LiveAgentError('client', 'No se encontró Codex en este equipo.');
  return spawn(safe, args, { cwd, env, stdio: 'pipe', windowsHide: true });
}

async function greet(server: AppServer, clientVersion: string) {
  const hello = await server.request('initialize', {
    clientInfo: { name: 'arconte', title: 'ARCONTE', version: clientVersion }, capabilities: { experimentalApi: true },
  });
  if (!protocolVersion.test(text(hello.userAgent))) throw new LiveAgentError('client', 'El chat en vivo necesita Codex CLI 0.163 o posterior.');
  server.send({ method: 'initialized' });
}

async function clientInfo(server: AppServer): Promise<LiveClientInfo> {
  const { account } = await server.request('account/read', { refreshToken: false });
  const connected = object(account);
  if (connected.type !== 'chatgpt') return { account: null, models: [] };
  const { visible } = parseModelEntries(await server.request('model/list', {}).catch(() => ({} as JsonObject)));
  return {
    account: text(connected.email) || 'ChatGPT',
    models: visible.map(({ id, model, displayName, efforts, isDefault }): LiveModel => ({ id: model || id, name: displayName || model || id, ...(efforts?.length && { efforts }), ...(isDefault && { isDefault }) })),
  };
}

/** Cuenta y modelos de Codex, sin abrir ninguna conversación. */
export async function inspectLiveCodex(options: Pick<LiveCodexOptions, 'executable' | 'clientVersion' | 'home' | 'spawnProcess'>): Promise<LiveClientInfo> {
  const env = buildCleanChildEnv({ allowedKeys: codexAllowedEnvKeys, ...(options.home && { extraEnv: { CODEX_HOME: options.home } }) });
  const server = new AppServer(startCodex(options, argsFor([]), homedir(), env), lineLimit);
  try {
    await greet(server, options.clientVersion);
    return await clientInfo(server);
  } finally { server.close(); }
}

export async function openLiveCodex(options: LiveCodexOptions): Promise<LiveAgent> {
  const { cwd, onEvent } = options;
  const mcp = options.mcp ?? [];
  const env = buildCleanChildEnv({
    allowedKeys: codexAllowedEnvKeys,
    extraEnv: { ...liveTempEnv(options.temp), ...Object.assign({}, ...mcp.map(server => server.env)), ...(options.home && { CODEX_HOME: options.home }) },
  });
  const extra = [
    `sandbox_workspace_write.writable_roots=${JSON.stringify([options.temp])}`, untrusted(cwd),
    ...mcp.flatMap(({ name, command, args }) => [
      `command=${JSON.stringify(command)}`, `args=${JSON.stringify(args)}`, 'env_vars=["ARCONTE_MCP_PORT","ARCONTE_MCP_TOKEN"]',
      'default_tools_approval_mode="approve"', 'startup_timeout_sec=20', 'tool_timeout_sec=120',
    ].map(setting => `mcp_servers.${name}.${setting}`)),
  ].flatMap(setting => ['-c', setting]);

  let server!: AppServer;
  /** Arranca el cliente y devuelve su configuración efectiva. `native` pide el aislamiento que trae Windows 11. */
  async function connect(disabled: string[], native = false): Promise<JsonObject> {
    server = new AppServer(startCodex(options, [...argsFor(disabled, profile), ...extra, ...(native ? ['-c', 'features.prefer_mxc=true'] : [])], cwd, env), lineLimit);
    await greet(server, options.clientVersion);
    const config = object((await server.request('config/read', { cwd })).config);
    validateProfile(config, profile);
    return config;
  }
  const isolation = async () => (await server.request('windowsSandbox/readiness', {}).catch(() => ({} as JsonObject))).status === 'ready';

  let thread = '', model = '', turn = '', closing = false, stopping = false;
  let starting: Promise<unknown> | null = null;
  let resetsAt: string | undefined;
  /** Lo gastado en todo el hilo, según el último aviso. */
  let spent: LiveUsage | undefined;
  const permissions = new Map<string, { id: string | number; approve: JsonObject; decline: JsonObject }>();
  /** Los archivos de cada cambio en curso: la pregunta llega después y solo trae su identificador. */
  const edits = new Map<string, string>();
  const closePermissions = () => { for (const id of [...permissions.keys()]) { permissions.delete(id); onEvent({ type: 'permission-closed', id }); } };

  function ask(id: string | number, method: string, params: JsonObject) {
    const key = String(id);
    // Un permiso que la pregunta no enseñaría no se concede.
    if (params.additionalPermissions) { server.send({ id, result: { decision: 'decline' } }); return; }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const host = text(object(params.networkApprovalContext).host);
      const command = shownCommand(cwd, text(params.command)), root = text(params.grantRoot), item = text(params.itemId), files = edits.get(item);
      permissions.set(key, { id, approve: { decision: 'accept' }, decline: { decision: 'decline' } });
      onEvent({
        type: 'permission', id: key, action: host ? 'web' : command ? 'command' : 'edit',
        // Sin nombres, lo que se conteste no debe valer para otro cambio.
        title: host || command || (root ? shownPath(cwd, root) + (files ? ` (${files})` : '') : files || `Archivos fuera de su copia (${item})`), detail: oneLine([text(params.reason), host && command].filter(Boolean).join(' · ')), ...(host && { network: true as const }),
      });
    } else if (method === 'item/permissions/requestApproval') server.send({ id, result: { permissions: {}, scope: 'turn' } });
    else if (method === 'mcpServer/elicitation/request') server.send({ id, result: { action: 'decline', content: null } });
    else server.send({ id, error: { code: -32601, message: 'ARCONTE no ofrece esta función.' } });
  }

  function read(method: string, params: JsonObject) {
    if (method === 'account/rateLimits/updated') {
      const limits = object(params.rateLimits);
      const full = [limits.primary, limits.secondary].map(object).filter(window => Number(window.usedPercent) >= 100);
      resetsAt = resetTime((full.length ? full : [object(limits.primary)]).map(window => Number(window.resetsAt)).filter(Boolean).sort((a, b) => b - a)[0]);
      return;
    }
    if (params.threadId !== thread) return;
    if (method === 'serverRequest/resolved') {
      const id = String(params.requestId);
      if (permissions.delete(id)) onEvent({ type: 'permission-closed', id });
      return;
    }
    if (method === 'turn/started') { turn = text(object(params.turn).id); return; }
    if (method === 'thread/tokenUsage/updated') {
      const { total, last } = object(params.tokenUsage), now = usageOf(total);
      // De un hilo retomado no se sabe cuánto llevaba: vale lo que dice de su última llamada.
      const usage = spent && now.input >= spent.input && now.output >= spent.output
        ? { input: now.input - spent.input, cached: Math.max(0, now.cached - spent.cached), output: now.output - spent.output } : usageOf(last);
      spent = now;
      // Fuera de un turno solo recuerda lo anterior.
      if ((turn || starting) && usage.input + usage.output) onEvent({ type: 'usage', usage });
      return;
    }
    if (method === 'item/agentMessage/delta') { onEvent({ type: 'text', text: text(params.delta) }); return; }
    if (method === 'model/rerouted') { model = text(params.toModel) || model; return; }
    if (method === 'item/started' || method === 'item/completed') {
      const item = object(params.item), type = text(item.type), done = method === 'item/completed';
      if (type === 'agentMessage') { if (done && text(item.text).trim()) onEvent({ type: 'message', text: text(item.text) }); return; }
      const action = itemAction(type);
      if (action) {
        const failed = item.status === 'failed' || item.status === 'declined' || !!item.error, title = itemTitle(cwd, item);
        if (action === 'edit') edits.set(text(item.id), title);
        onEvent({ type: 'activity', id: text(item.id), action, title, state: done ? failed ? 'failed' : 'done' : 'running' });
      }
      return;
    }
    if (method !== 'turn/completed') return;
    const result = object(params.turn);
    turn = '';
    starting = null;
    edits.clear();
    closePermissions();
    const wasStopping = stopping;
    stopping = false;
    if (result.status === 'completed') onEvent({ type: 'turn', status: 'completed' });
    else if (result.status === 'interrupted' || wasStopping) onEvent({ type: 'turn', status: 'interrupted' });
    else {
      const failure = failureOf(object(result.error));
      onEvent({ type: 'turn', status: 'failed', ...failure, ...(failure.reason === 'quota' && resetsAt && { resetsAt }) });
    }
  }

  let info: LiveClientInfo = { account: null, models: [] };
  const input = (message: string) => [{ type: 'text', text: message, text_elements: [] }];
  try {
    let config = await connect([]), isolated = await isolation();
    const own = new Set(mcp.map(item => item.name));
    const foreign = activeMcp(config).filter(name => !own.has(name));
    if (foreign.length > 64 || foreign.some(name => !/^[a-z0-9_-]{1,128}$/i.test(name))) throw new Error('No se pudieron aislar las herramientas configuradas en Codex.');
    if (foreign.length || !isolated) {
      server.close();
      // La sesión emparejada empieza sin aislamiento configurado. El de Windows 11 no pide permisos de administrador ni deja nada escrito en ella.
      config = await connect(foreign, !isolated);
      if (activeMcp(config).some(name => !own.has(name))) throw new Error('No se pudieron aislar las herramientas configuradas en Codex.');
      isolated ||= await isolation();
    }
    info = await clientInfo(server);
    if (!info.account) throw new LiveAgentError('account', options.home ? closedPairing : 'Inicia sesión en Codex con tu cuenta de ChatGPT y vuelve a intentarlo.');
    const selected = await resolveSupportedModel(server, text(config.model).trim(), options.model || undefined, true, options.effort);
    const opened = await server.request(options.resume ? 'thread/resume' : 'thread/start', {
      ...(options.resume ? { threadId: options.resume, excludeTurns: true } : { ephemeral: false }),
      cwd, sandbox: 'workspace-write', approvalPolicy: isolated ? 'on-request' : 'untrusted', modelProvider: 'openai',
      ...(selected && { model: selected }), developerInstructions: options.instructions,
    }, 60_000);
    thread = text(object(opened.thread).id);
    model = text(opened.model);
    const sandbox = object(opened.sandbox), folder = text(opened.cwd) || text(object(opened.thread).cwd);
    if (!isolated && sandbox.type === 'readOnly') {
      throw new LiveAgentError('client', options.home
        ? 'Con la cuenta emparejada, Codex necesita una versión más reciente de Windows 11 para trabajar en su copia. Actualiza Windows y vuelve a intentarlo.'
        : 'Codex solo puede leer porque no tiene su aislamiento de Windows. Configúralo desde Codex o actualiza Windows 11, y vuelve a intentarlo.');
    }
    if (!thread || (options.resume && thread !== options.resume) || sandbox.type !== 'workspaceWrite' || sandbox.networkAccess !== false ||
        opened.approvalPolicy !== (isolated ? 'on-request' : 'untrusted') || !isAbsolute(folder) || relative(cwd, folder) !== '') {
      throw new Error('Codex no confirmó que trabajaría solo en su copia.');
    }
    server.onEvent = read;
    server.onServerRequest = ask;
    server.onFailure = error => {
      turn = '';
      closePermissions();
      if (!closing) onEvent({ type: 'closed', message: oneLine(error.message, 400) });
    };
  } catch (error) {
    closing = true;
    server?.close();
    if (error instanceof LiveAgentError) throw error;
    const failure = failureOf({ message: error instanceof Error ? error.message : '' });
    throw new LiveAgentError(failure.reason, failure.message, { cause: error });
  }

  return {
    get model() { return model; },
    get models() { return info.models; },
    get account() { return info.account; },
    get conversation() { return thread; },
    get busy() { return !!turn || !!starting; },
    steers: true,
    async send(message) {
      if (starting) await starting.catch(() => {});
      if (turn) {
        const steered = await server.request('turn/steer', { threadId: thread, expectedTurnId: turn, input: input(message) }).then(() => true, () => false);
        // El turno pudo terminar justo antes: entonces el mensaje abre uno nuevo.
        if (steered) return 'steered';
      }
      const request = server.request('turn/start', { threadId: thread, ...(options.effort && { effort: options.effort }), input: input(message) }, 60_000);
      starting = request;
      try {
        const started = text(object((await request).turn).id);
        if (starting === request) { turn ||= started; starting = null; }
        return 'started';
      } catch (error) {
        starting = null;
        const failure = failureOf({ message: error instanceof Error ? error.message : '' });
        throw new LiveAgentError(failure.reason, failure.message, { cause: error });
      }
    },
    answer(id, allow) {
      const request = permissions.get(id);
      if (!request) return;
      permissions.delete(id);
      server.send({ id: request.id, result: allow ? request.approve : request.decline });
    },
    async interrupt() {
      if (starting) await starting.catch(() => {});
      if (!turn || stopping) return;
      stopping = true;
      await server.request('turn/interrupt', { threadId: thread, turnId: turn });
    },
    async close() {
      closing = true;
      server.close();
    },
  };
}
