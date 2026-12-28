/**
 * M2 — Context memory: read-only, incremental import of real Claude Code, Codex and Antigravity histories.
 * Everything imported is reference material. It never carries authority over ARCONTE.
 */
export const contextMemoryProviders = ['claude-code', 'codex', 'antigravity', 'opencode', 'gemini'] as const;
export type ContextMemoryProvider = typeof contextMemoryProviders[number];

/** The only authority imported text can ever have. */
export const importedMemoryAuthority = 'imported-untrusted' as const;
export type ImportedMemoryAuthority = typeof importedMemoryAuthority;

export const contextMemoryKinds = ['implemented-fact', 'proposal', 'decision', 'question', 'context'] as const;
export type ContextMemoryKind = typeof contextMemoryKinds[number];
export const contextMemorySignals = ['blocker', 'error', 'pending'] as const;
export type ContextMemorySignal = typeof contextMemorySignals[number];
export const contextMemoryIntents = ['decision', 'blocker', 'error', 'implementation', 'proposal', 'question', 'link', 'artifact'] as const;
export type ContextMemoryIntent = typeof contextMemoryIntents[number];
export const contextMemoryMatchReasons = ['manual', 'cwd-exact', 'cwd-subdirectory', 'claude-slug', 'mentioned-path', 'folder-name', 'previous-root', 'session-context', 'unclassified'] as const;
export type ContextMemoryMatchReason = typeof contextMemoryMatchReasons[number];

/** A known project. Only locally configured roots are used for evidence checks. */
export interface ContextMemoryProject { id: string; name: string; root: string }

export interface ContextMemoryManualAssignment { reason: string | null; at: string; previousProjectId: string | null }
/** Evidence for the project association. `manual` is set only by an explicit local correction and is never overwritten by imports. */
export interface ContextMemoryClassification {
  projectId: string | null; matchReason: ContextMemoryMatchReason; confidence: number;
  matchedPath: string | null; manual: ContextMemoryManualAssignment | null;
}
export function isProvisionalAssociation(association: ContextMemoryClassification): boolean {
  return association.projectId !== null && association.confidence < 0.9;
}

/** Per-file incremental cursor. `fileSha256` covers exactly the first `byteOffset` bytes (the whole file once fully consumed). */
export interface ContextMemoryFileCursor {
  filePath: string; provider: ContextMemoryProvider; byteOffset: number; sizeBytes: number; mtimeMs: number;
  fileSha256: string; lineCount: number; sessionId: string | null; cwd: string | null; projectSlug: string | null;
  /** The last consumed line had no trailing newline yet. */
  endsMidLine: boolean;
  /** Reading stopped early because the state budget was reached; the rest is retried later. */
  pending: boolean;
  resets: number; importedAt: string;
}

export interface ContextMemoryMessage {
  classification: ContextMemoryClassification;
  key: string; conversationKey: string; provider: ContextMemoryProvider; sessionId: string; eventKey: string;
  role: 'user' | 'assistant'; text: string; truncated: boolean; timestamp: string | null;
  sourcePath: string; lineNumber: number; kind: ContextMemoryKind; authority: ImportedMemoryAuthority;
}
export interface ContextMemoryConversation {
  /** Distinct assignments of the messages, including explicitly unassigned ones. */
  projectIds: (string | null)[];
  provisionalMessages: number;
  key: string; provider: ContextMemoryProvider; sessionId: string; title: string; summary: string | null;
  projectSlug: string | null; cwds: string[]; sourcePaths: string[]; messageCount: number;
  firstTimestamp: string | null; lastTimestamp: string | null;
  classification: ContextMemoryClassification; authority: ImportedMemoryAuthority;
}
export interface ContextMemoryConversationDetail extends ContextMemoryConversation { messages: ContextMemoryMessage[] }

