import { setTimeout as delay } from 'node:timers/promises';
import { stripReasoningBlocks } from '../../contracts/src/api-workers.ts';
import type { ImageFormat } from '../../contracts/src/forge.ts';
import type {
  ApiImageAspectRatio,
  ApiImageSize,
  ResolvedApiImageProtocol,
} from '../../contracts/src/visual-studio.ts';
import { inspectImageBuffer } from './image-capability.ts';

export { stripReasoningBlocks };

/**
 * Cliente mínimo para endpoints compatibles con la API de chat de OpenAI y generación de imágenes.
 * Solo habla con el origen configurado, rechaza redirecciones y acota el tamaño de la respuesta.
 * Nunca incluye la llave en errores ni en resultados.
 */

export const MAX_WORKER_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_WORKER_IMAGE_RESPONSE_BYTES = 24 * 1024 * 1024;
export const MAX_WORKER_IMAGE_DECODED_BYTES = 16 * 1024 * 1024;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

export class ApiWorkerError extends Error {
  readonly retryable: boolean;
  readonly status: number | null;
  constructor(message: string, retryable = false, status: number | null = null) {
    super(message);
    this.retryable = retryable;
    this.status = status;
  }
}

export interface NormalizedBaseUrl { baseUrl: string; host: string; origin: string; loopback: boolean }

/** Exige HTTPS salvo en loopback; sin credenciales, consulta ni fragmento. */
export function normalizeWorkerBaseUrl(raw: unknown): NormalizedBaseUrl {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 512 || /[\0\r\n\s]/.test(raw.trim())) {
    throw new ApiWorkerError('La URL base es inválida.');
  }
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new ApiWorkerError('La URL base es inválida.'); }
  const loopback = LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new ApiWorkerError('La URL base debe usar HTTPS (HTTP solo en 127.0.0.1, ::1 o localhost).');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ApiWorkerError('La URL base no admite credenciales, consulta ni fragmento.');
  }
  const path = url.pathname.replace(/\/+$/, '');
  return { baseUrl: url.origin + path, host: url.host, origin: url.origin, loopback };
}

export interface WorkerChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

export type WorkerTaskKind = 'front' | 'review' | 'second-opinion' | 'orchestrator';

export interface WorkerModelDefaults { temperature: number; maxOutputTokens: number }

export interface WorkerUsage { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null }

export interface WorkerChatResult {
  content: string;
  model: string | null;
  usage: WorkerUsage | null;
  finishReason: string | null;
  truncated: boolean;
}

/** Temperatura y salida máxima conservadoras según la familia del modelo y el rol en el equipo. */
export function resolveWorkerModelDefaults(model: string, taskKind: WorkerTaskKind = 'front'): WorkerModelDefaults {
  let temperature = 0.2;
  let maxOutputTokens = 4096;
  if (/nemotron.*ultra|deepseek-r1|\bqwq\b|\bo[134](?:-|$)|thinking|reason/i.test(model)) {
    temperature = 0.2;
    maxOutputTokens = 12288;
  } else if (/kimi|coder|codestral|mistral-large|nemotron.*super/i.test(model)) {
    temperature = 0.15;
    maxOutputTokens = 8192;
  } else if (/flash|lightning|\bmini\b|\bnano\b/i.test(model)) {
    temperature = 0.15;
    maxOutputTokens = 4096;
  }
  if (taskKind === 'review' || taskKind === 'orchestrator') {
    temperature = Math.min(temperature, 0.1);
  } else if (taskKind === 'second-opinion') {
    temperature = Math.min(temperature, 0.2);
  }
  return { temperature, maxOutputTokens };
}

export interface WorkerRequestOptions {
  /** Internal guard. Never serialized into the provider request. */
  verifySource?: () => void;
  baseUrl: string;
  apiKey: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
}

