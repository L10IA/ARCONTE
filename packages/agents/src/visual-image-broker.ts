import { createServer, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  apiImageAspectRatios,
  apiImageSizes,
  type ApiImageAspectRatio,
  type ApiImageSize,
} from '../../contracts/src/visual-studio.ts';
import type { CliGeneratedImage } from '../../contracts/src/cli-agent-project.ts';
// @ts-expect-error módulo JavaScript compartido con los puentes; no publica tipos.
import { createVisualImageMcpServer } from '../../mcp-bridges/src/visual-image-mcp-server.mjs';
import { hostMcpRelay, MCP_RELAY_MAX_SESSIONS, type McpRelayEnv } from './mcp-relay-host.ts';

/** Límite de imágenes que un mismo turno de Claude Code puede pedir a ARCONTE (incluye intentos fallidos). */
export const MAX_DELEGATED_IMAGES_PER_TURN = 4;

const MAX_BODY_BYTES = 32_768;
const MAX_PROMPT_CHARS = 4000;
const MAX_RELATIVE_PATH_CHARS = 260;
const ALLOWED_KEYS = new Set(['prompt', 'relativePath', 'aspectRatio', 'size']);
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const denied = 'El puente de imágenes de ARCONTE no está disponible para esta solicitud.';

export interface VisualImageGenerateRequest {
  projectId: string;
  prompt: string;
  relativePath?: string;
  aspectRatio?: ApiImageAspectRatio;
  size?: ApiImageSize;
}