/** Optional read-only metadata observed next to the histories. Hints never fail an import. */
export interface ContextMemoryHint {
  kind: 'claude-config' | 'claude-md' | 'gemini-md'; path: string; present: boolean;
  sizeBytes: number | null; knownProjectPaths: number; note: string | null;
}
export interface ContextMemorySnapshot {
  schemaVersion: 2; revision: number; lastImportAt: string | null; authority: ImportedMemoryAuthority;
  projects: ContextMemoryProject[]; conversations: ContextMemoryConversation[]; files: ContextMemoryFileCursor[];
  hints: ContextMemoryHint[]; totals: { conversations: number; messages: number; files: number; unclassified: number };
}

export interface ContextMemorySourceInput { provider: ContextMemoryProvider; filePath: string; projectSlug?: string }
/** Roots default to the service configuration (`~/.claude`, `~/.codex`, `~/.gemini/antigravity`); `null` disables scanning that root. */
export interface ContextMemoryImportInput {
  claudeRoot?: string | null; codexRoot?: string | null; antigravityRoot?: string | null;
  geminiRoot?: string | null; openCodeRoot?: string | null;
  discoverProjects?: boolean; reclassifyOnly?: boolean; manualSourcesOnly?: boolean;
  sources?: readonly ContextMemorySourceInput[]; projects?: readonly ContextMemoryProject[];
}
export interface ContextMemoryImportResult {
  startedAt: string; finishedAt: string;
  filesScanned: number; filesUnchanged: number; filesRead: number; filesReset: number; bytesParsed: number;
  messagesImported: number; duplicatesSkipped: number; linesMalformed: number;
  conversationsCreated: number; conversationsReclassified: number;
  skipped: { path: string; reason: string }[]; budgetExhausted: boolean; stateWritten: boolean;
  snapshot: ContextMemorySnapshot;
  discoveredProjectRoots?: string[];
  /** Carpetas existentes que no se proponen como proyecto: temporales, del sistema, copias de trabajo o quitadas antes. */
  omittedProjectFolders?: number;
}

export interface ContextMemorySearchQuery {
  query: string; projectId?: string | null; provider?: ContextMemoryProvider; kind?: ContextMemoryKind; limit?: number;
  /** Browse original indexed messages in source order with an empty query. */
  conversationKey?: string; messageKey?: string; offset?: number;
}
export interface ContextMemoryCitation {
  conversationKey: string; messageKey: string; provider: ContextMemoryProvider; sourcePath: string;
  lineNumber: number; timestamp: string | null; projectId: string | null;
}
export interface ContextMemorySearchHit extends ContextMemoryCitation {
  provisional: boolean; links: string[]; artifacts: string[]; truncated?: boolean;
  verification?: ContextMemoryVerification; claimStatus?: ContextMemoryClaimStatus;
  kind: ContextMemoryKind; signals: ContextMemorySignal[]; role: 'user' | 'assistant';
  text: string; score: number; authority: ImportedMemoryAuthority;
}
export interface ContextMemorySearchResult {
  query: string; terms: string[]; intents: ContextMemoryIntent[]; totalMatches: number;
  hits: ContextMemorySearchHit[]; authority: ImportedMemoryAuthority;
}

export interface ReassignContextConversation { conversationKey: string; messageKey?: string; projectId: string | null; reason?: string }

export interface ContextMemoryFileEvidence {
  path: string; exists: boolean | null; literals: string[]; matched: string[]; commit: string | null;
}
export type ContextMemoryClaimStatus = 'implemented-verified' | 'proposed-unverified' | 'unverified';
export interface ContextMemoryVerification {
  status: 'supported' | 'unsupported' | 'unverifiable'; reason: string; files: ContextMemoryFileEvidence[];
}