async function readCapped(response: Response, maxBytes = MAX_WORKER_RESPONSE_BYTES): Promise<string> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) throw new ApiWorkerError('La respuesta del proveedor supera el límite.');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new ApiWorkerError('La respuesta del proveedor supera el límite.'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function parseRetryAfterMs(value: string | null, nowMs = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.min(Math.max(at - nowMs, 0), 30_000) : null;
}

/** Ventana mínima de la llave que se busca suelta: atrapa la llave recortada o partida en trozos. */
const KEY_REFLECTION_WINDOW = 16;

export function assertResponseDoesNotReflectKey(text: string, apiKey: string | null): void {
  if (!apiKey || apiKey.length < 8) return;
  // El texto crudo puede traer la llave con escapes JSON (-…) que JSON.parse deshace después:
  // se revisa también el JSON ya interpretado y vuelto a serializar.
  const haystacks = [text];
  try {
    haystacks.push(JSON.stringify(JSON.parse(text)));
  } catch {
    // No es JSON: basta con el texto crudo (el llamador lo rechaza después).
  }
  const variants = [
    apiKey,
    encodeURIComponent(apiKey),
    Buffer.from(apiKey, 'utf8').toString('base64'),
    Buffer.from(apiKey, 'utf8').toString('base64url'),
  ];
  // Ventanas cada 8 caracteres más la final: cualquier trozo de 24 o más caracteres de la llave
  // contiene una entera, y la respuesta (que puede traer imágenes en base64) se recorre pocas veces.
  for (let start = 0; start + KEY_REFLECTION_WINDOW <= apiKey.length; start += 8) {
    variants.push(apiKey.slice(start, start + KEY_REFLECTION_WINDOW));
  }
  if (apiKey.length > KEY_REFLECTION_WINDOW) variants.push(apiKey.slice(-KEY_REFLECTION_WINDOW));
  for (const haystack of haystacks) {
    for (const candidate of variants) {
      if (candidate && haystack.includes(candidate)) {
        throw new ApiWorkerError(
          'La respuesta del proveedor reflejó la credencial configurada; se rechazó por seguridad.',
          false,
        );
      }
    }
  }
}

async function request(path: string, init: { method: 'GET' | 'POST'; body?: unknown }, options: WorkerRequestOptions): Promise<unknown> {
  const { baseUrl, origin } = normalizeWorkerBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = Math.min(Math.max(options.maxRetries ?? 3, 0), 5);
  const base = Math.min(Math.max(options.retryBaseMs ?? 1000, 0), 30_000);
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 120_000, 1000), 600_000);
  let lastError: ApiWorkerError = new ApiWorkerError('El proveedor no respondió.', true);
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    options.signal?.throwIfAborted();
    options.verifySource?.();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetchImpl(baseUrl + path, {
        method: init.method,
        redirect: 'manual',
        signal,
        headers: {
          Accept: 'application/json',
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options.apiKey ? { Authorization: 'Bearer ' + options.apiKey } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch (error) {
      if (options.signal?.aborted) throw new ApiWorkerError('Solicitud cancelada.');
      lastError = new ApiWorkerError(timeout.aborted ? 'El proveedor tardó demasiado en responder.' : 'No se pudo conectar con el proveedor.', true);
      if (attempt < maxRetries) await delay(base * 2 ** attempt, undefined, { signal: options.signal });
      continue;
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {});
      throw new ApiWorkerError('El proveedor intentó redirigir la solicitud; se rechazó.');
    }
    if (response.url) {
      let responseOrigin: string;
      try {
        responseOrigin = new URL(response.url).origin;
      } catch {
        await response.body?.cancel().catch(() => {});
        throw new ApiWorkerError('La respuesta llegó con una URL inválida; se rechazó.');
      }
      if (responseOrigin !== origin) {
        await response.body?.cancel().catch(() => {});
        throw new ApiWorkerError('La respuesta llegó de otro origen; se rechazó.');
      }
    }
    if (RETRYABLE.has(response.status)) {
      await response.body?.cancel().catch(() => {});
      lastError = new ApiWorkerError(`El proveedor respondió ${response.status}.`, true, response.status);
      if (attempt < maxRetries) {
        const wait = parseRetryAfterMs(response.headers.get('retry-after')) ?? base * 2 ** attempt;
        await delay(wait, undefined, { signal: options.signal });
      }
      continue;
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new ApiWorkerError('El proveedor rechazó la llave (401/403).', false, response.status);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ApiWorkerError(`El proveedor respondió ${response.status}.`, false, response.status);
    }
    const text = await readCapped(response, options.maxResponseBytes ?? MAX_WORKER_RESPONSE_BYTES);
    assertResponseDoesNotReflectKey(text, options.apiKey);
    try { return JSON.parse(text); } catch { throw new ApiWorkerError('La respuesta del proveedor no es JSON válido.'); }
  }
  throw lastError;
}

