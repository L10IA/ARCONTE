import type { PdfComposeResult, PdfPageInfo } from './forge.ts';

export type PdfViewerErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'invalid-state'
  | 'path-rejected'
  | 'stale-document';

export class PdfViewerError extends Error {
  readonly code: PdfViewerErrorCode;

  constructor(code: PdfViewerErrorCode, message: string) {
    super(message);
    this.name = 'PdfViewerError';
    this.code = code;
  }
}

export interface PdfAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PdfAnnotationStatus = 'open' | 'resolved';

export interface PdfAnnotationRecord {
  annotationId: string;
  projectId: string;
  relativePath: string;
  documentSha256: string;
  pageNumber: number;
  excerpt: string;
  comment: string;
  author: string;
  rect?: PdfAnnotationRect;
  status: PdfAnnotationStatus;
  createdAt: string;
  updatedAt: string;
  resolutionNote?: string;
}

export interface PdfAnnotationView extends PdfAnnotationRecord {
  stale: boolean;
}

export type PdfActionTargetKind = 'task' | 'extract-pages';

export interface PdfAnnotationActionReceipt {
  actionId: string;
  annotationId: string;
  projectId: string;
  relativePath: string;
  targetKind: PdfActionTargetKind;
  targetId: string;
  documentSha256: string;
  outputPath?: string;
  outputSha256?: string;
  composeResult?: PdfComposeResult;
  createdAt: string;
}

export interface OpenPdfDocumentInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
}

export interface PdfOpenedDocumentView {
  projectId: string;
  relativePath: string;
  resolvedPath: string;
  sha256: string;
  sizeBytes: number;
  pdfVersion: string;
  pageCount: number;
  hasEncryption: boolean;
  hasSignatures: boolean;
  hasAcroForm: boolean;
  pages: PdfPageInfo[];
  annotations: PdfAnnotationView[];
  actions: PdfAnnotationActionReceipt[];
}

export interface SearchPdfDocumentInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
  query: string;
  caseSensitive?: boolean;
  maxMatches?: number;
}

export interface PdfSearchMatch {
  pageNumber: number;
  matchIndex: number;
  offset: number;
  snippet: string;
}

export interface SearchPdfDocumentResult {
  relativePath: string;
  documentSha256: string;
  query: string;
  totalMatches: number;
  truncated: boolean;
  matches: PdfSearchMatch[];
}

export interface AddPdfAnnotationInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
  pageNumber: number;
  comment: string;
  author?: string;
  excerpt?: string;
  rect?: PdfAnnotationRect;
  expectedDocumentSha256?: string;
}

export interface ResolvePdfAnnotationInput {
  annotationId: string;
  note?: string;
}

export interface PromotePdfAnnotationInput {
  annotationId: string;
  targetKind: PdfActionTargetKind;
  projectRoot: string;
  targetId?: string;
  pages?: number[];
  targetOutputRelativePath?: string;
}
