import { assertNoSymlinkSegments, buildCleanChildEnv, executablePathDirectories, isLocalAbsolutePath, isUncOrDevicePath, resolveAgyExecutable, validateNativeExecutable } from '../../core/src/security-primitives.ts';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { quotaCheckpointPause, safeQuotaEvidence, safeQuotaReference } from '../../core/src/quota-work.ts';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { providerAccount, type AuthorizeProviderDispatch, type DispatchPermit, type ProviderAccount } from './provider-account.ts';
import { attachClaudeForge, attachClaudeVisualImageMcp, type ForgeMcpLaunch, type VisualImageMcpLaunch } from './forge-agent-launch.ts';
import { terminateCliProcessTree } from './process-tree.ts';
import { forgeAgentTurnBudgetMs } from '../../contracts/src/forge.ts';
import { availableEfforts, isModelEffort, type ModelEffort } from '../../contracts/src/model-effort.ts';
import {
  cliAgentLimits,
  type AgentQuotaWindow,
  type AgentTokenUsage,
  type CliAgentProvider,
  type CliAgentRun,
} from '../../contracts/src/cli-agent-project.ts';

export interface CliAgentStreamEvent {
  provider: CliAgentProvider;
  type: string;
  sessionId: string | null;
  data: Record<string, unknown>;
}

export interface CliAgentExecutionOptions {
  forgeMcp?: ForgeMcpLaunch;
  /** Puente de imágenes de ARCONTE para Claude Code (solo `provider === 'claude'`, incompatible con `forgeMcp`). */
  visualImageMcp?: VisualImageMcpLaunch;
  provider: CliAgentProvider;
  executable: string;
  cwd: string;
  model: string;
  effort?: ModelEffort;
  prompt: string;
  file?: string;
  content?: string;
  fileAbsolutePath?: string;
  sessionId?: string | null;
  readOnly?: boolean;
  allowedTools?: readonly string[];
  beforeSend?: () => void;
  /** Un turno de Claude autorizado puede esperar al resto del grupo antes de crear el proceso. */
  waitForDispatch?: (signal: AbortSignal) => Promise<void>;
  captureQuotaOutput?: boolean;
  authorizeDispatch?: AuthorizeProviderDispatch;
  onStreamEvent?: (event: CliAgentStreamEvent) => void;
  signal: AbortSignal;
  spawnProcess?: (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;
  verifyClaudeAuth?: (executable: string, cwd: string, env: NodeJS.ProcessEnv) => Promise<ProviderAccount | null | void>;
}

export type CliAgentExecutionResult = Pick<CliAgentRun, 'status' | 'output' | 'message' | 'sessionId'> & {
  effectiveModel?: string | null;
  tokenUsage?: AgentTokenUsage | null;
  quotaWindow?: AgentQuotaWindow | null;
};

const maxBufferBytes = 4 * 1024 * 1024;
const timeoutMs = 240_000;
const safeSessionIdPattern = /^[a-zA-Z0-9._:-]{1,128}$/;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nonNegInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function clampPercent(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? Number(value.toFixed(2))
    : null;
}

function formatResetsAt(raw: unknown): string | null {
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

/**
 * Extracts official numeric token counters while strictly ignoring USD billing/cost fields and credentials.
 */
function extractCliTokenUsage(
  parsed: Record<string, unknown>,
  sessionId: string | null,
  isAnthropicDisjointBuckets = false,
): AgentTokenUsage | null {
  const usage = object(parsed.usage ?? parsed.tokenUsage ?? parsed.token_usage ?? parsed.tokens ?? parsed.stats);
  let source = usage;
  if (Object.keys(source).length === 0 && parsed.modelUsage) {
    const modelEntries = Object.values(object(parsed.modelUsage)).map(object).filter(entry => Object.keys(entry).length > 0);
    if (modelEntries.length === 1) source = modelEntries[0]!;
  }
  if (Object.keys(source).length === 0) return null;

  const inputTokens = nonNegInt(
    source.input_tokens ?? source.inputTokens ?? source.promptTokenCount ?? source.prompt_tokens ?? source.input,
  );
  const outputTokens = nonNegInt(
    source.output_tokens ?? source.outputTokens ?? source.candidatesTokenCount ?? source.completion_tokens ?? source.output,
  );
  const cacheRead = nonNegInt(source.cache_read_input_tokens ?? source.cacheReadInputTokens);
  const cacheCreation = nonNegInt(
    source.cache_creation_input_tokens ?? source.cacheCreationInputTokens,
  );
  // A generic cache counter is a subtotal, not evidence of a cache hit.
  const aggregate = nonNegInt(source.cached_input_tokens ?? source.cachedInputTokens ?? source.cachedContentTokenCount);
  const cachedInputTokens = cacheRead !== null && cacheCreation !== null
    ? nonNegInt(cacheRead + cacheCreation)
    : aggregate ?? cacheRead ?? cacheCreation;

  const explicitTotal = nonNegInt(source.total_tokens ?? source.totalTokens ?? source.totalTokenCount ?? source.total);
  const totalTokens = explicitTotal ?? (
    inputTokens !== null && outputTokens !== null
      ? nonNegInt(inputTokens + outputTokens + (isAnthropicDisjointBuckets ? (cachedInputTokens ?? 0) : 0))
      : null
  );

  if (inputTokens === null && outputTokens === null && cachedInputTokens === null && totalTokens === null) {
    return null;
  }

  const explicitUsageKey = text(source.usageKey ?? source.usage_key ?? parsed.usageKey ?? parsed.usage_key).trim();
  const turnOrMsgId = text(parsed.uuid ?? parsed.turn_id ?? parsed.turnId ?? parsed.request_id ?? parsed.requestId ?? parsed.message_id).trim();
  const rawKey = explicitUsageKey || (sessionId && turnOrMsgId ? `${sessionId}:${turnOrMsgId}` : '');
  const usageKey = rawKey && rawKey.length <= 256 ? rawKey : null;

  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    ...(isAnthropicDisjointBuckets && cacheRead !== null && cachedInputTokens !== null &&
      cacheRead <= cachedInputTokens ? { cacheReadTokens: cacheRead } : {}),
    ...(isAnthropicDisjointBuckets && cacheCreation !== null && cachedInputTokens !== null &&
      cacheCreation <= cachedInputTokens ? { cacheCreationTokens: cacheCreation } : {}),
    totalTokens,
    usageKey,
  };
}

function extractCliQuotaWindow(parsed: Record<string, unknown>): AgentQuotaWindow | null {
  const container = object(parsed.quotaWindow ?? parsed.quota_window ?? parsed.quota ?? parsed.rateLimits ?? parsed.rate_limits ?? parsed.rate_limit_info ?? parsed.rate_limit);
  const primary = object(container.primary ?? container.window ?? container);
  if (Object.keys(primary).length === 0) return null;

  let usedPercent = clampPercent(primary.usedPercent ?? primary.used_percent ?? primary.utilizationPercent);
  let remainingPercent = clampPercent(primary.remainingPercent ?? primary.remaining_percent ?? primary.quotaRemainingPercent);
  if (usedPercent !== null && remainingPercent === null) {
    remainingPercent = Number((100 - usedPercent).toFixed(2));
  } else if (remainingPercent !== null && usedPercent === null) {
    usedPercent = Number((100 - remainingPercent).toFixed(2));
  }
  if (usedPercent === null && remainingPercent === null && primary.resetsAt === undefined && primary.resets_at === undefined) {
    return null;
  }
  const windowLabel = (
    text(primary.windowLabel ?? primary.window_label ?? primary.rateLimitType ?? primary.window ?? primary.period).trim() || 'primary'
  ).slice(0, 128);
  const resetsAt = formatResetsAt(primary.resetsAt ?? primary.resets_at ?? primary.resetAt ?? primary.reset_at);
  const rawObserved = text(primary.observedAt ?? parsed.observedAt).trim();
  const observedAt = rawObserved && Number.isFinite(Date.parse(rawObserved)) ? rawObserved : new Date().toISOString();

  return {
    windowLabel,
    usedPercent,
    remainingPercent,
    resetsAt,
    observedAt,
  };
}

function validateSessionId(sessionId: string | null | undefined): string | null {
  if (sessionId === undefined || sessionId === null) return null;
  const trimmed = sessionId.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('-') || !safeSessionIdPattern.test(trimmed)) {
    throw new Error('El identificador de sesión CLI no cumple el formato seguro permitido.');
  }
  return trimmed;
}

