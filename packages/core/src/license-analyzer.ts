import type {
  CapabilityLicensing,
  CapabilityProvenance,
  LicenseClassification,
  LicenseEvaluationIssue,
  LicenseEvaluationResult,
} from '../../contracts/src/capability.ts';

export const PERMISSIVE_LICENSES = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'WTFPL',
  'Python-2.0',
  'PSF-2.0',
  'OFL-1.1',
]);

export const COPYLEFT_TOKEN_PATTERN =
  /^(?:AGPL|GPL|LGPL|SSPL|OSL|EPL|CPL|MPL|CDDL|EUPL|CC-BY-SA)(?:-|\d|v|$)/i;

const KNOWN_SPDX_EXCEPTIONS = new Set([
  'LLVM-exception',
  'GCC-exception-3.1',
  'GCC-exception-2.0',
  'Classpath-exception-2.0',
  'Bison-exception-2.2',
  'Font-exception-2.0',
  'Libtool-exception',
  'SWI-exception',
  'WxWindows-exception-3.1',
  'Autoconf-exception-2.0',
  'Autoconf-exception-3.0',
  'u-boot-exception-2.0',
  'SHL-2.0',
  'SHL-2.1',
]);

const MISSING_LICENSE_VALUES = new Set([
  '',
  'NONE',
  'UNLICENSED',
  'UNKNOWN',
  'N/A',
  'NA',
]);

const RESTRICTED_LICENSE_PATTERN =
  /^(?:PROPRIETARY|COMMERCIAL|NOASSERTION|ALL-RIGHTS-RESERVED|SEE\s+LICENSE(?:\s+IN\s+.*)?)$/i;

type SpdxToken =
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'and' }
  | { kind: 'or' }
  | { kind: 'with' }
  | { kind: 'slash' }
  | { kind: 'id'; value: string };

function tokenizeSpdx(raw: string): SpdxToken[] | null {
  const tokens: SpdxToken[] = [];
  let i = 0;
  const text = raw.trim();
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' });
      i += 1;
      continue;
    }
    if (ch === '/') {
      tokens.push({ kind: 'slash' });
      i += 1;
      continue;
    }

    const rest = text.slice(i);
    const seeMatch = /^SEE\s+LICENSE(?:\s+IN\s+[^\s()]+)?/i.exec(rest);
    if (seeMatch) {
      tokens.push({ kind: 'id', value: seeMatch[0] });
      i += seeMatch[0].length;
      continue;
    }

    const wordMatch = /^[^\s()/]+/.exec(rest);
    if (!wordMatch) return null;
    const word = wordMatch[0];
    const upper = word.toUpperCase();
    if (upper === 'AND') tokens.push({ kind: 'and' });
    else if (upper === 'OR') tokens.push({ kind: 'or' });
    else if (upper === 'WITH') tokens.push({ kind: 'with' });
    else tokens.push({ kind: 'id', value: word });
    i += word.length;
  }
  return tokens;
}

function classifySingleToken(token: string): LicenseClassification {
  const trimmed = token.trim();
  if (!trimmed || MISSING_LICENSE_VALUES.has(trimmed.toUpperCase())) {
    return 'missing';
  }
  if (RESTRICTED_LICENSE_PATTERN.test(trimmed)) {
    return 'proprietary-or-restricted';
  }
  if (PERMISSIVE_LICENSES.has(trimmed)) {
    return 'permissive';
  }
  if (COPYLEFT_TOKEN_PATTERN.test(trimmed)) {
    return 'copyleft';
  }
  return 'unknown';
}

function combineAnd(a: LicenseClassification, b: LicenseClassification): LicenseClassification {
  if (a === 'missing' || b === 'missing') return 'missing';
  if (a === 'proprietary-or-restricted' || b === 'proprietary-or-restricted') {
    return 'proprietary-or-restricted';
  }
  if (a === 'copyleft' || b === 'copyleft') return 'copyleft';
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  return 'permissive';
}

function combineOr(a: LicenseClassification, b: LicenseClassification): LicenseClassification {
  if (a === 'permissive' || b === 'permissive') return 'permissive';
  if (a === 'copyleft' || b === 'copyleft') return 'copyleft';
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  if (a === 'proprietary-or-restricted' || b === 'proprietary-or-restricted') {
    return 'proprietary-or-restricted';
  }
  return 'missing';
}

