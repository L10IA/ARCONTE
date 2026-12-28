import type { VisualImageAsset } from './visual-studio.ts';
import type { PrototypeContent, PrototypeStudio } from './lienzo-prototype.ts';

/**
 * Contratos de LIENZO — Estudio creativo independiente de ARCONTE 1.0 (ADR 0010).
 * Documento declarativo JSON (sin código ejecutable), operaciones atómicas con
 * undo/redo y soporte para edición en vivo por humanos y agentes.
 */
export const lienzoSchemaVersion = 1 as const;

export const lienzoModes = ['canvas', 'code', 'video'] as const;
export type LienzoMode = typeof lienzoModes[number];

export const lienzoTools = [
  'select',
  'hand',
  'frame',
  'rect',
  'ellipse',
  'line',
  'arrow',
  'text',
  'image',
] as const;
export type LienzoTool = typeof lienzoTools[number];

export const lienzoNodeKinds = ['rect', 'ellipse', 'line', 'arrow', 'text', 'image', 'button'] as const;
export type LienzoNodeKind = typeof lienzoNodeKinds[number];

export const lienzoButtonVariants = ['primary', 'secondary', 'outline', 'text', 'icon-only'] as const;
export type LienzoButtonVariant = typeof lienzoButtonVariants[number];

export const lienzoExportTargets = ['html-css', 'react-tailwind'] as const;
export type LienzoExportTarget = typeof lienzoExportTargets[number];

export const lienzoVideoTrackKinds = ['video', 'audio', 'text', 'graphics'] as const;
export type LienzoVideoTrackKind = typeof lienzoVideoTrackKinds[number];

export const lienzoActors = ['user', 'claude-code', 'codex', 'antigravity'] as const;
export type LienzoActor = typeof lienzoActors[number];

export const lienzoConnectorKinds = ['elevenlabs', 'higgsfield', 'figma', 'canva'] as const;
export type LienzoConnectorKind = typeof lienzoConnectorKinds[number];

export const lienzoLimits = {
  maxDocumentsPerProject: 80,
  maxFramesPerDocument: 64,
  maxNodesPerDocument: 600,
  maxTokensPerDocument: 120,
  maxTracksPerDocument: 24,
  maxClipsPerDocument: 300,
  maxOpsPerBatch: 64,
  maxUndoEntries: 50,
  /** Lotes recientes que se conservan para reconciliar `baseRevision` atrasadas. */
  maxRevisionLogEntries: 200,
  maxTouchedIdsPerKind: 600,
  /** Duración máxima de un bloqueo de pista o clip (24 h). */
  maxLeaseMs: 86_400_000,
  maxTextChars: 2000,
  maxNameChars: 120,
  maxPathChars: 260,
} as const;

export interface LienzoFrame {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  background: string;
  gridColumns?: number;
}

export interface LienzoNodeStyle {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
  opacity?: number;
  fontSize?: number;
  fontWeight?: number;
  textAlign?: 'left' | 'center' | 'right';
}

export interface LienzoNode {
  id: string;
  frameId: string | null;
  kind: LienzoNodeKind;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  imageRelativePath?: string;
  imageSha256?: string;
  /** SHA-256 de la imagen original antes del primer retoque; se conserva en retoques sucesivos. */
  originalImageSha256?: string;
  /** Huella del último retoque aplicado con `retouch-image`. */
  lastRetouch?: LienzoRetouchRecord;
  buttonVariant?: LienzoButtonVariant;
  /** Nombre accesible; obligatorio cuando `buttonVariant === 'icon-only'`. */
  accessibleName?: string;
  /** Destino relativo (`/ruta`, `pagina.html`) o ancla (`#seccion`); nunca esquemas como `javascript:` o `data:`. */
  buttonHref?: string;
  style?: LienzoNodeStyle;
  locked?: boolean;
  hidden?: boolean;
}

