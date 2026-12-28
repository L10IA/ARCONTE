export const projectEditorFormats = ['text', 'markdown', 'json', 'yaml'] as const;
export type ProjectEditorFormat = typeof projectEditorFormats[number];

export const projectEditorMaxBytes = 512 * 1024;
export const projectEditorSchemaVersion = 1 as const;

export interface ProjectEditorValidationIssue {
  line: number;
  column?: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface ProjectEditorValidationResult {
  valid: boolean;
  format: ProjectEditorFormat;
  issues: ProjectEditorValidationIssue[];
}

export interface ProjectEditorOpenInput {
  projectId: string;
  relativePath: string;
  format?: ProjectEditorFormat;
}

export interface ProjectEditorDocument {
  projectId: string;
  relativePath: string;
  format: ProjectEditorFormat;
  content: string;
  sha256: string;
  byteSize: number;
  lineCount: number;
  validation: ProjectEditorValidationResult;
  historyCount: number;
  readAt: string;
}

export interface ProjectEditorDiffLine {
  type: 'context' | 'add' | 'remove';
  lineNumberBefore: number | null;
  lineNumberAfter: number | null;
  content: string;
}

export interface ProjectEditorDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ProjectEditorDiffLine[];
}

export interface ProjectEditorDiffResult {
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  hunks: ProjectEditorDiffHunk[];
  unifiedDiff: string;
}

export interface ProjectEditorSaveInput {
  projectId: string;
  relativePath: string;
  content: string;
  expectedBaseSha256: string | null;
  format?: ProjectEditorFormat;
  author?: string;
  summary?: string;
}

export interface ProjectEditorVersionEntry {
  versionId: string;
  projectId: string;
  relativePath: string;
  format: ProjectEditorFormat;
  previousSha256: string | null;
  nextSha256: string;
  savedAt: string;
  author: string;
  summary: string;
  byteSize: number;
  addedLines: number;
  removedLines: number;
}

export interface ProjectEditorSaveResult {
  document: ProjectEditorDocument;
  diff: ProjectEditorDiffResult;
  version: ProjectEditorVersionEntry;
  validation: ProjectEditorValidationResult;
}

export interface ProjectEditorSearchInput {
  projectId: string;
  query: string;
  caseSensitive?: boolean;
  regex?: boolean;
  formats?: ProjectEditorFormat[];
  pathPrefix?: string;
  maxResults?: number;
}

export interface ProjectEditorSearchMatch {
  relativePath: string;
  format: ProjectEditorFormat;
  line: number;
  column: number;
  lineText: string;
  matchText: string;
}

export interface ProjectEditorSearchResult {
  projectId: string;
  query: string;
  matches: ProjectEditorSearchMatch[];
  scannedFiles: number;
  truncated: boolean;
}

export interface ProjectEditorHistoryInput {
  projectId: string;
  relativePath: string;
}

export interface ProjectEditorRestoreInput {
  projectId: string;
  relativePath: string;
  versionId: string;
  expectedCurrentSha256: string;
  author?: string;
  summary?: string;
}

export interface ProjectEditorRestoreResult {
  document: ProjectEditorDocument;
  restoredVersion: ProjectEditorVersionEntry;
  newVersion: ProjectEditorVersionEntry;
  diff: ProjectEditorDiffResult;
}

export type ProjectEditorErrorCode =
  | 'invalid-input'
  | 'unsafe-path'
  | 'not-found'
  | 'too-large'
  | 'conflict'
  | 'validation-failed'
  | 'incompatible-store';

export class ProjectEditorError extends Error {
  readonly code: ProjectEditorErrorCode;
  readonly validation?: ProjectEditorValidationResult;

  constructor(code: ProjectEditorErrorCode, message: string, validation?: ProjectEditorValidationResult) {
    super(message);
    this.name = 'ProjectEditorError';
    this.code = code;
    this.validation = validation;
  }
}

export interface ProjectEditorApi {
  openDocument(input: ProjectEditorOpenInput): Promise<ProjectEditorDocument>;
  validateContent(input: { format: ProjectEditorFormat; content: string }): Promise<ProjectEditorValidationResult>;
  diffContent(input: { before: string; after: string; relativePath?: string }): Promise<ProjectEditorDiffResult>;
  saveDocument(input: ProjectEditorSaveInput): Promise<ProjectEditorSaveResult>;
  listHistory(input: ProjectEditorHistoryInput): Promise<ProjectEditorVersionEntry[]>;
  restoreVersion(input: ProjectEditorRestoreInput): Promise<ProjectEditorRestoreResult>;
  searchProject(input: ProjectEditorSearchInput): Promise<ProjectEditorSearchResult>;
}