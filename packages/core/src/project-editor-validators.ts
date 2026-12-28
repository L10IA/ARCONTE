import {
  projectEditorFormats,
  type ProjectEditorFormat,
  type ProjectEditorValidationIssue,
  type ProjectEditorValidationResult,
} from '../../contracts/src/project-editor.ts';

const EXTENSION_TO_FORMAT: Record<string, ProjectEditorFormat> = {
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.log': 'text',
  '.ini': 'text',
  '.conf': 'text',
  '.cfg': 'text',
  '.csv': 'text',
  '.tsv': 'text',
  '.env': 'text',
  '.ts': 'text',
  '.tsx': 'text',
  '.js': 'text',
  '.mjs': 'text',
  '.cjs': 'text',
  '.css': 'text',
  '.html': 'text',
  '.xml': 'text',
  '.toml': 'text',
};

const FORMAT_SET = new Set<string>(projectEditorFormats);

/**
 * Infers an editor format from file extension or validates an explicit format override.
 */
export function resolveEditorFormat(relativePath: string, explicitFormat?: ProjectEditorFormat): ProjectEditorFormat {
  if (explicitFormat !== undefined) {
    if (!FORMAT_SET.has(explicitFormat)) {
      throw new Error(`Formato de editor no admitido: ${String(explicitFormat)}`);
    }
    return explicitFormat;
  }
  const lower = relativePath.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx >= 0) {
    const ext = lower.slice(dotIdx);
    const matched = EXTENSION_TO_FORMAT[ext];
    if (matched) return matched;
  }
  return 'text';
}

function findNulIssues(content: string): ProjectEditorValidationIssue[] {
  const issues: ProjectEditorValidationIssue[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const col = lines[i]!.indexOf('\0');
    if (col >= 0) {
      issues.push({
        line: i + 1,
        column: col + 1,
        message: 'El contenido contiene bytes NUL (\\0) no permitidos en texto.',
        severity: 'error',
      });
    }
  }
  return issues;
}

function validateJsonContent(content: string): ProjectEditorValidationIssue[] {
  const issues = findNulIssues(content);
  if (issues.length > 0) return issues;
  try {
    JSON.parse(content);
    return [];
  } catch (error) {
    const message = error instanceof Error ? error.message : 'JSON inválido.';
    let line = 1;
    let column: number | undefined;
    const posMatch = /position\s+(\d+)/i.exec(message);
    const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
    if (lineColMatch) {
      line = Math.max(1, Number(lineColMatch[1]));
      column = Math.max(1, Number(lineColMatch[2]));
    } else if (posMatch) {
      const offset = Math.min(content.length, Math.max(0, Number(posMatch[1])));
      const prefix = content.slice(0, offset);
      const split = prefix.split(/\r?\n/);
      line = split.length;
      column = (split[split.length - 1]?.length ?? 0) + 1;
    }
    return [{ line, ...(column !== undefined ? { column } : {}), message, severity: 'error' }];
  }
}

/**
 * Strips a trailing `# comment` only when `#` appears outside quotes and is
 * preceded by whitespace (or at column 0). Quotes only start at YAML scalar boundaries.
 */
function stripYamlCommentOutsideQuotes(line: string, initialQuote: '"' | "'" | null): string {
  let quote = initialQuote;
  let escaped = false;
  let atScalarStart = quote === null;
  let inPlainScalar = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        quote = null;
        atScalarStart = false;
        inPlainScalar = false;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (line[i + 1] === "'") i++;
        else {
          quote = null;
          atScalarStart = false;
          inPlainScalar = false;
        }
      }
      continue;
    }

    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i);
    }
    if ((ch === '"' || ch === "'") && atScalarStart && !inPlainScalar) {
      quote = ch;
      atScalarStart = false;
      continue;
    }
    if (/\s/.test(ch)) {
      continue;
    }
    if (ch === '[' || ch === '{' || ch === ',') {
      atScalarStart = true;
      inPlainScalar = false;
    } else if (ch === ':' && (line[i + 1] === undefined || /\s/.test(line[i + 1]!))) {
      atScalarStart = true;
      inPlainScalar = false;
    } else if (ch === '-' && atScalarStart && (line[i + 1] === undefined || /\s/.test(line[i + 1]!))) {
      atScalarStart = true;
      inPlainScalar = false;
    } else {
      atScalarStart = false;
      inPlainScalar = true;
    }
  }
  return line;
}

