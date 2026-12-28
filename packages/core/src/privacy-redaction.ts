import { hostname, userInfo } from 'node:os';
import {
  assertNoSymlinkSegments,
  isPathWithinRoot,
  SECRET_RULES,
} from './security-primitives.ts';

export const PRIVACY_PATTERNS_DISCLAIMER =
  'Sin patrones conocidos detectados (verificación por reglas y heurísticas locales; revise manualmente antes de compartir).';

export interface PrivacyRedactionOptions {
  extraSensitiveTokens?: readonly string[];
  username?: string;
  hostname?: string;
}

export interface ResidualSensitiveHit {
  location: string;
  kind: string;
}

export interface SensitivePatternCheckResult {
  clean: boolean;
  hits: ResidualSensitiveHit[];
  disclaimer: string;
}

export interface RedactionStats {
  redactionCount: number;
  summary: Record<string, number>;
}

export interface RedactedValueResult<T = unknown> {
  value: T;
  redactionCount: number;
  summary: Record<string, number>;
}

function normalizeKeyTokens(key: string): string {
  return key
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s]+/g, '_')
    .toLowerCase();
}

const SAFE_TOKEN_COUNTERS_RE =
  /^(?:(?:max|prompt|completion|input|output|total|used|remaining|worker|agent|review|context|cached)_tokens?|redaction_count|skipped_policy_grants_count)$/;

const SAFE_ENTITY_ID_RE =
  /(?:^|_)(?:user|project|task|run|preview|bundle|trace|request|span|item|node|thread|conversation|store|action|repair|export|import|profile|grant|workspace|record|job)_id$/;

const SAFE_SUFFIX_RE =
  /(?:_count|_limit|_cap|_budget|_usage|_hash|_sha256|_length|_bytes|_size|_dir|_path|_valid|_clean|_required|_mode|_status|_summary|_items)$/;

const SENSITIVE_FIELD_TOKENS_RE =
  /(?:^|_)(?:password|passwd|contrase(?:ñ|n)a|secret(?:_?access_?key)?|api_key|access_key|account_key|private_key|access_token|refresh_token|auth_token|id_token|client_secret|authorization|cookie|credential|passphrase|session_id|x_api_key|token)(?:$|_)/;

// Nombres cortos que solo cuentan como último componente («pass», «db_pwd», «basic_auth»), para no
// tocar «passed», «author» ni «auth_method». Las llaves con calificador de secreto («signing_key»)
// se listan aparte: un nombre cualquiera terminado en «_key» (cache, sort, project...) no lo es.
const SENSITIVE_FIELD_SUFFIX_RE =
  /(?:^|_)(?:pass|pwd|bearer|auth|(?:signing|encryption|secret|private|master|license|licence|access|account|api|client|session|hmac|shared|webhook|service|subscription|storage|deploy|ssh|gpg|pgp|aes|jwt|sas|encrypt|decrypt)_key)$/;

function isSensitiveFieldName(key: string): boolean {
  const normalized = normalizeKeyTokens(key);
  if (!normalized) return false;
  if (SAFE_TOKEN_COUNTERS_RE.test(normalized) || SAFE_ENTITY_ID_RE.test(normalized)) {
    return false;
  }
  if (SENSITIVE_FIELD_SUFFIX_RE.test(normalized)) return true;
  if (
    SAFE_SUFFIX_RE.test(normalized) &&
    !/(?:^|_)(?:password|passwd|contrase(?:ñ|n)a|secret|api_key|private_key|cookie|credential|passphrase|authorization|session_id)(?:$|_)/.test(
      normalized,
    )
  ) {
    return false;
  }
  return SENSITIVE_FIELD_TOKENS_RE.test(normalized);
}

interface RedactionRule {
  category: string;
  pattern: RegExp;
  replacement: string | ((match: string, ...groups: string[]) => string);
}

// Calificadores que, justo antes de «_key» o «-key», nombran algo que no es un secreto (llave
// primaria, de caché, de ordenación, pública, atajo de teclado...). Cualquier otro nombre terminado
// en «_key» se trata como credencial: ante la duda se redacta.
const NON_SECRET_KEY_QUALIFIERS =
  'primary|foreign|public|pub|sort|partition|cache|idempotency|dedupe?|registry|shortcut|hot|press|modifier|row|object|group|lookup|map|index|unique|composite|i18n|translation|locale|message|label|config|setting|item|list|react|event|parent|routing|order|cursor|feature|metric|json|dict|menu|tab';

// El prefijo se ancla al inicio del identificador y se acota: sin ancla, una cadena larga
// sin separadores costaba tiempo cuadrático en el redactor y en el verificador residual.
// El nombre debe TERMINAR en la palabra sensible: «GITHUB_TOKEN», «MY_API_TOKEN» o «userToken»
// entran por «token»; «max_tokens», «token_count», «tokens_used» y «tokenizer» no terminan en ella
// y quedan fuera. «key» y «pwd» solo cuentan con un calificador y un separador «_» o «-» delante
// («AZURE_OPENAI_KEY», «DB_PWD»): así no se tocan «key», «event.key», «hotkey» ni la variable PWD
// del intérprete de comandos.
const CREDENTIAL_KEY_NAMES =
  '(?:(?<![A-Za-z0-9_])[A-Za-z0-9_.-]{0,64}?(?:password|passwd|contrase(?:ñ|n)a|secret(?:[-_]?(?:access[-_]?)?key)?|api[-_]?key|access[-_]?key|account[-_]?key|client[-_]?secret|private[-_]?key|session[-_]?id|credential|passphrase|x-api-key|token|(?<=[A-Za-z0-9][-_])pwd|(?<=[A-Za-z0-9][-_])(?<!(?<![A-Za-z0-9])(?:' +
  NON_SECRET_KEY_QUALIFIERS +
  ')[-_])key)|token)';

