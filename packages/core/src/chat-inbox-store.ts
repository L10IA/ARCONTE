import { isModelEffort } from '../../contracts/src/model-effort.ts';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { InboxThread, InboxTurn, InboxMessage } from '../../contracts/src/chat-inbox.ts';
import { isAcpDispatchId } from '../../contracts/src/acp-workspace.ts';
import { validCacheBreakdown } from './agent-token-usage.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../storage/src/store-security.ts';

/** The index moves, the original project and its native transcripts do not. */
export interface LocalThread extends InboxThread {
  /** Last successful exchange's grant. Never included in renderer views or provider context. */
  lastTextGrant?: string;
  contextStart: number;
  projectSeal: string | null;
}

export class InboxError extends Error {}
const maxTurns = 512;
const maxThreads = 512;
const maxPlainBytes = 12 * 1024 * 1024;
const options = { maxBytes: 32 * 1024 * 1024, keepBackups: 1 };
const invalid = () => new InboxError('No se pudo verificar el historial local. Se conservó sin cambios.');
export const clean = (s: unknown, max: number): s is string => typeof s === 'string' && !!s.trim() &&
  s.length <= max && s.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s);
export const validModel = (model: unknown): model is string => typeof model === 'string' && /^[\w][\w.-]{0,126}$/.test(model);
export const validId = (id: unknown): id is string => isAcpDispatchId(id) && id === id.toLowerCase();
export const validProject = (id: unknown): id is string | null => id === null || clean(id, 256);
export function validMembers(value:unknown): boolean {
  return Array.isArray(value) && value.length<=6 && Array.from(value).every(p=>p &&
    Object.keys(p).length===2 && (p.client==='codex'||p.client==='claude') && validModel(p.model)) &&
    new Set(value.map(p=>p.client+':'+p.model)).size===value.length;
}
const date = (value: string) => clean(value, 30) && Number.isFinite(Date.parse(value));

export function validMessage(turn: InboxMessage): boolean {
  return !!turn && (turn.client === 'codex' || turn.client === 'claude') &&
    clean(turn.text, 8000) && typeof turn.output === 'string' && turn.output.length <= 32000 && turn.output.isWellFormed();
}

function validTurn(turn: InboxTurn): boolean {
  if (turn.groupId!==undefined && (!validId(turn.groupId) || turn.imported || turn.localHelp)) return false;
  if (turn.notSent!==undefined && (turn.notSent!==true || !turn.groupId ||
    (turn.status!=='failed' && turn.status!=='cancelled'))) return false;
  if (turn.localHelp !== undefined && (turn.localHelp !== true || turn.imported || turn.file ||
      turn.error || turn.efficiency || turn.status !== 'completed')) return false;
  const metrics = turn.efficiency;
  if (metrics !== undefined) {
    if (!metrics || turn.imported || turn.status !== 'completed') return false;
    const counts = [metrics.inputTokens, metrics.outputTokens, metrics.totalTokens, metrics.cachedTokens];
    const { cacheReadTokens, cacheCreationTokens } = metrics;
    const extraKeys = Number(cacheReadTokens !== undefined) + Number(cacheCreationTokens !== undefined);
    if (extraKeys && (turn.client !== 'claude' ||
        !validCacheBreakdown(metrics.cachedTokens, cacheReadTokens, cacheCreationTokens) ||
        metrics.inputTokens === null || metrics.cachedTokens === null || metrics.cachedTokens > metrics.inputTokens ||
        metrics.outputTokens === null || metrics.inputTokens + metrics.outputTokens !== metrics.totalTokens)) return false;
    const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
    if (![metrics.beforeBytes, metrics.afterBytes, metrics.memories].every(count) || metrics.memories > 2 ||
        !counts.every(n => n === null || count(n)) || Object.keys(metrics).length !== 7 + extraKeys) return false;
  }
  return validMessage(turn) && validId(turn.dispatchId) && date(turn.createdAt) &&
    ['running', 'completed', 'failed', 'cancelled'].includes(turn.status) &&
    (turn.status === 'completed' ? !!turn.output.trim() : !turn.output) &&
    (turn.error === undefined || clean(turn.error, 1000)) &&
    (turn.file === undefined || clean(turn.file, 512)) &&
    (turn.model === undefined || validModel(turn.model)) &&
    (turn.effort === undefined || (!turn.imported && !!turn.model && isModelEffort(turn.effort))) &&
    (turn.imported === undefined || turn.imported === true && turn.status === 'completed');
}