interface FlowFrame {
  ch: '[' | '{';
  line: number;
  expectItem: boolean;
  hasItems: boolean;
  sawColonInCurrentEntry: boolean;
  currentEntryHasValue: boolean;
}

function analyzeYamlQuotesAndFlow(
  text: string,
  lineNumber: number,
  state: { quote: '"' | "'" | null; quoteLine: number },
  flowStack: FlowFrame[],
  issues: ProjectEditorValidationIssue[],
): void {
  let escaped = false;
  let atScalarStart = state.quote === null;
  let inPlainScalar = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (state.quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        state.quote = null;
        atScalarStart = false;
        inPlainScalar = false;
        const top = flowStack[flowStack.length - 1];
        if (top) {
          top.expectItem = false;
          top.hasItems = true;
          top.currentEntryHasValue = true;
        }
      }
      continue;
    }
    if (state.quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else {
          state.quote = null;
          atScalarStart = false;
          inPlainScalar = false;
          const top = flowStack[flowStack.length - 1];
          if (top) {
            top.expectItem = false;
            top.hasItems = true;
            top.currentEntryHasValue = true;
          }
        }
      }
      continue;
    }

    if ((ch === '"' || ch === "'") && atScalarStart && !inPlainScalar) {
      state.quote = ch;
      state.quoteLine = lineNumber;
      atScalarStart = false;
      continue;
    }
    if (ch === '[' || ch === '{') {
      const parent = flowStack[flowStack.length - 1];
      if (parent) {
        parent.expectItem = false;
        parent.hasItems = true;
        parent.currentEntryHasValue = true;
      }
      flowStack.push({
        ch,
        line: lineNumber,
        expectItem: false,
        hasItems: false,
        sawColonInCurrentEntry: false,
        currentEntryHasValue: false,
      });
      atScalarStart = true;
      inPlainScalar = false;
      continue;
    }
    if (ch === ']' || ch === '}') {
      const expected = ch === ']' ? '[' : '{';
      const top = flowStack[flowStack.length - 1];
      if (!top || top.ch !== expected) {
        issues.push({
          line: lineNumber,
          column: i + 1,
          message: `Delimitador YAML de cierre '${ch}' sin apertura correspondiente.`,
          severity: 'error',
        });
      } else {
        flowStack.pop();
      }
      atScalarStart = false;
      inPlainScalar = false;
      continue;
    }
    if (/\s/.test(ch)) {
      continue;
    }
    if (ch === ',') {
      const top = flowStack[flowStack.length - 1];
      if (top) {
        if (!top.hasItems || top.expectItem) {
          issues.push({
            line: lineNumber,
            column: i + 1,
            message: 'Elemento vacío o coma redundante en colección en flujo YAML.',
            severity: 'error',
          });
        }
        top.expectItem = true;
        top.sawColonInCurrentEntry = false;
        top.currentEntryHasValue = false;
      }
      atScalarStart = true;
      inPlainScalar = false;
    } else if (ch === ':' && (text[i + 1] === undefined || /\s/.test(text[i + 1]!))) {
      const top = flowStack[flowStack.length - 1];
      if (top && top.ch === '{') {
        if (!top.currentEntryHasValue) {
          issues.push({
            line: lineNumber,
            column: i + 1,
            message: 'Clave vacía en mapeo en flujo YAML {...}.',
            severity: 'error',
          });
        }
        top.sawColonInCurrentEntry = true;
      }
      atScalarStart = true;
      inPlainScalar = false;
    } else if (ch === '-' && atScalarStart && (text[i + 1] === undefined || /\s/.test(text[i + 1]!))) {
      atScalarStart = true;
      inPlainScalar = false;
    } else {
      const top = flowStack[flowStack.length - 1];
      if (top) {
        top.expectItem = false;
        top.hasItems = true;
        top.currentEntryHasValue = true;
      }
      atScalarStart = false;
      inPlainScalar = true;
    }
  }
}