function assertSafeWorkspaceCwd(cwd: string): string {
  const trimmed = cwd.trim();
  if (/[\0\r\n]/.test(cwd) || !isLocalAbsolutePath(trimmed)) {
    throw new Error('El directorio de trabajo del agente CLI no es válido o utiliza ruta UNC.');
  }
  const resolved = resolve(trimmed);
  try {
    assertNoSymlinkSegments(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('El directorio de trabajo del agente CLI no existe.');
    throw new Error('No se permiten enlaces simbólicos o reparse points en el directorio de trabajo CLI.');
  }
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('El directorio de trabajo del agente CLI debe ser una carpeta real.');
  }
  const real = realpathSync(resolved);
  if (isUncOrDevicePath(real)) {
    throw new Error('No se permiten destinos UNC en el directorio de trabajo CLI.');
  }
  return resolved;
}

function clampOutput(raw: string): { output: string; truncated: boolean } {
  const clean = raw.toWellFormed().trim();
  if (clean.length <= cliAgentLimits.output) return { output: clean, truncated: false };
  return { output: clean.slice(0, cliAgentLimits.output).toWellFormed().trim(), truncated: true };
}

function errorFriendlyMessage(provider: CliAgentProvider, detail: string): string {
  const label = provider === 'claude'
    ? 'Claude Code'
    : provider === 'gemini'
      ? 'Gemini 4 (Antigravity CLI)'
      : provider === 'kimi'
        ? 'Kimi (OpenCode)'
        : provider === 'deepseek'
          ? 'DeepSeek (OpenCode)'
          : 'OpenCode';
  if (/\bRESOURCE_EXHAUSTED\b|quota.?reached|quota|rate.?limit|usage.?limit|credit|insufficient|out of (?:tokens|credits|(?:extra )?usage)|limit reached/i.test(detail)) {
    return `${label} alcanzó el límite de uso o cuota de la cuenta. Intenta de nuevo cuando se restablezca.`;
  }
  if (/auth|login|unauthorized|unauthenticated|forbidden|sign.?in/i.test(detail)) {
    return `${label} requiere iniciar sesión con la cuenta configurada antes de ejecutar.`;
  }
  return detail ? `${label} informó: ${detail.slice(0, 320)}` : `${label} no pudo completar la solicitud.`;
}

export function parseClaudeOutput(stdout: string, stderr: string, exitCode: number | null): CliAgentExecutionResult {
  const trimmed = stdout.trim();
  let streamUsage: AgentTokenUsage | null = null;
  let streamQuota: AgentQuotaWindow | null = null;
  let streamSessionId: string | null = null;

  if (trimmed) {
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('{')) continue;
      try {
        const evt = object(JSON.parse(line));
        const sid = text(evt.session_id) || text(evt.sessionId) || null;
        if (sid) streamSessionId = sid;
        const msgObj = object(evt.message);
        const candidateUsage =
          extractCliTokenUsage(evt, sid ?? streamSessionId, true) ??
          (Object.keys(msgObj).length > 0 ? extractCliTokenUsage(msgObj, sid ?? streamSessionId, true) : null);
        if (candidateUsage) streamUsage = candidateUsage;
        const candidateQuota = extractCliQuotaWindow(evt);
        if (candidateQuota) streamQuota = candidateQuota;
      } catch {
        /* Ignore non-JSON lines while scanning stream telemetry. */
      }
    }

    for (const candidate of [trimmed, ...trimmed.split(/\r?\n/).reverse()]) {
      if (!candidate.trim().startsWith('{')) continue;
      try {
        const parsed = object(JSON.parse(candidate));
        const evtType = text(parsed.type);
        if (evtType && evtType !== 'result') continue;
        if (!evtType && typeof parsed.result !== 'string' && typeof parsed.is_error !== 'boolean' && !Array.isArray(parsed.errors)) continue;
        const sid = text(parsed.session_id) || text(parsed.sessionId) || streamSessionId;
        const usageModels = Object.keys(object(parsed.modelUsage)).filter(Boolean);
        const effectiveModel = text(parsed.model).trim() || (usageModels.length === 1 ? usageModels[0]! : null);
        const tokenUsage = extractCliTokenUsage(parsed, sid, true) ?? streamUsage;
        const quotaWindow = extractCliQuotaWindow(parsed) ?? streamQuota;
        const resultText = text(parsed.result) || text(parsed.message) || text(object(parsed.content).text);
        const isError = parsed.is_error === true || (Array.isArray(parsed.errors) && parsed.errors.length > 0);
        if (isError || exitCode !== 0) {
          const detail = Array.isArray(parsed.errors) ? parsed.errors.map(String).join(' ') : resultText || stderr.trim();
          return {
            status: 'failed',
            output: '',
            message: errorFriendlyMessage('claude', detail),
            sessionId: sid,
            effectiveModel,
            ...(tokenUsage ? { tokenUsage } : {}),
            ...(quotaWindow ? { quotaWindow } : {}),
          };
        }
        if (evtType === 'result' || resultText) {
          const { output, truncated } = clampOutput(resultText);
          return {
            status: output ? 'completed' : 'failed',
            output,
            message: truncated ? 'Se guardó la respuesta hasta el límite de longitud.' : output ? null : 'Claude Code terminó sin respuesta de texto.',
            sessionId: sid,
            effectiveModel,
            ...(tokenUsage ? { tokenUsage } : {}),
            ...(quotaWindow ? { quotaWindow } : {}),
          };
        }
      } catch {
        /* Try next line candidate. */
      }
    }
  }
  return { status: 'interrupted', output: '', message: 'Claude Code cerró el transporte sin confirmar el resultado.', sessionId: streamSessionId,
    ...(streamQuota ? { quotaWindow: streamQuota } : {}) };
}

