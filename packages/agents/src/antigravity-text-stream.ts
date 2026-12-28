import { isAbsolute, relative } from 'node:path';
import type { AgentTokenUsage } from '../../contracts/src/cli-agent-project.ts';

// This boundary intentionally accepts less than the interactive/ACP transports.
// https://antigravity.google/docs/cli/headless/ (stream-json, one init per process).
type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function nonNegInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const MAX_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_CHARS = 256 * 1024;
const BUILTIN_TOOL_NAME = /^[a-zA-Z0-9_-]{1,96}$/;
const MCP_TOOL_NAME = /^mcp(?:__|:)/i;
export const AGY_AUTH_ERROR = /authentication required|not logged in|sign in|unauthenticated|not authenticated|please log in|login required/i;
export const AGY_QUOTA_ERROR = /\bRESOURCE_EXHAUSTED\b|quota.?reached|rate.?limit|usage.?limit|out of (?:tokens|credits)/i;

function extractStreamUsage(raw: unknown, conversationId: string): AgentTokenUsage | null {
  if (!object(raw)) return null;
  const inputTokens = nonNegInt(raw.input_tokens ?? raw.inputTokens);
  const outputTokens = nonNegInt(raw.output_tokens ?? raw.outputTokens);
  const cachedInputTokens = nonNegInt(raw.cache_read_tokens ?? raw.cached_input_tokens ?? raw.cacheReadInputTokens);
  const totalTokens = nonNegInt(raw.total_tokens ?? raw.totalTokens) ?? (
    inputTokens !== null && outputTokens !== null ? nonNegInt(inputTokens + outputTokens) : null
  );
  if (inputTokens === null && outputTokens === null && cachedInputTokens === null && totalTokens === null) return null;
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalTokens,
    usageKey: conversationId ? `${conversationId}:1` : null,
  };
}

export type AntigravityRejectReason =
  | 'init' | 'tools' | 'event' | 'login' | 'quota' | 'process' | 'profile' | 'timeout' | 'cancelled' | 'permission';

export function rejectedTurn(reason: AntigravityRejectReason) {
  // Never relay provider diagnostics, login links or raw events to the operator.
  const explanations: Record<AntigravityRejectReason, string> = {
    init: 'Antigravity no confirmó a tiempo el agente, el modelo y el modo estricto. No se envió la ficha.',
    tools: 'Antigravity intentó usar o exponer herramientas fuera del turno de solo texto. ARCONTE detuvo la operación.',
    event: 'Se rechazó un evento que no corresponde al turno de texto autorizado.',
    login: 'Antigravity necesita iniciar sesión con la suscripción del usuario en el cliente oficial (agy login).',
    quota: 'Antigravity alcanzó el límite de uso o cuota de la suscripción. Intenta de nuevo cuando se restablezca.',
    process: 'El cliente de Antigravity no terminó limpiamente.',
    profile: 'No se pudo validar el cliente o la configuración temporal de Antigravity.',
    timeout: 'Antigravity agotó el tiempo del turno. Comprueba su estado antes de iniciar otro.',
    cancelled: 'Se canceló el turno de Antigravity.',
    permission: 'No hay autorización vigente para este contenido.',
  };
  return Object.assign(new Error(explanations[reason]), { code: 'AGY_' + reason.toUpperCase() });
}

export class AntigravityTextStream {
  private conversation = '';
  private answer: string | undefined;
  private partial = '';
  private usage: AgentTokenUsage | null = null;
  private input = false;
  private response = false;
  private providerError = false;
  private sent = false;
  private ended = false;
  private hasTools = false;
  private buffered = '';
  private bytes = 0;
  private decoder = new TextDecoder('utf-8', { fatal: true });
  private expected: { agent: string; model: string; cwd: string };

  constructor(expected: { agent: string; model: string; cwd: string }) {
    this.expected = { ...expected };
  }

  get ready() { return !!this.conversation && !this.buffered && !this.sent && !this.ended; }
  get conversationId() { return this.conversation; }
  get partialOutput() { return this.answer ?? this.partial; }
  get tokenUsage(): AgentTokenUsage | null { return this.usage ? { ...this.usage } : null; }

  // The only write to the client. There is no prompt on argv or automatic retry.
  submit(text: string) {
    if (!this.ready) throw rejectedTurn('init');
    this.sent = true;
    return JSON.stringify({ event: 'user', message: { content: text } }) + '\n';
  }

