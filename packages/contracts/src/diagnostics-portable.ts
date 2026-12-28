import type { ImportedMemoryAuthority } from './context-memory.ts';

/**
 * Diferenciador G (Diagnóstico y reparación de integraciones) y
 * Diferenciador H (Continuidad portable con revisión de patrones conocidos).
 */
export const diagnosticsPortableSchemaVersion = 1 as const;
export const diagnosticsPortableEncryptedSchemaVersion = 2 as const;

export const diagnosticToolIds = [
  'codex.exe',
  'claude.exe',
  'opencode.exe',
  'gemini',
  'agy.exe',
  'node',
  'git',
] as const;
export type DiagnosticToolId = typeof diagnosticToolIds[number];

export const integrationHealthStatuses = [
  'verified',
  'available-unverified',
  'unavailable',
  'needs-user-login',
  'degraded',
] as const;
export type IntegrationHealthStatus = typeof integrationHealthStatuses[number];

export interface GlobalShortcutStatus {
  accelerator: string;
  registered: boolean;
  detail: string;
}

export interface DiagnosticRepairStep {
  target: string;
  severity: 'info' | 'warning' | 'action-required';
  instruction: string;
}

export interface ToolDiagnosticEntry {
  id: DiagnosticToolId;
  executableName: string;
  status: IntegrationHealthStatus;
  executablePath: string | null;
  version: string | null;
  detail: string;
  repairSteps: string[];
}

export interface StoreDiagnosticEntry {
  id: string;
  relativePath: string;
  resolvedPath: string;
  present: boolean;
  sizeBytes: number | null;
  status: IntegrationHealthStatus;
  detail: string;
  repairSteps: string[];
}

export interface RunIntegrationDiagnosticsInput {
  repoRoot?: string;
}

export interface IntegrationDiagnosticReport {
  schemaVersion: typeof diagnosticsPortableSchemaVersion;
  checkedAt: string;
  readOnly: true;
  dataRoot: string;
  repoRoot: string | null;
  overallStatus: IntegrationHealthStatus;
  counts: Record<IntegrationHealthStatus, number>;
  tools: ToolDiagnosticEntry[];
  stores: StoreDiagnosticEntry[];
  globalShortcut: GlobalShortcutStatus | null;
  repairSteps: DiagnosticRepairStep[];
  summary: string;
}

export interface ExportPortableBundleInput {
  projectId: string;
  projectName: string;
  outputPath: string;
}

export interface PortableBundleSections {
  acpProjects: unknown[];
  acpTasks: unknown[];
  codexRuns: unknown[];
  cliAgentRuns: unknown[];
  contextConversations: unknown[];
  workflowStudioRuns: unknown[];
  deliverables: unknown[];
  profileAssignments: unknown[];
  demonstrations: unknown[];
  qaPlans: unknown[];
  workQueueItems: unknown[];
}

export interface PortableDataInventoryEntry {
  section: keyof PortableBundleSections;
  sourceStore: string;
  itemCount: number;
  byteSize: number;
  sha256: string;
}

export interface PortableDataInventory {
  included: PortableDataInventoryEntry[];
  excluded: Array<{ category: string; reason: string }>;
}

export interface PortableBundle {
  format: 'arconte-portable-bundle';
  schemaVersion: typeof diagnosticsPortableSchemaVersion;
  exportedAt: string;
  projectId: string;
  projectName: string;
  authority: ImportedMemoryAuthority;
  redactionCount: number;
  redactionSummary: Record<string, number>;
  sections: PortableBundleSections;
  inventory: PortableDataInventory;
  bundleSha256: string;
}

export interface ExportPortableBundleResult {
  outputPath: string;
  bundleSha256: string;
  redactionCount: number;
  redactionSummary: Record<string, number>;
  authority: ImportedMemoryAuthority;
  itemCounts: Record<string, number>;
  inventory: PortableDataInventory;
  bundle: PortableBundle;
}

export interface ExportEncryptedPortableBundleInput extends ExportPortableBundleInput {
  passphrase: string;
}

export interface EncryptedPortableBundle {
  format: 'arconte-encrypted-portable-bundle';
  schemaVersion: typeof diagnosticsPortableSchemaVersion | typeof diagnosticsPortableEncryptedSchemaVersion;
  kdf: 'scrypt';
  cipher: 'aes-256-gcm';
  kdfParams: { N: number; r: number; p: number };
  salt: string;
  iv: string;
  authTag: string;
  bundleSha256: string;
  ciphertextSha256: string;
  ciphertext: string;
}

