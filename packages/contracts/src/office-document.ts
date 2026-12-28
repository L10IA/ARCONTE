export type OfficeDocumentFormat = 'docx' | 'xlsx' | 'pptx';

export type OfficeDocumentErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'invalid-state'
  | 'path-rejected'
  | 'unsupported-format'
  | 'stale-document'
  | 'corrupt-package';

export class OfficeDocumentError extends Error {
  readonly code: OfficeDocumentErrorCode;

  constructor(code: OfficeDocumentErrorCode, message: string) {
    super(message);
    this.name = 'OfficeDocumentError';
    this.code = code;
  }
}

export interface OfficeFidelitySpec {
  format: OfficeDocumentFormat;
  extensions: string[];
  supportedOperations: string[];
  preservedParts: string[];
  declaredLimits: string[];
}

export interface OfficeDocxContent {
  format: 'docx';
  paragraphs: string[];
}

export interface OfficeXlsxSheetView {
  name: string;
  partPath: string;
  cells: Record<string, string>;
}

export interface OfficeXlsxContent {
  format: 'xlsx';
  sheets: OfficeXlsxSheetView[];
}

export interface OfficePptxSlideView {
  slideNumber: number;
  partPath: string;
  texts: string[];
}

export interface OfficePptxContent {
  format: 'pptx';
  slides: OfficePptxSlideView[];
}

export type OfficeParsedContent =
  | OfficeDocxContent
  | OfficeXlsxContent
  | OfficePptxContent;

export interface OfficeOpenedDocument {
  projectId: string;
  relativePath: string;
  resolvedPath: string;
  format: OfficeDocumentFormat;
  sha256: string;
  sizeBytes: number;
  entryCount: number;
  hasMacros: boolean;
  hasDigitalSignatures: boolean;
  partHashes: Record<string, string>;
  content: OfficeParsedContent;
  fidelity: OfficeFidelitySpec;
}

export type OfficeEditOperation =
  | {
      kind: 'docx-replace-paragraph';
      paragraphIndex: number;
      text: string;
    }
  | {
      kind: 'docx-append-paragraph';
      text: string;
    }
  | {
      kind: 'xlsx-set-cell';
      sheetIndex?: number;
      cellRef: string;
      value: string;
    }
  | {
      kind: 'pptx-replace-text';
      slideNumber: number;
      textIndex: number;
      text: string;
    };

export interface OpenOfficeDocumentInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
}

export interface SaveOfficeDocumentInput {
  projectId: string;
  projectRoot: string;
  relativePath: string;
  expectedSha256: string;
  operations: OfficeEditOperation[];
  outputRelativePath?: string;
}

export interface OfficeSaveReceipt {
  saveId: string;
  projectId: string;
  sourceRelativePath: string;
  outputRelativePath: string;
  format: OfficeDocumentFormat;
  beforeSha256: string;
  afterSha256: string;
  backupPath: string;
  operationsApplied: number;
  preservedUntouchedParts: number;
  roundTripVerified: boolean;
  declaredLimits: string[];
  createdAt: string;
}
