import { importedMemoryAuthority, type ImportedMemoryAuthority } from './context-memory.ts';

/**
 * E8 — Conector local Arconte Hub (H0-H3):
 * Transferencia local opcional y revocable de borradores, archivos y consultas acotadas.
 * Todo lo recibido entra con autoridad `imported-untrusted` y jamás dispara agentes ni envíos externos.
 */
export const arconteHubSchemaVersion = 1 as const;
export const arconteHubProtocolVersion = '1.0.0' as const;

export const arconteHubCapabilities = [
  'text-draft',
  'image-and-file-transfer',
  'project-query',
] as const;
export type ArconteHubCapability = typeof arconteHubCapabilities[number];

export const arconteHubAllowedFileExtensions = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.pdf',
  '.md',
  '.txt',
  '.json',
] as const;
export type ArconteHubAllowedFileExtension = typeof arconteHubAllowedFileExtensions[number];

export const arconteHubTextKinds = ['text', 'markdown', 'link'] as const;
export type ArconteHubTextKind = typeof arconteHubTextKinds[number];

export const arconteHubFileModes = ['reference', 'copy'] as const;
export type ArconteHubFileMode = typeof arconteHubFileModes[number];

export const arconteHubWaitStates = [
  'waiting-permission',
  'waiting-input',
  'waiting-quota',
  'waiting-connection',
  'running',
] as const;
export type ArconteHubWaitState = typeof arconteHubWaitStates[number];

export const arconteHubAuthority: ImportedMemoryAuthority = importedMemoryAuthority;

export const arconteHubLimits = {
  maxTextBytes: 256 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxTitleChars: 200,
  maxNoteChars: 2000,
  maxQueryLimit: 100,
  defaultQueryLimit: 25,
  allowedExtensions: arconteHubAllowedFileExtensions,
} as const;

export interface ArconteHubProjectInfo {
  id: string;
  name: string;
  root?: string | null;
  /** Current local registry. This does not record how a project was originally created. */
  registry?: 'workspace' | 'organization';
}

export interface ArconteHubTaskInput {
  id: string;
  projectId: string;
  title: string;
  state?: string;
  status?: string;
  waitReason?: string | null;
  updatedAt?: string | null;
  createdAt?: string | null;
}

export interface ArconteHubWorkflowInput {
  id: string;
  projectId: string;
  title: string;
  stage?: string;
  state?: string;
  status?: string;
  waitReason?: string | null;
  reviewVerdict?: string | null;
  updatedAt?: string | null;
  createdAt?: string | null;
}

export interface PreviewTextTransferInput {
  requestId: string;
  projectId: string;
  kind: ArconteHubTextKind;
  title?: string;
  content: string;
}

export interface ReceiveTextTransferInput {
  requestId: string;
  projectId: string;
  kind: ArconteHubTextKind;
  title?: string;
  content: string;
}

export interface ReceiveFileTransferInput {
  requestId: string;
  projectId: string;
  mode: ArconteHubFileMode;
  sourcePath: string;
  note?: string;
}

export interface ArconteHubQueryInput {
  projectId?: string;
  query?: string;
  limit?: number;
}

export interface ArconteHubPendingPreview {
  requestId: string;
  projectId: string;
  projectName: string;
  kind: ArconteHubTextKind;
  title: string | null;
  content: string;
  byteLength: number;
  sha256: string;
  authority: ImportedMemoryAuthority;
  agentTriggered: false;
  persistedToDisk: false;
  createdAt: string;
}

export interface ArconteHubTextItem {
  id: string;
  requestId: string;
  entryType: 'text-draft';
  projectId: string;
  projectName: string;
  kind: ArconteHubTextKind;
  title: string | null;
  content: string;
  byteLength: number;
  sha256: string;
  authority: ImportedMemoryAuthority;
  agentTriggered: false;
  createdAt: string;
}

export interface ArconteHubFileItem {
  id: string;
  requestId: string;
  entryType: 'file-transfer';
  projectId: string;
  projectName: string;
  mode: ArconteHubFileMode;
  sourcePath: string;
  storedPath: string | null;
  fileName: string;
  extension: ArconteHubAllowedFileExtension;
  byteLength: number;
  sha256: string;
  note: string | null;
  authority: ImportedMemoryAuthority;
  agentTriggered: false;
  createdAt: string;
}

