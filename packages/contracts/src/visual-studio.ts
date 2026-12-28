import type { ImageFormat } from './forge.ts';

/**
 * Fase 2C — Estudio Visual ARCONTE:
 * - #6 Galería e historial de imágenes con versiones SHA-256
 * - #4 Comentarios visuales / anotaciones ancladas por assetSha256
 * - #12 Revisión visual y accesibilidad WCAG 2.1 honesta (incluye 'undeterminable')
 */
export const visualStudioSchemaVersion = 1 as const;

export const visualImageExtensions = ['.png', '.jpg', '.jpeg', '.webp'] as const;
export const visualAuditExtensions = ['.html', '.htm', '.css', '.tsx', '.jsx'] as const;

export const visualAnnotationTargetKinds = ['image', 'page'] as const;
export type VisualAnnotationTargetKind = typeof visualAnnotationTargetKinds[number];

export const visualAnnotationSeverities = ['info', 'warning', 'error'] as const;
export type VisualAnnotationSeverity = typeof visualAnnotationSeverities[number];

export const visualAnnotationStatuses = ['open', 'resolved'] as const;
export type VisualAnnotationStatus = typeof visualAnnotationStatuses[number];

export const visualAuditRuleSeverities = ['error', 'warning', 'info', 'undeterminable'] as const;
export type VisualAuditFindingSeverity = typeof visualAuditRuleSeverities[number];

export const visualAuditRuleIds = [
  'img-missing-alt',
  'button-empty-label',
  'input-missing-label',
  'heading-order-skip',
  'missing-lang-attr',
  'missing-reduced-motion',
  'wcag-contrast-fail',
  'wcag-contrast-undeterminable',
  'image-oversize-weight',
  'file-too-large',
  'audit-limit-reached',
  'asset-missing',
  'audit-target-unreadable',
] as const;
export type VisualAuditRuleId = typeof visualAuditRuleIds[number];

export const visualStudioLimits = {
  maxImageBytes: 40 * 1024 * 1024,
  maxAuditFileBytes: 512 * 1024,
  maxScanImagesDefault: 120,
  maxAuditFiles: 60,
  maxAnnotationsPerProject: 200,
  maxCommentChars: 1000,
  maxOversizeImageBytes: 2 * 1024 * 1024,
  maxOversizeDimensionPx: 4096,
} as const;

export interface VisualImageVersion {
  version: number;
  sha256: string;
  sizeBytes: number;
  format: ImageFormat;
  width: number;
  height: number;
  hasAlpha: boolean;
  parentVersion: number | null;
  parentSha256: string | null;
  provenance: string;
  notes: string | null;
  recordedAt: string;
}

export interface VisualImageAsset {
  id: string;
  projectId: string;
  assetKey: string;
  relativePath: string;
  currentVersion: number;
  currentSha256: string;
  format: ImageFormat;
  width: number;
  height: number;
  sizeBytes: number;
  hasAlpha: boolean;
  versions: VisualImageVersion[];
  createdAt: string;
  updatedAt: string;
}

export interface DelegatedImageGenerationStatus {
  status: 'available-via-codex-desktop' | 'unavailable';
  reason: string;
  usesBilledApi: false;
}

export interface ScanProjectImagesInput {
  projectId: string;
  maxFiles?: number;
}

export interface ScanProjectImagesResult {
  projectId: string;
  scannedFiles: number;
  newAssets: number;
  newVersions: number;
  unchangedAssets: number;
  skippedFiles: { relativePath: string; reason: string }[];
  assets: VisualImageAsset[];
  snapshot: VisualStudioSnapshot;
}

export interface RegisterImageVersionInput {
  projectId: string;
  relativePath: string;
  assetKey?: string;
  provenance: string;
  notes?: string;
  parentVersion?: number;
}

export interface RegisterImageVersionResult {
  asset: VisualImageAsset;
  version: VisualImageVersion;
  deduplicated: boolean;
  snapshot: VisualStudioSnapshot;
}

export interface AddVisualAnnotationInput {
  projectId: string;
  targetKind: VisualAnnotationTargetKind;
  targetRef: string;
  assetSha256?: string;
  xPct: number;
  yPct: number;
  author: string;
  comment: string;
  severity: VisualAnnotationSeverity;
}

export interface ResolveVisualAnnotationInput {
  annotationId: string;
  resolvedBy: string;
  resolutionNote?: string;
}

export interface ReopenVisualAnnotationInput {
  annotationId: string;
}

export interface VisualAnnotation {
  id: string;
  projectId: string;
  targetKind: VisualAnnotationTargetKind;
  targetRef: string;
  assetSha256: string;
  xPct: number;
  yPct: number;
  author: string;
  comment: string;
  severity: VisualAnnotationSeverity;
  status: VisualAnnotationStatus;
  stale: boolean;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}

export interface WcagContrastResult {
  foreground: string;
  background: string;
  ratio: number;
  aaNormal: boolean;
  aaLarge: boolean;
  aaaNormal: boolean;
  aaaLarge: boolean;
}

