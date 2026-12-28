import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { DOMImplementation, DOMParser, XMLSerializer } from '@xmldom/xmldom';

export type LienzoCdnConnectorId = 'figma' | 'canva' | 'higgsfield' | 'elevenlabs';

export const LIENZO_CDN_HOST_ALLOWLIST: Readonly<Record<LienzoCdnConnectorId, readonly string[]>> = {
  figma: [
    'api.figma.com',
    'figma-alpha-api.s3.us-west-2.amazonaws.com',
    's3-alpha-sig.figma.com',
    's3-alpha.figma.com',
  ],
  canva: [
    'api.canva.com',
    'export-download.canva.com',
    'media.canva.com',
    'document-export.canva.com',
  ],
  higgsfield: [
    'api.higgsfield.ai',
    'platform.higgsfield.ai',
    'cdn.higgsfield.ai',
    'storage.higgsfield.ai',
  ],
  elevenlabs: [
    'api.elevenlabs.io',
  ],
};

export const LIENZO_CDN_DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
export const LIENZO_CDN_HARD_MAX_BYTES = 64 * 1024 * 1024;

export type LienzoCdnErrorCode =
  | 'invalid-url'
  | 'host-denied'
  | 'non-public-ip'
  | 'redirect-denied'
  | 'http-status'
  | 'size-exceeded'
  | 'invalid-media';

export class LienzoCdnError extends Error {
  readonly code: LienzoCdnErrorCode;
  constructor(code: LienzoCdnErrorCode, message: string) {
    super(`[lienzo:cdn:${code}] ${message}`);
    this.name = 'LienzoCdnError';
    this.code = code;
  }
}

const nonPublicIPv4 = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  nonPublicIPv4.addSubnet(address, bits, 'ipv4');
}

const nonPublicIPv6 = new BlockList();
for (const [address, bits] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  nonPublicIPv6.addSubnet(address, bits, 'ipv6');
}

export function isNonPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return nonPublicIPv4.check(address, 'ipv4');
  if (family === 6) return nonPublicIPv6.check(address, 'ipv6');
  return true;
}

export function assertLienzoCdnUrl(connector: LienzoCdnConnectorId, rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new LienzoCdnError('invalid-url', 'La URL del asset no es válida.');
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== '443') ||
    !host.includes('.') ||
    host.endsWith('.') ||
    isIP(host) !== 0
  ) {
    throw new LienzoCdnError(
      'invalid-url',
      'Solo se permiten URLs HTTPS sin credenciales, sin puerto no estándar y con nombre de dominio público.',
    );
  }
  const allowlist = LIENZO_CDN_HOST_ALLOWLIST[connector];
  if (!allowlist.includes(host)) {
    throw new LienzoCdnError(
      'host-denied',
      `El host "${host}" no está autorizado en la lista blanca CDN del conector ${connector}.`,
    );
  }
  return url;
}

export type LienzoDnsLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family: 4 | 6 }>>;

export interface LienzoPinnedTransferInput {
  url: URL;
  address: string;
  family: 4 | 6;
  headers: Record<string, string>;
  maxBytes: number;
  signal: AbortSignal;
}

export interface LienzoPinnedTransferResult {
  statusCode: number;
  contentType: string;
  bytes: Buffer;
}

export type LienzoPinnedTransfer = (
  input: LienzoPinnedTransferInput,
) => Promise<LienzoPinnedTransferResult>;

export interface LienzoCdnDownloadOptions {
  connector: LienzoCdnConnectorId;
  url: string;
  headers?: Record<string, string>;
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  lookupImpl?: LienzoDnsLookup;
  transferImpl?: LienzoPinnedTransfer;
}

