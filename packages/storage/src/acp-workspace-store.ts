import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isAcpDispatchId, type AcpProject, type AcpTask } from '../../contracts/src/acp-workspace.ts';
import {
  quarantineCorruptJsonStore,
  readPossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFileAsync,
  type StoreSecretCipher,
} from './store-security.ts';

/** `removedAt` oculta el proyecto sin perder su identificador ni sus conversaciones. */
export type StoredAcpProject = AcpProject & { removedAt?: string };
interface StoredWorkspace { format: 'arconte-acp-workspace'; version: 1; projects: StoredAcpProject[]; tasks: AcpTask[] }
export const maxProjectStateBytes = 32 * 1024 * 1024;
const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 1000): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const nullableText = (value: unknown): boolean => value === null || text(value);
const date = (value: unknown): boolean => text(value, 100) && Number.isFinite(Date.parse(value));
function validProject(value: unknown): value is StoredAcpProject {
  return object(value) && (value.removedAt === undefined || date(value.removedAt)) && text(value.id) && text(value.name, 100) && text(value.root, 32000) && isAbsolute(value.root) && date(value.createdAt) &&
    nullableText(value.requestedModel) && nullableText(value.confirmedModel) && nullableText(value.agentVersion) && nullableText(value.executablePath) &&
    object(value.preferences) && Object.entries(value.preferences).every(([key, option]) => text(key) && text(option));
}
function validTask(value: unknown): value is AcpTask {
  return object(value) && text(value.id) && text(value.projectId) && text(value.title, 180) && date(value.createdAt) && nullableText(value.sessionId) &&
    nullableText(value.requestedModel) && nullableText(value.confirmedModel) && nullableText(value.stopReason) &&
    typeof value.state === 'string' && ['ready', 'running', 'waiting-permission', 'cancelling', 'completed', 'cancelled', 'interrupted', 'failed'].includes(value.state) &&
    Array.isArray(value.history) && value.history.every(entry => object(entry) && text(entry.id) && date(entry.at) && text(entry.turnId) &&
      typeof entry.kind === 'string' && ['user', 'assistant', 'tool', 'permission', 'status'].includes(entry.kind) && typeof entry.text === 'string' && (entry.data === undefined || object(entry.data)));
}
/** Reject network and Windows device paths before resolving or probing a project on disk. */
export function assertLocalProjectPath(path: string): void {
  if (!isAbsolute(path) || /^[/\\]{2}/.test(path) || path.includes('\0') ||
      (process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(path))) {
    throw new Error('El proyecto requiere una carpeta local con una ruta absoluta.');
  }
}

export function assertPlainDirectory(path: string): void {
  for (let current = resolve(path); ; current = dirname(current)) {
    const item = lstatSync(current);
    if (!item.isDirectory() || item.isSymbolicLink()) throw new Error('La carpeta debe ser real, sin enlaces ni junctions.');
    if (dirname(current) === current) break;
  }
}
export function assertPlainFile(path: string): void {
  let item;
  try { item = lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1) throw new Error('El archivo de proyectos no es un archivo regular.');
  if (item.size > maxProjectStateBytes) throw new Error('El historial supera el límite de esta versión. Conserva el archivo y exporta el historial antes de continuar.');
}

function readStoredWorkspace(
  path: string,
  options: { cipher?: StoreSecretCipher; quarantineOnCorrupt?: boolean } = {},
): StoredWorkspace {
  assertPlainFile(path);
  if (!existsSync(path)) return { format: 'arconte-acp-workspace', version: 1, projects: [], tasks: [] };
  const { raw } = readPossiblyEncryptedJsonFile(path, { cipher: options.cipher, maxBytes: maxProjectStateBytes });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (options.quarantineOnCorrupt) {
      quarantineCorruptJsonStore(path, { criticality: 'critical' });
    }
    throw error;
  }
  if (!object(parsed)) throw new Error('Estado de proyectos incompatible.');
  const value = parsed as Partial<StoredWorkspace>;
  if (value.format !== 'arconte-acp-workspace' || value.version !== 1 || !Array.isArray(value.projects) || !Array.isArray(value.tasks)) throw new Error('Estado de proyectos incompatible; se conserva sin modificar.');
  const ids = new Set<string>();
  for (const project of value.projects) {
    if (!validProject(project) || ids.has(project.id)) throw new Error('Proyecto guardado inválido.');
    ids.add(project.id);
  }
  const tasks = new Set<string>();
  const dispatches = new Set<string>();
  for (const task of value.tasks) {
    if (!validTask(task) || tasks.has(task.id) || !ids.has(task.projectId)) throw new Error('Tarea guardada inválida.');
    tasks.add(task.id);
    for (const entry of task.history) {
      if (entry.kind !== 'user' || !entry.data || !('dispatchId' in entry.data || 'dispatchSha256' in entry.data)) continue;
      const { dispatchId, dispatchSha256 } = entry.data;
      if (!isAcpDispatchId(dispatchId) || dispatchId !== dispatchId.toLowerCase() || entry.turnId !== dispatchId ||
          typeof dispatchSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(dispatchSha256) || dispatches.has(dispatchId)) throw new Error('Recibo de despacho ACP inválido.');
      dispatches.add(dispatchId);
    }
  }
  return value as StoredWorkspace;
}

