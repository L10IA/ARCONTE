import { SECRET_RULES } from './security-primitives.ts';

/**
 * Filtro de salida para contenido que viaja a un obrero por API.
 * Unifica `SECRET_RULES` del núcleo con las reglas de `containsPrivateData` de los puentes MCP.
 * Bloquea; no sustituye. Un texto confidencial escrito en lenguaje corriente sigue requiriendo criterio humano.
 */
const OUTBOUND_RULES: readonly { id: string; pattern: RegExp }[] = [
  ...SECRET_RULES.map(rule => ({ id: rule.category, pattern: rule.pattern })),
  {
    id: 'provider-keys',
    pattern:
      /\b(?:nvapi-[A-Za-z0-9_-]{12,}|sk-(?:ant-|proj-|live-|test-|or-v1-)?[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9_-]{12,}|pplx-[A-Za-z0-9_-]{12,}|r8_[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9._-]{12,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[A-Za-z0-9_-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b|xox[baprs]-[A-Za-z0-9-]{10,})/,
  },
  { id: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/ },
  { id: 'basic-auth', pattern: /\bBasic\s+[A-Za-z0-9_+/=.-]{8,}/i },
  { id: 'credential-assignment', pattern: /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|contrase(?:ñ|n)a)["']?\s*[:=]\s*["']?[^\s"',;}]{4,}/i },
  { id: 'url-credentials', pattern: /\b[a-z][a-z0-9+.-]{0,24}:\/\/[^/\s@]+:[^/\s@]+@/i },
  // También con la barra invertida escapada (como en JSON o en un literal) y codificada en URL. El nombre
  // no admite corchetes ni comodines (Windows tampoco): una expresión regular del código no es un perfil.
  { id: 'personal-path', pattern: /(?:[A-Z]:[\\/]+(?:Users|Documents and Settings)[\\/]+|\/(?:Users|home)\/+|[A-Z]%3A(?:%5C|%2F)+(?:Users|Documents%20and%20Settings)(?:%5C|%2F)+)[^\\/\s\[\]*?<>|]+/i },
  // El host no empieza por punto, interrogación, comillas ni signos de código: así no casan escapes de
  // expresiones regulares ni de cadenas del propio código, que antes daban falsos positivos. Sí admite
  // guion bajo y letras no ASCII. La forma larga (interrogación y UNC) se detecta aparte.
  // Y el número de barras cuadra: dos y una (ruta tal cual) o cuatro y dos (ruta escapada); una ruta
  // corriente escapada (dos y dos) no es UNC.
  { id: 'unc-path', pattern: /(?:(?<!\\)\\\\(?!\\)[^\\/\s.?\[\](){}'"`$*+|^<>,;:=!#%&@~-][^\\/\s'"`\[\](){}<>|*?]*\\(?!\\)|(?<!\\)\\\\\\\\(?!\\)[^\\/\s.?\[\](){}'"`$*+|^<>,;:=!#%&@~-][^\\/\s'"`\[\](){}<>|*?]*\\\\(?!\\)|(?<!\\)\\\\\?\\(?:UNC|unc)\\(?!\\)[^\\/\s]+\\(?!\\))[^\\/\s]+/ },
  { id: 'file-url', pattern: /\bfile:\/\/(?:\/?(?:[A-Za-z]:|\/)|(?:Users|home)\/)[^\s"',;)\]}>]+/i },
  { id: 'email', pattern: /[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}/i },
];

export interface OutboundPrivacyHit { rule: string; source: string }

export function outboundPrivacyPatterns(): [string, string][] {
  return OUTBOUND_RULES.map(({pattern}) => [pattern.source, pattern.flags]);
}

/** Devuelve los hallazgos por fuente (nombre de archivo o «instrucciones»), sin repetir el contenido. */
export function findOutboundPrivateData(sources: readonly { source: string; text: string }[]): OutboundPrivacyHit[] {
  const hits: OutboundPrivacyHit[] = [];
  for (const { source, text } of sources) {
    for (const rule of OUTBOUND_RULES) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(text)) hits.push({ rule: rule.id, source });
    }
  }
  return hits;
}

export function describeOutboundBlock(hits: readonly OutboundPrivacyHit[]): string {
  const sources = [...new Set(hits.map(h => h.source))].slice(0, 8).join(', ');
  const rules = [...new Set(hits.map(h => h.rule))].join(', ');
  return `[team:outbound-private-data] Se bloqueó el envío al obrero: posibles datos sensibles en ${sources} (${rules}). Retira esos datos o quita la fuente del encargo.`;
}