function extractYamlMappingEntry(trimmedContent: string): { key: string; valuePart: string } | null {
  if (!trimmedContent || trimmedContent.startsWith('- ') || trimmedContent === '-') return null;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let flowDepth = 0;
  let atKeyStart = true;

  for (let i = 0; i < trimmedContent.length; i++) {
    const ch = trimmedContent[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (trimmedContent[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && atKeyStart) {
      quote = ch;
      atKeyStart = false;
    } else if (ch === '[' || ch === '{') {
      flowDepth++;
      atKeyStart = false;
    } else if ((ch === ']' || ch === '}') && flowDepth > 0) {
      flowDepth--;
      atKeyStart = false;
    } else if (ch === ':' && flowDepth === 0) {
      const next = trimmedContent[i + 1];
      if (next === undefined || /\s/.test(next)) {
        const rawKey = trimmedContent.slice(0, i).trim();
        const valuePart = trimmedContent.slice(i + 1).trim();
        if (!rawKey) return { key: '', valuePart };
        if ((rawKey.startsWith('"') && rawKey.endsWith('"')) || (rawKey.startsWith("'") && rawKey.endsWith("'"))) {
          return { key: rawKey.slice(1, -1), valuePart };
        }
        return { key: rawKey, valuePart };
      }
      atKeyStart = false;
    } else if (!/\s/.test(ch)) {
      atKeyStart = false;
    }
  }
  return null;
}

function isBlockScalarHeader(valuePart: string): boolean {
  return /^[|>](?:[+-]\d*|\d+[+-]?)?$/.test(valuePart.trim());
}

function validateYamlContent(content: string): ProjectEditorValidationIssue[] {
  const issues = findNulIssues(content);
  if (issues.length > 0) return issues;

  const lines = content.split(/\r?\n/);
  const flowStack: FlowFrame[] = [];
  const scopeStack: Array<{ indent: number; keys: Set<string>; isSeqItem?: boolean }> = [];
  const quoteState: { quote: '"' | "'" | null; quoteLine: number } = { quote: null, quoteLine: 1 };
  let blockScalarIndent: number | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx]!;
    const leadingMatch = /^([ \t]*)/.exec(rawLine);
    const leading = leadingMatch?.[1] ?? '';

    if (leading.includes('\t')) {
      issues.push({
        line: lineNum,
        column: leading.indexOf('\t') + 1,
        message: 'YAML no admite tabuladores en la indentación.',
        severity: 'error',
      });
    }

    const indent = leading.replace(/\t/g, '  ').length;
    if (blockScalarIndent !== null) {
      if (!rawLine.trim() || indent > blockScalarIndent) {
        continue;
      }
      blockScalarIndent = null;
    }

    const wasInMultilineQuote = quoteState.quote !== null;
    const withoutComment = stripYamlCommentOutsideQuotes(rawLine, quoteState.quote);
    const trimmed = withoutComment.trim();
    if (!trimmed) continue;

    if (!wasInMultilineQuote && (trimmed === '---' || trimmed === '...')) {
      scopeStack.length = 0;
      continue;
    }

    const inFlowBefore = flowStack.length > 0;
    analyzeYamlQuotesAndFlow(withoutComment, lineNum, quoteState, flowStack, issues);
    if (wasInMultilineQuote || quoteState.quote !== null || inFlowBefore || flowStack.length > 0) {
      continue;
    }

    while (scopeStack.length > 0 && scopeStack[scopeStack.length - 1]!.indent > indent) {
      scopeStack.pop();
    }

    let candidate = trimmed;
    let effectiveIndent = indent;
    let isSequenceItem = false;

    if (trimmed === '-') {
      scopeStack.push({ indent: indent + 1, keys: new Set<string>(), isSeqItem: true });
      continue;
    }

    if (trimmed.startsWith('- ')) {
      isSequenceItem = true;
      candidate = trimmed.slice(2).trimStart();
      effectiveIndent = indent + (trimmed.length - candidate.length);
      if (isBlockScalarHeader(candidate)) {
        scopeStack.push({ indent: indent + 1, keys: new Set<string>(), isSeqItem: true });
        blockScalarIndent = indent;
        continue;
      }
      scopeStack.push({ indent: effectiveIndent, keys: new Set<string>(), isSeqItem: true });
      if (!candidate) continue;
    } else if (/^-(?!\d+(?:\.\d+)?(?:$|\s))[^\s]/.test(trimmed)) {
      issues.push({
        line: lineNum,
        column: indent + 1,
        message: 'Elemento de secuencia YAML mal formado (falta espacio tras "-").',
        severity: 'error',
      });
      continue;
    }

    const entry = extractYamlMappingEntry(candidate);
    if (entry && entry.key === '') {
      issues.push({
        line: lineNum,
        column: effectiveIndent + 1,
        message: 'Entrada YAML con clave vacía antes de ":".',
        severity: 'error',
      });
      continue;
    }

    if (entry) {
      let currentScope = scopeStack[scopeStack.length - 1];
      if (!currentScope || currentScope.indent < effectiveIndent || (currentScope.isSeqItem && !isSequenceItem && currentScope.indent !== effectiveIndent)) {
        currentScope = { indent: effectiveIndent, keys: new Set<string>() };
        scopeStack.push(currentScope);
      }
      if (currentScope.keys.has(entry.key)) {
        issues.push({
          line: lineNum,
          column: effectiveIndent + 1,
          message: `Clave YAML duplicada "${entry.key}" en el mismo nivel.`,
          severity: 'error',
        });
      } else {
        currentScope.keys.add(entry.key);
      }

      if (isBlockScalarHeader(entry.valuePart)) {
        blockScalarIndent = isSequenceItem ? indent : effectiveIndent;
      }
      continue;
    }

    if (!isSequenceItem && scopeStack.length > 0 && !scopeStack[scopeStack.length - 1]!.isSeqItem) {
      issues.push({
        line: lineNum,
        column: effectiveIndent + 1,
        message: 'Línea YAML mal formada dentro de un mapeo (falta ":" tras la clave).',
        severity: 'error',
      });
    }
  }

  if (quoteState.quote !== null) {
    issues.push({
      line: quoteState.quoteLine,
      message: `Comilla ${quoteState.quote} sin cerrar en documento YAML.`,
      severity: 'error',
    });
  }

  for (const unclosed of flowStack) {
    issues.push({
      line: unclosed.line,
      message: `Colección en flujo YAML '${unclosed.ch}' sin cerrar.`,
      severity: 'error',
    });
  }

  return issues;
}