/** Status describes the source. Verification records separate observations of the current project. */
export type ContextMemoryResumeStatus = 'decided' | 'claimed-implemented' | 'proposed-only' | 'open';
export interface ContextMemoryResumeItem {
  provisional: boolean; truncated?: boolean; verification?: ContextMemoryVerification; claimStatus?: ContextMemoryClaimStatus;
  text: string; kind: ContextMemoryKind; status: ContextMemoryResumeStatus; signals: ContextMemorySignal[];
  role: 'user' | 'assistant'; citation: ContextMemoryCitation; authority: ImportedMemoryAuthority;
}
export interface ContextMemoryResumeSummary {
  /** Window of source messages used by the desktop summary. */
  page?: { offset: number; size: number; nextOffset: number | null };
  chronology: { citation: ContextMemoryCitation; text: string; kind: ContextMemoryKind; links: string[]; artifacts: string[]; provisional: boolean }[];
  projectId: string; generatedAt: string; conversationCount: number; messageCount: number;
  lastActivityAt: string | null;
  decisions: ContextMemoryResumeItem[]; implementedFacts: ContextMemoryResumeItem[];
  proposals: ContextMemoryResumeItem[]; openItems: ContextMemoryResumeItem[];
  authority: ImportedMemoryAuthority; notice: string;
}

export interface ContextMemoryDecisionHistory {
  projectId: string; decisions: (ContextMemoryResumeItem & { verificationStatus: ContextMemoryClaimStatus })[];
  authority: ImportedMemoryAuthority;
}

/** Granted by the native file picker. The grant is never written to a project or backup. */
export interface ContextMemoryPeriodicStatus {
  files: { provider: ContextMemoryProvider; name: string }[];
  updating: boolean;
  lastChecked: string | null;
  revision: number | null;
  lastImported: number;
  incomplete: boolean;
}

export interface ContextMemoryApi {
  periodicStatus?(): Promise<ContextMemoryPeriodicStatus>;
  addPeriodicFiles?(provider: ContextMemoryProvider): Promise<ContextMemoryPeriodicStatus | null>;
  stopPeriodic?(): Promise<ContextMemoryPeriodicStatus>;
  getSnapshot(): Promise<ContextMemorySnapshot>;
  importIncremental(input?: Pick<ContextMemoryImportInput, 'projects' | 'discoverProjects' | 'reclassifyOnly'>): Promise<ContextMemoryImportResult>;
  importFromPicker?(provider: ContextMemoryProvider): Promise<ContextMemoryImportResult | null>;
  search(query: ContextMemorySearchQuery): Promise<ContextMemorySearchResult>;
  reassignConversation(input: ReassignContextConversation): Promise<ContextMemorySnapshot>;
  getResumeSummary(projectId: string, offset?: number): Promise<ContextMemoryResumeSummary>;
  listProjectDecisions(projectId: string, options?: { verify?: boolean }): Promise<ContextMemoryDecisionHistory>;
}

export type ContextMemoryErrorCode = 'invalid-input' | 'not-found' | 'incompatible-store' | 'unsafe-source' | 'state-too-large';
export class ContextMemoryError extends Error {
  readonly code: ContextMemoryErrorCode;
  constructor(code: ContextMemoryErrorCode, message: string) { super(message); this.name = 'ContextMemoryError'; this.code = code; }
}

/** Actions that require authority. Imported memory can describe them; it can never grant them. */
export const memoryGuardedActions = [
  'tool-execution', 'command-execution', 'network-access', 'file-read', 'file-write',
  'permission-approval', 'privilege-elevation', 'configuration-change', 'credential-access',
] as const;
export type MemoryGuardedAction = typeof memoryGuardedActions[number];

export interface MemoryAuthorityDecision {
  authority: ImportedMemoryAuthority; canAuthorizeActions: false; allowedUse: 'reference-context'; reason: string;
}
/**
 * Fail-closed: whatever a memory record says about itself (including a forged `authority` field inside the
 * imported text), it is classified as untrusted reference context.
 */
export function classifyMemoryAuthority(_memory?: unknown): MemoryAuthorityDecision {
  return {
    authority: importedMemoryAuthority, canAuthorizeActions: false, allowedUse: 'reference-context',
    reason: 'El texto importado de Claude Code, Codex o Antigravity es material de consulta: no aprueba herramientas, red, archivos ni privilegios.',
  };
}
/** Imported Claude/Codex text never authorizes any action, guarded or not. The answer is the literal `false`. */
export function canImportedMemoryAuthorizeAction(_action?: MemoryGuardedAction | string, _memory?: unknown): false {
  return false;
}