export interface LienzoCdnAssetResult {
  bytes: Buffer;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  host: string;
  pinnedAddress: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const SVG_DRAWING_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line',
  'polyline', 'polygon', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask',
  'pattern', 'text', 'tspan', 'title', 'desc',
]);
const SVG_DRAWING_ATTRIBUTES = new Set([
  'id', 'viewBox', 'preserveAspectRatio', 'x', 'y', 'dx', 'dy', 'width', 'height',
  'd', 'points', 'r', 'rx', 'ry', 'cx', 'cy', 'fx', 'fy', 'fr', 'x1', 'x2', 'y1', 'y2',
  'transform', 'gradientUnits', 'gradientTransform', 'spreadMethod', 'offset',
  'clipPathUnits', 'clip-rule', 'maskUnits', 'maskContentUnits', 'patternUnits',
  'patternContentUnits', 'patternTransform', 'fill-rule', 'opacity', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'fill-opacity', 'stroke-opacity', 'stop-opacity',
  'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline',
]);
const SVG_PAINT_ATTRIBUTES = new Set(['fill', 'stroke', 'color', 'stop-color', 'clip-path', 'mask']);
const SVG_FRAGMENT = /^#[a-zA-Z_][\w.:-]*$/;
const SVG_PAINT = /^(?:[a-zA-Z]+|#[\da-fA-F]{3,8}|(?:rgba?|hsla?)\([-\d., %/]+\)|url\(#[a-zA-Z_][\w.:-]*\))$/;

export function sanitizeImportedSvg(rawSvg: string): string {
  const invalid = () => new LienzoCdnError('invalid-media', 'El archivo no contiene un SVG válido.');
  const rejectMarkup = () => { throw invalid(); };

  if (rawSvg.length > LIENZO_CDN_HARD_MAX_BYTES) {
    throw new LienzoCdnError('invalid-media', `El SVG supera el límite máximo de ${LIENZO_CDN_HARD_MAX_BYTES} bytes.`);
  }
  const source = new DOMParser({
    errorHandler: { warning: rejectMarkup, error: rejectMarkup, fatalError: rejectMarkup },
  }).parseFromString(rawSvg, 'application/xml');
  const root = source.documentElement;
  if (source.doctype || root?.localName !== 'svg' || (root.namespaceURI && root.namespaceURI !== SVG_NS)) {
    throw invalid();
  }

  // Reconstruir exclusivamente los elementos de dibujo evita conservar CSS, instrucciones XML,
  // espacios de nombres externos o atributos de carga que el navegador pueda interpretar.
  const output = new DOMImplementation().createDocument(SVG_NS, 'svg', null);
  function copyDrawing(from: Element, to: Element, depth: number): void {
    if (depth > 128) throw invalid();
    for (let index = 0; index < from.attributes.length; index++) {
      const attr = from.attributes.item(index)!;
      const value = attr.value.trim();
      if (attr.localName === 'href' && (!attr.namespaceURI || attr.namespaceURI === XLINK_NS) &&
          ['use', 'linearGradient', 'radialGradient', 'pattern'].includes(from.localName) && SVG_FRAGMENT.test(value)) {
        to.setAttribute('href', value);
      } else if (!attr.namespaceURI && (SVG_DRAWING_ATTRIBUTES.has(attr.name) ||
          (SVG_PAINT_ATTRIBUTES.has(attr.name) && SVG_PAINT.test(value)))) {
        to.setAttribute(attr.name, value);
      }
    }
    for (let child = from.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) {
        const element = child as Element;
        if ((!element.namespaceURI || element.namespaceURI === SVG_NS) && SVG_DRAWING_ELEMENTS.has(element.localName)) {
          const drawing = output.createElementNS(SVG_NS, element.localName);
          to.appendChild(drawing);
          copyDrawing(element, drawing, depth + 1);
        }
      } else if ((child.nodeType === 3 || child.nodeType === 4) &&
          ['text', 'tspan', 'title', 'desc'].includes(from.localName)) {
        to.appendChild(output.createTextNode(child.nodeValue ?? ''));
      }
    }
  }
  copyDrawing(root, output.documentElement, 0);
  return new XMLSerializer().serializeToString(output);
}

export function detectAllowedMediaMime(bytes: Buffer, contentTypeHint: string): string | null {
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WAVE') {
    return 'audio/wav';
  }
  if (bytes.length >= 8 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'video/mp4';
  }
  if (bytes.length >= 3 &&
      (bytes.subarray(0, 3).toString('ascii') === 'ID3' ||
       (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0))) {
    return 'audio/mpeg';
  }
  const hint = contentTypeHint.toLowerCase();
  const headText = bytes.subarray(0, Math.min(bytes.length, 512)).toString('utf8').trimStart();
  if ((hint.includes('image/svg+xml') || headText.startsWith('<svg') || headText.startsWith('<?xml')) &&
      headText.includes('<svg')) {
    return 'image/svg+xml';
  }
  return null;
}