// Valor entrecomillado que respeta escapes («a\"b»): sin esto, la comilla escapada cortaba el valor
// y la cola del secreto quedaba a la vista. Las dos alternativas no se solapan, así que es lineal.
// La comilla de apertura es siempre el grupo 2 en las reglas que lo usan.
const QUOTED_VALUE = String.raw`((?:\\.|(?!\2)[^\\\r\n])+)\2`;

// Nombres cortos («pwd», «pass», «auth») son también palabras corrientes en código («let pass = true»,
// «const auth = useAuth()»). Solo cuentan con un valor entrecomillado o con forma de secreto: ocho o
// más caracteres sin paréntesis ni puntos y con al menos una cifra. PWD y OLDPWD en mayúsculas son las
// variables del intérprete de comandos y se dejan.
// La cifra se busca en los primeros 256 caracteres y un valor de 512 o más se toma entero: sin esas
// cotas, «pass=» repetido miles de veces costaba tiempo cuadrático (cada aparición recorría el resto).
const SECRETISH_CHARS = String.raw`A-Za-z0-9_\-+/=!@#%^&*~`;
const SHORT_NAME_PAIR_SOURCE =
  String.raw`(?<![A-Za-z0-9_])((?-i:(?!(?:OLD)?PWD(?![A-Za-z0-9_])))(?:pwd|pass|auth)[ \t]*[:=][ \t]*)` +
  String.raw`(?:(["'])(?!\[REDACTED:)${QUOTED_VALUE}|(?=[${SECRETISH_CHARS}]{0,255}[0-9])(?:[${SECRETISH_CHARS}]{8,511}(?![${SECRETISH_CHARS}(.])|[${SECRETISH_CHARS}]{512,}))`;

// Authorization con un esquema distinto de Bearer y Basic (que se redactan antes con su propia regla).
// El espacio tras «:» va dentro de la exclusión: con «\s*» fuera, el motor podía no consumirlo y la
// exclusión no reconocía un «Bearer [REDACTED:…]» ya redactado. Para esquemas conocidos se cubre la
// credencial con sus parámetros («Digest username="…", response="…"»); para uno desconocido, solo un
// valor con forma de secreto, así «Authorization: required» o «authorization = missing header» no cuentan.
const AUTH_SCHEMES = 'Token|Digest|ApiKey|Api-Key|Key|SharedKey|SharedAccessSignature|AWS4-HMAC-SHA256|Negotiate|NTLM|OAuth|DPoP|Hawk|HOBA|Mutual|SAPISIDHASH|Splunk|SSWS|GenieKey|Bot';
// Un parámetro es un token sin comillas o «clave="valor"» (Digest); una comilla suelta lo termina,
// así un encabezado citado dentro de un JSON no se come el resto de la línea.
const AUTH_PARAM = String.raw`(?:[A-Za-z0-9_-]+="[^"\r\n]*"|[^\s"',;}\x60]+)`;
const AUTH_KEY = String.raw`\b((?:Proxy-)?Authorization[ \t]*[:=][ \t]*)`;
const AUTH_SKIP = String.raw`(?!["'\x60]|\[REDACTED:|(?:Bearer|Basic)[ \t]+\[REDACTED:)`;
const AUTH_UNQUOTED_SOURCE =
  AUTH_KEY + AUTH_SKIP +
  String.raw`(?:(?:${AUTH_SCHEMES})[ \t]+${AUTH_PARAM}(?:[ \t]*,[ \t]*[A-Za-z0-9_-]+=(?:"[^"\r\n]*"|[^\s",;}\x60]+))*` +
  String.raw`|[A-Za-z][A-Za-z0-9._-]{0,30}[ \t]+(?=[^\s"',;}\x60]*[0-9+/=])[^\s"',;}\x60]{6,})`;
// Clave sin comillas y valor entrecomillado: «req.headers.authorization = "Token …"».
const AUTH_QUOTED_VALUE_SOURCE =
  AUTH_KEY +
  String.raw`(["'])(?!\[REDACTED:|(?:Bearer|Basic)[ \t]+\[REDACTED:)(?=[A-Za-z][A-Za-z0-9._-]{0,30}[ \t]+\S)${QUOTED_VALUE}`;
// Clave y valor entrecomillados: «"Authorization": "Token …"».
const AUTH_QUOTED_PAIR_SOURCE =
  String.raw`(["'](?:Proxy-)?Authorization["'][ \t]*[:=][ \t]*)(["'])(?!\[REDACTED:|(?:Bearer|Basic)[ \t]+\[REDACTED:)${QUOTED_VALUE}`;

