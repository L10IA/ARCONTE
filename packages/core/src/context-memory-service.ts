import { isLocalAbsolutePath } from './security-primitives.ts';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  ContextMemoryError, contextMemoryKinds, contextMemoryProviders, importedMemoryAuthority, isProvisionalAssociation,
  type ContextMemoryCitation, type ContextMemoryClaimStatus, type ContextMemoryClassification, type ContextMemoryConversation,
  type ContextMemoryConversationDetail, type ContextMemoryFileCursor, type ContextMemoryHint,
  type ContextMemoryImportInput, type ContextMemoryImportResult, type ContextMemoryIntent, type ContextMemoryKind,
  type ContextMemoryMessage, type ContextMemoryProject, type ContextMemoryProvider, type ContextMemoryResumeItem,
  type ContextMemoryResumeStatus, type ContextMemoryResumeSummary, type ContextMemorySearchHit,
  type ContextMemorySearchQuery, type ContextMemorySearchResult, type ContextMemorySignal, type ContextMemorySnapshot,
  type ContextMemorySourceInput, type ReassignContextConversation, type ContextMemoryDecisionHistory,
} from '../../contracts/src/context-memory.ts';
import { assertPlainDirectory, assertPlainFile, maxProjectStateBytes, readAcpWorkspaceSources, readRemovedProjectRoots } from '../../storage/src/acp-workspace-store.ts';
import { isAutomaticProjectFolder, isPersonalFolder, projectFolderOf, systemFolders } from './automatic-project-folders.ts';
import {
  StoreCorruptQuarantinedError,
  StoreDecryptionError,
  quarantineCorruptJsonStore,
  readPossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFile,
  type StoreSecretCipher,
} from '../../storage/src/store-security.ts';
import { evidenceVerifier } from './context-memory-verifier.ts';
import { readGeminiHistory, readOpenCodeHistory } from './context-memory-client-import.ts';

const stateFormat = 'arconte-context-memory';
const maxLineBytes = 16 * 1024 * 1024;
const maxCodexDepth = 8;
const crossChannelWindowMs = 15_000;
const resumePageSize = 32;
const maxGitReadsPerRequest = 18;

interface StoredMessage {
  /** Index into the conversation's cwds. V1 lacked per-message cwd information. */
  cwdIndex?: number | null; classification?: ContextMemoryClassification;
  eventKey: string; role: 'user' | 'assistant'; text: string; timestamp: string | null;
  lineNumber: number; source: number; truncated?: true; channel?: 'item' | 'event';
}
interface StoredConversation {
  key: string; provider: ContextMemoryProvider; sessionId: string; projectSlug: string | null;
  cwds: string[]; sourcePaths: string[]; summary: string | null;
  sourceProjectId?: string | null; // Project of the source conversation before its first manual assignment.
  classification: ContextMemoryClassification; messages: StoredMessage[];
}
interface StoredState {
  format: typeof stateFormat; version: 1 | 2; revision: number; lastImportAt: string | null;
  /** Descriptive paths seen for stable project IDs. Never used to open files. */
  projectPaths?: { projectId: string; root: string }[];
  files: ContextMemoryFileCursor[]; conversations: StoredConversation[]; hints: ContextMemoryHint[];
}
interface SourceTarget { provider: ContextMemoryProvider; filePath: string; projectSlug: string | null }
interface ParsedEvent {
  sessionId: string | null; cwd: string | null; summary: string | null;
  message: { role: 'user' | 'assistant'; text: string; id: string | null; timestamp: string | null; channel: 'item' | 'event' | null } | null;
}
interface ImportStats {
  filesScanned: number; filesUnchanged: number; filesRead: number; filesReset: number; bytesParsed: number;
  messagesImported: number; duplicatesSkipped: number; linesMalformed: number; conversationsCreated: number;
  skipped: { path: string; reason: string }[]; budgetExhausted: boolean; changed: boolean;
  /** Folders whose whole ancestor chain was verified as real directories during this import. */
  plainFolders: Set<string>;
}
interface Fragment { text: string; folded: string; kind: ContextMemoryKind; signals: ContextMemorySignal[] }

export interface ContextMemoryServiceOptions {
  /** Defaults to `~/.claude`; `null` disables the default Claude Code scan. */
  claudeRoot?: string | null;
  /** Defaults to `~/.codex`; `null` disables the default Codex scan. */
  codexRoot?: string | null;
  /** Defaults to `~/.gemini/antigravity` (or `null` when Claude/Codex roots are set without it); `null` disables the Antigravity scan. */
  antigravityRoot?: string | null;
  geminiRoot?: string | null;
  openCodeRoot?: string | null;
  /** Defaults to `.claude.json` next to `claudeRoot`; `null` disables the hint. */
  claudeConfigPath?: string | null;
  /** Extra known projects besides the ACP workspace ones. */
  projects?: readonly ContextMemoryProject[];
  /** Optional dynamic provider for additional known projects (e.g. OrganizationStore). */
  getProjects?: () => readonly ContextMemoryProject[];
  /** Carpetas que la migración no propone como proyecto. Por defecto, las temporales y las de Windows. */
  excludedProjectFolders?: readonly string[];
  maxMessageChars?: number;
  /** Stop importing before the persisted state reaches this size. */
  maxStateBytes?: number;
  cipher?: StoreSecretCipher;
  now?: () => Date;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 32000): string | null => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
function invalid(message: string): never { throw new ContextMemoryError('invalid-input', message); }

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------
const windowsLike = (path: string): boolean => process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\');
/** Comparison form only: unified separators, no trailing separator, case-folded for Windows paths. */
export function normalizeMemoryPath(path: string): string {
  let value = path.trim().replace(/[\\/]+/g, '/');
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  return windowsLike(path) ? value.toLowerCase() : value;
}
const insidePath = (child: string, root: string): boolean => child === root || child.startsWith(root.endsWith('/') ? root : root + '/');
/** Claude Code names `projects/<slug>` by replacing every non-alphanumeric character of the folder path. */
export const claudeProjectSlug = (path: string): string => path.replace(/[^a-zA-Z0-9]/g, '-');
const pathKey = (path: string): string => normalizeMemoryPath(resolve(path));