export interface LienzoRetouchRecord {
  sourceSha256: string;
  maskSha256: string;
  patchSha256: string;
  instruction?: string;
}

export function lienzoNodeAccessibleName(node: Pick<LienzoNode, 'kind' | 'name' | 'text' | 'accessibleName'>): string {
  const name = node.accessibleName ?? node.name;
  if (node.kind !== 'text' && node.kind !== 'button') return name;
  const visibleText = node.text ?? node.name;
  return !visibleText || name.includes(visibleText) ? name : `${name}: ${visibleText}`;
}

/** Elementos que un lote toca; se usa para reconciliar lotes concurrentes. */
export interface LienzoTouchedTargets {
  frameIds?: string[];
  nodeIds?: string[];
  trackIds?: string[];
  clipIds?: string[];
  tokenIds?: string[];
}

export interface LienzoDesignToken {
  id: string;
  name: string;
  category: 'color' | 'typography' | 'spacing';
  value: string;
}

export interface LienzoVideoTrack {
  id: string;
  kind: LienzoVideoTrackKind;
  name: string;
  muted?: boolean;
  locked?: boolean;
  lockedBy?: LienzoActor | null;
  /** ISO 8601. El bloqueo solo está activo mientras `leaseUntil` sea futuro. */
  leaseUntil?: string | null;
}

export interface LienzoVideoClip {
  id: string;
  trackId: string;
  label: string;
  startSec: number;
  durationSec: number;
  assetRelativePath?: string;
  assetSha256?: string;
  text?: string;
  lockedBy?: LienzoActor | null;
  leaseUntil?: string | null;
}

export interface LienzoViewport {
  panX: number;
  panY: number;
  zoom: number;
  gridSize: number;
  snapToGrid: boolean;
}