export function parseOpenCodeOutput(provider: CliAgentProvider, stdout: string, stderr: string, exitCode: number | null): CliAgentExecutionResult {
  let sessionId: string | null = null;
  let effectiveModel: string | null = null;
  let tokenUsage: AgentTokenUsage | null = null;
  let quotaWindow: AgentQuotaWindow | null = null;
  const parts: string[] = [];
  let errorDetail = '';
  const trimmed = stdout.trim();
  for (const line of trimmed.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw || !raw.startsWith('{')) continue;
    try {
      const event = object(JSON.parse(raw));
      const sid = text(event.sessionID) || text(event.session_id) || text(event.sessionId) || text(object(event.part).sessionID);
      if (sid) sessionId = sid;
      const part = object(event.part);
      const evtModel = text(event.model).trim() || text(event.modelID).trim() || text(part.model).trim() || text(part.modelID).trim();
      if (evtModel) effectiveModel = evtModel;
      const extractedUsage = extractCliTokenUsage(event, sessionId) ?? extractCliTokenUsage(part, sessionId);
      if (extractedUsage) tokenUsage = extractedUsage;
      const extractedQuota = extractCliQuotaWindow(event) ?? extractCliQuotaWindow(part);
      if (extractedQuota) quotaWindow = extractedQuota;
      const type = text(event.type);
      if (type === 'text' && text(part.text)) parts.push(text(part.text));
      else if (type === 'text' && text(event.text)) parts.push(text(event.text));
      else if (type === 'error' || event.error) {
        const errObj = object(event.error);
        errorDetail = text(errObj.message) || text(event.message) || text(event.error) || raw;
      } else if (text(event.result)) {
        parts.push(text(event.result));
      } else if (type === 'item.completed' && text(object(event.item).text)) {
        parts.push(text(object(event.item).text));
      }
    } catch {
      /* Ignore non-JSON lines and inspect fallback below. */
    }
  }
  const telemetry = {
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(quotaWindow ? { quotaWindow } : {}),
  };
  if (errorDetail) {
    return { status: 'failed', output: '', message: errorFriendlyMessage(provider, errorDetail), sessionId, effectiveModel, ...telemetry };
  }
  if (exitCode !== 0) {
    return { status: exitCode === null ? 'interrupted' : 'failed', output: '', message: errorFriendlyMessage(provider, stderr.trim()),
      sessionId, effectiveModel, ...telemetry };
  }
  const combined = parts.join('').trim() || (trimmed && !trimmed.startsWith('{') ? trimmed : '');
  if (combined) {
    const { output, truncated } = clampOutput(combined);
    return {
      status: 'completed',
      output,
      message: truncated ? 'Se guardó la respuesta hasta el límite de longitud.' : null,
      sessionId,
      effectiveModel,
      ...telemetry,
    };
  }
  if (exitCode === 0) {
    return { status: 'failed', output: '', message: 'El agente terminó sin devolver texto visible.', sessionId, effectiveModel, ...telemetry };
  }
  return { status: 'failed', output: '', message: errorFriendlyMessage(provider, stderr.trim() || trimmed), sessionId, effectiveModel, ...telemetry };
}

export function parseGeminiAgyOutput(stdout: string, stderr: string, exitCode: number | null): CliAgentExecutionResult {
  const trimmed = stdout.trim();
  let parsed: Record<string, unknown> = {};
  if (trimmed) {
    for (const candidate of [trimmed, ...trimmed.split(/\r?\n/).reverse()]) {
      const line = candidate.trim();
      if (!line.startsWith('{')) continue;
      try {
        const next = object(JSON.parse(line));
        if (Object.keys(next).length > 0) {
          parsed = next;
          break;
        }
      } catch {
        /* Try next line candidate. */
      }
    }
  }
  return agyResult(parsed, stderr.trim(), exitCode, trimmed);
}

function agyResult(
  parsed: Record<string, unknown>,
  stderr: string,
  exitCode: number | null,
  fallback = '',
  streamTelemetry?: { tokenUsage?: AgentTokenUsage | null; quotaWindow?: AgentQuotaWindow | null },
): CliAgentExecutionResult {
  const sid = text(parsed.conversation_id) || text(parsed.conversationId) || text(parsed.session_id) || text(parsed.sessionId) || null;
  const effectiveModel = text(parsed.model).trim() || text(parsed.model_id).trim() || text(parsed.modelName).trim() || null;
  const tokenUsage = extractCliTokenUsage(parsed, sid) ?? streamTelemetry?.tokenUsage ?? null;
  const quotaWindow = extractCliQuotaWindow(parsed) ?? streamTelemetry?.quotaWindow ?? null;
  const telemetry = {
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(quotaWindow ? { quotaWindow } : {}),
  };
  const rawStatus = parsed.status;
  const validStatus = rawStatus === undefined || rawStatus === null || rawStatus === 'SUCCESS' ||
    (typeof rawStatus === 'string' && rawStatus.trim() === '');
  const errorDetail = text(parsed.error) || text(object(parsed.error).message);
  const resultText = text(parsed.result) || text(parsed.response) || text(parsed.text);
  if (exitCode !== 0 || !validStatus || errorDetail) {
    const detail = errorDetail || stderr || (!validStatus ? `Estado ${text(rawStatus) || String(rawStatus)}` : '') || fallback;
    return { status: 'failed', output: '', message: errorFriendlyMessage('gemini', detail), sessionId: sid, effectiveModel, ...telemetry };
  }
  if (resultText.trim()) {
    const { output, truncated } = clampOutput(resultText);
    return {
      status: 'completed',
      output,
      message: truncated ? 'Se guardó la respuesta hasta el límite de longitud.' : null,
      sessionId: sid,
      effectiveModel,
      ...telemetry,
    };
  }
  return {
    status: 'failed',
    output: '',
    message: 'Gemini 4 (Antigravity CLI) terminó sin respuesta de texto.',
    sessionId: sid,
    effectiveModel,
    ...telemetry,
  };
}

// Conserva el evento terminal aunque los step_update anteriores superen el búfer de salida.
function agyResultStream(onStreamEvent?: (event: CliAgentStreamEvent) => void) {
  let partial = '';
  let bytes = 0;
  let result: Record<string, unknown> = {};
  let observedUsage: AgentTokenUsage | null = null;
  let observedQuota: AgentQuotaWindow | null = null;
  let latestSid: string | null = null;

  function push(chunk: string) {
    const lines = chunk.split('\n');
    for (const [i, line] of lines.entries()) {
      bytes += Buffer.byteLength(line);
      if (bytes <= maxBufferBytes) partial += line;
      if (i === lines.length - 1) break;
      if (bytes <= maxBufferBytes && partial.trim()) {
        try {
          const event = object(JSON.parse(partial));
          const resultObj = object(event.result);
          const sid =
            text(event.conversation_id) ||
            text(event.conversationId) ||
            text(event.session_id) ||
            text(resultObj.conversation_id) ||
            text(resultObj.conversationId) ||
            null;
          if (sid) latestSid = sid;
          const usage = extractCliTokenUsage(event, latestSid) ?? extractCliTokenUsage(resultObj, latestSid);
          if (usage) observedUsage = usage;
          const quota = extractCliQuotaWindow(event) ?? extractCliQuotaWindow(resultObj);
          if (quota) observedQuota = quota;
          if (event.event === 'result') result = resultObj;
          if (onStreamEvent && Object.keys(event).length > 0) {
            try {
              onStreamEvent({
                provider: 'gemini',
                type: text(event.event) || text(event.type) || 'message',
                sessionId: latestSid,
                data: { ...(usage ? { tokenUsage: usage } : {}), ...(quota ? { quotaWindow: quota } : {}) },
              });
            } catch {
              /* Observer errors must not interrupt stream parsing. */
            }
          }
        } catch { /* agy también puede emitir avisos. */ }
      }
      partial = '';
      bytes = 0;
    }
  }
  function finish(stderr: string, code: number | null): CliAgentExecutionResult {
    push('\n');
    if (!text(result.status).trim() || (result.status === 'SUCCESS' &&
        (!text(result.response).trim() || (result.error != null && result.error !== '')))) {
      return {
        status: 'failed',
        output: '',
        sessionId: null,
        ...(observedUsage ? { tokenUsage: observedUsage } : {}),
        ...(observedQuota ? { quotaWindow: observedQuota } : {}),
        message: 'Antigravity terminó sin un evento result válido en stream-json.' +
          (stderr.trim() ? ' ' + errorFriendlyMessage('gemini', stderr.trim()) : ''),
      };
    }
    return agyResult(result, stderr.trim(), code, '', { tokenUsage: observedUsage, quotaWindow: observedQuota });
  }
  return { push, finish };
}