let hostDefaultAcpCipher: StoreSecretCipher | undefined;

/** Registra el cifrador por defecto del proceso anfitrión (Electron Main) para lecturas de solo lectura de ACP. */
export function setHostDefaultAcpCipher(cipher: StoreSecretCipher | undefined): void {
  hostDefaultAcpCipher = cipher;
}

function readWorkspaceState(dataRoot: string, options: { cipher?: StoreSecretCipher }): Pick<StoredWorkspace, 'projects' | 'tasks'> {
  assertPlainDirectory(dataRoot);
  const directory = join(dataRoot, 'acp');
  try { lstatSync(directory); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { projects: [], tasks: [] };
    throw error;
  }
  assertPlainDirectory(directory);
  const effectiveCipher = 'cipher' in options ? options.cipher : hostDefaultAcpCipher;
  return readStoredWorkspace(join(directory, 'workspace-v1.json'), { cipher: effectiveCipher, quarantineOnCorrupt: false });
}

/** Los proyectos que la persona no ha quitado, con sus tareas. */
export function activeWorkspace(state: Pick<StoredWorkspace, 'projects' | 'tasks'>): { projects: AcpProject[]; tasks: AcpTask[] } {
  const projects = state.projects.filter(project => project.removedAt === undefined);
  const ids = new Set(projects.map(project => project.id));
  return { projects, tasks: state.tasks.filter(task => ids.has(task.projectId)) };
}

/** Read validated sources without creating state or interrupting a live ACP task. Removed projects are left out. */
export function readAcpWorkspaceSources(
  dataRoot: string,
  options: { cipher?: StoreSecretCipher } = {},
): { projects: AcpProject[]; tasks: AcpTask[] } {
  return activeWorkspace(readWorkspaceState(dataRoot, options));
}

/** Carpetas de los proyectos quitados, para no volver a proponerlas en una migración. */
export function readRemovedProjectRoots(dataRoot: string, options: { cipher?: StoreSecretCipher } = {}): string[] {
  return readWorkspaceState(dataRoot, options).projects.filter(project => project.removedAt !== undefined).map(project => project.root);
}

/** Separate, versioned state: does not migrate or alter E1's task database. */
export class AcpWorkspaceStore {
  readonly path: string;
  readonly dataRoot: string;
  readonly state: StoredWorkspace;
  private readonly replaceFile: typeof renameSync;
  private readonly cipher?: StoreSecretCipher;