const count = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 ? value as number : null;

export async function workerChatCompletion(
  input: { model: string; messages: WorkerChatMessage[]; maxTokens?: number; temperature?: number },
  options: WorkerRequestOptions,
): Promise<WorkerChatResult> {
  const body: Record<string, unknown> = { model: input.model, messages: input.messages, stream: false };
  if (input.maxTokens !== undefined) body.max_tokens = input.maxTokens;
  if (input.temperature !== undefined) body.temperature = input.temperature;
  const data = await request('/chat/completions', { method: 'POST', body }, options) as Record<string, unknown> | null;
  const choice = Array.isArray(data?.choices) ? data.choices[0] as Record<string, unknown> | undefined : undefined;
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason.slice(0, 40) : null;
  const truncated = finishReason === 'length';
  const message = choice?.message as Record<string, unknown> | undefined;
  const rawContent = typeof message?.content === 'string' ? message.content : null;
  const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content : null;
  if (rawContent === null || !rawContent.trim()) {
    if (reasoning && reasoning.trim()) {
      throw new ApiWorkerError('El modelo agotó los tokens en razonamiento interno sin emitir respuesta final.', false);
    }
    throw new ApiWorkerError('La respuesta del proveedor no trae texto.');
  }
  const content = stripReasoningBlocks(rawContent);
  if (!content.trim() && /<think\b/i.test(rawContent)) {
    throw new ApiWorkerError('El modelo solo emitió bloques de razonamiento sin respuesta final.', false);
  }
  const usage = data?.usage && typeof data.usage === 'object' ? data.usage as Record<string, unknown> : null;
  return {
    content,
    model: typeof data?.model === 'string' ? data.model.slice(0, 160) : null,
    usage: usage ? { inputTokens: count(usage.prompt_tokens), outputTokens: count(usage.completion_tokens), totalTokens: count(usage.total_tokens) } : null,
    finishReason,
    truncated,
  };
}

export async function workerListModels(options: WorkerRequestOptions): Promise<string[]> {
  const data = await request('/models', { method: 'GET' }, { ...options, maxRetries: Math.min(options.maxRetries ?? 1, 1) }) as Record<string, unknown> | null;
  const rows = Array.isArray(data?.data) ? data.data : [];
  const ids = rows.map(row => (row as Record<string, unknown>)?.id).filter((id): id is string => typeof id === 'string' && id.length <= 160);
  return [...new Set(ids)].sort().slice(0, 500);
}

export interface WorkerImageInput {
  model: string;
  prompt: string;
  protocol: ResolvedApiImageProtocol;
  size?: ApiImageSize;
  aspectRatio?: ApiImageAspectRatio;
}

export interface WorkerImageResult {
  buffer: Buffer;
  format: ImageFormat;
  width: number;
  height: number;
  hasAlpha: boolean;
  sha256: string;
  sizeBytes: number;
  model: string | null;
  protocolUsed: ResolvedApiImageProtocol;
  revisedPrompt: string | null;
  usage: WorkerUsage | null;
}