export interface LienzoDocument {
  schemaVersion: typeof lienzoSchemaVersion;
  id: string;
  projectId: string;
  name: string;
  revision: number;
  lastActor: LienzoActor;
  viewport: LienzoViewport;
  frames: LienzoFrame[];
  nodes: LienzoNode[];
  tokens: LienzoDesignToken[];
  tracks: LienzoVideoTrack[];
  clips: LienzoVideoClip[];
  canUndo: boolean;
  canRedo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LienzoDocumentSummary {
  id: string;
  projectId: string;
  name: string;
  revision: number;
  lastActor: LienzoActor;
  frameCount: number;
  nodeCount: number;
  clipCount: number;
  updatedAt: string;
}

export type LienzoOperation =
  | { type: 'add-frame'; frame: Omit<LienzoFrame, 'id'> & { id?: string } }
  | { type: 'update-frame'; frameId: string; patch: Partial<Omit<LienzoFrame, 'id'>> }
  | { type: 'delete-frame'; frameId: string }
  | { type: 'add-node'; node: Omit<LienzoNode, 'id'> & { id?: string } }
  | { type: 'update-node'; nodeId: string; patch: Partial<Omit<LienzoNode, 'id' | 'kind'>> }
  | { type: 'delete-node'; nodeId: string }
  | { type: 'upsert-token'; token: Omit<LienzoDesignToken, 'id'> & { id?: string } }
  | { type: 'add-track'; track: Omit<LienzoVideoTrack, 'id'> & { id?: string } }
  | { type: 'update-track'; trackId: string; patch: Partial<Omit<LienzoVideoTrack, 'id' | 'kind'>> }
  | { type: 'add-clip'; clip: Omit<LienzoVideoClip, 'id'> & { id?: string } }
  | { type: 'update-clip'; clipId: string; patch: Partial<Omit<LienzoVideoClip, 'id' | 'trackId'>> }
  | { type: 'delete-clip'; clipId: string }
  | { type: 'update-viewport'; patch: Partial<LienzoViewport> }
  | {
      type: 'retouch-image';
      nodeId: string;
      maskSha256: string;
      /** SHA-256 del archivo resultante guardado en `resultRelativePath`. */
      patchSha256: string;
      /** SHA-256 de la imagen sobre la que se retocó; debe coincidir con la imagen vigente del nodo. */
      sourceSha256: string;
      resultRelativePath: string;
      instruction?: string;
    };

export interface CreateLienzoDocumentInput {
  projectId: string;
  name: string;
  initialFrame?: { name: string; width: number; height: number };
}

export interface ApplyLienzoOperationsInput {
  projectId: string;
  documentId: string;
  actor?: LienzoActor;
  operations: LienzoOperation[];
  /**
   * Comparación estricta: si la revisión actual no es exactamente esta, el lote
   * se rechaza con `conflict` sin intentar reconciliar.
   */
  expectedRevision?: number;
  /**
   * Revisión sobre la que el actor preparó el lote. Si el documento avanzó, el
   * lote se reconcilia automáticamente cuando lo tocado es disjunto de los lotes
   * intermedios; si colisiona, se rechaza con `conflict` sin sobrescribir.
   */
  baseRevision?: number;
  /** Elementos adicionales que el actor declara haber leído o tocado (se suman a lo derivado). */
  touched?: LienzoTouchedTargets;
}

export interface LienzoDocumentRefInput {
  projectId: string;
  documentId: string;
}

export interface LienzoChangeEvent {
  projectId: string;
  documentId: string;
  revision: number;
  actor: LienzoActor;
  kind: 'created' | 'operations' | 'undo' | 'redo' | 'deleted' | 'conflict';
  updatedAt: string;
  touched?: LienzoTouchedTargets;
}

export interface LienzoBlenderScene {
  id: string;
  name: string;
}

export interface LienzoBlenderSceneRef {
  projectId: string;
  sceneId: string;
}

export interface LienzoBlenderFrame {
  id: string;
  frame: number;
  width: number;
  height: number;
  previewUrl: string;
}

export interface CompileLienzoDocumentInput {
  projectId: string;
  documentId: string;
  target: LienzoExportTarget;
  frameId?: string | null;
  componentName?: string;
}

export interface LienzoCompiledFile {
  path: string;
  language: 'html' | 'css' | 'tsx' | 'markdown';
  content: string;
  sha256: string;
}

export interface LienzoCompileWarning {
  code: 'missing-image-asset' | 'orphan-node' | 'empty-frame' | 'sanitized-preview';
  message: string;
  nodeId?: string;
  frameId?: string;
}

export interface LienzoCompileResult {
  documentId: string;
  documentName: string;
  revision: number;
  target: LienzoExportTarget;
  frameIds: string[];
  files: LienzoCompiledFile[];
  previewHtml: string;
  previewSha256: string;
  bundleSha256: string;
  warnings: LienzoCompileWarning[];
}

export interface OpenLienzoIsolatedPreviewInput {
  projectId: string;
  documentId: string;
  target?: LienzoExportTarget;
  frameId?: string | null;
  width?: number;
  height?: number;
}

export type LienzoConnectorAuthMode = 'api-key' | 'pat' | 'oauth-pkce';

export interface LienzoConnectorPublicMeta {
  provider: LienzoConnectorKind;
  label: string;
  authMode: LienzoConnectorAuthMode;
  scopes: string[];
  updatedAt: string;
  expiresAt?: string | null;
  hasSecret: boolean;
}

export interface SetLienzoConnectorSecretInput {
  provider: LienzoConnectorKind;
  label?: string;
  authMode: LienzoConnectorAuthMode;
  secret: string;
  scopes?: string[];
  expiresAt?: string | null;
}

export interface LienzoElevenLabsSpeechInput {
  projectId: string;
  documentId: string;
  voiceId: string;
  text: string;
  modelId?: string;
  consent: {
    confirmed: true;
    estimatedCostLabel: string;
    maxCredits?: number;
    userConfirmedAt: string;
  };
}

export interface LienzoFigmaImportInput {
  projectId: string;
  documentId: string;
  fileKey: string;
  nodeId: string;
  format?: 'png' | 'svg';
  scale?: number;
}

export interface LienzoCanvaImportInput {
  projectId: string;
  documentId: string;
  designId: string;
  exportUrl?: string;
  format?: 'png' | 'mp4';
}

export interface LienzoElevenLabsSfxInput {
  projectId: string;
  documentId: string;
  text: string;
  durationSec: number;
  consent: {
    confirmed: true;
    estimatedCostLabel: string;
    maxCredits?: number;
    userConfirmedAt: string;
  };
}

export interface LienzoHiggsfieldSubmitInput {
  prompt: string;
  consent: {
    confirmed: true;
    estimatedCostLabel: string;
    maxCredits?: number;
    userConfirmedAt: string;
  };
}

export interface LienzoHiggsfieldJob {
  jobId: string;
  provider: 'higgsfield';
  status: 'queued' | 'running' | 'completed' | 'failed';
  promptHash: string;
  consentReceipt: { estimatedCostLabel: string; userConfirmedAt: string };
  createdAt: string;
  remoteStatusUrl?: string;
}

export interface LienzoHiggsfieldPollInput {
  jobId: string;
  consent: {
    confirmed: true;
    estimatedCostLabel: string;
    maxCredits?: number;
    userConfirmedAt: string;
  };
}

export interface LienzoHiggsfieldPollResult {
  jobId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  outputUrl?: string;
  durationSec?: number;
  errorMessage?: string;
}

export interface LienzoStartOAuthPkceInput {
  provider: 'figma' | 'canva';
  clientId: string;
  scopes?: string[];
}

export interface LienzoLiveMcpSession {
  sessionId: string;
  projectId: string;
  actor: Exclude<LienzoActor, 'user'>;
  port: number;
  active: boolean;
  startedAt: string;
}

export interface LienzoRetouchImageNodeInput {
  projectId: string;
  documentId: string;
  nodeId: string;
  maskPngBase64: string;
  patchPngBase64?: string;
  fillHex?: string;
  instruction: string;
  pinNotes?: string[];
  dataLeavesDevice?: boolean;
  acknowledgeExternalBilling?: boolean;
}

export interface LienzoRetouchImageNodeResult {
  document: LienzoDocument;
  resultRelativePath: string;
  sourceSha256: string;
  maskSha256: string;
  patchSha256: string;
}

export interface LienzoFfmpegRenderInput {
  projectId: string;
  documentId: string;
  format: 'mp4' | 'webm';
  width?: number;
  height?: number;
  fps?: number;
}

export interface LienzoFfmpegRenderResult {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  format: 'mp4' | 'webm';
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  license: 'LGPL';
  ffmpegVersion: string;
}

export type PrototypeRevisionInput = { projectId: string; expectedRevision: number };
export type SavePrototypeStudioInput = PrototypeRevisionInput & { content: PrototypeContent };
export type PrototypeAssetInput = PrototypeRevisionInput & { prototypeId: string };
export type PrototypePreviewInput = PrototypeAssetInput & { width: 390 | 1120 };

export interface LienzoApi {
  getPrototypeStudio(projectId: string): Promise<PrototypeStudio>;
  savePrototypeStudio(input: SavePrototypeStudioInput): Promise<PrototypeStudio>;
  undoPrototypeStudio(input: PrototypeRevisionInput): Promise<PrototypeStudio>;
  redoPrototypeStudio(input: PrototypeRevisionInput): Promise<PrototypeStudio>;
  getPrototypeAssets(input: PrototypeAssetInput): Promise<Record<string, string>>;
  openPrototypePreview(input: PrototypePreviewInput): Promise<void>;
  listDocuments(projectId: string): Promise<LienzoDocumentSummary[]>;
  createDocument(input: CreateLienzoDocumentInput): Promise<LienzoDocument>;
  getDocument(input: LienzoDocumentRefInput): Promise<LienzoDocument>;
  applyOperations(input: ApplyLienzoOperationsInput): Promise<LienzoDocument>;
  undo(input: LienzoDocumentRefInput): Promise<LienzoDocument>;
  redo(input: LienzoDocumentRefInput): Promise<LienzoDocument>;
  deleteDocument(input: LienzoDocumentRefInput): Promise<{ deleted: true; documentId: string }>;
  compileDocument(input: CompileLienzoDocumentInput): Promise<LienzoCompileResult>;
  openIsolatedPreview(input: OpenLienzoIsolatedPreviewInput): Promise<{ sha256: string; blockedPatterns: string[] }>;
  pickImage(projectId: string): Promise<{ asset: VisualImageAsset; name: string } | null>;
  openBlenderScene(projectId: string): Promise<LienzoBlenderScene | null>;
  renderBlenderFrame(input: LienzoBlenderSceneRef & { frame: number }): Promise<LienzoBlenderFrame>;
  cancelBlenderRender(input: LienzoBlenderSceneRef): Promise<void>;
  closeBlenderScene(input: LienzoBlenderSceneRef): Promise<void>;
  importBlenderFrame(input: LienzoBlenderSceneRef & { frameId: string }): Promise<{ asset: VisualImageAsset; name: string }>;
  listConnectors(): Promise<LienzoConnectorPublicMeta[]>;
  setConnectorSecret(input: SetLienzoConnectorSecretInput): Promise<LienzoConnectorPublicMeta>;
  deleteConnectorSecret(provider: LienzoConnectorKind): Promise<{ deleted: boolean; provider: LienzoConnectorKind }>;
  synthesizeElevenLabsSpeech(input: LienzoElevenLabsSpeechInput): Promise<{ document: LienzoDocument; sha256: string; durationSec: number; subtitleCount: number; assetRelativePath: string }>;
  generateElevenLabsSfx(input: LienzoElevenLabsSfxInput): Promise<{ document: LienzoDocument; sha256: string; durationSec: number; assetRelativePath: string }>;
  submitHiggsfieldVideoJob(input: LienzoHiggsfieldSubmitInput): Promise<LienzoHiggsfieldJob>;
  pollHiggsfieldVideoJob(input: LienzoHiggsfieldPollInput): Promise<LienzoHiggsfieldPollResult>;
  importFigmaFrame(input: LienzoFigmaImportInput): Promise<{ document: LienzoDocument; frameName: string; sha256: string; assetRelativePath: string }>;
  importCanvaDesign(input: LienzoCanvaImportInput): Promise<{ document: LienzoDocument; title: string; sha256: string; assetRelativePath: string }>;
  startOAuthPkce(input: LienzoStartOAuthPkceInput): Promise<LienzoConnectorPublicMeta>;
  startLiveMcpSession(input: { projectId: string; actor: Exclude<LienzoActor, 'user'> }): Promise<LienzoLiveMcpSession>;
  listLiveMcpSessions(projectId?: string): Promise<LienzoLiveMcpSession[]>;
  stopLiveMcpSession(sessionId: string): Promise<{ stopped: boolean; sessionId: string }>;
  retouchImageNode(input: LienzoRetouchImageNodeInput): Promise<LienzoRetouchImageNodeResult>;
  renderVideoFfmpeg(input: LienzoFfmpegRenderInput): Promise<LienzoFfmpegRenderResult>;
  /** Avisos en vivo (solo metadatos, nunca el documento). Devuelve la función para dejar de escuchar. */
  onChanged(listener: (event: LienzoChangeEvent) => void): () => void;
}

export type LienzoErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'conflict'
  | 'consent-required'
  | 'locked'
  | 'limit-exceeded'
  | 'unsafe-path'
  | 'incompatible-store';

export class LienzoError extends Error {
  readonly code: LienzoErrorCode;

  constructor(code: LienzoErrorCode, message: string) {
    super(message);
    this.name = 'LienzoError';
    this.code = code;
  }
}
