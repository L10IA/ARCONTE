import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createContext, Script } from 'node:vm';
import {
  ProjectEditorError,
  projectEditorFormats,
  projectEditorMaxBytes,
  projectEditorSchemaVersion,
  type ProjectEditorApi,
  type ProjectEditorDiffHunk,
  type ProjectEditorDiffLine,
  type ProjectEditorDiffResult,
  type ProjectEditorDocument,
  type ProjectEditorFormat,
  type ProjectEditorHistoryInput,
  type ProjectEditorOpenInput,
  type ProjectEditorRestoreInput,
  type ProjectEditorRestoreResult,
  type ProjectEditorSaveInput,
  type ProjectEditorSaveResult,
  type ProjectEditorSearchInput,
  type ProjectEditorSearchMatch,
  type ProjectEditorSearchResult,
  type ProjectEditorValidationResult,
  type ProjectEditorVersionEntry,
} from '../../contracts/src/project-editor.ts';
import { maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import {
  assertCanonicalProjectPath,
  assertLocalPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';
import { resolveEditorFormat, validateEditorContent } from './project-editor-validators.ts';

const STATE_FORMAT = 'arconte-project-editor' as const;
const MAX_RELATIVE_PATH_CHARS = 512;
const DEFAULT_MAX_HISTORY_PER_FILE = 50;
const MAX_SEARCH_FILES = 500;
const DEFAULT_MAX_SEARCH_RESULTS = 100;
const MAX_SEARCH_RESULTS_CAP = 200;
const MAX_QUERY_CHARS = 500;
const MAX_REGEX_CHARS = 200;
const MAX_SEARCH_BUDGET_MS = 2500;
const REGEX_LINE_TIMEOUT_MS = 25;
const MAX_DIFF_BYTES = projectEditorMaxBytes * 2;
const MAX_LCS_DIMENSION = 4000;
const MAX_LCS_CELLS = 2_000_000;
const LOCK_RETRY_MS = 20;
const LOCK_MAX_RETRIES = 150;
const MALFORMED_LOCK_TTL_MS = 1500;
const MAX_LOCK_BYTES = 4096;
const SHA256_RE = /^[a-f0-9]{64}$/;
const BLOB_REL_RE = /^[a-f0-9]{64}\.txt$/;
const SKIPPED_WALK_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', 'build', 'coverage']);
const FORBIDDEN_PATH_SEGMENTS = new Set(['.git', 'node_modules']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface StoredVersionRecord extends ProjectEditorVersionEntry {
  previousBlobRelPath: string | null;
  nextBlobRelPath: string;
}

interface PersistedEditorState {
  format: typeof STATE_FORMAT;
  version: typeof projectEditorSchemaVersion;
  updatedAt: string | null;
  entries: StoredVersionRecord[];
}

export interface ProjectEditorServiceOptions {
  resolveProjectRoot?: (projectId: string) => string | null;
  now?: () => Date;
  maxHistoryPerFile?: number;
  persistState?: (statePath: string, state: unknown) => void;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

/** Fin de línea dominante del texto: CRLF solo si supera a los LF sueltos. */
function dominantEol(text: string): '\r\n' | '\n' {
  let crlfCount = 0;
  let lfCount = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (i > 0 && text.charCodeAt(i - 1) === 13) crlfCount++;
    else lfCount++;
  }
  return crlfCount > lfCount ? '\r\n' : '\n';
}

function normalizePosix(relPath: string): string {
  return relPath.replace(/\\/g, '/');
}

function pathIdentityKey(projectId: string, relPath: string): string {
  const norm = normalizePosix(relPath);
  return `${projectId}::${process.platform === 'win32' ? norm.toLowerCase() : norm}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function noForbiddenKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(noForbiddenKeys);
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(([k, v]) => !FORBIDDEN_KEYS.has(k) && noForbiddenKeys(v));
}

function splitDiffLines(text: string): { lines: string[]; endsWithNewline: boolean } {
  if (text === '') return { lines: [], endsWithNewline: false };
  const endsWithNewline = text.endsWith('\n');
  const lines = text.split('\n');
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

function splitSearchLines(text: string): string[] {
  if (text === '') return [];
  const endsWithNewline = text.endsWith('\n');
  const lines = text.split(/\r?\n/);
  if (endsWithNewline) lines.pop();
  return lines;
}

/**
 * O(N) monotonic pointer matching fallback for oversized diffs with repeated lines.
 */
function emitBoundedGreedyDiff(
  midA: string[],
  midB: string[],
  prefix: number,
  ops: ProjectEditorDiffLine[],
): void {
  const indexB = new Map<string, { list: number[]; ptr: number }>();
  for (let j = 0; j < midB.length; j++) {
    const key = midB[j]!;
    const bucket = indexB.get(key);
    if (bucket) bucket.list.push(j);
    else indexB.set(key, { list: [j], ptr: 0 });
  }
  let cursorA = 0;
  let cursorB = 0;
  while (cursorA < midA.length && cursorB < midB.length) {
    const bucket = indexB.get(midA[cursorA]!);
    let matchB: number | undefined;
    if (bucket) {
      while (bucket.ptr < bucket.list.length && bucket.list[bucket.ptr]! < cursorB) {
        bucket.ptr++;
      }
      if (bucket.ptr < bucket.list.length && bucket.list[bucket.ptr]! - cursorB <= 64) {
        matchB = bucket.list[bucket.ptr]!;
        bucket.ptr++;
      }
    }
    if (matchB === undefined) {
      ops.push({ type: 'remove', lineNumberBefore: prefix + cursorA + 1, lineNumberAfter: null, content: midA[cursorA]! });
      cursorA++;
      continue;
    }
    while (cursorB < matchB) {
      ops.push({ type: 'add', lineNumberBefore: null, lineNumberAfter: prefix + cursorB + 1, content: midB[cursorB]! });
      cursorB++;
    }
    ops.push({
      type: 'context',
      lineNumberBefore: prefix + cursorA + 1,
      lineNumberAfter: prefix + cursorB + 1,
      content: midA[cursorA]!,
    });
    cursorA++;
    cursorB++;
  }
  while (cursorA < midA.length) {
    ops.push({ type: 'remove', lineNumberBefore: prefix + cursorA + 1, lineNumberAfter: null, content: midA[cursorA]! });
    cursorA++;
  }
  while (cursorB < midB.length) {
    ops.push({ type: 'add', lineNumberBefore: null, lineNumberAfter: prefix + cursorB + 1, content: midB[cursorB]! });
    cursorB++;
  }
}

function buildLineDiff(before: string, after: string, relativePath = 'document'): ProjectEditorDiffResult {
  const beforeInfo = splitDiffLines(before);
  const afterInfo = splitDiffLines(after);
  const a = beforeInfo.lines;
  const b = afterInfo.lines;

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const ops: ProjectEditorDiffLine[] = [];

  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'context', lineNumberBefore: i + 1, lineNumberAfter: i + 1, content: a[i]! });
  }

  const m = midA.length;
  const n = midB.length;
  if (m > 0 && n > 0 && m <= MAX_LCS_DIMENSION && n <= MAX_LCS_DIMENSION && m * n <= MAX_LCS_CELLS) {
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j--) {
        row[j] = midA[i] === midB[j] ? 1 + nextRow[j + 1]! : Math.max(nextRow[j]!, row[j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({
          type: 'context',
          lineNumberBefore: prefix + i + 1,
          lineNumberAfter: prefix + j + 1,
          content: midA[i]!,
        });
        i++;
        j++;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({
          type: 'remove',
          lineNumberBefore: prefix + i + 1,
          lineNumberAfter: null,
          content: midA[i]!,
        });
        i++;
      } else {
        ops.push({
          type: 'add',
          lineNumberBefore: null,
          lineNumberAfter: prefix + j + 1,
          content: midB[j]!,
        });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: 'remove', lineNumberBefore: prefix + i + 1, lineNumberAfter: null, content: midA[i]! });
      i++;
    }
    while (j < n) {
      ops.push({ type: 'add', lineNumberBefore: null, lineNumberAfter: prefix + j + 1, content: midB[j]! });
      j++;
    }
  } else if (m > 0 && n > 0) {
    emitBoundedGreedyDiff(midA, midB, prefix, ops);
  } else {
    for (let i = 0; i < m; i++) {
      ops.push({ type: 'remove', lineNumberBefore: prefix + i + 1, lineNumberAfter: null, content: midA[i]! });
    }
    for (let j = 0; j < n; j++) {
      ops.push({ type: 'add', lineNumberBefore: null, lineNumberAfter: prefix + j + 1, content: midB[j]! });
    }
  }

  for (let s = 0; s < suffix; s++) {
    const idxA = a.length - suffix + s;
    const idxB = b.length - suffix + s;
    ops.push({ type: 'context', lineNumberBefore: idxA + 1, lineNumberAfter: idxB + 1, content: a[idxA]! });
  }

  const trailingNewlineChanged = before !== after && beforeInfo.endsWithNewline !== afterInfo.endsWithNewline;
  if (!beforeInfo.endsWithNewline && a.length > 0 && (trailingNewlineChanged || b.length > a.length)) {
    const ctxIdx = ops.findIndex(o => o.type === 'context' && o.lineNumberBefore === a.length);
    if (ctxIdx >= 0) {
      const target = ops[ctxIdx]!;
      ops.splice(
        ctxIdx,
        1,
        { type: 'remove', lineNumberBefore: target.lineNumberBefore, lineNumberAfter: null, content: target.content },
        { type: 'add', lineNumberBefore: null, lineNumberAfter: target.lineNumberAfter, content: target.content },
      );
    }
  }
  if (!afterInfo.endsWithNewline && b.length > 0 && (trailingNewlineChanged || a.length > b.length)) {
    const ctxAfterIdx = ops.findIndex(o => o.type === 'context' && o.lineNumberAfter === b.length);
    if (ctxAfterIdx >= 0) {
      const target = ops[ctxAfterIdx]!;
      ops.splice(
        ctxAfterIdx,
        1,
        { type: 'remove', lineNumberBefore: target.lineNumberBefore, lineNumberAfter: null, content: target.content },
        { type: 'add', lineNumberBefore: null, lineNumberAfter: target.lineNumberAfter, content: target.content },
      );
    }
  }

  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  for (const op of ops) {
    if (op.type === 'add') addedLines++;
    else if (op.type === 'remove') removedLines++;
    else unchangedLines++;
  }

  const hunks: ProjectEditorDiffHunk[] = [];
  const CONTEXT = 3;
  let idx = 0;
  while (idx < ops.length) {
    while (idx < ops.length && ops[idx]!.type === 'context') idx++;
    if (idx >= ops.length) break;

    const start = Math.max(0, idx - CONTEXT);
    let end = idx;
    while (end < ops.length) {
      if (ops[end]!.type !== 'context') {
        end++;
        continue;
      }
      let nextChange = end;
      while (nextChange < ops.length && nextChange - end <= CONTEXT * 2 && ops[nextChange]!.type === 'context') {
        nextChange++;
      }
      if (nextChange < ops.length && ops[nextChange]!.type !== 'context' && nextChange - end <= CONTEXT * 2) {
        end = nextChange;
      } else {
        end = Math.min(ops.length, end + CONTEXT);
        break;
      }
    }

    const slice = ops.slice(start, end);
    const oldLines = slice.filter(l => l.type !== 'add').length;
    const newLines = slice.filter(l => l.type !== 'remove').length;
    const firstBefore = oldLines === 0
      ? (slice.find(l => l.lineNumberAfter !== null)?.lineNumberAfter ?? 1) - 1
      : (slice.find(l => l.lineNumberBefore !== null)?.lineNumberBefore ?? 1);
    const firstAfter = newLines === 0
      ? (slice.find(l => l.lineNumberBefore !== null)?.lineNumberBefore ?? 1) - 1
      : (slice.find(l => l.lineNumberAfter !== null)?.lineNumberAfter ?? 1);
    hunks.push({ oldStart: firstBefore, oldLines, newStart: firstAfter, newLines, lines: slice });
    idx = end;
  }

  const unifiedLines: string[] = [`--- a/${relativePath}`, `+++ b/${relativePath}`];
  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx]!;
    const isLastHunk = hIdx === hunks.length - 1;
    unifiedLines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      const prefixChar = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
      unifiedLines.push(`${prefixChar}${line.content}`);
      if (isLastHunk && line.type === 'remove' && line.lineNumberBefore === a.length && !beforeInfo.endsWithNewline) {
        unifiedLines.push('\\ No newline at end of file');
      }
      if (isLastHunk && line.type === 'add' && line.lineNumberAfter === b.length && !afterInfo.endsWithNewline) {
        unifiedLines.push('\\ No newline at end of file');
      }
    }
  }

  return {
    addedLines,
    removedLines,
    unchangedLines,
    hunks,
    unifiedDiff: hunks.length > 0 ? unifiedLines.join('\n') : '',
  };
}

function validateSafeRelativePath(raw: unknown, allowEmpty = false): string {
  if (typeof raw !== 'string') {
    throw new ProjectEditorError('unsafe-path', 'La ruta relativa debe ser texto.');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw new ProjectEditorError('unsafe-path', 'La ruta relativa es obligatoria.');
  }
  if (
    trimmed.length > MAX_RELATIVE_PATH_CHARS ||
    /[\0\r\n\x00-\x1f\x7f]/.test(trimmed) ||
    isAbsolute(trimmed) ||
    /^[/\\]/.test(trimmed) ||
    /^[a-z]:/i.test(trimmed)
  ) {
    throw new ProjectEditorError('unsafe-path', 'Ruta relativa inválida o absoluta no permitida.');
  }
  const parts = trimmed.split(/[/\\]+/);
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || FORBIDDEN_PATH_SEGMENTS.has(part.toLowerCase())) {
      throw new ProjectEditorError('unsafe-path', `Segmento de ruta no permitido: ${part || '<vacío>'}`);
    }
    if (process.platform === 'win32' && (/[.: ]$|[:*?"<>|]/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw new ProjectEditorError('unsafe-path', `Nombre de ruta no permitido en Windows: ${part}`);
    }
  }
  const normalized = parts.join('/');
  // Toda entrada al editor (abrir, guardar, historial, restaurar, buscar) queda fuera de la
  // configuración de Git y de agentes, credenciales y llaves, también en llamadas directas.
  if (isSensitiveProjectPath(normalized)) {
    throw new ProjectEditorError('unsafe-path', 'La ruta apunta a una ruta reservada del proyecto.');
  }
  return normalized;
}

/**
 * Rejects regex constructs known to cause exponential backtracking:
 * quantified groups containing alternations or inner quantifiers, backreferences,
 * and >= 3 quantifiers in a single branch (including optional `?` quantifiers).
 */
function assertSafeRegexPattern(pattern: string): void {
  if (pattern.length > MAX_REGEX_CHARS) {
    throw new ProjectEditorError('invalid-input', `La expresión regular supera el máximo de ${MAX_REGEX_CHARS} caracteres.`);
  }
  interface GroupFrame {
    hasQuantifier: boolean;
    hasAlternation: boolean;
  }
  const stack: GroupFrame[] = [{ hasQuantifier: false, hasAlternation: false }];
  let inCharClass = false;
  let escaped = false;
  let branchQuantifiers = 0;

  const isQuantifierStart = (idx: number): boolean => {
    const ch = pattern[idx];
    return ch === '+' || ch === '*' || ch === '?' || (ch === '{' && /^\{\d+(?:,\d*)?\}/.test(pattern.slice(idx)));
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (escaped) {
      if (!inCharClass && /^[1-9]$/.test(ch)) {
        throw new ProjectEditorError('invalid-input', 'Las retrorreferencias regex están deshabilitadas por seguridad.');
      }
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === ')') {
      const closed = stack.pop();
      if (!closed || stack.length === 0) {
        if (stack.length === 0) stack.push({ hasQuantifier: false, hasAlternation: false });
        continue;
      }
      const hasQ = isQuantifierStart(i + 1);
      if (hasQ && (closed.hasQuantifier || closed.hasAlternation)) {
        throw new ProjectEditorError(
          'invalid-input',
          'Expresión regular rechazada por riesgo de retroceso exponencial.',
        );
      }
      const parent = stack[stack.length - 1]!;
      if (hasQ || closed.hasQuantifier) parent.hasQuantifier = true;
      if (closed.hasAlternation) parent.hasAlternation = true;
      continue;
    }
    const top = stack[stack.length - 1]!;
    if (ch === '|') {
      top.hasAlternation = true;
      if (stack.length === 1) branchQuantifiers = 0;
      continue;
    }
    if (isQuantifierStart(i)) {
      top.hasQuantifier = true;
      branchQuantifiers++;
      if (branchQuantifiers >= 4) {
        throw new ProjectEditorError(
          'invalid-input',
          'Expresión regular rechazada por exceso de cuantificadores en una rama.',
        );
      }
    }
  }
}

function createTimedRegexRunner(pattern: string, caseSensitive: boolean) {
  assertSafeRegexPattern(pattern);
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, caseSensitive ? '' : 'i');
  } catch (error) {
    throw new ProjectEditorError(
      'invalid-input',
      `Expresión regular inválida: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const sandbox = createContext({ re: compiled, line: '' });
  const script = new Script('re.exec(line)');
  return (line: string): RegExpExecArray | null => {
    sandbox.line = line;
    return script.runInContext(sandbox, { timeout: REGEX_LINE_TIMEOUT_MS }) as RegExpExecArray | null;
  };
}

function isValidStoredRecord(value: unknown): value is StoredVersionRecord {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.versionId !== 'string' ||
    !value.versionId.trim() ||
    typeof value.projectId !== 'string' ||
    !value.projectId.trim() ||
    typeof value.relativePath !== 'string' ||
    !(projectEditorFormats as readonly string[]).includes(String(value.format)) ||
    !(value.previousSha256 === null || (typeof value.previousSha256 === 'string' && SHA256_RE.test(value.previousSha256))) ||
    typeof value.nextSha256 !== 'string' ||
    !SHA256_RE.test(value.nextSha256) ||
    typeof value.savedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    typeof value.author !== 'string' ||
    typeof value.summary !== 'string' ||
    !(typeof value.byteSize === 'number' && Number.isSafeInteger(value.byteSize) && value.byteSize >= 0 && value.byteSize <= projectEditorMaxBytes) ||
    !(typeof value.addedLines === 'number' && Number.isSafeInteger(value.addedLines) && value.addedLines >= 0) ||
    !(typeof value.removedLines === 'number' && Number.isSafeInteger(value.removedLines) && value.removedLines >= 0) ||
    !(value.previousBlobRelPath === null || (typeof value.previousBlobRelPath === 'string' && BLOB_REL_RE.test(value.previousBlobRelPath))) ||
    typeof value.nextBlobRelPath !== 'string' ||
    !BLOB_REL_RE.test(value.nextBlobRelPath)
  ) {
    return false;
  }
  try {
    validateSafeRelativePath(value.relativePath);
    return true;
  } catch {
    return false;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * E4-2: Bounded project file editor for text, Markdown, JSON, and YAML with
 * pre-save validation, optimistic SHA-256 concurrency, diff, history restore, and search.
 */
export class ProjectEditorService implements ProjectEditorApi {
  readonly dataRoot: string;
  readonly editorDir: string;
  readonly snapshotsDir: string;
  readonly statePath: string;
  readonly lockPath: string;

  private readonly resolveProjectRootFn: (projectId: string) => string | null;
  private readonly now: () => Date;
  private readonly maxHistoryPerFile: number;
  private readonly persistStateFn: (statePath: string, state: unknown) => void;

  constructor(dataRoot: string, options: ProjectEditorServiceOptions = {}) {
    if (
      typeof dataRoot !== 'string' ||
      !isLocalAbsolutePath(dataRoot.trim()) ||
      /[\0\r\n]/.test(dataRoot) ||
      dataRoot.trim().split(/[/\\]+/).includes('..')
    ) {
      throw new ProjectEditorError('unsafe-path', 'ProjectEditorService requiere una ruta dataRoot local y absoluta.');
    }
    const rawRoot = dataRoot.trim();
    const resolvedRoot = resolve(rawRoot);
    try {
      assertNoSymlinkSegments(rawRoot, { allowMissingSuffix: true });
      assertNoSymlinkSegments(resolvedRoot, { allowMissingSuffix: true });
      ensurePlainDirectory(resolvedRoot);
      this.dataRoot = resolvedRoot;
      this.editorDir = join(resolvedRoot, 'project-editor');
      ensurePlainDirectory(this.editorDir);
      this.snapshotsDir = join(this.editorDir, 'snapshots');
      ensurePlainDirectory(this.snapshotsDir);
      this.statePath = join(this.editorDir, 'history-v1.json');
      this.lockPath = join(this.editorDir, '.editor.lock');
    } catch (error) {
      throw new ProjectEditorError(
        'unsafe-path',
        `dataRoot inseguro para editor de proyecto: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.resolveProjectRootFn = options.resolveProjectRoot ?? (() => null);
    this.now = options.now ?? (() => new Date());
    this.maxHistoryPerFile = Math.max(1, Math.min(200, options.maxHistoryPerFile ?? DEFAULT_MAX_HISTORY_PER_FILE));
    this.persistStateFn = options.persistState ?? ((p, s) => writeProjectState(p, s));
  }

  private withEditorLock<T>(action: () => T): T {
    assertNoSymlinkSegments(this.editorDir);
    const token = randomUUID();
    const ownerPayload = JSON.stringify({ pid: process.pid, token });
    const recoveryPath = `${this.lockPath}.recovery`;
    const waitBuf = new Int32Array(new SharedArrayBuffer(4));
    let acquired = false;

    const isStaleOrCorruptLock = (): boolean => {
      const stat = lstatSync(this.lockPath, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return false;
      let pid: unknown;
      try {
        const raw = readBoundedFileByFd(this.lockPath, MAX_LOCK_BYTES).toString('utf8');
        pid = (JSON.parse(raw) as { pid?: unknown } | null)?.pid;
      } catch (error) {
        if (!(error instanceof SyntaxError)) return false;
      }
      if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
        return !isPidAlive(pid);
      }
      return Date.now() - stat.mtimeMs > MALFORMED_LOCK_TTL_MS;
    };

    for (let attempt = 0; attempt <= LOCK_MAX_RETRIES; attempt++) {
      try {
        const fd = openSync(this.lockPath, 'wx', 0o600);
        try {
          writeFileSync(fd, ownerPayload, 'utf8');
        } catch (writeErr) {
          closeSync(fd);
          try { unlinkSync(this.lockPath); } catch { /* ignore */ }
          throw writeErr;
        }
        closeSync(fd);
        acquired = true;
        break;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
        let recovered = false;
        if (isStaleOrCorruptLock()) {
          let recFd: number | null = null;
          try {
            recFd = openSync(recoveryPath, 'wx', 0o600);
            if (isStaleOrCorruptLock()) {
              try { unlinkSync(this.lockPath); } catch { /* ignore */ }
              recovered = true;
            }
          } catch {
            /* Another worker holds .recovery or an abandoned .recovery exists. */
          } finally {
            if (recFd !== null) {
              try { closeSync(recFd); } catch { /* ignore */ }
              try { unlinkSync(recoveryPath); } catch { /* ignore */ }
            }
          }
        }
        if (attempt === LOCK_MAX_RETRIES) {
          throw new ProjectEditorError('conflict', 'El editor tiene otra operación de guardado concurrente en curso.');
        }
        if (!recovered) {
          Atomics.wait(waitBuf, 0, 0, LOCK_RETRY_MS);
        }
      }
    }

    if (!acquired) {
      throw new ProjectEditorError('conflict', 'No se pudo adquirir el cerrojo exclusivo del editor.');
    }

    try {
      return action();
    } finally {
      if (acquired) {
        try {
          const current = JSON.parse(readFileSync(this.lockPath, 'utf8')) as { token?: string };
          if (current?.token === token) {
            unlinkSync(this.lockPath);
          }
        } catch {
          /* Lock already removed. */
        }
      }
    }
  }

  private timestamp(): string {
    const dt = this.now();
    if (!(dt instanceof Date) || !Number.isFinite(dt.getTime())) {
      throw new ProjectEditorError('invalid-input', 'Reloj inválido en ProjectEditorService.');
    }
    return dt.toISOString();
  }

  private resolveProjectRoot(projectId: string): string {
    if (typeof projectId !== 'string' || !projectId.trim() || /[\0\r\n]/.test(projectId)) {
      throw new ProjectEditorError('invalid-input', 'Se requiere projectId válido.');
    }
    const root = this.resolveProjectRootFn(projectId.trim());
    if (!root || typeof root !== 'string') {
      throw new ProjectEditorError('not-found', `Proyecto no registrado o sin carpeta raíz: ${projectId}`);
    }
    if (!isLocalAbsolutePath(root.trim())) {
      throw new ProjectEditorError('unsafe-path', 'La raíz del proyecto debe ser una ruta local absoluta.');
    }
    const resolved = resolve(root.trim());
    try {
      assertNoSymlinkSegments(root.trim());
      assertNoSymlinkSegments(resolved);
      const stat = lstatSync(resolved);
      if (!stat.isDirectory()) {
        throw new ProjectEditorError('unsafe-path', 'La raíz del proyecto no es un directorio.');
      }
      return realpathSync.native(resolved);
    } catch (error) {
      if (error instanceof ProjectEditorError) throw error;
      throw new ProjectEditorError('unsafe-path', `Raíz del proyecto inaccesible: ${String(error)}`);
    }
  }

  private resolveProjectFile(
    projectId: string,
    relativePath: string,
    options: { allowMissingSuffix: boolean },
  ): { projectId: string; projectRoot: string; normalizedPath: string; targetPath: string } {
    const cleanProjectId = typeof projectId === 'string' ? projectId.trim() : '';
    const projectRoot = this.resolveProjectRoot(cleanProjectId);
    const normalizedPath = validateSafeRelativePath(relativePath);
    const targetPath = resolve(projectRoot, normalizedPath);
    try {
      assertLocalPath(targetPath);
      if (!isPathWithinRoot(projectRoot, targetPath, { allowRoot: false })) {
        throw new ProjectEditorError('unsafe-path', 'La ruta del archivo escapa de la raíz del proyecto.');
      }
      assertNoSymlinkSegments(targetPath, { allowMissingSuffix: options.allowMissingSuffix });
      // Un nombre corto 8.3 (`GIT~1`) no puede atravesar la lista de segmentos prohibidos.
      assertCanonicalProjectPath(projectRoot, targetPath);
    } catch (error) {
      if (error instanceof ProjectEditorError) throw error;
      throw new ProjectEditorError('unsafe-path', `Ruta de archivo insegura: ${String(error)}`);
    }
    return { projectId: cleanProjectId, projectRoot, normalizedPath, targetPath };
  }

  private ensurePlainParentDirs(projectRoot: string, targetPath: string): void {
    const parent = dirname(targetPath);
    if (!isPathWithinRoot(projectRoot, parent, { allowRoot: true })) {
      throw new ProjectEditorError('unsafe-path', 'Directorio padre fuera de la raíz del proyecto.');
    }
    try {
      assertNoSymlinkSegments(parent, { allowMissingSuffix: true });
      mkdirSync(parent, { recursive: true });
      assertNoSymlinkSegments(parent, { allowMissingSuffix: false });
    } catch (error) {
      if (error instanceof ProjectEditorError) throw error;
      throw new ProjectEditorError('unsafe-path', `No se pudo preparar la carpeta destino: ${String(error)}`);
    }
  }

  private readUtf8ProjectFile(
    projectRoot: string,
    targetPath: string,
  ): { content: string; bytes: Buffer; sha256: string; byteSize: number; stat: BigIntStats } {
    let bytes: Buffer;
    let sha256: string;
    let stat: BigIntStats;
    try {
      stat = lstatSync(targetPath, { bigint: true });
      const read = hashAndReadBoundedFileByFd(targetPath, projectEditorMaxBytes, { projectRoot });
      bytes = read.content;
      sha256 = read.sha256;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') throw new ProjectEditorError('not-found', 'El archivo no existe en el proyecto.');
      if (code === 'ERR_FILE_TOO_LARGE') {
        throw new ProjectEditorError('too-large', `El archivo supera el límite de ${projectEditorMaxBytes} bytes.`);
      }
      if (code === 'ERR_UNSAFE_FILE' || code === 'ERR_FILE_CHANGED') {
        throw new ProjectEditorError('unsafe-path', error instanceof Error ? error.message : 'Archivo inseguro.');
      }
      throw new ProjectEditorError('unsafe-path', `No se pudo leer el archivo: ${String(error)}`);
    }
    if (bytes.includes(0)) {
      throw new ProjectEditorError('invalid-input', 'El archivo contiene bytes binarios (NUL) y no puede abrirse como texto.');
    }
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ProjectEditorError('invalid-input', 'El archivo no es texto UTF-8 válido.');
    }
    // `content` llega sin BOM (el decodificador lo descarta); `bytes` conserva el archivo exacto.
    return { content, bytes, sha256, byteSize: bytes.byteLength, stat };
  }

  private loadState(): PersistedEditorState {
    try {
      assertNoSymlinkSegments(this.editorDir);
    } catch (error) {
      throw new ProjectEditorError('unsafe-path', `Directorio de estado inseguro: ${String(error)}`);
    }
    let raw: Buffer;
    try {
      raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.editorDir });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') {
        return { format: STATE_FORMAT, version: projectEditorSchemaVersion, updatedAt: null, entries: [] };
      }
      if (code === 'ERR_FILE_TOO_LARGE') {
        throw new ProjectEditorError('incompatible-store', 'El índice del editor supera el tamaño máximo.');
      }
      throw new ProjectEditorError('unsafe-path', `No se pudo leer el índice del editor: ${String(error)}`);
    }
    try {
      const parsed: unknown = JSON.parse(raw.toString('utf8'));
      if (
        !noForbiddenKeys(parsed) ||
        !isPlainRecord(parsed) ||
        parsed.format !== STATE_FORMAT ||
        parsed.version !== projectEditorSchemaVersion ||
        !(parsed.updatedAt === null || (typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt)))) ||
        !Array.isArray(parsed.entries) ||
        !parsed.entries.every(isValidStoredRecord)
      ) {
        throw new Error('Esquema inválido.');
      }
      const seenIds = new Set<string>();
      for (const entry of parsed.entries) {
        if (seenIds.has(entry.versionId)) {
          throw new Error('Identificadores de versión duplicados.');
        }
        seenIds.add(entry.versionId);
      }
      return parsed as unknown as PersistedEditorState;
    } catch (error) {
      throw new ProjectEditorError('incompatible-store', `Índice del editor incompatible: ${String(error)}`);
    }
  }

  private saveState(state: PersistedEditorState, at: string): void {
    state.updatedAt = at;
    try {
      this.persistStateFn(this.statePath, state);
    } catch (error) {
      throw new ProjectEditorError('incompatible-store', `No se pudo guardar el índice del editor: ${String(error)}`);
    }
  }

  /** Guarda los bytes exactos cuya huella es `sha256`, para que la restauración sea idéntica al archivo. */
  private persistSnapshotBlob(sha256: string, bytes: Buffer): string {
    const rel = `${sha256}.txt`;
    const full = resolve(this.snapshotsDir, rel);
    if (!isPathWithinRoot(this.snapshotsDir, full)) {
      throw new ProjectEditorError('unsafe-path', 'Ruta de instantánea inválida.');
    }
    assertNoSymlinkSegments(this.snapshotsDir);
    // Una instantánea antigua de un archivo con BOM se guardó sin él y nunca supera su
    // comprobación de huella: si el tamaño no coincide, se sustituye por los bytes reales.
    const existing = lstatSync(full, { throwIfNoEntry: false });
    if (!existing || existing.size !== bytes.byteLength) {
      writeBytesAtomic(full, bytes);
    }
    return rel;
  }

  private pruneUnreferencedSnapshots(state: PersistedEditorState): void {
    const referenced = new Set<string>();
    for (const entry of state.entries) {
      referenced.add(entry.nextBlobRelPath);
      if (entry.previousBlobRelPath) referenced.add(entry.previousBlobRelPath);
    }
    try {
      assertNoSymlinkSegments(this.snapshotsDir);
      for (const name of readdirSync(this.snapshotsDir)) {
        if (!BLOB_REL_RE.test(name) || referenced.has(name)) continue;
        const candidate = resolve(this.snapshotsDir, name);
        if (!isPathWithinRoot(this.snapshotsDir, candidate)) continue;
        const stat = lstatSync(candidate, { throwIfNoEntry: false });
        if (stat?.isFile() && !stat.isSymbolicLink()) {
          try {
            unlinkSync(candidate);
          } catch {
            /* Best-effort snapshot pruning. */
          }
        }
      }
    } catch {
      /* Snapshot pruning must not fail a completed save. */
    }
  }

  private readSnapshotBlob(blobRelPath: string, expectedSha256: string): { bytes: Buffer; text: string } {
    const rel = validateSafeRelativePath(blobRelPath);
    const full = resolve(this.snapshotsDir, rel);
    if (!isPathWithinRoot(this.snapshotsDir, full)) {
      throw new ProjectEditorError('unsafe-path', 'Ruta de instantánea fuera de snapshots.');
    }
    let read: { content: Buffer; sha256: string };
    try {
      read = hashAndReadBoundedFileByFd(full, projectEditorMaxBytes, { projectRoot: this.snapshotsDir });
    } catch (error) {
      throw new ProjectEditorError('incompatible-store', `No se pudo leer la instantánea histórica: ${String(error)}`);
    }
    if (read.sha256 !== expectedSha256) {
      throw new ProjectEditorError('incompatible-store', 'La instantánea histórica no coincide con su huella SHA-256.');
    }
    return { bytes: read.content, text: new TextDecoder('utf-8', { fatal: true }).decode(read.content) };
  }

  private toPublicVersionEntry(record: StoredVersionRecord): ProjectEditorVersionEntry {
    return {
      versionId: record.versionId,
      projectId: record.projectId,
      relativePath: record.relativePath,
      format: record.format,
      previousSha256: record.previousSha256,
      nextSha256: record.nextSha256,
      savedAt: record.savedAt,
      author: record.author,
      summary: record.summary,
      byteSize: record.byteSize,
      addedLines: record.addedLines,
      removedLines: record.removedLines,
    };
  }

  async validateContent(input: { format: ProjectEditorFormat; content: string }): Promise<ProjectEditorValidationResult> {
    if (!isPlainRecord(input) || typeof input.content !== 'string') {
      throw new ProjectEditorError('invalid-input', 'validateContent requiere format y content de texto.');
    }
    try {
      return validateEditorContent(input.format, input.content);
    } catch (error) {
      throw new ProjectEditorError('invalid-input', error instanceof Error ? error.message : String(error));
    }
  }

  async diffContent(input: { before: string; after: string; relativePath?: string }): Promise<ProjectEditorDiffResult> {
    if (!isPlainRecord(input) || typeof input.before !== 'string' || typeof input.after !== 'string') {
      throw new ProjectEditorError('invalid-input', 'diffContent requiere cadenas before y after.');
    }
    if (
      Buffer.byteLength(input.before, 'utf8') > MAX_DIFF_BYTES ||
      Buffer.byteLength(input.after, 'utf8') > MAX_DIFF_BYTES
    ) {
      throw new ProjectEditorError('too-large', `diffContent admite hasta ${MAX_DIFF_BYTES} bytes por lado.`);
    }
    const rel = typeof input.relativePath === 'string' && input.relativePath.trim() ? input.relativePath.trim() : 'document';
    return buildLineDiff(input.before, input.after, rel);
  }

  async openDocument(input: ProjectEditorOpenInput): Promise<ProjectEditorDocument> {
    if (!isPlainRecord(input)) {
      throw new ProjectEditorError('invalid-input', 'Entrada inválida para openDocument.');
    }
    const { projectId, projectRoot, normalizedPath, targetPath } = this.resolveProjectFile(
      input.projectId,
      input.relativePath,
      { allowMissingSuffix: false },
    );
    let format: ProjectEditorFormat;
    try {
      format = resolveEditorFormat(normalizedPath, input.format);
    } catch (error) {
      throw new ProjectEditorError('invalid-input', error instanceof Error ? error.message : String(error));
    }
    const { content, sha256, byteSize } = this.readUtf8ProjectFile(projectRoot, targetPath);
    const validation = validateEditorContent(format, content);
    const state = this.loadState();
    const key = pathIdentityKey(projectId, normalizedPath);
    const historyCount = state.entries.filter(e => pathIdentityKey(e.projectId, e.relativePath) === key).length;
    return {
      projectId,
      relativePath: normalizedPath,
      format,
      content,
      sha256,
      byteSize,
      lineCount: splitDiffLines(content).lines.length,
      validation,
      historyCount,
      readAt: this.timestamp(),
    };
  }

  /** `exactBytes` (restauración): publica esos bytes tal cual, sin reaplicar BOM ni fin de línea. */
  private saveDocumentLocked(input: ProjectEditorSaveInput, exactBytes?: Buffer): ProjectEditorSaveResult {
    const { projectId, projectRoot, normalizedPath, targetPath } = this.resolveProjectFile(
      input.projectId,
      input.relativePath,
      { allowMissingSuffix: true },
    );
    let format: ProjectEditorFormat;
    try {
      format = resolveEditorFormat(normalizedPath, input.format);
    } catch (error) {
      throw new ProjectEditorError('invalid-input', error instanceof Error ? error.message : String(error));
    }

    let byteSize = Buffer.byteLength(input.content, 'utf8');
    if (byteSize > projectEditorMaxBytes) {
      throw new ProjectEditorError('too-large', `El contenido supera el límite de ${projectEditorMaxBytes} bytes.`);
    }

    const validation = validateEditorContent(format, input.content);
    if (!validation.valid) {
      const firstIssue = validation.issues.find(i => i.severity === 'error');
      throw new ProjectEditorError(
        'validation-failed',
        `Comprobación de guardado fallida (${format}): ${firstIssue?.message ?? 'errores de sintaxis'}`,
        validation,
      );
    }

    const savedAt = this.timestamp();
    const state = this.loadState();
    const initialState = structuredClone(state);

    let previousContent = '';
    let previousBytes: Buffer | null = null;
    let previousSha256: string | null = null;
    let previousStat: BigIntStats | null = null;
    if (existsSync(targetPath)) {
      const current = this.readUtf8ProjectFile(projectRoot, targetPath);
      previousContent = current.content;
      previousBytes = current.bytes;
      previousSha256 = current.sha256;
      previousStat = current.stat;
      if (input.expectedBaseSha256 !== previousSha256) {
        throw new ProjectEditorError(
          'conflict',
          'El archivo cambió en disco respecto a la huella esperada antes de guardar.',
        );
      }
    } else if (input.expectedBaseSha256 !== null) {
      throw new ProjectEditorError(
        'conflict',
        'El archivo no existe en disco pero se proporcionó expectedBaseSha256.',
      );
    }

    // Bytes que se publican. El área de texto de la interfaz entrega el contenido sin BOM y
    // solo con LF: al guardar sobre un archivo existente se conservan su BOM y su fin de
    // línea dominante, para no reescribir todas las líneas de un archivo CRLF.
    let nextContent = input.content;
    let nextBytes: Buffer;
    if (exactBytes) {
      nextBytes = exactBytes;
    } else {
      if (previousBytes !== null && dominantEol(previousContent) === '\r\n' && !nextContent.includes('\r')) {
        nextContent = nextContent.replace(/\n/g, '\r\n');
      }
      const body = Buffer.from(nextContent, 'utf8');
      nextBytes = previousBytes !== null && hasUtf8Bom(previousBytes) && !hasUtf8Bom(body)
        ? Buffer.concat([UTF8_BOM, body])
        : body;
    }
    byteSize = nextBytes.byteLength;
    if (byteSize > projectEditorMaxBytes) {
      throw new ProjectEditorError('too-large', `El contenido supera el límite de ${projectEditorMaxBytes} bytes.`);
    }

    const nextSha256 = createHash('sha256').update(nextBytes).digest('hex');
    const diff = buildLineDiff(previousContent, nextContent, normalizedPath);
    // Las instantáneas guardan los bytes exactos: su nombre es la huella de esos mismos bytes.
    const previousBlobRelPath = previousSha256 !== null && previousBytes !== null
      ? this.persistSnapshotBlob(previousSha256, previousBytes)
      : null;
    const nextBlobRelPath = this.persistSnapshotBlob(nextSha256, nextBytes);

    const key = pathIdentityKey(projectId, normalizedPath);
    const hasExistingHistory = state.entries.some(e => pathIdentityKey(e.projectId, e.relativePath) === key);
    const author = typeof input.author === 'string' && input.author.trim() ? input.author.trim().slice(0, 120) : 'user';
    const summary = typeof input.summary === 'string' && input.summary.trim()
      ? input.summary.trim().slice(0, 240)
      : 'Guardado desde editor de proyecto';

    if (!hasExistingHistory && previousSha256 !== null && previousBlobRelPath !== null) {
      const baselineDiff = buildLineDiff('', previousContent, normalizedPath);
      state.entries.push({
        versionId: `pever-${randomUUID()}`,
        projectId,
        relativePath: normalizedPath,
        format,
        previousSha256: null,
        nextSha256: previousSha256,
        savedAt,
        author: 'disk',
        summary: 'Versión inicial previa al primer guardado',
        byteSize: previousBytes?.byteLength ?? 0,
        addedLines: baselineDiff.addedLines,
        removedLines: 0,
        previousBlobRelPath: null,
        nextBlobRelPath: previousBlobRelPath,
      });
    }

    const record: StoredVersionRecord = {
      versionId: `pever-${randomUUID()}`,
      projectId,
      relativePath: normalizedPath,
      format,
      previousSha256,
      nextSha256,
      savedAt,
      author,
      summary,
      byteSize,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      previousBlobRelPath,
      nextBlobRelPath,
    };
    state.entries.push(record);

    const matchingIndices: number[] = [];
    for (let i = 0; i < state.entries.length; i++) {
      if (pathIdentityKey(state.entries[i]!.projectId, state.entries[i]!.relativePath) === key) {
        matchingIndices.push(i);
      }
    }
    let trimmed = false;
    if (matchingIndices.length > this.maxHistoryPerFile) {
      const toRemove = new Set(matchingIndices.slice(0, matchingIndices.length - this.maxHistoryPerFile));
      state.entries = state.entries.filter((_, idx) => !toRemove.has(idx));
      trimmed = true;
    }

    this.ensurePlainParentDirs(projectRoot, targetPath);
    try {
      // Tras crear los directorios padre, el destino debe seguir llamándose igual en disco.
      assertCanonicalProjectPath(projectRoot, targetPath);
    } catch {
      this.pruneUnreferencedSnapshots(initialState);
      throw new ProjectEditorError('unsafe-path', 'La ruta destino usa un alias del sistema de archivos.');
    }

    if (previousStat === null) {
      let fd: number | null = null;
      let createdOnDisk = false;
      try {
        assertNoSymlinkSegments(targetPath, { allowMissingSuffix: true });
        if (!isPathWithinRoot(projectRoot, targetPath, { allowRoot: false })) {
          throw new ProjectEditorError('unsafe-path', 'La ruta destino escapa de la raíz del proyecto.');
        }
        fd = openSync(targetPath, 'wx', 0o600);
        createdOnDisk = true;
        writeFileSync(fd, nextBytes);
      } catch (error) {
        if (fd !== null) {
          try { closeSync(fd); } catch { /* ignore */ }
          fd = null;
        }
        if (createdOnDisk) {
          try { unlinkSync(targetPath); } catch { /* ignore */ }
        }
        this.pruneUnreferencedSnapshots(initialState);
        if (error instanceof ProjectEditorError) throw error;
        if (errorCode(error) === 'EEXIST') {
          throw new ProjectEditorError('conflict', 'El archivo fue creado concurrentemente antes de guardar.');
        }
        throw new ProjectEditorError('unsafe-path', `No se pudo crear el archivo en disco: ${String(error)}`);
      }
      if (fd !== null) {
        closeSync(fd);
      }
    } else {
      const currentStat = lstatSync(targetPath, { bigint: true, throwIfNoEntry: false });
      if (
        !currentStat ||
        !currentStat.isFile() ||
        currentStat.nlink !== 1n ||
        currentStat.dev !== previousStat.dev ||
        currentStat.ino !== previousStat.ino ||
        currentStat.size !== previousStat.size ||
        currentStat.mtimeNs !== previousStat.mtimeNs
      ) {
        this.pruneUnreferencedSnapshots(initialState);
        throw new ProjectEditorError('conflict', 'El archivo cambió en disco justo antes de publicar.');
      }
      try {
        assertNoSymlinkSegments(targetPath, { allowMissingSuffix: false });
        if (!isPathWithinRoot(projectRoot, targetPath, { allowRoot: false })) {
          throw new ProjectEditorError('unsafe-path', 'La ruta destino escapa de la raíz del proyecto.');
        }
        writeBytesAtomic(targetPath, nextBytes);
      } catch (error) {
        this.pruneUnreferencedSnapshots(initialState);
        if (error instanceof ProjectEditorError) throw error;
        throw new ProjectEditorError('unsafe-path', `No se pudo escribir el archivo en disco: ${String(error)}`);
      }
    }

    try {
      this.saveState(state, savedAt);
    } catch (error) {
      try {
        const live = hashAndReadBoundedFileByFd(targetPath, projectEditorMaxBytes, { projectRoot });
        if (live.sha256 === nextSha256) {
          if (previousStat === null || previousBytes === null) {
            unlinkSync(targetPath);
          } else {
            writeBytesAtomic(targetPath, previousBytes);
          }
        }
      } catch {
        /* Preserve original state persistence error. */
      }
      this.pruneUnreferencedSnapshots(initialState);
      throw error;
    }

    if (trimmed) {
      this.pruneUnreferencedSnapshots(state);
    }

    const historyCount = state.entries.filter(e => pathIdentityKey(e.projectId, e.relativePath) === key).length;
    const document: ProjectEditorDocument = {
      projectId,
      relativePath: normalizedPath,
      format,
      content: nextContent,
      sha256: nextSha256,
      byteSize,
      lineCount: splitDiffLines(nextContent).lines.length,
      validation,
      historyCount,
      readAt: savedAt,
    };

    return {
      document,
      diff,
      version: this.toPublicVersionEntry(record),
      validation,
    };
  }

  async saveDocument(input: ProjectEditorSaveInput): Promise<ProjectEditorSaveResult> {
    if (!isPlainRecord(input) || typeof input.content !== 'string') {
      throw new ProjectEditorError('invalid-input', 'Entrada inválida para saveDocument.');
    }
    if (input.expectedBaseSha256 !== null && typeof input.expectedBaseSha256 !== 'string') {
      throw new ProjectEditorError('invalid-input', 'expectedBaseSha256 debe ser string o null.');
    }
    return this.withEditorLock(() => this.saveDocumentLocked(input));
  }

  async listHistory(input: ProjectEditorHistoryInput): Promise<ProjectEditorVersionEntry[]> {
    if (!isPlainRecord(input)) {
      throw new ProjectEditorError('invalid-input', 'Entrada inválida para listHistory.');
    }
    const cleanProjectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    if (!cleanProjectId) {
      throw new ProjectEditorError('invalid-input', 'Se requiere projectId válido.');
    }
    const normalizedPath = validateSafeRelativePath(input.relativePath);
    const key = pathIdentityKey(cleanProjectId, normalizedPath);
    const state = this.loadState();
    return state.entries
      .filter(e => pathIdentityKey(e.projectId, e.relativePath) === key)
      .slice()
      .reverse()
      .map(e => this.toPublicVersionEntry(e));
  }

  async restoreVersion(input: ProjectEditorRestoreInput): Promise<ProjectEditorRestoreResult> {
    if (!isPlainRecord(input) || typeof input.versionId !== 'string' || !input.versionId.trim()) {
      throw new ProjectEditorError('invalid-input', 'Entrada inválida para restoreVersion.');
    }
    if (typeof input.expectedCurrentSha256 !== 'string' || !input.expectedCurrentSha256.trim()) {
      throw new ProjectEditorError('invalid-input', 'Se requiere expectedCurrentSha256 para restaurar.');
    }
    return this.withEditorLock(() => {
      const { projectId, projectRoot, normalizedPath, targetPath } = this.resolveProjectFile(
        input.projectId,
        input.relativePath,
        { allowMissingSuffix: false },
      );
      const state = this.loadState();
      const key = pathIdentityKey(projectId, normalizedPath);
      const targetRecord = state.entries.find(
        e => e.versionId === input.versionId.trim() && pathIdentityKey(e.projectId, e.relativePath) === key,
      );
      if (!targetRecord) {
        throw new ProjectEditorError('not-found', `Versión no encontrada para ${normalizedPath}: ${input.versionId}`);
      }

      const current = this.readUtf8ProjectFile(projectRoot, targetPath);
      if (current.sha256 !== input.expectedCurrentSha256) {
        throw new ProjectEditorError(
          'conflict',
          'El archivo en disco cambió respecto a expectedCurrentSha256 antes de restaurar.',
        );
      }

      const restored = this.readSnapshotBlob(targetRecord.nextBlobRelPath, targetRecord.nextSha256);
      const saveResult = this.saveDocumentLocked({
        projectId,
        relativePath: normalizedPath,
        content: restored.text,
        expectedBaseSha256: current.sha256,
        format: targetRecord.format,
        author: input.author ?? 'user',
        summary: input.summary ?? `Restaurado desde versión ${targetRecord.versionId}`,
      }, restored.bytes);

      return {
        document: saveResult.document,
        restoredVersion: this.toPublicVersionEntry(targetRecord),
        newVersion: saveResult.version,
        diff: saveResult.diff,
      };
    });
  }

  async searchProject(input: ProjectEditorSearchInput): Promise<ProjectEditorSearchResult> {
    if (!isPlainRecord(input) || typeof input.query !== 'string') {
      throw new ProjectEditorError('invalid-input', 'Entrada inválida para searchProject.');
    }
    const query = input.query;
    if (!query.trim() || query.length > MAX_QUERY_CHARS) {
      throw new ProjectEditorError('invalid-input', `La consulta debe tener entre 1 y ${MAX_QUERY_CHARS} caracteres.`);
    }

    const cleanProjectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    const projectRoot = this.resolveProjectRoot(cleanProjectId);

    let startDir = projectRoot;
    if (input.pathPrefix !== undefined && input.pathPrefix.trim() !== '') {
      // validateSafeRelativePath rechaza las rutas reservadas antes de tocar el disco (sin oráculo).
      const relPrefix = validateSafeRelativePath(input.pathPrefix);
      const prefixed = resolve(projectRoot, relPrefix);
      if (!isPathWithinRoot(projectRoot, prefixed, { allowRoot: true })) {
        throw new ProjectEditorError('unsafe-path', 'pathPrefix escapa de la raíz del proyecto.');
      }
      assertNoSymlinkSegments(prefixed);
      try {
        assertCanonicalProjectPath(projectRoot, prefixed);
      } catch {
        throw new ProjectEditorError('unsafe-path', 'pathPrefix usa un alias del sistema de archivos.');
      }
      const stat = lstatSync(prefixed, { throwIfNoEntry: false });
      if (!stat || !stat.isDirectory()) {
        throw new ProjectEditorError('invalid-input', 'pathPrefix debe ser un directorio del proyecto.');
      }
      startDir = prefixed;
    }

    const allowedFormats = Array.isArray(input.formats) && input.formats.length > 0
      ? new Set(input.formats)
      : null;
    if (allowedFormats) {
      for (const fmt of allowedFormats) {
        if (!(projectEditorFormats as readonly string[]).includes(fmt)) {
          throw new ProjectEditorError('invalid-input', `Formato de búsqueda no admitido: ${String(fmt)}`);
        }
      }
    }

    const caseSensitive = input.caseSensitive === true;
    const maxResults = Math.max(
      1,
      Math.min(MAX_SEARCH_RESULTS_CAP, Number.isInteger(input.maxResults) ? input.maxResults! : DEFAULT_MAX_SEARCH_RESULTS),
    );
    const runRegex = input.regex ? createTimedRegexRunner(query, caseSensitive) : null;
    const needle = caseSensitive ? query : query.toLowerCase();

    const matches: ProjectEditorSearchMatch[] = [];
    let scannedFiles = 0;
    let truncated = false;
    const startedAtMs = Date.now();
    const stack: string[] = [startDir];

    while (stack.length > 0 && !truncated) {
      if (Date.now() - startedAtMs > MAX_SEARCH_BUDGET_MS) {
        truncated = true;
        break;
      }
      const currentDir = stack.pop()!;
      let dirEntries;
      try {
        assertNoSymlinkSegments(currentDir);
        dirEntries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        continue;
      }

      for (const entry of dirEntries) {
        if (entry.isSymbolicLink()) continue;
        const full = join(currentDir, entry.name);
        if (!isPathWithinRoot(projectRoot, full, { allowRoot: false })) continue;

        // Las rutas reservadas no se leen ni se cuentan: ni coincidencias ni `truncated` pueden delatarlas.
        if (isSensitiveProjectPath(entry.name)) continue;
        if (entry.isDirectory()) {
          if (SKIPPED_WALK_DIRS.has(entry.name.toLowerCase())) continue;
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;

        const relPosix = normalizePosix(relative(projectRoot, full));
        const format = resolveEditorFormat(relPosix);
        if (allowedFormats && !allowedFormats.has(format)) continue;

        if (scannedFiles >= MAX_SEARCH_FILES) {
          truncated = true;
          break;
        }
        scannedFiles++;

        let content: string;
        try {
          const stat = lstatSync(full, { bigint: true });
          if (stat.nlink !== 1n || stat.size > BigInt(projectEditorMaxBytes)) continue;
          const read = readBoundedFileByFd(full, projectEditorMaxBytes, { projectRoot });
          if (read.includes(0)) continue;
          content = new TextDecoder('utf-8', { fatal: true }).decode(read);
        } catch {
          continue;
        }

        const lines = splitSearchLines(content);
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          if (Date.now() - startedAtMs > MAX_SEARCH_BUDGET_MS) {
            truncated = true;
            break;
          }
          const lineText = lines[lineIdx]!;
          if (runRegex) {
            let m: RegExpExecArray | null = null;
            try {
              m = runRegex(lineText);
            } catch {
              truncated = true;
              break;
            }
            if (!m) continue;
            matches.push({
              relativePath: relPosix,
              format,
              line: lineIdx + 1,
              column: (m.index ?? 0) + 1,
              lineText: lineText.slice(0, 400),
              matchText: m[0].slice(0, 200),
            });
          } else {
            const haystack = caseSensitive ? lineText : lineText.toLowerCase();
            const foundCol = haystack.indexOf(needle);
            if (foundCol < 0) continue;
            matches.push({
              relativePath: relPosix,
              format,
              line: lineIdx + 1,
              column: foundCol + 1,
              lineText: lineText.slice(0, 400),
              matchText: lineText.slice(foundCol, foundCol + query.length),
            });
          }
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
        }
        if (truncated) break;
      }
    }

    return {
      projectId: cleanProjectId,
      query,
      matches,
      scannedFiles,
      truncated,
    };
  }
}
