import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateNativeExecutable } from '../../core/src/security-primitives.ts';
import type { LiveAction, LiveModel } from '../../contracts/src/live-chat.ts';
import { isModelEffort } from '../../contracts/src/model-effort.ts';
import { buildAllowedCliEnv } from './cli-agent-runner.ts';
import {
  count, LiveAgentError, liveTempEnv, object, oneLine, resetTime, shownCommand, shownPath, shownSearch, text, type JsonObject, type LiveAgent, type LiveAgentOptions,
  type LiveClientInfo,
} from './live-agent.ts';
import { terminateCliProcessTree } from './process-tree.ts';

/**
 * Claude Code en vivo: el binario instalado por la persona, con JSON en ambos sentidos.
 * El modo seguro deja fuera ganchos, complementos y servidores MCP ajenos. Las ediciones dentro de la copia no preguntan; lo demás sí.
 */

const maxLine = 16 * 1024 * 1024;
const tools = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'WebSearch', 'WebFetch'];
const actions: Record<string, LiveAction> = {
  Read: 'read', Glob: 'search', Grep: 'search', Edit: 'edit', Write: 'edit', Bash: 'command', WebSearch: 'web', WebFetch: 'web',
};

/** Cuenta y modelos de Claude Code. Se pregunta fuera del proyecto para que este no influya. */
export async function inspectLiveClaude(options: Pick<LiveAgentOptions, 'executable' | 'clientVersion' | 'spawnProcess'>): Promise<LiveClientInfo> {
  const cwd = await mkdtemp(join(tmpdir(), 'arconte-claude-'));
  try {
    const agent = await openLiveClaude({ ...options, cwd, temp: cwd, model: '', instructions: 'ARCONTE', onEvent() {} });
    const { account, models } = agent;
    await agent.close();
    return { account, models };
  } finally { await rm(cwd, { recursive: true, force: true }).catch(() => {}); }
}

/** Los alias del cliente apuntan a modelos concretos: se muestran una vez y por su nombre completo. */
function modelsOf(listed: unknown): LiveModel[] {
  const found = new Map<string, LiveModel>();
  for (const item of Array.isArray(listed) ? listed.map(object) : []) {
    const id = text(item.resolvedModel) || text(item.value);
    if (!id || found.has(id)) continue;
    const named = /^[A-Z][a-z]+ \d[\d.]*/.exec(text(item.description))?.[0];
    const efforts = (Array.isArray(item.supportedEffortLevels) ? item.supportedEffortLevels : []).filter(isModelEffort);
    found.set(id, { id, name: named ? 'Claude ' + named : text(item.displayName) || id, ...(efforts.length && { efforts }), ...(item.value === 'default' && { isDefault: true }) });
  }
  return [...found.values()];
}

function describe(cwd: string, name: string, input: JsonObject): { action: LiveAction; title: string; detail: string } {
  const action = actions[name] ?? 'tool';
  const path = text(input.file_path) || text(input.path);
  const title = action === 'command' ? shownCommand(cwd, text(input.command))
    : action === 'edit' || action === 'read' ? shownPath(cwd, path)
      : action === 'search' ? shownSearch(cwd, text(input.pattern), path) : action === 'web' ? (name === 'WebSearch' ? `«${text(input.query).replace(/[«»]/g, '"')}»` : text(input.url))
        : name.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '');
  // Entero: la respuesta de la persona vale para esto y para nada más.
  return { action, title: action === 'command' ? title : oneLine(title || name, Infinity), detail: oneLine(text(input.description)) };
}

