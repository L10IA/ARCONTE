/**
 * Contratos para retención estructurada de logs y paquetes de soporte
 * revisables y aprobados explícitamente por el usuario.
 */
export const supportBundleSchemaVersion = 1 as const;

export const supportLogLevels = ['debug', 'info', 'warn', 'error'] as const;
export type SupportLogLevel = typeof supportLogLevels[number];

export interface SupportLogEntry {
  timestamp: string;
  level: SupportLogLevel;
  source: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface SupportRetentionPolicy {
  maxLogFiles: number;
  maxLogBytes: number;
  maxTraceAgeDays: number;
  maxArtifactBytes: number;
  maxTotalBytes?: number;
  maxEntryBytes?: number;
}

export interface SupportRetentionReport {
  scannedFiles: number;
  removedFiles: number;
  removedBytes: number;
  remainingFiles: number;
  remainingBytes: number;
  removedRelativePaths: string[];
}

export const supportBundleIncludeSections = [
  'logs',
  'traces',
  'diagnostics',
  'test-artifacts',
] as const;
export type SupportBundleIncludeSection = typeof supportBundleIncludeSections[number];

export interface PreviewSupportBundleInput {
  outputPath: string;
  includeSections?: SupportBundleIncludeSection[];
  retentionPolicy?: Partial<SupportRetentionPolicy>;
  notes?: string;
}

export interface SupportBundleRedactionSummary {
  totalRedactions: number;
  byCategory: Record<string, number>;
}

export interface SupportBundleFileManifestEntry {
  relativePath: string;
  section: SupportBundleIncludeSection;
  sizeBytes: number;
  sha256: string;
}

export interface SupportBundleFileExcerpt {
  relativePath: string;
  section: SupportBundleIncludeSection;
  previewText: string;
  truncated: boolean;
}

export interface SupportBundlePreview {
  schemaVersion: typeof supportBundleSchemaVersion;
  previewId: string;
  createdAt: string;
  outputPath: string;
  previewSha256: string;
  requiresUserReview: true;
  privacyDisclaimer: string;
  redactions: SupportBundleRedactionSummary;
  notes: string | null;
  files: SupportBundleFileManifestEntry[];
  fileExcerpts: SupportBundleFileExcerpt[];
  logExcerpt: SupportLogEntry[];
  includedLogCount: number;
  retentionApplied: SupportRetentionReport | null;
  warnings: string[];
}

export interface ExportSupportBundleInput {
  previewId: string;
  previewSha256: string;
  userReviewedAndApproved: boolean;
  destinationPath?: string;
}

export interface SupportBundlePayload {
  format: 'arconte-support-bundle';
  schemaVersion: typeof supportBundleSchemaVersion;
  exportedAt: string;
  previewId: string;
  approvedByUser: true;
  privacyDisclaimer?: string;
  redactions: SupportBundleRedactionSummary;
  notes: string | null;
  files: SupportBundleFileManifestEntry[];
  fileExcerpts?: SupportBundleFileExcerpt[];
  logExcerpt: SupportLogEntry[];
}

export interface ExportSupportBundleResult {
  exportedPath: string;
  bundleSha256: string;
  previewSha256: string;
  bytesWritten: number;
  redactions: SupportBundleRedactionSummary;
  payload: SupportBundlePayload;
}

export interface SupportBundleApi {
  applyRetention(policy?: Partial<SupportRetentionPolicy>): Promise<SupportRetentionReport>;
  previewSupportBundle(input: PreviewSupportBundleInput): Promise<SupportBundlePreview>;
  exportSupportBundle(input: ExportSupportBundleInput): Promise<ExportSupportBundleResult>;
}

export type SupportBundleErrorCode =
  | 'invalid-input'
  | 'review-required'
  | 'unsafe-path'
  | 'security-violation'
  | 'not-found'
  | 'incompatible-store';

export class SupportBundleError extends Error {
  readonly code: SupportBundleErrorCode;

  constructor(code: SupportBundleErrorCode, message: string) {
    super(message);
    this.name = 'SupportBundleError';
    this.code = code;
  }
}