  push(chunk: Buffer) {
    try {
      this.bytes += chunk.byteLength;
      if (this.ended || this.bytes > MAX_STREAM_BYTES) throw rejectedTurn('event');
      this.buffered += this.decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = this.buffered.indexOf('\n')) !== -1) {
        const line = this.buffered.slice(0, newline);
        this.buffered = this.buffered.slice(newline + 1);
        this.consume(JSON.parse(line));
      }
    } catch (error) {
      this.ended = true;
      if (error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('AGY_')) {
        throw error;
      }
      throw rejectedTurn(this.hasTools ? 'tools' : this.conversation ? 'event' : 'init');
    }
  }

  finish() {
    if (this.ended) throw rejectedTurn('event');
    this.ended = true;
    try {
      if (this.decoder.decode() || this.buffered || !this.answer) throw rejectedTurn('event');
      return this.answer;
    } catch { throw rejectedTurn('event'); }
  }

  private consume(event: unknown) {
    if (!object(event) || this.answer !== undefined) throw rejectedTurn('event');
    if ('tool_info' in event || 'subagent_info' in event || 'tool_name' in event || 'tool' in event) {
      this.hasTools = true;
      throw rejectedTurn('tools');
    }
    if (event.error || (event.model !== undefined && event.model !== this.expected.model) ||
        (this.conversation && event.conversation_id !== undefined && event.conversation_id !== this.conversation)) {
      throw rejectedTurn('event');
    }
    if (!this.conversation) {
      const init = event.init;
      if (event.event !== 'init' || !object(init) || typeof event.conversation_id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(event.conversation_id) ||
        typeof init.cwd !== 'string' || !isAbsolute(init.cwd) || relative(this.expected.cwd, init.cwd) !== '' ||
        init.agent !== this.expected.agent || init.model !== this.expected.model ||
        init.permission_mode !== 'strict' || !Array.isArray(init.tools) || init.tools.length > 128 ||
        init.tools.some(item => typeof item !== 'string')) {
        throw rejectedTurn('init');
      }
      // agy 1.5+ lists built-in CLI tool declarations in init even when strict policy + deny rules block them.
      // Reject immediately if any external MCP tool leaked into the isolated profile.
      if (init.tools.some(item => MCP_TOOL_NAME.test(String(item)))) {
        this.hasTools = true;
        throw rejectedTurn('tools');
      }
      if (init.tools.some(item => !BUILTIN_TOOL_NAME.test(String(item)))) {
        throw rejectedTurn('init');
      }
      this.conversation = event.conversation_id;
      return;
    }
    if (!this.sent) throw rejectedTurn('event');
    const body = event.event === 'step_update' ? event.step_update : event.event === 'result' ? event.result : undefined;
    if (!object(body) || body.conversation_id !== this.conversation ||
        (body.model !== undefined && body.model !== this.expected.model)) {
      throw rejectedTurn('event');
    }
    if (body.step_type === 'tool' || body.step_type === 'subagent' ||
        'tool_info' in body || 'tool_name' in body || 'subagent_info' in body || 'tool' in body) {
      this.hasTools = true;
      throw rejectedTurn('tools');
    }
    if (body.error || (event.event === 'result' && body.status !== 'SUCCESS')) {
      const detail = typeof body.error === 'string' ? body.error : '';
      if (AGY_QUOTA_ERROR.test(detail)) throw rejectedTurn('quota');
      if (AGY_AUTH_ERROR.test(detail)) throw rejectedTurn('login');
      throw rejectedTurn('event');
    }
    const stepUsage = extractStreamUsage(body.usage, this.conversation);
    if (stepUsage) this.usage = stepUsage;
    if (event.event === 'result') {
      if (this.providerError || !this.input || !this.response || body.status !== 'SUCCESS' || body.num_turns !== 1 ||
        typeof body.response !== 'string' || !body.response.trim() || body.response.length > MAX_RESPONSE_CHARS) {
        throw rejectedTurn('event');
      }
      this.answer = body.response;
      return;
    }
    if (body.state !== 'ACTIVE' && body.state !== 'DONE') throw rejectedTurn('event');
    switch (body.step_type) {
      case 'user_input':
        if (this.input) throw rejectedTurn('event');
        if (body.state === 'DONE') this.input = true;
        break;
      case 'agent_response':
        if (!this.input) throw rejectedTurn('event');
        if (typeof body.text_delta === 'string' && this.partial.length < MAX_RESPONSE_CHARS) {
          this.partial = (this.partial + body.text_delta).slice(0, MAX_RESPONSE_CHARS);
        }
        if (body.state === 'DONE') this.response = true;
        break;
      case 'checkpoint':
        if (!this.input) throw rejectedTurn('event');
        break;
      case 'error_message':
        // agy 1.6 announces a failed turn before the result that carries the cause.
        // Wait for that result to tell quota from sign-in, and never accept an answer after it.
        this.providerError = true;
        break;
      default: throw rejectedTurn('event');
    }
  }
}