  constructor(dataRoot: string, options: { replaceFile?: typeof renameSync; cipher?: StoreSecretCipher } = {}) {
    this.dataRoot = dataRoot;
    this.replaceFile = options.replaceFile ?? renameSync;
    this.cipher = options.cipher;
    assertPlainDirectory(dataRoot);
    const directory = join(dataRoot, 'acp');
    if (!existsSync(directory)) mkdirSync(directory);
    assertPlainDirectory(directory);
    this.path = join(directory, 'workspace-v1.json');
    this.state = readStoredWorkspace(this.path, { cipher: this.cipher, quarantineOnCorrupt: true });
    let changed = false;
    for (const task of this.state.tasks) {
      if (['running', 'waiting-permission', 'cancelling'].includes(task.state)) {
        task.state = 'interrupted'; task.stopReason = null;
        task.history.push({ id: randomUUID(), at: new Date().toISOString(), kind: 'status', text: 'ARCONTE se cerró durante la tarea. La terminación del agente no está confirmada. Recupera la sesión para continuar; no se reenviará la instrucción.', turnId: 'recovery' });
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private saveSyncImpl(): void {
    assertPlainDirectory(dirname(this.path));
    assertPlainFile(this.path);
    writePossiblyEncryptedJsonFile(this.path, this.state, {
      cipher: this.cipher,
      replaceFile: this.replaceFile,
      maxBytes: maxProjectStateBytes,
    });
  }

  save(): void {
    this.saveSyncImpl();
  }

  async saveAsync(): Promise<void> {
    if (this.save !== AcpWorkspaceStore.prototype.save) {
      this.save();
      return;
    }
    assertPlainDirectory(dirname(this.path));
    assertPlainFile(this.path);
    await writePossiblyEncryptedJsonFileAsync(this.path, this.state, {
      cipher: this.cipher,
      replaceFile: this.replaceFile,
      maxBytes: maxProjectStateBytes,
    });
  }
}

function sameWrittenFile(a: BigIntStats, b: BigIntStats): boolean {
  return (
    b.isFile() &&
    !b.isSymbolicLink() &&
    b.nlink === 1n &&
    b.dev === a.dev &&
    b.ino === a.ino &&
    b.size === a.size &&
    b.mtimeNs === a.mtimeNs
  );
}

interface PreparedProjectWrite {
  parentDir: string;
  dirStat: BigIntStats;
  temporary: string;
  writtenStat: BigIntStats;
}

function prepareProjectStateWrite(path: string, state: unknown): PreparedProjectWrite {
  const parentDir = dirname(path);
  assertPlainDirectory(parentDir);
  assertPlainFile(path);
  const dirStat = lstatSync(parentDir, { bigint: true });
  const data = JSON.stringify(state, null, 2) + '\n';
  if (Buffer.byteLength(data) > maxProjectStateBytes) throw new Error('El historial supera el límite de esta versión; no se sobrescribió el archivo.');
  const temporary = path + '.' + randomUUID() + '.tmp';
  const handle = openSync(temporary, 'wx', 0o600);
  let writtenStat: BigIntStats;
  try {
    try {
      writeFileSync(handle, data, 'utf8');
      fsyncSync(handle);
      writtenStat = fstatSync(handle, { bigint: true });
    } finally {
      closeSync(handle);
    }
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* Preserve the original error. */ }
    throw error;
  }
  return { parentDir, dirStat, temporary, writtenStat };
}

function validateProjectWriteBeforeRename(path: string, prepared: PreparedProjectWrite): void {
  assertPlainDirectory(prepared.parentDir);
  assertPlainFile(path);
  const currentDir = lstatSync(prepared.parentDir, { bigint: true });
  if (currentDir.dev !== prepared.dirStat.dev || currentDir.ino !== prepared.dirStat.ino) {
    throw Object.assign(new Error('La carpeta destino cambió durante la escritura.'), { code: 'ERR_FILE_CHANGED' });
  }
  const tempStat = lstatSync(prepared.temporary, { bigint: true });
  if (!sameWrittenFile(prepared.writtenStat, tempStat)) {
    throw Object.assign(new Error('El archivo temporal cambió antes del reemplazo.'), { code: 'ERR_FILE_CHANGED' });
  }
}

export function writeProjectState(path: string, state: unknown, replaceFile = renameSync): void {
  const prepared = prepareProjectStateWrite(path, state);
  try {
    // Windows readers may briefly deny replacement. Retry the atomic rename without blocking the thread.
    for (let attempt = 0; ; attempt++) {
      validateProjectWriteBeforeRename(path, prepared);
      try { replaceFile(prepared.temporary, path); break; }
      catch (error) {
        if (attempt >= 49 || !TRANSIENT_LOCK_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    }
  } catch (error) {
    try { unlinkSync(prepared.temporary); } catch { /* Preserve the original error. */ }
    throw error;
  }
}

export async function writeProjectStateAsync(path: string, state: unknown, replaceFile = renameSync): Promise<void> {
  const prepared = prepareProjectStateWrite(path, state);
  try {
    for (let attempt = 0; ; attempt++) {
      validateProjectWriteBeforeRename(path, prepared);
      try { replaceFile(prepared.temporary, path); break; }
      catch (error) {
        if (attempt >= 49 || !TRANSIENT_LOCK_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await new Promise<void>(resolveDelay => setTimeout(resolveDelay, 20));
      }
    }
  } catch (error) {
    try { unlinkSync(prepared.temporary); } catch { /* Preserve the original error. */ }
    throw error;
  }
}