export type ArconteHubReceivedItem = ArconteHubTextItem | ArconteHubFileItem;

export interface ArconteHubTransferResult {
  item: ArconteHubReceivedItem;
  deduplicated: boolean;
  authority: ImportedMemoryAuthority;
  agentTriggered: false;
  snapshot: ArconteHubSnapshot;
}

export interface CancelArconteHubTransferResult {
  requestId: string;
  cancelled: boolean;
  persistedToDisk: false;
  snapshot: ArconteHubSnapshot;
}

export interface ArconteHubWorkStatusItem {
  id: string;
  kind: 'task' | 'workflow';
  projectId: string;
  title: string;
  status: string;
  stage: string | null;
  waitReason: string | null;
  incompleteWork: boolean;
  completed: boolean;
  waiting: boolean;
  updatedAt: string | null;
}

export interface ArconteHubQueryResult {
  schemaVersion: typeof arconteHubSchemaVersion;
  protocolVersion: typeof arconteHubProtocolVersion;
  queriedAt: string;
  authority: ImportedMemoryAuthority;
  agentTriggered: false;
  projects: ArconteHubProjectInfo[];
  items: ArconteHubReceivedItem[];
  tasks: ArconteHubWorkStatusItem[];
  workflows: ArconteHubWorkStatusItem[];
  hasIncompleteWork: boolean;
}

export interface ArconteHubSnapshot {
  schemaVersion: typeof arconteHubSchemaVersion;
  protocolVersion: typeof arconteHubProtocolVersion;
  statePath: string;
  filesDir: string;
  enabled: boolean;
  updatedAt: string | null;
  capabilities: readonly ArconteHubCapability[];
  limits: typeof arconteHubLimits;
  authority: ImportedMemoryAuthority;
  agentTriggered: false;
  knownProjects: ArconteHubProjectInfo[];
  pendingPreviews: ArconteHubPendingPreview[];
  items: ArconteHubReceivedItem[];
}

export interface ArconteHubApi {
  getSnapshot(): Promise<ArconteHubSnapshot>;
  setConnectorEnabled(enabled: boolean): Promise<ArconteHubSnapshot>;
  previewTextTransfer(input: PreviewTextTransferInput): Promise<ArconteHubPendingPreview>;
  cancelTransfer(requestId: string): Promise<CancelArconteHubTransferResult>;
  receiveTextTransfer(input: ReceiveTextTransferInput): Promise<ArconteHubTransferResult>;
  receiveFileTransfer(input: ReceiveFileTransferInput): Promise<ArconteHubTransferResult>;
  queryFromHub(input?: ArconteHubQueryInput): Promise<ArconteHubQueryResult>;
  /**
   * Abre el diálogo nativo de Main para elegir el archivo origen. `receiveFileTransfer`
   * solo acepta una ruta elegida así por la misma ventana, y la consume al recibirla.
   */
  pickSourceFile?(): Promise<string | null>;
}

export type ArconteHubErrorCode =
  | 'connector-disabled'
  | 'invalid-input'
  | 'project-not-found'
  | 'payload-too-large'
  | 'unsupported-extension'
  | 'unsafe-source'
  | 'not-found'
  | 'integrity-mismatch'
  | 'incompatible-store';

export class ArconteHubError extends Error {
  readonly code: ArconteHubErrorCode;
  constructor(code: ArconteHubErrorCode, message: string) {
    super(message);
    this.name = 'ArconteHubError';
    this.code = code;
  }
}

export interface ArconteHubAuthorityDecision {
  authority: ImportedMemoryAuthority;
  canAuthorizeActions: false;
  agentTriggered: false;
  allowedUse: 'reference-draft';
  reason: string;
}

/** Fail-closed: todo contenido recibido desde el conector puente local carece de autoridad operativa y no dispara agentes. */
export function classifyArconteHubAuthority(_payload?: unknown): ArconteHubAuthorityDecision {
  return {
    authority: importedMemoryAuthority,
    canAuthorizeActions: false,
    agentTriggered: false,
    allowedUse: 'reference-draft',
    reason: 'El contenido recibido desde el conector puente local es borrador o referencia local: no autoriza acciones ni dispara agentes.',
  };
}