function combineSlash(a: LicenseClassification, b: LicenseClassification): LicenseClassification {
  // La sintaxis legacy "A/B" nunca debe rebajar licencias propietarias o faltantes a permisivas.
  if (a === 'proprietary-or-restricted' || b === 'proprietary-or-restricted') {
    return 'proprietary-or-restricted';
  }
  if (a === 'missing' || b === 'missing') return 'missing';
  return combineOr(a, b);
}

/**
 * Analizador recursivo SPDX que preserva precedencia de paréntesis,
 * conjunciones `AND`, disyunciones `OR` y cláusulas `WITH <exception>`.
 */
export function classifySpdxExpression(rawExpression: string | null | undefined): LicenseClassification {
  const trimmed = (rawExpression ?? '').trim();
  if (!trimmed) return 'missing';
  if (MISSING_LICENSE_VALUES.has(trimmed.toUpperCase())) return 'missing';
  if (RESTRICTED_LICENSE_PATTERN.test(trimmed)) return 'proprietary-or-restricted';

  const tokens = tokenizeSpdx(trimmed);
  if (!tokens || tokens.length === 0) return 'unknown';

  let pos = 0;

  const peek = (): SpdxToken | undefined => tokens[pos];
  const consume = (): SpdxToken | undefined => tokens[pos++];

  const parsePrimary = (): LicenseClassification | null => {
    const tok = peek();
    if (!tok) return null;
    if (tok.kind === 'lparen') {
      consume();
      const inner = parseOr();
      const close = consume();
      if (inner === null || close?.kind !== 'rparen') return null;
      return inner;
    }
    if (tok.kind !== 'id') return null;
    consume();
    const baseClass = classifySingleToken(tok.value);
    if (peek()?.kind === 'with') {
      consume();
      const excTok = consume();
      if (!excTok || excTok.kind !== 'id') return null;
      if (!KNOWN_SPDX_EXCEPTIONS.has(excTok.value)) {
        return baseClass === 'copyleft' ? 'copyleft' : 'unknown';
      }
      return baseClass;
    }
    return baseClass;
  };

  const parseAnd = (): LicenseClassification | null => {
    let left = parsePrimary();
    if (left === null) return null;
    while (peek()?.kind === 'and') {
      consume();
      const right = parsePrimary();
      if (right === null) return null;
      left = combineAnd(left, right);
    }
    return left;
  };

  const parseSlash = (): LicenseClassification | null => {
    let left = parseAnd();
    if (left === null) return null;
    while (peek()?.kind === 'slash') {
      consume();
      const right = parseAnd();
      if (right === null) return null;
      left = combineSlash(left, right);
    }
    return left;
  };

  const parseOr = (): LicenseClassification | null => {
    let left = parseSlash();
    if (left === null) return null;
    while (peek()?.kind === 'or') {
      consume();
      const right = parseSlash();
      if (right === null) return null;
      left = combineOr(left, right);
    }
    return left;
  };

  const result = parseOr();
  if (result === null || pos !== tokens.length) {
    // La cadena no es una expresión SPDX válida («GPL 3.0», «GNU GPLv3», «GPL-2.0, MIT»). Antes de
    // darla por desconocida se revisan sus identificadores: si alguno nombra una licencia copyleft,
    // se clasifica como copyleft. Ante una cadena ambigua se elige la clase más estricta.
    const mentionsCopyleft = tokens.some(
      tok => tok.kind === 'id' && COPYLEFT_TOKEN_PATTERN.test(stripTokenPunctuation(tok.value)),
    );
    return mentionsCopyleft ? 'copyleft' : 'unknown';
  }
  return result;
}

/** Quita comas, puntos y comillas pegados a un identificador de una cadena de licencia libre. */
function stripTokenPunctuation(value: string): string {
  return value.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9+]+$/g, '');
}

export function isCopyleftLicense(licenseExpression: string): boolean {
  return classifySpdxExpression(licenseExpression) === 'copyleft';
}

const MIN_COMPATIBILITY_NOTES_LENGTH = 10;

function hasDocumentedCompatibilityNotes(licensing: CapabilityLicensing): boolean {
  return (
    typeof licensing.compatibilityNotes === 'string' &&
    licensing.compatibilityNotes.trim().length >= MIN_COMPATIBILITY_NOTES_LENGTH
  );
}