type EntryType = 'directory' | 'file' | 'missing' | 'other';
/** lstat only: links and junctions are reported as `other` and never followed. */
function entryType(path: string): EntryType {
  if (!isLocalAbsolutePath(path)) invalid('Se necesita una ruta local absoluta.');
  let item;
  try { item = lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
  if (item.isSymbolicLink()) return 'other';
  return item.isDirectory() ? 'directory' : item.isFile() ? 'file' : 'other';
}

// ---------------------------------------------------------------------------------------------
// Language heuristics (es/en)
// ---------------------------------------------------------------------------------------------
const fold = (value: string): string => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const words = (alternatives: string): RegExp => new RegExp('(?<![a-z0-9])(?:' + alternatives + ')(?![a-z0-9])');
const factWords = [
  'implemente', 'implementado', 'implementada', 'implementados', 'implementadas', 'implementamos', 'se implemento',
  'quedo (?:listo|lista|implementado|implementada|resuelto|resuelta|corregido|corregida)',
  'ya (?:esta|quedo|estan) (?:listo|lista|hecho|hecha|implementado|implementada|funcionando|resuelto|resuelta|corregido|corregida|listos|listas)',
  'ya funciona', 'completado', 'completada', 'terminado', 'terminada', 'termine', 'corregi', 'corregido', 'corregida',
  'arregle', 'arreglado', 'arreglada', 'resuelto', 'resuelta', 'resolvi', 'agregue', 'agregado', 'agregada', 'anadi', 'anadido', 'anadida',
  'creado', 'creada', 'actualice', 'actualizado', 'actualizada', 'migrado', 'migrada', 'migre', 'verificado', 'verificada', 'verifique',
  'comprobado', 'comprobada', 'comprobe', 'desplegado', 'desplegada', 'instalado', 'instalada', 'publicado', 'publicada', 'fusionado', 'fusionada',
  '(?:las )?pruebas (?:pasan|pasaron)', 'pasan las pruebas', 'tests? pass(?:ed|ing)?', 'tests? are passing',
  'implemented', 'completed', 'finished', 'fixed', 'resolved', 'added', 'created', 'updated', 'migrated', 'verified', 'deployed',
  'installed', 'shipped', 'merged', 'released', 'committed', 'done', 'now works', 'is working', 'wrote', 'built',
].join('|');
const factPattern = words(factWords);
const negatedFactPattern = new RegExp(
  '(?:(?<![a-z0-9])(?:no|not|sin|nunca|never|falta|faltan|pendiente|sera|seran|will be|to be|should be|must be|debe ser|needs to be|need to be|yet to be)|n\'t)' +
  '(?:\\s+[a-z0-9\']+){0,3}?\\s+(?:' + factWords + ')(?![a-z0-9])');
const decisionPattern = words([
  'decidimos', 'decidi', 'decidio', 'decidido', 'decidida', 'se decide', 'se decidio', 'decision(?: final| tomada)?:', 'decision final',
  'acordamos', 'acordado', 'se acordo', 'queda (?:decidido|acordado|aprobado)', 'optamos por', 'elegimos', 'nos quedamos con', 'vamos con',
  'se aprueba', 'aprobado', 'aprobada', 'we decided', 'i decided', 'decided (?:to|on|that)', 'final decision', 'we agreed',
  'agreed (?:to|on|that)', 'we(?:\'ll| will) go with', 'going with', 'settled on', 'approved',
].join('|'));
const proposalPattern = words([
  'propongo', 'propuesta', 'se propuso', 'proponemos', 'proponer', 'sugiero', 'sugerencia', 'sugerimos', 'recomiendo', 'recomendacion',
  'podriamos', 'podria', 'deberiamos', 'deberia', 'habria que', 'hay que', 'convendria', 'plan:', 'el plan es', 'planeo', 'planeamos',
  'siguientes? pasos?', 'proximos? pasos?', 'mas adelante', 'a futuro', 'en el futuro', 'voy a', 'vamos a', 'hare', 'haremos',
  'implementare', 'implementaremos', 'pendientes?', 'por hacer', 'falta', 'faltan', 'aun no', 'todavia no', 'sin implementar',
  'i propose', 'we propose', 'proposal', 'proposed', 'i suggest', 'suggestion', 'i recommend', 'recommendation', 'we could', 'we should',
  'we might', 'should be', 'we need to', 'needs to', 'need to', 'next steps?', 'plan is', 'planning to', 'i(?:\'ll| will)', 'we(?:\'ll| will)',
  'going to', 'in the future', 'to do', 'to-do', 'not yet', 'not implemented', 'unimplemented', 'will be',
].join('|'));
const blockerPattern = words([
  'bloqueado', 'bloqueada', 'bloqueo', 'bloqueos', 'bloquea', 'bloqueante', 'atascado', 'atascada', 'impide', 'no podemos avanzar',
  'en espera de', 'blocked', 'blocker', 'blockers', 'blocking', 'blocks', 'stuck', 'cannot proceed', 'can\'t proceed', 'waiting on',
].join('|'));
const errorPattern = words([
  'error', 'errores', 'errors', 'falla', 'fallas', 'fallo', 'fallos', 'fallan', 'fallando', 'failing', 'fails', 'failed', 'failure', 'failures',
  'bug', 'bugs', 'crash', 'crashes', 'exception', 'excepcion', 'roto', 'rota', 'broken', 'regression', 'regresion', 'no funciona',
  'doesn\'t work', 'not working',
].join('|'));
const pendingPattern = words([
  'pendiente', 'pendientes', 'falta', 'faltan', 'por hacer', 'por resolver', 'sin resolver', 'unresolved', 'open issue', 'to do', 'to-do',
  'not yet', 'aun no', 'todavia no', 'sin implementar', 'not implemented', 'unimplemented',
].join('|'));
const kindPrecedence: readonly ContextMemoryKind[] = ['decision', 'implemented-fact', 'proposal', 'question', 'context'];

function classifyFragment(original: string, folded: string, checkbox: 'open' | 'done' | null): { kind: ContextMemoryKind; signals: ContextMemorySignal[] } {
  const signals: ContextMemorySignal[] = [];
  if (blockerPattern.test(folded)) signals.push('blocker');
  if (errorPattern.test(folded)) signals.push('error');
  const todo = /\bTODO\b/.test(original);
  if (checkbox === 'open' || todo || pendingPattern.test(folded)) signals.push('pending');
  let kind: ContextMemoryKind;
  if (checkbox === 'open') kind = 'proposal';
  else if (checkbox === 'done') kind = 'implemented-fact';
  else if (/\?\s*$/.test(folded) || folded.startsWith('¿')) kind = 'question';
  else if (decisionPattern.test(folded)) kind = 'decision';
  else if (negatedFactPattern.test(folded)) { kind = 'proposal'; if (!signals.includes('pending')) signals.push('pending'); }
  else if ((proposalPattern.exec(folded)?.index ?? Infinity) < (factPattern.exec(folded)?.index ?? Infinity)) kind = 'proposal';
  else if (factPattern.test(folded) && !/(?<![a-z0-9])de hecho(?![a-z0-9])/.test(folded)) kind = 'implemented-fact';
  else if (todo || proposalPattern.test(folded)) kind = 'proposal';
  else kind = 'context';
  return { kind, signals };
}

/** Sentence-sized, citable units. Fenced code is skipped: it is not a statement about the project. */
function fragmentsOf(message: string): Fragment[] {
  const out: Fragment[] = [];
  let fenced = false;
  for (const rawLine of message.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(rawLine)) { fenced = !fenced; continue; }
    if (fenced) continue;
    let line = rawLine.replace(/^\s*(?:[-*+•]|\d+[.)]|#{1,6}|>)\s+/, '');
    let checkbox: 'open' | 'done' | null = null;
    const box = /^\[([ xX])\]\s+/.exec(line);
    if (box) { checkbox = box[1] === ' ' ? 'open' : 'done'; line = line.slice(box[0].length); }
    for (const sentence of line.split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡"'`(\[\d])|(?<=[.!?;])\s+(?=(?:[Ss]e (?:propuso|implementó|decidió)|[Pp]ropongo|[Ii]mplementé)(?:\s|$))/u)) {
      let value = sentence.trim();
      if (value.length < 4 || !/\p{L}/u.test(value)) continue;
      if (value.length > 480) value = value.slice(0, 479).toWellFormed() + '…';
      const folded = fold(value);
      out.push({ text: value, folded, ...classifyFragment(value, folded, checkbox) });
      if (out.length >= 80) return out;
    }
  }
  return out;
}
function messageKind(message: string): ContextMemoryKind {
  const kinds = new Set(fragmentsOf(message).map(fragment => fragment.kind));
  return kindPrecedence.find(kind => kinds.has(kind)) ?? 'context';
}

/** Imported references remain data. Quoted literals are matched verbatim in a cited file. */
function referencesIn(value: string) {
  const links = new Set<string>();
  const paths = new Map<string, Set<string>>();
  const literals = new Set<string>();
  const tokens = /https?:\/\/[^\s<>"'`)\]]+|`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|[^\s`"'()[\]<>,;]+/gi;
  for (const match of value.matchAll(tokens)) {
    const quoted = match[1] ?? match[2] ?? match[3];
    const token = (quoted ?? match[0]).replace(/[.,;!?]+$/, '');
    if (!quoted && value[match.index - 1] === '<' && /^\/[\w:-]+$/.test(token) && value[match.index + token.length] === '>') continue;
    if (/^https?:\/\//i.test(token)) { links.add(token); continue; }
    const anchor = /(?:#|::)([\w$.-]+)$/.exec(token);
    const path = (anchor ? token.slice(0, anchor.index) : token).replace(/:\d+(?::\d+)?$/, '');
    if (/^(?:[a-z]:[\\/]|[\\/]|\.{1,2}[\\/])/i.test(path) || (quoted && /[\\/]/.test(path)) ||
        /(?:^|[\\/])(?:Makefile|Dockerfile|README|LICENSE)$/.test(path) ||
        (/[\\/]/.test(path) && /\.[\p{L}\d]{1,12}$/u.test(path)) ||
        /\.(?:[cm]?[jt]sx?|css|html?|jsonl?|ya?ml|toml|ini|md|txt|log|csv|sql|py|rs|go|sh|ps1|java|kt|swift|cpp|hpp|[ch]|cs|rb|php|vue|xml|pdf|docx?|xlsx?|pptx?|png|jpe?g|svg|webp|zip)$/i.test(path)) {
      const symbols = paths.get(path) ?? new Set<string>();
      if (anchor?.[1]) symbols.add(anchor[1]);
      paths.set(path, symbols);
    } else if (quoted) literals.add(quoted);
  }
  for (const match of value.matchAll(/\b(?:funci[oó]n|s[ií]mbolo|m[eé]todo|clase|function|symbol|method|class)\s+([\p{L}_$][\w$]*(?:\.[\w$]+)*)/giu)) {
    if (!stopwords.has(fold(match[1]!))) literals.add(match[1]!);
  }
  return { links: [...links], artifacts: [...paths.keys()], paths, literals: [...literals] };
}


const stopwords = new Set(('a al algo como con de del donde el ella en es esa ese eso esta este esto fue ha hay la las le lo los mas me mi ' +
  'no nos o para pero por que se si sin sobre su sus te un una uno y ya cual cuando quien fueron son ser era ' +
  'the an and are as at be by for from has have in is it its of on or that this to was were what when where which who with about ' +
  'did do does how we i you our your').split(' '));
const intentWords: Record<ContextMemoryIntent, readonly string[]> = {
  decision: ['decision', 'decisiones', 'decisions', 'decidimos', 'decidio', 'decidido', 'decided', 'decide', 'acordamos', 'acuerdo', 'acuerdos', 'agreed'],
  blocker: ['bloqueo', 'bloqueos', 'bloqueado', 'bloqueante', 'bloqueantes', 'blocker', 'blockers', 'blocked', 'blocking', 'atascado', 'stuck'],
  error: ['error', 'errores', 'errors', 'falla', 'fallas', 'fallo', 'fallos', 'bug', 'bugs', 'failure', 'failures', 'failing', 'crash', 'excepcion', 'exception'],
  implementation: ['implementado', 'implementada', 'implementados', 'implementamos', 'implemento', 'implemented', 'implementation', 'implementacion',
    'hecho', 'hicimos', 'hizo', 'done', 'completed', 'completado', 'terminado', 'built', 'shipped', 'fixed', 'corregido'],
  proposal: ['propuesta', 'propuestas', 'proposal', 'proposals', 'propuso', 'proposed', 'plan', 'planes', 'plans', 'pendiente', 'pendientes',
    'pending', 'sugerencia', 'sugerencias', 'suggestion', 'suggestions', 'idea', 'ideas'],
  question: ['pregunta', 'preguntas', 'question', 'questions', 'duda', 'dudas'],
  link: ['enlace', 'enlaces', 'link', 'links'],
  artifact: ['artefacto', 'artefactos', 'artifact', 'artifacts', 'archivos'],
};
const intentByWord = new Map<string, ContextMemoryIntent>();
for (const [intent, list] of Object.entries(intentWords)) for (const word of list) intentByWord.set(word, intent as ContextMemoryIntent);

const tokenize = (value: string): string[] => fold(value).match(/[a-z0-9]+/g) ?? [];
/** Crude bilingual stem: always a prefix of the token, so "implementado" and "implemented" meet. */
function stem(token: string): string {
  let value = token;
  // "retry" / "retries" → "retr": still a prefix, which the substring prefilter relies on.
  if (value.length > 4 && value.endsWith('ies')) value = value.slice(0, -3);
  else if (value.length > 4 && value.endsWith('y')) value = value.slice(0, -1);
  if (value.length > 3 && value.endsWith('s')) value = value.slice(0, -1);
  if (value.length > 5 && value.endsWith('e')) value = value.slice(0, -1);
  return value.length > 6 ? value.slice(0, 6) : value;
}
function intentMatches(intent: ContextMemoryIntent, fragment: Fragment): boolean {
  switch (intent) {
    case 'decision': return fragment.kind === 'decision';
    case 'implementation': return fragment.kind === 'implemented-fact';
    case 'question': return fragment.kind === 'question';
    case 'link': return referencesIn(fragment.text).links.length > 0;
    case 'artifact': return referencesIn(fragment.text).artifacts.length > 0;
    case 'proposal': return fragment.kind === 'proposal' || fragment.signals.includes('pending');
    case 'blocker': return fragment.signals.includes('blocker');
    case 'error': return fragment.signals.includes('error');
  }
}

// ---------------------------------------------------------------------------------------------
// Tolerant event parsing: Claude Code and Codex shapes, whichever file they appear in
// ---------------------------------------------------------------------------------------------
function isoTimestamp(value: unknown): string | null {
  let ms = Number.NaN;
  if (typeof value === 'string' && value.length <= 100) ms = Date.parse(value);
  else if (typeof value === 'number' && Number.isFinite(value)) ms = value < 1e12 ? value * 1000 : value;
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null;
}
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') parts.push(block);
    else if (isRecord(block) && typeof block.text === 'string' && ['text', 'input_text', 'output_text'].includes(String(block.type))) parts.push(block.text);
  }
  return parts.join('\n');
}
const cleanText = (value: string): string => value.toWellFormed().replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
const identifier = (value: unknown): string | null => {
  const found = text(value, 200);
  return found && !/[\u0000-\u001f\u007f]/.test(found) ? found : null;
};
const role = (value: unknown): 'user' | 'assistant' | null => value === 'user' || value === 'assistant' ? value : null;

export function extractAntigravityCwd(raw: string): string | null {
  // Los espacios previos a la cabecera se limitan a la misma línea y el salto tras
  // «Active Workspaces:» se localiza una sola vez. Es equivalente a `\s*`, pero sin el
  // retroceso cuadrático que congelaba la importación con miles de líneas en blanco.
  const cmdDir = /(?:^|[\r\n>])[^\S\r\n]*Command Working Directory:\s*([^\r\n<]+)/.exec(raw);
  const fromCmd = cmdDir?.[1]?.trim();
  if (fromCmd && fromCmd.length <= 32000) return fromCmd;
  const activeWs = /(?:^|[\r\n>])[^\S\r\n]*Active Workspaces:[^\S\n]*\n\s*-\s+([^\r\n<]+)/.exec(raw);
  const fromWs = activeWs?.[1]?.trim();
  if (fromWs && fromWs.length <= 32000) return fromWs;
  return null;
}
/** Quita cada tramo `<etiqueta>…</etiqueta>` en una sola pasada; una apertura sin cierre se conserva. */
function removeDelimited(raw: string, open: string, close: string): string {
  let cursor = 0;
  let result = '';
  for (;;) {
    const start = raw.indexOf(open, cursor);
    if (start < 0) break;
    const end = raw.indexOf(close, start + open.length);
    // Sin cierre a partir de aquí, ninguna apertura posterior puede tenerlo.
    if (end < 0) break;
    result += raw.slice(cursor, start);
    cursor = end + close.length;
  }
  return cursor === 0 ? raw : result + raw.slice(cursor);
}
export function stripAntigravityWrappers(raw: string): string {
  // Con la expresión regular anterior, muchas aperturas sin cierre recorrían el texto
  // entero una vez por apertura.
  const withoutMetadata = removeDelimited(raw, '<ADDITIONAL_METADATA>', '</ADDITIONAL_METADATA>');
  return removeDelimited(withoutMetadata, '<USER_SETTINGS_CHANGE>', '</USER_SETTINGS_CHANGE>')
    .replace(/<\/?USER_REQUEST>/g, '');
}

function parseEvent(event: Record<string, unknown>): ParsedEvent {
  const type = typeof event.type === 'string' ? event.type : null;
  const payload = isRecord(event.payload) ? event.payload : null;
  const timestamp = isoTimestamp(event.timestamp) ?? isoTimestamp(payload?.timestamp);
  const out: ParsedEvent = {
    sessionId: identifier(event.sessionId) ?? identifier(event.session_id), cwd: text(event.cwd) ?? text(payload?.cwd),
    summary: null, message: null,
  };
  if (type === 'session_meta' && payload) out.sessionId = identifier(payload.id) ?? identifier(payload.session_id) ?? out.sessionId;
  // Legacy Codex rollouts start with a bare { id, timestamp, instructions } line.
  if (!type && !out.sessionId && event.role === undefined && event.timestamp !== undefined) out.sessionId = identifier(event.id);
  if (type === 'summary') out.summary = text(event.summary, 2000);
  if (event.isMeta === true || event.isSidechain === true) return out;

  let messageTimestamp = timestamp;
  let found: { role: 'user' | 'assistant' | null; text: string; id: string | null; channel: 'item' | 'event' | null } | null = null;
  if ((type === 'user' || type === 'assistant') && isRecord(event.message)) {
    found = { role: role(event.message.role) ?? type, text: contentText(event.message.content), id: identifier(event.uuid), channel: null };
  } else if (type === 'response_item' && payload && payload.type === 'message') {
    found = { role: role(payload.role), text: contentText(payload.content), id: identifier(payload.id), channel: 'item' };
  } else if (type === 'event_msg' && payload && (payload.type === 'user_message' || payload.type === 'agent_message')) {
    found = {
      role: payload.type === 'user_message' ? 'user' : 'assistant',
      text: typeof payload.message === 'string' ? payload.message : contentText(payload.content), id: null, channel: 'event',
    };
  } else if (type === 'USER_INPUT' || type === 'PLANNER_RESPONSE') {
    const raw = contentText(event.content);
    if (!out.cwd && raw) out.cwd = extractAntigravityCwd(raw);
    messageTimestamp = isoTimestamp(event.created_at) ?? timestamp;
    found = {
      role: type === 'USER_INPUT' ? 'user' : 'assistant',
      text: stripAntigravityWrappers(raw),
      id: typeof event.step_index === 'number' && Number.isFinite(event.step_index) ? 'step-' + event.step_index : identifier(event.id),
      channel: null,
    };
  } else if ((type === 'message' || !type) && role(event.role) && event.content !== undefined) {
    found = { role: role(event.role), text: contentText(event.content), id: identifier(event.id), channel: 'item' };
  }
  if (!found || !found.role) return out;
  const cleaned = cleanText(found.text);
  // Codex injects its environment as a pseudo user message: keep the cwd evidence, not the text.
  if (cleaned.startsWith('<environment_context>') || cleaned.startsWith('<user_instructions>')) {
    const cwd = /<cwd>([^<]{1,32000})<\/cwd>/.exec(cleaned);
    if (cwd?.[1]) out.cwd = out.cwd ?? cwd[1].trim();
    return out;
  }
  if (cleaned) out.message = { role: found.role, text: cleaned, id: found.id, timestamp: messageTimestamp, channel: found.channel };
  return out;
}

// ---------------------------------------------------------------------------------------------
// Read-only incremental scanning
// ---------------------------------------------------------------------------------------------
interface ScanOutcome { status: 'ok' | 'prefix-mismatch'; byteOffset: number; lineCount: number; sha256: string; endsMidLine: boolean; stopped: boolean }
/**
 * Verifies that the first `start` bytes still hash to `expectedSha`, then feeds complete lines after them.
 * `onLine` returning false leaves that line unconsumed. The descriptor is read-only and never written.
 */
function scanLines(
  fd: number, size: number, start: number, expectedSha: string | null, startLine: number, afterMidLine: boolean,
  onLine: (line: string | null, lineNumber: number) => boolean,
): ScanOutcome {
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const hash = createHash('sha256');
  const mismatch: ScanOutcome = { status: 'prefix-mismatch', byteOffset: 0, lineCount: 0, sha256: '', endsMidLine: false, stopped: false };
  let position = 0;
  while (position < start) {
    const read = readSync(fd, buffer, 0, Math.min(buffer.length, start - position), position);
    if (read <= 0) return mismatch;
    hash.update(buffer.subarray(0, read)); position += read;
  }
  if (start > 0 && hash.copy().digest('hex') !== expectedSha) return mismatch;

  let offset = start; let lineCount = startLine; let first = afterMidLine; let midLine = false; let stopped = false;
  const consume = (bytes: Buffer, terminated: boolean): boolean => {
    let end = bytes.length;
    if (terminated) { end--; if (end > 0 && bytes[end - 1] === 13) end--; }
    // The newline that completes a line consumed earlier without one: not a new line.
    if (first && terminated && end === 0) { first = false; hash.update(bytes); offset += bytes.length; return true; }
    first = false;
    if (!onLine(end > maxLineBytes ? null : bytes.toString('utf8', 0, end), lineCount + 1)) return false;
    lineCount++; hash.update(bytes); offset += bytes.length;
    return true;
  };
  let pending: Buffer[] = [];
  reading: while (position < size) {
    const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - position), position);
    if (read <= 0) break;
    position += read;
    const chunk = buffer.subarray(0, read);
    let from = 0;
    for (;;) {
      const newline = chunk.indexOf(10, from);
      if (newline < 0) break;
      const piece = chunk.subarray(from, newline + 1);
      const bytes = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      if (!consume(bytes, true)) { stopped = true; break reading; }
      from = newline + 1;
    }
    if (from < read) pending.push(Buffer.from(chunk.subarray(from)));
  }
  if (!stopped && pending.length) {
    // A final line without newline is taken only when it is already a complete JSON object.
    const bytes = Buffer.concat(pending);
    let complete = false;
    if (bytes.length <= maxLineBytes) { try { complete = isRecord(JSON.parse(bytes.toString('utf8'))); } catch { /* Still being written. */ } }
    if (complete) { if (consume(bytes, false)) midLine = true; else stopped = true; }
  }
  return { status: 'ok', byteOffset: offset, lineCount, sha256: hash.digest('hex'), endsMidLine: midLine || (first && afterMidLine), stopped };
}

