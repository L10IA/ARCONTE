const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 UTF-8 puro (FIPS 180-4) compatible tanto con Node como con el renderer. */
export function sha256Utf8Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
}

/**
 * E4-4 · Política de vista previa aislada (untrusted-preview).
 * Toda vista previa de HTML generado por LIENZO o por agentes corre sin
 * nodeIntegration, sin preload, en partición efímera separada, con red
 * denegada por defecto y CSP estricto.
 */
export const ISOLATED_PREVIEW_PARTITION = 'arconte-untrusted-preview';

export const ISOLATED_PREVIEW_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "connect-src 'none'",
  "script-src 'none'",
].join('; ');

export const MAX_ISOLATED_PREVIEW_BYTES = 2 * 1024 * 1024;

export interface IsolatedPreviewWebPreferences {
  readonly contextIsolation: true;
  readonly nodeIntegration: false;
  readonly sandbox: true;
  readonly webSecurity: true;
  readonly allowRunningInsecureContent: false;
  readonly webviewTag: false;
  readonly navigateOnDragDrop: false;
  readonly partition: typeof ISOLATED_PREVIEW_PARTITION;
}

export function getIsolatedPreviewWebPreferences(): IsolatedPreviewWebPreferences {
  return Object.freeze({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    partition: ISOLATED_PREVIEW_PARTITION,
  });
}

/**
 * Solo permite el documento inicial data:text/html y recursos locales incrustados
 * como data:image/*. Deniega http/https/file/ws/arconte y cualquier otro origen.
 */
export function isAllowedIsolatedPreviewRequest(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:text/html')) return true;
  if (lower.startsWith('data:image/png;') || lower.startsWith('data:image/jpeg;') || lower.startsWith('data:image/webp;')) {
    return true;
  }
  return false;
}

export interface BuildIsolatedPreviewInput {
  title: string;
  htmlBody: string;
  css?: string;
}

export interface IsolatedPreviewBundle {
  html: string;
  sha256: string;
  csp: string;
  blockedPatterns: string[];
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeUntrustedHtmlBody(raw: string, blocked: string[]): string {
  let out = raw;
  const rules: Array<{ label: string; pattern: RegExp; replacement: string }> = [
    { label: 'script-tag', pattern: /<script\b[^>]*>[\s\S]*?<\/script>/gi, replacement: '' },
    { label: 'script-open', pattern: /<\/?script\b[^>]*>/gi, replacement: '' },
    { label: 'embedded-frame', pattern: /<(?:iframe|object|embed|applet|base|meta|link)\b[^>]*>(?:[\s\S]*?<\/(?:iframe|object|embed|applet)>)?/gi, replacement: '' },
    { label: 'inline-event-handler', pattern: /\s+on[a-z]{2,32}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, replacement: '' },
    { label: 'unsafe-uri-scheme', pattern: /\b(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|file|http|https|ws|wss|ftp|arconte):[^"]*"|'\s*(?:javascript|vbscript|file|http|https|ws|wss|ftp|arconte):[^']*')/gi, replacement: ' data-blocked-uri="1"' },
    { label: 'unc-path', pattern: /\\\\[a-zA-Z0-9._-]+\\[^\s"'<>]+/g, replacement: '[blocked-unc]' },
    { label: 'host-bridge-ref', pattern: /\b(?:window\.arconte|ipcRenderer|require\s*\()/g, replacement: '[blocked-host]' },
  ];
  for (const rule of rules) {
    if (rule.pattern.test(out)) {
      blocked.push(rule.label);
      out = out.replace(rule.pattern, rule.replacement);
    }
  }
  return out;
}

function sanitizeUntrustedCss(raw: string, blocked: string[]): string {
  let out = raw;
  const rules: Array<{ label: string; pattern: RegExp; replacement: string }> = [
    { label: 'css-import', pattern: /@import\b[^;]*;?/gi, replacement: '/* blocked @import */' },
    { label: 'css-external-url', pattern: /url\(\s*["']?\s*(?:https?|file|ftp|javascript|data:text|\\\\)[^)]*\)/gi, replacement: 'none' },
    { label: 'css-expression', pattern: /expression\s*\([^)]*\)/gi, replacement: 'none' },
  ];
  for (const rule of rules) {
    if (rule.pattern.test(out)) {
      blocked.push(rule.label);
      out = out.replace(rule.pattern, rule.replacement);
    }
  }
  const styleCloseTag = /<\/style>?/gi;
  let next = out.replace(styleCloseTag, '');
  if (next !== out) {
    blocked.push('style-close-tag');
    // Each pass shortens the CSS and can expose another closing tag.
    while (next !== out) {
      out = next;
      next = out.replace(styleCloseTag, '');
    }
  }
  return out;
}

/**
 * Empaqueta HTML/CSS no confiable en un documento autocontenido con CSP estricto
 * listo para renderizarse en la vista aislada E4-4 o en un iframe sandbox="".
 */
export function buildIsolatedPreviewDocument(input: BuildIsolatedPreviewInput): IsolatedPreviewBundle {
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Vista previa aislada';
  const rawBody = typeof input.htmlBody === 'string' ? input.htmlBody : '';
  const rawCss = typeof input.css === 'string' ? input.css : '';
  const byteLen = new TextEncoder().encode(rawBody).length + new TextEncoder().encode(rawCss).length;
  if (byteLen > MAX_ISOLATED_PREVIEW_BYTES) {
    throw new Error('La vista previa supera el límite seguro de 2 MiB.');
  }

  const blockedPatterns: string[] = [];
  const safeBody = sanitizeUntrustedHtmlBody(rawBody, blockedPatterns);
  const safeCss = sanitizeUntrustedCss(rawCss, blockedPatterns);

  const html = [
    '<!doctype html>',
    '<html lang="es">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <meta http-equiv="Content-Security-Policy" content="${ISOLATED_PREVIEW_CSP}">`,
    `  <title>${escapeHtmlText(title)}</title>`,
    '  <style>',
    safeCss,
    '  </style>',
    '</head>',
    '<body>',
    safeBody,
    '</body>',
    '</html>',
  ].join('\n');

  const sha256 = sha256Utf8Hex(html);
  return {
    html,
    sha256,
    csp: ISOLATED_PREVIEW_CSP,
    blockedPatterns: [...new Set(blockedPatterns)],
  };
}