const MAX_BASE64_IMAGE_CHARS = Math.ceil((MAX_WORKER_IMAGE_DECODED_BYTES * 4) / 3) + 64;
const SSRF_URL_ERROR =
  'El proveedor devolvió una URL externa en lugar de bytes base64; por seguridad ARCONTE no descarga URLs externas automáticamente.';

export function decodeBase64Image(raw: string): Buffer {
  const trimmed = raw.trim();
  if (!trimmed) throw new ApiWorkerError('El proveedor no devolvió datos de imagen.', false);
  if (/^https?:\/\//i.test(trimmed)) {
    throw new ApiWorkerError(SSRF_URL_ERROR, false);
  }
  let base64Payload = trimmed;
  if (/^data:/i.test(trimmed)) {
    const match = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n\s]+)$/i.exec(trimmed);
    if (!match) {
      throw new ApiWorkerError(
        'La imagen devuelta no tiene un formato data:image base64 compatible (PNG, JPEG o WebP).',
        false,
      );
    }
    base64Payload = match[1]!;
  }
  const clean = base64Payload.replace(/\s+/g, '');
  if (clean.length > MAX_BASE64_IMAGE_CHARS) {
    throw new ApiWorkerError('La imagen devuelta supera el límite permitido.', false);
  }
  if (!clean.length || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new ApiWorkerError('La imagen devuelta no contiene base64 válido.', false);
  }
  const buffer = Buffer.from(clean, 'base64');
  if (!buffer.length || buffer.length > MAX_WORKER_IMAGE_DECODED_BYTES) {
    throw new ApiWorkerError('La imagen decodificada está vacía o supera el límite permitido.', false);
  }
  return buffer;
}

function readImageRef(entry: unknown): string | null {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const obj = entry as Record<string, unknown>;
  if (typeof obj.b64_json === 'string') return obj.b64_json;
  if (typeof obj.url === 'string') return obj.url;
  if (typeof obj.image_url === 'string') return obj.image_url;
  if (obj.image_url && typeof obj.image_url === 'object' && !Array.isArray(obj.image_url)) {
    const nested = obj.image_url as Record<string, unknown>;
    if (typeof nested.url === 'string') return nested.url;
  }
  if (obj.inline_data && typeof obj.inline_data === 'object' && !Array.isArray(obj.inline_data)) {
    const inline = obj.inline_data as Record<string, unknown>;
    if (typeof inline.data === 'string') return inline.data;
  }
  return null;
}

function normalizePromptNote(raw: string): string | null {
  const cleaned = stripReasoningBlocks(raw).trim();
  return cleaned ? cleaned.slice(0, 1000) : null;
}

function extractOpenRouterImagePayload(data: Record<string, unknown> | null): {
  rawImage: string;
  revisedPrompt: string | null;
} {
  const choice = Array.isArray(data?.choices) ? (data.choices[0] as Record<string, unknown> | undefined) : undefined;
  const message = choice?.message as Record<string, unknown> | undefined;
  let revisedPrompt: string | null =
    typeof message?.content === 'string' ? normalizePromptNote(message.content) : null;

  const images = Array.isArray(message?.images) ? message.images : [];
  for (const item of images) {
    const ref = readImageRef(item);
    if (ref) return { rawImage: ref, revisedPrompt };
  }

  const contentParts = Array.isArray(message?.content) ? message.content : [];
  for (const part of contentParts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const p = part as Record<string, unknown>;
    if (!revisedPrompt && p.type === 'text' && typeof p.text === 'string') {
      revisedPrompt = normalizePromptNote(p.text);
    }
    const ref = readImageRef(p);
    if (ref) return { rawImage: ref, revisedPrompt };
  }

  throw new ApiWorkerError('La respuesta multimodal del proveedor no incluyó ninguna imagen.', false);
}

