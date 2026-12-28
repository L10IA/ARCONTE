export type ForgeCapabilityId = 'pdf-composer' | 'image-optimizer';

export type ForgeCapabilityStatus = 'draft' | 'sandbox-passed' | 'sandbox-failed' | 'active' | 'disabled';

export type ForgeSourceKind = 'built-in-forge' | 'user-request' | 'imported-untrusted';

export interface ForgeSandboxCheck {
  id: string;
  label: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

export interface ForgeSandboxResult {
  capabilityId: ForgeCapabilityId;
  version: string;
  packageSha256: string;
  ranAt: string;
  passed: boolean;
  sandboxDir: string;
  cleanedUp: boolean;
  checks: ForgeSandboxCheck[];
  summary: string;
}

export interface ForgeApprovalReceipt {
  capabilityId: ForgeCapabilityId;
  version: string;
  packageSha256: string;
  approvedAt: string;
  approvedBy: string;
}

export interface ForgeVersionSnapshot {
  version: string;
  packageSha256: string;
  description: string;
  limits: string[];
  createdAt: string;
  sourceKind: ForgeSourceKind;
  originNote: string;
  sandbox?: ForgeSandboxResult;
  approval?: ForgeApprovalReceipt;
}

export interface ForgeCapabilityRecord {
  id: ForgeCapabilityId;
  name: string;
  description: string;
  status: ForgeCapabilityStatus;
  sourceKind: ForgeSourceKind;
  originNote: string;
  activeVersion: string;
  packageSha256: string;
  limits: string[];
  versions: ForgeVersionSnapshot[];
  lastSandbox?: ForgeSandboxResult;
  approval?: ForgeApprovalReceipt;
  lastExecutedAt?: string;
  lastError?: string;
}

export type ForgeAuditAction =
  | 'request'
  | 'sandbox'
  | 'approve'
  | 'activate'
  | 'disable'
  | 'rollback'
  | 'execute'
  | 'blocked';

export interface ForgeAuditEvent {
  id: string;
  at: string;
  capabilityId: ForgeCapabilityId;
  actor: 'user' | 'agent' | 'system';
  action: ForgeAuditAction;
  version: string;
  detail: string;
}

export interface PdfPageInfo {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  rotate: number;
  textPreview: string;
}

export interface PdfInspectResult {
  path: string;
  sha256: string;
  sizeBytes: number;
  pdfVersion: string;
  pageCount: number;
  pages: PdfPageInfo[];
  hasEncryption: boolean;
  hasSignatures: boolean;
  hasAcroForm: boolean;
  declaredLimits: string[];
}

export type PdfComposeOperation = 'merge' | 'extract' | 'reorder';

export interface PdfPageSelection {
  sourceIndex: number;
  pages?: number[];
}

export interface PdfComposeRequest {
  operation: PdfComposeOperation;
  inputPaths: string[];
  outputPath: string;
  pages?: number[];
  selections?: PdfPageSelection[];
  actor?: 'user' | 'agent';
  projectRoot?: string;
}

export interface PdfInputReceipt {
  path: string;
  sha256Before: string;
  sha256After: string;
  pageCount: number;
  unchanged: boolean;
}

export interface PdfComposeResult {
  operation: PdfComposeOperation;
  outputPath: string;
  outputSha256: string;
  outputBytes: number;
  pageCount: number;
  inputReceipts: PdfInputReceipt[];
  preservedRotations: number[];
  warnings: string[];
  declaredLimits: string[];
}

export type ImageFormat = 'png' | 'jpeg' | 'webp';

export interface ImageInspectResult {
  path: string;
  sha256: string;
  sizeBytes: number;
  format: ImageFormat;
  width: number;
  height: number;
  hasAlpha: boolean;
}

export interface ImageOptimizeRequest {
  inputPath: string;
  outputPath?: string;
  targetFormat: ImageFormat;
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  backgroundHex?: string;
  actor?: 'user' | 'agent';
  projectRoot?: string;
}

export interface ImagePreviewResult {
  input: ImageInspectResult;
  targetFormat: ImageFormat;
  targetWidth: number;
  targetHeight: number;
  quality: number;
  backgroundHex: string;
  alphaFlattened: boolean;
  estimatedBytes: number;
  sizeDeltaBytes: number;
  savingsPercent: number;
  originalDataUrl: string;
  previewDataUrl: string;
  warnings: string[];
}

export interface ImageOptimizeResult {
  inputPath: string;
  inputSha256Before: string;
  inputSha256After: string;
  inputUnchanged: boolean;
  outputPath: string;
  outputSha256: string;
  format: ImageFormat;
  width: number;
  height: number;
  originalBytes: number;
  outputBytes: number;
  savingsPercent: number;
  quality: number;
  backgroundHex: string;
  alphaFlattened: boolean;
  originalDataUrl: string;
  outputDataUrl: string;
  warnings: string[];
}

export interface ForgeRequestInput {
  capabilityId: ForgeCapabilityId;
  sourceKind?: ForgeSourceKind;
  originNote?: string;
  version?: string;
  description?: string;
}

export interface ForgeApproveInput {
  capabilityId: ForgeCapabilityId;
  approvedBy?: string;
}

export interface ForgeToggleInput {
  capabilityId: ForgeCapabilityId;
  reason?: string;
}

export interface ForgeRollbackInput {
  capabilityId: ForgeCapabilityId;
  targetVersion?: string;
  reason?: string;
}

export interface ForgeSnapshot {
  statePath: string;
  updatedAt: string;
  capabilities: ForgeCapabilityRecord[];
  auditLog: ForgeAuditEvent[];
}

export interface ForgePickPathsInput {
  kind: 'pdf' | 'image' | 'save-pdf' | 'save-image';
  defaultName?: string;
}

export type ForgePreparation = { projectId: string } & (
  | { action: 'catalog' | 'inspect' }
  | { action: 'adapter' | 'csv'; id: string; version: string }
  | { action: 'export' | 'refresh'; receiptId: string }
);

export interface ForgePreparationReceipt {
  localAdapter?: 'csv' | 'crc' | null;
  receiptId: string;
  target: 'catalog' | 'isolated-json';
  id: string;
  version: string;
  sha256: string;
  sources: readonly { url: string; sha256: string }[];
  trust: 'no-key' | 'unsigned' | 'verified';
  keyIds: string[];
  savedName?: string;
}

export interface ForgeIsolationApi {
  preparePackage(input: ForgePreparation): Promise<ForgePreparationReceipt | null>;
  runIsolatedPackage(projectId: string, includeInput: boolean, receiptId: string): Promise<{ packageSha256: string; stdout: string } | null>;
  cancelIsolatedPackage(): Promise<boolean>;
}

export type ForgeExternalActor = 'desktop' | 'codex' | 'claude-code' | 'antigravity';

export interface ForgeExternalReview {
  id: string;
  name: string;
  version: string;
  action: string;
  origin: string;
  revision: string;
  license: string;
  licenseSha256: string;
  licenseNotice: string;
  licenseText: string;
  sourceSha256: string;
  packageSha256: string;
  qaPassed: boolean;
  qaInput: string;
  qaOutput: string;
  active: boolean;
  activationId: string | null;
  rollbackId: string | null;
  /** Lo fija Desktop al responder. Ausente o falso: la capacidad solo se invoca desde Desktop. */
  agentInvocation?: boolean;
}

/**
 * La invocación desde Codex, Claude Code y Antigravity queda fuera del producto hasta acreditarla
 * con los tres clientes reales y corregir sus plazos (dictamen del 25 de noviembre de 2026).
 * Solo se habilita en desarrollo, nunca en la aplicación empaquetada.
 */
/**
 * Presupuesto de un turno de agente que invoca una capacidad de FORJA. Cuenta desde el consentimiento
 * del usuario, nunca desde que se abre el diálogo. Debe cubrir el peor caso completo del clon aislado
 * (`FORGE_VM_TOTAL_DEADLINE_MS` en `forge-virtualbox.ts`: ejecución hasta stdout más apagado y
 * restauración en `finally`) más el margen del cliente nativo; una prueba de integración lo exige.
 * Lo usan el broker, la herramienta MCP y los tres clientes.
 */
export const forgeAgentTurnBudgetMs = 20 * 60_000;

export function forgeAgentInvocationEnabled(isPackaged: boolean, labFlag: string | undefined): boolean {
  return !isPackaged && labFlag === '1';
}

export interface ForgeExternalApi {
  reviewExternal(projectId: string): Promise<ForgeExternalReview>;
  qualifyExternal(projectId: string): Promise<void>;
  activateExternal(projectId: string, expectedHash: string): Promise<void>;
  rollbackExternal(projectId: string, rollbackId: string): Promise<void>;
  invokeExternal(projectId: string, activationId: string, provider: ForgeExternalActor, text: string): Promise<string>;
  cancelExternal(projectId: string): Promise<boolean>;
}

export interface ForgeApi {
  getSnapshot(): Promise<ForgeSnapshot>;
  requestCapability(input: ForgeRequestInput): Promise<ForgeSnapshot>;
  runSandboxTests(capabilityId: ForgeCapabilityId): Promise<{ snapshot: ForgeSnapshot; result: ForgeSandboxResult }>;
  approveAndActivate(input: ForgeApproveInput): Promise<ForgeSnapshot>;
  disableCapability(input: ForgeToggleInput): Promise<ForgeSnapshot>;
  rollbackCapability(input: ForgeRollbackInput): Promise<ForgeSnapshot>;
  inspectPdf(input: { path: string; projectRoot?: string; actor?: 'user' | 'agent' }): Promise<PdfInspectResult>;
  composePdf(input: PdfComposeRequest): Promise<PdfComposeResult>;
  inspectImage(input: { path: string; projectRoot?: string; actor?: 'user' | 'agent' }): Promise<ImageInspectResult>;
  previewImage(input: ImageOptimizeRequest): Promise<ImagePreviewResult>;
  optimizeImage(input: ImageOptimizeRequest): Promise<ImageOptimizeResult>;
  pickPaths?(input: ForgePickPathsInput): Promise<string[]>;
}