const QUOTED_PAIR_RE = new RegExp(
  `(["']${CREDENTIAL_KEY_NAMES}["']\\s*(?::|=)\\s*)(["'])(?!\\[REDACTED:)${QUOTED_VALUE}`,
  'gi',
);

// Guiones Unicode que un texto copiado puede poner en lugar del ASCII dentro de un prefijo («sk‑…»).
const DASH = String.raw`[-\u2010-\u2015\u2212]`;
// Un token o JWT solo empieza donde no lo precede otro carácter que podría formar parte de él.
// Sin esta ancla, una ristra como «hf_-hf_-…» probaba cada repetición contra el resto de la cadena
// y el coste era cuadrático (decenas de segundos con 160 k caracteres).
const TOKEN_START = String.raw`(?<![A-Za-z0-9._-])`;
const PROVIDER_PREFIXES = String.raw`nvapi${DASH}|sk${DASH}(?:ant-|proj-|live-|test-|or-v1-)?|[sr]k_(?:live|test)_|gh[pousr]_|github_pat_|AIza|gsk_|hf_|xai${DASH}|pplx${DASH}|r8_|npm_|glpat${DASH}|ya29\.`;
const JWT_RE_SOURCE = String.raw`(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}`;

// En las formas con clave sin comillas, el valor entrecomillado también respeta escapes y admite la
// comilla del otro tipo («password="it's-…"»): antes cortaba en la primera y el resto quedaba a la vista.
const UNQUOTED_EQ_PAIR_RE = new RegExp(
  `\\b(${CREDENTIAL_KEY_NAMES}\\s*=\\s*)(?:(["'])(?!\\[REDACTED:)${QUOTED_VALUE}|(?!\\[REDACTED:)([^\\s"',;}\\r\\n]{4,}))`,
  'gi',
);

const UNQUOTED_COLON_PAIR_RE = new RegExp(
  `\\b(${CREDENTIAL_KEY_NAMES}\\s*:\\s*)(?:(["'])(?!\\[REDACTED:)${QUOTED_VALUE}|(?!\\[REDACTED:|Basic\\b|Bearer\\b)(?!(?:string|number|boolean|unknown|never|null|undefined|void|any)\\b(?:\\s*(?:[|&,;})\\[\\r\\n]|\\/\\/)|$))([^\\s"',;}\\r\\n]{4,}))`,
  'gi',
);

// Segmentos de ruta. Un segmento intermedio puede contener espacios si le sigue otro separador
// («Maria Fernandez Ruiz\»); el último solo si termina en una extensión («contrato 2026 final.docx»).
// Los grupos separados por espacios no se solapan, así que el retroceso es lineal. Un paréntesis
// solo entra en un segmento si se cierra dentro de él («Proyecto (copia)», «Program Files (x86)»),
// para que el «)» que envuelve una ruta en una traza de pila quede fuera.
const PATH_SEG = String.raw`(?:[^\s\\/"',;()\]}>]|\([^\\/"',;()\]}>\r\n]*\))+`;
const PATH_SEGMENT = String.raw`(?:${PATH_SEG}(?: +${PATH_SEG})*(?=[\\/])|(?:${PATH_SEG} +)+${PATH_SEG}\.[A-Za-z0-9]{1,8}(?=[\s"',;)\]}>:]|$)|${PATH_SEG})`;
const POSIX_SEG = String.raw`(?:[^\s"',;()\]}>\\/]|\([^"',;()\]}>\\/\r\n]*\))+`;

// Cabecera y pie de una llave privada PEM o PGP. Admiten etiquetas con guion (ML-DSA-65), el bloque
// PGP («PRIVATE KEY BLOCK») y una cabecera partida por un salto real o escapado (\n en JSON).
const PEM_SEP = String.raw`(?:[ \t\r\n]|\\[rn])+`;
const PEM_LABEL = String.raw`(?:[A-Z0-9-]+${PEM_SEP}){0,4}PRIVATE${PEM_SEP}KEY(?:${PEM_SEP}BLOCK)?-----`;
const PEM_PRIVATE_HEADER = String.raw`-----BEGIN${PEM_SEP}${PEM_LABEL}`;
const PEM_PRIVATE_FOOTER = String.raw`-----END${PEM_SEP}${PEM_LABEL}`;
const PEM_HEADER_RE = new RegExp(PEM_PRIVATE_HEADER, 'i');
const PEM_FOOTER_RE = new RegExp(PEM_PRIVATE_FOOTER, 'i');
const PEM_REDACTED = '[REDACTED:PRIVATE_KEY]';