export interface VisualAuditColorPairInput {
  label?: string;
  foreground: string;
  background: string;
}

export interface RunVisualA11yAuditInput {
  projectId: string;
  relativePaths?: readonly string[];
  colorPairs?: readonly VisualAuditColorPairInput[];
}

export interface VisualAuditFinding {
  id: string;
  file: string;
  line: number;
  ruleId: VisualAuditRuleId;
  severity: VisualAuditFindingSeverity;
  message: string;
}

export interface VisualA11yAuditReport {
  id: string;
  projectId: string;
  auditedAt: string;
  filesAnalyzed: number;
  imagesChecked: number;
  colorPairsChecked: number;
  status: 'pass' | 'needs-fixes' | 'undeterminable' | 'no-targets';
  counts: {
    errors: number;
    warnings: number;
    info: number;
    undeterminable: number;
    passedChecks: number;
  };
  findings: VisualAuditFinding[];
  contrastResults: WcagContrastResult[];
  summary: string;
}

export interface VisualStudioSnapshot {
  schemaVersion: typeof visualStudioSchemaVersion;
  statePath: string;
  updatedAt: string | null;
  delegatedImageGenerationStatus: DelegatedImageGenerationStatus;
  assets: VisualImageAsset[];
  annotations: VisualAnnotation[];
  audits: VisualA11yAuditReport[];
}

export interface GetAssetThumbnailInput {
  projectId: string;
  assetId: string;
  maxDimension?: number;
}

export interface GetAssetThumbnailResult {
  assetId: string;
  dataUrl: string;
  width: number;
  height: number;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
}

export const apiImageProtocols = ['auto', 'openrouter-chat', 'openai-images'] as const;
export type ApiImageProtocol = typeof apiImageProtocols[number];
export type ResolvedApiImageProtocol = Exclude<ApiImageProtocol, 'auto'>;

export const apiImageSizes = ['1024x1024', '1536x1024', '1024x1536', '1792x1024', '1024x1792'] as const;
export type ApiImageSize = typeof apiImageSizes[number];

export const apiImageAspectRatios = ['1:1', '16:9', '9:16', '4:3', '3:4'] as const;
export type ApiImageAspectRatio = typeof apiImageAspectRatios[number];

export interface GenerateApiImageInput {
  projectId: string;
  connectionId: string;
  model: string;
  prompt: string;
  relativePath?: string;
  assetKey?: string;
  protocol?: ApiImageProtocol;
  size?: ApiImageSize;
  aspectRatio?: ApiImageAspectRatio;
  notes?: string;
  acknowledgeExternalBilling?: boolean;
}

export interface GenerateApiImageResult {
  snapshot: VisualStudioSnapshot;
  asset: VisualImageAsset;
  version: VisualImageVersion;
  status: 'created' | 'new-version' | 'unchanged';
  relativePath: string;
  model: string;
  protocolUsed: ResolvedApiImageProtocol;
  host: string;
  dataLeavesDevice: boolean;
  revisedPrompt: string | null;
}

export interface GenerateCodexImageInput {
  projectId: string;
  prompt: string;
  model?: string;
  relativePath?: string;
  assetKey?: string;
  notes?: string;
}

export interface GenerateCodexImageResult {
  snapshot: VisualStudioSnapshot;
  asset: VisualImageAsset;
  version: VisualImageVersion;
  status: 'created' | 'new-version' | 'unchanged';
  relativePath: string;
  model: string;
  cliVersion: string;
  usesBilledApi: false;
  revisedPrompt: string | null;
  generationId: string | null;
}

/**
 * Ruta de generación de imagen elegida por ARCONTE.
 * - `codex-subscription`: suscripción de Codex del usuario, sin API facturada.
 * - `user-api`: conexión API configurada por el propio usuario (con su llave).
 */
export type VisualImageRouteKind = 'codex-subscription' | 'user-api';

/** Preferencia explícita del usuario para la ruta por API (ADR-0008: nunca implícita ni facturada en silencio). */
export interface GenerateAutoImageApiPreference {
  connectionId: string;
  model: string;
  protocol?: ApiImageProtocol;
  acknowledgeExternalBilling?: boolean;
}

export interface GenerateAutoImageInput {
  projectId: string;
  prompt: string;
  relativePath?: string;
  aspectRatio?: ApiImageAspectRatio;
  size?: ApiImageSize;
  assetKey?: string;
  notes?: string;
  preferredRoute?: VisualImageRouteKind;
  codexModel?: string;
  apiPreference?: GenerateAutoImageApiPreference;
  allowBilledApiFallback?: boolean;
  /**
   * Solo crear archivos nuevos: si ya existe un archivo en la ruta pedida (con cualquier extensión de imagen),
   * se rechaza antes de generar. Lo usa el puente de los agentes para que un turno no sobrescriba imágenes del proyecto.
   */
  createOnly?: boolean;
}