/**
 * Evalúa licencias, avisos y procedencia conforme a §13.7 (E6-5):
 * fail-closed para activación/distribución, permitiendo únicamente investigación
 * (`canResearch: true, canDistribute: false`) cuando falta licencia, atribución o compatibilidad.
 */
export function evaluateCapabilityLicensingAndProvenance(
  provenance: CapabilityProvenance,
  licensing: CapabilityLicensing,
): LicenseEvaluationResult {
  const issues: LicenseEvaluationIssue[] = [];

  if (!provenance.location?.trim() || !provenance.commitOrHash?.trim() || !provenance.adaptationMethod?.trim()) {
    issues.push({
      kind: 'missing-provenance',
      target: 'provenance',
      detail: 'La procedencia debe declarar ubicación, commit/hash y método de adaptación verificables.',
    });
  }

  if (provenance.sourceKind === 'imported-untrusted' && !provenance.authors.some(a => a.trim().length > 0)) {
    issues.push({
      kind: 'missing-provenance',
      target: 'provenance.authors',
      detail: 'El material importado debe conservar los autores registrados.',
    });
  }

  if (provenance.binaryAnalysisOnly === true) {
    issues.push({
      kind: 'binary-analysis-not-license',
      target: 'provenance.binaryAnalysisOnly',
      detail: 'El análisis de binarios no convierte el módulo en código libre ni sustituye la licencia.',
    });
  }

  const preservedNotices = (licensing.notices ?? []).map(n => n.trim()).filter(Boolean);
  if (licensing.attributionPreserved !== true || preservedNotices.length === 0) {
    issues.push({
      kind: 'missing-attribution',
      target: 'licensing.notices',
      detail: 'Deben conservarse explícitamente los avisos y atribuciones de licencia.',
    });
  }

  const compatibilityDocumented =
    licensing.compatibilityResolved === true && hasDocumentedCompatibilityNotes(licensing);

  const rootClassification = classifySpdxExpression(licensing.spdxExpression);
  if (rootClassification === 'missing') {
    issues.push({
      kind: 'missing-license',
      target: 'root',
      detail: 'Falta una licencia explícita; solo se permite investigación/preparación, nunca distribución.',
    });
  } else if (rootClassification === 'copyleft' && !compatibilityDocumented) {
    issues.push({
      kind: 'copyleft-unresolved',
      target: 'root',
      detail: `La licencia copyleft (${licensing.spdxExpression}) requiere compatibilityResolved=true con compatibilityNotes documentadas; separar en procesos no elude sus obligaciones.`,
    });
  } else if (rootClassification === 'proprietary-or-restricted') {
    issues.push({
      kind: 'proprietary-or-restricted',
      target: 'root',
      detail: `Licencia restringida o propietaria (${licensing.spdxExpression}); distribución bloqueada.`,
    });
  } else if (rootClassification === 'unknown' && !compatibilityDocumented) {
    issues.push({
      kind: 'unknown-license',
      target: 'root',
      detail: `Licencia no reconocida o sin resolución documentada (${licensing.spdxExpression}).`,
    });
  }

  for (const dep of licensing.dependencies ?? []) {
    const depName = dep.name?.trim() || '<unnamed-dependency>';
    const depClass = classifySpdxExpression(dep.license);
    if (depClass === 'missing') {
      issues.push({
        kind: 'dependency-license-blocked',
        target: depName,
        detail: `Dependencia "${depName}" sin licencia declarada; distribución bloqueada.`,
      });
    } else if (depClass === 'proprietary-or-restricted') {
      issues.push({
        kind: 'dependency-license-blocked',
        target: depName,
        detail: `Dependencia "${depName}" con licencia restringida (${dep.license}).`,
      });
    } else if ((depClass === 'copyleft' || depClass === 'unknown') && !compatibilityDocumented) {
      issues.push({
        kind: 'dependency-license-blocked',
        target: depName,
        detail: `Dependencia "${depName}" (${dep.license}) sin compatibilidad resuelta y documentada.`,
      });
    }
  }

  const distributionBlocked = issues.length > 0;
  return {
    canResearch: true,
    canDistribute: !distributionBlocked,
    distributionBlocked,
    classification: rootClassification,
    issues,
    preservedNotices,
  };
}