async function defaultDnsLookup(hostname: string): Promise<Array<{ address: string; family: 4 | 6 }>> {
  const entries = await lookup(hostname, { all: true });
  return entries
    .filter(item => item.family === 4 || item.family === 6)
    .map(item => ({ address: item.address, family: item.family as 4 | 6 }));
}

async function defaultPinnedTransfer(input: LienzoPinnedTransferInput): Promise<LienzoPinnedTransferResult> {
  return new Promise<LienzoPinnedTransferResult>((resolve, reject) => {
    const req = request(
      input.url,
      {
        method: 'GET',
        agent: false,
        family: input.family,
        headers: input.headers,
        signal: input.signal,
        lookup: (_host, _options, done) => done(null, input.address, input.family),
      },
      res => {
        const statusCode = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        if (statusCode >= 300 && statusCode < 400) {
          res.destroy();
          reject(
            new LienzoCdnError(
              'redirect-denied',
              `Redirección HTTP ${statusCode} bloqueada por el perfil anti-SSRF de LIENZO.`,
            ),
          );
          return;
        }
        if (statusCode !== 200) {
          res.destroy();
          reject(
            new LienzoCdnError('http-status', `El CDN respondió HTTP ${statusCode} (se exige HTTP 200 directo).`),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > input.maxBytes) {
            res.destroy(
              new LienzoCdnError(
                'size-exceeded',
                `El asset excede el límite de ${input.maxBytes} bytes.`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            statusCode,
            contentType,
            bytes: Buffer.concat(chunks, total),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

export async function downloadLienzoCdnAsset(
  options: LienzoCdnDownloadOptions,
): Promise<LienzoCdnAssetResult> {
  const url = assertLienzoCdnUrl(options.connector, options.url);
  const maxBytes = Math.min(
    Math.max(1024, options.maxBytes ?? LIENZO_CDN_DEFAULT_MAX_BYTES),
    LIENZO_CDN_HARD_MAX_BYTES,
  );
  const timeoutMs = Math.min(Math.max(1000, options.timeoutMs ?? 20_000), 60_000);
  const deadline = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  deadline.throwIfAborted();

  const lookupImpl = options.lookupImpl ?? defaultDnsLookup;
  const entries = await lookupImpl(url.hostname);
  deadline.throwIfAborted();
  if (entries.length === 0 || entries.some(item => isNonPublicIpAddress(item.address))) {
    throw new LienzoCdnError(
      'non-public-ip',
      `El host "${url.hostname}" resolvió a una dirección no pública o vacía.`,
    );
  }
  const pinned = entries[0]!;

  const transferImpl = options.transferImpl ?? defaultPinnedTransfer;
  const result = await transferImpl({
    url,
    address: pinned.address,
    family: pinned.family,
    headers: options.headers ?? {},
    maxBytes,
    signal: deadline,
  });

  if (result.statusCode >= 300 && result.statusCode < 400) {
    throw new LienzoCdnError(
      'redirect-denied',
      `Redirección HTTP ${result.statusCode} bloqueada por el perfil anti-SSRF de LIENZO.`,
    );
  }
  if (result.statusCode !== 200) {
    throw new LienzoCdnError('http-status', `El CDN respondió HTTP ${result.statusCode}.`);
  }
  if (result.bytes.length === 0 || result.bytes.length > maxBytes) {
    throw new LienzoCdnError(
      'size-exceeded',
      `Tamaño de asset inválido (${result.bytes.length} bytes; límite ${maxBytes}).`,
    );
  }

  const detectedMime = detectAllowedMediaMime(result.bytes, result.contentType);
  if (!detectedMime) {
    throw new LienzoCdnError(
      'invalid-media',
      'El archivo descargado no coincide con una firma multimedia permitida (PNG, JPEG, WebP, SVG, MP4, MP3, WAV).',
    );
  }

  const finalBytes =
    detectedMime === 'image/svg+xml'
      ? Buffer.from(sanitizeImportedSvg(result.bytes.toString('utf8')), 'utf8')
      : result.bytes;
  const sha256 = createHash('sha256').update(finalBytes).digest('hex');

  return {
    bytes: finalBytes,
    sha256,
    mimeType: detectedMime,
    sizeBytes: finalBytes.length,
    host: url.hostname.toLowerCase(),
    pinnedAddress: pinned.address,
  };
}