export type ExportEncryptedPortableBundleResult = Omit<ExportPortableBundleResult, 'bundle'> & {
  ciphertextSha256: string;
};

export interface ImportPortableBundleInput {
  bundlePath: string;
  targetDataRoot: string;
  passphrase?: string;
  confirmImport: true;
}

export interface PortableRevalidationItem {
  item: string;
  reason: string;
}

export interface ImportPortableBundleResult {
  encrypted: boolean;
  imported: true;
  importedPath: string;
  authority: ImportedMemoryAuthority;
  canAuthorizeActions: false;
  agentTriggered: false;
  itemCounts: Record<string, number>;
  inventory: PortableDataInventory;
  revalidationRequired: PortableRevalidationItem[];
}

export const authorizedRepairActionIds = [
  'clear-corrupt-diagnostics-cache',
] as const;
export type AuthorizedRepairActionId = typeof authorizedRepairActionIds[number];

export interface ExecuteAuthorizedRepairActionInput {
  actionId: AuthorizedRepairActionId;
  authorized: boolean;
  targetStoreId?: string;
}

export interface AuthorizedRepairReceipt {
  receiptId: string;
  actionId: AuthorizedRepairActionId;
  authorized: true;
  executedAt: string;
  dataRoot: string;
  outcome: 'created' | 'unchanged' | 'checked' | 'backed-up';
  changedPaths: string[];
  stores: StoreDiagnosticEntry[];
  backupPath: string | null;
  detail: string;
}

export interface PortableBundleSecretHit {
  location: string;
  kind: string;
}

export interface PortableBundleVerificationResult {
  bundlePath: string;
  encrypted: boolean;
  valid: boolean;
  schemaValid: boolean;
  integrityValid: boolean;
  secretsClean: boolean;
  expectedSha256: string | null;
  actualSha256: string | null;
  authority: ImportedMemoryAuthority | null;
  secretHits: PortableBundleSecretHit[];
  errors: string[];
  detail: string;
}

export interface PortableImportPreview {
  bundlePath: string;
  encrypted: boolean;
  revalidationRequired: PortableRevalidationItem[];
  valid: boolean;
  canImport: boolean;
  authority: ImportedMemoryAuthority;
  canAuthorizeActions: false;
  agentTriggered: false;
  projectId: string | null;
  projectName: string | null;
  exportedAt: string | null;
  bundleSha256: string | null;
  redactionCount: number;
  counts: Record<string, number>;
  inventory: PortableDataInventory | null;
  errors: string[];
  warnings: string[];
}

export interface PortableExportRecord {
  exportedAt: string;
  projectId: string;
  projectName: string;
  outputPath: string;
  bundleSha256: string;
  redactionCount: number;
}

export interface DiagnosticsPortableSnapshot {
  schemaVersion: typeof diagnosticsPortableSchemaVersion;
  statePath: string;
  updatedAt: string | null;
  lastDiagnostics: IntegrationDiagnosticReport | null;
  recentExports: PortableExportRecord[];
  globalShortcut: GlobalShortcutStatus | null;
}

export interface PortableInspectionOptions {
  passphrase?: string;
  targetDataRoot?: string;
}

export interface DiagnosticsPortableApi {
  getSnapshot(): Promise<DiagnosticsPortableSnapshot>;
  runIntegrationDiagnostics(input?: RunIntegrationDiagnosticsInput): Promise<IntegrationDiagnosticReport>;
  exportPortableBundle(input: ExportPortableBundleInput): Promise<ExportPortableBundleResult>;
  exportEncryptedPortableBundle(input: ExportEncryptedPortableBundleInput): Promise<ExportEncryptedPortableBundleResult>;
  verifyPortableBundle(bundlePath: string, options?: PortableInspectionOptions): Promise<PortableBundleVerificationResult>;
  previewPortableImport(bundlePath: string, options?: PortableInspectionOptions): Promise<PortableImportPreview>;
  importPortableBundle(input: ImportPortableBundleInput): Promise<ImportPortableBundleResult>;
  executeAuthorizedRepairAction(input: ExecuteAuthorizedRepairActionInput): Promise<AuthorizedRepairReceipt>;
}

export type DiagnosticsPortableLocalApi = DiagnosticsPortableApi;

export type DiagnosticsPortableErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'unsafe-source'
  | 'security-violation'
  | 'incompatible-store';

export class DiagnosticsPortableError extends Error {
  readonly code: DiagnosticsPortableErrorCode;
  constructor(code: DiagnosticsPortableErrorCode, message: string) {
    super(message);
    this.name = 'DiagnosticsPortableError';
    this.code = code;
  }
}