function createLineStreamNotifier(provider: CliAgentProvider, onStreamEvent?: (event: CliAgentStreamEvent) => void,
  evidenceModel?: string, resumedSession?: string | null) {
  let remainder = '';
  let skipLongLine = false;
  let latestSid: string | null = null;
  let terminalClaude: string | null = null;
  let lastQuota: AgentQuotaWindow | null = null;
  let evidenceSession = resumedSession ?? null;
  let observedModel: string | null = null;
  let identityConflict = false;
  const visible = new Map<string, string>();
  let length = 0;

  function observeReply(event: Record<string, unknown>) {
    if (!evidenceModel || event.parent_tool_use_id != null || !['assistant', 'system', 'result'].includes(text(event.type))) return;
    if (event.type === 'system' && event.subtype !== 'init') return;
    const sid = text(event.session_id);
    if (!safeSessionIdPattern.test(sid) || sid.startsWith('-') || (evidenceSession && sid !== evidenceSession)) {
      identityConflict = true;
      return;
    }
    evidenceSession = sid;
    const message = object(event.message);
    const model = text(event.type === 'assistant' ? message.model : event.model);
    if (model && model !== evidenceModel) identityConflict = true;
    if (model === evidenceModel) observedModel = model;
    if (identityConflict || event.type !== 'assistant' || message.role !== 'assistant' || !Array.isArray(message.content)) return;
    const id = text(message.id);
    if (!safeSessionIdPattern.test(id) || id.startsWith('-') || visible.has(id) || visible.size >= 256) return;
    let reply = '';
    for (const raw of message.content) {
      const block = object(raw);
      if (block.type === 'text' && typeof block.text === 'string' && length + reply.length < cliAgentLimits.output) {
        reply += block.text.slice(0, cliAgentLimits.output - length - reply.length);
      }
    }
    if (reply) { visible.set(id, reply); length += reply.length; }
  }
  return {
    push(chunk: string) {
      if (!onStreamEvent && !evidenceModel) return;
      const parts = (remainder + chunk).split(/\r?\n/);
      remainder = parts.pop() ?? '';
      for (const raw of parts) {
        if (skipLongLine) { skipLongLine = false; continue; }
        if (raw.length > maxBufferBytes) continue;
        const line = raw.trim();
        if (!line.startsWith('{')) continue;
        try {
          const parsed = object(JSON.parse(line));
          if (Object.keys(parsed).length === 0) continue;
          const sid =
            text(parsed.session_id) ||
            text(parsed.sessionId) ||
            text(parsed.sessionID) ||
            text(parsed.conversation_id) ||
            text(parsed.conversationId) ||
            latestSid;
          if (sid) latestSid = sid;
          if (provider === 'claude') {
            observeReply(parsed);
            if (parsed.type === 'result' && parsed.parent_tool_use_id == null) terminalClaude = line;
          }
          const quotaWindow = extractCliQuotaWindow(parsed);
          if (quotaWindow) lastQuota = quotaWindow;
          const tokenUsage = extractCliTokenUsage(parsed, sid, provider === 'claude');
          onStreamEvent?.({
            provider,
            type: text(parsed.type) || text(parsed.event) || 'result',
            sessionId: sid,
            data: { ...(tokenUsage ? { tokenUsage } : {}), ...(quotaWindow ? { quotaWindow } : {}) },
          });
        } catch {
          /* Ignore partial or non-JSON diagnostic lines. */
        }
      }
      if (remainder.length > maxBufferBytes) { remainder = ''; skipLongLine = true; }
    },
    flush() {
      if (remainder.trim()) this.push('\n');
      remainder = '';
    },
    quotaReply() {
      if (identityConflict || !evidenceSession || !safeQuotaReference(evidenceSession)) return null;
      const terminal = terminalClaude && parseClaudeOutput(terminalClaude, '', 0);
      if (terminal && (terminal.sessionId !== evidenceSession || (terminal.effectiveModel && terminal.effectiveModel !== evidenceModel))) return null;
      const model = (terminal && terminal.effectiveModel) || observedModel;
      if (!model || model !== evidenceModel || !safeQuotaReference(model)) return null;
      const record = terminalClaude ? object(JSON.parse(terminalClaude)) : {};
      const output = terminal && terminal.status === 'completed' && typeof record.result === 'string' &&
        (record.subtype === undefined || record.subtype === 'success') ? terminal.output : [...visible.values()].join('\n\n');
      return { output: safeQuotaEvidence(clampOutput(output).output), sessionId: evidenceSession, effectiveModel: model };
    },
    claudeResult(stderr: string, code: number | null) {
      const result = parseClaudeOutput(terminalClaude ?? '', stderr, code);
      return { ...result, sessionId: result.sessionId ?? latestSid, quotaWindow: result.quotaWindow ?? lastQuota };
    },
  };
}

const baseCliEnvKeys = new Set([
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  'DO_NOT_TRACK', 'DISABLE_TELEMETRY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'ANTHROPIC_TELEMETRY', 'GEMINI_TELEMETRY_ENABLED', 'OPENCODE_DISABLE_TELEMETRY',
]);

const providerExtraEnvKeys: Record<CliAgentProvider, ReadonlySet<string>> = {
  claude: new Set(['CLAUDE_CONFIG_DIR']),
  gemini: new Set(),
  opencode: new Set(['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR']),
  kimi: new Set(['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR']),
  deepseek: new Set(['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR']),
};

export function buildAllowedCliEnv(provider: CliAgentProvider, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return buildCleanChildEnv({ allowedKeys: [...baseCliEnvKeys, ...providerExtraEnvKeys[provider]], baseEnv });
}

function assertSafeNativeCommand(command: string, cwd: string): string {
  const trimmed = command.trim();
  if (!trimmed || command.includes('\0') || /[\r\n]/.test(command)) {
    throw new Error('Ruta de ejecutable CLI inválida.');
  }
  if (isUncOrDevicePath(trimmed)) {
    throw new Error('No se permiten ejecutables CLI en rutas UNC o dispositivos.');
  }
  if (/\.(?:cmd|bat)$/i.test(trimmed)) {
    throw new Error('Solo se permiten ejecutables nativos (.exe) para agentes CLI sin pasar por cmd.exe.');
  }
  if (/^[a-z0-9_-][a-z0-9_.-]*$/i.test(trimmed)) {
    const name = process.platform === 'win32' && !/\.[a-z\d]+$/i.test(trimmed) ? trimmed + '.exe' : trimmed;
    for (const dir of executablePathDirectories(process.env.PATH ?? '')) {
      const inside = relative(cwd, dir);
      if (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep)) continue;
      const executable = validateNativeExecutable(join(dir, name), name);
      if (executable) return executable;
    }
  }
  const validated = validateNativeExecutable(trimmed);
  if (!validated) throw new Error('El ejecutable CLI debe ser un archivo local sin enlaces simbólicos.');
  return validated;
}