const UNIFIED_REDACTION_RULES: readonly RedactionRule[] = [
  // 1. Llaves PEM completas o con \n literales (evaluar antes que asignaciones genéricas)
  {
    category: 'privateKeys',
    pattern: new RegExp(String.raw`${PEM_PRIVATE_HEADER}(?:[\s\S]*?${PEM_PRIVATE_FOOTER}|[\s\S]*$)`, 'gi'),
    replacement: PEM_REDACTED,
  },
  // 1b. Un pie suelto: la cabecera y el cuerpo llegaron en otro valor (una llave registrada por líneas).
  {
    category: 'privateKeys',
    pattern: new RegExp(PEM_PRIVATE_FOOTER, 'gi'),
    replacement: PEM_REDACTED,
  },
  // 2. Tokens conocidos partidos por salto de línea accidental
  {
    category: 'apiKeys',
    pattern: new RegExp(String.raw`${TOKEN_START}(?:${PROVIDER_PREFIXES})[A-Za-z0-9._-]{4,}(?:\r?\n[A-Za-z0-9._-]{3,})+`, 'g'),
    replacement: '[REDACTED:API_KEY]',
  },
  // 3. Reglas base de SECRET_RULES
  ...SECRET_RULES.map(rule => ({
    category: rule.category,
    pattern: new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : rule.pattern.flags + 'g'),
    replacement: rule.replacement,
  })),
  // 4. Prefijos ampliados de proveedores SaaS / AI / registro
  {
    category: 'apiKeys',
    pattern: new RegExp(
      String.raw`\b(?:nvapi${DASH}[A-Za-z0-9_-]{12,}|sk${DASH}(?:ant-|proj-|live-|test-|or-v1-)?[A-Za-z0-9_-]{12,}|[sr]k_(?:live|test)_[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9_-]{12,}|xai${DASH}[A-Za-z0-9_-]{12,}|pplx${DASH}[A-Za-z0-9_-]{12,}|r8_[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9_-]{12,}|glpat${DASH}[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9._-]{12,})`,
      'g',
    ),
    replacement: '[REDACTED:API_KEY]',
  },
  // 5. JWT sueltos (tres segmentos base64url)
  {
    category: 'jwt',
    pattern: new RegExp(JWT_RE_SOURCE + String.raw`\b`, 'g'),
    replacement: '[REDACTED:JWT]',
  },
  // 6. Bearer (>=6) y Basic Auth
  {
    category: 'bearerTokens',
    pattern: /\bBearer\s+(?!\[REDACTED:)[A-Za-z0-9._~+/=-]{6,}/gi,
    replacement: 'Bearer [REDACTED:TOKEN]',
  },
  {
    category: 'basicAuth',
    pattern: /\bBasic\s+(?!\[REDACTED:)[A-Za-z0-9+/=_-]{6,}/gi,
    replacement: 'Basic [REDACTED:TOKEN]',
  },
  // 6b. Authorization con otros esquemas (Token, Digest, ApiKey...). Bearer y Basic ya quedaron
  // redactados arriba con su forma propia y se respetan.
  {
    category: 'authorizationHeaders',
    pattern: new RegExp(AUTH_QUOTED_PAIR_SOURCE, 'gi'),
    replacement: '$1$2[REDACTED:CREDENTIAL]$2',
  },
  {
    category: 'authorizationHeaders',
    pattern: new RegExp(AUTH_QUOTED_VALUE_SOURCE, 'gi'),
    replacement: '$1$2[REDACTED:CREDENTIAL]$2',
  },
  {
    category: 'authorizationHeaders',
    pattern: new RegExp(AUTH_UNQUOTED_SOURCE, 'gi'),
    replacement: '$1[REDACTED:CREDENTIAL]',
  },
  // 6c. Firma de una URL de acceso compartido (Azure SAS y similares).
  {
    category: 'urlCredentials',
    pattern: /([?&]sig=)(?!\[REDACTED:)[A-Za-z0-9%+/=_-]{8,}/gi,
    replacement: '$1[REDACTED:TOKEN]',
  },
  // 7. Credenciales dentro de URLs (https://user:pass@host)
  {
    category: 'urlCredentials',
    pattern: /(\b[a-z][a-z0-9+.-]{0,24}:\/\/)(?!\[REDACTED:)([^/\s@:]+):([^/\s@]+)@/gi,
    replacement: '$1[REDACTED:CREDENTIALS]@',
  },
  // 8. Cookies / Set-Cookie
  {
    category: 'cookies',
    pattern: /(\b(?:Set-)?Cookie\s*:\s*)(?!\[REDACTED:)([^\r\n;]+)/gi,
    replacement: '$1[REDACTED:COOKIE]',
  },
  // 9. Pares JSON / KV / env / encabezados sensibles (entrecomillados y sin comillas)
  {
    category: 'credentialAssignments',
    pattern: QUOTED_PAIR_RE,
    replacement: '$1$2[REDACTED:CREDENTIAL]$2',
  },
  {
    category: 'credentialAssignments',
    pattern: UNQUOTED_EQ_PAIR_RE,
    replacement: (_match, prefix: string, quote?: string) =>
      quote ? `${prefix}${quote}[REDACTED:CREDENTIAL]${quote}` : `${prefix}[REDACTED:CREDENTIAL]`,
  },
  {
    category: 'credentialAssignments',
    pattern: UNQUOTED_COLON_PAIR_RE,
    replacement: (_match, prefix: string, quote?: string) =>
      quote ? `${prefix}${quote}[REDACTED:CREDENTIAL]${quote}` : `${prefix}[REDACTED:CREDENTIAL]`,
  },
  {
    category: 'credentialAssignments',
    pattern: new RegExp(SHORT_NAME_PAIR_SOURCE, 'gi'),
    replacement: (_match, prefix: string, quote?: string) =>
      quote ? `${prefix}${quote}[REDACTED:CREDENTIAL]${quote}` : `${prefix}[REDACTED:CREDENTIAL]`,
  },
  // 10. Correos electrónicos
  {
    category: 'emails',
    pattern: /\b[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/gi,
    replacement: '[REDACTED:EMAIL]',
  },
  // 11. Rutas privadas URL-encoded (ej. C%3A%5CUsers%5C...)
  {
    category: 'privatePaths',
    pattern: /\b[A-Za-z]%3A(?:%5C|%2F)[^\s"',;)\]}>]+/gi,
    replacement: '<PRIVATE_PATH>',
  },
  // 12. Rutas file:// y file:/// (local o UNC)
  {
    category: 'privatePaths',
    pattern: /\bfile:\/\/(?:\/?(?:[A-Za-z]:|\/)|[A-Za-z0-9._$-]+\/)[^\s"',;)\]}>]+/gi,
    replacement: '<PRIVATE_PATH>',
  },
  // 13. Rutas Windows con unidad (1, 2 o 4 barras, barras mixtas, 8.3, Documents and Settings, OneDrive - ...)
  // Va antes que UNC: en una ruta escapada con espacios (perfil con nombre y apellidos, doble barra
  // inversa, hasta el escritorio) la regla UNC tomaría la doble barra previa a «Desktop» como inicio
  // de recurso compartido y partiría la ruta. Este comentario se empaqueta: no escribas aquí una ruta
  // de perfil literal, porque la compuerta de privacidad de dist la marca.
  // La forma \\?\C:\... la sigue tratando UNC completa.
  {
    category: 'privatePaths',
    pattern: new RegExp(
      String.raw`(?<!\?\\{1,2})\b[A-Za-z]:(?:(?:\\{1,8}|\/)(?:Documents and Settings|OneDrive\s*-\s*[^\\/"'\r\n]{1,64}(?=[\\/"'\r\n]|$)|${PATH_SEGMENT}))+`,
      'gi',
    ),
    replacement: '<PRIVATE_PATH>',
  },
  // 14. Rutas UNC (prefijo de ruta larga, servidor y recurso compartido, incluyendo barras escapadas JSON) ANTES de DOMAIN\usuario.
  // Las barras entre segmentos van acotadas a 8: con «+», una tira larga de barras costaba tiempo
  // cuadrático (96 s con 200 000) porque cada posición de inicio volvía a recorrer la tira entera.
  {
    category: 'privatePaths',
    pattern: new RegExp(
      String.raw`(?<![A-Za-z]:)(?:\\\\|\?\?\\)(?:\?\\)?(?:[A-Za-z]:)?(?:\\{1,8}${PATH_SEGMENT})+|(?<![A-Za-z]:)(?:\\\\)[A-Za-z0-9._$-]+(?:\\{1,8}${PATH_SEGMENT})+`,
      'gi',
    ),
    replacement: '<PRIVATE_PATH>',
  },
  // 14b. Rutas UNC escritas con barras normales (//servidor/recurso/...). No toca URL con esquema
  // («https://») porque exige que «//» no siga a «:» ni a otro carácter de nombre.
  {
    category: 'privatePaths',
    pattern: /(?<![A-Za-z0-9:/])\/\/[A-Za-z0-9._$-]+\/[^\s"',;)\]}>]+/g,
    replacement: '<PRIVATE_PATH>',
  },
  // 15. Rutas WSL / POSIX privadas (/mnt/c/..., /home/..., /Users/..., /root/...)
  {
    category: 'privatePaths',
    pattern: new RegExp(
      String.raw`(?<![A-Za-z0-9:./\\])(?:\/mnt\/[a-z]\/|\/Users\/|\/home\/|\/root\/)(?=[^\s"',;)\]}>\\])(?:${POSIX_SEG}(?: +${POSIX_SEG})*\/)*(?:(?:${POSIX_SEG} +)+${POSIX_SEG}\.[A-Za-z0-9]{1,8}(?=[\s"',;)\]}>:]|$)|[^\s"',;)\]}>\\]*)`,
      'gi',
    ),
    replacement: '<PRIVATE_PATH>',
  },
  // 16. Identidades explícitas de Windows y DOMAIN\usuario (siempre después de UNC y rutas Windows)
  {
    category: 'privateIdentities',
    pattern: /\b((?:USERNAME|USERDOMAIN|COMPUTERNAME)\s*=\s*)(?!\[REDACTED:|<USER_)([^\s"',;}\r\n]+)/gi,
    replacement: '$1<USER_IDENTITY>',
  },
  {
    category: 'privateIdentities',
    pattern: /(?<![\\/<])\b([A-Z][A-Z0-9_-]{2,})\\([A-Za-z0-9._-]{3,})\b/g,
    replacement: '<USER_DOMAIN>\\<USER_IDENTITY>',
  },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function recordHit(stats: RedactionStats, category: string, count: number): void {
  if (count <= 0) return;
  stats.redactionCount += count;
  stats.summary[category] = (stats.summary[category] ?? 0) + count;
}

function resolveIdentityTokens(options: PrivacyRedactionOptions): string[] {
  const raw = new Set<string>();
  const envUser = process.env.USERNAME ?? process.env.USER;
  const envHost = process.env.COMPUTERNAME;
  const envDomain = process.env.USERDOMAIN;
  let osUser = '';
  let osHost = '';
  try {
    osUser = userInfo().username;
  } catch {
    osUser = '';
  }
  try {
    osHost = hostname();
  } catch {
    osHost = '';
  }
  for (const cand of [
    options.username,
    options.hostname,
    envUser,
    envHost,
    envDomain,
    osUser,
    osHost,
    ...(options.extraSensitiveTokens ?? []),
  ]) {
    if (typeof cand === 'string') {
      const trimmed = cand.trim();
      if (trimmed.length >= 4 && !/^(?:root|user|admin|localhost|test|demo)$/i.test(trimmed)) {
        raw.add(trimmed);
      }
    }
  }
  return [...raw].sort((a, b) => b.length - a.length);
}

export function redactSensitiveText(
  input: string,
  stats: RedactionStats = { redactionCount: 0, summary: {} },
  options: PrivacyRedactionOptions = {},
): string {
  let current = input;
  for (const rule of UNIFIED_REDACTION_RULES) {
    rule.pattern.lastIndex = 0;
    const matches = current.match(rule.pattern);
    if (matches && matches.length > 0) {
      recordHit(stats, rule.category, matches.length);
      current =
        typeof rule.replacement === 'function'
          ? current.replace(rule.pattern, rule.replacement)
          : current.replace(rule.pattern, rule.replacement);
    }
  }
  for (const identity of resolveIdentityTokens(options)) {
    const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(identity)}(?![A-Za-z0-9_-])`, 'gi');
    const matches = current.match(pattern);
    if (matches && matches.length > 0) {
      recordHit(stats, 'privateIdentities', matches.length);
      current = current.replace(pattern, '<USER_IDENTITY>');
    }
  }
  return current;
}

function cloneEmptySensitiveCollection(value: object): unknown {
  if (Array.isArray(value)) return [];
  if (value instanceof Map) return new Map();
  if (value instanceof Set) return new Set();
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  return {};
}

function isNonEmptySensitiveValue(value: unknown): boolean {
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return true;
  }
  if (value instanceof Date || value instanceof Error) {
    return true;
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return value.byteLength > 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (value instanceof Map || value instanceof Set) {
    return value.size > 0;
  }
  if (typeof value === 'object' && value !== null) {
    return Object.keys(value).length > 0;
  }
  return false;
}

function redactSensitiveFieldEntry(
  rawKey: string,
  rawVal: unknown,
  stats: RedactionStats,
  options: PrivacyRedactionOptions,
  seen: WeakSet<object>,
): unknown {
  if (isSensitiveFieldName(rawKey) && rawVal !== null && rawVal !== undefined) {
    if (typeof rawVal === 'string') {
      if (rawVal.trim().length > 0 && !rawVal.startsWith('[REDACTED:')) {
        recordHit(stats, 'sensitiveFields', 1);
        return '[REDACTED:SENSITIVE_FIELD]';
      }
      return rawVal;
    }
    if (isNonEmptySensitiveValue(rawVal)) {
      recordHit(stats, 'sensitiveFields', 1);
      return '[REDACTED:SENSITIVE_FIELD]';
    }
    if (typeof rawVal === 'object') {
      return cloneEmptySensitiveCollection(rawVal);
    }
    return rawVal;
  }
  return redactRecursive(rawVal, stats, options, seen);
}

/**
 * Una llave registrada por líneas llega como elementos sueltos ([cabecera, cuerpo…, pie]). Cada
 * elemento por separado no parece una llave, así que tras una cabecera sin pie se omiten los
 * elementos de texto siguientes hasta el pie, incluido.
 */
function redactSequence(
  items: readonly unknown[],
  stats: RedactionStats,
  options: PrivacyRedactionOptions,
  seen: WeakSet<object>,
): unknown[] {
  let insidePem = false;
  return items.map(item => {
    if (typeof item !== 'string') return redactRecursive(item, stats, options, seen);
    if (insidePem) {
      if (PEM_FOOTER_RE.test(item)) insidePem = false;
      recordHit(stats, 'privateKeys', 1);
      return PEM_REDACTED;
    }
    const header = PEM_HEADER_RE.exec(item);
    if (header && !PEM_FOOTER_RE.test(item.slice(header.index + header[0].length))) insidePem = true;
    return redactSensitiveText(item, stats, options);
  });
}

function redactRecursive(
  value: unknown,
  stats: RedactionStats,
  options: PrivacyRedactionOptions,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') {
    return redactSensitiveText(value, stats, options);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    if (typeof value === 'bigint') return value.toString();
    return value;
  }
  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  seen.add(value);
  try {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? '[INVALID_DATE]' : value.toISOString();
    }
    if (value instanceof Error) {
      const serialized: Record<string, unknown> = {
        name: redactSensitiveText(value.name, stats, options),
        message: redactSensitiveText(value.message, stats, options),
        stack: typeof value.stack === 'string' ? redactSensitiveText(value.stack, stats, options) : undefined,
      };
      if ('cause' in value && value.cause !== undefined) {
        serialized.cause = redactRecursive(value.cause, stats, options, seen);
      }
      for (const [rawKey, rawVal] of Object.entries(value)) {
        const cleanKey = redactSensitiveText(rawKey, stats, options);
        serialized[cleanKey] = redactSensitiveFieldEntry(rawKey, rawVal, stats, options, seen);
      }
      return serialized;
    }
    if (value instanceof Map) {
      const mapped: Record<string, unknown> = {};
      for (const [k, v] of value.entries()) {
        const rawKey = String(k);
        const safeKey = redactSensitiveText(rawKey, stats, options);
        mapped[safeKey] = redactSensitiveFieldEntry(rawKey, v, stats, options, seen);
      }
      return mapped;
    }
    if (value instanceof Set) {
      return redactSequence([...value.values()], stats, options, seen);
    }
    if (Array.isArray(value)) {
      return redactSequence(value, stats, options, seen);
    }
    const out: Record<string, unknown> = {};
    for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
      const cleanKey = redactSensitiveText(rawKey, stats, options);
      out[cleanKey] = redactSensitiveFieldEntry(rawKey, rawVal, stats, options, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function redactSensitiveValue<T>(
  value: T,
  options: PrivacyRedactionOptions = {},
): RedactedValueResult<T> {
  const stats: RedactionStats = { redactionCount: 0, summary: {} };
  const redacted = redactRecursive(value, stats, options, new WeakSet<object>()) as T;
  return {
    value: redacted,
    redactionCount: stats.redactionCount,
    summary: stats.summary,
  };
}

// Un valor entrecomillado de credencial que no empieza por la marca de redacción, aunque tenga
// comillas escapadas: el verificador no puede darlo por limpio solo porque el valor no se lee entero.
const RESIDUAL_QUOTED_KV_RE = new RegExp(
  `["']?${CREDENTIAL_KEY_NAMES}["']?\\s*(?::|=)\\s*(["'])(?!\\[REDACTED:)(?:\\\\.|(?!\\1)[^\\\\\\r\\n])`,
  'i',
);

// Las mismas formas que redacta el redactor: lo que una reconoce, la otra lo reconoce.
const RESIDUAL_AUTH_HEADER_RES = [AUTH_QUOTED_PAIR_SOURCE, AUTH_QUOTED_VALUE_SOURCE, AUTH_UNQUOTED_SOURCE]
  .map(source => new RegExp(source, 'i'));
const RESIDUAL_SHORT_NAME_RE = new RegExp(SHORT_NAME_PAIR_SOURCE, 'i');

const RESIDUAL_KV_RE = new RegExp(
  `["']?${CREDENTIAL_KEY_NAMES}["']?\\s*(?:=\\s*["']?(?!\\[REDACTED:)[^\\s"',;}\\r\\n]{4,}|:\\s*["']?(?!\\[REDACTED:|Basic\\b|Bearer\\b)(?!(?:string|number|boolean|unknown|never|null|undefined|void|any)\\b(?:\\s*(?:[|&,;})\\[\\r\\n]|\\/\\/)|$))[^\\s"',;}\\r\\n]{4,})`,
  'i',
);

const RESIDUAL_PROVIDER_RE = new RegExp(
  String.raw`\b(?:${PROVIDER_PREFIXES}|AKIA|ASIA)[A-Za-z0-9._-]{8,}`,
);
const RESIDUAL_JWT_RE = new RegExp(JWT_RE_SOURCE);

/**
 * Verificador residual independiente: evalúa estructura (incluyendo Map/Set/Error),
 * claves sensibles sin redactar, URIs/rutas residuales e identidades de entorno.
 */
const HEURISTIC_RESIDUAL_CHECKS: readonly { kind: string; test: (text: string) => boolean }[] = [
  {
    kind: 'pem-private-key',
    // También el pie solo: si se filtró el cuerpo de una llave partida, su pie lo delata.
    test: t => PEM_HEADER_RE.test(t) || PEM_FOOTER_RE.test(t),
  },
  {
    kind: 'provider-prefix',
    test: t => RESIDUAL_PROVIDER_RE.test(t),
  },
  {
    kind: 'jwt-like',
    test: t => RESIDUAL_JWT_RE.test(t),
  },
  {
    kind: 'auth-scheme-header',
    test: t => RESIDUAL_AUTH_HEADER_RES.some(re => re.test(t)),
  },
  {
    kind: 'url-signature',
    test: t => /[?&]sig=(?!\[REDACTED:)[A-Za-z0-9%+/=_-]{8,}/i.test(t),
  },
  {
    kind: 'url-userinfo',
    test: t => /[a-z][a-z0-9+.-]{0,24}:\/\/(?!\[REDACTED:)[^/\s@:]+:[^/\s@]+@/i.test(t),
  },
  {
    kind: 'auth-header-token',
    test: t => /\b(?:Bearer|Basic)\s+(?!\[REDACTED:)[A-Za-z0-9._~+/=-]{6,}/i.test(t),
  },
  {
    kind: 'cookie-header-value',
    test: t => /\b(?:Set-)?Cookie\s*:\s*(?!\[REDACTED:)[^;\r\n=]+=[^;\r\n]{4,}/i.test(t),
  },
  {
    kind: 'unredacted-credential-kv',
    test: t => RESIDUAL_KV_RE.test(t) || RESIDUAL_QUOTED_KV_RE.test(t) || RESIDUAL_SHORT_NAME_RE.test(t),
  },
  {
    kind: 'unredacted-email',
    test: t => /\b[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/i.test(t),
  },
  {
    kind: 'unredacted-local-path',
    test: t => {
      const normalized = t.replace(/\\+/g, '\\');
      if (/\b[A-Za-z]:[\\/][^\s"',;)\]}>]+/.test(normalized)) return true;
      if (/\bfile:\/\/(?:\/?(?:[A-Za-z]:|\/)|[A-Za-z0-9._$-]+\/)[^\s"',;)\]}>]+/i.test(t)) return true;
      if (/\\\\[A-Za-z0-9._$<>-]+\\[^\s"',;)\]}>]+/.test(t)) return true;
      if (/(?<![A-Za-z0-9:/])\/\/[A-Za-z0-9._$-]+\/[^\s"',;)\]}>]+/.test(t)) return true;
      if (/(?<![A-Za-z0-9./\\])(?:\/Users\/|\/home\/|\/mnt\/[a-z]\/|\/root\/)[^\s"',;)\]}>]+/i.test(t)) return true;
      if (/\b[A-Za-z]%3A(?:%5C|%2F)[^\s"',;)\]}>]+/i.test(t)) return true;
      // Resto de una ruta con espacios que quedó tras un marcador («<PRIVATE_PATH> Ruiz\\AppData\\...»).
      if (/<PRIVATE_PATH>(?: +[^\s\\/"'<>]+){1,8}(?:[\\/][^\s"',;)\]}>]|<PRIVATE_PATH>)/.test(t)) return true;
      return false;
    },
  },
];

function collectResidualHits(
  value: unknown,
  location: string,
  hits: ResidualSensitiveHit[],
  identities: readonly string[],
  seen: WeakSet<object>,
): void {
  if (typeof value === 'string') {
    for (const check of HEURISTIC_RESIDUAL_CHECKS) {
      if (check.test(value)) {
        hits.push({ location, kind: check.kind });
      }
    }
    for (const id of identities) {
      const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(id)}(?![A-Za-z0-9_-])`, 'i');
      if (pattern.test(value)) {
        hits.push({ location, kind: 'private-identity' });
        break;
      }
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  try {
    if (value instanceof Date) return;
    if (value instanceof Error) {
      collectResidualHits(value.name, `${location}.name`, hits, identities, seen);
      collectResidualHits(value.message, `${location}.message`, hits, identities, seen);
      if (typeof value.stack === 'string') {
        collectResidualHits(value.stack, `${location}.stack`, hits, identities, seen);
      }
      if ('cause' in value && value.cause !== undefined) {
        collectResidualHits(value.cause, `${location}.cause`, hits, identities, seen);
      }
      for (const [k, v] of Object.entries(value)) {
        collectResidualHits(k, `${location}.<key:${k.slice(0, 24)}>`, hits, identities, seen);
        if (isSensitiveFieldName(k) && typeof v === 'string' && v.trim().length > 0 && !v.startsWith('[REDACTED:')) {
          hits.push({ location: `${location}.${k}`, kind: 'sensitive-field-unredacted' });
        }
        collectResidualHits(v, `${location}.${k}`, hits, identities, seen);
      }
      return;
    }
    if (value instanceof Map) {
      for (const [rawKey, v] of value.entries()) {
        const k = String(rawKey);
        collectResidualHits(k, `${location}.<mapKey:${k.slice(0, 24)}>`, hits, identities, seen);
        if (isSensitiveFieldName(k) && typeof v === 'string' && v.trim().length > 0 && !v.startsWith('[REDACTED:')) {
          hits.push({ location: `${location}.${k}`, kind: 'sensitive-field-unredacted' });
        }
        collectResidualHits(v, `${location}.${k}`, hits, identities, seen);
      }
      return;
    }
    if (value instanceof Set) {
      let i = 0;
      for (const item of value.values()) {
        collectResidualHits(item, `${location}[${i++}]`, hits, identities, seen);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        collectResidualHits(value[i], `${location}[${i}]`, hits, identities, seen);
      }
      return;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      collectResidualHits(k, `${location}.<key:${k.slice(0, 24)}>`, hits, identities, seen);
      if (isSensitiveFieldName(k) && typeof v === 'string' && v.trim().length > 0 && !v.startsWith('[REDACTED:')) {
        hits.push({ location: `${location}.${k}`, kind: 'sensitive-field-unredacted' });
      }
      collectResidualHits(v, `${location}.${k}`, hits, identities, seen);
    }
  } finally {
    seen.delete(value);
  }
}

export function verifyNoKnownSensitivePatterns(
  value: unknown,
  options: PrivacyRedactionOptions = {},
): SensitivePatternCheckResult {
  const hits: ResidualSensitiveHit[] = [];
  const identities = resolveIdentityTokens(options);
  collectResidualHits(value, 'root', hits, identities, new WeakSet<object>());
  return {
    clean: hits.length === 0,
    hits,
    disclaimer: PRIVACY_PATTERNS_DISCLAIMER,
  };
}

export function assertOutputPathOutsideDataRoot(outputPath: string, dataRoot: string): void {
  assertNoSymlinkSegments(outputPath, { allowMissingSuffix: true });
  if (isPathWithinRoot(dataRoot, outputPath, { allowRoot: true })) {
    throw Object.assign(
      new Error('El destino de exportación no puede ubicarse dentro de la carpeta de datos de ARCONTE (dataRoot).'),
      { code: 'ERR_UNSAFE_DESTINATION' },
    );
  }
}