export interface VisualImageBrokerOptions {
  /** Único proyecto autorizado para este turno; el agente no puede elegir otro. */
  projectId: string;
  signal: AbortSignal;
  generate: (request: VisualImageGenerateRequest, signal: AbortSignal) => Promise<CliGeneratedImage>;
}

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validRelativePath(value: string): boolean {
  if (!value.trim() || value.length > MAX_RELATIVE_PATH_CHARS || !value.isWellFormed()) return false;
  if (/[\0\r\n]/.test(value) || /^[a-z][a-z0-9+.-]*:/i.test(value)) return false; // C:\, data:, file:, etc.
  if (value.startsWith('/') || value.startsWith('\\')) return false;
  // Un agente no elige carpetas ocultas o reservadas (.git, .github, .env…) ni nombres cortos 8.3 de Windows (GIT~1).
  // Tampoco segmentos con espacios al borde o punto final: Windows los recorta y « .git» o «.git.» acabarían en «.git».
  return !value.split(/[\\/]+/).some(segment => !segment || segment !== segment.trim() || /[. ]$/.test(segment) ||
    segment.startsWith('.') || /~\d/.test(segment) || /[<>:"|?*]/.test(segment));
}

export function parseVisualImageRequest(value: unknown): Omit<VisualImageGenerateRequest, 'projectId'> {
  if (!plainObject(value)) throw new RequestError(400, 'La solicitud debe ser un objeto JSON.');
  if (Object.keys(value).some(key => !ALLOWED_KEYS.has(key))) {
    throw new RequestError(400, 'Solo se admiten prompt, relativePath, aspectRatio y size.');
  }
  const { prompt, relativePath, aspectRatio, size } = value;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_CHARS || !prompt.isWellFormed()) {
    throw new RequestError(400, `prompt debe ser texto no vacío de hasta ${MAX_PROMPT_CHARS} caracteres.`);
  }
  // Se valida exactamente la cadena que se usará (ya recortada), no la original.
  if (relativePath !== undefined && (typeof relativePath !== 'string' || !validRelativePath(relativePath.trim()))) {
    throw new RequestError(400, 'relativePath debe ser una ruta relativa al proyecto, sin "..", sin unidad ni esquema.');
  }
  if (aspectRatio !== undefined && (typeof aspectRatio !== 'string' || !(apiImageAspectRatios as readonly string[]).includes(aspectRatio))) {
    throw new RequestError(400, `aspectRatio debe ser uno de: ${apiImageAspectRatios.join(', ')}.`);
  }
  if (size !== undefined && (typeof size !== 'string' || !(apiImageSizes as readonly string[]).includes(size))) {
    throw new RequestError(400, `size debe ser uno de: ${apiImageSizes.join(', ')}.`);
  }
  return {
    prompt: prompt.trim(),
    ...(relativePath !== undefined ? { relativePath: relativePath.trim() } : {}),
    ...(aspectRatio !== undefined ? { aspectRatio: aspectRatio as ApiImageAspectRatio } : {}),
    ...(size !== undefined ? { size: size as ApiImageSize } : {}),
  };
}

/** Copia solo los metadatos seguros; cualquier otro campo (p. ej. base64) se descarta. */
export function safeGeneratedImage(value: unknown): CliGeneratedImage | null {
  if (!plainObject(value)) return null;
  const v = value;
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  const text = (s: unknown, max: number): s is string => typeof s === 'string' && !!s.trim() && s.length <= max && s.isWellFormed();
  if (!text(v.assetId, 128) || !text(v.relativePath, 1000) || !validRelativePath(v.relativePath) ||
      (v.format !== 'png' && v.format !== 'jpeg' && v.format !== 'webp') ||
      !positive(v.width) || !positive(v.height) || !positive(v.sizeBytes) ||
      typeof v.sha256 !== 'string' || !SHA256_PATTERN.test(v.sha256) || !text(v.model, 256) ||
      (v.routeUsed !== 'codex-subscription' && v.routeUsed !== 'user-api') || typeof v.usesBilledApi !== 'boolean') {
    return null;
  }
  return {
    assetId: v.assetId,
    relativePath: v.relativePath,
    format: v.format,
    width: v.width,
    height: v.height,
    sizeBytes: v.sizeBytes,
    sha256: v.sha256.toLowerCase(),
    model: v.model,
    routeUsed: v.routeUsed,
    usesBilledApi: v.usesBilledApi,
  };
}

function friendlyError(error: unknown): string {
  const message = error instanceof Error && error.message ? error.message : 'ARCONTE no pudo generar la imagen.';
  return message
    .replace(/data:[^\s"']+/gi, '[datos omitidos]')
    .replace(/[A-Za-z0-9+/_=-]{40,}/g, '[omitido]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 900);
}

/**
 * Puente HTTP loopback efímero y autenticado por turno para que Claude Code pida imágenes a ARCONTE.
 * La llave del turno solo viaja por variables de entorno al servidor MCP stdio; nunca al prompt ni a argumentos.
 */
export async function openVisualImageBroker(options: VisualImageBrokerOptions) {
  options.signal.throwIfAborted();
  if (typeof options.projectId !== 'string' || !options.projectId.trim() || options.projectId.length > 1000 ||
      options.projectId === 'global' || typeof options.generate !== 'function') {
    throw new Error('Proyecto fuera del alcance del puente de imágenes.');
  }
  const projectId = options.projectId;
  const token = randomBytes(32).toString('base64url');
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, options.signal]);
  const images: CliGeneratedImage[] = [];
  const running = new Set<Promise<unknown>>();
  let issued = 0;

  const send = (response: ServerResponse, status: number, value: unknown) => {
    if (response.headersSent || response.destroyed) return;
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
    response.end(JSON.stringify(value));
  };

  let address = '';
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 10_000, headersTimeout: 5000 }, async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/generate-image' || request.headers.origin !== undefined ||
        request.headers.host !== address || request.headers.authorization !== 'Bearer ' + token || signal.aborted) {
      send(response, 403, { ok: false, errorMessage: denied });
      return;
    }
    let parsed: Omit<VisualImageGenerateRequest, 'projectId'>;
    try {
      const declared = Number(request.headers['content-length'] ?? 0);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new RequestError(413, 'La solicitud supera 32 KiB.');
      const parts: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += (chunk as Buffer).length;
        if (bytes > MAX_BODY_BYTES) throw new RequestError(413, 'La solicitud supera 32 KiB.');
        parts.push(chunk as Buffer);
      }
      let value: unknown;
      try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new RequestError(400, 'JSON inválido.'); }
      parsed = parseVisualImageRequest(value);
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 400;
      send(response, status, { ok: false, errorMessage: error instanceof RequestError ? error.message : 'Solicitud inválida.' });
      return;
    }
    if (issued >= MAX_DELEGATED_IMAGES_PER_TURN) {
      send(response, 429, { ok: false, errorMessage: `Se alcanzó el límite de ${MAX_DELEGATED_IMAGES_PER_TURN} imágenes por turno.` });
      return;
    }
    issued += 1;
    const disconnected = new AbortController();
    const disconnect = () => { if (!response.writableFinished) disconnected.abort(new Error('El cliente MCP cerró la conexión.')); };
    response.once('close', disconnect);
    const workSignal = AbortSignal.any([signal, disconnected.signal]);
    const work = (async () => {
      try {
        workSignal.throwIfAborted();
        const raw = await options.generate({ projectId, ...parsed }, workSignal);
        const image = safeGeneratedImage(raw);
        if (!image) throw new Error('ARCONTE devolvió metadatos de imagen inválidos.');
        // Se registra aunque el cliente se haya desconectado: el archivo ya existe en el proyecto.
        images.push(image);
        send(response, 200, { ok: true, image });
      } catch (error) {
        send(response, 502, { ok: false, errorMessage: friendlyError(error) });
      } finally {
        response.removeListener('close', disconnect);
      }
    })();
    running.add(work);
    try { await work; } finally { running.delete(work); }
  });
  server.maxConnections = 8 + MCP_RELAY_MAX_SESSIONS;
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const socket = server.address();
  if (!socket || typeof socket === 'string') { server.close(); throw new Error(denied); }
  address = '127.0.0.1:' + socket.port;
  const env: McpRelayEnv = { ARCONTE_MCP_PORT: String(socket.port), ARCONTE_MCP_TOKEN: token };
  hostMcpRelay(server, { token, signal, open: ({ ended }) => createVisualImageMcpServer({ port: socket.port, token, signal: ended }) });

  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) { stop(); signal.throwIfAborted(); }

  return {
    signal,
    // Solo para el cliente nativo y su hijo stdio. Nunca en un prompt ni en argumentos de proceso.
    env,
    async check() {
      signal.throwIfAborted();
      if (!server.listening) throw new Error(denied);
    },
    generatedImages(): CliGeneratedImage[] {
      return images.map(image => ({ ...image }));
    },
    async close() {
      controller.abort();
      signal.removeEventListener('abort', stop);
      stop();
      await Promise.allSettled([...running]);
    },
  };
}