async function defaultVerifyClaudeAuth(executable: string, cwd: string, env: NodeJS.ProcessEnv): Promise<ProviderAccount | null> {
  const safeExe = assertSafeNativeCommand(executable, cwd);
  return new Promise((resolveAuth, rejectAuth) => {
    execFile(safeExe, ['auth', 'status', '--json'], { cwd, env, timeout: 5000, maxBuffer: 32 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) {
        rejectAuth(new Error('Claude Code requiere una sesión activa de suscripción claude.ai antes de ejecutar.'));
        return;
      }
      try {
        const parsed = object(JSON.parse(String(stdout ?? '{}').trim() || '{}'));
        if (parsed.loggedIn !== true || parsed.authMethod !== 'claude.ai') {
          rejectAuth(new Error('Se requiere una sesión de suscripción claude.ai verificada en Claude Code.'));
          return;
        }
        resolveAuth(providerAccount('claude-code', parsed.email, parsed.orgId));
      } catch {
        rejectAuth(new Error('No se pudo verificar la suscripción de Claude Code.'));
      }
    });
  });
}

/**
 * Ejecuta la comprobación de cuenta en una carpeta temporal vacía, nunca en el proyecto:
 * `claude auth status` lee el `.claude/settings.json` de la carpeta donde corre, así que
 * un proyecto podía influir en la comprobación que decide a qué cuenta se envía el trabajo.
 */
export async function verifyClaudeAuthOutsideProject(
  verifier: NonNullable<CliAgentExecutionOptions['verifyClaudeAuth']>,
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<ProviderAccount | null | void> {
  const isolated = mkdtempSync(join(tmpdir(), 'arconte-claude-auth-'));
  try {
    return await verifier(executable, isolated, env);
  } finally {
    try { rmSync(isolated, { recursive: true, force: true }); } catch { /* Carpeta vacía en el directorio temporal. */ }
  }
}

// Margen para que el cliente cierre sus flujos tras una pausa por cuota; supera el tiempo máximo de taskkill.
const quotaAbortCloseGraceMs = 5000;

function defaultSpawn(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  const safeCommand = assertSafeNativeCommand(command, cwd);
  return spawn(safeCommand, args, { cwd, env, stdio: 'pipe', windowsHide: true });
}

// OpenCode's one-shot text endpoint accepts a model and prompt without opening a session or invoking agent tools.
// Its private server announces a loopback URL over stdout and exits when its stdin closes.
async function runOpenCodeText(options: CliAgentExecutionOptions, cwd: string, env: NodeJS.ProcessEnv,
  prompt: string, authorize: AuthorizeProviderDispatch): Promise<CliAgentExecutionResult> {
  const password = randomBytes(32).toString('base64url');
  const separator = options.model.indexOf('/');
  if (options.model.length > 240 || !/^[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*)+$/.test(options.model)) {
    throw new Error('El modelo de OpenCode requiere identificadores de proveedor y modelo válidos.');
  }
  const payload = JSON.stringify({ model: { providerID: options.model.slice(0, separator), id: options.model.slice(separator + 1) }, prompt });
  const configDir = env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
  if (!isAbsolute(configDir) || /^(?:\\\\|\/\/)/.test(configDir)) throw new Error('La ubicación del perfil de OpenCode requiere supervisión en el cliente oficial.');
  // OpenCode applies the process document alongside the user's policies. More privileged policies can take precedence.
  const config = JSON.stringify({ policies: [{ action: 'plugin.use', resource: '*', effect: 'deny' }] });
  const spawnProcess = options.spawnProcess ?? defaultSpawn;
  const permit = await authorize(null, options.signal, options.model);
  if (!permit) return { status: 'cancelled', output: '', sessionId: null, message: 'Envío cancelado.' };
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]);
  permit();
  signal.throwIfAborted();
  const child = spawnProcess(options.executable, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'], cwd,
    { ...env, OPENCODE_PASSWORD: password, OPENCODE_CONFIG_DIR: configDir, OPENCODE_CONFIG_CONTENT: config });
  const closed = new Promise<void>(resolveClose => child.once('close', () => resolveClose()));
  const halted = new AbortController();
  const onClose = () => halted.abort(new Error('Se cerró el cliente local de OpenCode.'));
  child.on('error', onClose);
  child.once('close', onClose);
  child.stdin.on('error', onClose);
  child.stderr.resume();
  const live = AbortSignal.any([signal, halted.signal]);
  let submitted = false;
  try {
    const port = await new Promise<number>((ok, fail) => {
      let line = '';
      const stop = () => { child.stdout.off('data', read); live.removeEventListener('abort', abort); };
      const abort = () => { stop(); fail(live.reason); };
      const read = (chunk: string) => {
        line += chunk;
        const end = line.indexOf('\n');
        if (end < 0 && line.length <= 4096) return;
        stop();
        try {
          const address = end >= 0 && end < 4096 ? JSON.parse(line.slice(0, end)).url : null;
          if (typeof address !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(address)) throw new Error();
          ok(Number(new URL(address).port));
        } catch { fail(new Error('OpenCode no confirmó una dirección local válida.')); }
      };
      child.stdout.setEncoding('utf8').on('data', read);
      live.addEventListener('abort', abort, { once: true });
      if (live.aborted) abort();
    });
    child.stdout.resume();
    if (!port) throw new Error('OpenCode no confirmó el puerto local.');
    function request(path: string, body?: string): Promise<unknown> {
      return new Promise((ok, fail) => {
        const req = httpRequest({ hostname: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST',
          agent: false, signal: live, auth: 'opencode:' + password, headers: body === undefined ? {} :
            { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('error', fail);
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBufferBytes) req.destroy(new Error('La respuesta local de OpenCode superó el límite.'));
            else chunks.push(chunk);
          });
          res.on('end', () => {
            if (res.statusCode !== 200) {
              fail(new Error(`El servidor local de OpenCode respondió HTTP ${res.statusCode}.`));
              return;
            }
            try {
              ok(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
              fail(new Error('OpenCode devolvió una respuesta inválida.'));
            }
          });
        });
        req.on('error', fail);
        if (body !== undefined) submitted = true;
        req.end(body);
      });
    }
    async function verifyPlugins() {
      try {
        // This metadata-only route waits for plugin activation at the SAME global location used by generate.text.
        // GET /api/plugin alone can return an empty inventory while OpenCode is still loading user plugins.
        const metadata = object(await request('/api/experimental/voice/models'));
        if (!Array.isArray(object(metadata.data).models)) throw new Error();
        const query = new URLSearchParams({ 'location[directory]': configDir });
        const inventory = object(await request('/api/plugin?' + query));
        const directory = text(object(inventory.location).directory);
        if (!isAbsolute(directory) || relative(configDir, directory) !== '' || !Array.isArray(inventory.data)) throw new Error();
        const plugins = inventory.data.map(object);
        if (!plugins.some(plugin => plugin.id === 'opencode.config.policy') || plugins.some(plugin =>
          !text(plugin.id) || object(plugin.source).type !== 'builtin' || object(plugin.state).status !== 'active')) throw new Error();
      } catch {
        live.throwIfAborted();
        throw new Error('OpenCode no pudo confirmar que solo hay plugins integrados activos. Continúa en el cliente oficial con supervisión.');
      }
    }
    await verifyPlugins();
    options.beforeSend?.();
    permit();
    live.throwIfAborted();
    const response = object(await request('/api/experimental/generate/text', payload));
    const { output, truncated } = clampOutput(text(object(response.data).text));
    if (!output) throw new Error('OpenCode terminó sin respuesta de texto.');
    return { status: 'completed', output, sessionId: null, message: truncated ? 'Se guardó la respuesta hasta el límite de longitud.' : null };
  } catch (error) {
    if (!submitted) throw error;
    return { status: 'interrupted', output: '', sessionId: null,
      message: 'OpenCode no confirmó el resultado después del envío. ' + (error instanceof Error ? error.message : '') };
  } finally {
    child.stdin.end();
    const kill = setTimeout(() => terminateCliProcessTree(child), 1000);
    let deadline: NodeJS.Timeout | undefined;
    const stalled = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* The process may have exited without closing its streams. */ }
        reject(new Error('El cierre del servidor local de OpenCode quedó sin confirmar.'));
      }, 5000);
    });
    try { await Promise.race([closed, stalled]); } catch (error) {
      if (!submitted) throw error;
    } finally { clearTimeout(kill); clearTimeout(deadline); }
  }
}

