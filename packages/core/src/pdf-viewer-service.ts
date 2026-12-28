import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import {
  PdfViewerError,
  type AddPdfAnnotationInput,
  type OpenPdfDocumentInput,
  type PdfAnnotationActionReceipt,
  type PdfAnnotationRecord,
  type PdfAnnotationRect,
  type PdfAnnotationView,
  type PdfOpenedDocumentView,
  type PdfSearchMatch,
  type PromotePdfAnnotationInput,
  type ResolvePdfAnnotationInput,
  type SearchPdfDocumentInput,
  type SearchPdfDocumentResult,
} from '../../contracts/src/pdf-viewer.ts';
import { composePdfFiles, inspectPdfFile } from './pdf-capability.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_SEARCH_MATCHES_CAP = 200;
const SNIPPET_RADIUS = 48;

interface PdfViewerStoreState {
  schemaVersion: 1;
  annotations: PdfAnnotationRecord[];
  actions: PdfAnnotationActionReceipt[];
}

function normalizeRelative(rel: string): string {
  return rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

function assertPdfProjectPath(projectRoot: string, relativePath: string, mustExist: boolean): { rel: string; resolvedPath: string } {
  if (!isLocalAbsolutePath(projectRoot)) {
    throw new PdfViewerError('path-rejected', 'projectRoot debe ser una ruta local absoluta.');
  }
  const rel = normalizeRelative(relativePath);
  if (!rel || isSensitiveProjectPath(rel)) {
    throw new PdfViewerError('path-rejected', `Ruta PDF prohibida o inválida: ${relativePath}`);
  }
  if (extname(rel).toLowerCase() !== '.pdf') {
    throw new PdfViewerError('path-rejected', `Solo se permiten archivos .pdf: ${relativePath}`);
  }
  const resolvedRoot = resolve(projectRoot);
  const resolvedPath = resolve(resolvedRoot, rel);
  if (!isPathWithinRoot(resolvedRoot, resolvedPath)) {
    throw new PdfViewerError('path-rejected', `La ruta PDF escapa de projectRoot: ${relativePath}`);
  }
  assertCanonicalProjectPath(resolvedRoot, resolvedPath);
  assertNoSymlinkSegments(resolvedPath, { allowMissingSuffix: !mustExist });
  if (mustExist && !existsSync(resolvedPath)) {
    throw new PdfViewerError('not-found', `No existe el PDF: ${rel}`);
  }
  return { rel, resolvedPath };
}

function validateRect(rect: PdfAnnotationRect | undefined): PdfAnnotationRect | undefined {
  if (!rect) return undefined;
  const nums = [rect.x, rect.y, rect.width, rect.height];
  if (nums.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)) {
    throw new PdfViewerError('invalid-input', 'Las coordenadas rect deben estar normalizadas en [0, 1].');
  }
  if (rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 1.0001 || rect.y + rect.height > 1.0001) {
    throw new PdfViewerError('invalid-input', 'Rectángulo de anotación fuera de límites.');
  }
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function sha256FileByPath(resolvedPath: string, projectRoot: string): string {
  const bytes = readBoundedFileByFd(resolvedPath, 50 * 1024 * 1024, { projectRoot });
  return createHash('sha256').update(bytes).digest('hex');
}

export class PdfViewerService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new PdfViewerError('invalid-input', 'PdfViewerService requiere dataRoot local absoluto.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'pdf-viewer');
    this.statePath = join(this.baseDir, 'annotations-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): PdfViewerStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, annotations: [], actions: [] };
    }
    const raw = readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8');
    const parsed = JSON.parse(raw) as PdfViewerStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.annotations) || !Array.isArray(parsed.actions)) {
      throw new PdfViewerError('invalid-state', 'Estado de PdfViewerService corrupto.');
    }
    return parsed;
  }

  private saveState(state: PdfViewerStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  openDocument(input: OpenPdfDocumentInput): PdfOpenedDocumentView {
    if (!input.projectId.trim()) {
      throw new PdfViewerError('invalid-input', 'projectId es obligatorio.');
    }
    const { rel, resolvedPath } = assertPdfProjectPath(input.projectRoot, input.relativePath, true);
    const inspected = inspectPdfFile({ path: resolvedPath, projectRoot: input.projectRoot });
    const sha256 = sha256FileByPath(resolvedPath, input.projectRoot);
    const state = this.loadState();
    const annotations: PdfAnnotationView[] = state.annotations
      .filter(a => a.projectId === input.projectId && a.relativePath === rel)
      .map(a => ({ ...a, stale: a.documentSha256 !== sha256 }));
    const actions = state.actions.filter(a => a.projectId === input.projectId && a.relativePath === rel);
    return structuredClone({
      projectId: input.projectId,
      relativePath: rel,
      resolvedPath,
      sha256,
      sizeBytes: inspected.sizeBytes,
      pdfVersion: inspected.pdfVersion,
      pageCount: inspected.pageCount,
      hasEncryption: inspected.hasEncryption,
      hasSignatures: inspected.hasSignatures,
      hasAcroForm: inspected.hasAcroForm,
      pages: inspected.pages,
      annotations,
      actions,
    });
  }

  searchDocument(input: SearchPdfDocumentInput): SearchPdfDocumentResult {
    const query = input.query.trim();
    if (!query || query.length > 256) {
      throw new PdfViewerError('invalid-input', 'Consulta de búsqueda vacía o excesiva.');
    }
    const maxMatches = Math.min(Math.max(1, input.maxMatches ?? 50), MAX_SEARCH_MATCHES_CAP);
    const opened = this.openDocument(input);
    const needle = input.caseSensitive ? query : query.toLowerCase();
    const matches: PdfSearchMatch[] = [];
    let truncated = false;

    for (const page of opened.pages) {
      const text = page.textPreview ?? '';
      const haystack = input.caseSensitive ? text : text.toLowerCase();
      let from = 0;
      let matchIndex = 0;
      while (from < haystack.length) {
        const pos = haystack.indexOf(needle, from);
        if (pos === -1) break;
        if (matches.length >= maxMatches) {
          truncated = true;
          break;
        }
        const start = Math.max(0, pos - SNIPPET_RADIUS);
        const end = Math.min(text.length, pos + needle.length + SNIPPET_RADIUS);
        matches.push({
          pageNumber: page.pageNumber,
          matchIndex: matchIndex++,
          offset: pos,
          snippet: text.slice(start, end),
        });
        from = pos + Math.max(1, needle.length);
      }
      if (truncated) break;
    }

    return {
      relativePath: opened.relativePath,
      documentSha256: opened.sha256,
      query,
      totalMatches: matches.length,
      truncated,
      matches,
    };
  }

  addAnnotation(input: AddPdfAnnotationInput): PdfAnnotationView {
    const opened = this.openDocument(input);
    if (input.expectedDocumentSha256 && input.expectedDocumentSha256 !== opened.sha256) {
      throw new PdfViewerError('stale-document', 'El PDF cambió en disco respecto al hash esperado.');
    }
    if (!Number.isInteger(input.pageNumber) || input.pageNumber < 1 || input.pageNumber > opened.pageCount) {
      throw new PdfViewerError(
        'invalid-input',
        `Página fuera de rango (${input.pageNumber}; el documento tiene ${opened.pageCount}).`,
      );
    }
    const commentClean = redactSensitiveText(input.comment.trim());
    if (!commentClean) {
      throw new PdfViewerError('invalid-input', 'El comentario de la anotación no puede estar vacío.');
    }
    const excerptClean = redactSensitiveText(
      (input.excerpt ?? opened.pages[input.pageNumber - 1]?.textPreview ?? '').slice(0, 512),
    );
    const rect = validateRect(input.rect);
    const nowIso = this.now().toISOString();
    const record: PdfAnnotationRecord = {
      annotationId: `pdfa-${randomUUID().slice(0, 12)}`,
      projectId: opened.projectId,
      relativePath: opened.relativePath,
      documentSha256: opened.sha256,
      pageNumber: input.pageNumber,
      excerpt: excerptClean,
      comment: commentClean,
      author: (input.author ?? 'user').trim() || 'user',
      ...(rect ? { rect } : {}),
      status: 'open',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const state = this.loadState();
    state.annotations.push(record);
    this.saveState(state);
    return structuredClone({ ...record, stale: false });
  }

  resolveAnnotation(input: ResolvePdfAnnotationInput): PdfAnnotationRecord {
    const state = this.loadState();
    const target = state.annotations.find(a => a.annotationId === input.annotationId);
    if (!target) {
      throw new PdfViewerError('not-found', `Anotación no encontrada: ${input.annotationId}`);
    }
    target.status = 'resolved';
    target.updatedAt = this.now().toISOString();
    if (input.note?.trim()) {
      target.resolutionNote = redactSensitiveText(input.note.trim());
    }
    this.saveState(state);
    return structuredClone(target);
  }

  listAnnotations(filter: { projectId?: string; relativePath?: string; status?: 'open' | 'resolved' } = {}): PdfAnnotationRecord[] {
    const rel = filter.relativePath ? normalizeRelative(filter.relativePath) : undefined;
    return structuredClone(
      this.loadState().annotations.filter(a => {
        if (filter.projectId && a.projectId !== filter.projectId) return false;
        if (rel && a.relativePath !== rel) return false;
        if (filter.status && a.status !== filter.status) return false;
        return true;
      }),
    );
  }

  promoteAnnotationToAction(input: PromotePdfAnnotationInput): PdfAnnotationActionReceipt {
    const state = this.loadState();
    const annotation = state.annotations.find(a => a.annotationId === input.annotationId);
    if (!annotation) {
      throw new PdfViewerError('not-found', `Anotación no encontrada: ${input.annotationId}`);
    }
    const { resolvedPath } = assertPdfProjectPath(input.projectRoot, annotation.relativePath, true);
    const currentSha = sha256FileByPath(resolvedPath, input.projectRoot);
    if (currentSha !== annotation.documentSha256) {
      throw new PdfViewerError('stale-document', 'El PDF cambió desde que se creó la anotación.');
    }

    let composeResult;
    let outputPath: string | undefined;
    let outputSha256: string | undefined;
    if (input.targetKind === 'extract-pages') {
      if (!input.targetOutputRelativePath?.trim()) {
        throw new PdfViewerError('invalid-input', 'targetOutputRelativePath es obligatorio para extract-pages.');
      }
      const outputChecked = assertPdfProjectPath(input.projectRoot, input.targetOutputRelativePath, false);
      const pages = input.pages && input.pages.length > 0 ? input.pages : [annotation.pageNumber];
      composeResult = composePdfFiles({
        operation: 'extract',
        inputPaths: [resolvedPath],
        outputPath: outputChecked.resolvedPath,
        projectRoot: input.projectRoot,
        pages,
      });
      outputPath = composeResult.outputPath;
      outputSha256 = composeResult.outputSha256;
    }

    const receipt: PdfAnnotationActionReceipt = {
      actionId: `pdfact-${randomUUID().slice(0, 12)}`,
      annotationId: annotation.annotationId,
      projectId: annotation.projectId,
      relativePath: annotation.relativePath,
      targetKind: input.targetKind,
      targetId: (input.targetId ?? `task-${annotation.annotationId}`).trim(),
      documentSha256: currentSha,
      ...(outputPath ? { outputPath } : {}),
      ...(outputSha256 ? { outputSha256 } : {}),
      ...(composeResult ? { composeResult } : {}),
      createdAt: this.now().toISOString(),
    };
    state.actions.push(receipt);
    this.saveState(state);
    return structuredClone(receipt);
  }
}