export async function openLiveClaude(options: LiveAgentOptions): Promise<LiveAgent> {
  const { cwd, onEvent } = options;
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--replay-user-messages', ...(options.model ? ['--model', options.model] : []), ...(options.effort ? ['--effort', options.effort] : []),
    '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--permission-mode', 'acceptEdits', '--permission-prompt-tool', 'stdio',
    '--tools', tools.join(','), '--append-system-prompt', options.instructions, ...(options.resume ? ['--resume', options.resume] : [])];
  const env = { ...buildAllowedCliEnv('claude'), ...liveTempEnv(options.temp) };
  const start = options.spawnProcess ?? ((executable, argv, folder, environment) => {
    const safe = validateNativeExecutable(executable, 'claude.exe');
    if (!safe) throw new LiveAgentError('client', 'No se encontró Claude Code en este equipo.');
    return spawn(safe, [...argv], { cwd: folder, env: environment, stdio: 'pipe', windowsHide: true });
  });
  const child = start(options.executable, args, cwd, env);

  let model = options.model, conversation = options.resume ?? null;
  let account: string | null = null, models: LiveModel[] = [];
  let busy = false, stopping = false, ended = false, closing = false;
  let limit: { resetsAt?: string } | null = null, failure: LivePauseReasonOfTurn | null = null;
  let errors = '';
  /** Mensajes enviados que el cliente todavía no ha leído. Si termina un turno y queda alguno, empieza otro solo. */
  const unread = new Set<string>();
  const permissions = new Map<string, JsonObject>();
  const controls = new Map<string, { done: (value: JsonObject) => void; fail: (error: Error) => void }>();
  let finished!: () => void;
  const exit = new Promise<void>(done => { finished = done; });

  const write = (value: JsonObject) => { if (!ended) child.stdin.write(JSON.stringify(value) + '\n'); };
  const control = (request: JsonObject, wait = 30_000) => new Promise<JsonObject>((done, fail) => {
    if (ended) { fail(new Error('Claude Code se cerró.')); return; }
    const id = randomUUID();
    const timer = setTimeout(() => { controls.delete(id); fail(new Error('Claude Code tardó demasiado en responder.')); }, wait);
    const settle = <T>(run: (value: T) => void) => (value: T) => { clearTimeout(timer); controls.delete(id); run(value); };
    controls.set(id, { done: settle(done), fail: settle(fail) });
    write({ type: 'control_request', request_id: id, request });
  });

  const closePermissions = () => { for (const id of [...permissions.keys()]) { permissions.delete(id); onEvent({ type: 'permission-closed', id }); } };

  function finishTurn(message: JsonObject) {
    const failed = message.is_error === true || (text(message.subtype) !== '' && message.subtype !== 'success');
    if (!stopping && !failed && unread.size) return;
    // Al detener se descarta lo que quedara por leer: la persona pidió parar, no seguir con lo siguiente.
    if (stopping && unread.size) { void control({ subtype: 'interrupt' }).catch(() => {}); return; }
    busy = false;
    unread.clear();
    closePermissions();
    const wasStopping = stopping;
    stopping = false;
    if (wasStopping || !failed) { failure = limit = null; onEvent({ type: 'turn', status: wasStopping ? 'interrupted' : 'completed' }); return; }
    const detail = text(message.result) || (Array.isArray(message.errors) ? message.errors.map(text).join(' ') : '');
    const reason = failure ?? (limit || /\b(?:usage|session|weekly|rate|spending)\b.{0,20}\blimit\b|\bquota\b/i.test(detail) ? 'quota'
      : /\blogin\b|authenticat|unauthori[sz]ed|\b401\b/i.test(detail) ? 'account'
        : /\bmodel\b.{0,80}(?:not (?:exist|found|available|supported)|access)/i.test(detail) ? 'model' : 'client');
    const resetsAt = reason === 'quota' ? limit?.resetsAt : undefined;
    failure = limit = null;
    onEvent({ type: 'turn', status: 'failed', reason, message: oneLine(detail, 400) || 'Claude Code no completó el turno.', ...(resetsAt && { resetsAt }) });
  }

  function read(message: JsonObject) {
    const type = text(message.type);
    if (type === 'control_response') {
      const response = object(message.response), waiting = controls.get(text(response.request_id));
      if (response.subtype === 'success') waiting?.done(object(response.response));
      else waiting?.fail(new Error(oneLine(text(response.error)) || 'Claude Code rechazó la petición.'));
      return;
    }
    if (type === 'control_cancel_request') {
      const id = text(message.request_id);
      if (permissions.delete(id)) onEvent({ type: 'permission-closed', id });
      return;
    }
    if (type === 'control_request') {
      const id = text(message.request_id), request = object(message.request);
      if (request.subtype !== 'can_use_tool') {
        write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'ARCONTE no ofrece esta función.' } });
        return;
      }
      const input = object(request.input), tool = text(request.tool_name);
      // Las herramientas de ARCONTE ya vienen aprobadas con la conversación.
      if (options.mcp?.some(server => tool.startsWith(`mcp__${server.name}__`))) {
        write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'allow', updatedInput: input } } });
        return;
      }
      permissions.set(id, input);
      const shown = describe(cwd, tool, input);
      onEvent({ type: 'permission', id, ...shown, detail: shown.detail || oneLine(text(request.decision_reason)) });
      return;
    }
    if (type === 'system') {
      if (message.subtype !== 'init') return;
      model = text(message.model) || model;
      conversation = text(message.session_id) || conversation;
      busy = true;
      return;
    }
    if (type === 'rate_limit_event') {
      const info = object(message.rate_limit_info);
      const resetsAt = resetTime(info.resetsAt);
      limit = info.status === 'rejected' ? { ...(resetsAt && { resetsAt }) } : null;
      return;
    }
    // Lo de un subagente pertenece a la herramienta que lo llamó.
    if (message.parent_tool_use_id) return;
    if (type === 'stream_event') {
      const delta = object(object(message.event).delta);
      if (delta.type === 'text_delta' && text(delta.text)) onEvent({ type: 'text', text: text(delta.text) });
      return;
    }
    const content = object(message.message).content;
    if (type === 'assistant') {
      const problem = text(message.error);
      if (problem) {
        failure = problem === 'rate_limit' || problem === 'billing_error' ? 'quota' : problem === 'authentication_failed' ? 'account'
          : problem === 'model_not_found' ? 'model' : 'client';
        return;
      }
      for (const part of Array.isArray(content) ? content.map(object) : []) {
        if (part.type === 'text' && text(part.text).trim()) onEvent({ type: 'message', text: text(part.text) });
        if (part.type === 'tool_use') {
          const { action, title } = describe(cwd, text(part.name), object(part.input));
          onEvent({ type: 'activity', id: text(part.id), action, title: oneLine(title), state: 'running' });
        }
      }
      return;
    }
    if (type === 'user') {
      if (message.isReplay) { unread.delete(text(message.uuid)); return; }
      for (const part of Array.isArray(content) ? content.map(object) : []) {
        if (part.type === 'tool_result') onEvent({ type: 'activity', id: text(part.tool_use_id), action: 'tool', title: '', state: part.is_error ? 'failed' : 'done' });
      }
      return;
    }
    if (type !== 'result') return;
    // Lo de este turno. La entrada llega repartida: lo nuevo, lo que se guardó en caché y lo que ya estaba.
    const usage = object(message.usage), cached = count(usage.cache_read_input_tokens);
    const input = count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + cached, output = count(usage.output_tokens);
    if (input + output) onEvent({ type: 'usage', usage: { input, cached, output } });
    finishTurn(message);
  }

  let rest = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-2000); });
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    if (rest.length > maxLine) { rest = ''; terminateCliProcessTree(child); return; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let message: JsonObject;
      // Un aviso suelto del cliente no es parte del protocolo.
      try { message = object(JSON.parse(line)); } catch { continue; }
      read(message);
    }
  });
  const end = () => {
    if (ended) return;
    ended = true;
    busy = false;
    for (const waiting of [...controls.values()]) waiting.fail(new Error(oneLine(errors) || 'Claude Code se cerró.'));
    closePermissions();
    finished();
    if (!closing) onEvent({ type: 'closed', message: oneLine(errors, 400) || 'Claude Code se cerró.' });
  };
  child.stdin.on('error', () => {});
  child.once('error', end);
  child.once('close', end);

  const agent: LiveAgent = {
    get model() { return model; },
    get models() { return models; },
    get account() { return account; },
    get conversation() { return conversation; },
    get busy() { return busy; },
    steers: true,
    async send(message) {
      if (ended) throw new LiveAgentError('client', 'Claude Code se cerró.');
      const uuid = randomUUID(), started = !busy;
      busy = true;
      unread.add(uuid);
      write({ type: 'user', uuid, message: { role: 'user', content: [{ type: 'text', text: message }] }, parent_tool_use_id: null });
      return started ? 'started' : 'steered';
    },
    answer(id, allow) {
      const input = permissions.get(id);
      if (!input) return;
      permissions.delete(id);
      write({ type: 'control_response', response: { subtype: 'success', request_id: id,
        response: allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'La persona no lo autorizó. Sigue sin hacerlo o explica qué falta.' } } });
    },
    async interrupt() {
      if (!busy || stopping) return;
      stopping = true;
      await control({ subtype: 'interrupt' });
    },
    async close() {
      if (ended) return;
      closing = true;
      child.stdin.end();
      const timer = setTimeout(() => terminateCliProcessTree(child), busy ? 0 : 3000);
      await Promise.race([exit, new Promise(done => setTimeout(done, 10_000).unref())]);
      clearTimeout(timer);
    },
  };

  try {
    const hello = await control({ subtype: 'initialize', hooks: null });
    const connected = object(hello.account);
    account = text(connected.email) || (text(connected.tokenSource) === 'none' ? '' : text(connected.tokenSource)) || null;
    models = modelsOf(hello.models);
    model ||= models.find(item => item.isDefault)?.id ?? '';
    if (options.mcp?.length) {
      await control({ subtype: 'mcp_set_servers', servers: Object.fromEntries(options.mcp.map(server =>
        [server.name, { type: 'stdio', command: server.command, args: server.args, env: { ...server.env } }])) });
      const { mcpServers } = await control({ subtype: 'mcp_status' });
      const connected = (Array.isArray(mcpServers) ? mcpServers.map(object) : []).filter(server => server.status === 'connected').map(server => server.name);
      if (options.mcp.some(server => !connected.includes(server.name))) throw new Error('Claude Code no conectó las herramientas de ARCONTE.');
    }
  } catch (error) {
    closing = true;
    terminateCliProcessTree(child);
    const detail = error instanceof Error ? error.message : '';
    throw new LiveAgentError(/log ?in|authenticat/i.test(detail) ? 'account' : 'client', detail || 'Claude Code no arrancó.', { cause: error });
  }
  return agent;
}

type LivePauseReasonOfTurn = 'quota' | 'account' | 'model' | 'client';