function validate(threads: LocalThread[]) {
  if (!Array.isArray(threads) || threads.length > maxThreads) throw invalid();
  const ids = new Set<string>();
  const dispatches = new Set<string>();
  for (const thread of threads) {
    if (!thread || !validId(thread.id) || ids.has(thread.id) || !validProject(thread.projectId) ||
        (thread.lastTextGrant !== undefined && !/^chat-[0-9a-f-]{36}$/.test(thread.lastTextGrant)) ||
        (thread.members !== undefined && !validMembers(thread.members)) ||
        (thread.favorite !== undefined && typeof thread.favorite !== 'boolean') ||
        (thread.projectId === null ? thread.projectSeal !== null : !/^[a-f0-9]{64}$/.test(thread.projectSeal ?? '')) ||
        !clean(thread.title, 120) || !date(thread.updatedAt) || !Array.isArray(thread.turns) || !thread.turns.length ||
        thread.turns.length > maxTurns || !Number.isInteger(thread.contextStart) ||
        thread.contextStart < 0 || thread.contextStart > thread.turns.length) throw invalid();
    ids.add(thread.id);
    for (const turn of thread.turns) {
      if (!validTurn(turn) || dispatches.has(turn.dispatchId)) throw invalid();
      dispatches.add(turn.dispatchId);
    }
  }
}

export function view(thread: LocalThread): InboxThread {
  const { id, title, projectId, updatedAt, turns } = thread;
  return structuredClone({ id, title, projectId, updatedAt, turns, ...(thread.members && {members:thread.members}), ...(thread.favorite ? {favorite:true} : {}) });
}

/** Synchronous commits in Main. Seal the store identity between commits, including while an agent runs. */
export class InboxStore {
  private readonly path: string;
  private readonly cipher: StoreSecretCipher;
  private threads?: LocalThread[];
  private version?: string;
  constructor(dataRoot: string, cipher: StoreSecretCipher) {
    this.path = join(dataRoot, 'chat-inbox-v1.json');
    // The common store also supports legacy plaintext. There is no plaintext inbox migration.
    this.cipher = {
      isAvailable() {
        if (!cipher.isAvailable()) throw new InboxError('El cifrado del equipo no está disponible para guardar el chat.');
        return true;
      },
      encrypt: text => cipher.encrypt(text),
      decrypt: bytes => cipher.decrypt(bytes),
    };
  }

  private revision() {
    const st = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
    if (!st) return 'new';
    if (!st.isFile() || st.nlink !== 1n || st.isSymbolicLink()) throw invalid();
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
  }

  read(): readonly LocalThread[] {
    try {
      const rev = this.revision();
      if (this.threads) {
        if (this.version !== rev) throw invalid();
        return this.threads;
      }
      const threads: LocalThread[] = [];
      if (rev !== 'new') {
        const { raw, wasEncrypted } = readPossiblyEncryptedJsonFile(this.path, { ...options, cipher: this.cipher });
        if (!wasEncrypted || Buffer.byteLength(raw) > maxPlainBytes || rev !== this.revision()) throw invalid();
        const parsed = JSON.parse(raw);
        if (parsed.format !== 'arconte-chat-inbox' || parsed.version !== 1) throw invalid();
        validate(parsed.threads);
        for (const thread of parsed.threads as LocalThread[]) {
          for (const turn of thread.turns) if (turn.status === 'running') {
            turn.status = 'failed';
            turn.error = 'El chat se cerró antes de confirmar el resultado. Revisa el historial antes de repetir el envío.';
          }
          threads.push(thread);
        }
      }
      this.version = rev;
      return this.threads = threads;
    } catch (error) {
      throw error instanceof InboxError ? error : invalid();
    }
  }

  put(thread: LocalThread) {
    const threads = [thread, ...this.read().filter(t => t.id !== thread.id)];
    if (threads.length > maxThreads || thread.turns.length > maxTurns) {
      throw new InboxError('El historial no admite más de 512 conversaciones ni más de 512 turnos por conversación.');
    }
    validate(threads);
    const record = { format: 'arconte-chat-inbox', version: 1, threads };
    // Reserve room for every in-flight reply before admitting another send or import.
    const reserved = threads.reduce((n,t) => n + t.turns.filter(row=>row.status==='running').length*200_000, 0);
    if (Buffer.byteLength(JSON.stringify(record, null, 2)) + reserved + 1 > maxPlainBytes) {
      throw new InboxError('El historial local está lleno. Se conservaron las conversaciones anteriores.');
    }
    try {
      writePossiblyEncryptedJsonFile(this.path, record, { ...options, cipher: this.cipher });
      this.version = this.revision();
      this.threads = threads;
    } catch (error) {
      if (error instanceof InboxError) throw error;
      throw new InboxError('No se pudo guardar el historial. Comprueba el espacio disponible antes de volver a enviar.');
    }
  }
}