// ---------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------
const unclassified = (): ContextMemoryClassification => ({ projectId: null, matchReason: 'unclassified', confidence: 0, matchedPath: null, manual: null });
const emptyState = (): StoredState => ({ format: stateFormat, version: 2, revision: 0, lastImportAt: null, files: [], conversations: [], hints: [] });
const associationOf = <T>(conversation: { classification: T }, message: { classification?: T }) =>
  message.classification ?? conversation.classification;

// Older manual assignments predate sourceProjectId. Only a single cwd that exactly matches one recorded project can identify their origin.
function legacySourceProject(cwds: unknown, projectPaths: unknown): string | null {
  if (!Array.isArray(cwds) || !cwds.length || !cwds.every(path => typeof path === 'string' && path.trim()) || !Array.isArray(projectPaths)) return null;
  const roots = new Set(cwds.map(normalizeMemoryPath));
  if (roots.size !== 1) return null;
  const matches = new Set<string>();
  for (const entry of projectPaths) {
    if (isRecord(entry) && typeof entry.projectId === 'string' && typeof entry.root === 'string' && roots.has(normalizeMemoryPath(entry.root))) {
      matches.add(entry.projectId);
    }
  }
  return matches.size === 1 ? [...matches][0]! : null;
}

/** A conversation may span projects. Export only the selected messages and their source/cwd indices. */
export function selectPortableMemory(state: Record<string, unknown>, projectId: string): unknown[] {
  if (!Array.isArray(state.conversations)) return [];
  const result: unknown[] = [];
  for (const row of state.conversations) {
    if (!isRecord(row) || !isRecord(row.classification)) continue;
    const classification = row.classification;
    const messages = Array.isArray(row.messages) ? row.messages : [];
    const selected = messages.filter((message): message is Record<string, unknown> => {
      if (!isRecord(message)) return false;
      if (state.version === 1 || message.classification === undefined) return classification.projectId === projectId;
      return isRecord(message.classification) && associationOf({ classification }, { classification: message.classification }).projectId === projectId;
    });
    if (!selected.length && (messages.length || classification.projectId !== projectId)) continue;
    const { sourceProjectId, ...portableRow } = row;
    const origin = sourceProjectId === undefined
      ? (classification.manual ? legacySourceProject(row.cwds, state.projectPaths) : classification.projectId)
      : sourceProjectId;
    const omitProvenance = origin !== projectId;
    function portableClassification(value: Record<string, unknown>, omitPath: boolean): Record<string, unknown> {
      if (!isRecord(value.manual)) return omitPath ? { ...value, matchedPath: null } : value;
      const { previousProjectId: _, ...manual } = value.manual;
      return { ...value, manual, ...(omitPath && { matchedPath: null }) };
    }
    const full = selected.length === messages.length && classification.projectId === projectId && !omitProvenance;
    const sourcePaths: string[] = [], cwds: string[] = [];
    function remap(values: unknown, index: unknown, subset: string[]): number | null {
      if (!Array.isArray(values) || typeof index !== 'number' || typeof values[index] !== 'string') return null;
      const value = values[index];
      if (!subset.includes(value)) subset.push(value);
      return subset.indexOf(value);
    }
    const exported = selected.map(message => {
      const { source, cwdIndex, classification: association, ...content } = message;
      const metadata = isRecord(association) ? { classification: portableClassification(association, omitProvenance) } : {};
      if (omitProvenance) return { ...content, ...metadata };
      if (full) return { ...message, ...metadata };
      return { ...content, ...metadata,
        source: remap(row.sourcePaths, source, sourcePaths), cwdIndex: remap(row.cwds, cwdIndex, cwds) };
    });
    const own = classification.projectId === projectId ? portableClassification(classification, omitProvenance) : { projectId };
    // A partial conversation's summary, project slug and directory lists may describe another project.
    result.push(full ? { ...portableRow, classification: own, messages: exported } : {
      key: row.key, provider: row.provider, sessionId: row.sessionId, summary: null,
      classification: own, sourcePaths, cwds, messages: exported,
    });
  }
  return result;
}
const sameAutomaticMatch = (a?: ContextMemoryClassification, b?: ContextMemoryClassification): boolean =>
  a?.projectId === b?.projectId && a?.matchReason === b?.matchReason && a?.confidence === b?.confidence && a?.matchedPath === b?.matchedPath;
type IndexedProject = { project: ContextMemoryProject; root: string; slug: string; historical: boolean };

function validProject(value: unknown): value is ContextMemoryProject {
  return isRecord(value) && !!text(value.id, 1000) && typeof value.name === 'string' && value.name.length <= 1000 && !!text(value.root);
}
function validStoredState(value: unknown): value is StoredState {
  if (!isRecord(value) || value.format !== stateFormat || (value.version !== 1 && value.version !== 2) || !Number.isSafeInteger(value.revision)) return false;
  if (!Array.isArray(value.files) || !Array.isArray(value.conversations) || !Array.isArray(value.hints)) return false;
  if (!(value.lastImportAt === null || typeof value.lastImportAt === 'string')) return false;
  if (value.projectPaths !== undefined && (!Array.isArray(value.projectPaths) ||
    !value.projectPaths.every(p => isRecord(p) && !!text(p.projectId, 1000) && !!text(p.root)))) return false;
  const keys = new Set<string>();
  for (const conversation of value.conversations) {
    if (!isRecord(conversation) || !text(conversation.key, 1000) || keys.has(conversation.key as string)) return false;
    keys.add(conversation.key as string);
    if (!contextMemoryProviders.includes(conversation.provider as ContextMemoryProvider) || !text(conversation.sessionId, 200)) return false;
    if (!Array.isArray(conversation.cwds) || !conversation.cwds.every(path => typeof path === 'string') || !Array.isArray(conversation.sourcePaths) || !conversation.sourcePaths.every(path => typeof path === 'string')) return false;
    if (conversation.sourceProjectId !== undefined && conversation.sourceProjectId !== null && typeof conversation.sourceProjectId !== 'string') return false;
    const classification = conversation.classification;
    if (!isRecord(classification) || !(classification.projectId === null || typeof classification.projectId === 'string') || typeof classification.matchReason !== 'string') return false;
    if (!Array.isArray(conversation.messages)) return false;
    for (const message of conversation.messages) {
      if (!isRecord(message) || !text(message.eventKey, 1000) || !role(message.role) || typeof message.text !== 'string') return false;
      if (!Number.isSafeInteger(message.lineNumber) || !Number.isSafeInteger(message.source) || conversation.sourcePaths[message.source as number] === undefined) return false;
      if (!(message.timestamp === null || typeof message.timestamp === 'string')) return false;
      if (value.version === 2 && (message.cwdIndex != null && (!Number.isSafeInteger(message.cwdIndex) || conversation.cwds[message.cwdIndex as number] === undefined) ||
        message.classification !== undefined && !validAssociation(message.classification))) return false;
    }
  }
  return value.files.every(file => isRecord(file) && !!text(file.filePath) && contextMemoryProviders.includes(file.provider as ContextMemoryProvider) &&
    Number.isSafeInteger(file.byteOffset) && Number.isSafeInteger(file.sizeBytes) && typeof file.mtimeMs === 'number' && typeof file.fileSha256 === 'string' &&
    Number.isSafeInteger(file.lineCount));
}

function validAssociation(value: unknown): value is ContextMemoryClassification {
  return isRecord(value) && (value.projectId === null || typeof value.projectId === 'string') &&
    typeof value.matchReason === 'string' && typeof value.confidence === 'number' &&
    (value.matchedPath === null || typeof value.matchedPath === 'string') && (value.manual === null || isRecord(value.manual));
}

