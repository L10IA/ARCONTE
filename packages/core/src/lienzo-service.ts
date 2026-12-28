import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  lienzoActors,
  lienzoButtonVariants,
  lienzoLimits,
  lienzoNodeKinds,
  lienzoSchemaVersion,
  lienzoVideoTrackKinds,
  LienzoError,
  type ApplyLienzoOperationsInput,
  type CreateLienzoDocumentInput,
  type LienzoActor,
  type LienzoChangeEvent,
  type LienzoDesignToken,
  type LienzoDocument,
  type LienzoDocumentSummary,
  type LienzoFrame,
  type LienzoNode,
  type LienzoNodeStyle,
  type LienzoOperation,
  type LienzoTouchedTargets,
  type LienzoVideoClip,
  type LienzoVideoTrack,
  type LienzoViewport,
  type PrototypeRevisionInput,
  type SavePrototypeStudioInput,
} from '../../contracts/src/lienzo.ts';
import { LienzoPrototypeStore } from './lienzo-prototype-store.ts';
import { assertNoSymlinkSegments, readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';

export { LienzoError };

const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_LIENZO_STATE_BYTES = 64 * 1024 * 1024;
const LIENZO_STATE_LIMIT_MESSAGE = 'El almacén de LIENZO supera el límite de 64 MiB.';
const ID_PATTERN = /^[a-zA-Z0-9._:-]{1,96}$/;
const SAFE_COLOR_PATTERN = /^(?:#[0-9a-f]{3,8}|var\(--[a-z0-9-]{1,48}\)|transparent|rgba?\([0-9.,\s%]{1,40}\))$/i;

interface DocumentContentSnapshot {
  viewport: LienzoViewport;
  frames: LienzoFrame[];
  nodes: LienzoNode[];
  tokens: LienzoDesignToken[];
  tracks: LienzoVideoTrack[];
  clips: LienzoVideoClip[];
}

type EntityCollection = 'frames' | 'nodes' | 'tokens' | 'tracks' | 'clips';
const ENTITY_COLLECTIONS: readonly EntityCollection[] = ['frames', 'nodes', 'tokens', 'tracks', 'clips'];
const TOUCHED_KEY: Record<EntityCollection, keyof Required<LienzoTouchedTargets>> = {
  frames: 'frameIds',
  nodes: 'nodeIds',
  tokens: 'tokenIds',
  tracks: 'trackIds',
  clips: 'clipIds',
};
type Entity = { id: string } & Record<string, unknown>;

/**
 * Cambio de un elemento dentro de un lote. Guardar el estado anterior y el
 * posterior de cada elemento tocado permite construir la operación inversa de
 * ese lote sin tocar los elementos que cambiaron otros actores.
 */
interface EntityChange {
  collection: EntityCollection;
  id: string;
  from: Entity | null;
  to: Entity | null;
  fromIndex: number;
  toIndex: number;
}

interface HistoryEntry {
  changes: EntityChange[];
  viewport?: { from: LienzoViewport; to: LienzoViewport };
}

interface ClipWindow {
  clipId: string;
  trackId: string;
  startSec: number;
  endSec: number;
}

interface RevisionLogEntry {
  revision: number;
  actor: LienzoActor;
  touched: Required<LienzoTouchedTargets>;
  clipWindows: ClipWindow[];
}

type ActorStacks = Partial<Record<LienzoActor, HistoryEntry[]>>;

interface StoredLienzoDocument extends DocumentContentSnapshot {
  schemaVersion: typeof lienzoSchemaVersion;
  id: string;
  projectId: string;
  name: string;
  revision: number;
  lastActor: LienzoActor;
  undoStacks: ActorStacks;
  redoStacks: ActorStacks;
  revisionLog: RevisionLogEntry[];
  createdAt: string;
  updatedAt: string;
}

interface OperationContext {
  actor: LienzoActor;
  nowMs: number;
}

interface PersistedLienzoState {
  schemaVersion: typeof lienzoSchemaVersion;
  documents: StoredLienzoDocument[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireText(value: unknown, maxChars: number, field: string): string {
  if (typeof value !== 'string' || !value.isWellFormed()) {
    throw new LienzoError('invalid-input', `El campo ${field} debe ser texto válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxChars) {
    throw new LienzoError('invalid-input', `El campo ${field} debe tener entre 1 y ${maxChars} caracteres.`);
  }
  return trimmed;
}

function optionalText(value: unknown, maxChars: number, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > maxChars) {
    throw new LienzoError('invalid-input', `El campo ${field} supera el límite seguro de ${maxChars} caracteres.`);
  }
  return value;
}

function finiteNumber(value: unknown, field: string, min = -100_000, max = 100_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new LienzoError('invalid-input', `El campo numérico ${field} está fuera del rango permitido.`);
  }
  return Number(value.toFixed(3));
}

function positiveSize(value: unknown, field: string, min = 1, max = 32_768): number {
  return finiteNumber(value, field, min, max);
}

function validateSafeId(value: unknown, fallbackPrefix: string): string {
  if (value === undefined) return `${fallbackPrefix}-${randomUUID().slice(0, 8)}`;
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new LienzoError('invalid-input', `Identificador inválido para ${fallbackPrefix}.`);
  }
  return value;
}

function validateColor(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !SAFE_COLOR_PATTERN.test(value.trim())) {
    throw new LienzoError('invalid-input', 'Color no admitido en el documento de LIENZO.');
  }
  return value.trim();
}

function validateRelativeAssetPath(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > lienzoLimits.maxPathChars || !value.isWellFormed()) {
    throw new LienzoError('unsafe-path', `Ruta inválida en ${field}.`);
  }
  const normalized = value.trim().replaceAll('\\', '/');
  if (/[\0\r\n]/.test(normalized) || /^[a-z][a-z0-9+.-]*:/i.test(normalized) || normalized.startsWith('/')) {
    throw new LienzoError('unsafe-path', `${field} debe ser una ruta relativa dentro del proyecto.`);
  }
  if (normalized.split('/').some(seg => seg === '..')) {
    throw new LienzoError('unsafe-path', `${field} no puede escapar del proyecto con "..".`);
  }
  return normalized;
}

function validateOptionalSha256(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new LienzoError('invalid-input', `${field} debe ser un SHA-256 hexadecimal de 64 caracteres.`);
  }
  return value.toLowerCase();
}

function sanitizeStyle(raw: unknown): LienzoNodeStyle | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) throw new LienzoError('invalid-input', 'style debe ser un objeto plano.');
  const style: LienzoNodeStyle = {};
  if (raw.fill !== undefined) style.fill = validateColor(raw.fill, 'transparent');
  if (raw.stroke !== undefined) style.stroke = validateColor(raw.stroke, 'transparent');
  if (raw.strokeWidth !== undefined) style.strokeWidth = finiteNumber(raw.strokeWidth, 'style.strokeWidth', 0, 64);
  if (raw.radius !== undefined) style.radius = finiteNumber(raw.radius, 'style.radius', 0, 512);
  if (raw.opacity !== undefined) style.opacity = finiteNumber(raw.opacity, 'style.opacity', 0, 1);
  if (raw.fontSize !== undefined) style.fontSize = finiteNumber(raw.fontSize, 'style.fontSize', 8, 256);
  if (raw.fontWeight !== undefined) style.fontWeight = finiteNumber(raw.fontWeight, 'style.fontWeight', 100, 900);
  if (raw.textAlign !== undefined) {
    if (raw.textAlign !== 'left' && raw.textAlign !== 'center' && raw.textAlign !== 'right') {
      throw new LienzoError('invalid-input', 'style.textAlign debe ser left, center o right.');
    }
    style.textAlign = raw.textAlign;
  }
  return style;
}

function cloneContent(doc: DocumentContentSnapshot): DocumentContentSnapshot {
  return structuredClone({
    viewport: doc.viewport,
    frames: doc.frames,
    nodes: doc.nodes,
    tokens: doc.tokens,
    tracks: doc.tracks,
    clips: doc.clips,
  });
}

function stableJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, v: unknown) =>
    isPlainObject(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v,
  );
}

function entityList(content: DocumentContentSnapshot, collection: EntityCollection): Entity[] {
  return content[collection] as unknown as Entity[];
}

function emptyTouched(): Required<LienzoTouchedTargets> {
  return { frameIds: [], nodeIds: [], trackIds: [], clipIds: [], tokenIds: [] };
}

/** Compara dos estados y devuelve el lote como cambios por elemento (incluye efectos en cascada). */
function diffContent(before: DocumentContentSnapshot, after: DocumentContentSnapshot): HistoryEntry {
  const changes: EntityChange[] = [];
  for (const collection of ENTITY_COLLECTIONS) {
    const prev = entityList(before, collection);
    const next = entityList(after, collection);
    const prevIdx = new Map(prev.map((e, i) => [e.id, i]));
    const nextIdx = new Map(next.map((e, i) => [e.id, i]));
    const ids = new Set([...prevIdx.keys(), ...nextIdx.keys()]);
    for (const id of ids) {
      const pi = prevIdx.get(id);
      const ni = nextIdx.get(id);
      const from = pi === undefined ? null : prev[pi]!;
      const to = ni === undefined ? null : next[ni]!;
      if (stableJson(from) === stableJson(to)) continue;
      changes.push({
        collection,
        id,
        from: from ? structuredClone(from) : null,
        to: to ? structuredClone(to) : null,
        fromIndex: pi ?? -1,
        toIndex: ni ?? -1,
      });
    }
  }
  const entry: HistoryEntry = { changes };
  if (stableJson(before.viewport) !== stableJson(after.viewport)) {
    entry.viewport = { from: structuredClone(before.viewport), to: structuredClone(after.viewport) };
  }
  return entry;
}

function isEmptyEntry(entry: HistoryEntry): boolean {
  return entry.changes.length === 0 && !entry.viewport;
}

function touchedFromEntry(entry: HistoryEntry): Required<LienzoTouchedTargets> {
  const touched = emptyTouched();
  for (const change of entry.changes) touched[TOUCHED_KEY[change.collection]].push(change.id);
  return touched;
}

function clipWindowsFromEntry(entry: HistoryEntry): ClipWindow[] {
  const windows: ClipWindow[] = [];
  for (const change of entry.changes) {
    if (change.collection !== 'clips' || !change.to) continue;
    const clip = change.to as unknown as LienzoVideoClip;
    windows.push({ clipId: clip.id, trackId: clip.trackId, startSec: clip.startSec, endSec: clip.startSec + clip.durationSec });
  }
  return windows;
}

function invertEntry(entry: HistoryEntry): HistoryEntry {
  return {
    changes: entry.changes.map(c => ({
      collection: c.collection,
      id: c.id,
      from: c.to,
      to: c.from,
      fromIndex: c.toIndex,
      toIndex: c.fromIndex,
    })),
    ...(entry.viewport ? { viewport: { from: entry.viewport.to, to: entry.viewport.from } } : {}),
  };
}

function compactTouched(touched: Required<LienzoTouchedTargets>): LienzoTouchedTargets {
  const out: LienzoTouchedTargets = {};
  for (const key of Object.keys(touched) as Array<keyof LienzoTouchedTargets>) {
    if (touched[key].length > 0) out[key] = [...new Set(touched[key])];
  }
  return out;
}

function sanitizeDeclaredTouched(raw: unknown): Required<LienzoTouchedTargets> {
  const touched = emptyTouched();
  if (raw === undefined) return touched;
  if (!isPlainObject(raw)) throw new LienzoError('invalid-input', 'touched debe ser un objeto.');
  for (const key of Object.keys(touched) as Array<keyof LienzoTouchedTargets>) {
    const list = raw[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > lienzoLimits.maxTouchedIdsPerKind) {
      throw new LienzoError('invalid-input', `touched.${key} debe ser una lista de hasta ${lienzoLimits.maxTouchedIdsPerKind} identificadores.`);
    }
    for (const id of list) {
      if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        throw new LienzoError('invalid-input', `Identificador inválido en touched.${key}.`);
      }
      touched[key].push(id);
    }
  }
  return touched;
}

function mergeTouched(a: Required<LienzoTouchedTargets>, b: Required<LienzoTouchedTargets>): Required<LienzoTouchedTargets> {
  const out = emptyTouched();
  for (const key of Object.keys(out) as Array<keyof LienzoTouchedTargets>) {
    out[key] = [...new Set([...a[key], ...b[key]])];
  }
  return out;
}

/** Revisa la integridad referencial tras deshacer o rehacer: nodos con marco existente y clips con pista existente. */
function assertReferentialIntegrity(content: DocumentContentSnapshot): void {
  const frameIds = new Set(content.frames.map(f => f.id));
  const trackIds = new Set(content.tracks.map(t => t.id));
  for (const node of content.nodes) {
    if (node.frameId !== null && !frameIds.has(node.frameId)) {
      throw new LienzoError('conflict', `No se puede revertir: el nodo ${node.id} quedaría sin su marco ${node.frameId}.`);
    }
  }
  for (const clip of content.clips) {
    if (!trackIds.has(clip.trackId)) {
      throw new LienzoError('conflict', `No se puede revertir: el clip ${clip.id} quedaría sin su pista ${clip.trackId}.`);
    }
  }
}

function hasActiveLease(holder: { lockedBy?: LienzoActor | null; leaseUntil?: string | null } | undefined, ctx: OperationContext): boolean {
  if (!holder?.lockedBy || holder.lockedBy === ctx.actor || !holder.leaseUntil) return false;
  const until = Date.parse(holder.leaseUntil);
  return Number.isFinite(until) && until > ctx.nowMs;
}

/** La edición humana siempre prevalece; un agente no puede tocar lo que otro actor tiene bloqueado. */
function assertNotLocked(
  holder: { lockedBy?: LienzoActor | null; leaseUntil?: string | null } | undefined,
  ctx: OperationContext,
  label: string,
): void {
  if (ctx.actor === 'user') return;
  if (hasActiveLease(holder, ctx)) {
    throw new LienzoError('locked', `${label} está bloqueado por ${holder!.lockedBy} hasta ${holder!.leaseUntil}.`);
  }
}

function sanitizeLockFields(
  raw: Record<string, unknown>,
  ctx: OperationContext,
  field: string,
): { lockedBy?: LienzoActor | null; leaseUntil?: string | null } {
  const out: { lockedBy?: LienzoActor | null; leaseUntil?: string | null } = {};
  if (raw.lockedBy !== undefined) {
    if (raw.lockedBy !== null && (typeof raw.lockedBy !== 'string' || !(lienzoActors as readonly string[]).includes(raw.lockedBy))) {
      throw new LienzoError('invalid-input', `${field}.lockedBy debe ser un actor válido o null.`);
    }
    if (ctx.actor !== 'user' && raw.lockedBy !== null && raw.lockedBy !== ctx.actor) {
      throw new LienzoError('invalid-input', `Un agente solo puede bloquear ${field} a su propio nombre.`);
    }
    out.lockedBy = raw.lockedBy as LienzoActor | null;
  }
  if (raw.leaseUntil !== undefined) {
    if (raw.leaseUntil === null) {
      out.leaseUntil = null;
    } else {
      if (typeof raw.leaseUntil !== 'string' || raw.leaseUntil.length > 40) {
        throw new LienzoError('invalid-input', `${field}.leaseUntil debe ser una fecha ISO 8601.`);
      }
      const until = Date.parse(raw.leaseUntil);
      if (!Number.isFinite(until)) throw new LienzoError('invalid-input', `${field}.leaseUntil no es una fecha válida.`);
      if (until - ctx.nowMs > lienzoLimits.maxLeaseMs) {
        throw new LienzoError('invalid-input', `${field}.leaseUntil supera la duración máxima de bloqueo (24 h).`);
      }
      out.leaseUntil = new Date(until).toISOString();
    }
  }
  return out;
}

const SCHEME_PATTERN = /^[^/?#]*:/;

function validateButtonHref(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > lienzoLimits.maxPathChars) {
    throw new LienzoError('unsafe-path', 'buttonHref inválido.');
  }
  const href = value.trim();
  if (!href) return undefined;
  // Sin caracteres de control ni espacios (evita "java\tscript:"), sin barras invertidas,
  // sin esquemas (javascript:, data:, http:, ...) y sin URL relativas al protocolo (//host).
  if (/[\u0000- \u007f\\]/.test(href) || SCHEME_PATTERN.test(href) || href.startsWith('//')) {
    throw new LienzoError('unsafe-path', 'buttonHref debe ser una ruta relativa o un ancla #seccion, sin esquemas como javascript: o data:.');
  }
  return href;
}

function validateButtonVariant(value: unknown): LienzoNode['buttonVariant'] {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(lienzoButtonVariants as readonly string[]).includes(value)) {
    throw new LienzoError('invalid-input', 'buttonVariant no admitido.');
  }
  return value as LienzoNode['buttonVariant'];
}

function assertButtonCoherent(node: LienzoNode): void {
  const hasButtonFields = node.buttonVariant !== undefined || node.accessibleName !== undefined || node.buttonHref !== undefined;
  if (node.kind !== 'button') {
    if (hasButtonFields) throw new LienzoError('invalid-input', 'Solo los nodos button admiten buttonVariant, accessibleName y buttonHref.');
    return;
  }
  if (node.buttonVariant === 'icon-only' && !node.accessibleName?.trim()) {
    throw new LienzoError('invalid-input', 'Un botón icon-only necesita accessibleName para lectores de pantalla.');
  }
}

function requireSha256(value: unknown, field: string): string {
  if (value === undefined) throw new LienzoError('invalid-input', `${field} es obligatorio.`);
  return validateOptionalSha256(value, field)!;
}

function normalizeStoredDocument(doc: StoredLienzoDocument): StoredLienzoDocument {
  const legacy = doc as StoredLienzoDocument & { undoStack?: unknown; redoStack?: unknown };
  // Las fotos globales de L0 no se pueden convertir en inversas por actor sin
  // arriesgar cambios ajenos: se descartan al migrar.
  delete legacy.undoStack;
  delete legacy.redoStack;
  if (!isPlainObject(doc.undoStacks)) doc.undoStacks = {};
  if (!isPlainObject(doc.redoStacks)) doc.redoStacks = {};
  if (!Array.isArray(doc.revisionLog)) doc.revisionLog = [];
  return doc;
}

function pushCapped<T>(list: T[], item: T, max: number): void {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
}

function toPublicDocument(doc: StoredLienzoDocument, viewer: LienzoActor = 'user'): LienzoDocument {
  return {
    schemaVersion: doc.schemaVersion,
    id: doc.id,
    projectId: doc.projectId,
    name: doc.name,
    revision: doc.revision,
    lastActor: doc.lastActor,
    viewport: structuredClone(doc.viewport),
    frames: structuredClone(doc.frames),
    nodes: structuredClone(doc.nodes),
    tokens: structuredClone(doc.tokens),
    tracks: structuredClone(doc.tracks),
    clips: structuredClone(doc.clips),
    canUndo: (doc.undoStacks[viewer]?.length ?? 0) > 0,
    canRedo: (doc.redoStacks[viewer]?.length ?? 0) > 0,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function toSummary(doc: StoredLienzoDocument): LienzoDocumentSummary {
  return {
    id: doc.id,
    projectId: doc.projectId,
    name: doc.name,
    revision: doc.revision,
    lastActor: doc.lastActor,
    frameCount: doc.frames.length,
    nodeCount: doc.nodes.length,
    clipCount: doc.clips.length,
    updatedAt: doc.updatedAt,
  };
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  const data = JSON.stringify(value, null, 2);
  if (Buffer.byteLength(data, 'utf8') > MAX_LIENZO_STATE_BYTES) {
    throw new LienzoError('limit-exceeded', LIENZO_STATE_LIMIT_MESSAGE);
  }
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  assertNoSymlinkSegments(filePath, { allowMissingSuffix: true });
  // Escritura confirmada en disco antes de sustituir el archivo: un corte de energía deja el estado
  // anterior o el nuevo, nunca un archivo a medias, y un bloqueo pasajero de Windows se reintenta.
  writeBytesAtomic(filePath, data);
}

export class LienzoService {
  private readonly prototypes: LienzoPrototypeStore;
  private readonly statePath: string;
  private readonly now: () => Date;
  private readonly listeners = new Set<(event: LienzoChangeEvent) => void>();
  private lockChain: Promise<void> = Promise.resolve();

  constructor(dataRoot: string, options?: { now?: () => Date }) {
    assertNoSymlinkSegments(dataRoot);
    this.prototypes = new LienzoPrototypeStore(dataRoot);
    this.statePath = join(dataRoot, 'lienzo', 'state-v1.json');
    this.now = options?.now ?? (() => new Date());
  }

  getPrototypeStudio(projectId: string) {
    return this.withLock(() => this.prototypes.get(projectId));
  }

  savePrototypeStudio(input: SavePrototypeStudioInput) {
    return this.withLock(() => this.prototypes.change('save', input, () => this.loadState().documents));
  }

  undoPrototypeStudio(input: PrototypeRevisionInput) {
    return this.withLock(() => this.prototypes.change('undo', input, () => this.loadState().documents));
  }

  redoPrototypeStudio(input: PrototypeRevisionInput) {
    return this.withLock(() => this.prototypes.change('redo', input, () => this.loadState().documents));
  }

  subscribe(listener: (event: LienzoChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: LienzoChangeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* Observer errors must not break document mutations. */
      }
    }
  }

  private async withLock<T>(work: () => T | Promise<T>): Promise<T> {
    const previous = this.lockChain;
    let release!: () => void;
    this.lockChain = new Promise<void>(resolve => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  private loadState(): PersistedLienzoState {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: lienzoSchemaVersion, documents: [] };
    }
    const stat = lstatSync(this.statePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new LienzoError('unsafe-path', 'El almacén de LIENZO debe ser un archivo regular.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_LIENZO_STATE_BYTES).toString('utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_FILE_TOO_LARGE') {
        throw new LienzoError('limit-exceeded', LIENZO_STATE_LIMIT_MESSAGE);
      }
      throw new LienzoError('incompatible-store', 'El estado de LIENZO está dañado o no es JSON válido.');
    }
    if (!isPlainObject(parsed) || parsed.schemaVersion !== lienzoSchemaVersion || !Array.isArray(parsed.documents)) {
      throw new LienzoError('incompatible-store', 'El almacén de LIENZO tiene una versión incompatible.');
    }
    const state = parsed as unknown as PersistedLienzoState;
    for (const doc of state.documents) {
      if (!isPlainObject(doc)) throw new LienzoError('incompatible-store', 'El almacén de LIENZO contiene un documento inválido.');
      normalizeStoredDocument(doc);
    }
    return state;
  }

  private saveState(state: PersistedLienzoState): void {
    writeJsonAtomic(this.statePath, state);
  }

  async listDocuments(projectId: string): Promise<LienzoDocumentSummary[]> {
    const pid = requireText(projectId, 1000, 'projectId');
    return this.withLock(() => {
      const state = this.loadState();
      return state.documents
        .filter(doc => doc.projectId === pid)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(toSummary);
    });
  }

  async createDocument(input: CreateLienzoDocumentInput): Promise<LienzoDocument> {
    if (!isPlainObject(input)) throw new LienzoError('invalid-input', 'Entrada inválida para crear documento.');
    const projectId = requireText(input.projectId, 1000, 'projectId');
    const name = requireText(input.name, lienzoLimits.maxNameChars, 'name');
    const initialFrame = input.initialFrame;
    if (initialFrame !== undefined && !isPlainObject(initialFrame)) {
      throw new LienzoError('invalid-input', 'initialFrame debe ser un objeto.');
    }

    return this.withLock(() => {
      const state = this.loadState();
      const projectDocs = state.documents.filter(d => d.projectId === projectId);
      if (projectDocs.length >= lienzoLimits.maxDocumentsPerProject) {
        throw new LienzoError('limit-exceeded', `Se alcanzó el máximo de ${lienzoLimits.maxDocumentsPerProject} documentos LIENZO por proyecto.`);
      }
      const nowIso = this.now().toISOString();
      const frame: LienzoFrame = {
        id: `frame-${randomUUID().slice(0, 8)}`,
        name: initialFrame ? requireText(initialFrame.name, lienzoLimits.maxNameChars, 'initialFrame.name') : 'Desktop 1440',
        x: 80,
        y: 80,
        width: initialFrame ? positiveSize(initialFrame.width, 'initialFrame.width', 120, 8192) : 1440,
        height: initialFrame ? positiveSize(initialFrame.height, 'initialFrame.height', 120, 8192) : 900,
        background: '#262421',
        gridColumns: 12,
      };
      const doc: StoredLienzoDocument = {
        schemaVersion: lienzoSchemaVersion,
        id: `lienzo-${randomUUID().slice(0, 12)}`,
        projectId,
        name,
        revision: 1,
        lastActor: 'user',
        viewport: { panX: 0, panY: 0, zoom: 1, gridSize: 16, snapToGrid: true },
        frames: [frame],
        nodes: [],
        tokens: [
          { id: 'tok-bg', name: 'fondo-carbon', category: 'color', value: '#201e1c' },
          { id: 'tok-ink', name: 'texto-hueso', category: 'color', value: '#d5c5a8' },
          { id: 'tok-accent', name: 'acento-ocre', category: 'color', value: '#e7ad58' },
        ],
        tracks: [
          { id: 'trk-video', kind: 'video', name: 'Video' },
          { id: 'trk-text', kind: 'text', name: 'Títulos y subtítulos' },
          { id: 'trk-audio', kind: 'audio', name: 'Audio y voz' },
        ],
        clips: [],
        undoStacks: {},
        redoStacks: {},
        revisionLog: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.documents.push(doc);
      this.saveState(state);
      this.emit({
        projectId,
        documentId: doc.id,
        revision: doc.revision,
        actor: 'user',
        kind: 'created',
        updatedAt: nowIso,
      });
      return toPublicDocument(doc);
    });
  }

  async getDocument(projectId: string, documentId: string): Promise<LienzoDocument> {
    const pid = requireText(projectId, 1000, 'projectId');
    const did = requireText(documentId, 128, 'documentId');
    return this.withLock(() => {
      const state = this.loadState();
      const doc = state.documents.find(item => item.projectId === pid && item.id === did);
      if (!doc) throw new LienzoError('not-found', 'Documento de LIENZO no encontrado.');
      return toPublicDocument(doc);
    });
  }

  async applyOperations(input: ApplyLienzoOperationsInput): Promise<LienzoDocument> {
    if (!isPlainObject(input)) throw new LienzoError('invalid-input', 'Entrada inválida para applyOperations.');
    const projectId = requireText(input.projectId, 1000, 'projectId');
    const documentId = requireText(input.documentId, 128, 'documentId');
    const actor = this.requireActor(input.actor);
    if (!Array.isArray(input.operations) || input.operations.length === 0 || input.operations.length > lienzoLimits.maxOpsPerBatch) {
      throw new LienzoError('invalid-input', `operations debe incluir entre 1 y ${lienzoLimits.maxOpsPerBatch} operaciones.`);
    }
    if (input.expectedRevision !== undefined && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)) {
      throw new LienzoError('invalid-input', 'expectedRevision inválido.');
    }
    if (input.baseRevision !== undefined && (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 1)) {
      throw new LienzoError('invalid-input', 'baseRevision inválido.');
    }
    const declaredTouched = sanitizeDeclaredTouched(input.touched);

    return this.withLock(() => {
      const state = this.loadState();
      const doc = this.findDocument(state, projectId, documentId);
      const now = this.now();
      const ctx: OperationContext = { actor, nowMs: now.getTime() };

      if (input.expectedRevision !== undefined && doc.revision !== input.expectedRevision) {
        this.emitConflict(doc, actor, compactTouched(declaredTouched), now);
        throw new LienzoError('conflict', `El documento cambió (revisión actual ${doc.revision}, esperada ${input.expectedRevision}).`);
      }
      if (input.baseRevision !== undefined && input.baseRevision > doc.revision) {
        throw new LienzoError('invalid-input', `baseRevision ${input.baseRevision} es posterior a la revisión actual ${doc.revision}.`);
      }

      const before = cloneContent(doc);
      const working = cloneContent(doc);
      for (const rawOp of input.operations) {
        this.applySingleOp(working, rawOp, ctx);
      }
      const entry = diffContent(before, working);
      const derivedTouched = touchedFromEntry(entry);

      if (input.baseRevision !== undefined && input.baseRevision < doc.revision) {
        const collision = this.findCollision(
          doc,
          input.baseRevision,
          mergeTouched(derivedTouched, declaredTouched),
          clipWindowsFromEntry(entry),
        );
        if (collision) {
          this.emitConflict(doc, actor, collision.touched, now);
          throw new LienzoError('conflict', collision.message);
        }
      }

      if (!isEmptyEntry(entry)) {
        const undo = (doc.undoStacks[actor] ??= []);
        pushCapped(undo, entry, lienzoLimits.maxUndoEntries);
        doc.redoStacks[actor] = [];
      }
      this.commit(doc, working, actor, entry, now);
      this.saveState(state);
      this.emit(this.changeEvent(doc, actor, 'operations', entry));
      return toPublicDocument(doc, actor);
    });
  }

  /** Deshace el último lote de `actor` sin tocar lo que hayan cambiado otros actores. */
  async undo(projectId: string, documentId: string, actor: LienzoActor = 'user'): Promise<LienzoDocument> {
    return this.stepHistory(projectId, documentId, actor, 'undo');
  }

  /** Rehace el último lote deshecho por `actor`. */
  async redo(projectId: string, documentId: string, actor: LienzoActor = 'user'): Promise<LienzoDocument> {
    return this.stepHistory(projectId, documentId, actor, 'redo');
  }

  private async stepHistory(
    projectId: string,
    documentId: string,
    rawActor: LienzoActor,
    kind: 'undo' | 'redo',
  ): Promise<LienzoDocument> {
    const pid = requireText(projectId, 1000, 'projectId');
    const did = requireText(documentId, 128, 'documentId');
    const actor = this.requireActor(rawActor);
    return this.withLock(() => {
      const state = this.loadState();
      const doc = this.findDocument(state, pid, did);
      const source = (kind === 'undo' ? doc.undoStacks : doc.redoStacks)[actor] ?? [];
      const stored = source.at(-1);
      if (!stored) return toPublicDocument(doc, actor);

      const now = this.now();
      const ctx: OperationContext = { actor, nowMs: now.getTime() };
      // Cada pila guarda el lote en el sentido en que se aplicó; el paso que se
      // ejecuta es su inversa, que pasa a la pila contraria.
      const step = invertEntry(stored);
      const working = cloneContent(doc);
      try {
        this.applyHistoryStep(working, step, ctx);
      } catch (error) {
        if (error instanceof LienzoError && (error.code === 'conflict' || error.code === 'locked')) {
          this.emitConflict(doc, actor, compactTouched(touchedFromEntry(step)), now);
        }
        throw error;
      }
      source.pop();
      const target = ((kind === 'undo' ? doc.redoStacks : doc.undoStacks)[actor] ??= []);
      pushCapped(target, step, lienzoLimits.maxUndoEntries);
      this.commit(doc, working, actor, step, now);
      this.saveState(state);
      this.emit(this.changeEvent(doc, actor, kind, step));
      return toPublicDocument(doc, actor);
    });
  }

  private requireActor(value: unknown): LienzoActor {
    const actor = value ?? 'user';
    if (typeof actor !== 'string' || !(lienzoActors as readonly string[]).includes(actor)) {
      throw new LienzoError('invalid-input', 'Actor de LIENZO inválido.');
    }
    return actor as LienzoActor;
  }

  private findDocument(state: PersistedLienzoState, projectId: string, documentId: string): StoredLienzoDocument {
    const doc = state.documents.find(item => item.projectId === projectId && item.id === documentId);
    if (!doc) throw new LienzoError('not-found', 'Documento de LIENZO no encontrado.');
    return doc;
  }

  private commit(
    doc: StoredLienzoDocument,
    working: DocumentContentSnapshot,
    actor: LienzoActor,
    entry: HistoryEntry,
    now: Date,
  ): void {
    doc.viewport = working.viewport;
    doc.frames = working.frames;
    doc.nodes = working.nodes;
    doc.tokens = working.tokens;
    doc.tracks = working.tracks;
    doc.clips = working.clips;
    doc.revision += 1;
    doc.lastActor = actor;
    doc.updatedAt = now.toISOString();
    pushCapped(
      doc.revisionLog,
      { revision: doc.revision, actor, touched: touchedFromEntry(entry), clipWindows: clipWindowsFromEntry(entry) },
      lienzoLimits.maxRevisionLogEntries,
    );
  }

  private changeEvent(
    doc: StoredLienzoDocument,
    actor: LienzoActor,
    kind: LienzoChangeEvent['kind'],
    entry: HistoryEntry,
  ): LienzoChangeEvent {
    return {
      projectId: doc.projectId,
      documentId: doc.id,
      revision: doc.revision,
      actor,
      kind,
      updatedAt: doc.updatedAt,
      touched: compactTouched(touchedFromEntry(entry)),
    };
  }

  private emitConflict(doc: StoredLienzoDocument, actor: LienzoActor, touched: LienzoTouchedTargets, now: Date): void {
    this.emit({
      projectId: doc.projectId,
      documentId: doc.id,
      revision: doc.revision,
      actor,
      kind: 'conflict',
      updatedAt: now.toISOString(),
      touched,
    });
  }

  /**
   * Busca colisiones entre lo que toca el lote y lo que tocaron los lotes
   * aplicados después de `baseRevision`. Devuelve null si son disjuntos.
   */
  private findCollision(
    doc: StoredLienzoDocument,
    baseRevision: number,
    touched: Required<LienzoTouchedTargets>,
    clipWindows: ClipWindow[],
  ): { message: string; touched: LienzoTouchedTargets } | null {
    const intermediate = doc.revisionLog.filter(entry => entry.revision > baseRevision);
    if (intermediate.length !== doc.revision - baseRevision) {
      return {
        message: `No hay historial suficiente para reconciliar desde la revisión ${baseRevision}; vuelve a leer el documento (revisión ${doc.revision}).`,
        touched: compactTouched(touched),
      };
    }
    const overlap = emptyTouched();
    const actors = new Set<LienzoActor>();
    for (const entry of intermediate) {
      for (const key of Object.keys(overlap) as Array<keyof LienzoTouchedTargets>) {
        const theirs = new Set(entry.touched[key] ?? []);
        for (const id of touched[key]) {
          if (theirs.has(id)) {
            overlap[key].push(id);
            actors.add(entry.actor);
          }
        }
      }
      for (const mine of clipWindows) {
        for (const theirs of entry.clipWindows ?? []) {
          if (
            theirs.trackId === mine.trackId &&
            theirs.clipId !== mine.clipId &&
            mine.startSec < theirs.endSec &&
            theirs.startSec < mine.endSec
          ) {
            overlap.clipIds.push(mine.clipId, theirs.clipId);
            overlap.trackIds.push(mine.trackId);
            actors.add(entry.actor);
          }
        }
      }
    }
    const compact = compactTouched(overlap);
    if (Object.keys(compact).length === 0) return null;
    const detail = Object.entries(compact)
      .map(([key, ids]) => `${key}: ${(ids as string[]).join(', ')}`)
      .join('; ');
    return {
      message: `Conflicto con cambios de ${[...actors].join(', ')} desde la revisión ${baseRevision} (${detail}). No se sobrescribió nada.`,
      touched: compact,
    };
  }

  /** Aplica un paso de historial comprobando que cada elemento sigue como lo dejó el lote original. */
  private applyHistoryStep(content: DocumentContentSnapshot, step: HistoryEntry, ctx: OperationContext): void {
    for (const change of step.changes) {
      const current = entityList(content, change.collection).find(e => e.id === change.id) ?? null;
      if (stableJson(current) !== stableJson(change.from)) {
        throw new LienzoError('conflict', `No se puede revertir: ${change.collection}/${change.id} cambió después por otro actor.`);
      }
      if (change.collection === 'tracks') {
        assertNotLocked((current ?? undefined) as LienzoVideoTrack | undefined, ctx, `La pista ${change.id}`);
      }
      if (change.collection === 'clips') {
        const clip = (current ?? change.to) as LienzoVideoClip | null;
        assertNotLocked(clip ?? undefined, ctx, `El clip ${change.id}`);
        if (clip) assertNotLocked(content.tracks.find(t => t.id === clip.trackId), ctx, `La pista ${clip.trackId}`);
      }
    }
    for (const change of step.changes) {
      const list = entityList(content, change.collection);
      const idx = list.findIndex(e => e.id === change.id);
      if (change.to === null) {
        if (idx >= 0) list.splice(idx, 1);
      } else if (idx >= 0) {
        list[idx] = structuredClone(change.to);
      } else {
        const at = change.toIndex >= 0 ? Math.min(change.toIndex, list.length) : list.length;
        list.splice(at, 0, structuredClone(change.to));
      }
    }
    // El viewport es preferencia de vista: solo se revierte si nadie lo movió después.
    if (step.viewport && stableJson(content.viewport) === stableJson(step.viewport.from)) {
      content.viewport = structuredClone(step.viewport.to);
    }
    assertReferentialIntegrity(content);
  }

  async deleteDocument(projectId: string, documentId: string): Promise<{ deleted: true; documentId: string }> {
    const pid = requireText(projectId, 1000, 'projectId');
    const did = requireText(documentId, 128, 'documentId');
    return this.withLock(() => {
      const state = this.loadState();
      const index = state.documents.findIndex(item => item.projectId === pid && item.id === did);
      if (index < 0) throw new LienzoError('not-found', 'Documento de LIENZO no encontrado.');
      state.documents.splice(index, 1);
      this.saveState(state);
      this.emit({
        projectId: pid,
        documentId: did,
        revision: 0,
        actor: 'user',
        kind: 'deleted',
        updatedAt: this.now().toISOString(),
      });
      return { deleted: true, documentId: did };
    });
  }

  private applySingleOp(doc: DocumentContentSnapshot, rawOp: LienzoOperation, ctx: OperationContext): void {
    if (!isPlainObject(rawOp) || typeof rawOp.type !== 'string') {
      throw new LienzoError('invalid-input', 'Operación de LIENZO inválida.');
    }

    switch (rawOp.type) {
      case 'add-frame': {
        if (doc.frames.length >= lienzoLimits.maxFramesPerDocument) {
          throw new LienzoError('limit-exceeded', `Máximo ${lienzoLimits.maxFramesPerDocument} marcos por documento.`);
        }
        if (!isPlainObject(rawOp.frame)) throw new LienzoError('invalid-input', 'frame inválido.');
        const id = validateSafeId(rawOp.frame.id, 'frame');
        if (doc.frames.some(f => f.id === id)) throw new LienzoError('conflict', `Ya existe un marco con id ${id}.`);
        const frame: LienzoFrame = {
          id,
          name: requireText(rawOp.frame.name, lienzoLimits.maxNameChars, 'frame.name'),
          x: finiteNumber(rawOp.frame.x, 'frame.x'),
          y: finiteNumber(rawOp.frame.y, 'frame.y'),
          width: positiveSize(rawOp.frame.width, 'frame.width', 40, 8192),
          height: positiveSize(rawOp.frame.height, 'frame.height', 40, 8192),
          background: validateColor(rawOp.frame.background, '#262421'),
          ...(rawOp.frame.gridColumns !== undefined
            ? { gridColumns: Math.round(finiteNumber(rawOp.frame.gridColumns, 'frame.gridColumns', 1, 24)) }
            : {}),
        };
        doc.frames.push(frame);
        return;
      }

      case 'update-frame': {
        const frame = doc.frames.find(f => f.id === rawOp.frameId);
        if (!frame) throw new LienzoError('not-found', 'Marco no encontrado.');
        if (!isPlainObject(rawOp.patch)) throw new LienzoError('invalid-input', 'patch de marco inválido.');
        if (rawOp.patch.name !== undefined) frame.name = requireText(rawOp.patch.name, lienzoLimits.maxNameChars, 'frame.name');
        if (rawOp.patch.x !== undefined) frame.x = finiteNumber(rawOp.patch.x, 'frame.x');
        if (rawOp.patch.y !== undefined) frame.y = finiteNumber(rawOp.patch.y, 'frame.y');
        if (rawOp.patch.width !== undefined) frame.width = positiveSize(rawOp.patch.width, 'frame.width', 40, 8192);
        if (rawOp.patch.height !== undefined) frame.height = positiveSize(rawOp.patch.height, 'frame.height', 40, 8192);
        if (rawOp.patch.background !== undefined) frame.background = validateColor(rawOp.patch.background, frame.background);
        if (rawOp.patch.gridColumns !== undefined) {
          frame.gridColumns = Math.round(finiteNumber(rawOp.patch.gridColumns, 'frame.gridColumns', 1, 24));
        }
        return;
      }

      case 'delete-frame': {
        const idx = doc.frames.findIndex(f => f.id === rawOp.frameId);
        if (idx < 0) throw new LienzoError('not-found', 'Marco no encontrado.');
        doc.frames.splice(idx, 1);
        for (const node of doc.nodes) {
          if (node.frameId === rawOp.frameId) node.frameId = null;
        }
        return;
      }

      case 'add-node': {
        if (doc.nodes.length >= lienzoLimits.maxNodesPerDocument) {
          throw new LienzoError('limit-exceeded', `Máximo ${lienzoLimits.maxNodesPerDocument} nodos por documento.`);
        }
        if (!isPlainObject(rawOp.node)) throw new LienzoError('invalid-input', 'node inválido.');
        const kind = rawOp.node.kind;
        if (typeof kind !== 'string' || !(lienzoNodeKinds as readonly string[]).includes(kind)) {
          throw new LienzoError('invalid-input', 'Tipo de nodo inválido.');
        }
        const id = validateSafeId(rawOp.node.id, 'node');
        if (doc.nodes.some(n => n.id === id)) throw new LienzoError('conflict', `Ya existe un nodo con id ${id}.`);
        const frameId = rawOp.node.frameId ?? null;
        if (frameId !== null && !doc.frames.some(f => f.id === frameId)) {
          throw new LienzoError('not-found', 'El marco asignado al nodo no existe.');
        }
        const node: LienzoNode = {
          id,
          frameId,
          kind: kind as LienzoNode['kind'],
          name: requireText(rawOp.node.name, lienzoLimits.maxNameChars, 'node.name'),
          x: finiteNumber(rawOp.node.x, 'node.x'),
          y: finiteNumber(rawOp.node.y, 'node.y'),
          width: positiveSize(rawOp.node.width, 'node.width', 2, 8192),
          height: positiveSize(rawOp.node.height, 'node.height', 2, 8192),
          ...(rawOp.node.text !== undefined ? { text: optionalText(rawOp.node.text, lienzoLimits.maxTextChars, 'node.text') } : {}),
          ...(rawOp.node.imageRelativePath !== undefined
            ? { imageRelativePath: validateRelativeAssetPath(rawOp.node.imageRelativePath, 'node.imageRelativePath') }
            : {}),
          ...(rawOp.node.imageSha256 !== undefined
            ? { imageSha256: validateOptionalSha256(rawOp.node.imageSha256, 'node.imageSha256') }
            : {}),
          ...(rawOp.node.buttonVariant !== undefined ? { buttonVariant: validateButtonVariant(rawOp.node.buttonVariant) } : {}),
          ...(rawOp.node.accessibleName !== undefined
            ? { accessibleName: requireText(rawOp.node.accessibleName, lienzoLimits.maxNameChars, 'node.accessibleName') }
            : {}),
          ...(rawOp.node.buttonHref !== undefined ? { buttonHref: validateButtonHref(rawOp.node.buttonHref) } : {}),
          ...(rawOp.node.style !== undefined ? { style: sanitizeStyle(rawOp.node.style) } : {}),
          ...(rawOp.node.locked !== undefined ? { locked: Boolean(rawOp.node.locked) } : {}),
          ...(rawOp.node.hidden !== undefined ? { hidden: Boolean(rawOp.node.hidden) } : {}),
        };
        if (node.buttonHref === undefined) delete node.buttonHref;
        assertButtonCoherent(node);
        doc.nodes.push(node);
        return;
      }

      case 'update-node': {
        const node = doc.nodes.find(n => n.id === rawOp.nodeId);
        if (!node) throw new LienzoError('not-found', 'Nodo no encontrado.');
        if (!isPlainObject(rawOp.patch)) throw new LienzoError('invalid-input', 'patch de nodo inválido.');
        if (rawOp.patch.frameId !== undefined) {
          if (rawOp.patch.frameId !== null && !doc.frames.some(f => f.id === rawOp.patch.frameId)) {
            throw new LienzoError('not-found', 'El marco destino no existe.');
          }
          node.frameId = rawOp.patch.frameId;
        }
        if (rawOp.patch.name !== undefined) node.name = requireText(rawOp.patch.name, lienzoLimits.maxNameChars, 'node.name');
        if (rawOp.patch.x !== undefined) node.x = finiteNumber(rawOp.patch.x, 'node.x');
        if (rawOp.patch.y !== undefined) node.y = finiteNumber(rawOp.patch.y, 'node.y');
        if (rawOp.patch.width !== undefined) node.width = positiveSize(rawOp.patch.width, 'node.width', 2, 8192);
        if (rawOp.patch.height !== undefined) node.height = positiveSize(rawOp.patch.height, 'node.height', 2, 8192);
        if (rawOp.patch.text !== undefined) node.text = optionalText(rawOp.patch.text, lienzoLimits.maxTextChars, 'node.text');
        if (rawOp.patch.imageRelativePath !== undefined) {
          node.imageRelativePath = validateRelativeAssetPath(rawOp.patch.imageRelativePath, 'node.imageRelativePath');
        }
        if (rawOp.patch.imageSha256 !== undefined) {
          node.imageSha256 = validateOptionalSha256(rawOp.patch.imageSha256, 'node.imageSha256');
        }
        if (rawOp.patch.buttonVariant !== undefined) node.buttonVariant = validateButtonVariant(rawOp.patch.buttonVariant);
        if (rawOp.patch.accessibleName !== undefined) {
          const name = optionalText(rawOp.patch.accessibleName, lienzoLimits.maxNameChars, 'node.accessibleName')?.trim();
          if (name) node.accessibleName = name;
          else delete node.accessibleName;
        }
        if (rawOp.patch.buttonHref !== undefined) {
          const href = validateButtonHref(rawOp.patch.buttonHref);
          if (href) node.buttonHref = href;
          else delete node.buttonHref;
        }
        if (rawOp.patch.style !== undefined) node.style = { ...node.style, ...sanitizeStyle(rawOp.patch.style) };
        if (rawOp.patch.locked !== undefined) node.locked = Boolean(rawOp.patch.locked);
        if (rawOp.patch.hidden !== undefined) node.hidden = Boolean(rawOp.patch.hidden);
        assertButtonCoherent(node);
        return;
      }

      case 'retouch-image': {
        const node = doc.nodes.find(n => n.id === rawOp.nodeId);
        if (!node) throw new LienzoError('not-found', 'Nodo de imagen no encontrado.');
        if (node.kind !== 'image') throw new LienzoError('invalid-input', 'retouch-image solo se aplica a nodos de imagen.');
        const sourceSha256 = requireSha256(rawOp.sourceSha256, 'sourceSha256');
        const maskSha256 = requireSha256(rawOp.maskSha256, 'maskSha256');
        const patchSha256 = requireSha256(rawOp.patchSha256, 'patchSha256');
        if (rawOp.resultRelativePath === undefined) {
          throw new LienzoError('invalid-input', 'resultRelativePath es obligatorio.');
        }
        const resultRelativePath = validateRelativeAssetPath(rawOp.resultRelativePath, 'resultRelativePath')!;
        const instruction = optionalText(rawOp.instruction, lienzoLimits.maxTextChars, 'instruction');
        if (node.imageSha256 !== undefined && node.imageSha256 !== sourceSha256) {
          throw new LienzoError('conflict', 'La imagen del nodo cambió: sourceSha256 no coincide con la imagen vigente.');
        }
        node.originalImageSha256 = node.originalImageSha256 ?? sourceSha256;
        node.imageRelativePath = resultRelativePath;
        node.imageSha256 = patchSha256;
        node.lastRetouch = {
          sourceSha256,
          maskSha256,
          patchSha256,
          ...(instruction !== undefined && instruction.trim() ? { instruction: instruction.trim() } : {}),
        };
        return;
      }

      case 'delete-node': {
        const idx = doc.nodes.findIndex(n => n.id === rawOp.nodeId);
        if (idx < 0) throw new LienzoError('not-found', 'Nodo no encontrado.');
        doc.nodes.splice(idx, 1);
        return;
      }

      case 'upsert-token': {
        if (!isPlainObject(rawOp.token)) throw new LienzoError('invalid-input', 'token inválido.');
        const id = validateSafeId(rawOp.token.id, 'tok');
        const category = rawOp.token.category;
        if (category !== 'color' && category !== 'typography' && category !== 'spacing') {
          throw new LienzoError('invalid-input', 'Categoría de token inválida.');
        }
        const token: LienzoDesignToken = {
          id,
          name: requireText(rawOp.token.name, 64, 'token.name'),
          category,
          value: category === 'color'
            ? validateColor(rawOp.token.value, '#e7ad58')
            : requireText(rawOp.token.value, 128, 'token.value'),
        };
        const existingIdx = doc.tokens.findIndex(t => t.id === id);
        if (existingIdx >= 0) {
          doc.tokens[existingIdx] = token;
        } else {
          if (doc.tokens.length >= lienzoLimits.maxTokensPerDocument) {
            throw new LienzoError('limit-exceeded', `Máximo ${lienzoLimits.maxTokensPerDocument} tokens por documento.`);
          }
          doc.tokens.push(token);
        }
        return;
      }

      case 'add-track': {
        if (doc.tracks.length >= lienzoLimits.maxTracksPerDocument) {
          throw new LienzoError('limit-exceeded', `Máximo ${lienzoLimits.maxTracksPerDocument} pistas por documento.`);
        }
        if (!isPlainObject(rawOp.track)) throw new LienzoError('invalid-input', 'track inválido.');
        const kind = rawOp.track.kind;
        if (typeof kind !== 'string' || !(lienzoVideoTrackKinds as readonly string[]).includes(kind)) {
          throw new LienzoError('invalid-input', 'Tipo de pista de video inválido.');
        }
        const id = validateSafeId(rawOp.track.id, 'trk');
        if (doc.tracks.some(t => t.id === id)) throw new LienzoError('conflict', `Ya existe una pista con id ${id}.`);
        doc.tracks.push({
          id,
          kind: kind as LienzoVideoTrack['kind'],
          name: requireText(rawOp.track.name, lienzoLimits.maxNameChars, 'track.name'),
          ...(rawOp.track.muted !== undefined ? { muted: Boolean(rawOp.track.muted) } : {}),
          ...(rawOp.track.locked !== undefined ? { locked: Boolean(rawOp.track.locked) } : {}),
          ...sanitizeLockFields(rawOp.track, ctx, 'track'),
        });
        return;
      }

      case 'update-track': {
        const track = doc.tracks.find(t => t.id === rawOp.trackId);
        if (!track) throw new LienzoError('not-found', 'Pista no encontrada.');
        if (!isPlainObject(rawOp.patch)) throw new LienzoError('invalid-input', 'patch de pista inválido.');
        assertNotLocked(track, ctx, `La pista ${track.id}`);
        if (rawOp.patch.name !== undefined) track.name = requireText(rawOp.patch.name, lienzoLimits.maxNameChars, 'track.name');
        if (rawOp.patch.muted !== undefined) track.muted = Boolean(rawOp.patch.muted);
        if (rawOp.patch.locked !== undefined) track.locked = Boolean(rawOp.patch.locked);
        Object.assign(track, sanitizeLockFields(rawOp.patch, ctx, 'track'));
        return;
      }

      case 'add-clip': {
        if (doc.clips.length >= lienzoLimits.maxClipsPerDocument) {
          throw new LienzoError('limit-exceeded', `Máximo ${lienzoLimits.maxClipsPerDocument} clips por documento.`);
        }
        if (!isPlainObject(rawOp.clip)) throw new LienzoError('invalid-input', 'clip inválido.');
        const targetTrack = doc.tracks.find(t => t.id === rawOp.clip.trackId);
        if (!targetTrack) {
          throw new LienzoError('not-found', 'La pista de destino no existe.');
        }
        assertNotLocked(targetTrack, ctx, `La pista ${targetTrack.id}`);
        const id = validateSafeId(rawOp.clip.id, 'clip');
        if (doc.clips.some(c => c.id === id)) throw new LienzoError('conflict', `Ya existe un clip con id ${id}.`);
        const clip: LienzoVideoClip = {
          id,
          trackId: rawOp.clip.trackId,
          label: requireText(rawOp.clip.label, lienzoLimits.maxNameChars, 'clip.label'),
          startSec: finiteNumber(rawOp.clip.startSec, 'clip.startSec', 0, 3600),
          durationSec: finiteNumber(rawOp.clip.durationSec, 'clip.durationSec', 0.05, 3600),
          ...(rawOp.clip.assetRelativePath !== undefined
            ? { assetRelativePath: validateRelativeAssetPath(rawOp.clip.assetRelativePath, 'clip.assetRelativePath') }
            : {}),
          ...(rawOp.clip.assetSha256 !== undefined
            ? { assetSha256: validateOptionalSha256(rawOp.clip.assetSha256, 'clip.assetSha256') }
            : {}),
          ...(rawOp.clip.text !== undefined ? { text: optionalText(rawOp.clip.text, lienzoLimits.maxTextChars, 'clip.text') } : {}),
          ...sanitizeLockFields(rawOp.clip, ctx, 'clip'),
        };
        doc.clips.push(clip);
        return;
      }

      case 'update-clip': {
        const clip = doc.clips.find(c => c.id === rawOp.clipId);
        if (!clip) throw new LienzoError('not-found', 'Clip no encontrado.');
        if (!isPlainObject(rawOp.patch)) throw new LienzoError('invalid-input', 'patch de clip inválido.');
        assertNotLocked(clip, ctx, `El clip ${clip.id}`);
        assertNotLocked(doc.tracks.find(t => t.id === clip.trackId), ctx, `La pista ${clip.trackId}`);
        Object.assign(clip, sanitizeLockFields(rawOp.patch, ctx, 'clip'));
        if (rawOp.patch.label !== undefined) clip.label = requireText(rawOp.patch.label, lienzoLimits.maxNameChars, 'clip.label');
        if (rawOp.patch.startSec !== undefined) clip.startSec = finiteNumber(rawOp.patch.startSec, 'clip.startSec', 0, 3600);
        if (rawOp.patch.durationSec !== undefined) clip.durationSec = finiteNumber(rawOp.patch.durationSec, 'clip.durationSec', 0.05, 3600);
        if (rawOp.patch.assetRelativePath !== undefined) {
          clip.assetRelativePath = validateRelativeAssetPath(rawOp.patch.assetRelativePath, 'clip.assetRelativePath');
        }
        if (rawOp.patch.assetSha256 !== undefined) {
          clip.assetSha256 = validateOptionalSha256(rawOp.patch.assetSha256, 'clip.assetSha256');
        }
        if (rawOp.patch.text !== undefined) clip.text = optionalText(rawOp.patch.text, lienzoLimits.maxTextChars, 'clip.text');
        return;
      }

      case 'delete-clip': {
        const idx = doc.clips.findIndex(c => c.id === rawOp.clipId);
        if (idx < 0) throw new LienzoError('not-found', 'Clip no encontrado.');
        const clip = doc.clips[idx]!;
        assertNotLocked(clip, ctx, `El clip ${clip.id}`);
        assertNotLocked(doc.tracks.find(t => t.id === clip.trackId), ctx, `La pista ${clip.trackId}`);
        doc.clips.splice(idx, 1);
        return;
      }

      case 'update-viewport': {
        if (!isPlainObject(rawOp.patch)) throw new LienzoError('invalid-input', 'patch de viewport inválido.');
        if (rawOp.patch.panX !== undefined) doc.viewport.panX = finiteNumber(rawOp.patch.panX, 'viewport.panX');
        if (rawOp.patch.panY !== undefined) doc.viewport.panY = finiteNumber(rawOp.patch.panY, 'viewport.panY');
        if (rawOp.patch.zoom !== undefined) doc.viewport.zoom = finiteNumber(rawOp.patch.zoom, 'viewport.zoom', 0.1, 8);
        if (rawOp.patch.gridSize !== undefined) doc.viewport.gridSize = Math.round(finiteNumber(rawOp.patch.gridSize, 'viewport.gridSize', 4, 128));
        if (rawOp.patch.snapToGrid !== undefined) doc.viewport.snapToGrid = Boolean(rawOp.patch.snapToGrid);
        return;
      }

      default:
        throw new LienzoError('invalid-input', 'Tipo de operación de LIENZO no reconocido.');
    }
  }
}
