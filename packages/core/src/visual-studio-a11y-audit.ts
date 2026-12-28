import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import {
  computeWcagContrastRatio,
  visualAuditExtensions,
  visualStudioLimits,
  VisualStudioError,
  type RunVisualA11yAuditInput,
  type VisualA11yAuditReport,
  type VisualAuditFinding,
  type WcagContrastResult,
} from '../../contracts/src/visual-studio.ts';
import { inspectImageBuffer } from './image-capability.ts';
import {
  IMAGE_EXT_SET,
  normalizeLookupKey,
  resolveSafeProjectFile,
  toPosixRelative,
  walkProjectFiles,
} from './visual-studio-paths.ts';
import { isNonEmptyString, isPlainObject, type PersistedVisualStudioState } from './visual-studio-state.ts';

export const AUDIT_EXT_SET = new Set<string>(visualAuditExtensions);
export const MAX_COLOR_PAIRS_PER_AUDIT = 50;
export const UNRESOLVABLE_CSS_COLOR_PATTERN =
  /(?:var\s*\(|rgba?\s*\(|hsla?\s*\(|oklch\s*\(|oklab\s*\(|lab\s*\(|lch\s*\(|color-mix\s*\(|light-dark\s*\(|(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(|url\s*\(|image-set\s*\(|currentColor\b|transparent\b)/i;
export const CSS_TRIVIAL_KEYWORDS = new Set(['none', 'inherit', 'initial', 'unset', 'revert', 'revert-layer']);

export interface ScannedAttribute {
  raw: string;
  literal: string | null;
  kind: 'boolean' | 'string' | 'expr';
}

export interface ScannedTag {
  tagName: string;
  isClosing: boolean;
  selfClosing: boolean;
  startOffset: number;
  endOffset: number;
  attrs: Map<string, ScannedAttribute>;
  hasSpread: boolean;
}

export type CssColorClassification =
  | { kind: 'hex'; hex: string }
  | { kind: 'undeterminable'; reason: string }
  | { kind: 'ignore' };

export function lineAtOffset(content: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i++) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function maskMarkupCommentsPreservingLines(content: string, isJsx: boolean): string {
  let masked = content.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\r\n]/g, ' '));
  if (isJsx) {
    masked = masked.replace(/\{\/\*[\s\S]*?\*\/\}/g, match => match.replace(/[^\r\n]/g, ' '));
  }
  return masked;
}

export function stripCssCommentsPreservingLines(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\r\n]/g, ' '));
}

export function isSimpleHexColor(raw: string): boolean {
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim());
}

export function extractSimpleExprString(exprInner: string): string | null {
  const trimmed = exprInner.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0]!;
    const last = trimmed[trimmed.length - 1]!;
    if ((first === '\'' || first === '"') && last === first) {
      const inner = trimmed.slice(1, -1);
      if (!inner.includes(first)) return inner;
    }
    if (first === '`' && last === '`' && !trimmed.includes('${')) {
      return trimmed.slice(1, -1);
    }
  }
  return null;
}

export function parseTagAttributes(attrsSlice: string): { attrs: Map<string, ScannedAttribute>; hasSpread: boolean } {
  const attrs = new Map<string, ScannedAttribute>();
  let hasSpread = false;
  let i = 0;
  const len = attrsSlice.length;

  while (i < len) {
    while (i < len && /\s/.test(attrsSlice[i]!)) i += 1;
    if (i >= len) break;

    if (attrsSlice[i] === '{') {
      const start = i;
      let depth = 0;
      let quote: string | null = null;
      while (i < len) {
        const ch = attrsSlice[i]!;
        if (quote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else {
          if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
          else if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
        }
        i += 1;
      }
      const inner = attrsSlice.slice(start + 1, Math.max(start + 1, i - 1)).trim();
      if (inner.startsWith('...')) hasSpread = true;
      continue;
    }

    const nameMatch = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*/.exec(attrsSlice.slice(i));
    if (!nameMatch) {
      i += 1;
      continue;
    }
    const name = nameMatch[0].toLowerCase();
    i += nameMatch[0].length;
    while (i < len && /\s/.test(attrsSlice[i]!)) i += 1;

    if (attrsSlice[i] !== '=') {
      attrs.set(name, { raw: '', literal: '', kind: 'boolean' });
      continue;
    }

    i += 1; // skip '='
    while (i < len && /\s/.test(attrsSlice[i]!)) i += 1;
    if (i >= len) {
      attrs.set(name, { raw: '', literal: null, kind: 'boolean' });
      break;
    }

    const valCh = attrsSlice[i]!;
    if (valCh === '\'' || valCh === '"') {
      const quote = valCh;
      const start = i + 1;
      i += 1;
      while (i < len) {
        const ch = attrsSlice[i]!;
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) break;
        i += 1;
      }
      const literal = attrsSlice.slice(start, i);
      if (i < len && attrsSlice[i] === quote) i += 1;
      attrs.set(name, { raw: literal, literal, kind: 'string' });
    } else if (valCh === '{') {
      const start = i + 1;
      let depth = 0;
      let quote: string | null = null;
      while (i < len) {
        const ch = attrsSlice[i]!;
        if (quote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else {
          if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
          else if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
        }
        i += 1;
      }
      const rawInner = attrsSlice.slice(start, Math.max(start, i - 1));
      attrs.set(name, {
        raw: rawInner,
        literal: extractSimpleExprString(rawInner),
        kind: 'expr',
      });
    } else {
      const start = i;
      while (i < len && !/\s/.test(attrsSlice[i]!)) i += 1;
      const bare = attrsSlice.slice(start, i);
      attrs.set(name, { raw: bare, literal: bare, kind: 'string' });
    }
  }

  return { attrs, hasSpread };
}

export function scanMarkupTags(masked: string): ScannedTag[] {
  const tags: ScannedTag[] = [];
  const len = masked.length;
  let i = 0;

  while (i < len) {
    if (masked[i] !== '<') {
      i += 1;
      continue;
    }

    if (masked[i + 1] === '/') {
      const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/.exec(masked.slice(i, i + 128));
      if (closeMatch) {
        tags.push({
          tagName: closeMatch[1]!.toLowerCase(),
          isClosing: true,
          selfClosing: false,
          startOffset: i,
          endOffset: i + closeMatch[0].length,
          attrs: new Map(),
          hasSpread: false,
        });
        i += closeMatch[0].length;
        continue;
      }
      i += 1;
      continue;
    }

    const prev = i > 0 ? masked[i - 1]! : ' ';
    if (/[a-zA-Z0-9_$]/.test(prev)) {
      i += 1;
      continue;
    }

    const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/.exec(masked.slice(i, i + 128));
    if (!openMatch) {
      i += 1;
      continue;
    }

    const tagName = openMatch[1]!.toLowerCase();
    const attrStart = i + openMatch[0].length;
    let j = attrStart;
    let braceDepth = 0;
    let quote: string | null = null;
    let foundClose = false;

    while (j < len) {
      const ch = masked[j]!;
      if (quote) {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else {
        if (ch === '\'' || ch === '"' || ch === '`') {
          quote = ch;
        } else if (ch === '{') {
          braceDepth += 1;
        } else if (ch === '}' && braceDepth > 0) {
          braceDepth -= 1;
        } else if (ch === '>' && braceDepth === 0) {
          foundClose = true;
          break;
        }
      }
      j += 1;
    }

    if (!foundClose) {
      i += 1;
      continue;
    }

    let attrEnd = j;
    while (attrEnd > attrStart && /\s/.test(masked[attrEnd - 1]!)) attrEnd -= 1;
    const selfClosing = attrEnd > attrStart && masked[attrEnd - 1] === '/';
    const attrsSlice = masked.slice(attrStart, selfClosing ? attrEnd - 1 : attrEnd);
    const { attrs, hasSpread } = parseTagAttributes(attrsSlice);

    tags.push({
      tagName,
      isClosing: false,
      selfClosing,
      startOffset: i,
      endOffset: j + 1,
      attrs,
      hasSpread,
    });
    i = j + 1;
  }

  return tags;
}

export function classifyCssColorValue(rawValue: string): CssColorClassification {
  const withoutImportant = rawValue.replace(/!important\b/gi, '').trim();
  if (!withoutImportant) return { kind: 'ignore' };
  const lower = withoutImportant.toLowerCase();
  if (CSS_TRIVIAL_KEYWORDS.has(lower)) return { kind: 'ignore' };
  if (UNRESOLVABLE_CSS_COLOR_PATTERN.test(withoutImportant)) {
    return { kind: 'undeterminable', reason: withoutImportant };
  }
  if (isSimpleHexColor(withoutImportant)) {
    return { kind: 'hex', hex: withoutImportant };
  }
  return { kind: 'undeterminable', reason: withoutImportant };
}

export function splitTopLevelCssStatements(text: string): Array<{ prop: string; value: string }> {
  const declarations: Array<{ prop: string; value: string }> = [];
  let start = 0;
  let parenDepth = 0;
  let quote: string | null = null;

  const pushSlice = (rawSlice: string): void => {
    const trimmed = rawSlice.trim();
    if (!trimmed) return;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) return;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (prop) declarations.push({ prop, value });
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === ';' && parenDepth === 0) {
      pushSlice(text.slice(start, i));
      start = i + 1;
    }
  }
  if (start < text.length) pushSlice(text.slice(start));
  return declarations;
}

export function splitTopLevelCommaEntries(text: string): string[] {
  const items: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if ((ch === ')' || ch === '}' || ch === ']') && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      items.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (start < text.length) items.push(text.slice(start));
  return items;
}

export async function executeVisualA11yAudit(deps: {
  input: RunVisualA11yAuditInput;
  resolveProjectRoot: (projectIdInput: unknown, rawInput?: unknown) => Promise<{ projectId: string; projectRoot: string }>;
  loadState: () => PersistedVisualStudioState;
  refreshAllStaleFlags: (state: PersistedVisualStudioState, projectIdFilter?: string) => Promise<void>;
  saveState: (state: PersistedVisualStudioState, projectIdFilter?: string) => void;
  nowIso: () => string;
}): Promise<VisualA11yAuditReport> {
  const { input } = deps;
  const { projectId, projectRoot } = await deps.resolveProjectRoot(input.projectId, input);

  if (input.colorPairs !== undefined) {
    if (!Array.isArray(input.colorPairs) || input.colorPairs.length > MAX_COLOR_PAIRS_PER_AUDIT) {
      throw new VisualStudioError(
        'invalid-input',
        `colorPairs debe ser un arreglo con como máximo ${MAX_COLOR_PAIRS_PER_AUDIT} pares.`,
      );
    }
    for (let i = 0; i < input.colorPairs.length; i++) {
      const rawPair = input.colorPairs[i] as unknown;
      if (!isPlainObject(rawPair)) {
        throw new VisualStudioError('invalid-input', `colorPairs[${i}] debe ser un objeto válido.`);
      }
      if (!isNonEmptyString(rawPair.foreground) || !isNonEmptyString(rawPair.background)) {
        throw new VisualStudioError(
          'invalid-input',
          `colorPairs[${i}] requiere foreground y background como cadenas no vacías.`,
        );
      }
      if (rawPair.label !== undefined && typeof rawPair.label !== 'string') {
        throw new VisualStudioError('invalid-input', `colorPairs[${i}].label debe ser una cadena de texto.`);
      }
    }
  }

  const state = deps.loadState();

  const targetFiles: Array<{ absPath: string; relPath: string }> = [];
  let auditWalkTruncated = false;
  if (input.relativePaths !== undefined) {
    if (!Array.isArray(input.relativePaths) || input.relativePaths.length > visualStudioLimits.maxAuditFiles) {
      throw new VisualStudioError(
        'invalid-input',
        `relativePaths debe contener como máximo ${visualStudioLimits.maxAuditFiles} rutas.`,
      );
    }
    for (const rawRel of input.relativePaths) {
      targetFiles.push(resolveSafeProjectFile(projectRoot, rawRel, AUDIT_EXT_SET));
    }
  } else {
    const walkedAudit = walkProjectFiles(projectRoot, AUDIT_EXT_SET, visualStudioLimits.maxAuditFiles);
    auditWalkTruncated = walkedAudit.truncated;
    for (const absPath of walkedAudit.files) {
      targetFiles.push({ absPath, relPath: toPosixRelative(projectRoot, absPath) });
    }
  }

  const findings: VisualAuditFinding[] = [];
  const contrastResults: WcagContrastResult[] = [];
  let passedChecks = 0;
  let filesAnalyzed = 0;

  const pushFinding = (
    file: string,
    line: number,
    ruleId: VisualAuditFinding['ruleId'],
    severity: VisualAuditFinding['severity'],
    message: string,
  ): void => {
    findings.push({
      id: `vfind-${findings.length + 1}-${randomUUID().slice(0, 6)}`,
      file,
      line,
      ruleId,
      severity,
      message,
    });
  };

  if (auditWalkTruncated) {
    pushFinding(
      '.',
      1,
      'audit-limit-reached',
      'undeterminable',
      `La auditoría alcanzó el límite máximo de ${visualStudioLimits.maxAuditFiles} archivos; quedaron archivos sin analizar.`,
    );
  }

  const evaluateCssDeclarations = (
    declarations: Array<{ prop: string; value: string }>,
    file: string,
    line: number,
  ): void => {
    let lastFg: CssColorClassification | null = null;
    let lastBg: CssColorClassification | null = null;
    let undeterminableReason: string | null = null;

    for (const { prop, value } of declarations) {
      if (prop === 'color') {
        const cls = classifyCssColorValue(value);
        if (cls.kind === 'undeterminable') undeterminableReason = cls.reason;
        lastFg = cls;
      } else if (prop === 'background' || prop === 'background-color') {
        const cls = classifyCssColorValue(value);
        if (cls.kind === 'undeterminable') undeterminableReason = cls.reason;
        lastBg = cls;
      } else if (prop === 'background-image') {
        const trimmed = value.replace(/!important\b/gi, '').trim().toLowerCase();
        if (trimmed && !CSS_TRIVIAL_KEYWORDS.has(trimmed)) {
          undeterminableReason = value;
        }
      }
    }

    if (undeterminableReason !== null) {
      pushFinding(
        file,
        line,
        'wcag-contrast-undeterminable',
        'undeterminable',
        `Contraste no determinable estáticamente por valor CSS "${undeterminableReason.slice(0, 120)}".`,
      );
      return;
    }

    if (lastFg?.kind === 'hex' && lastBg?.kind === 'hex') {
      const contrast = computeWcagContrastRatio(lastFg.hex, lastBg.hex);
      contrastResults.push(contrast);
      if (!contrast.aaNormal) {
        pushFinding(
          file,
          line,
          'wcag-contrast-fail',
          'error',
          `Contraste insuficiente (${contrast.ratio}:1, ${contrast.foreground} sobre ${contrast.background}; mínimo WCAG AA normal 4.5:1).`,
        );
      } else {
        passedChecks += 1;
      }
    }
  };

  const evaluateInlineStyleAttr = (attr: ScannedAttribute, file: string, line: number): void => {
    if (attr.kind === 'string') {
      evaluateCssDeclarations(splitTopLevelCssStatements(attr.literal ?? ''), file, line);
      return;
    }
    if (attr.kind === 'expr') {
      if (attr.literal !== null) {
        evaluateCssDeclarations(splitTopLevelCssStatements(attr.literal), file, line);
        return;
      }
      const innerObj = attr.raw.trim();
      if (innerObj.startsWith('{') && innerObj.endsWith('}')) {
        const declarations: Array<{ prop: string; value: string }> = [];
        let hasDynamicColorProp = false;
        for (const entry of splitTopLevelCommaEntries(innerObj.slice(1, -1))) {
          const trimmedEntry = entry.trim();
          if (!trimmedEntry) continue;
          if (trimmedEntry.startsWith('...')) {
            hasDynamicColorProp = true;
            continue;
          }
          const colon = trimmedEntry.indexOf(':');
          if (colon <= 0) continue;
          const rawKey = trimmedEntry.slice(0, colon).trim().replace(/^['"]|['"]$/g, '');
          const normalizedProp =
            rawKey === 'backgroundColor'
              ? 'background-color'
              : rawKey === 'backgroundImage'
                ? 'background-image'
                : rawKey.toLowerCase();
          if (
            normalizedProp !== 'color' &&
            normalizedProp !== 'background' &&
            normalizedProp !== 'background-color' &&
            normalizedProp !== 'background-image'
          ) {
            continue;
          }
          const rawVal = trimmedEntry.slice(colon + 1).trim();
          const lit = extractSimpleExprString(rawVal);
          if (lit !== null) {
            declarations.push({ prop: normalizedProp, value: lit });
          } else {
            hasDynamicColorProp = true;
          }
        }
        if (hasDynamicColorProp) {
          pushFinding(
            file,
            line,
            'wcag-contrast-undeterminable',
            'undeterminable',
            'Contraste no determinable estáticamente por estilo JSX con expresión dinámica o spread.',
          );
          return;
        }
        if (declarations.length > 0) {
          evaluateCssDeclarations(declarations, file, line);
        }
        return;
      }
      pushFinding(
        file,
        line,
        'wcag-contrast-undeterminable',
        'undeterminable',
        'Contraste no determinable estáticamente por objeto de estilo JSX dinámico.',
      );
    }
  };

  const hasAccessibleAttr = (tag: ScannedTag, name: string): boolean => {
    const attr = tag.attrs.get(name.toLowerCase());
    if (!attr || attr.kind === 'boolean') return false;
    return attr.literal === null || attr.literal.trim().length > 0;
  };

  const getAttrLiteral = (tag: ScannedTag, ...names: string[]): string | null => {
    for (const name of names) {
      const attr = tag.attrs.get(name.toLowerCase());
      if (attr?.literal !== undefined && attr.literal !== null) {
        const trimmed = attr.literal.trim();
        if (trimmed) return trimmed;
      }
    }
    return null;
  };

  for (const { absPath, relPath } of targetFiles) {
    let stat;
    try {
      stat = lstatSync(absPath);
    } catch {
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `No se pudo inspeccionar el archivo objetivo "${relPath}".`,
      );
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `El objetivo "${relPath}" no es un archivo regular legible.`,
      );
      continue;
    }
    if (stat.size > visualStudioLimits.maxAuditFileBytes) {
      pushFinding(
        relPath,
        1,
        'file-too-large',
        'undeterminable',
        `Archivo omitido por superar ${Math.round(visualStudioLimits.maxAuditFileBytes / 1024)} KB.`,
      );
      continue;
    }

    let rawBuffer: Buffer;
    try {
      rawBuffer = readFileSync(absPath);
    } catch {
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `Error de lectura al auditar "${relPath}".`,
      );
      continue;
    }
    if (rawBuffer.includes(0)) {
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `Archivo binario no auditable como texto: "${relPath}".`,
      );
      continue;
    }

    const rawContent = rawBuffer.toString('utf8');
    filesAnalyzed += 1;

    const ext = extname(absPath).toLowerCase();
    const isMarkup = ext === '.html' || ext === '.htm' || ext === '.tsx' || ext === '.jsx';
    const isHtmlDoc = ext === '.html' || ext === '.htm';
    const isJsx = ext === '.tsx' || ext === '.jsx';
    const isCss = ext === '.css';

    if (isMarkup) {
      const masked = maskMarkupCommentsPreservingLines(rawContent, isJsx);
      const tags = scanMarkupTags(masked);

      const openStacks = new Map<string, number[]>();
      const matchingCloseByOpenIdx = new Map<number, ScannedTag>();
      for (let idx = 0; idx < tags.length; idx++) {
        const tag = tags[idx]!;
        if (!tag.isClosing && !tag.selfClosing) {
          const stack = openStacks.get(tag.tagName) ?? [];
          stack.push(idx);
          openStacks.set(tag.tagName, stack);
        } else if (tag.isClosing) {
          const stack = openStacks.get(tag.tagName);
          const openIdx = stack?.pop();
          if (openIdx !== undefined) {
            matchingCloseByOpenIdx.set(openIdx, tag);
          }
        }
      }

      const labelForIds = new Set<string>();
      const labelSpans: Array<[number, number]> = [];
      for (let idx = 0; idx < tags.length; idx++) {
        const tag = tags[idx]!;
        if (tag.isClosing || tag.tagName !== 'label') continue;
        const forAttr = getAttrLiteral(tag, 'for', 'htmlfor');
        if (forAttr) labelForIds.add(forAttr);
        const closeLbl = matchingCloseByOpenIdx.get(idx);
        if (closeLbl) {
          labelSpans.push([tag.startOffset, closeLbl.endOffset]);
        }
      }

      let prevHeading = 0;
      for (let idx = 0; idx < tags.length; idx++) {
        const tag = tags[idx]!;
        if (tag.isClosing) continue;
        const line = lineAtOffset(masked, tag.startOffset);

        const styleAttr = tag.attrs.get('style');
        if (styleAttr) {
          evaluateInlineStyleAttr(styleAttr, relPath, line);
        }

        if (isHtmlDoc && tag.tagName === 'html') {
          if (!hasAccessibleAttr(tag, 'lang')) {
            if (tag.hasSpread) {
              pushFinding(
                relPath,
                line,
                'missing-lang-attr',
                'undeterminable',
                'Props dinámicas {...spread} en <html>; no se puede confirmar atributo lang estáticamente.',
              );
            } else {
              pushFinding(
                relPath,
                line,
                'missing-lang-attr',
                'error',
                'La etiqueta <html> debe declarar el atributo lang (WCAG 3.1.1).',
              );
            }
          } else {
            passedChecks += 1;
          }
        } else if (tag.tagName === 'img') {
          if (!tag.attrs.has('alt')) {
            if (tag.hasSpread) {
              pushFinding(
                relPath,
                line,
                'img-missing-alt',
                'undeterminable',
                'Props dinámicas {...spread} en <img>; no se puede confirmar atributo alt estáticamente.',
              );
            } else {
              pushFinding(
                relPath,
                line,
                'img-missing-alt',
                'error',
                'Elemento <img> sin atributo alt (WCAG 1.1.1).',
              );
            }
          } else {
            passedChecks += 1;
          }
        } else if (tag.tagName === 'button') {
          const hasAria =
            hasAccessibleAttr(tag, 'aria-label') ||
            hasAccessibleAttr(tag, 'aria-labelledby') ||
            hasAccessibleAttr(tag, 'title');
          const closeBtn = !tag.selfClosing ? matchingCloseByOpenIdx.get(idx) : undefined;
          const innerText = closeBtn
            ? masked.slice(tag.endOffset, closeBtn.startOffset).replace(/<[^>]*>/g, '').trim()
            : '';
          if (!hasAria && innerText.length === 0) {
            if (tag.hasSpread) {
              pushFinding(
                relPath,
                line,
                'button-empty-label',
                'undeterminable',
                'Props dinámicas {...spread} en <button>; no se puede determinar etiqueta accesible estáticamente.',
              );
            } else {
              pushFinding(
                relPath,
                line,
                'button-empty-label',
                'error',
                'Botón <button> sin texto visible ni aria-label / aria-labelledby.',
              );
            }
          } else {
            passedChecks += 1;
          }
        } else if (tag.tagName === 'input') {
          const inputType = (getAttrLiteral(tag, 'type') ?? 'text').toLowerCase();
          if (['hidden', 'submit', 'button', 'reset', 'image'].includes(inputType)) continue;
          const inputId = getAttrLiteral(tag, 'id');
          const hasAria =
            hasAccessibleAttr(tag, 'aria-label') ||
            hasAccessibleAttr(tag, 'aria-labelledby') ||
            hasAccessibleAttr(tag, 'title');
          const wrappedInLabel = labelSpans.some(([s, e]) => tag.startOffset >= s && tag.startOffset <= e);
          const linkedLabel = Boolean(inputId && labelForIds.has(inputId));
          if (!hasAria && !wrappedInLabel && !linkedLabel) {
            if (tag.hasSpread) {
              pushFinding(
                relPath,
                line,
                'input-missing-label',
                'undeterminable',
                'Props dinámicas {...spread} en <input>; no se puede determinar etiqueta asociada estáticamente.',
              );
            } else {
              pushFinding(
                relPath,
                line,
                'input-missing-label',
                'error',
                'Campo <input> sin <label> asociado ni aria-label / aria-labelledby.',
              );
            }
          } else {
            passedChecks += 1;
          }
        } else {
          const headingMatch = /^h([1-6])$/.exec(tag.tagName);
          if (headingMatch) {
            const level = Number.parseInt(headingMatch[1]!, 10);
            if (prevHeading > 0 && level > prevHeading + 1) {
              pushFinding(
                relPath,
                line,
                'heading-order-skip',
                'warning',
                `Salto de jerarquía de encabezados <h${prevHeading}> a <h${level}>.`,
              );
            } else {
              passedChecks += 1;
            }
            prevHeading = level;
          }
        }
      }
    }

    if (isCss || isMarkup) {
      const styleChunks: Array<{ text: string; baseOffset: number }> = [];
      if (isCss) {
        styleChunks.push({ text: rawContent, baseOffset: 0 });
      } else {
        for (const st of rawContent.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
          styleChunks.push({ text: st[1] ?? '', baseOffset: st.index ?? 0 });
        }
      }

      for (const chunk of styleChunks) {
        const cssMasked = stripCssCommentsPreservingLines(chunk.text);
        const motionMatch = /\b(?:animation|animation-name|transition)\s*:/i.exec(cssMasked);
        if (motionMatch) {
          if (!/prefers-reduced-motion/i.test(cssMasked)) {
            pushFinding(
              relPath,
              lineAtOffset(rawContent, chunk.baseOffset + motionMatch.index),
              'missing-reduced-motion',
              'warning',
              'Animaciones o transiciones CSS sin regla @media (prefers-reduced-motion).',
            );
          } else {
            passedChecks += 1;
          }
        }

        for (const blockMatch of cssMasked.matchAll(/\{([^{}]*)\}/g)) {
          const blockLine = lineAtOffset(rawContent, chunk.baseOffset + (blockMatch.index ?? 0));
          evaluateCssDeclarations(splitTopLevelCssStatements(blockMatch[1] ?? ''), relPath, blockLine);
        }
      }
    }
  }

  // Evaluación de colorPairs explícitos
  const colorPairs = input.colorPairs ?? [];
  for (let i = 0; i < colorPairs.length; i++) {
    const pair = colorPairs[i]!;
    const label = pair.label?.trim() || `par #${i + 1}`;
    if (!isSimpleHexColor(pair.foreground) || !isSimpleHexColor(pair.background)) {
      pushFinding(
        `color-pair:${label}`,
        1,
        'wcag-contrast-undeterminable',
        'undeterminable',
        `Par de color "${label}" (${pair.foreground} sobre ${pair.background}) no es hexadecimal opaco y no puede verificarse estáticamente.`,
      );
      continue;
    }
    const contrast = computeWcagContrastRatio(pair.foreground, pair.background);
    contrastResults.push(contrast);
    if (!contrast.aaNormal) {
      pushFinding(
        `color-pair:${label}`,
        1,
        'wcag-contrast-fail',
        'error',
        `Contraste insuficiente en "${label}": ${contrast.ratio}:1 (${contrast.foreground} sobre ${contrast.background}; mínimo WCAG AA normal 4.5:1).`,
      );
    } else {
      passedChecks += 1;
    }
  }

  // Evaluación de peso y dimensiones de imágenes del proyecto (en disco y registradas)
  const projectAssets = state.assets.filter(a => a.projectId === projectId);
  const checkedImageKeys = new Set<string>();
  let imagesChecked = 0;

  const diskImageWalk = walkProjectFiles(projectRoot, IMAGE_EXT_SET, visualStudioLimits.maxScanImagesDefault);
  if (diskImageWalk.truncated) {
    pushFinding(
      '.',
      1,
      'audit-limit-reached',
      'undeterminable',
      `La inspección de imágenes alcanzó el límite de ${visualStudioLimits.maxScanImagesDefault} archivos; quedaron imágenes sin revisar.`,
    );
  }

  const inspectAuditedImageFile = (absPath: string, relPath: string): void => {
    let stat;
    try {
      stat = lstatSync(absPath);
    } catch {
      imagesChecked += 1;
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `No se pudo inspeccionar la imagen "${relPath}" en disco.`,
      );
      return;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      imagesChecked += 1;
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `La imagen "${relPath}" no es un archivo regular seguro.`,
      );
      return;
    }
    if (stat.size > visualStudioLimits.maxImageBytes) {
      imagesChecked += 1;
      pushFinding(
        relPath,
        1,
        'image-oversize-weight',
        'warning',
        `Imagen pesada o sobredimensionada (${Math.round(stat.size / 1024)} KB, supera el límite máximo).`,
      );
      return;
    }
    try {
      const inspected = inspectImageBuffer(readFileSync(absPath), absPath);
      imagesChecked += 1;
      if (
        stat.size > visualStudioLimits.maxOversizeImageBytes ||
        inspected.width > visualStudioLimits.maxOversizeDimensionPx ||
        inspected.height > visualStudioLimits.maxOversizeDimensionPx
      ) {
        pushFinding(
          relPath,
          1,
          'image-oversize-weight',
          'warning',
          `Imagen pesada o sobredimensionada (${inspected.width}x${inspected.height}px, ${Math.round(stat.size / 1024)} KB).`,
        );
      } else {
        passedChecks += 1;
      }
    } catch {
      imagesChecked += 1;
      pushFinding(
        relPath,
        1,
        'audit-target-unreadable',
        'undeterminable',
        `No se pudieron decodificar dimensiones ni formato de "${relPath}".`,
      );
    }
  };

  for (const absPath of diskImageWalk.files) {
    const relPath = toPosixRelative(projectRoot, absPath);
    checkedImageKeys.add(normalizeLookupKey(relPath));
    inspectAuditedImageFile(absPath, relPath);
  }

  for (const asset of projectAssets) {
    if (checkedImageKeys.has(normalizeLookupKey(asset.relativePath))) continue;
    try {
      const { absPath, relPath } = resolveSafeProjectFile(projectRoot, asset.relativePath, IMAGE_EXT_SET);
      inspectAuditedImageFile(absPath, relPath);
    } catch {
      imagesChecked += 1;
      pushFinding(
        asset.relativePath,
        1,
        'asset-missing',
        'undeterminable',
        `Activo visual registrado no encontrado o inaccesible en disco: "${asset.relativePath}".`,
      );
    }
  }

  const counts = {
    errors: findings.filter(f => f.severity === 'error').length,
    warnings: findings.filter(f => f.severity === 'warning').length,
    info: findings.filter(f => f.severity === 'info').length,
    undeterminable: findings.filter(f => f.severity === 'undeterminable').length,
    passedChecks,
  };

  let status: VisualA11yAuditReport['status'];
  if (counts.errors > 0 || counts.warnings > 0) {
    status = 'needs-fixes';
  } else if (
    filesAnalyzed === 0 &&
    imagesChecked === 0 &&
    colorPairs.length === 0 &&
    findings.length === 0
  ) {
    status = 'no-targets';
  } else if (counts.undeterminable > 0 || (contrastResults.length === 0 && passedChecks === 0)) {
    status = 'undeterminable';
  } else {
    status = 'pass';
  }

  const report: VisualA11yAuditReport = {
    id: `vaudit-${Date.now()}-${randomUUID().slice(0, 6)}`,
    projectId,
    auditedAt: deps.nowIso(),
    filesAnalyzed,
    imagesChecked,
    colorPairsChecked: colorPairs.length,
    status,
    counts,
    findings,
    contrastResults,
    summary: `Auditoría visual/a11y (${status}): ${filesAnalyzed} archivo(s), ${imagesChecked} imagen(es), ${counts.errors} error(es), ${counts.warnings} advertencia(s), ${counts.undeterminable} indeterminable(s), ${counts.passedChecks} comprobación(es) aprobada(s).`,
  };

  await deps.refreshAllStaleFlags(state, projectId);
  state.audits.push(report);
  deps.saveState(state, projectId);
  return structuredClone(report);
}