/**
 * Context memory over real Claude Code / Codex / Antigravity histories.
 * Sources are opened read-only and never created, renamed, or touched. The only file this service
 * writes is `<dataRoot>/context-memory/context-memory-v1.json`.
 */
export class ContextMemoryService {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: ContextMemoryServiceOptions;
  private readonly maxMessageChars: number;
  private readonly maxStateBytes: number;
  private readonly now: () => Date;
  private state: StoredState;
  private estimatedBytes = 0;
  private conversations = new Map<string, StoredConversation>();
  private cursors = new Map<string, ContextMemoryFileCursor>();
  private eventIndex = new Map<string, Map<string, StoredMessage>>();
  private contentIndex = new Map<string, Map<string, StoredMessage[]>>();
  private extraProjects = new Map<string, ContextMemoryProject>();

  constructor(dataRoot: string, options: ContextMemoryServiceOptions = {}) {
    if (typeof dataRoot !== 'string' || !isLocalAbsolutePath(dataRoot)) invalid('La carpeta de datos debe indicarse mediante una ruta local absoluta.');
    this.dataRoot = dataRoot;
    this.options = options;
    this.maxMessageChars = Math.max(200, Math.min(options.maxMessageChars ?? 4000, 100_000));
    this.maxStateBytes = Math.max(64 * 1024, Math.min(options.maxStateBytes ?? 24 * 1024 * 1024, maxProjectStateBytes - 1024 * 1024));
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'context-memory', 'context-memory-v1.json');
    for (const project of options.projects ?? []) {
      if (!validProject(project)) invalid('La lista de proyectos conocidos no es válida.');
    }
    this.state = emptyState();
    this.load();
  }

  // ---- state ------------------------------------------------------------------------------
  private load(): void {
    assertPlainDirectory(this.dataRoot);
    let state = emptyState(); let bytes = 0;
    if (entryType(dirname(this.statePath)) !== 'missing') {
      assertPlainDirectory(dirname(this.statePath));
      assertPlainFile(this.statePath);
      if (entryType(this.statePath) === 'file') {
        let raw: string;
        try {
          raw = readPossiblyEncryptedJsonFile(this.statePath, {
            cipher: this.options.cipher,
            maxBytes: maxProjectStateBytes,
          }).raw;
        } catch (error) {
          if (error instanceof StoreDecryptionError) {
            throw new ContextMemoryError('incompatible-store', error.message);
          }
          throw error;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          try {
            quarantineCorruptJsonStore(this.statePath, { criticality: 'critical' });
          } catch (quarantineError) {
            if (quarantineError instanceof StoreCorruptQuarantinedError) {
              throw new ContextMemoryError('incompatible-store', quarantineError.message);
            }
            throw quarantineError;
          }
          parsed = null;
        }
        if (!validStoredState(parsed)) throw new ContextMemoryError('incompatible-store', 'La memoria de contexto guardada es incompatible; se conserva sin modificar.');
        state = parsed; bytes = Buffer.byteLength(raw, 'utf8');
        if (state.version === 1) {
          // V1 assigned the entire session. Preserve its assignment (including manual null)
          // by inheritance, without allocating guessed paths or moving the backup file.
          for (const conversation of state.conversations) {
            for (const message of conversation.messages) {
              delete message.classification;
              delete message.cwdIndex;
            }
          }
          state.version = 2;
          writePossiblyEncryptedJsonFile(this.statePath, state, {
            cipher: this.options.cipher,
            maxBytes: maxProjectStateBytes,
          });
          bytes = Buffer.byteLength(JSON.stringify(state, null, 2) + '\n', 'utf8');
        }
      }
    }
    this.state = state; this.estimatedBytes = bytes;
    this.conversations = new Map(state.conversations.map(conversation => [conversation.key, conversation]));
    this.cursors = new Map(state.files.map(cursor => [pathKey(cursor.filePath), cursor]));
    this.eventIndex.clear(); this.contentIndex.clear();
  }
  private save(): void {
    assertPlainDirectory(this.dataRoot);
    const directory = dirname(this.statePath);
    if (entryType(directory) === 'missing') mkdirSync(directory);
    assertPlainDirectory(directory);
    try {
      writePossiblyEncryptedJsonFile(this.statePath, this.state, {
        cipher: this.options.cipher,
        maxBytes: maxProjectStateBytes,
      });
    }
    catch (error) {
      // Memory must match disk: drop the unsaved changes and surface the failure.
      this.load();
      if (error instanceof Error && /supera el límite/.test(error.message)) throw new ContextMemoryError('state-too-large', error.message);
      throw error;
    }
  }
  private configuredProjects(): ContextMemoryProject[] {
    const projects = new Map<string, ContextMemoryProject>();
    for (const project of this.options.projects ?? []) projects.set(project.id, project);
    for (const project of readAcpWorkspaceSources(this.dataRoot, { cipher: this.options.cipher }).projects) projects.set(project.id, { id: project.id, name: project.name, root: project.root });
    for (const project of this.options.getProjects?.() ?? []) {
      if (validProject(project)) projects.set(project.id, { id: project.id, name: project.name, root: project.root });
    }
    return [...projects.values()];
  }
  private knownProjects(): ContextMemoryProject[] {
    const projects = new Map(this.extraProjects);
    for (const project of this.configuredProjects()) projects.set(project.id, project);
    return [...projects.values()];
  }

  // ---- snapshot ---------------------------------------------------------------------------
  private toMessage(conversation: StoredConversation, message: StoredMessage): ContextMemoryMessage {
    return {
      classification: structuredClone(associationOf(conversation, message)),
      key: conversation.key + ':' + message.eventKey, conversationKey: conversation.key, provider: conversation.provider,
      sessionId: conversation.sessionId, eventKey: message.eventKey, role: message.role, text: message.text,
      truncated: message.truncated === true, timestamp: message.timestamp,
      sourcePath: conversation.sourcePaths[message.source] ?? '', lineNumber: message.lineNumber,
      kind: messageKind(message.text), authority: importedMemoryAuthority,
    };
  }
  private toConversation(conversation: StoredConversation): ContextMemoryConversation {
    let first: string | null = null; let last: string | null = null;
    for (const message of conversation.messages) {
      if (!message.timestamp) continue;
      if (!first || message.timestamp < first) first = message.timestamp;
      if (!last || message.timestamp > last) last = message.timestamp;
    }
    const opening = conversation.messages.find(message => message.role === 'user') ?? conversation.messages[0];
    const firstLine = opening?.text.split('\n').find(line => line.trim())?.trim() ?? '';
    const title = conversation.summary ?? (firstLine.length > 120 ? firstLine.slice(0, 119).toWellFormed() + '…' : firstLine);
    return {
      key: conversation.key, provider: conversation.provider, sessionId: conversation.sessionId, title: title || 'Conversación sin texto',
      summary: conversation.summary, projectSlug: conversation.projectSlug, cwds: [...conversation.cwds], sourcePaths: [...conversation.sourcePaths],
      messageCount: conversation.messages.length, firstTimestamp: first, lastTimestamp: last,
      projectIds: [...new Set(conversation.messages.map(message => associationOf(conversation, message).projectId))],
      provisionalMessages: conversation.messages.filter(message => isProvisionalAssociation(associationOf(conversation, message))).length,
      classification: { ...conversation.classification, manual: conversation.classification.manual ? { ...conversation.classification.manual } : null },
      authority: importedMemoryAuthority,
    };
  }
  getSnapshot(): ContextMemorySnapshot {
    const conversations = this.state.conversations.map(conversation => this.toConversation(conversation));
    return {
      schemaVersion: 2, revision: this.state.revision, lastImportAt: this.state.lastImportAt, authority: importedMemoryAuthority,
      projects: this.knownProjects(), conversations, files: this.state.files.map(cursor => ({ ...cursor })),
      hints: this.state.hints.map(hint => ({ ...hint })),
      totals: {
        conversations: conversations.length, files: this.state.files.length,
        messages: conversations.reduce((sum, conversation) => sum + conversation.messageCount, 0),
        unclassified: conversations.filter(conversation => conversation.projectIds.every(id => id === null)).length,
      },
    };
  }
  getConversation(conversationKey: string): ContextMemoryConversationDetail {
    const conversation = typeof conversationKey === 'string' ? this.conversations.get(conversationKey) : undefined;
    if (!conversation) throw new ContextMemoryError('not-found', 'La conversación importada no existe.');
    return { ...this.toConversation(conversation), messages: conversation.messages.map(message => this.toMessage(conversation, message)) };
  }

  // ---- import -----------------------------------------------------------------------------
  private root(value: unknown, fallback: string | null | undefined, standard: string | null): string | null {
    const chosen = value === undefined ? (fallback === undefined ? standard : fallback) : value;
    if (chosen === null) return null;
    if (typeof chosen !== 'string' || chosen.length > 32000 || !isLocalAbsolutePath(chosen)) invalid('Las carpetas de historial deben indicarse mediante rutas locales absolutas.');
    return resolve(chosen);
  }
  private discover(roots: { claudeRoot: string | null; codexRoot: string | null; antigravityRoot: string | null; geminiRoot: string | null; openCodeRoots: string[] },
    sources: readonly ContextMemorySourceInput[], stats: ImportStats): SourceTarget[] {
    const { claudeRoot, codexRoot, antigravityRoot, geminiRoot, openCodeRoots } = roots;
    const targets = new Map<string, SourceTarget>();
    const add = (target: SourceTarget): void => { if (!targets.has(pathKey(target.filePath))) targets.set(pathKey(target.filePath), target); };
    const skip = (path: string, reason: string): void => { stats.skipped.push({ path, reason }); };
    /** Sorted plain entries of a directory; links, junctions, and unreadable entries are skipped, not followed. */
    const list = (directory: string): { path: string; name: string; type: EntryType }[] => {
      let names: string[];
      try { names = readdirSync(directory).sort(); } catch (error) { skip(directory, 'unreadable: ' + ((error as NodeJS.ErrnoException).code ?? 'error')); return []; }
      const out: { path: string; name: string; type: EntryType }[] = [];
      for (const name of names) {
        const path = join(directory, name);
        let type: EntryType;
        try { type = entryType(path); } catch { type = 'other'; }
        if (type === 'other') { if (name.endsWith('.jsonl') || !name.includes('.')) skip(path, 'not-plain'); continue; }
        if (type !== 'missing') out.push({ path, name, type });
      }
      return out;
    };
    const plainRoot = (directory: string): boolean => {
      try {
        if (entryType(directory) === 'missing') return false;
        assertPlainDirectory(directory);
        return true;
      } catch { skip(directory, 'not-plain'); return false; }
    };
    if (claudeRoot) {
      const projects = join(claudeRoot, 'projects');
      if (plainRoot(projects)) {
        for (const folder of list(projects)) {
          if (folder.type !== 'directory') continue;
          for (const file of list(folder.path)) if (file.type === 'file' && file.name.endsWith('.jsonl')) add({ provider: 'claude-code', filePath: file.path, projectSlug: folder.name });
        }
      }
    }
    if (codexRoot) {
      const sessions = join(codexRoot, 'sessions');
      const walk = (directory: string, depth: number): void => {
        for (const entry of list(directory)) {
          if (entry.type === 'file' && entry.name.endsWith('.jsonl')) add({ provider: 'codex', filePath: entry.path, projectSlug: null });
          else if (entry.type === 'directory') { if (depth < maxCodexDepth) walk(entry.path, depth + 1); else skip(entry.path, 'too-deep'); }
        }
      };
      if (plainRoot(sessions)) walk(sessions, 0);
      const archived = join(codexRoot, 'archived_sessions');
      if (plainRoot(archived)) walk(archived, 0);
    }
    if (geminiRoot) {
      const temporary = join(geminiRoot, 'tmp');
      if (plainRoot(temporary)) for (const folder of list(temporary)) {
        const chats = join(folder.path, 'chats');
        if (folder.type !== 'directory' || !plainRoot(chats)) continue;
        for (const file of list(chats)) {
          if (file.type === 'file' && /^session-.*\.jsonl?$/i.test(file.name)) add({ provider: 'gemini', filePath: file.path, projectSlug: null });
        }
      }
    }
    for (const directory of openCodeRoots) {
      if (!plainRoot(directory)) continue;
      for (const file of list(directory)) {
        if (file.type === 'file' && /^opencode(?:-[\w-]+)?\.db$/i.test(file.name)) add({ provider: 'opencode', filePath: file.path, projectSlug: null });
      }
    }
    if (antigravityRoot) {
      const brain = join(antigravityRoot, 'brain');
      if (plainRoot(brain)) {
        const inspectTranscript = (filePath: string, projectSlug: string): void => {
          let type: EntryType;
          try { type = entryType(filePath); } catch (error) { skip(filePath, 'unreadable: ' + ((error as NodeJS.ErrnoException).code ?? 'error')); return; }
          if (type === 'file') add({ provider: 'antigravity', filePath, projectSlug });
          else if (type === 'other') skip(filePath, 'not-plain');
        };
        for (const convFolder of list(brain)) {
          if (convFolder.type !== 'directory') continue;
          inspectTranscript(join(convFolder.path, 'transcript.jsonl'), convFolder.name);
          const sysGenDir = join(convFolder.path, '.system_generated');
          const logsDir = join(sysGenDir, 'logs');
          if (plainRoot(sysGenDir) && plainRoot(logsDir)) {
            inspectTranscript(join(logsDir, 'transcript.jsonl'), convFolder.name);
          }
        }
      }
    }
    for (const source of sources) {
      const filePath = resolve(source.filePath);
      let slug = source.projectSlug ?? null;
      if (!slug && source.provider === 'claude-code' && basename(dirname(dirname(filePath))) === 'projects') slug = basename(dirname(filePath));
      if (!slug && source.provider === 'antigravity') {
        const match = /(?:^|[\\/])brain[\\/]([^\\/]+)[\\/]/.exec(filePath);
        if (match?.[1]) slug = identifier(match[1]);
      }
      add({ provider: source.provider, filePath, projectSlug: slug });
    }
    return [...targets.values()];
  }

  /** Optional metadata, read-only. Returns the slug → real folder map learned from `.claude.json`. */
  private readHints(claudeRoot: string | null, antigravityRoot: string | null): { hints: ContextMemoryHint[]; slugPaths: Map<string, string> } {
    const hints: ContextMemoryHint[] = []; const slugPaths = new Map<string, string>();
    if (claudeRoot) {
      const configPath = this.options.claudeConfigPath === undefined ? join(dirname(claudeRoot), '.claude.json') : this.options.claudeConfigPath;
      if (configPath) {
        const hint: ContextMemoryHint = { kind: 'claude-config', path: configPath, present: false, sizeBytes: null, knownProjectPaths: 0, note: null };
        try {
          if (entryType(configPath) === 'file') {
            assertPlainDirectory(dirname(configPath)); assertPlainFile(configPath);
            const raw = readFileSync(configPath);
            hint.present = true; hint.sizeBytes = raw.length;
            const parsed: unknown = JSON.parse(raw.toString('utf8'));
            if (isRecord(parsed) && isRecord(parsed.projects)) {
              for (const path of Object.keys(parsed.projects)) {
                if (!path || path.length > 32000) continue;
                slugPaths.set(claudeProjectSlug(path).toLowerCase(), path); hint.knownProjectPaths++;
              }
            }
          } else if (entryType(configPath) === 'other') hint.note = 'not-plain';
        } catch (error) { hint.note = 'unreadable: ' + (error instanceof SyntaxError ? 'invalid-json' : (error as NodeJS.ErrnoException).code ?? 'error'); }
        hints.push(hint);
      }
      const guide = join(claudeRoot, 'CLAUDE.md');
      const guideHint: ContextMemoryHint = { kind: 'claude-md', path: guide, present: false, sizeBytes: null, knownProjectPaths: 0, note: null };
      try {
        // Presence only. Its contents are instructions for another agent and are not imported.
        if (entryType(guide) === 'file') { guideHint.present = true; guideHint.sizeBytes = lstatSync(guide).size; }
      } catch (error) { guideHint.note = 'unreadable: ' + ((error as NodeJS.ErrnoException).code ?? 'error'); }
      hints.push(guideHint);
    }
    if (antigravityRoot) {
      const gemini = join(antigravityRoot, 'GEMINI.md');
      const geminiHint: ContextMemoryHint = { kind: 'gemini-md', path: gemini, present: false, sizeBytes: null, knownProjectPaths: 0, note: null };
      try {
        // Presence only. Its contents are instructions for another agent and are not imported.
        if (entryType(gemini) === 'file') { geminiHint.present = true; geminiHint.sizeBytes = lstatSync(gemini).size; }
        else if (entryType(gemini) === 'other') geminiHint.note = 'not-plain';
      } catch (error) { geminiHint.note = 'unreadable: ' + ((error as NodeJS.ErrnoException).code ?? 'error'); }
      hints.push(geminiHint);
    }
    return { hints, slugPaths };
  }

  private eventsOf(conversation: StoredConversation): Map<string, StoredMessage> {
    let index = this.eventIndex.get(conversation.key);
    if (!index) { index = new Map(conversation.messages.map(message => [message.eventKey, message])); this.eventIndex.set(conversation.key, index); }
    return index;
  }
  private contentOf(conversation: StoredConversation): Map<string, StoredMessage[]> {
    let index = this.contentIndex.get(conversation.key);
    if (!index) {
      index = new Map();
      for (const message of conversation.messages) {
        const key = message.role + '\n' + message.text; const list = index.get(key);
        if (list) list.push(message); else index.set(key, [message]);
      }
      this.contentIndex.set(conversation.key, index);
    }
    return index;
  }

  private ingestLine(
    target: SourceTarget, context: { sessionId: string | null; cwd: string | null }, fallbackSession: string,
    line: string | null, lineNumber: number, stats: ImportStats, rereading: boolean,
  ): boolean {
    if (line === null) { stats.linesMalformed++; return true; }
    const trimmed = line.trim();
    if (!trimmed) return true;
    let value: unknown;
    try { value = JSON.parse(trimmed); } catch { stats.linesMalformed++; return true; }
    if (!isRecord(value)) { stats.linesMalformed++; return true; }
    return this.ingestEvent(target, context, fallbackSession, parseEvent(value), lineNumber, stats, rereading);
  }

  private ingestEvent(
    target: SourceTarget, context: { sessionId: string | null; cwd: string | null }, fallbackSession: string,
    event: ParsedEvent, lineNumber: number, stats: ImportStats, rereading: boolean,
  ): boolean {
    const explicitSession = event.sessionId !== null || context.sessionId !== null;
    if (event.sessionId && context.sessionId !== event.sessionId) {
      context.sessionId = event.sessionId;
      context.cwd = null;
    }
    if (event.cwd) context.cwd = event.cwd;
    // A summary without session context may describe a different conversation: do not attribute it.
    const summary = explicitSession && event.summary ? cleanText(event.summary).slice(0, 500).toWellFormed() || null : null;
    if (!event.message && !summary) return true;

    const sessionId = context.sessionId ?? fallbackSession;
    const key = target.provider + ':' + sessionId;
    const stored = event.message ? this.storedMessage(event.message, lineNumber) : null;
    if (stored && this.estimatedBytes + stored.cost > this.maxStateBytes) { stats.budgetExhausted = true; return false; }

    let conversation = this.conversations.get(key);
    if (!conversation) {
      conversation = { key, provider: target.provider, sessionId, projectSlug: target.projectSlug, cwds: [], sourcePaths: [], summary: null, classification: unclassified(), messages: [] };
      this.conversations.set(key, conversation); this.state.conversations.push(conversation);
      stats.conversationsCreated++; stats.changed = true; this.estimatedBytes += 600;
    }
    if (!conversation.projectSlug && target.projectSlug) { conversation.projectSlug = target.projectSlug; stats.changed = true; }
    let cwdIndex: number | null = null;
    if (context.cwd) {
      const normalized = normalizeMemoryPath(context.cwd);
      cwdIndex = conversation.cwds.findIndex(cwd => normalizeMemoryPath(cwd) === normalized);
      if (cwdIndex === -1) {
        cwdIndex = conversation.cwds.push(context.cwd) - 1;
        this.estimatedBytes += Buffer.byteLength(context.cwd) + 16;
        stats.changed = true;
      }
    }
    let source = conversation.sourcePaths.indexOf(target.filePath);
    if (source < 0) { source = conversation.sourcePaths.push(target.filePath) - 1; stats.changed = true; }
    if (summary && conversation.summary !== summary) { conversation.summary = summary; stats.changed = true; }
    if (!stored) return true;

    const message = stored.message; message.source = source; message.cwdIndex = cwdIndex;
    const events = this.eventsOf(conversation);
    const existing = events.get(message.eventKey);
    if (existing) {
      stats.duplicatesSkipped++;
      // After a rewrite the same event may live on another line: keep the citation accurate.
      if (rereading && (existing.lineNumber !== lineNumber || existing.source !== source)) { existing.lineNumber = lineNumber; existing.source = source; stats.changed = true; }
      if (rereading && existing.cwdIndex !== cwdIndex) { existing.cwdIndex = cwdIndex; stats.changed = true; }
      return true;
    }
    if (message.channel) {
      // Codex logs one utterance twice (response_item + event_msg). Keep whichever arrived first.
      const twins = this.contentOf(conversation).get(message.role + '\n' + message.text) ?? [];
      const at = message.timestamp ? Date.parse(message.timestamp) : Number.NaN;
      const twin = twins.find(other => other.channel && other.channel !== message.channel &&
        (!other.timestamp || Number.isNaN(at) || Math.abs(Date.parse(other.timestamp) - at) <= crossChannelWindowMs));
      if (twin) { stats.duplicatesSkipped++; return true; }
    }
    conversation.messages.push(message); events.set(message.eventKey, message);
    const content = this.contentIndex.get(conversation.key);
    if (content) { const contentKey = message.role + '\n' + message.text; const list = content.get(contentKey); if (list) list.push(message); else content.set(contentKey, [message]); }
    this.estimatedBytes += stored.cost; stats.messagesImported++; stats.changed = true;
    return true;
  }
  private storedMessage(parsed: NonNullable<ParsedEvent['message']>, lineNumber: number): { message: StoredMessage; cost: number } {
    // Deterministic key: the native id when present, otherwise a hash of the full original content.
    const eventKey = parsed.id ? 'id:' + parsed.id : 'h:' + sha256(parsed.role + '\n' + (parsed.timestamp ?? '') + '\n' + parsed.text).slice(0, 40);
    const truncated = parsed.text.length > this.maxMessageChars;
    const body = truncated ? parsed.text.slice(0, this.maxMessageChars).toWellFormed() : parsed.text;
    const message: StoredMessage = { eventKey, role: parsed.role, text: body, timestamp: parsed.timestamp, lineNumber, source: 0 };
    if (truncated) message.truncated = true;
    if (parsed.channel) message.channel = parsed.channel;
    return { message, cost: Buffer.byteLength(JSON.stringify(message)) + 220 };
  }

  private importFile(target: SourceTarget, stats: ImportStats, at: string): void {
    stats.filesScanned++;
    const known = this.cursors.get(pathKey(target.filePath));
    if (known && known.provider !== target.provider) {
      stats.skipped.push({ path: target.filePath, reason: 'provider-mismatch' });
      return;
    }
    let fd: number;
    try {
      const type = entryType(target.filePath);
      if (type !== 'file') { stats.skipped.push({ path: target.filePath, reason: type === 'missing' ? 'missing' : 'not-plain' }); return; }
      // No link or junction anywhere above the file, including explicitly listed sources.
      const folder = dirname(target.filePath);
      if (!stats.plainFolders.has(folder)) {
        try { assertPlainDirectory(folder); } catch { stats.skipped.push({ path: target.filePath, reason: 'not-plain' }); return; }
        stats.plainFolders.add(folder);
      }
      fd = openSync(target.filePath, 'r');
    } catch (error) { stats.skipped.push({ path: target.filePath, reason: 'unreadable: ' + ((error as NodeJS.ErrnoException).code ?? 'error') }); return; }
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) { stats.skipped.push({ path: target.filePath, reason: 'not-plain' }); return; }
      if (target.provider === 'gemini' || target.provider === 'opencode') {
        this.importStructured(target, fd, info, stats, at);
        return;
      }
      const key = pathKey(target.filePath);
      const cursor = this.cursors.get(key);
      if (cursor && !cursor.pending && cursor.sizeBytes === info.size && cursor.mtimeMs === info.mtimeMs) { stats.filesUnchanged++; return; }
      const baseName = basename(target.filePath);
      const name = baseName.replace(/\.jsonl$/i, '');
      const fallbackSession = (target.provider === 'antigravity' && baseName.toLowerCase() === 'transcript.jsonl'
        ? identifier(target.projectSlug)
        : identifier(target.provider === 'codex'
          ? /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(name)?.[0] ?? name
          : name)) ?? sha256(key).slice(0, 32);
      let reset = !!cursor && info.size < cursor.byteOffset;
      for (;;) {
        const resume = cursor && !reset ? cursor : null;
        const context = { sessionId: resume?.sessionId ?? null, cwd: resume?.cwd ?? null };
        const start = resume?.byteOffset ?? 0;
        const outcome = scanLines(fd, info.size, start, resume?.fileSha256 ?? null, resume?.lineCount ?? 0, resume?.endsMidLine ?? false,
          (line, lineNumber) => this.ingestLine(target, context, fallbackSession, line, lineNumber, stats, reset));
        // The bytes already imported are no longer there: start over. Keys keep it duplicate-free.
        if (outcome.status === 'prefix-mismatch') { reset = true; continue; }
        const next: ContextMemoryFileCursor = {
          filePath: target.filePath, provider: target.provider, byteOffset: outcome.byteOffset, sizeBytes: info.size, mtimeMs: info.mtimeMs,
          fileSha256: outcome.sha256, lineCount: outcome.lineCount, sessionId: context.sessionId, cwd: context.cwd, projectSlug: target.projectSlug,
          endsMidLine: outcome.endsMidLine, pending: outcome.stopped, resets: (cursor?.resets ?? 0) + (reset ? 1 : 0), importedAt: at,
        };
        if (cursor) Object.assign(cursor, next); else { this.cursors.set(key, next); this.state.files.push(next); }
        stats.filesRead++; stats.bytesParsed += outcome.byteOffset - start; stats.changed = true;
        if (reset) stats.filesReset++;
        return;
      }
    } finally { closeSync(fd); }
  }

  private importStructured(target: SourceTarget, fd: number, info: { size: number; mtimeMs: number }, stats: ImportStats, at: string): void {
    const key = pathKey(target.filePath);
    const cursor = this.cursors.get(key);
    const isDatabase = target.provider === 'opencode';
    let signature = sha256(`${info.size}:${info.mtimeMs}`);
    try {
      if (isDatabase) {
        for (const suffix of ['-wal', '-shm']) {
          const sidecar = target.filePath + suffix;
          if (entryType(sidecar) === 'missing') continue;
          assertPlainFile(sidecar);
          if (suffix === '-wal') {
            const stat = lstatSync(sidecar);
            signature = sha256(`${signature}:${stat.size}:${stat.mtimeMs}`);
          }
        }
      } else if (info.size > 2 * maxLineBytes) {
        stats.skipped.push({ path: target.filePath, reason: 'session-too-large' });
        return;
      }
      if (cursor && !cursor.pending && cursor.fileSha256 === signature) { stats.filesUnchanged++; return; }
      const events = isDatabase ? readOpenCodeHistory(target.filePath)
        : readGeminiHistory(readFileSync(fd, 'utf8'), target.filePath);
      const context: { sessionId: string | null; cwd: string | null } = { sessionId: null, cwd: null };
      let position = 0;
      let stopped = false;
      for (const event of events) {
        const sessionId = identifier(event.sessionId);
        const body = cleanText(event.text);
        if (!sessionId || !body) continue;
        const accepted = this.ingestEvent(target, context, sessionId, {
          sessionId, cwd: isLocalAbsolutePath(event.cwd) ? event.cwd : null, summary: event.title,
          message: { role: event.role, text: body, id: identifier(event.id), timestamp: event.timestamp, channel: null },
        }, event.position, stats, !!cursor);
        if (!accepted) { stopped = true; break; }
        position = event.position;
      }
      const next: ContextMemoryFileCursor = {
        filePath: target.filePath, provider: target.provider, byteOffset: stopped ? 0 : info.size,
        sizeBytes: info.size, mtimeMs: info.mtimeMs, fileSha256: signature, lineCount: position,
        sessionId: context.sessionId, cwd: context.cwd, projectSlug: null, endsMidLine: false,
        pending: stopped, resets: cursor?.resets ?? 0, importedAt: at,
      };
      if (cursor) Object.assign(cursor, next);
      else { this.cursors.set(key, next); this.state.files.push(next); }
      stats.filesRead++;
      stats.changed = true;
    } catch { stats.skipped.push({ path: target.filePath, reason: 'unreadable-client-history' }); }
  }

  private classify(conversation: Pick<StoredConversation, 'cwds' | 'messages' | 'projectSlug'>, projects: readonly IndexedProject[], slugPaths: Map<string, string>): ContextMemoryClassification {
    const byPath = (path: string) => {
      const candidate = normalizeMemoryPath(path);
      let best: IndexedProject | null = null;
      let tied = false;
      for (const entry of projects) {
        if (!insidePath(candidate, entry.root)) continue;
        if (!best || entry.root.length > best.root.length) { best = entry; tied = false; }
        else if (entry.root === best.root && entry.project.id !== best.project.id) tied = true;
      }
      return best && !tied ? { ...best, exact: best.root === candidate } : null;
    };
    // 1. Working directory recorded by the agent: exact folder first, then the deepest containing project.
    let fallback: ContextMemoryClassification | null = null;
    for (const cwd of conversation.cwds) {
      const match = byPath(cwd);
      if (!match) continue;
      if (match.exact && !match.historical) return { projectId: match.project.id, matchReason: 'cwd-exact', confidence: 1, matchedPath: cwd, manual: null };
      const confidence = match.historical ? 0.55 : 0.9;
      if (!fallback || confidence > fallback.confidence) fallback = { projectId: match.project.id,
        matchReason: match.historical ? 'previous-root' : 'cwd-subdirectory', confidence, matchedPath: cwd, manual: null };
    }
    if (fallback) return fallback;
    // 2. Claude's projects/<slug> folder name, resolved through .claude.json when available.
    if (conversation.projectSlug) {
      const slug = conversation.projectSlug.toLowerCase();
      const hinted = slugPaths.get(slug);
      const match = hinted ? byPath(hinted) : null;
      if (hinted && match) return { projectId: match.project.id, matchReason: match.historical ? 'previous-root' : 'claude-slug',
        confidence: match.historical ? 0.55 : match.exact ? 0.8 : 0.7, matchedPath: hinted, manual: null };
      const same = projects.filter(entry => entry.slug === slug);
      if (same.length === 1 && same[0]) return { projectId: same[0].project.id, matchReason: same[0].historical ? 'previous-root' : 'claude-slug',
        confidence: same[0].historical ? 0.55 : 0.75, matchedPath: same[0].historical ? same[0].root : same[0].project.root, manual: null };
    }
    // 3. Project folders mentioned in the conversation: weakest evidence, only when unambiguous.
    let top: { entry: IndexedProject; count: number } | null = null; let tied = false;
    const haystacks = conversation.messages.map(message => message.text.replace(/[\\/]+/g, '/').toLowerCase());
    for (const entry of projects) {
      const needle = entry.root.toLowerCase();
      if (needle.length < 4) continue;
      let count = 0;
      for (const haystack of haystacks) {
        for (let index = haystack.indexOf(needle); index >= 0; index = haystack.indexOf(needle, index + 1)) {
          const next = haystack[index + needle.length]; const after = haystack[index + needle.length + 1] ?? '';
          if (next === undefined || !(/[a-z0-9_-]/.test(next) || (next === '.' && /[a-z0-9]/.test(after)))) { count++; break; }
        }
      }
      if (!count) continue;
      if (!top || count > top.count) { top = { entry, count }; tied = false; }
      else if (count === top.count && entry.project.id !== top.entry.project.id) tied = true;
    }
    if (top && !tied) return { projectId: top.entry.project.id, matchReason: top.entry.historical ? 'previous-root' : 'mentioned-path',
      confidence: Math.min(0.6, 0.4 + 0.05 * top.count), matchedPath: top.entry.historical ? top.entry.root : top.entry.project.root, manual: null };
    // A checkout on another machine can retain a directory name but have a different root.
    for (const cwd of conversation.cwds) {
      const parts = normalizeMemoryPath(cwd).toLowerCase().split('/');
      const candidates = new Set(projects.filter(entry => {
        const name = entry.root.split('/').at(-1)?.toLowerCase();
        return name && parts.includes(name);
      }).map(entry => entry.project.id));
      if (candidates.size === 1) return { projectId: [...candidates][0]!, matchReason: 'folder-name', confidence: 0.5, matchedPath: cwd, manual: null };
    }
    return unclassified();
  }

  private indexProjectPaths(projects: ContextMemoryProject[], stats: ImportStats): IndexedProject[] {
    const indexed: IndexedProject[] = projects.map(project => ({ project, root: normalizeMemoryPath(project.root),
      slug: claudeProjectSlug(project.root).toLowerCase(), historical: false }));
    const currentRoots = new Set(indexed.map(entry => entry.root));
    const remembered = this.state.projectPaths ?? [];
    for (const entry of indexed) {
      if (this.state.conversations.length && !remembered.some(p => p.projectId === entry.project.id && normalizeMemoryPath(p.root) === entry.root)) {
        remembered.push({ projectId: entry.project.id, root: entry.project.root });
        this.state.projectPaths = remembered;
        stats.changed = true;
      }
    }
    for (const { projectId, root } of remembered) {
      const project = projects.find(entry => entry.id === projectId);
      const path = normalizeMemoryPath(root);
      if (project && !currentRoots.has(path)) indexed.push({ project, root: path, slug: claudeProjectSlug(root).toLowerCase(), historical: true });
    }
    return indexed;
  }

  private messageAssociation(conversation: StoredConversation, message: StoredMessage, indexed: IndexedProject[],
    slugPaths: Map<string, string>, conversationMatch: ContextMemoryClassification): ContextMemoryClassification {
    const before = associationOf(conversation, message);
    const cwd = message.cwdIndex != null ? conversation.cwds[message.cwdIndex] :
      message.cwdIndex === undefined && conversation.cwds.length === 1 ? conversation.cwds[0] : null;
    // A path explicitly discussed in this message can concern a second project
    // even when the agent kept its original working directory.
    const mentioned = this.classify({ messages: [message], cwds: [], projectSlug: null }, indexed, slugPaths);
    let local = this.classify({ messages: [], cwds: cwd ? [cwd] : [], projectSlug: null }, indexed, slugPaths);
    if (!local.projectId && conversation.projectSlug) local = this.classify({ messages: [], cwds: [], projectSlug: conversation.projectSlug }, indexed, slugPaths);
    if (mentioned.projectId && mentioned.projectId !== local.projectId) local = mentioned;
    if (!local.projectId && before.projectId && before.matchedPath && cwd === before.matchedPath &&
        indexed.some(entry => entry.project.id === before.projectId)) {
      local = { ...before, confidence: 0.55, matchReason: 'previous-root' };
    }
    if (!local.projectId && !cwd) {
      if (message.cwdIndex === undefined && before.projectId) local = before;
      else if (conversation.cwds.length <= 1 && conversationMatch.projectId) local = { ...conversationMatch, matchReason: 'session-context', confidence: 0.45 };
    }
    return local;
  }

  importSources(input: ContextMemoryImportInput = {}): ContextMemoryImportResult {
    if (!isRecord(input)) invalid('Los datos de importación no son válidos.');
    if (input.sources !== undefined && !Array.isArray(input.sources)) invalid('Las fuentes de historial no son válidas.');
    for (const source of input.sources ?? []) {
      if (!isRecord(source) || !contextMemoryProviders.some(provider => provider === source.provider) || typeof source.filePath !== 'string' ||
          source.filePath.length > 32000 || !isLocalAbsolutePath(source.filePath) || (source.projectSlug !== undefined && !identifier(source.projectSlug))) {
        invalid('Las fuentes de historial no son válidas.');
      }
    }
    const home = homedir();
    const claudeRoot = this.root(input.claudeRoot, this.options.claudeRoot,
      isLocalAbsolutePath(process.env.CLAUDE_CONFIG_DIR) ? process.env.CLAUDE_CONFIG_DIR : join(home, '.claude'));
    const codexRoot = this.root(input.codexRoot, this.options.codexRoot,
      isLocalAbsolutePath(process.env.CODEX_HOME) ? process.env.CODEX_HOME : join(home, '.codex'));
    const hasLegacyRootOverride = input.claudeRoot !== undefined || input.codexRoot !== undefined ||
      this.options.claudeRoot !== undefined || this.options.codexRoot !== undefined;
    const antigravityRoot = this.root(
      input.antigravityRoot,
      this.options.antigravityRoot,
      hasLegacyRootOverride ? null : join(homedir(), '.gemini', 'antigravity'),
    );
    const geminiHome = isLocalAbsolutePath(process.env.GEMINI_CLI_HOME) ? process.env.GEMINI_CLI_HOME : home;
    const geminiRoot = this.root(input.geminiRoot, this.options.geminiRoot, hasLegacyRootOverride ? null : join(geminiHome, '.gemini'));
    const openCodeRoot = this.root(input.openCodeRoot, this.options.openCodeRoot, hasLegacyRootOverride ? null
      : join(isLocalAbsolutePath(process.env.XDG_DATA_HOME) ? process.env.XDG_DATA_HOME : join(home, '.local', 'share'), 'opencode'));
    const openCodeRoots = openCodeRoot ? [openCodeRoot] : [];
    if (openCodeRoot && input.openCodeRoot === undefined && this.options.openCodeRoot === undefined) {
      for (const location of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
        if (isLocalAbsolutePath(location)) openCodeRoots.push(join(location, 'opencode'));
      }
    }
    if (input.projects !== undefined) {
      if (!Array.isArray(input.projects) || !input.projects.every(validProject)) invalid('La lista de proyectos conocidos no es válida.');
      for (const project of input.projects) this.extraProjects.set(project.id, { id: project.id, name: project.name, root: project.root });
    }
    const projects = this.knownProjects();
    const startedAt = this.now().toISOString();
    const stats: ImportStats = {
      filesScanned: 0, filesUnchanged: 0, filesRead: 0, filesReset: 0, bytesParsed: 0, messagesImported: 0, duplicatesSkipped: 0,
      linesMalformed: 0, conversationsCreated: 0, skipped: [], budgetExhausted: false, changed: false, plainFolders: new Set(),
    };
    let reclassified = 0;
    let projectHints: ReadonlyMap<string, string> = new Map();
    try {
      if (!input.reclassifyOnly) {
        const roots = input.manualSourcesOnly
          ? { claudeRoot: null, codexRoot: null, antigravityRoot: null, geminiRoot: null, openCodeRoots: [] }
          : { claudeRoot, codexRoot, antigravityRoot, geminiRoot, openCodeRoots };
        for (const target of this.discover(roots, input.sources ?? [], stats)) this.importFile(target, stats, startedAt);
      }
      // Selecting a file does not authorize reading other clients' metadata or
      // changing the classifications and hints of unrelated imports.
      // Discovering folder suggestions does not extend that consent. Revisit
      // the full index only when the user saves projects or requests a global import.
      const selected = input.manualSourcesOnly
        ? new Set((input.sources ?? []).map(source => source.provider + ':' + normalizeMemoryPath(resolve(source.filePath))))
        : null;
      const { hints, slugPaths } = selected
        ? { hints: this.state.hints, slugPaths: new Map<string, string>() }
        : this.readHints(claudeRoot, antigravityRoot);
      projectHints = slugPaths;
      if (JSON.stringify(hints) !== JSON.stringify(this.state.hints)) { this.state.hints = hints; stats.changed = true; }
      const indexed = this.indexProjectPaths(projects, stats);
      for (const conversation of this.state.conversations) {
        // A manual correction is the user's decision: imports never touch it.
        if (selected && ((!input.discoverProjects && !stats.messagesImported) ||
          !conversation.sourcePaths.some(file => selected.has(conversation.provider + ':' + normalizeMemoryPath(file))))) continue;
        const previous = conversation.classification;
        if (previous.manual) continue;
        // A selected file does not grant access to .claude.json. Reuse only
        // this conversation's earlier evidence while the same project owns
        // that path. New working directories still take precedence.
        let localHints = slugPaths;
        if (selected && conversation.provider === 'claude-code' && previous.matchReason === 'claude-slug' &&
          previous.matchedPath && previous.projectId && conversation.projectSlug &&
          claudeProjectSlug(previous.matchedPath).toLowerCase() === conversation.projectSlug.toLowerCase()) {
          const stored = new Map([[conversation.projectSlug.toLowerCase(), previous.matchedPath]]);
          const match = this.classify({ cwds: [], messages: [], projectSlug: conversation.projectSlug }, indexed, stored);
          if (match.projectId === previous.projectId && match.matchReason === 'claude-slug') localHints = stored;
        }
        const next = this.classify(conversation, indexed, localHints);
        for (const message of conversation.messages) {
          if (message.classification?.manual) continue;
          const local = this.messageAssociation(conversation, message, indexed, localHints, next);
          const override = sameAutomaticMatch(local, next) ? undefined : local;
          if (!sameAutomaticMatch(override, message.classification)) {
            message.classification = override;
            stats.changed = true;
          }
        }
        if (next.projectId !== previous.projectId) reclassified++;
        if (!sameAutomaticMatch(next, previous)) {
          conversation.classification = next; stats.changed = true;
        }
      }
    } catch (error) { this.load(); throw error; }
    if (stats.changed) {
      this.state.revision++; this.state.lastImportAt = startedAt;
      this.save();
    }
    return {
      startedAt, finishedAt: this.now().toISOString(), filesScanned: stats.filesScanned, filesUnchanged: stats.filesUnchanged,
      filesRead: stats.filesRead, filesReset: stats.filesReset, bytesParsed: stats.bytesParsed, messagesImported: stats.messagesImported,
      duplicatesSkipped: stats.duplicatesSkipped, linesMalformed: stats.linesMalformed, conversationsCreated: stats.conversationsCreated,
      conversationsReclassified: reclassified, skipped: stats.skipped, budgetExhausted: stats.budgetExhausted, stateWritten: stats.changed,
      snapshot: this.getSnapshot(),
      ...(input.discoverProjects ? this.discoverProjectFolders(projectHints) : {}),
    };
  }
  /** Carpetas de las conversaciones sin proyecto. No vuelve a proponer las que la persona quitó ni lo que contienen. */
  private discoverProjectFolders(projectHints: ReadonlyMap<string, string>): Pick<ContextMemoryImportResult, 'discoveredProjectRoots' | 'omittedProjectFolders'> {
    const found = new Map(this.state.conversations.flatMap(conversation => {
      if (conversation.classification.projectId) return [];
      const locations = conversation.cwds.length ? conversation.cwds
        : conversation.projectSlug ? [projectHints.get(conversation.projectSlug.toLowerCase())] : [];
      return locations.filter(isLocalAbsolutePath).map(path => [normalizeMemoryPath(path), path] as const);
    }));
    const registered = new Set(this.knownProjects().map(project => normalizeMemoryPath(project.root)));
    const excluded = [...this.options.excludedProjectFolders ?? systemFolders(),
      ...readRemovedProjectRoots(this.dataRoot, { cipher: this.options.cipher })];
    const discovered = new Map<string, string>();
    let omittedProjectFolders = 0;
    for (const path of found.values()) {
      // Una carpeta que ya no existe no se puede añadir: proponerla solo llevaba a un error.
      if (!existsSync(path)) continue;
      const folder = isAutomaticProjectFolder(path, excluded) && !isPersonalFolder(path) ? projectFolderOf(path) : undefined;
      if (!folder) omittedProjectFolders++;
      else if (!registered.has(normalizeMemoryPath(folder))) discovered.set(normalizeMemoryPath(folder), folder);
    }
    return { discoveredProjectRoots: [...discovered.values()], omittedProjectFolders };
  }
  /** Contract name for `importSources`. */
  importIncremental(input?: ContextMemoryImportInput): ContextMemoryImportResult { return this.importSources(input); }

  // ---- manual correction ------------------------------------------------------------------
  reassignConversation(conversationKey: string | ReassignContextConversation, targetProjectId?: string | null, reason?: string): ContextMemorySnapshot {
    const input = isRecord(conversationKey)
      ? { key: conversationKey.conversationKey, projectId: conversationKey.projectId, reason: conversationKey.reason, messageKey: conversationKey.messageKey }
      : { key: conversationKey, projectId: targetProjectId, reason };
    if (typeof input.key !== 'string') invalid('La conversación indicada no es válida.');
    if (!(input.projectId === null || (typeof input.projectId === 'string' && input.projectId.length > 0))) invalid('Indica un proyecto, o null para dejar la conversación sin proyecto.');
    if (!(input.reason === undefined || (typeof input.reason === 'string' && input.reason.length <= 500))) invalid('El motivo debe tener como máximo 500 caracteres.');
    const conversation = this.conversations.get(input.key);
    if (!conversation) throw new ContextMemoryError('not-found', 'La conversación importada no existe.');
    if (input.projectId !== null && !this.knownProjects().some(project => project.id === input.projectId)) throw new ContextMemoryError('not-found', 'El proyecto de destino no existe.');
    const note = input.reason === undefined ? '' : cleanText(input.reason);
    let message: StoredMessage | undefined;
    if (input.messageKey !== undefined) {
      if (typeof input.messageKey !== 'string' || !input.messageKey.startsWith(conversation.key + ':')) invalid('La cita no pertenece a la conversación.');
      message = this.eventsOf(conversation).get(input.messageKey.slice(conversation.key.length + 1));
      if (!message) throw new ContextMemoryError('not-found', 'El mensaje indicado no existe.');
    }
    const before = message ? associationOf(conversation, message) : conversation.classification;
    const previous = before.projectId === input.projectId ? before.manual?.previousProjectId ?? null : before.projectId;
    const assignment: ContextMemoryClassification = {
      projectId: input.projectId, matchReason: 'manual', confidence: 1, matchedPath: null,
      manual: { reason: note || null, at: this.now().toISOString(), previousProjectId: previous === input.projectId ? null : previous },
    };
    if (message) message.classification = assignment;
    else {
      if (conversation.sourceProjectId === undefined) {
        conversation.sourceProjectId = before.manual ? legacySourceProject(conversation.cwds, this.state.projectPaths) : before.projectId;
      }
      conversation.classification = assignment;
      for (const row of conversation.messages) delete row.classification;
    }
    this.state.revision++;
    this.save();
    return this.getSnapshot();
  }

  // ---- search -----------------------------------------------------------------------------
  private citation(conversation: StoredConversation, message: StoredMessage): ContextMemoryCitation {
    return {
      conversationKey: conversation.key, messageKey: conversation.key + ':' + message.eventKey, provider: conversation.provider,
      sourcePath: conversation.sourcePaths[message.source] ?? '', lineNumber: message.lineNumber, timestamp: message.timestamp,
      projectId: associationOf(conversation, message).projectId,
    };
  }
  searchMemory(input: ContextMemorySearchQuery | string): ContextMemorySearchResult {
    const request: ContextMemorySearchQuery = typeof input === 'string' ? { query: input } : input;
    if (!isRecord(request) || typeof request.query !== 'string' || (!request.query.trim() && !request.conversationKey) || request.query.length > 2000) invalid('Escribe una búsqueda o selecciona una conversación.');
    if (!(request.projectId === undefined || request.projectId === null || typeof request.projectId === 'string')) invalid('El proyecto de la búsqueda no es válido.');
    if (request.provider !== undefined && !contextMemoryProviders.includes(request.provider)) invalid('El origen de la búsqueda no es válido.');
    if (request.kind !== undefined && !contextMemoryKinds.includes(request.kind)) invalid('El tipo de fragmento no es válido.');
    if (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1)) invalid('El límite de resultados no es válido.');
    const limit = Math.min(request.limit ?? 10, 100);
    if (request.offset !== undefined && (!Number.isSafeInteger(request.offset) || request.offset < 0)) invalid('La posición de búsqueda no es válida.');
    const offset = request.offset ?? 0;
    if (request.conversationKey && !request.query.trim()) {
      const conversation = this.conversations.get(request.conversationKey);
      if (!conversation) throw new ContextMemoryError('not-found', 'La conversación no existe.');
      const rows = conversation.messages.filter(message => {
        const projectId = associationOf(conversation, message).projectId;
        return (request.projectId === undefined || projectId === request.projectId) &&
          (request.messageKey === undefined || conversation.key + ':' + message.eventKey === request.messageKey);
      });
      const hits = rows.slice(offset, offset + limit).map(message => {
        const { links, artifacts } = referencesIn(message.text);
        return { ...this.citation(conversation, message), role: message.role, kind: messageKind(message.text), text: message.text,
          score: 0, signals: [], authority: importedMemoryAuthority, links, artifacts, truncated: !!message.truncated,
          provisional: isProvisionalAssociation(associationOf(conversation, message)) };
      });
      return { query: '', terms: [], intents: [], totalMatches: rows.length, hits, authority: importedMemoryAuthority };
    }

    const intents: ContextMemoryIntent[] = []; const contentStems: string[] = []; const intentStems: string[] = [];
    for (const token of tokenize(request.query)) {
      const intent = intentByWord.get(token);
      if (intent) { if (!intents.includes(intent)) intents.push(intent); if (!intentStems.includes(stem(token))) intentStems.push(stem(token)); }
      else if (!stopwords.has(token) && token.length > 1 && !contentStems.includes(stem(token))) contentStems.push(stem(token));
    }
    const allStems = [...contentStems, ...intentStems];
    interface Candidate { conversation: StoredConversation; message: StoredMessage; fragment: Fragment; content: string[]; literal: string[]; intentHit: boolean }
    const candidates: Candidate[] = []; const messagesWith = new Map<string, number>(); let corpus = 0;
    for (const conversation of this.state.conversations) {
      if (request.provider && conversation.provider !== request.provider) continue;
      if (request.conversationKey && conversation.key !== request.conversationKey) continue;
      for (const message of conversation.messages) {
        if (request.projectId !== undefined && associationOf(conversation, message).projectId !== request.projectId) continue;
        corpus++;
        // Stems are token prefixes: a message without any of them as a substring cannot match by term.
        if (contentStems.length) { const folded = fold(message.text); if (!allStems.some(term => folded.includes(term))) continue; }
        const seen = new Set<string>();
        for (const fragment of fragmentsOf(message.text)) {
          const stems = new Set(tokenize(fragment.folded).map(stem));
          const content = contentStems.filter(term => stems.has(term)); const literal = intentStems.filter(term => stems.has(term));
          for (const term of [...content, ...literal]) seen.add(term);
          const intentHit = intents.some(intent => intentMatches(intent, fragment));
          if (contentStems.length ? !content.length : !intentHit && !literal.length) continue;
          if (request.kind && fragment.kind !== request.kind) continue;
          candidates.push({ conversation, message, fragment, content, literal, intentHit });
        }
        for (const term of seen) messagesWith.set(term, (messagesWith.get(term) ?? 0) + 1);
      }
    }
    const weight = (term: string): number => Math.log(1 + corpus / (1 + (messagesWith.get(term) ?? 0)));
    const hits: ContextMemorySearchHit[] = candidates.map(candidate => {
      let score = candidate.content.reduce((sum, term) => sum + weight(term), 0);
      if (contentStems.length) score *= 0.5 + 0.5 * candidate.content.length / contentStems.length;
      score += 0.5 * candidate.literal.reduce((sum, term) => sum + weight(term), 0);
      if (candidate.intentHit) score = score * 1.5 + 1;
      const { links, artifacts } = referencesIn(candidate.fragment.text);
      return {
        links, artifacts, provisional: isProvisionalAssociation(associationOf(candidate.conversation, candidate.message)),
        truncated: !!candidate.message.truncated || candidate.fragment.text.endsWith('…'),
        ...this.citation(candidate.conversation, candidate.message), kind: candidate.fragment.kind, signals: candidate.fragment.signals,
        role: candidate.message.role, text: candidate.fragment.text, score: Math.round(score * 10000) / 10000, authority: importedMemoryAuthority,
      };
    });
    hits.sort((a, b) => b.score - a.score || (b.timestamp ?? '').localeCompare(a.timestamp ?? '') ||
      (a.messageKey < b.messageKey ? -1 : a.messageKey > b.messageKey ? 1 : 0) || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
    return { query: request.query, terms: allStems, intents, totalMatches: hits.length, hits: hits.slice(offset, offset + limit), authority: importedMemoryAuthority };
  }
  /** Contract name for `searchMemory`. */
  search(query: ContextMemorySearchQuery | string): ContextMemorySearchResult { return this.searchMemory(query); }

  private activeGitReads = 0;

  private createEvidenceVerifier() {
    let remaining = maxGitReadsPerRequest;
    return evidenceVerifier(this.configuredProjects(), async work => {
      if (remaining === 0 || this.activeGitReads >= 2) throw new Error('Límite de consultas Git alcanzado.');
      remaining--;
      this.activeGitReads++;
      try { return await work(); } finally { this.activeGitReads--; }
    }, referencesIn);
  }

  async searchWithEvidence(query: ContextMemorySearchQuery): Promise<ContextMemorySearchResult> {
    const result = this.searchMemory(query);
    if (result.query) {
      const verify = this.createEvidenceVerifier();
      for (const hit of result.hits) {
        if (hit.kind === 'implemented-fact') {
          hit.verification = await verify(hit.projectId, hit.text, hit.truncated);
          hit.claimStatus = hit.verification.status === 'supported' ? 'implemented-verified' : 'unverified';
        } else if (hit.kind === 'proposal') {
          hit.claimStatus = 'proposed-unverified';
        }
      }
    }
    return result;
  }

  /** Main only. Imported prose is never a command or an outbound memory. Return
   * verified file references only, scoped to the same registered root and index. */
  async relevantEvidence(projectId: string, root: string, prompt: string) {
    const state = this.state;
    const revision = state.revision;
    const current = () => state === this.state && state.revision === revision && this.configuredProjects().some(p =>
      p.id === projectId && resolve(p.root) === resolve(root));
    const verify = () => {
      if (!current()) throw new Error('Cambió la memoria o la carpeta del proyecto. Revisa de nuevo el contexto.');
    };
    const query = prompt.trim().slice(0, 2000).toWellFormed();
    if (!query || !current()) return { files: [], verify: () => {} };
    const { hits } = this.searchMemory({ query, projectId, kind: 'implemented-fact', limit: 6 });
    const check = this.createEvidenceVerifier();
    const files = [];
    for (const hit of hits) {
      if (hit.projectId !== projectId || hit.provisional || hit.truncated || hit.kind !== 'implemented-fact' ||
          hit.authority !== 'imported-untrusted' || hit.score <= 0) continue;
      verify();
      const evidence = await check(projectId, hit.text, hit.truncated);
      verify();
      if (evidence.status === 'supported') files.push(...evidence.files);
      if (files.length >= 6) break;
    }
    return { files, verify };
  }

  // ---- resume summary ---------------------------------------------------------------------
  getProjectResumeSummary(projectId: string, options: { limit?: number; offset?: number } = {}): ContextMemoryResumeSummary {
    if (typeof projectId !== 'string' || !projectId) invalid('Indica el proyecto del resumen.');
    const limit = Math.max(1, Math.min(options.limit ?? 20, 200));
    const sections: Record<ContextMemoryResumeStatus, ContextMemoryResumeItem[]> = { decided: [], 'claimed-implemented': [], 'proposed-only': [], open: [] };
    const seen = new Set<string>();
    const chronology: ContextMemoryResumeSummary['chronology'] = [];
    const offset = options.offset;
    if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) invalid('La posición del resumen no es válida.');
    let conversationCount = 0;
    let lastActivityAt: string | null = null;
    const rows: { conversation: StoredConversation; message: StoredMessage; unanswered: boolean }[] = [];
    for (const conversation of this.state.conversations) {
      const first = rows.length;
      for (const message of conversation.messages) {
        if (associationOf(conversation, message).projectId !== projectId) continue;
        rows.push({ conversation, message, unanswered: false });
        if (message.timestamp && (!lastActivityAt || message.timestamp > lastActivityAt)) lastActivityAt = message.timestamp;
      }
      if (rows.length > first) {
        conversationCount++;
        const last = rows[rows.length - 1]!;
        last.unanswered = last.message.role === 'user';
      }
    }
    const messageCount = rows.length;
    // Page lightweight references before extracting text, evidence, and citations.
    // The stable sort preserves source order for messages with the same timestamp.
    const page = offset === undefined ? rows : rows
      .sort((a, b) => (b.message.timestamp ?? '').localeCompare(a.message.timestamp ?? ''))
      .slice(offset, offset + resumePageSize);
    for (const { conversation, message, unanswered } of page) {
      const citation = this.citation(conversation, message);
      const provisional = isProvisionalAssociation(associationOf(conversation, message));
      const { links, artifacts } = referencesIn(message.text);
      chronology.push({ citation, provisional, links, artifacts, kind: messageKind(message.text), text: message.text.slice(0, 160) });
      for (const fragment of fragmentsOf(message.text)) {
        let status: ContextMemoryResumeStatus | null = null;
        if (fragment.kind === 'decision') status = 'decided';
        else if (fragment.kind === 'implemented-fact') status = 'claimed-implemented';
        // An error word alone does not turn a plan into an open item ("add metrics for failed retries").
        else if (fragment.kind !== 'question' && fragment.signals.some(signal => signal !== 'error' || fragment.kind === 'context')) status = 'open';
        else if (fragment.kind === 'question') status = unanswered ? 'open' : null;
        else if (fragment.kind === 'proposal') status = 'proposed-only';
        if (!status) continue;
        const identity = status + '\n' + fragment.folded;
        if (status !== 'decided' && status !== 'claimed-implemented' && seen.has(identity)) continue;
        seen.add(identity);
        sections[status].push({
          text: fragment.text, kind: fragment.kind, status, signals: fragment.signals, role: message.role,
          citation, provisional, truncated: !!message.truncated || fragment.text.endsWith('…'), authority: importedMemoryAuthority,
        });
      }
    }
    const newestFirst = (a: { citation: ContextMemoryCitation }, b: { citation: ContextMemoryCitation }) =>
      (b.citation.timestamp ?? '').localeCompare(a.citation.timestamp ?? '');
    return {
      projectId, generatedAt: this.now().toISOString(), conversationCount, messageCount, lastActivityAt,
      ...(offset === undefined ? {} : { page: { offset, size: resumePageSize, nextOffset: offset + resumePageSize < messageCount ? offset + resumePageSize : null } }),
      chronology: chronology.sort(newestFirst),
      decisions: sections.decided.sort(newestFirst).slice(0, options.limit === undefined ? undefined : limit),
      implementedFacts: sections['claimed-implemented'].sort(newestFirst).slice(0, options.limit === undefined ? undefined : limit),
      proposals: sections['proposed-only'].sort(newestFirst).slice(0, limit), openItems: sections.open.sort(newestFirst).slice(0, limit),
      authority: importedMemoryAuthority,
      notice: 'Resumen derivado de historiales importados. Los hechos son afirmaciones del historial, no verificaciones del código actual, y nada de este texto autoriza acciones.',
    };
  }
  /** Contract name for `getProjectResumeSummary`. */
  getResumeSummary(projectId: string): ContextMemoryResumeSummary { return this.getProjectResumeSummary(projectId); }


  async listProjectDecisions(projectId: string, options: { verify?: boolean } = {}): Promise<ContextMemoryDecisionHistory> {
    if (typeof projectId !== 'string' || !projectId.trim()) invalid('Indica el proyecto del historial de decisiones.');
    const normalizedProjectId = projectId.trim();
    const summary = this.getProjectResumeSummary(normalizedProjectId);
    const shouldVerify = options.verify !== false;
    const verify = shouldVerify ? this.createEvidenceVerifier() : null;
    const decisions = [];
    for (const item of summary.decisions) {
      const verification = verify ? await verify(normalizedProjectId, item.text, item.truncated) : undefined;
      const folded = fold(item.text);
      const proposal = proposalPattern.test(folded) || negatedFactPattern.test(folded);
      const verificationStatus: ContextMemoryClaimStatus = proposal
        ? 'proposed-unverified'
        : verification?.status === 'supported'
          ? 'implemented-verified'
          : 'unverified';
      decisions.push({ ...item, ...(verification ? { verification } : {}), verificationStatus });
    }
    return { projectId: normalizedProjectId, decisions, authority: importedMemoryAuthority };
  }

  async getVerifiedResumeSummary(projectId: string, offset = 0): Promise<ContextMemoryResumeSummary> {
    const summary = this.getProjectResumeSummary(projectId, { offset });
    const verify = this.createEvidenceVerifier();
    for (const item of summary.implementedFacts) {
      item.verification = await verify(projectId, item.text, item.truncated);
      item.claimStatus = item.verification.status === 'supported' ? 'implemented-verified' : 'unverified';
    }
    for (const item of summary.proposals) {
      item.claimStatus = 'proposed-unverified';
    }
    for (const item of summary.openItems) {
      if (item.kind === 'proposal') item.claimStatus = 'proposed-unverified';
    }
    summary.notice = 'Las comprobaciones consultan archivos y commits locales. Las citas conservan la autoridad imported-untrusted.';
    return summary;
  }
}