/** Registro saneado de cada ruta considerada: sin credenciales, prompts ni base64. */
export interface GenerateAutoImageAttempt {
  route: VisualImageRouteKind;
  model: string | null;
  status: 'succeeded' | 'skipped' | 'failed';
  reason: string | null;
}

export interface GenerateAutoImageResult {
  snapshot: VisualStudioSnapshot;
  asset: VisualImageAsset;
  version: VisualImageVersion;
  status: 'created' | 'new-version' | 'unchanged';
  relativePath: string;
  routeUsed: VisualImageRouteKind;
  model: string;
  usesBilledApi: boolean;
  revisedPrompt: string | null;
  attempts: GenerateAutoImageAttempt[];
}

export interface VisualStudioApi {
  getSnapshot(projectId?: string): Promise<VisualStudioSnapshot>;
  scanProjectImages(input: ScanProjectImagesInput): Promise<ScanProjectImagesResult>;
  registerImageVersion(input: RegisterImageVersionInput): Promise<RegisterImageVersionResult>;
  generateImageViaApi(input: GenerateApiImageInput): Promise<GenerateApiImageResult>;
  generateImageViaCodex(input: GenerateCodexImageInput): Promise<GenerateCodexImageResult>;
  getAssetThumbnail(input: GetAssetThumbnailInput): Promise<GetAssetThumbnailResult>;
  addAnnotation(input: AddVisualAnnotationInput): Promise<VisualStudioSnapshot>;
  resolveAnnotation(input: ResolveVisualAnnotationInput): Promise<VisualStudioSnapshot>;
  reopenAnnotation(input: ReopenVisualAnnotationInput): Promise<VisualStudioSnapshot>;
  runVisualA11yAudit(input: RunVisualA11yAuditInput): Promise<VisualA11yAuditReport>;
}

export type VisualStudioErrorCode =
  | 'invalid-input'
  | 'project-not-found'
  | 'not-found'
  | 'unsafe-source'
  | 'unsupported-format'
  | 'payload-too-large'
  | 'limit-exceeded'
  | 'integrity-mismatch'
  | 'incompatible-store'
  | 'provider-error'
  | 'not-configured';

export class VisualStudioError extends Error {
  readonly code: VisualStudioErrorCode;
  constructor(code: VisualStudioErrorCode, message: string) {
    super(message);
    this.name = 'VisualStudioError';
    this.code = code;
  }
}

function normalizeSixDigitHex(raw: string, label: string): [string, number, number, number] {
  if (typeof raw !== 'string') {
    throw new VisualStudioError('invalid-input', `Color ${label} inválido.`);
  }
  const trimmed = raw.trim().toLowerCase();
  const shortMatch = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(trimmed);
  if (shortMatch) {
    const rHex = shortMatch[1]! + shortMatch[1]!;
    const gHex = shortMatch[2]! + shortMatch[2]!;
    const bHex = shortMatch[3]! + shortMatch[3]!;
    return [
      `#${rHex}${gHex}${bHex}`,
      Number.parseInt(rHex, 16),
      Number.parseInt(gHex, 16),
      Number.parseInt(bHex, 16),
    ];
  }
  const fullMatch = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(trimmed);
  if (fullMatch) {
    return [
      `#${fullMatch[1]!}${fullMatch[2]!}${fullMatch[3]!}`,
      Number.parseInt(fullMatch[1]!, 16),
      Number.parseInt(fullMatch[2]!, 16),
      Number.parseInt(fullMatch[3]!, 16),
    ];
  }
  throw new VisualStudioError(
    'invalid-input',
    `Color ${label} debe ser hexadecimal #RGB o #RRGGBB (recibido: ${raw}).`,
  );
}

function linearizeSrgbChannel(channelByte: number): number {
  const srgb = channelByte / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * linearizeSrgbChannel(r) +
    0.7152 * linearizeSrgbChannel(g) +
    0.0722 * linearizeSrgbChannel(b)
  );
}

/** Calcula la relación de contraste WCAG 2.1 exacta usando luminancia relativa sRGB. */
export function computeWcagContrastRatio(fgHex: string, bgHex: string): WcagContrastResult {
  const [foreground, fgR, fgG, fgB] = normalizeSixDigitHex(fgHex, 'foreground');
  const [background, bgR, bgG, bgB] = normalizeSixDigitHex(bgHex, 'background');
  const l1 = relativeLuminance(fgR, fgG, fgB);
  const l2 = relativeLuminance(bgR, bgG, bgB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  const rawRatio = (lighter + 0.05) / (darker + 0.05);
  const ratio = Number(rawRatio.toFixed(2));
  return {
    foreground,
    background,
    ratio,
    aaNormal: rawRatio >= 4.5,
    aaLarge: rawRatio >= 3.0,
    aaaNormal: rawRatio >= 7.0,
    aaaLarge: rawRatio >= 4.5,
  };
}