function validateImageBytes(buffer: Buffer): {
  format: ImageFormat;
  width: number;
  height: number;
  hasAlpha: boolean;
  sha256: string;
  sizeBytes: number;
} {
  try {
    const inspected = inspectImageBuffer(buffer, '<generated-image>');
    return {
      format: inspected.format,
      width: inspected.width,
      height: inspected.height,
      hasAlpha: inspected.hasAlpha,
      sha256: inspected.sha256,
      sizeBytes: inspected.sizeBytes,
    };
  } catch (error) {
    throw new ApiWorkerError(
      error instanceof Error ? error.message : 'La imagen devuelta no es un PNG, JPEG o WebP válido.',
      false,
    );
  }
}

function extractUsage(data: Record<string, unknown> | null): WorkerUsage | null {
  const usage = data?.usage && typeof data.usage === 'object' ? (data.usage as Record<string, unknown>) : null;
  if (!usage) return null;
  return {
    inputTokens: count(usage.prompt_tokens) ?? count(usage.input_tokens),
    outputTokens: count(usage.completion_tokens) ?? count(usage.output_tokens),
    totalTokens: count(usage.total_tokens),
  };
}

/** Genera una imagen usando la API de OpenRouter (`/chat/completions` multimodal) o `/images/generations`. */
export async function workerGenerateImage(
  input: WorkerImageInput,
  options: WorkerRequestOptions,
): Promise<WorkerImageResult> {
  const requestOptions: WorkerRequestOptions = {
    ...options,
    maxResponseBytes: options.maxResponseBytes ?? MAX_WORKER_IMAGE_RESPONSE_BYTES,
    timeoutMs: options.timeoutMs ?? 180_000,
    maxRetries: Math.min(options.maxRetries ?? 1, 2),
  };

  if (input.protocol === 'openrouter-chat') {
    const body: Record<string, unknown> = {
      model: input.model,
      messages: [{ role: 'user', content: input.prompt }],
      modalities: ['image', 'text'],
      stream: false,
      ...(input.aspectRatio ? { image_config: { aspect_ratio: input.aspectRatio } } : {}),
    };
    const data = (await request('/chat/completions', { method: 'POST', body }, requestOptions)) as Record<
      string,
      unknown
    > | null;
    const { rawImage, revisedPrompt } = extractOpenRouterImagePayload(data);
    const buffer = decodeBase64Image(rawImage);
    const meta = validateImageBytes(buffer);
    return {
      buffer,
      ...meta,
      model: typeof data?.model === 'string' ? data.model.slice(0, 160) : null,
      protocolUsed: 'openrouter-chat',
      revisedPrompt,
      usage: extractUsage(data),
    };
  }

  const baseBody: Record<string, unknown> = {
    model: input.model,
    prompt: input.prompt,
    n: 1,
    ...(input.size ? { size: input.size } : {}),
  };

  let data: Record<string, unknown> | null;
  try {
    data = (await request(
      '/images/generations',
      { method: 'POST', body: { ...baseBody, response_format: 'b64_json' } },
      requestOptions,
    )) as Record<string, unknown> | null;
  } catch (error) {
    if (error instanceof ApiWorkerError && error.status === 400) {
      data = (await request('/images/generations', { method: 'POST', body: baseBody }, requestOptions)) as Record<
        string,
        unknown
      > | null;
    } else {
      throw error;
    }
  }

  const first = Array.isArray(data?.data) ? (data.data[0] as Record<string, unknown> | undefined) : undefined;
  const rawImage =
    typeof first?.b64_json === 'string'
      ? first.b64_json
      : typeof first?.url === 'string'
        ? first.url
        : null;
  if (!rawImage) {
    throw new ApiWorkerError('El proveedor no devolvió una imagen codificada en base64.', false);
  }
  const buffer = decodeBase64Image(rawImage);
  const meta = validateImageBytes(buffer);
  const revisedPrompt =
    typeof first?.revised_prompt === 'string' ? normalizePromptNote(first.revised_prompt) : null;
  return {
    buffer,
    ...meta,
    model: typeof data?.model === 'string' ? data.model.slice(0, 160) : null,
    protocolUsed: 'openai-images',
    revisedPrompt,
    usage: extractUsage(data),
  };
}