function validateMarkdownContent(content: string): ProjectEditorValidationIssue[] {
  const issues = findNulIssues(content);
  const lines = content.split(/\r?\n/);
  let openFence: { marker: '`' | '~'; length: number; line: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (!match) continue;
    const seq = match[1]!;
    const marker = seq[0] as '`' | '~';
    if (!openFence) {
      openFence = { marker, length: seq.length, line: i + 1 };
    } else if (openFence.marker === marker && seq.length >= openFence.length && !match[2]!.trim()) {
      openFence = null;
    }
  }
  if (openFence) {
    issues.push({
      line: openFence.line,
      message: 'Bloque de código Markdown sin cerrar al final del archivo.',
      severity: 'warning',
    });
  }
  return issues;
}

/**
 * Validates editor content deterministically for text, Markdown, JSON, and YAML.
 */
export function validateEditorContent(
  format: ProjectEditorFormat,
  content: string,
): ProjectEditorValidationResult {
  if (!FORMAT_SET.has(format)) {
    throw new Error(`Formato no válido para validación: ${String(format)}`);
  }
  let issues: ProjectEditorValidationIssue[];
  switch (format) {
    case 'json':
      issues = validateJsonContent(content);
      break;
    case 'yaml':
      issues = validateYamlContent(content);
      break;
    case 'markdown':
      issues = validateMarkdownContent(content);
      break;
    case 'text':
      issues = findNulIssues(content);
      break;
  }
  return {
    valid: issues.every(issue => issue.severity !== 'error'),
    format,
    issues,
  };
}