/** Resultado interno: el canal MCP de imágenes no se confirmó antes del envío. */
const visualMcpFallback = Symbol('visual-mcp-fallback');

/** Cuenta o permiso no confirmados antes del envío: el turno falla cerrado y nunca cae al respaldo de texto. */
class VisualDispatchDeniedError extends Error {
  constructor(message = 'Cambió la cuenta de Claude Code.') { super(message); }
}

export async function runCliAgent(options: CliAgentExecutionOptions): Promise<CliAgentExecutionResult> {
  const { effort, model } = options;
  let validatedSessionId: string | null = null;
  try {
    validatedSessionId = validateSessionId(options.sessionId);
  } catch (error) {
    return {
      status: 'failed',
      output: '',
      message: error instanceof Error ? error.message : 'Identificador de sesión inválido.',
      sessionId: null,
    };
  }

  if (options.signal.aborted) {
    return { status: 'cancelled', output: '', message: 'La instrucción se canceló antes del envío.', sessionId: validatedSessionId };
  }
  if (effort !== undefined && (options.provider !== 'claude' || !isModelEffort(effort) ||
      !availableEfforts('claude', model).includes(effort))) {
    return { status: 'failed', output: '', sessionId: validatedSessionId,
      message: 'El modelo elegido no admite ese nivel de esfuerzo. Revisa el modelo y el esfuerzo.' };
  }
  if (options.waitForDispatch && (options.provider !== 'claude' || !options.authorizeDispatch || !options.readOnly ||
      validatedSessionId || options.forgeMcp || options.visualImageMcp || options.allowedTools?.length !== 0)) {
    return { status: 'failed', output: '', sessionId: null,
      message: 'El grupo requiere un turno nuevo de Claude con autorización de lectura y sin herramientas.' };
  }
  if (options.provider === 'gemini' && options.authorizeDispatch) {
    return { status: 'failed', output: '', sessionId: null,
      message: 'Gemini CLI puede ejecutar hooks y plugins del perfil fuera del alcance autorizado. Continúa en el cliente oficial de Antigravity con supervisión.' };
  }
  if (/\.(?:cmd|bat)$/i.test(options.executable.trim())) {
    return {
      status: 'failed',
      output: '',
      message: 'Solo se permiten ejecutables nativos (.exe) para agentes CLI sin pasar por cmd.exe.',
      sessionId: validatedSessionId,
    };
  }

  let effectiveCwd = options.cwd;
  if (options.provider === 'claude' || options.authorizeDispatch) {
    if (options.provider === 'claude' && (options.readOnly === false || options.allowedTools?.some(name => !['Read', 'Grep', 'Glob'].includes(name)))) {
      return { status: 'failed', output: '', message: 'La escritura de Claude requiere un canal de aprobación y aislamiento verificados.', sessionId: validatedSessionId };
    }
    try {
      effectiveCwd = assertSafeWorkspaceCwd(options.cwd);
    } catch (error) {
      return {
        status: 'failed',
        output: '',
        message: error instanceof Error ? error.message : 'Directorio de trabajo inválido.',
        sessionId: validatedSessionId,
      };
    }
  }

  const env = buildAllowedCliEnv(options.provider);
  if (options.forgeMcp && (options.provider !== 'claude' || !options.authorizeDispatch || validatedSessionId ||
      options.readOnly === false || options.allowedTools?.length || options.onStreamEvent)) {
    throw new Error('FORJA requiere una sesión nueva de Claude de solo lectura, sin herramientas nativas.');
  }
  if (options.visualImageMcp && (options.forgeMcp || options.provider !== 'claude')) {
    throw new Error('El puente de imágenes de ARCONTE solo admite Claude Code y no se combina con FORJA.');
  }
  const visualImageMcp = options.provider === 'claude' ? options.visualImageMcp : undefined;
  let permit: DispatchPermit | null | undefined;
  let approvedClaudeAccount: string | undefined;
  const basePrompt = options.file && typeof options.content === 'string'
    ? `Archivo adjunto del proyecto (${options.file}):\n\n${options.content}\n\nInstrucción:\n${options.prompt}`
    : options.prompt;
  const prompt = visualImageMcp
    ? `${basePrompt}\n\n[ARCONTE] Si necesitas crear o ilustrar una imagen y guardarla en el proyecto, usa la herramienta MCP ` +
      '`generate_image` (prompt y, opcionalmente, relativePath, aspectRatio o size). ARCONTE elegirá automáticamente el mejor ' +
      'modelo de imagen disponible y te devolverá la relativePath del archivo guardado.'
    : basePrompt;
  if (options.authorizeDispatch && options.provider !== 'claude') {
    try {
      if (validatedSessionId || options.readOnly === false) throw new Error('La consulta requiere una sesión nueva y acceso de solo lectura.');
      return await runOpenCodeText(options, effectiveCwd, env, prompt, options.authorizeDispatch);
    } catch (error) {
      return { status: options.signal.aborted ? 'cancelled' : 'failed', output: '', sessionId: null,
        message: error instanceof Error ? error.message : 'El cliente no pudo enviar la consulta.' };
    }
  }
  if (options.provider === 'claude' && (options.authorizeDispatch || options.verifyClaudeAuth || !options.spawnProcess)) {
    let authCwd: string | undefined;
    try {
      authCwd = mkdtempSync(join(tmpdir(), 'arconte-claude-auth-'));
      const verifier = options.verifyClaudeAuth ?? defaultVerifyClaudeAuth;
      const account = await verifier(options.executable, authCwd, env);
      if (options.authorizeDispatch) {
        permit = options.signal.aborted ? null : await options.authorizeDispatch(account ?? null, options.signal);
        if (!permit || options.signal.aborted) {
          return { status: 'cancelled', output: '', message: 'El envío a Claude Code se canceló en el broker de permisos.', sessionId: validatedSessionId };
        }
        const current = await verifier(options.executable, authCwd, env);
        if (current?.key !== account?.key) throw new Error('La cuenta activa de Claude Code cambió antes del envío.');
        approvedClaudeAccount = current?.key;
        if (options.waitForDispatch) {
          options.signal.throwIfAborted();
          await options.waitForDispatch(options.signal);
          options.signal.throwIfAborted();
          if (!approvedClaudeAccount || (await verifier(options.executable, authCwd, env))?.key !== approvedClaudeAccount) {
            throw new Error('La cuenta de Claude Code cambió mientras se preparaba el grupo.');
          }
        }
        if (options.signal.aborted) {
          return { status: 'cancelled', output: '', message: 'La instrucción se canceló antes del envío.', sessionId: validatedSessionId };
        }
      }
    } catch (error) {
      return {
        status: options.signal.aborted ? 'cancelled' : 'failed',
        output: '',
        message: error instanceof Error ? error.message : 'No se pudo verificar la suscripción de Claude Code.',
        sessionId: validatedSessionId,
      };
    } finally { if (authCwd) rmSync(authCwd, { recursive: true, force: true }); }
  }

  let args: string[];
  let stdinText: string | undefined;
  let agyStream: ReturnType<typeof agyResultStream> | undefined;
  const captureClaude = options.provider === 'claude' && options.captureQuotaOutput === true;
  const streamClaude = Boolean(options.onStreamEvent || options.forgeMcp || captureClaude);
  const effortArgs = effort === undefined ? [] : ['--effort', effort];
  const claudePlainArgs = (): string[] => {
    const tools = (options.allowedTools ?? (options.forgeMcp ? [] : ['Read', 'Grep', 'Glob'])).join(',');
    const plain = ['-p', '--output-format', streamClaude ? 'stream-json' : 'json', '--model', model, ...effortArgs,
      ...(streamClaude ? ['--verbose'] : []),
      '--safe-mode',
      '--setting-sources', 'user',
      '--strict-mcp-config',
      ...(options.forgeMcp ? ['--input-format', 'stream-json',
        '--allowedTools', 'mcp__' + options.forgeMcp.name + '__crc32', '--no-session-persistence'] : []),
      '--permission-mode', 'dontAsk',
      ...(tools ? ['--allowedTools', tools] : []),
      '--tools', tools,
      '--disallowedTools', 'Edit,Write,NotebookEdit',
    ];
    if (validatedSessionId) plain.push('--resume', validatedSessionId);
    return plain;
  };
  if (options.provider === 'claude' && visualImageMcp) {
    const baseTools = [...(options.allowedTools ?? ['Read', 'Grep', 'Glob'])];
    args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', model, ...effortArgs,
        '--safe-mode',
        '--setting-sources', 'user',
        '--strict-mcp-config',
        '--permission-mode', 'dontAsk',
        '--allowedTools', [...baseTools, 'mcp__' + visualImageMcp.name + '__generate_image'].join(','),
        '--tools', baseTools.join(','),
        '--disallowedTools', 'Edit,Write,NotebookEdit',
    ];
    if (validatedSessionId) args.push('--resume', validatedSessionId);
    stdinText = prompt;
  } else if (options.provider === 'claude') {
    args = claudePlainArgs();
    stdinText = prompt;
  } else if (options.provider === 'gemini') {
    const escapedLength = prompt.length + 2 * (prompt.match(/["\\]/g)?.length ?? 0);
    if (escapedLength <= 24_000) {
      args = ['--print=' + prompt, '--output-format', 'json'];
    } else {
      args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--print='];
      stdinText = JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } }) + '\n';
      agyStream = agyResultStream(options.onStreamEvent);
    }
    args.push('--mode', 'plan');
    if (options.model) args.push('--model', options.model);
    if (validatedSessionId) args.push('--conversation', validatedSessionId);
  } else {
    if (options.readOnly) {
      return {
        status: 'failed',
        output: '',
        effectiveModel: null,
        sessionId: null,
        message: `[egm:readonly-unsupported] El cliente de ${options.provider} no garantiza la lectura restringida que requiere esta etapa. Elige Claude Code o Codex.`,
      };
    }
    args = ['run', '--format', 'json', '--model', options.model];
    if (validatedSessionId) args.push('--session', validatedSessionId);
    if (options.fileAbsolutePath) args.push('--file', options.fileAbsolutePath);
    // Sin el separador, un prompt como `--share` o `--file=<ruta>` se leería como opción de `opencode run`.
    args.push('--', options.prompt);
  }

  await options.forgeMcp?.check();
  await visualImageMcp?.check();
  if (options.signal.aborted) return { status: 'cancelled', output: '', message: 'Se canceló antes de iniciar el cliente.', sessionId: validatedSessionId };
  const spawnChild = options.spawnProcess ?? ((command, args, cwd, childEnv) => {
    if (options.provider === 'gemini') {
      const normalizedCmd = command.trim().toLowerCase();
      const executable = (normalizedCmd === 'agy.exe' || normalizedCmd === 'agy')
        ? resolveAgyExecutable({
          env: {
            ...process.env,
            PATH: executablePathDirectories(process.env.PATH ?? '')
              .filter(dir => {
                const inside = relative(cwd, dir);
                return isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep);
              })
              .join(delimiter),
          },
        })
        : validateNativeExecutable(command, 'agy.exe');
      if (!executable) throw new Error('No se encontró un ejecutable local seguro para Antigravity CLI.');
      return defaultSpawn(executable, args, cwd, childEnv);
    }
    return defaultSpawn(command, args, cwd, childEnv);
  });
  // Un turno con el MCP de imágenes que no llega a enviarse por un fallo del canal MCP (no de cuenta
  // ni por cancelación) se repite una vez como turno de texto, con el mismo permiso ya concedido.
  const first = await spawnTurn(args, stdinText, visualImageMcp, prompt);
  if (first !== visualMcpFallback) return first;
  if (options.signal.aborted) return { status: 'cancelled', output: '', message: 'Se canceló antes del envío.', sessionId: validatedSessionId };
  const fallback = await spawnTurn(claudePlainArgs(), basePrompt, undefined, basePrompt);
  return fallback === visualMcpFallback
    ? { status: 'failed', output: '', message: 'No se pudo iniciar Claude Code.', sessionId: validatedSessionId }
    : fallback;

  function spawnTurn(turnArgs: string[], turnStdin: string | undefined, turnVisual: VisualImageMcpLaunch | undefined,
    turnPrompt: string): Promise<CliAgentExecutionResult | typeof visualMcpFallback> {
  const lineNotifier = createLineStreamNotifier(options.provider, agyStream ? undefined : options.onStreamEvent,
    captureClaude ? options.model : undefined, validatedSessionId);
  return new Promise<CliAgentExecutionResult | typeof visualMcpFallback>(resolvePromise => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let aborted = false;
    let submitted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let child: ChildProcessWithoutNullStreams;

    const finish = (result: CliAgentExecutionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      if (options.provider === 'claude' && result.sessionId &&
          (!safeSessionIdPattern.test(result.sessionId) || result.sessionId.startsWith('-') ||
            (validatedSessionId && validatedSessionId !== result.sessionId))) {
        resolvePromise({ status: 'interrupted', output: '', sessionId: validatedSessionId,
          message: 'Claude Code devolvió un identificador de sesión distinto del autorizado.' });
      } else {
        resolvePromise(result);
      }
    };

    const onAbort = () => {
      aborted = true;
      if (options.captureQuotaOutput && options.signal.reason === quotaCheckpointPause) {
        clearTimeout(timer);
        // Si un descendiente conserva abierta la tubería, `close` puede no llegar nunca: pasado el margen
        // el turno se resuelve con la misma forma y sin evidencia de cuota. `finish` cancela este temporizador.
        timer = setTimeout(() => {
          finish({ status: submitted ? 'interrupted' : 'cancelled', output: '', sessionId: validatedSessionId,
            message: submitted ? 'Se interrumpió el cliente después del envío. El proveedor no confirmó la cancelación.' : 'Se canceló antes del envío.' });
        }, quotaAbortCloseGraceMs);
        child.once('close', () => {
          if (settled) return;
          let evidence;
          if (submitted && captureClaude) {
            lineNotifier.flush();
            evidence = lineNotifier.quotaReply();
          } else if (submitted && options.provider === 'gemini') {
            // Only the structured terminal response can attest a visible answer; diagnostic/step frames are never evidence.
            let result = agyStream?.finish('', 0);
            if (!agyStream) {
              try {
                const record = object(JSON.parse(stdout));
                if (record.status === 'SUCCESS') result = agyResult(record, '', 0);
              } catch { /* Incomplete frames are not a terminal response. */ }
            }
            if (result?.status === 'completed' && result.effectiveModel === options.model && result.sessionId &&
                safeSessionIdPattern.test(result.sessionId) && !result.sessionId.startsWith('-') &&
                (!validatedSessionId || validatedSessionId === result.sessionId) && safeQuotaReference(result.sessionId) && safeQuotaReference(result.effectiveModel)) {
              evidence = { output: safeQuotaEvidence(result.output), sessionId: result.sessionId, effectiveModel: result.effectiveModel };
            }
          }
          finish({ status: submitted ? 'interrupted' : 'cancelled', output: '', sessionId: validatedSessionId,
            ...evidence, message: submitted ? 'Se interrumpió el cliente después del envío. El proveedor no confirmó la cancelación.' : 'Se canceló antes del envío.' });
        });
        terminateCliProcessTree(child);
        return;
      }
      terminateCliProcessTree(child);
      finish({ status: submitted ? 'interrupted' : 'cancelled', output: '', sessionId: validatedSessionId,
        message: submitted ? 'Se interrumpió el cliente después del envío. El proveedor no confirmó la cancelación.' : 'Se canceló antes del envío.' });
    };

    try {
      options.beforeSend?.();
      permit?.();
      options.signal.throwIfAborted();
      child = spawnChild(options.executable, turnArgs, effectiveCwd, env);
      submitted = turnStdin === undefined;
    } catch (error) {
      finish({
        status: options.signal.aborted ? 'cancelled' : 'failed',
        output: '',
        message: error instanceof Error ? error.message : 'No se pudo iniciar el cliente CLI.',
        sessionId: validatedSessionId,
      });
      return;
    }

    options.signal.addEventListener('abort', onAbort, { once: true });
    if (options.signal.aborted) { onAbort(); return; }
    timer = setTimeout(() => {
      aborted = true;
      terminateCliProcessTree(child);
      finish({ status: 'interrupted', output: '', message: 'Se agotó el tiempo de espera sin confirmar respuesta.', sessionId: validatedSessionId });
      // Un turno que invoca una capacidad de FORJA espera al clon aislado; el resto conserva los 240 s.
    }, options.forgeMcp ? forgeAgentTurnBudgetMs : timeoutMs);

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if ((options.forgeMcp || turnVisual) && !submitted) return;
      if (agyStream) return agyStream.push(chunk);
      lineNotifier.push(chunk);
      if (options.provider === 'claude' && (options.onStreamEvent || captureClaude)) return;
      if (stdoutBytes >= maxBufferBytes) return;
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      if (stdoutBytes + chunkBytes <= maxBufferBytes) {
        stdout += chunk;
        stdoutBytes += chunkBytes;
      } else {
        stdout += Buffer.from(chunk, 'utf8').subarray(0, maxBufferBytes - stdoutBytes).toString('utf8');
        stdoutBytes = maxBufferBytes;
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderrBytes >= maxBufferBytes) return;
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      if (stderrBytes + chunkBytes <= maxBufferBytes) {
        stderr += chunk;
        stderrBytes += chunkBytes;
      } else {
        stderr += Buffer.from(chunk, 'utf8').subarray(0, maxBufferBytes - stderrBytes).toString('utf8');
        stderrBytes = maxBufferBytes;
      }
    });
    child.on('error', error => {
      if (aborted && options.captureQuotaOutput && options.signal.reason === quotaCheckpointPause) return;
      const couldHaveSent = submitted && (child.pid !== undefined || !('syscall' in error && String(error.syscall).startsWith('spawn')));
      finish({
        status: couldHaveSent ? 'interrupted' : 'failed',
        output: '',
        message: couldHaveSent ? 'El cliente perdió el transporte después del envío sin confirmar el resultado.' : `No se pudo iniciar el proceso: ${error.message}`,
        sessionId: validatedSessionId,
      });
    });
    child.on('close', code => {
      if (aborted) return;
      lineNotifier.flush();
      if (options.provider === 'claude') {
        finish(options.onStreamEvent || captureClaude ? lineNotifier.claudeResult(stderr, code) : parseClaudeOutput(stdout, stderr, code));
      } else if (options.provider === 'gemini') {
        finish(agyStream ? agyStream.finish(stderr, code) : parseGeminiAgyOutput(stdout, stderr, code));
      } else {
        finish(parseOpenCodeOutput(options.provider, stdout, stderr, code));
      }
    });

    child.stdin.on('error', () => { /* Child may close early on fast error. */ });
    if (options.forgeMcp) {
      const launch = options.forgeMcp;
      void (async () => {
        await attachClaudeForge(child, launch, options.signal);
        const verifier = options.verifyClaudeAuth ?? defaultVerifyClaudeAuth;
        const current = await verifyClaudeAuthOutsideProject(verifier, options.executable, env);
        if (!approvedClaudeAccount || current?.key !== approvedClaudeAccount) throw new Error('Cambió la cuenta de Claude Code.');
        await launch.check();
        options.signal.throwIfAborted();
        options.beforeSend?.();
        permit?.();
        submitted = true;
        const user = { type: 'user', message: { role: 'user', content: turnPrompt }, parent_tool_use_id: null };
        child.stdin.end(JSON.stringify(user) + '\n');
      })().catch(() => {
        terminateCliProcessTree(child);
        finish({ status: 'failed', output: '', message: 'Claude Code no acreditó su cuenta y la única herramienta autorizada antes del envío.', sessionId: null });
      });
    } else if (turnVisual) {
      const launch = turnVisual;
      void (async () => {
        await attachClaudeVisualImageMcp(child, launch, options.signal);
        if (options.authorizeDispatch) {
          const verifier = options.verifyClaudeAuth ?? defaultVerifyClaudeAuth;
          // Un verificador que falla (sesión cerrada, cambio a llave de API, tiempo agotado) cuenta como cambio de cuenta.
          let current: Awaited<ReturnType<typeof verifier>>;
          try { current = await verifyClaudeAuthOutsideProject(verifier, options.executable, env); } catch { throw new VisualDispatchDeniedError(); }
          if (!approvedClaudeAccount || current?.key !== approvedClaudeAccount) throw new VisualDispatchDeniedError();
        }
        await launch.check();
        options.signal.throwIfAborted();
        try { options.beforeSend?.(); permit?.(); } catch { throw new VisualDispatchDeniedError('El permiso de envío ya no es vigente.'); }
        submitted = true;
        const user = { type: 'user', message: { role: 'user', content: turnPrompt }, parent_tool_use_id: null };
        child.stdin.end(JSON.stringify(user) + '\n');
      })().catch(error => {
        terminateCliProcessTree(child);
        if (!(error instanceof VisualDispatchDeniedError) && !options.signal.aborted && !submitted && !settled) {
          // Canal MCP caído antes del envío: el proceso viejo no debe resolver el turno; se repite sin imágenes.
          aborted = true;
          settled = true;
          clearTimeout(timer);
          options.signal.removeEventListener('abort', onAbort);
          resolvePromise(visualMcpFallback);
          return;
        }
        finish({ status: options.signal.aborted ? 'cancelled' : 'failed', output: '', sessionId: validatedSessionId,
          message: 'Claude Code no confirmó su cuenta ni la herramienta de imágenes de ARCONTE antes del envío.' });
      });
    } else if (turnStdin !== undefined) {
      submitted = true;
      child.stdin.write(turnStdin, 'utf8', () => child.stdin.end());
    } else {
      child.stdin.end();
    }
  });
  }
}
