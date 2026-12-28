import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, renameSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep, toNamespacedPath } from 'node:path';
import { setTimeout as later } from 'node:timers/promises';
import { promisify } from 'node:util';
import { constants, inflate } from 'node:zlib';
import type { LiveClashSides, LiveFileChange, LiveJoin, LiveKept, LiveLeftOut } from '../../contracts/src/live-chat.ts';
import { isPrivateLivePath } from './live-paths.ts';
import { execFileGit, resolveGitExecutable, SAFE_GIT_BASE_ARGS } from './project-git.ts';
import {
  assertNoSymlinkSegments, buildCleanGitEnv, ensurePlainDirectory, isPathWithinRoot, writeBytesAtomic,
} from './security-primitives.ts';
import { decodePaths, gitFailureReason } from './team-execution-git.ts';

/**
 * Copias de trabajo de varios agentes sobre una misma carpeta y su unión automática.
 *
 * Un Git privado, en la carpeta de datos de ARCONTE, guarda los estados y hace las fusiones. Del `.git` de la persona solo
 * se leen sus exclusiones, y su carpeta solo recibe archivos sueltos comprobados uno a uno.
 *
 * Cada orden de Git es un programa que hay que abrir, y con el equipo ocupado abrir uno lleva segundos. Por eso aquí se
 * recuerdan los árboles, que no cambian, y cuál tiene cada índice, con una marca que avisa si alguien lo escribe.
 */

export type LiveCopiesErrorCode = 'git-missing' | 'git-old' | 'git-failed' | 'folder-missing' | 'too-large' | 'file-busy' | 'file-hidden' | 'damaged';

export class LiveCopiesError extends Error {
  readonly code: LiveCopiesErrorCode;
  constructor(code: LiveCopiesErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** La carpeta cambió mientras se preparaba la unión. Se vuelve a fusionar. */
class FolderMoved extends Error {}
/** Lo mismo, pero lo que cambió está al lado de una base de datos y el proyecto lo ignora: al volver a mirar la carpeta no se ve. */
class DatabaseMoved extends FolderMoved {}

export interface LiveCopyLimits { fileBytes: number; files: number; totalBytes: number }

export interface LiveCopiesOptions {
  projectRoot: string;
  /** Carpeta propia de este proyecto dentro de los datos de ARCONTE. */
  storeRoot: string;
  limits?: Partial<LiveCopyLimits>;
  now?: () => Date;
}

export type LivePlan =
  | { kind: 'nothing'; leftOut: LiveLeftOut[] }
  /** Quedan marcas de choque sin resolver en la copia. */
  | { kind: 'unresolved'; files: string[] }
  /** `touched`: lo que otros cambiaron desde el punto de partida del agente y ya está en su copia. */
  | { kind: 'clash'; files: string[]; touched: LiveTouch[]; kept?: LiveKept[] }
  | { kind: 'ready'; commit: string; from: string; files: LiveFileChange[]; kept: LiveKept[]; touched: LiveTouch[]; leftOut: LiveLeftOut[] };
export type LiveReady = Extract<LivePlan, { kind: 'ready' }>;

/** Un archivo que cambió en la carpeta y quién lo hizo: un agente o `person`. */
export interface LiveTouch { path: string; by: string }

export type LiveUndo =
  | { kind: 'undone'; join: LiveJoin }
  | { kind: 'clash'; files: string[]; joinId: string }
  | { kind: 'nothing' };

interface Clash { path: string; folder?: string; agent?: string }
interface Merged { tree: string; clash: Clash[]; kept: LiveKept[] }
/** Por cada archivo en choque, el de partida (1), el de la carpeta (2) y el del agente (3). */
type Stages = Map<string, Partial<Record<1 | 2 | 3, string>>>;
/** Lo que otro programa no dejó poner en su sitio: cómo quedó y qué debería haber, si debería haber algo. `put`: ya lo hay. */
type Held = Record<string, { mark: string; blob?: string; put?: true }>;
/**
 * `back`: a qué estado hay que devolver la copia antes de volver a usarla. Se apunta antes de cambiarla y se quita al terminar.
 * `held`: mientras nadie lo escriba, no es trabajo del agente. Se pone en su sitio en cuanto lo suelten.
 * `kept`: lo que se conservó al preparar su trabajo, para contarlo cuando se una.
 */
interface CopyState { folder: string; base: string; clash?: Clash[]; back?: { commit: string; visible: string }; held?: Held; kept?: LiveKept[] }
interface Applying { from: string; to: string; join: LiveJoin }
interface Stored {
  /** Lo mismo que `back`, como lo entienden las versiones anteriores. Lo quitan al abrir: sin `all`, lo apuntado en las copias ya no vale. */
  visiting?: { id: string; commit: string; all?: true };
  version: 1;
  trunk: string;
  count: number;
  copies: Record<string, CopyState>;
  joins: LiveJoin[];
  applying?: Applying;
}
interface Row { path: string; before?: string; after?: string }
interface Difference { rows: readonly Row[]; files: readonly LiveFileChange[] }
/** Lo que Git ve distinto en una carpeta. `added`: nombres que no conocía. `edited`: archivos que ya conocía y cambiaron. `recased`: nombre nuevo y anterior. */
interface Seen { listed: Set<string>; added: Set<string>; edited: string[]; recased: Map<string, string> }
/** `objects`: dónde se escribe el contenido nuevo si no hay que conservarlo. */
interface Scope { tree: string; index: string; objects?: string; held?: Held }

const windows = process.platform === 'win32';
const queues = new Map<string, Promise<void>>();
/** Hace esto cuando termine lo que ya se pidió con la misma clave. */
function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(run, run);
  const tail = result.then(() => {}, () => {}).then(() => { if (queues.get(key) === tail) queues.delete(key); });
  queues.set(key, tail);
  return result;
}
/** Quién abrió por última vez cada conversación. Una sesión que se cerró sin terminar no puede tocar lo que otra volvió a abrir. */
const openings = new Map<string, { readonly queue: string }>();
const defaultLimits: LiveCopyLimits = { fileBytes: 64 * 1024 * 1024, files: 60_000, totalBytes: 2 * 1024 ** 3 };
const maxJoins = 400;
const chunkBytes = 32 * 1024 * 1024;
const folderLabel = 'tu-carpeta';
const labelOf = (author: string) => author.normalize('NFD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'agente';
/** Git alarga las marcas de un choque que queda dentro de otro. Sin el nombre detrás no es una marca: un correo muy citado también empieza así. */
const clashMark = (author: string) => new RegExp(`^(?:<{7,} ${folderLabel}|>{7,} ${labelOf(author)})(?::|\\r?$)`);

/** Dependencias y cachés que nadie edita a mano. `dist` o `build` pueden ser código, así que no se suponen. */
const excluded = ['node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox',
  '.gradle', '.next', '.nuxt', '.turbo', '.parcel-cache', '.svelte-kit', '.arconte'];
const excludeFile = excluded.map(name => name + '/').join('\n') + '\n';
/** Prevalece sobre los `.gitattributes` del proyecto: sin conversiones, filtros ni controladores de fusión ajenos. */
const attributesFile = '* -text !eol -ident -filter -working-tree-encoding !merge !diff\n';
const configFile = (bare: boolean) => `[core]
\trepositoryformatversion = 0
\tfilemode = false
\tbare = ${bare}
\tautocrlf = false
\tsymlinks = false
\tignorecase = ${windows}
\tlongpaths = true
\tquotepath = false
\ttrustctime = false
\tlogallrefupdates = false
[gc]
\tauto = 0
[maintenance]
\tauto = false
[merge]
\tconflictStyle = diff3
\tdirectoryRenames = false
[user]
\tname = ARCONTE
\temail = arconte@localhost
`;

const isId = (value: string) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(value);
const isObject = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const hidden = (path: string) => new LiveCopiesError('file-hidden',
  `No se cambió nada: los agentes no ven lo que tienes ahora en «${path}», y se perdería. Muévelo o cámbiale el nombre y vuelve a intentarlo.`);
const missing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
const busyCodes = ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'];
/** Otro programa retiene algo. Un plazo agotado no cuenta: lo que se estaba haciendo pudo quedarse a medias. */
const isBusy = (error: unknown) => error instanceof LiveCopiesError
  ? error.code === 'file-busy' && (error.cause as NodeJS.ErrnoException | undefined)?.code !== 'ETIMEDOUT'
  : busyCodes.includes((error as NodeJS.ErrnoException).code ?? '');
const blobIdOf = (bytes: Uint8Array) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const isLink = (path: string) => lstat(path).then(item => item.isSymbolicLink(), () => false);
/** Cambia si alguien vuelve a escribir el archivo, o si pone otra carpeta en el lugar de esta. Vacía si no existe. */
const markOf = (path: string) => lstat(path, { bigint: true }).then(item => item.isDirectory() ? String(item.ino) : `${item.ino} ${item.size} ${item.mtimeNs}`, () => '');
/** Los permisos de una carpeta no la dejan leer, y esperar no sirve. La crean así, por ejemplo, los programas que Codex aísla con otra cuenta. */
function isClosed(path: string): boolean {
  try { readdirSync(path); return false; } catch (error) { return ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code!); }
}
/** Sin insistir: mientras se espera no se atiende nada más. Un programa en marcha se deja cambiar de nombre, pero no sustituir. */
const once: Parameters<typeof writeBytesAtomic>[2] = {
  replaceFile(from, to) { try { renameSync(from, to); } catch (cause) { throw new Error('held', { cause }); } },
};
/** Lo que SQLite y DuckDB dejan al lado de una base de datos. Es parte de ella: solo no vale, y junto a otra la estropea. */
const sideFiles = ['-journal', '-shm', '-wal', '.wal'], besides = /(?:-(?:journal|shm|wal)|\.wal)$/;
const databaseOf = (path: string) => path.replace(besides, ''), databases = /\.(?:s?db\d?|sqlite(?:\d|db)?|s3db|sl[23]|gpkg|mbtiles|duckdb|ddb)$/i;
/** Todo lo que pueden tener las bases de datos de las que hay algo apuntado. */
const familiesOf = (held: Held) => [...new Set(Object.keys(held).map(databaseOf))].flatMap(main => ['', ...sideFiles].map(end => main + end));
/** Las que tienen datos. El «-shm» lo rehace SQLite. */
const sideData = sideFiles.filter(end => end !== '-shm');
const databasesIn = (paths: Iterable<string>) => new Set([...paths].filter(path => besides.test(path) || databases.test(path)).map(databaseOf));
/**
 * Adónde fue cada base de datos que falta en `files`: por el final de su ruta, o porque no hay otra posible. Entre varias iguales no se
 * sabe cuál es cuál y no se elige: `null`.
 */
function placesOf(start: ReadonlyMap<string, string>, files: ReadonlyMap<string, string>, fits: (main: string, path: string) => boolean, at = new Map<string, string | null>()) {
  const mains = new Set([...start.keys()].filter(path => databases.test(path) && !at.get(path)));
  const fresh = new Set([...files.keys()].filter(path => databases.test(path) && !start.has(path)));
  for (let parts = Math.max(0, ...[...mains].map(path => path.split('/').length)); parts >= 0; parts--) {
    const end = (path: string) => parts && path.split('/').slice(-parts).join('/');
    // Por el nombre, solo la confunde otra que tampoco esté. Sin él, puede ser una copia de la que sigue ahí.
    const rivals = [...mains].filter(main => !parts || !files.has(main));
    const found = rivals.flatMap(main => [...fresh].filter(path => end(path) === end(main) && fits(main, path)).map(path => ({ main, path })));
    for (const { main, path } of found) {
      const doubt = found.some(other => (other.main === main) !== (other.path === path));
      at.set(main, doubt ? null : path);
      if (!doubt) { mains.delete(main); fresh.delete(path); }
    }
  }
  return at;
}
/** SQLite puede dejar un «-journal» ya terminado para no crearlo otra vez: le pone en blanco el principio, y no vale nada. */
async function hasData(path: string): Promise<boolean> {
  if (!await lstat(path).then(item => item.isFile() && item.size > 0, () => false)) return false;
  const file = path.endsWith('-journal') ? await open(path).catch(() => undefined) : undefined;
  try { return !file || await file.read(Buffer.alloc(1), 0, 1, 0).then(({ buffer }) => buffer[0] !== 0, () => true); } finally { await file?.close(); }
}
/**
 * Cómo deja SQLite una base de datos al cerrarla: con lo de su «-wal» ya dentro. Ahí, cada página va detrás de su número y, si con ella
 * se terminó de guardar, de cuántas páginas hay ya. Lo que no repite la marca del principio es de antes.
 */
function closedDatabase(main: Buffer, wal: Buffer): Buffer | undefined {
  if (wal.length < 32 || (wal.readUInt32BE(0) & ~1) !== 0x377f0682) return undefined;
  const size = wal.readUInt32BE(8), pages = new Map<number, Buffer>(), unsaved = new Map<number, Buffer>();
  let total = 0;
  for (let at = 32; at + 24 + size <= wal.length && !wal.compare(wal, 16, 24, at + 8, at + 16); at += 24 + size) {
    unsaved.set(wal.readUInt32BE(at), wal.subarray(at + 24, at + 24 + size));
    const count = wal.readUInt32BE(at + 4);
    if (!count) continue;
    for (const [page, bytes] of unsaved) pages.set(page, bytes);
    unsaved.clear();
    total = count;
  }
  if (!total) return main;
  if (total * size > main.length + wal.length) return undefined;
  const closed = Buffer.alloc(total * size);
  main.copy(closed);
  for (const [page, bytes] of pages) if (page <= total) bytes.copy(closed, (page - 1) * size);
  return closed;
}
/** Rutas que no tienen lo mismo en los dos estados. */
const changedIn = (from: ReadonlyMap<string, string>, to: ReadonlyMap<string, string>) =>
  [...new Set([...from.keys(), ...to.keys()])].filter(path => from.get(path) !== to.get(path));
const emptyBlob = blobIdOf(Buffer.alloc(0));
const unzip = promisify(inflate);
/** Espera a todas aunque una falle: nada de lo que se abre sigue en marcha cuando empieza la operación siguiente. */
const together = async <T extends readonly Promise<unknown>[] | []>(tasks: T) => { await Promise.allSettled(tasks); return Promise.all(tasks); };

/** Lo último que se supo de algo que no cambia: lo más antiguo se olvida. */
class Recent<T> {
  private readonly kept = new Map<string, T>();
  private readonly most: number;
  constructor(most: number) { this.most = most; }
  async get(key: string, find: () => Promise<T>): Promise<T> {
    const value = this.kept.get(key) ?? await find();
    this.kept.delete(key);
    this.kept.set(key, value);
    if (this.kept.size > this.most) this.kept.delete(this.kept.keys().next().value!);
    return value;
  }
}
/** Primero lo que se retira, para que un archivo pueda ocupar el lugar de una carpeta. */
const inOrder = (rows: readonly Row[]) => [...rows].sort((a, b) => Number(!!a.after) - Number(!!b.after) || (a.after ? a.path < b.path ? -1 : 1 : b.path.length - a.path.length));
/** Copias que ya no son de nadie y están por borrar. */
const apart = 'quitada-';
/** Lo que deja `writeBytesAtomic` si el equipo se apaga antes de terminar. */
const leftover = /^(.+)\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
const isText = (bytes: Uint8Array) => !bytes.subarray(0, 8000).includes(0);
/** Un binario corto puede no tener ningún byte nulo, pero sí muchos otros que los textos casi nunca usan. */
const isPlain = (bytes: Uint8Array) => {
  const head = Buffer.from(bytes.subarray(0, 8000)), odd = head.toString('latin1').match(/[\x01-\x06\x0e-\x19\x1c-\x1f\x7f]/g);
  return isText(head) && (odd?.length ?? 0) * 50 <= head.length;
};

export async function pool<T>(items: readonly T[], width: number, run: (item: T) => Promise<void>) {
  let next = 0;
  await together(Array.from({ length: Math.min(width, items.length) }, async () => {
    try { while (next < items.length) await run(items[next++]!); }
    catch (error) {
      next = items.length;
      throw error;
    }
  }));
}

/** Cambia un archivo de una copia aunque sea de solo lectura. */
async function rewrite(path: string, { mode }: { mode: number }, content: Uint8Array) {
  if (!(mode & 0o200)) await chmod(path, mode | 0o200);
  await writeFile(path, content);
}

/**
 * Dice por qué acceso de carpeta pasa una ruta, si pasa por alguno: el primero desde la raíz.
 * Git entra en los accesos de Windows como si fueran carpetas, y detrás hay archivos de otro sitio.
 */
function linksIn(root: string) {
  const known = new Map<string, Promise<string | null>>();
  return function through(path: string): Promise<string | null> {
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    if (!parent) return Promise.resolve(null);
    let found = known.get(parent);
    if (!found) known.set(parent, found = through(parent).then(async above => above ?? (await isLink(join(root, parent)) ? parent : null)));
    return found;
  };
}

/** Dos rutas con la misma clave son el mismo archivo. */
const keyOf = (path: string) => windows ? path.toLowerCase() : path;
/** Las carpetas de una ruta, de dentro a fuera. */
function* foldersOf(path: string) {
  for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) yield path.slice(0, at);
}

/** Cómo se llama en disco la parte de una ruta que ya existe. `vscode~1` es, para Windows, otro nombre de `.vscode`. */
async function realName(root: string, path: string): Promise<{ asked: string; real: string } | null> {
  for (const asked of [path, ...foldersOf(path)]) {
    const real = await realpath(join(root, asked)).catch(error => { if (missing(error)) return undefined; throw error; });
    if (real) return { asked, real: relative(root, real).replaceAll('\\', '/') };
  }
  return null;
}

/** Windows conserva el nombre anterior si solo cambian las mayúsculas y la carpeta ya existía. */
async function matchCase(root: string, path: string) {
  const real = (await realName(root, path))?.real.split('/') ?? [], wanted = path.split('/');
  for (let i = 0; i < real.length; i++) {
    if (real[i] !== wanted[i]) await rename(join(root, ...wanted.slice(0, i), real[i]!), join(root, ...wanted.slice(0, i + 1)));
  }
}

/**
 * Para Git, «Notas/a.txt» y «notas/a.txt» son dos archivos; para Windows, el mismo, y uno taparía al otro. Da a cada carpeta el
 * mismo nombre en todos los estados: el que no estaba en el primero y, si no lo estaba ninguno, el que aparezca antes. Una base de
 * datos es como una carpeta: lo de al lado lleva su nombre.
 */
function sameFolders(states: Map<string, string>[]): Map<string, string>[] {
  if (!windows) return states;
  const names = new Map<string, Set<string>>(), holders = (path: string) => [...databases.test(path) ? [path] : [], ...foldersOf(path)];
  for (const files of states) for (const path of files.keys()) for (const name of holders(path)) names.set(keyOf(name), (names.get(keyOf(name)) ?? new Set()).add(name));
  if ([...names.values()].every(({ size }) => size === 1)) return states;
  const known = new Set([...states[0]!.keys()].flatMap(holders));
  const chosen = new Map([...names].map(([key, found]) => [key, basename([...found].find(name => !known.has(name)) ?? [...found][0]!)]));
  const renamed = (path: string) => {
    const main = databaseOf(path), named = databases.test(main) && names.get(keyOf(main))?.has(main);
    const name = named ? chosen.get(keyOf(main)) + path.slice(main.length) : basename(path);
    return [...[...foldersOf(path)].reverse().map(folder => chosen.get(keyOf(folder))!), name].join('/');
  };
  return states.map(files => new Map([...files].map(([path, id]) => [renamed(path), id])));
}

/** Nombre libre para la segunda versión de un archivo que no se puede mezclar: «foto (Claude).png». */
function besideName(files: readonly string[], path: string, author: string): string {
  const kind = extname(path), stem = path.slice(0, path.length - kind.length);
  const name = author.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'agente', used = files.map(file => keyOf(file) + '/');
  for (let i = 1; ; i++) {
    const candidate = `${stem} (${name}${i > 1 ? ' ' + i : ''})${kind}`;
    // Tampoco vale el nombre de una carpeta.
    if (!used.some(file => file.startsWith(keyOf(candidate) + '/'))) return candidate;
  }
}

function lineEndings(bytes: Uint8Array): 'crlf' | 'lf' | 'mixed' | 'none' {
  let crlf = 0, lf = 0;
  for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) {
    if (i > 0 && bytes[i - 1] === 13) crlf++;
    else lf++;
  }
  return crlf && lf ? 'mixed' : crlf ? 'crlf' : lf ? 'lf' : 'none';
}

/** Trabaja con `latin1` para conservar cualquier codificación: solo cambian los saltos de línea. */
function withEndings(bytes: Uint8Array, style: 'crlf' | 'lf'): Buffer {
  const text = Buffer.from(bytes).toString('latin1').replaceAll('\r\n', '\n');
  return Buffer.from(style === 'crlf' ? text.replaceAll('\n', '\r\n') : text, 'latin1');
}

/** Un agente que reescribe un archivo con otros saltos de línea haría chocar el archivo entero. */
export function keepLineEndings(original: Uint8Array, edited: Uint8Array): Uint8Array {
  if (!isText(original) || !isPlain(edited)) return edited;
  const style = lineEndings(original), current = lineEndings(edited);
  if (style !== 'crlf' && style !== 'lf' || current === style || current === 'none') return edited;
  return withEndings(edited, style);
}

/** Un cambio de líneas: las de `from` a `to`, sin contar esta, pasan a ser otras. */
interface Hunk { from: number; to: number; lines: string[] }

const touch = (a: Hunk, b: Hunk) => a.from < b.to && b.from < a.to;

/** Un añadido o un borrado se puede contar desde otra línea si las que lo rodean son iguales. Lo aparta de lo que cambió el otro. */
function slide(own: Hunk[], index: number, other: Hunk, before: string[]) {
  const { from, to, lines } = own[index]!;
  if (from < to && lines.length) return;
  for (const step of [1, -1]) {
    const moved = { from, to, lines: [...lines] };
    while (touch(moved, other)) {
      const { from: top, to: end, lines: added } = moved;
      if (step > 0) {
        if (end === (own[index + 1]?.from ?? before.length) || before[end] !== (added[0] ?? before[top])) break;
        if (added.length) added.push(added.shift()!);
      } else {
        if (top === (own[index - 1]?.to ?? 0) || before[top - 1] !== (added.at(-1) ?? before[end - 1])) break;
        if (added.length) added.unshift(added.pop()!);
      }
      moved.from += step;
      moved.to += step;
    }
    if (!touch(moved, other)) { own[index] = moved; return; }
  }
}

const worded = (lines: string[]) => lines.map(line => line.trim()).filter(line => /[a-z0-9\x80-\xff]/i.test(line));

/**
 * Une los cambios de dos personas si no tocan las mismas líneas, aunque estén pegados. `null` si se pisan.
 * Con `both`, dos añadidos distintos en el mismo punto se ponen uno detrás de otro.
 */
function weaveLines(before: string[], ours: Hunk[], theirs: Hunk[], both: boolean): string[] | null {
  for (let i = 0; i < ours.length; i++) {
    for (let j = 0; j < theirs.length; j++) {
      if (touch(ours[i]!, theirs[j]!)) slide(ours, i, theirs[j]!, before);
      if (touch(ours[i]!, theirs[j]!)) slide(theirs, j, ours[i]!, before);
    }
  }
  const twice = new Set<Hunk>();
  for (const a of ours) for (const b of theirs) {
    const same = a.from === b.from && a.to === b.to;
    if (touch(a, b)) {
      if (same && a.lines.length === b.lines.length && a.lines.every((line, i) => line === b.lines[i])) twice.add(b);
      else if (a.lines.length || b.lines.length) return null;
    } else if (same) {
      // Si comparten alguna línea, puede que sea lo mismo hecho dos veces.
      const known = worded(a.lines);
      if (!both || worded(b.lines).some(line => known.includes(line))) return null;
    }
  }
  const woven: string[] = [];
  let at = 0;
  for (const hunk of [...ours, ...theirs].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (twice.has(hunk)) continue;
    woven.push(...before.slice(at, hunk.from), ...hunk.lines);
    at = Math.max(at, hunk.to);
  }
  return [...woven, ...before.slice(at)];
}

const byteMark = [0xef, 0xbb, 0xbf], hasMark = (bytes: Uint8Array) => byteMark.every((byte, i) => bytes[i] === byte);
const ignores = /(?:^|\/)\.gitignore$/i;
/** Archivos de texto que siempre van en UTF-8. Fuera quedan los que Windows también usa en otras codificaciones. */
const sources = /\.(?:[cm]?[jt]sx?|json[c5]?|mdx?|html?|css|s[ac]ss|less|vue|svelte|astro|py|rb|php|java|kts?|go|rs|[ch]|[ch]pp|cc|cs|swift|dart|lua|exs?|sh|ya?ml|toml|svg|sql|graphql|gql)$/i;

/**
 * Windows PowerShell guarda en ANSI o en UTF-16 si no se le indica otra cosa, y así se pierden los acentos de un
 * archivo en UTF-8. Lo devuelve en UTF-8, o tal cual si ya lo es, no es texto o está en la codificación de otro idioma.
 */
export function mendText(edited: Uint8Array): Uint8Array {
  if (edited[0] === 0xff && edited[1] === 0xfe && edited.length % 2 === 0) return Buffer.from(new TextDecoder('utf-16le').decode(edited));
  const plain = hasMark(edited) ? edited.subarray(3) : edited;
  if (!isPlain(plain)) return edited;
  if (isUtf8(plain)) return plain;
  const ansi = new TextDecoder('windows-1252'), parts: Uint8Array[] = [];
  let changed = 0, foreign = false;
  for (let i = 0, from = 0; i <= plain.length;) {
    const byte = plain[i] ?? 0, size = byte < 0x80 ? 1 : byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
    if (i < plain.length && isUtf8(plain.subarray(i, i + size))) { i += size; continue; }
    parts.push(plain.subarray(from, i));
    if (i < plain.length) {
      const char = ansi.decode(plain.subarray(i, i + 1));
      foreign ||= !/[áéíóúüñ¿¡]/i.test(char);
      // Hay cinco bytes que esa codificación no usa. Y con otras letras que las del español, un tercio con acento es otro idioma.
      if (/[\x80-\x9f]/.test(char) || ++changed * 3 > plain.length && foreign) return edited;
      parts.push(Buffer.from(char));
    }
    from = ++i;
  }
  return Buffer.concat(parts);
}

/** Lo que cambió un agente, con la codificación y los saltos de línea que ya tenía el archivo. */
export function keepFormat(original: Uint8Array, edited: Uint8Array): Uint8Array {
  const known = isText(original) && isUtf8(original) && !(hasMark(original) && hasMark(edited));
  return keepLineEndings(original, known ? mendText(edited) : edited);
}

export class LiveCopies {
  readonly projectRoot: string;
  private readonly opening: { readonly queue: string };
  private readonly storeRoot: string;
  private readonly repository: string;
  private executable: string;
  private readonly limits: LiveCopyLimits;
  private readonly now: () => Date;
  private stored: Stored;
  private readonly trees = new Map<string, string>();
  /** Una unión usa cuatro a la vez: de dónde sale el agente, lo suyo, la carpeta y el resultado. */
  private readonly listings = new Recent<Map<string, string>>(4);
  private readonly differences = new Recent<Difference>(4);
  /** Copias que no pudieron recibir lo último. */
  private readonly late = new Set<string>();
  /** Las carpetas que se están borrando donde estaban, sin que nadie espere. */
  private readonly erasing = new Map<string, Promise<void>>();
  /** El árbol que quedó en cada índice y la marca del archivo en ese momento. */
  private readonly indexed = new Map<string, { tree: string; mark: string }>();
  /** Accesos de carpeta encontrados en cada árbol de trabajo. */
  private readonly linked = new Map<string, Set<string>>();
  /** Una unión a medias que no se terminó de deshacer. */
  private halfway?: Parameters<LiveCopies['putBack']>;
  /** Lo que la persona tiene en la carpeta y no llega a las copias. */
  leftOut: LiveLeftOut[] = [];

  private constructor(options: LiveCopiesOptions, projectRoot: string, executable: string) {
    this.projectRoot = projectRoot;
    this.opening = { queue: projectRoot.toLowerCase() };
    this.storeRoot = options.storeRoot;
    this.repository = join(options.storeRoot, 'git');
    this.executable = executable;
    this.limits = { ...defaultLimits, ...options.limits };
    this.now = options.now ?? (() => new Date());
    this.stored = { version: 1, trunk: '', count: 0, copies: {}, joins: [] };
  }

  static async open(options: LiveCopiesOptions): Promise<LiveCopies> {
    assertNoSymlinkSegments(options.projectRoot);
    const root = await realpath(options.projectRoot);
    if (!(await lstat(root)).isDirectory()) throw new LiveCopiesError('folder-missing', 'No se encontró la carpeta del proyecto.');
    ensurePlainDirectory(options.storeRoot);
    if (isPathWithinRoot(root, options.storeRoot, { allowRoot: true })) {
      throw new LiveCopiesError('git-failed', 'Los datos de ARCONTE no pueden estar dentro del proyecto.');
    }
    const executable = resolveGitExecutable(root);
    if (!executable) throw new LiveCopiesError('git-missing', 'Instala Git para trabajar con varios agentes a la vez.');
    const copies = new LiveCopies(options, root, executable);
    await inTurn('open:' + copies.storeRoot, async () => {
      const fresh = await copies.prepare();
      await copies.queue(async () => {
        await copies.start(fresh);
        openings.set(copies.storeRoot, copies.opening);
      });
    });
    return copies;
  }

  /** Borra copias, puntos de restauración y Git privado. La carpeta de la persona no se toca. */
  static async discard(storeRoot: string): Promise<void> {
    assertNoSymlinkSegments(storeRoot, { allowMissingSuffix: true });
    const opening = openings.get(storeRoot);
    openings.delete(storeRoot);
    // Una unión que se está escribiendo en la carpeta de la persona necesita su contenido para terminar.
    await queues.get(opening?.queue ?? '');
    await removeTree(storeRoot);
  }

  get joins(): readonly LiveJoin[] { return this.stored.joins; }
  get copyIds(): string[] { return Object.keys(this.stored.copies); }

  folderOf(id: string): string { return this.copy(id).folder; }

  /**
   * Prepara una conversación nueva y dice si lo es. Leer por primera vez un proyecto grande tarda segundos: se hace antes de pedir
   * turno, para no detener a las otras conversaciones del proyecto. Lo que cambie entretanto se vuelve a leer al abrir.
   */
  private async prepare(): Promise<boolean> {
    const version = /(\d+)\.(\d+)/.exec((await this.git(['--version'], undefined, { bare: true })).toString());
    if (!version || Number(version[1]) < 2 || Number(version[1]) === 2 && Number(version[2]) < 40) {
      throw new LiveCopiesError('git-old', 'Actualiza Git a la versión 2.40 o posterior para trabajar con varios agentes.');
    }
    if (await lstat(this.statePath).catch(error => { if (!missing(error)) throw error; })) return false;
    await this.unlock();
    await this.initialize();
    await this.stage(this.folderScope()).catch(() => {});
    return true;
  }

  private async start(fresh: boolean) {
    await this.unlock();
    const saved = await this.load();
    if (saved) {
      this.stored = saved;
      const { visiting, copies } = saved;
      for (const [id, copy] of Object.entries(copies)) {
        if (!visiting?.all) { delete copy.back; delete copy.held; delete copy.kept; }
        if (visiting?.id === id) copy.back ??= { commit: visiting.commit, visible: visiting.commit };
      }
      await this.mendIndex(this.folderScope(), saved.trunk);
    } else if (!fresh) await this.initialize();
    await this.recover();
    for (const [id, copy] of Object.entries(this.stored.copies)) {
      if (await lstat(copy.folder).then(item => item.isDirectory(), () => false)) await this.mendIndex(this.copyScope(id), copy.base);
      else delete this.stored.copies[id];
    }
    // Si ahora no se puede, se hará al volver a usar esa copia: la conversación se abre igual.
    for (const id of Object.keys(this.stored.copies)) await this.comeBack(id).catch(() => {});
    await this.syncFolder();
    this.save();
    await this.sweep();
  }

  private async initialize() {
    await rm(this.repository, { recursive: true, force: true });
    await mkdir(this.repository, { recursive: true });
    await this.git(['init', '--quiet', '--bare', '--template=', '--initial-branch=arconte', this.repository], undefined, { bare: true });
    await mkdir(join(this.repository, 'info'), { recursive: true });
    await mkdir(join(this.storeRoot, 'indices'), { recursive: true });
    await writeFile(join(this.repository, 'config'), configFile(true));
    await writeFile(join(this.repository, 'info', 'attributes'), attributesFile);
    await writeFile(join(this.repository, 'info', 'exclude'), excludeFile + await this.personalExcludes());
    await rm(this.folderScope().index, { force: true });
    this.stored = { version: 1, trunk: '', count: 0, copies: {}, joins: [] };
  }

  /** Exclusiones locales que la persona ya usa y que no están en `.gitignore`. */
  private async personalExcludes(): Promise<string> {
    try {
      const path = join(this.projectRoot, '.git', 'info', 'exclude');
      const text = await readFile(path, 'utf8');
      return text.length < 64 * 1024 ? text : '';
    } catch { return ''; }
  }

  private get statePath() { return join(this.storeRoot, 'estado.json'); }

  private async load(): Promise<Stored | undefined> {
    let raw: string;
    try { raw = await readFile(this.statePath, 'utf8'); }
    catch (error) { if (missing(error)) return undefined; throw error; }
    try {
      const value = JSON.parse(raw) as Stored;
      if (value.version !== 1 || !isObject(value.trunk) || !Array.isArray(value.joins) || !value.copies) throw new Error();
      for (const [id, copy] of Object.entries(value.copies)) {
        const { base, back, held } = copy;
        if (!isId(id) || !isObject(base) || back && !(isObject(back.commit) && isObject(back.visible)) || copy.folder !== this.copyFolder(id)) throw new Error();
        for (const [path, { mark, blob }] of Object.entries(held ?? {})) { this.target(path); if (typeof mark !== 'string' || blob !== undefined && !isObject(blob)) throw new Error(); }
      }
      await this.git(['cat-file', '-e', value.trunk]);
      return value;
    } catch (error) {
      throw new LiveCopiesError('damaged', 'No se pudieron leer las copias de esta conversación. Tu carpeta sigue intacta.', { cause: error });
    }
  }

  private save() {
    const noted = Object.entries(this.stored.copies).filter(([, { back, held, kept }]) => back || held || kept), returning = noted.find(([, { back }]) => back);
    if (noted.length) this.stored.visiting = { id: returning?.[0] ?? '', commit: returning?.[1].back!.commit ?? '', all: true };
    else delete this.stored.visiting;
    writeBytesAtomic(this.statePath, JSON.stringify(this.stored));
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    return this.queue(async () => {
      if (openings.get(this.storeRoot) !== this.opening) throw new LiveCopiesError('damaged', 'Esta conversación se volvió a abrir y continúa allí.');
      try {
        if (this.halfway) await this.putBack(...this.halfway);
        return await run();
      } catch (error) {
        if (!busyCodes.includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        throw new LiveCopiesError('file-busy', 'Otro programa tiene abierto un archivo de la copia.', { cause: error });
      }
    });
  }

  /** Una operación a la vez por carpeta, también entre conversaciones distintas sobre el mismo proyecto. */
  private queue<T>(run: () => Promise<T>): Promise<T> { return inTurn(this.opening.queue, run); }

  private async git(args: string[], scope?: Scope, options: {
    input?: Uint8Array | string; timeout?: number; bare?: boolean; env?: NodeJS.ProcessEnv;
    /** Mayor código de salida que no es un fallo: algunas órdenes cuentan así los choques. */
    accept?: number;
    again?: boolean;
  } = {}): Promise<Buffer> {
    try {
      return await execFileGit(this.executable, [
        ...SAFE_GIT_BASE_ARGS, '--literal-pathspecs',
        ...(options.bare ? [] : ['--git-dir=' + this.repository]),
        ...(scope ? ['--work-tree=' + scope.tree, '-C', scope.tree] : []), ...args,
      ], {
        cwd: dirname(this.executable), shell: false, timeout: options.timeout ?? 120_000, maxBuffer: 256 * 1024 * 1024, input: options.input,
        // Git solo advierte de lo que no pudo leer o borrar, y sigue: lo que ignora un `.gitignore` pasaría por nuevo, lo que la
        // persona borró volvería, y lo que haya en esa carpeta de la copia se perdería al unir. En la de la persona puede haber
        // carpetas que nunca se dejan leer.
        warned: text => /unable to (?:access '(?:.*\/)?\.gitignore': Permission denied|unlink ')/.test(text)
          || scope && scope.tree !== this.projectRoot && [...text.matchAll(/could not open directory '(.*?)\/?': Permission denied/g)].some(([, path]) => !isClosed(join(scope.tree, path!)))
          ? new Error(text) : undefined,
        env: {
          ...buildCleanGitEnv(), ...options.env, ...(scope && { GIT_INDEX_FILE: scope.index }),
          ...(scope?.objects && { GIT_OBJECT_DIRECTORY: scope.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: `"${join(this.repository, 'objects').replaceAll('\\', '/')}"` }),
        },
      });
    } catch (error) {
      const failure = error as { code?: number | string; stdout?: Buffer; stderr?: Buffer };
      if (typeof failure.code === 'number' && failure.code <= (options.accept ?? 0)) return failure.stdout ?? Buffer.alloc(0);
      if (failure.code === 'ETIMEDOUT') {
        // Suele ser que el equipo se suspendió a mitad: al despertar, el plazo ya había pasado.
        if (['read-tree', 'update-index', 'update-ref', 'write-tree'].includes(args[0]!)) await this.unlock();
        throw new LiveCopiesError('file-busy', 'Git tardó demasiado en responder.', { cause: error });
      }
      if (failure.code === 'ENOENT' && !options.again) {
        // Git se actualizó con la conversación abierta y ya no está donde estaba.
        const executable = resolveGitExecutable(this.projectRoot);
        if (!executable) throw new LiveCopiesError('git-missing', 'Instala Git para trabajar con varios agentes a la vez.', { cause: error });
        this.executable = executable;
        return this.git(args, scope, { ...options, again: true });
      }
      const text = String(failure.stderr ?? '');
      if (!options.again && /Unable to create '.*\.lock': File exists/.test(text)) {
        await this.unlock();
        return this.git(args, scope, { ...options, again: true });
      }
      const locked = /Permission denied|unable to (?:unlink|create)|Device or resource busy|being used by another/i.test(text);
      if (locked) throw new LiveCopiesError('file-busy', 'Otro programa tiene abierto un archivo de la copia.', { cause: error });
      throw new LiveCopiesError('git-failed', gitFailureReason(failure) ?? 'Git no pudo completar la operación.', { cause: error });
    }
  }

  /** Un Git que se corta deja sus candados puestos. Solo escribe uno a la vez, así que no son de nadie, salvo que aún esté terminando: ese se queda. */
  private async unlock() {
    for (const folder of [join(this.storeRoot, 'indices'), join(this.repository, 'refs', 'heads')]) {
      for (const name of await readdir(folder).catch(() => [])) if (name.endsWith('.lock')) await rm(join(folder, name), { force: true }).catch(() => {});
    }
  }

  private folderScope(): Scope { return { tree: this.projectRoot, index: join(this.storeRoot, 'indices', 'carpeta.index') }; }
  private copyScope(id: string): Scope {
    const { folder, held } = this.copy(id);
    return { tree: folder, index: join(this.storeRoot, 'indices', id + '.index'), ...(held && { held }) };
  }
  /** Conserva el nombre del proyecto: hay herramientas que lo toman de la carpeta. */
  private copyFolder(id: string) {
    const name = basename(this.projectRoot).replace(/[^\p{L}\p{N}._ -]/gu, '').trim().replace(/^\.+|[. ]+$/g, '').slice(0, 40) || 'proyecto';
    return join(this.storeRoot, 'copias', id, name);
  }
  private copy(id: string): CopyState {
    const copy = Object.hasOwn(this.stored.copies, id) ? this.stored.copies[id] : undefined;
    if (!copy) throw new LiveCopiesError('damaged', 'La copia de ese agente ya no existe.');
    return copy;
  }

  /** De qué estado sale ahora una copia. */
  private moveTo(id: string, base: string, more?: Pick<CopyState, 'back' | 'clash' | 'kept'>) {
    const { folder, held } = this.copy(id);
    this.stored.copies[id] = { folder, base, ...(held && { held }), ...more };
    this.late.delete(id);
    this.save();
  }

  private async treeOf(commit: string): Promise<string> {
    let tree = this.trees.get(commit);
    if (!tree) this.trees.set(commit, tree = (await this.git(['rev-parse', '--verify', commit + '^{tree}'])).toString().trim());
    return tree;
  }

  private async commit(tree: string, parent: string | undefined, message: string, author = 'ARCONTE'): Promise<string> {
    const name = author.replace(/[<>\r\n\0]/g, '').trim() || 'ARCONTE';
    const id = (await this.git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], undefined, {
      env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: 'arconte@localhost', GIT_COMMITTER_NAME: 'ARCONTE', GIT_COMMITTER_EMAIL: 'arconte@localhost' },
    })).toString().trim();
    this.trees.set(id, tree);
    return id;
  }

  /** Los archivos de un árbol, en el orden de Git, con el identificador de su contenido. */
  private filesIn(tree: string): Promise<ReadonlyMap<string, string>> {
    return this.listings.get(tree, async () => new Map(decodePaths(await this.git(['ls-tree', '-r', '-z', tree])).map(line => {
      const tab = line.indexOf('\t');
      return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2]!];
    })));
  }

  /** El árbol que contiene un índice, si se sabe. Si alguien lo ha vuelto a escribir, ya no se sabe. */
  private async treeIn({ index }: Scope): Promise<string | undefined> {
    const known = this.indexed.get(index);
    return known?.mark && known.mark === await markOf(index) ? known.tree : undefined;
  }

  private async note({ index }: Scope, tree: string) { this.indexed.set(index, { tree, mark: await markOf(index) }); }

  /** Los archivos que Git conoce de una carpeta. */
  private async namesIn(scope: Scope): Promise<string[]> {
    const tree = await this.treeIn(scope);
    return tree ? [...(await this.filesIn(tree)).keys()] : decodePaths(await this.git(['ls-files', '-z'], scope));
  }

  /** Nombres que solo cambiaron de mayúsculas, y cuál era el anterior. Git los da por el mismo archivo en Windows. */
  private async recased(scope: Scope, index: readonly string[], exact: string[], listed: ReadonlySet<string>): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    // Git solo iguala las mayúsculas de las letras sin acento: las demás hay que buscarlas aquí.
    if (exact.every(path => listed.has(path) && !/[^\x00-\x7f]/.test(path))) return found;
    const known = new Map(index.map(path => [keyOf(path), path]));
    for (const path of exact) {
      const old = known.get(keyOf(path));
      if (!old) continue;
      // Una carpeta puede distinguir mayúsculas, y ahí los dos nombres son dos archivos.
      const [now, before] = await Promise.all([path, old].map(name => lstat(join(scope.tree, name), { bigint: true }).catch(() => undefined)));
      if (now && now.ino === before?.ino) found.set(path, old);
    }
    return found;
  }

  /**
   * Da a lo de al lado de una base de datos el nombre de ella, aunque un programa la abriera con otras mayúsculas o aunque, si cambian
   * las de su carpeta, Git no lo diga porque el proyecto lo ignora. Si ella ya no está, conserva el que tenía. En el disco se queda
   * como esté. Corrige `recased`.
   */
  private besideNames(index: readonly string[], listed: ReadonlySet<string>, recased: Map<string, string>): (path: string) => string {
    const old = new Set(recased.values()), mains = new Set([...index, ...listed, ...recased.keys()].filter(path => databases.test(path) && !old.has(path)));
    const names = new Map([...mains].map(path => [keyOf(path), path]));
    const own = (path: string) => {
      const main = databaseOf(path), name = main === path || mains.has(main) ? undefined : names.get(keyOf(main));
      return name ? name + path.slice(main.length) : path;
    };
    for (const path of [...recased.keys()]) if (besides.test(path) && databases.test(databaseOf(path)) && !mains.has(databaseOf(path))) recased.delete(path);
    for (const path of index) if (own(path) !== path) recased.set(own(path), path);
    return own;
  }

  /** Los accesos de carpeta que se han encontrado en una carpeta. */
  private linksOf({ tree }: Scope): Set<string> {
    if (!this.linked.has(tree)) this.linked.set(tree, new Set());
    return this.linked.get(tree)!;
  }

  /** Busca lo que cambió en una carpeta, sin guardarlo. */
  private async look(scope: Scope): Promise<Seen> {
    const linked = this.linksOf(scope), still = await this.untouched(scope);
    for (const path of linked) if (!await isLink(join(scope.tree, path))) linked.delete(path);
    const exclude = [...linked].map(path => '--exclude=/' + path.replace(/[\\*?[\]!# ]/g, '\\$&') + '/');
    const list = async (...args: string[]) => decodePaths(await this.git([...args, '-z', '--others', '--exclude-standard', ...exclude], scope, { timeout: 600_000 }));
    const [names, lines] = await together([
      windows ? list('-c', 'core.ignorecase=false', 'ls-files') : Promise.resolve([]), list('ls-files', '-t', '--modified', '--deleted'),
    ]);
    const index = await this.namesIn(scope), apart = await this.besideDatabases(scope, index, lines), goes = (path: string) => !still.has(path) && !apart.has(path);
    const exact = names.filter(goes), changed = lines.filter(line => goes(line.slice(2)));
    // Cada línea lleva delante una letra: `?` si el archivo es nuevo, `C` si cambió y `R` si falta. El que falta sale con las dos.
    const marked = (letter: string) => changed.filter(line => line[0] === letter).map(line => line.slice(2));
    const listed = new Set(changed.map(line => line.slice(2))), gone = new Set(marked('R')), recased = await this.recased(scope, index, exact, listed);
    const own = this.besideNames(index, listed, recased);
    return {
      listed: new Set([...recased.keys(), ...[...listed].map(own)]), added: new Set([...recased.keys(), ...marked('?').map(own)]),
      edited: marked('C').filter(path => !gone.has(path)), recased,
    };
  }

  /**
   * Lo de al lado de una base de datos va con ella. Añade a `lines` lo que el proyecto ignora de la del agente, si ella va, y devuelve
   * lo que no va porque ella tampoco: en la carpeta de la persona quedaría junto a la suya, que al abrirla pasaría a ser la del agente.
   * Lo ignorado de la persona no va a las copias, salvo que llegara con una unión: con solo abrirla, SQLite lo pasa a la base de
   * datos, y contaría como trabajo.
   */
  private async besideDatabases(scope: Scope, index: readonly string[], lines: string[]): Promise<Set<string>> {
    const paths = [...index, ...lines.map(line => line.slice(2))], apart = new Set<string>();
    const near = paths.filter(path => besides.test(path) || databases.test(path));
    if (!near.length) return apart;
    const { trunk } = this.stored, joined = scope.tree !== this.projectRoot ? undefined : new Set(trunk ? [...(await this.filesIn(await this.treeOf(trunk))).keys()].map(keyOf) : []);
    const known = new Set(paths.map(keyOf)), there = (root: string, path: string) => lstat(join(root, path)).then(item => item.isFile(), () => false);
    await together(near.map(async path => {
      const main = databaseOf(path);
      if (main === path) {
        for (const side of sideData.map(end => path + end)) {
          if (!known.has(keyOf(side)) && (!joined || joined.has(keyOf(side))) && await hasData(join(scope.tree, side))) lines.push('? ' + side);
        }
      } else if (!known.has(keyOf(main)) && (await there(scope.tree, main) || await there(this.projectRoot, main))) apart.add(path);
    }));
    return apart;
  }

  /**
   * Los sitios de una base de datos que en la carpeta tienen al lado datos que el proyecto ignora, aunque ella ya no esté. Son de la
   * persona y no están en el último estado guardado de la carpeta: con la base de datos de otro junto a ellos, se mezclarían. Vacío no
   * tiene nada que mezclar, pero si en `theirs` hay algo para ese sitio, no se puede escribir ahí: lo tiene un programa suyo.
   */
  private async inUse(names: Iterable<string>, theirs: ReadonlyMap<string, string>): Promise<Set<string>> {
    const mine = await this.filesIn(await this.treeOf(this.stored.trunk)), used = new Set<string>();
    const known = new Set([...mine.keys()].filter(path => besides.test(path) && mine.has(databaseOf(path))).map(keyOf));
    await together([...names].flatMap(main => sideData.map(async end => {
      const place = main + end, path = join(this.projectRoot, place);
      if (!mine.has(place) && !known.has(keyOf(place)) && (await hasData(path) || theirs.has(place) && await markOf(path))) used.add(main);
    })));
    return used;
  }

  /** Nombre libre para la segunda versión de una base de datos. A su lado tampoco puede haber restos de otra, que Git no conoce. */
  private async besideDatabase(files: readonly string[], path: string, author: string): Promise<string> {
    const taken = [...files];
    for (;;) {
      const name = besideName(taken, path, author);
      if (!(await Promise.all(sideData.map(end => markOf(join(this.projectRoot, name + end))))).some(Boolean)) return name;
      taken.push(name);
    }
  }

  /**
   * Lo apuntado que nadie ha vuelto a escribir, y cómo está ahora. De una base de datos, todo o nada: si han escrito en una parte, el
   * resto también es trabajo del agente. SQLite deja algo al lado con solo leerla, y al cerrarla lo quita: eso no es haber escrito.
   */
  private async untouched({ tree, held = {} }: Scope): Promise<Map<string, string>> {
    const still = new Map<string, string>();
    await together([...new Set(Object.keys(held).map(databaseOf))].map(async main => {
      const parts = await Promise.all(['', ...sideFiles].map(async end => {
        const path = main + end, mark = await markOf(join(tree, path)), known = held[path]?.mark ?? '';
        const written = mark !== known && (!end || mark && end !== '-shm' && await hasData(join(tree, path)));
        return { path, mark, written };
      }));
      if (parts.some(({ written }) => written)) return;
      for (const { path, mark } of parts) if (mark || held[path]) still.set(path, mark);
    }));
    return still;
  }

  /**
   * Lleva al índice lo que cambió en una carpeta y dice qué queda fuera. Con `named`, solo el nombre de lo nuevo: Git no quita lo que
   * no conoce, y para eso no hace falta leerlo. Podría no dejarse.
   */
  private async stage(scope: Scope, seen?: Seen, named = false): Promise<LiveLeftOut[]> {
    const { listed, added, recased } = seen ?? await this.look(scope), linked = this.linksOf(scope);
    const renamed = new Set(recased.values()), leftOut: LiveLeftOut[] = [], found: string[] = [];
    const through = linksIn(scope.tree);
    let total = 0;
    await pool([...listed], 32, async path => {
      if (renamed.has(path) || named && !added.has(path)) return;
      const link = await through(path);
      if (link) { linked.add(link); return; }
      if (path.endsWith('/')) { leftOut.push({ path: path.slice(0, -1), reason: 'repository' }); return; }
      if (isPrivateLivePath(path)) { leftOut.push({ path, reason: 'sensitive' }); return; }
      try {
        const item = await lstat(join(scope.tree, path));
        if (item.isSymbolicLink()) { leftOut.push({ path, reason: 'link' }); return; }
        if (item.size > this.limits.fileBytes) { leftOut.push({ path, reason: 'large' }); return; }
        total += item.size;
      } catch (error) { if (!missing(error)) { leftOut.push({ path, reason: 'unreadable' }); return; } }
      found.push(path);
    });
    // Sin una parte, el resto de una base de datos no vale.
    const cut = new Set(leftOut.filter(({ reason }) => reason !== 'link' && reason !== 'repository').map(({ path }) => databaseOf(path)));
    const feed = found.filter(path => !cut.has(databaseOf(path)));
    for (const path of linked) leftOut.push({ path, reason: 'link' });
    if (!named && (feed.length > this.limits.files || total > this.limits.totalBytes)) {
      throw new LiveCopiesError('too-large', 'La carpeta es demasiado grande para dar una copia a cada agente. Revisa qué ignora su archivo .gitignore.');
    }
    if (feed.length) {
      feed.sort();
      const old = feed.flatMap(path => recased.get(path) ?? []);
      this.indexed.delete(scope.index);
      const lines = [...old.map(path => `0 ${'0'.repeat(40)}\t${path}\0`), ...(named ? feed.map(path => `100644 ${blobIdOf(Buffer.alloc(0))}\t${path}\0`) : [])];
      if (lines.length) await this.git(['update-index', '-z', '--index-info'], scope, { input: lines.join('') });
      if (!named) await this.git(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], scope, { input: feed.join('\0') + '\0', timeout: 600_000 });
      await this.settleIndex(scope);
    }
    return leftOut.sort((a, b) => a.path < b.path ? -1 : 1);
  }

  /** Guarda en el Git privado el estado de una carpeta y devuelve su árbol. */
  private async record(scope: Scope, seen?: Seen): Promise<{ tree: string; leftOut: LiveLeftOut[] }> {
    const leftOut = await this.stage(scope, seen);
    let tree = await this.treeIn(scope);
    if (!tree) {
      tree = (await this.git(['write-tree'], scope)).toString().trim();
      await this.settleIndex(scope);
      await this.note(scope, tree);
    }
    return { tree, leftOut };
  }

  /**
   * Git da por igual un archivo del mismo tamaño y la misma fecha que en su índice. Un agente puede reescribir un
   * archivo en ese margen, así que el índice se fecha antes: lo reciente se vuelve a comparar por contenido.
   * Se cuenta desde que Git lo escribió: con el equipo ocupado, esto puede llegar segundos después.
   */
  private async settleIndex({ index }: Scope) {
    const earlier = new Date((await lstat(index)).mtimeMs - 3000);
    await utimes(index, earlier, earlier);
  }

  /** Un apagón puede dejar en blanco lo último que se escribió. Git guarda al final de cada índice la suma de todo lo anterior. */
  private async mendIndex(scope: Scope, commit: string) {
    const bytes = await readFile(scope.index).catch(error => missing(error) ? Buffer.alloc(0) : undefined);
    if (!bytes || bytes.length > 20 && createHash('sha1').update(bytes.subarray(0, -20)).digest().equals(bytes.subarray(-20))) return;
    await rm(scope.index, { force: true });
    await this.git(['read-tree', commit], scope);
  }

  /** Lo que cambió en la carpeta desde la última vez es trabajo de la persona. */
  private async syncFolder(): Promise<{ commit: string; changed: boolean }> {
    if (!await lstat(this.projectRoot).then(item => item.isDirectory(), () => false)) {
      throw new LiveCopiesError('folder-missing', 'No se encontró la carpeta del proyecto. No se cambió nada.');
    }
    const { tree, leftOut } = await this.record(this.folderScope());
    this.leftOut = await this.withHiddenSecrets(leftOut);
    const before = this.stored.trunk;
    if (before && tree === await this.treeOf(before)) return { commit: before, changed: false };
    if (before && !(await this.filesIn(tree)).size) {
      throw new LiveCopiesError('folder-missing', 'La carpeta del proyecto está vacía. No se cambió nada.');
    }
    this.stored.trunk = await this.commit(tree, before || undefined, before ? 'Cambios de la persona' : 'Inicio de la conversación', 'Persona');
    this.save();
    return { commit: this.stored.trunk, changed: true };
  }

  /** Un `.env` ignorado tampoco llega a las copias, y conviene decirlo: las pruebas pueden necesitarlo. */
  private async withHiddenSecrets(leftOut: LiveLeftOut[]): Promise<LiveLeftOut[]> {
    const known = new Set(leftOut.map(item => item.path));
    for (const name of await readdir(this.projectRoot)) {
      if (/^\.env(?:\.|$)/i.test(name) && isPrivateLivePath(name) && !known.has(name)) leftOut.push({ path: name, reason: 'sensitive' });
    }
    return leftOut;
  }

  /** Rutas de los archivos del proyecto que llegan a las copias. */
  async files(): Promise<string[]> {
    return [...(await this.filesIn(await this.treeOf(this.stored.trunk))).keys()];
  }

  /** Cambios hechos por la persona desde la última lectura. */
  async readFolder(): Promise<LiveFileChange[]> {
    return this.exclusive(async () => {
      const before = this.stored.trunk;
      const { commit, changed } = await this.syncFolder();
      return changed ? this.compare(before, commit) : [];
    });
  }

  async create(id: string): Promise<string> {
    if (!isId(id)) throw new LiveCopiesError('damaged', 'El identificador del agente no es válido.');
    return this.exclusive(async () => {
      if (Object.hasOwn(this.stored.copies, id)) return this.copy(id).folder;
      const { commit } = await this.syncFolder();
      const folder = this.copyFolder(id);
      await this.putAside(join(this.storeRoot, 'copias', id));
      await rm(join(this.storeRoot, 'indices', id + '.index'), { force: true });
      ensurePlainDirectory(folder);
      this.stored.copies[id] = { folder, base: commit };
      try { await this.checkout(id, commit, { known: new Map() }); }
      catch (error) {
        delete this.stored.copies[id];
        await removeTree(join(this.storeRoot, 'copias', id)).catch(() => {});
        throw error;
      }
      this.save();
      return folder;
    });
  }

  async remove(id: string): Promise<void> {
    await this.exclusive(async () => {
      if (!Object.hasOwn(this.stored.copies, id)) return;
      delete this.stored.copies[id];
      this.save();
      await rm(join(this.storeRoot, 'indices', id + '.index'), { force: true });
      await this.drop(id);
    });
  }

  /**
   * Quita una carpeta de en medio. Borrarla lleva segundos si tiene dependencias: se aparta de un golpe y se borra sin que nadie
   * espere. Si otro programa retiene algo o vigila una carpeta de dentro, Windows no la deja apartar y se borra donde está.
   */
  private async putAside(path: string, wait = true) {
    // Si aún se está borrando lo que había aquí, se llevaría también lo que se ponga ahora.
    await this.erasing.get(path);
    const aside = join(this.storeRoot, 'paso', apart + randomUUID());
    await mkdir(dirname(aside), { recursive: true });
    try { await rename(path, aside); }
    catch {
      const erased = removeTree(path);
      if (wait) return erased;
      this.erasing.set(path, erased.catch(() => {}).finally(() => this.erasing.delete(path)));
      return;
    }
    void removeTree(aside).catch(() => {});
  }

  private async drop(id: string) {
    // Un servidor que el agente dejó en marcha no suelta su carpeta: lo que quede se borrará al volver a abrir la conversación.
    await this.putAside(join(this.storeRoot, 'copias', id), false).catch(() => {});
  }

  private async sweep() {
    const [copies, aside] = await Promise.all(['copias', 'paso'].map(name => readdir(join(this.storeRoot, name)).catch(() => []))) as [string[], string[]];
    for (const name of aside) if (name.startsWith(apart)) void removeTree(join(this.storeRoot, 'paso', name)).catch(() => {});
    for (const id of copies) if (!Object.hasOwn(this.stored.copies, id)) await this.drop(id);
  }

  /**
   * Deja la copia como `commit`. Solo se llama con el agente en reposo y su estado ya guardado. Lo que otro programa no suelte queda
   * apuntado. Con `known`, lo que la copia ya tenía, falla si lo que no se puede poner es nuevo para ella.
   */
  private async checkout(id: string, commit: string, { visible = commit, known }: { visible?: string; known?: ReadonlyMap<string, string> } = {}) {
    const scope = this.copyScope(id), tree = await this.treeOf(commit), files = await this.filesIn(tree), names = await this.namesIn(scope);
    this.indexed.delete(scope.index);
    try {
      await this.clearWay(scope, tree, names);
      // También si el índice ya es ese árbol: Git repone lo que un programa del agente haya tocado desde que se miró.
      await this.git(['read-tree', '--reset', '-u', commit], scope, { timeout: 600_000 });
      await this.settleIndex(scope);
      // Lo que había que poner ya está puesto, o ya no hace falta. Puede quedar por quitar algo que Git no conoce.
      const held = scope.held ?? {};
      for (const [path, { blob }] of Object.entries(held)) if (blob) delete held[path];
      // Si es de una base de datos, se apunta cómo queda el resto: así se ve si vuelven a escribir en ella.
      await together(familiesOf(held).map(async path => {
        const blob = files.get(path), mark = blob && await markOf(join(scope.tree, path));
        if (mark) held[path] ??= { mark, blob, put: true };
      }));
    } catch (error) {
      if (!isBusy(error)) throw error;
      await this.git(['read-tree', '--reset', commit], scope);
      await this.settleIndex(scope);
      await this.noteHeld(id, files, names, known, error);
    }
    await this.note(scope, tree);
    // El agente lo usa para ver sus diferencias. Si algo suyo lo retiene, la copia vuelve atrás igual.
    await this.exposeGit(id, visible).catch(error => { if (known || !isBusy(error)) throw error; });
    await this.freeHeld(id);
  }

  /**
   * Apunta lo que sigue distinto después de poner una copia en otro estado. Si es contenido nuevo para ella no basta: quien trabajara
   * con lo que hay lo desharía sin saberlo. Lo que no conocía ninguno de los dos estados ha aparecido entretanto y es del agente.
   */
  private async noteHeld(id: string, files: ReadonlyMap<string, string>, names: readonly string[], known: ReadonlyMap<string, string> | undefined, cause: unknown) {
    const copy = this.copy(id), scope = this.copyScope(id), before = new Set([...names, ...Object.keys(copy.held ?? {})]), held: Held = {};
    const { listed, recased } = await this.look({ ...scope, held: undefined });
    for (const path of listed) {
      const blob = files.get(path);
      if (known && (recased.has(path) || blob && blob !== known.get(path))) throw cause;
      if (!recased.has(path) && (blob || before.has(path))) held[path] = { mark: await markOf(join(scope.tree, path)), ...(blob && { blob }) };
    }
    // De una base de datos se apunta también lo que no cambió: así se ve si vuelven a escribir en ella. Junto a otra, eso no vale.
    const wrong = new Set(Object.keys(held));
    await together(familiesOf(held).map(async path => {
      const blob = files.get(path), mark = held[path] ? '' : await markOf(join(scope.tree, path));
      if (mark) held[path] = { mark, ...(blob && { blob, ...(!wrong.has(databaseOf(path)) && { put: true }) }) };
    }));
    copy.held = held;
  }

  /** Pone en su sitio lo que otro programa retenía y ya soltó. Lo que alguien haya escrito entretanto es trabajo del agente. */
  private async freeHeld(id: string) {
    const copy = this.copy(id), { folder, held } = copy;
    if (!held) return;
    const through = linksIn(folder), free: { path: string; after?: string }[] = [], waiting = new Set<string>(), done: string[] = [];
    const still = await this.untouched(this.copyScope(id));
    for (const path of Object.keys(held)) if (!still.has(path)) delete held[path];
    for (const [path, mark] of still) if (mark !== held[path]?.mark) held[path] = { mark, ...(held[path]?.blob && { blob: held[path].blob }) };
    // Una carpeta solo se quita vacía: antes, lo de dentro. De una base de datos, primero lo de al lado, y ella solo si se puede: si la
    // retienen, junto a ella no puede quedar lo de otra, que SQLite pasaría a la que hay.
    for (const path of Object.keys(held).sort().reverse()) {
      const { mark, blob, put } = held[path]!, target = join(folder, path);
      try {
        if (await through(path) || await markOf(target) !== mark) { delete held[path]; continue; }
        if (put) { done.push(path); continue; }
        if (mark) {
          if ((await lstat(target)).isDirectory()) { await rmdir(target); held[path]!.mark = ''; }
          // Cambiarle el nombre por el mismo solo falla si alguien lo retiene.
          else if (blob && databaseOf(path) === path) await rename(target, target);
          else { await unlink(target); held[path]!.mark = ''; }
        }
        if (blob) free.push({ path, after: blob });
        else delete held[path];
      } catch { waiting.add(databaseOf(path)); /* Sigue retenido: se volverá a intentar. */ }
    }
    for (const group of await this.groups(free.filter(({ path }) => !waiting.has(databaseOf(path))).reverse())) {
      const contents = await this.blobs(group.map(({ after }) => after!));
      for (const { path, after } of group) {
        const target = join(folder, path);
        if (waiting.has(databaseOf(path))) continue;
        try {
          // Con muchos archivos, alguien ha podido escribir este desde que se miró.
          if (await markOf(target) !== held[path]!.mark) { delete held[path]; continue; }
          ensurePlainDirectory(dirname(target));
          writeBytesAtomic(target, contents.get(after!)!, once);
          held[path] = { mark: await markOf(target), blob: after!, put: true };
          done.push(path);
        } catch { waiting.add(databaseOf(path)); /* Lo mismo. */ }
      }
    }
    // Una base de datos sigue apuntada hasta que esté entera.
    for (const path of done) if (!waiting.has(databaseOf(path))) delete held[path];
    if (!Object.keys(held).length) delete copy.held;
    this.save();
  }

  /**
   * Quita los enlaces que un agente puso donde van archivos del proyecto: Git escribiría y borraría detrás de ellos.
   * También las carpetas donde ahora va un archivo: Git las borraría entrando en sus accesos y vaciando lo que hay detrás.
   * Y lo que Windows encuentra con uno de esos nombres aunque se llame de otra forma, como «ENLACE~1».
   * De paso, las carpetas toman las mayúsculas que tienen en `tree`.
   */
  private async clearWay(scope: Scope, tree: string, names?: readonly string[]) {
    const kept = await this.filesIn(tree), files = [...names ?? await this.namesIn(scope), ...kept.keys()];
    const wanted = new Set(files.map(keyOf)), folders = new Map(files.flatMap(file => [...foldersOf(file)]).map(folder => [keyOf(folder), folder]));
    const final = new Set([...kept.keys()].map(keyOf)), walked = new Set<string>(), seen = new Set<string>();
    const walk = async (folder: string): Promise<void> => {
      const at = join(scope.tree, folder), entries = await readdir(at, { withFileTypes: true }).catch(error => {
        // Si un programa del agente la quita ahora, Git la repone.
        if (folder && missing(error)) return [];
        if (folder && isClosed(at)) return null;
        throw error;
      });
      if (!entries) {
        // Lo que sus permisos no dejan ver, Git tampoco lo toca. Pero sí pasaría por un acceso, o por una carpeta donde va un archivo.
        const inside = new Set([...folders.values(), ...files].filter(path => path.startsWith(folder + '/')));
        return pool([...inside], 32, async path => {
          const item = await lstat(join(scope.tree, path)).catch(() => undefined);
          if (item?.isSymbolicLink() || item?.isDirectory() && final.has(keyOf(path))) throw Object.assign(new Error(path), { code: 'EACCES' });
        });
      }
      walked.add(keyOf(folder));
      await together(entries.map(async entry => {
        const path = folder ? folder + '/' + entry.name : entry.name, name = folders.get(keyOf(path));
        seen.add(keyOf(path));
        if (entry.isSymbolicLink()) { if (name || wanted.has(keyOf(path))) await unlink(join(scope.tree, path)); }
        else if (!entry.isDirectory()) return;
        else if (final.has(keyOf(path))) await this.putAside(join(scope.tree, path));
        else if (name) {
          if (basename(name) !== entry.name) await rename(join(scope.tree, path), join(scope.tree, folder, basename(name)));
          await walk(name);
        }
      }));
    };
    try {
      await walk('');
      const unseen = [...new Set([...folders.values(), ...files])].filter(path => !seen.has(keyOf(path)) && walked.has(keyOf(path.slice(0, Math.max(0, path.lastIndexOf('/'))))));
      await pool(unseen, 32, async path => {
        const target = join(scope.tree, path), item = await lstat(target).catch(() => undefined);
        if (item?.isSymbolicLink()) await unlink(target);
        else if (item) await this.putAside(target);
      });
    } catch (error) { throw new LiveCopiesError('file-busy', 'Otro programa tiene abierto un archivo de la copia.', { cause: error }); }
  }

  /**
   * Da al agente un Git propio para ver sus diferencias. Se escribe como archivos: ARCONTE no ejecuta Git sobre él,
   * porque su configuración la puede cambiar el agente y Git ejecuta programas que esa configuración nombra.
   */
  private async exposeGit(id: string, commit: string) {
    const { tree, index } = this.copyScope(id);
    const folder = join(tree, '.git');
    await this.putAside(folder);
    for (const path of ['objects/info', 'objects/pack', 'refs/heads', 'refs/tags', 'info']) await mkdir(join(folder, path), { recursive: true });
    await together([
      writeFile(join(folder, 'config'), configFile(false)),
      writeFile(join(folder, 'info', 'exclude'), excludeFile),
      writeFile(join(folder, 'info', 'attributes'), attributesFile),
      writeFile(join(folder, 'objects', 'info', 'alternates'), join(this.repository, 'objects').replaceAll('\\', '/') + '\n'),
      writeFile(join(folder, 'refs', 'heads', 'arconte'), commit + '\n'),
      copyFile(index, join(folder, 'index')),
    ]);
    await writeFile(join(folder, 'HEAD'), 'ref: refs/heads/arconte\n');
  }

  /** Devuelve a los archivos editados el estilo de saltos de línea que tenían. Dice si ha tocado alguno. */
  private async keepFormats(id: string, paths: readonly string[]): Promise<boolean> {
    if (!paths.length) return false;
    let touched = false;
    const scope = this.copyScope(id), originals = await this.filesIn(await this.treeOf(this.copy(id).base));
    const known = paths.filter(path => originals.has(path) && !isPrivateLivePath(path));
    const through = linksIn(scope.tree);
    for (const group of await this.groups(known.map(path => ({ path, after: originals.get(path)! })))) {
      const contents = await this.blobs(group.map(row => row.after!));
      await pool(group, 8, async ({ path, after }) => {
        const target = join(scope.tree, path);
        const item = await lstat(target).catch(() => undefined);
        // Escribir en un enlace cambiaría un archivo de fuera de la copia.
        if (!item?.isFile() || item.nlink > 1 || item.size > this.limits.fileBytes || await through(path)) return;
        const edited = await readFile(target);
        const kept = keepFormat(contents.get(after!)!, edited);
        if (kept === edited) return;
        touched = true;
        await rewrite(target, item, kept);
      });
    }
    return touched;
  }

  /** Los archivos de código que el agente creó también quedan en UTF-8. */
  private async mendAdded(id: string, tree: string): Promise<boolean> {
    const { base, folder } = this.copy(id), through = linksIn(folder);
    const [known, names] = await together([this.filesIn(await this.treeOf(base)), this.filesIn(tree)]);
    // Si tiene lo mismo que un archivo que ya estaba, no lo ha escrito él: lo ha movido.
    const before = new Set(known.values());
    const added = [...names].filter(([path, after]) => !known.has(path) && !before.has(after) && sources.test(path)).map(([path, after]) => ({ path, after }));
    let mended = false;
    for (const group of await this.groups(added)) {
      const contents = await this.blobs(group.map(row => row.after));
      await pool(group, 8, async ({ path, after }) => {
        const written = contents.get(after)!, kept = mendText(written), target = join(folder, path);
        if (kept === written || await through(path)) return;
        const item = await lstat(target).catch(() => undefined);
        if (!item?.isFile() || item.nlink > 1) return;
        mended = true;
        await rewrite(target, item, kept);
      });
    }
    return mended;
  }

  /** Lo que un agente lleva hecho desde su punto de partida. Se puede pedir a mitad de su turno. */
  async pending(id: string): Promise<LiveFileChange[]> {
    return this.glance(id, (base, tree, scope) => this.compare(base, tree, scope));
  }

  /** Lee una copia sin guardar lo leído: con un archivo grande que cambia sin parar, cada vistazo ocuparía disco para siempre. */
  private glance<T>(id: string, read: (base: string, tree: string, scope?: Scope) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const { base, back } = this.copy(id);
      if (back) return read(await this.treeOf(base), await this.treeOf(back.commit));
      const { index, ...rest } = this.copyScope(id), folder = join(this.storeRoot, 'vistazo');
      const scope = { ...rest, index: join(folder, 'index'), objects: join(folder, 'objetos') };
      try {
        await mkdir(scope.objects, { recursive: true });
        const known = await this.treeIn({ ...rest, index });
        await copyFile(index, scope.index);
        if (known) await this.note(scope, known);
        return await read(await this.treeOf(base), (await this.record(scope)).tree, scope);
      } finally { this.indexed.delete(scope.index); await removeTree(folder); }
    });
  }

  /** Diferencia legible de un archivo entre dos estados, o de lo pendiente de un agente. */
  async patch(path: string, from: string, to: string, scope?: Scope): Promise<string> {
    if (!isObject(from) || !isObject(to)) throw new LiveCopiesError('damaged', 'Ese punto ya no existe.');
    this.target(path);
    const bytes = await this.git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '-U3', from, to, '--', path], scope);
    return bytes.subarray(0, 512 * 1024).toString('utf8');
  }

  async pendingPatch(id: string, path: string): Promise<string> {
    return this.glance(id, (base, tree, scope) => this.patch(path, base, tree, scope));
  }

  /** Guarda lo que un agente tiene en su copia, con los formatos que tenían los archivos. */
  private async recordWork(id: string): Promise<{ tree: string; leftOut: LiveLeftOut[] }> {
    const scope = this.copyScope(id);
    let seen = await this.look(scope);
    // Arreglar un archivo cambia lo que Git ve: con un `.gitignore` ilegible daba por nuevo lo ignorado.
    if (await this.keepFormats(id, seen.edited)) seen = await this.look(scope);
    return this.record(scope, seen);
  }

  /**
   * Prepara la unión de un agente en reposo. Si queda lista, su copia ya contiene el resultado para comprobarlo.
   * Si choca, su copia contiene ambas versiones marcadas. `trusted` dice si una comprobación descubriría que la carpeta
   * en ese estado se rompe: solo entonces dos añadidos en el mismo punto se unen sin preguntar al agente.
   */
  async plan(id: string, author: string, trusted?: (folder: string) => boolean): Promise<LivePlan> {
    return this.exclusive(async () => {
      const copy = this.copy(id);
      await this.comeBack(id);
      if (copy.clash) {
        const files = await this.unresolved(copy, author);
        if (files.length) return { kind: 'unresolved', files };
      }
      let { tree, leftOut } = await this.recordWork(id);
      if (tree === await this.treeOf(copy.base)) {
        if (copy.clash || copy.kept) { delete copy.clash; delete copy.kept; this.save(); }
        return { kind: 'nothing', leftOut };
      }
      if (await this.mendAdded(id, tree)) ({ tree, leftOut } = await this.record(this.copyScope(id)));
      const { commit: from } = await this.syncFolder(), start = await this.filesIn(await this.treeOf(copy.base));
      let touched: LiveTouch[] = [], merged: Merged, theirs = '';
      // Con una base de datos hay que mirar qué tiene al lado, aunque nadie más haya cambiado nada.
      if (from === copy.base && !databasesIn(changedIn(start, await this.filesIn(tree))).size) merged = { tree, clash: [], kept: [] };
      else {
        [touched, theirs] = await together([this.touches(copy.base, from), this.commit(tree, copy.base, 'Trabajo de ' + author, author)]);
        merged = await this.merge(copy.base, from, theirs, author, { both: trusted?.(from) });
        await this.oneName(merged.tree, from);
      }
      // Con lo del agente llega a la copia lo de otros.
      const put = (commit: string, visible = commit) => {
        const run = async () => this.checkout(id, commit, { visible, known: await this.filesIn(tree) });
        if (!theirs) return run();
        // Sin lo de los demás no se puede unir, y si lo impide un programa del agente, solo él puede cerrarlo.
        return this.safely(id, theirs, copy.base, run).catch(error => { if (isBusy(error)) this.late.add(id); throw error; });
      };
      // También lo que se conservó al preparar antes este mismo trabajo, si sigue ahí.
      const there = await this.filesIn(merged.tree), known = new Map([...copy.kept ?? [], ...merged.kept].map(item => [item.beside ?? item.path, item]));
      const kept = [...known].flatMap(([path, item]) => there.has(path) ? [item] : []);
      const more = kept.length ? { kept } : undefined;
      if (merged.clash.length) {
        const files = merged.clash.map(item => item.path);
        await put(await this.commit(merged.tree, from, 'Choque por resolver', author), from);
        this.moveTo(id, from, { clash: merged.clash, ...more });
        return { kind: 'clash', files, touched, ...(merged.kept.length > 0 && { kept: merged.kept }) };
      }
      const files = await this.compare(from, merged.tree);
      if (!files.length) {
        // La carpeta ya contiene lo mismo: otro agente o la persona hizo el mismo cambio.
        await put(from);
        this.moveTo(id, from);
        return { kind: 'nothing', leftOut };
      }
      const commit = await this.commit(merged.tree, from, 'Unión de ' + author, author);
      await put(commit);
      // Hasta que se una, lo que aparezca en la copia lo deja la comprobación.
      this.moveTo(id, from, { back: { commit, visible: commit }, ...more });
      return { kind: 'ready', commit, from, files, kept, touched, leftOut };
    });
  }

  /**
   * Escribe en la carpeta una unión preparada. Devuelve `null` si la carpeta cambió entretanto: hay que prepararla otra vez.
   * Lo que haya dejado la comprobación en la copia se descarta.
   */
  async apply(id: string, plan: LiveReady): Promise<LiveJoin | null> {
    return this.exclusive(async () => {
      const copy = this.copy(id);
      if (copy.base !== plan.from) throw new LiveCopiesError('damaged', 'La unión preparada ya no corresponde a esta copia.');
      // La carpeta recibe lo que se guardó al preparar la unión: da igual que en la copia quede algo por reponer.
      await this.restoreTo(id, plan.commit);
      if (this.stored.trunk !== plan.from) return null;
      const rows = [...(await this.difference(plan.from, plan.commit)).rows], was = this.recasedRows(rows);
      // Con otras mayúsculas sigue siendo la misma base de datos, y lo de al lado, suyo.
      const same = new Set(rows.filter(({ path, after }) => after && after === was.get(path)).map(({ path }) => keyOf(path)));
      const names = databasesIn(rows.map(({ path }) => path).filter(path => !same.has(keyOf(path))));
      if (names.size && (await this.inUse(names, await this.filesIn(await this.treeOf(plan.commit)))).size) return null;
      const joined = this.entry('join', id, plan.commit, plan.from, plan.files);
      if (plan.kept.length) joined.kept = plan.kept;
      try { await this.writeFolder(joined); }
      catch (error) { await this.readMoved(error); return null; }
      this.moveTo(id, plan.commit);
      return joined;
    });
  }

  /** Vuelve a leer una carpeta que cambió a mitad de una unión. Si sigue igual para los agentes, prepararla otra vez no serviría. */
  private async readMoved(error: unknown) {
    if (!(error instanceof FolderMoved)) throw error;
    if (error instanceof DatabaseMoved) return;
    if ((await this.syncFolder()).changed) return;
    throw hidden(error.message);
  }

  /** Deja la copia como en `commit`, sin los archivos que hayan aparecido después. */
  private async restoreTo(id: string, commit: string) {
    this.copy(id).back = { commit, visible: commit };
    this.save();
    await this.comeBack(id);
  }

  /**
   * Pone una copia en otro estado, o la devuelve a `commit`. Si otro programa retiene un archivo, Git cambia los demás antes de
   * fallar, y lo que ya hubiera puesto de otros pasaría por trabajo del agente. Quien llama guarda el estado nuevo.
   */
  private async safely(id: string, commit: string, visible: string, run: () => Promise<void>) {
    this.copy(id).back = { commit, visible };
    // Si ARCONTE se cierra ahora, el trabajo del agente solo está en ese punto.
    this.save();
    try { await run(); }
    catch (error) {
      await this.comeBack(id).catch(() => {});
      throw error;
    }
  }

  /** Devuelve la copia al estado que tenga apuntado y pone en su sitio lo que otro programa ya haya soltado. */
  private async comeBack(id: string) {
    const copy = this.copy(id), { back } = copy;
    if (!back) return this.freeHeld(id);
    const rules = async (tree?: string) => tree && [...await this.filesIn(tree)].filter(([path]) => ignores.test(path)).join('\0');
    const kept = await rules(await this.treeOf(back.commit));
    for (let again = true, left = 5; again && left; left--) {
      const scope = this.copyScope(id), had = await rules(await this.treeIn(scope)), seen = await this.look(scope);
      await this.stage(scope, seen, true);
      await this.checkout(id, back.commit, { visible: back.visible });
      // Al irse un .gitignore aparece lo que escondía, que tampoco estaba. Puede haber otro ahí dentro.
      again = had !== kept || [...seen.listed].some(path => ignores.test(path));
    }
    delete copy.back;
    this.save();
  }

  /** Quita de la copia lo que dejó una comprobación, para que no cuente como trabajo del agente. */
  async tidy(id: string, plan: LiveReady): Promise<void> {
    return this.exclusive(() => this.restoreTo(id, plan.commit));
  }

  /** Pone la copia como estaba la carpeta antes de la unión, ejecuta algo y la devuelve a la unión preparada. */
  async before<T>(id: string, plan: LiveReady, run: () => Promise<T>): Promise<T> {
    await this.exclusive(() => this.safely(id, plan.commit, plan.commit, async () => {
      await this.stage(this.copyScope(id), undefined, true);
      await this.checkout(id, plan.from, { known: await this.filesIn(await this.treeOf(plan.commit)) });
    }));
    try { return await run(); }
    finally { await this.exclusive(() => this.comeBack(id)); }
  }

  /**
   * Lleva a una copia en reposo lo que hay ahora en la carpeta y dice qué cambió y de quién.
   * No hace nada si el agente tiene trabajo sin unir: lo recibirá al unirlo.
   */
  async refresh(id: string): Promise<LiveTouch[]> {
    return this.exclusive(async () => {
      await this.comeBack(id);
      return this.receive(id, (await this.syncFolder()).commit);
    });
  }

  private async receive(id: string, commit: string): Promise<LiveTouch[]> {
    const { base, clash } = this.copy(id);
    if (clash || base === commit) return [];
    try {
      const { tree } = await this.recordWork(id);
      if (tree !== await this.treeOf(base)) return [];
      const touched = await this.touches(base, commit);
      await this.safely(id, base, base, async () => this.checkout(id, commit, { known: await this.filesIn(tree) }));
      this.moveTo(id, commit);
      return touched;
    } catch (error) {
      // Quizá lo retiene un programa que abrió el propio agente, y solo él lo puede cerrar: tiene que llegarle lo que se le escriba.
      // Sigue con lo que tenía y recibirá lo demás al unir.
      if (!isBusy(error) || this.copy(id).back) throw error;
      this.late.add(id);
      return [];
    }
  }

  /** Huella de lo que una copia tiene sin unir. Vacía si no tiene nada. */
  leftover(id: string): Promise<string> { return this.glance(id, async (base, tree) => tree === base ? '' : tree); }

  /** Lo que otro programa retiene en una copia: `files` sigue en ella sin deber estar y, con `late`, le falta lo último de los demás. */
  retained(id: string): { files: string[]; late: boolean } {
    return { files: Object.keys(this.stored.copies[id]?.held ?? {}).sort(), late: this.late.has(id) };
  }

  /** El agente ya sabe que le falta lo último de los demás. Si sigue sin poder recibirlo, volverá a contar. */
  told(id: string) { this.late.delete(id); }

  /** La carpeta tiene algo que esta copia todavía no ha recibido. */
  behind(id: string): boolean { return this.copy(id).base !== this.stored.trunk; }

  /** Las dos versiones de cada archivo en choque. */
  async clashSides(id: string): Promise<LiveClashSides[]> {
    return this.exclusive(async () => {
      const clash = this.copy(id).clash ?? [];
      const contents = await this.blobs(clash.flatMap(item => [item.folder, item.agent].filter(blob => blob !== undefined)));
      const shown = (blob: string | undefined) => {
        const bytes = blob ? contents.get(blob)! : undefined;
        return bytes && isText(bytes) ? bytes.subarray(0, 512 * 1024).toString('utf8') : null;
      };
      return clash.map(item => ({ path: item.path, folder: shown(item.folder), agent: shown(item.agent) }));
    });
  }

  /** La persona elige una versión de un archivo en choque. */
  async settle(id: string, path: string, side: 'folder' | 'agent'): Promise<void> {
    return this.exclusive(async () => {
      await this.comeBack(id);
      const copy = this.copy(id), clash = copy.clash?.find(item => item.path === path);
      if (!clash) throw new LiveCopiesError('damaged', 'Ese choque ya no existe.');
      this.target(path);
      const target = join(copy.folder, path), blob = clash[side];
      ensurePlainDirectory(dirname(target));
      // Se escribe un archivo nuevo: el que hay podría ser un enlace a otro de fuera.
      await rm(target, { force: true });
      if (blob) await writeFile(target, (await this.blobs([blob])).get(blob)!);
    });
  }

  /** Descarta lo que el agente no ha unido y le da la carpeta actual. */
  async reset(id: string): Promise<void> {
    return this.exclusive(async () => {
      const { commit } = await this.syncFolder(), { base } = this.copy(id);
      // Primero vuelve a su punto de partida, aunque otro programa retenga algo. Si por eso no puede recibir lo nuevo, le llegará al unir.
      this.moveTo(id, base, { back: { commit: base, visible: base } });
      await this.comeBack(id);
      await this.receive(id, commit);
    });
  }

  /** Quita una o varias uniones conservando todo lo demás. Quitar una retirada la rehace. */
  async undo(joinIds: readonly string[]): Promise<LiveUndo> {
    return this.exclusive(async () => {
      const wanted = this.stored.joins.filter(join => joinIds.includes(join.id) && !join.undoneBy).reverse();
      if (!wanted.length) return { kind: 'nothing' };
      const { commit: start } = await this.syncFolder();
      let current = start;
      for (const join of wanted) {
        const merged = await this.merge(join.commit, current, join.parent, 'anterior', { undoing: true });
        // Al quitar no se decide por nadie: si alguien trabajó encima, se dice y no se toca nada.
        const files = [...merged.clash, ...merged.kept].map(item => item.path).sort();
        if (files.length) return { kind: 'clash', files, joinId: join.id };
        await this.oneName(merged.tree, current);
        current = await this.commit(merged.tree, start, 'Se quitó trabajo unido');
      }
      const files = await this.compare(start, current);
      const undone = this.entry('undo', 'arconte', current, start, files);
      undone.covers = wanted.map(join => join.id);
      try { await this.writeFolder(undone); }
      catch (error) {
        await this.readMoved(error);
        throw new LiveCopiesError('file-busy', 'La carpeta cambió mientras se quitaba el trabajo. Vuelve a intentarlo.');
      }
      return { kind: 'undone', join: undone };
    });
  }

  private entry(kind: LiveJoin['kind'], author: string, commit: string, parent: string, files: LiveFileChange[]): LiveJoin {
    return { id: 'u' + ++this.stored.count, at: this.now().toISOString(), kind, author, commit, parent, files };
  }

  /** Qué cambió en la carpeta entre dos estados y quién lo hizo. */
  private async touches(base: string, to: string): Promise<LiveTouch[]> {
    const found = new Map<string, LiveTouch>();
    const words = decodePaths(await this.git(['log', '--first-parent', '--reverse', '-z', '--no-renames', '--raw', '--format=%H', base + '..' + to]));
    // Cada estado empieza por su identificador; después, por cada archivo, una línea con dos puntos y su ruta.
    for (let i = 0, by = 'person'; i < words.length; i++) {
      if (isObject(words[i])) {
        const joined = this.stored.joins.find(item => item.commit === words[i]);
        by = joined?.kind === 'join' ? joined.author : 'person';
      } else { const path = words[++i]!; found.set(path + '\0' + by, { path, by }); }
    }
    return [...found.values()];
  }

  private async unresolved(copy: CopyState, author: string): Promise<string[]> {
    const found: string[] = [], mark = clashMark(author);
    await pool(copy.clash ?? [], 8, async ({ path }) => {
      const bytes = await readFile(join(copy.folder, path)).catch(() => undefined);
      if (bytes?.toString('latin1').split('\n').some(line => mark.test(line))) found.push(path);
    });
    return found.sort();
  }

  private async merge(base: string, ours: string, theirs: string, author: string, { both = false, undoing = false } = {}): Promise<Merged> {
    const sides = [base, ours, theirs], states = sameFolders(await together(sides.map(async side => new Map(await this.filesIn(await this.treeOf(side))))));
    const kept = await this.decideFirst(states, sides, author, undoing), solved = new Map<string, string>(), clash: Clash[] = [];
    for (const [i, files] of states.entries()) sides[i] = await this.stateOf(files, sides[i]!);
    let { tree, stages } = await this.mergeTree(sides[0]!, sides[1]!, sides[2]!);
    if (stages.size) {
      // Con choques se repite con nombres de rama: son los que Git escribe en las marcas.
      const label = labelOf(author);
      await this.git(['update-ref', '--stdin'], undefined, { input: `update refs/heads/${folderLabel} ${sides[1]}\nupdate refs/heads/${label} ${sides[2]}\n` });
      ({ tree, stages } = await this.mergeTree(sides[0]!, folderLabel, label));
    }
    // Si los dos movieron el mismo archivo, Git deja en cada uno la mezcla de ambos, con marcas dentro. Cada lado es lo que dejó su autor.
    const own = async (id: string, side: 1 | 2, path: string) =>
      (await this.blobs([id])).get(id)!.includes(`<<<<<<< ${folderLabel}:`) ? states[side]!.get(path) ?? id : id;
    for (const [path, { 1: original, 2: mine, 3: other }] of [...stages].sort(([a], [b]) => a < b ? -1 : 1)) {
      // Uno lo borró y otro lo cambió: Git deja la versión cambiada, así que no se pierde trabajo.
      if (original && (!mine || !other)) { kept.push({ path, reason: 'edited' }); continue; }
      const versions: Clash = { path, ...(mine && { folder: await own(mine, 1, path) }), ...(other && { agent: await own(other, 2, path) }) };
      if (!mine || !other) { clash.push(versions); continue; }
      const contents = await this.blobs([mine, other]);
      if (![mine, other].every(id => isText(contents.get(id)!))) {
        const files = [...solved.keys(), ...(await this.filesIn(tree)).keys()];
        const beside = databases.test(path) ? await this.besideDatabase(files, path, author) : besideName(files, path, author);
        solved.set(beside, other);
        kept.push({ path, reason: 'binary', beside });
        continue;
      }
      const text = original ? await this.mergeText(original, mine, other, both) : null;
      if (text) solved.set(path, text);
      else clash.push(versions);
    }
    return { tree: solved.size ? await this.replace(tree, solved) : tree, clash, kept: kept.sort((a, b) => a.path < b.path ? -1 : 1) };
  }

  /** Lo que Git une por su cuenta, con lo que deja en choque. */
  private async mergeTree(base: string, ours: string, theirs: string): Promise<{ tree: string; stages: Stages }> {
    const [tree, ...words] = decodePaths(await this.git(['merge-tree', '--write-tree', '--no-messages', '-z', '--merge-base=' + base, ours, theirs], undefined, { accept: 1 }));
    if (!isObject(tree)) throw new LiveCopiesError('git-failed', 'Git no pudo fusionar el trabajo.');
    const stages: Stages = new Map();
    for (const word of words) {
      const match = /^\d{6} ([0-9a-f]{40}) ([123])\t(.+)$/s.exec(word);
      if (match) stages.set(match[3]!, { ...stages.get(match[3]!), [match[2]!]: match[1]! });
    }
    return { tree, stages };
  }

  /** Un estado con esos archivos. Si son los mismos que en `like`, es él. */
  private async stateOf(files: ReadonlyMap<string, string>, like: string): Promise<string> {
    const tree = await this.treeOf(like), known = await this.filesIn(tree);
    const edits = new Map<string, string | null>([...known.keys()].filter(path => !files.has(path)).map(path => [path, null]));
    for (const [path, id] of files) if (known.get(path) !== id) edits.set(path, id);
    return edits.size ? this.commit(await this.replace(tree, edits), undefined, 'Preparado para unir') : like;
  }

  /**
   * Git une archivo por archivo, y en tres casos eso pierde o estropea trabajo sin decirlo. Aquí se decide antes qué lado vale en
   * ellos: en el otro, el archivo vuelve a estar como al principio, y para Git ese lado no lo ha tocado. Devuelve lo que hubo que
   * conservar. `states`: los archivos de partida, los de la carpeta y los del agente. `sides`: de qué estados salen.
   */
  private async decideFirst(states: Map<string, string>[], sides: readonly string[], author: string, undoing: boolean): Promise<LiveKept[]> {
    const [start, mine, other] = states as [Map<string, string>, Map<string, string>, Map<string, string>], kept: LiveKept[] = [];
    const untouch = (files: Map<string, string>, path: string) => { const id = start.get(path); if (id) files.set(path, id); else files.delete(path); };
    const everything = () => states.flatMap(files => [...files.keys()]);

    // Lo de al lado va con su base de datos o no va. Si el agente movió solo el archivo principal y no ha escrito más en él, lo que dejó
    // atrás va también al sitio nuevo. Si no se sabe cuál es, se queda entera donde estaba. Si la quitó, no vale, y suelto estropearía la
    // que la persona pusiera ahí. En `short`, las que ya tenían algo al lado al empezar: a la suya le falta eso, y se queda también la otra.
    // Lo mismo si la apartó con un nombre cualquiera, como «app.db.old», o encima de otra.
    const near = (files: ReadonlyMap<string, string>, main: string) => sideData.some(end => (files.get(main + end) ?? emptyBlob) !== emptyBlob), short = new Set<string>();
    const behind = [...new Set(undoing ? [] : [...other.keys()].filter(path => besides.test(path)).map(databaseOf))].filter(main => databases.test(main) && start.has(main) && !other.has(main));
    const fresh = behind.length > 0 && [...other.keys()].some(path => databases.test(path) && !start.has(path));
    const went = fresh ? placesOf(start, other, (main, path) => other.get(path) === start.get(main) && !near(other, path)) : new Map<string, string>();
    for (const main of behind) {
      const place = went.get(main);
      if (place === null) {
        other.set(main, start.get(main)!);
        kept.push({ path: main, reason: 'edited' });
        continue;
      }
      if (!place && near(start, main) && (fresh || [...other].some(([path, id]) => id === start.get(main) && id !== start.get(path)))) short.add(main);
      for (const end of sideFiles) {
        const id = other.get(main + end);
        if (id && place) other.set(place + end, id);
        other.delete(main + end);
      }
    }

    // Una base de datos son varios archivos, y con unos de cada lado quedaría estropeada. Va entera la de quien la cambió; si fueron
    // los dos, la de la carpeta, con la otra al lado.
    const used = await this.inUse(databasesIn([...changedIn(start, other), ...[...mine.keys()].filter(path => !start.has(path))]), other);
    for (const main of short) used.add(main);
    const content = (files: ReadonlyMap<string, string>, main: string) => ['', ...sideData].map(end => files.get(main + end)).map((id, i) => i && id === emptyBlob ? '' : id).join();
    // Abrirla y cerrarla no es cambiarla, aunque deje al lado un archivo vacío o pase a ella lo que tenía al lado.
    const unchanged = async (main: string) => {
      const ids = [start.get(main), start.get(main + '-wal')].filter(id => id !== undefined), bytes = ids.length === 2 ? await this.blobs(ids) : undefined;
      const closed = bytes && closedDatabase(bytes.get(ids[0]!)!, bytes.get(ids[1]!)!);
      return [content(start, main), ...closed ? [content(new Map([[main, blobIdOf(closed)]]), main)] : []];
    };
    await this.followDatabases(states, sides, used, short, kept, undoing, content, unchanged);
    const gone = [...start.keys()].filter(path => databases.test(path) && ![mine, other].every(files => files.has(path)));
    for (const main of new Set([...used, ...gone, ...states.flatMap(files => [...files.keys()].filter(path => besides.test(path)).map(databaseOf))])) {
      const parts = ['', ...sideFiles].map(end => main + end), touched = (files: ReadonlyMap<string, string>) => parts.some(path => files.get(path) !== start.get(path));
      if (![mine, other].some(files => files.has(main)) || !touched(other) || !touched(mine) && !used.has(main)) continue;
      const before = await unchanged(main), same = (files: ReadonlyMap<string, string>) => before.includes(content(files, main));
      const alone = same(mine) && !used.has(main), both = !alone && !same(other) && content(mine, main) !== content(other, main);
      const stays = mine.has(main) || used.has(main);
      if (both && other.has(main) && stays) {
        const name = await this.besideDatabase(everything(), main, author);
        for (const end of ['', ...sideData]) if (other.has(main + end)) other.set(name + end, other.get(main + end)!);
        kept.push({ path: main, reason: mine.has(main) ? 'binary' : 'edited', beside: name });
      } else if (both) kept.push({ path: main, reason: 'edited' });
      const whose = !same(other) && (alone || !stays) ? other : mine;
      // Ya está decidido, y Git no lo mira más: si alguien la movió, la emparejaría archivo por archivo y volvería a mezclarlas.
      for (const path of parts) { const id = whose.get(path); for (const files of states) if (id) files.set(path, id); else files.delete(path); }
    }

    // Un archivo nuevo y vacío no dice nada. Git metería en él lo que el otro tenga en ese sitio, con marcas de choque dentro si las hay.
    for (const [path, id] of [...mine]) {
      const theirs = other.get(path);
      if (start.has(path) || !theirs || id === theirs) continue;
      if (id === emptyBlob) mine.delete(path);
      else if (theirs === emptyBlob) other.delete(path);
    }

    // Git lleva lo que uno cambió en un archivo al sitio al que lo movió el otro. Si allí ya hay algo de los dos no cabe todo, y una
    // parte desaparece: el archivo se queda también donde estaba, con su cambio. Si lo que hay es una carpeta, Git junta los dos
    // cambios en un lado del choque; al quitar una unión da igual, porque con un choque no se toca nada.
    for (const [files, moved, side] of [[mine, other, 2], [other, mine, 1]] as const) {
      const fresh = [...files.keys()].filter(path => !start.has(path)), taken = new Set([...fresh, ...undoing ? [] : fresh.flatMap(path => [...foldersOf(path)])].map(keyOf));
      const places = [...moved.keys()].filter(path => !start.has(path) && taken.has(keyOf(path)));
      const pending = () => places.length ? [...start].filter(([path, id]) => files.has(path) && files.get(path) !== id && !moved.has(path)) : [];
      if (!pending().length) continue;
      // Adónde movió cada uno lo sabe Git: si el otro solo tuviera lo que no tocó, dejaría el original en el sitio nuevo, como choque.
      const from = await this.stateOf(start, sides[0]!), bare = await this.stateOf(new Map([...start].filter(([path, id]) => files.get(path) === id)), from);
      while (pending().length) {
        const { stages } = await this.mergeTree(from, bare, await this.stateOf(moved, sides[side]!));
        const originals = new Set(places.map(path => stages.get(path)?.[1])), full = pending().filter(([, id]) => originals.has(id));
        if (!full.length) break;
        const names = new Map([...moved.keys()].map(path => [keyOf(path), path])), folders = new Set([...moved.keys()].flatMap(path => [...foldersOf(path)].map(keyOf)));
        for (const [path] of full) {
          // Quien lo movió puede haber puesto otra cosa donde estaba: un archivo, también en lugar de su carpeta, o una carpeta.
          const over = [path, ...foldersOf(path)].map(name => names.get(keyOf(name))).find(Boolean);
          let name = path;
          if (over || folders.has(keyOf(path))) {
            name = besideName(everything(), over ? over.slice(0, over.length - basename(over).length) + basename(path) : path, '2');
            files.set(name, files.get(path)!);
            untouch(files, path);
          } else untouch(moved, path);
          kept.push({ path, reason: 'edited', ...(name !== path && { beside: name }) });
        }
      }
    }
    return kept;
  }

  /**
   * Si uno movió una base de datos, el código la busca ya en el sitio nuevo: se decide como si la hubieran movido todos. Si cada uno
   * la llevó a un sitio, son dos. Si el otro la quitó, sigue donde está ahora, y se dice.
   */
  private async followDatabases(
    states: Map<string, string>[], sides: readonly string[], used: Set<string>, short: ReadonlySet<string>, kept: LiveKept[], undoing: boolean,
    content: (files: ReadonlyMap<string, string>, main: string) => string, unchanged: (main: string) => Promise<string[]>,
  ) {
    const [start, ...both] = states as [Map<string, string>, Map<string, string>, Map<string, string>];
    const lost = [...start.keys()].filter(path => databases.test(path) && !both.every(files => files.has(path)));
    if (!lost.length) return;
    // Lo que tiene cada una si nadie la ha cambiado: las que faltan y las que son iguales a ellas.
    const alike = new Set(lost.map(main => start.get(main))), places: Map<string, string | null>[] = [];
    const texts = new Map(await Promise.all([...start.keys()].filter(path => databases.test(path) && alike.has(start.get(path))).map(async main => [main, await unchanged(main)] as const)));
    for (const [i, files] of both.entries()) {
      // Las vacías solo se parecen en el nombre.
      const at = placesOf(start, files, (main, path) => !!texts.get(main)?.includes(content(files, path)) && (files.get(path) !== emptyBlob || basename(path) === basename(main)));
      // Si además escribió en ella, la reconoce Git entre las que quedan: si el otro la hubiera borrado, dejaría la de antes en el sitio
      // nuevo, como choque.
      const rest = new Set(lost.filter(main => !files.has(main) && !at.get(main))), taken = new Set(at.values());
      if (rest.size && [...files.keys()].some(path => databases.test(path) && !start.has(path) && !taken.has(path))) {
        const from = await this.stateOf(start, sides[0]!), bare = await this.stateOf(new Map([...start].filter(([path]) => !rest.has(path))), from);
        const { stages } = await this.mergeTree(from, bare, await this.stateOf(new Map([...files].filter(([path]) => !taken.has(path))), sides[i + 1]!));
        placesOf(start, files, (main, path) => start.get(main) === stages.get(path)?.[1], at);
      }
      places.push(at);
    }
    for (const main of lost) {
      const [here, there] = both.map((files, i) => files.has(main) ? main : places[i]!.get(main));
      // Si uno la conserva y no se sabe adónde la movió el otro, se queda donde estaba.
      if ([here, there].includes(main) && !(here && there)) continue;
      // Al quitar una unión no se decide por nadie: si después la movió o la quitó alguien, Git lo da por choque, y no se quita.
      if (undoing && ![here, there].includes(main) && !(here && here === there)) continue;
      // Si nadie la tiene ya ahí, Git no la ve: tomaría por ella otra que empezó igual.
      const stays = here === undefined ? there : there === undefined && here;
      if (stays && !both.every(files => files.has(stays))) kept.push({ path: stays, reason: 'edited' });
      const at = here === main ? there : there === main || here === there ? here : undefined, left = states.filter(files => files.has(main));
      if (at && left.some(files => ['', ...sideFiles].some(end => files.has(at + end)))) continue;
      // Lo que la persona tiene al lado sin que Git lo sepa no se puede llevar, ni poner junto a ello la de otro.
      if (left.length > 1 && [main, at!].some(path => used.has(path))) continue;
      if (at && short.has(main)) used.add(at);
      for (const files of left) for (const end of ['', ...sideFiles]) {
        const id = files.get(main + end);
        files.delete(main + end);
        if (id && at) files.set(at + end, id);
      }
    }
  }

  /**
   * Para Git caben a la vez «Notas» y «notas/a.txt», o «Leeme.md» y «LEEME.md». Para Windows son el mismo nombre, y al
   * escribirlos en la copia se perdería uno: se dice antes de tocar nada.
   */
  private async oneName(tree: string, ours: string) {
    if (!windows) return;
    const files = [...(await this.filesIn(tree)).keys()], seen = new Map(files.flatMap(file => [...foldersOf(file)]).map(folder => [keyOf(folder), folder]));
    for (const file of files) {
      const twin = seen.get(keyOf(file));
      if (twin) {
        const [mine, other] = (await this.filesIn(await this.treeOf(ours))).has(file) ? [file, twin] : [twin, file];
        throw new LiveCopiesError('file-hidden', `No se cambió nada: para Windows, «${mine}» y «${other}» son el mismo nombre, y se perdería uno de los dos. Ponle otro nombre al de tu carpeta y vuelve a intentarlo.`);
      }
      seen.set(keyOf(file), file);
    }
  }

  /**
   * Une un texto que Git dio por choque. No cuentan como choque los cambios pegados ni, cuando alguien los cambió
   * todos, los saltos de línea.
   */
  private async mergeText(base: string, ours: string, theirs: string, both: boolean): Promise<string | null> {
    const contents = await this.blobs([base, ours, theirs]), versions = [base, ours, theirs].map(id => contents.get(id)!);
    if (!versions.every(isText)) return null;
    const [first, mine, other] = versions.map(lineEndings), exact = first === 'mixed' && mine === 'mixed' && other === 'mixed';
    const texts = versions.map(bytes => (exact ? bytes : withEndings(bytes, 'lf')).toString('latin1'));
    const closed = texts.map(text => text.endsWith('\n'));
    const lines = texts.map((text, i) => text ? (closed[i] ? text.slice(0, -1) : text).split('\n') : []) as [string[], string[], string[]];
    const folder = join(this.storeRoot, 'tmp'), path = (i: number) => join(folder, String(i));
    const joined = (list: string[]) => list.map(line => line + '\n').join('');
    ensurePlainDirectory(folder);
    try {
      await together(lines.map((list, i) => writeFile(path(i), joined(list), 'latin1')));
      const changes = async (to: 1 | 2): Promise<Hunk[]> => {
        const output = await this.git(['diff', '--no-index', '-U0', '--histogram', '--text', '--no-color', '--no-ext-diff', '--no-textconv', path(0), path(to)], undefined, { bare: true, accept: 1 });
        // Si falta uno de los dos textos, Git tampoco da nada: tomarlo por «sin cambios» perdería los de ese lado.
        if (!output.length && joined(lines[0]) !== joined(lines[to])) throw new LiveCopiesError('git-failed', 'Git no pudo fusionar el trabajo.');
        return [...output.toString('latin1').matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(found => {
          const [from, removed, at, added] = [Number(found[1]), Number(found[2] ?? 1), Number(found[3]), Number(found[4] ?? 1)] as const;
          // Un tramo vacío se cuenta desde la línea anterior.
          const start = removed ? from - 1 : from;
          return { from: start, to: start + removed, lines: added ? lines[to].slice(at - 1, at - 1 + added) : [] };
        });
      };
      const woven = weaveLines(lines[0], await changes(1), await changes(2), both);
      if (!woven) return null;
      const text = joined(woven), end = closed[1] === closed[0] ? closed[2] : closed[1];
      const whole = Buffer.from(end ? text : text.slice(0, -1), 'latin1');
      const style = [mine, other, first].find(kind => kind === 'crlf' || kind === 'lf');
      const id = (await this.git(['hash-object', '-w', '--stdin'], undefined, { input: !exact && style === 'crlf' ? withEndings(whole, 'crlf') : whole })).toString().trim();
      return isObject(id) ? id : null;
    } finally { await rm(folder, { recursive: true, force: true }); }
  }

  /** `null` quita el archivo. */
  private async replace(tree: string, files: Map<string, string | null>): Promise<string> {
    const scope = { tree: this.repository, index: join(this.storeRoot, 'indices', 'fusion.index') };
    const env = { GIT_INDEX_FILE: scope.index };
    try {
      await this.git(['read-tree', tree], undefined, { env });
      await this.git(['update-index', '-z', '--index-info'], undefined, {
        env, input: [...files].map(([path, id]) => `${id ? '100644 ' + id : '0 ' + '0'.repeat(40)}\t${path}\0`).join(''),
      });
      return (await this.git(['write-tree'], undefined, { env })).toString().trim();
    } finally { await rm(scope.index, { force: true }); }
  }

  /** Lo que cambia entre dos estados: los contenidos de cada archivo y sus líneas. */
  private async difference(from: string, to: string, scope?: Scope): Promise<Difference> {
    const [a, b] = [from, to].map(id => this.trees.get(id) ?? id) as [string, string];
    if (a === b) return { rows: [], files: [] };
    return this.differences.get(a + b, async () => {
      const words = decodePaths(await this.git(['diff-tree', '-r', '-z', '--no-renames', '--raw', '--numstat', a, b], scope));
      const rows = new Map<string, Row>();
      let at = 0;
      for (; words[at]?.startsWith(':'); at += 2) {
        const [, , before, after] = words[at]!.split(' '), path = words[at + 1]!;
        rows.set(path, { path, ...(/[^0]/.test(before!) && { before }), ...(/[^0]/.test(after!) && { after }) });
      }
      const files = words.slice(at).map(line => {
        const [added, removed, ...rest] = line.split('\t');
        const path = rest.join('\t'), row = rows.get(path);
        return {
          path, status: !row?.before ? 'added' as const : !row.after ? 'deleted' as const : 'modified' as const,
          added: Number(added) || 0, removed: Number(removed) || 0, ...(added === '-' && { binary: true }),
        };
      });
      return { rows: [...rows.values()], files };
    });
  }

  private async compare(from: string, to: string, scope?: Scope): Promise<LiveFileChange[]> { return [...(await this.difference(from, to, scope)).files]; }

  /**
   * Dónde está un objeto. Este Git no empaqueta lo que guarda: cada uno es un archivo comprimido que se llama como su contenido.
   * Si no se encuentra así, las dos funciones que siguen no dicen nada y se le pide a Git.
   */
  private looseFile(id: string): string { return join(this.repository, 'objects', id.slice(0, 2), id.slice(2)); }

  private async looseSize(id: string): Promise<number | undefined> {
    try {
      const file = await open(this.looseFile(id));
      // La cabecera cabe de sobra en el primer medio kibibyte.
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(512), 0, 512, 0);
        const start = await unzip(buffer.subarray(0, bytesRead), { finishFlush: constants.Z_SYNC_FLUSH });
        const size = /^blob (\d+)\0/.exec(start.subarray(0, 32).toString('latin1'))?.[1];
        return size === undefined ? undefined : Number(size);
      } finally { await file.close(); }
    } catch { return undefined; }
  }

  private async looseBytes(id: string): Promise<Buffer | undefined> {
    try {
      const raw = await unzip(await readFile(this.looseFile(id)), { maxOutputLength: this.limits.fileBytes + 32 });
      return raw.subarray(raw.indexOf(0) + 1);
    } catch { return undefined; }
  }

  /** Reparte los contenidos en tandas para no cargar en memoria una unión grande. */
  private async groups<T extends { after?: string }>(rows: T[]): Promise<T[][]> {
    const sizes = new Map<string, number>(), asked: string[] = [];
    await pool([...new Set(rows.flatMap(row => row.after ?? []))], 16, async id => {
      const size = await this.looseSize(id);
      if (size === undefined) asked.push(id);
      else sizes.set(id, size);
    });
    if (asked.length) {
      const listed = (await this.git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], undefined, { input: asked.join('\n') + '\n' })).toString();
      for (const line of listed.trim().split('\n')) { const [id, size] = line.split(' '); sizes.set(id!, Number(size)); }
    }
    const groups: T[][] = [];
    let weight = Infinity;
    for (const row of rows) {
      const size = row.after ? sizes.get(row.after) ?? 0 : 0;
      if (weight + size > chunkBytes) { groups.push([]); weight = 0; }
      groups.at(-1)!.push(row);
      weight += size;
    }
    return groups;
  }

  private async blobs(ids: readonly string[]): Promise<Map<string, Buffer>> {
    const contents = new Map<string, Buffer>(), asked: string[] = [];
    await pool([...new Set(ids)], 8, async id => {
      const bytes = await this.looseBytes(id);
      if (bytes) contents.set(id, bytes);
      else asked.push(id);
    });
    if (!asked.length) return contents;
    const bytes = await this.git(['cat-file', '--batch'], undefined, { input: asked.join('\n') + '\n' });
    let at = 0;
    for (const id of asked) {
      const end = bytes.indexOf(10, at);
      const [name, type, size] = bytes.subarray(at, end).toString().split(' ');
      if (end < 0 || name !== id || type !== 'blob') throw new LiveCopiesError('damaged', 'Falta contenido en las copias de esta conversación.');
      contents.set(id, bytes.subarray(end + 1, end + 1 + Number(size)));
      at = end + 2 + Number(size);
    }
    return contents;
  }

  /** Ruta de un archivo en la carpeta de la persona. Nunca sale de ella ni toca archivos sensibles. */
  private target(path: string): string {
    const parts = path.split('/');
    if (!path || parts.some(part => !part || part === '.' || part === '..' || /[\\:\0]/.test(part)) || isPrivateLivePath(path)) {
      throw new LiveCopiesError('git-failed', 'Una ruta del trabajo queda fuera de lo que ARCONTE puede escribir.');
    }
    return resolve(this.projectRoot, ...parts);
  }

  /** Identidad del contenido actual, `carpeta`, `otro` si no es un archivo normal, o `undefined` si no existe. */
  private async currentId(path: string): Promise<string | undefined> {
    const target = this.target(path);
    try {
      // Si una carpeta de la ruta es hoy un archivo, este todavía no existe.
      const item = await lstat(target);
      if (!item.isFile()) return item.isDirectory() ? 'carpeta' : 'otro';
      assertNoSymlinkSegments(target);
      return blobIdOf(await readFile(target));
    } catch (error) {
      if (missing(error)) return undefined;
      if ((error as NodeJS.ErrnoException).code === 'ERR_UNSAFE_FILE') return 'otro';
      throw this.busy(path, error);
    }
  }

  private busy(path: string, cause: unknown) {
    return new LiveCopiesError('file-busy', `No se pudo escribir «${path}». Puede estar abierto en otro programa o ser de solo lectura.`, { cause });
  }

  private async put(path: string, content: Uint8Array | undefined) {
    const target = this.target(path);
    try {
      if (content) {
        ensurePlainDirectory(dirname(target));
        writeBytesAtomic(target, content);
        return;
      }
      await unlink(target).catch(error => { if (!missing(error)) throw error; });
      for (let folder = dirname(target); folder.length > this.projectRoot.length; folder = dirname(folder)) {
        try { await rmdir(folder); } catch { break; }
      }
    } catch (error) { throw this.busy(path, error); }
  }

  /** Escribe la diferencia entre dos estados en la carpeta de la persona, o la deja como estaba. */
  private async writeFolder(joined: LiveJoin) {
    const rows = inOrder((await this.difference(joined.parent, joined.commit)).rows), recased = this.recasedRows(rows);
    const known = await this.besideIn(joined.parent, joined.commit);
    const check = async (group: readonly Row[]) => {
      for (const main of await this.writtenBeside(group, recased, known)) {
        if (databases.test(main)) throw new DatabaseMoved(main);
        // Por su nombre no se sabía que es una base de datos, y volver a prepararlo daría lo mismo.
        throw new LiveCopiesError('file-hidden', `No se cambió nada: junto a «${main}» hay datos que su programa aún no ha guardado en él. Ábrelo y ciérralo con ese programa, y vuelve a intentarlo.`);
      }
    };
    for (const { path, before } of rows) {
      this.target(path);
      const name = await realName(this.projectRoot, path);
      if (name && keyOf(name.real) !== keyOf(name.asked)) {
        throw new LiveCopiesError('file-hidden', `No se cambió nada: en tu carpeta, «${path}» lleva a «${name.real}».`);
      }
      const current = await this.currentId(path);
      // Una carpeta en el lugar de un archivo nuevo puede quedar vacía al retirar lo que contiene.
      if (current !== (before ?? recased.get(path)) && (before || current !== 'carpeta')) throw new FolderMoved(path);
    }
    await check(rows);
    this.stored.applying = { from: joined.parent, to: joined.commit, join: joined };
    this.save();
    const done: Row[] = [];
    try {
      for (const group of await this.groups(rows)) {
        const contents = await this.blobs(group.flatMap(row => row.after ?? []));
        // Escribir una unión grande tarda, y entretanto un programa pudo abrir una de sus bases de datos.
        await check(group);
        for (const row of group) {
          const current = await this.currentId(row.path);
          if (current === 'carpeta') throw this.busy(row.path, undefined);
          if (current !== row.before) throw new FolderMoved(row.path);
          await this.put(row.path, row.after ? contents.get(row.after) : undefined);
          done.push(row);
          if (recased.has(row.path)) await matchCase(this.projectRoot, row.path);
        }
      }
    } catch (error) {
      await this.putBack(done, known);
      throw error;
    }
    this.finish(joined);
  }

  /** Lo que hay al lado de las bases de datos en esos estados, por su nombre para Windows. */
  private async besideIn(...commits: string[]): Promise<Map<string, Set<string>>> {
    const known = new Map<string, Set<string>>();
    for (const commit of commits) for (const [path, id] of await this.filesIn(await this.treeOf(commit))) {
      if (besides.test(path)) known.set(keyOf(path), (known.get(keyOf(path)) ?? new Set()).add(id));
    }
    return known;
  }

  /**
   * Los archivos de `rows` que en la carpeta tienen al lado datos de SQLite o DuckDB que nadie había visto: un programa ha escrito
   * después. Con otro contenido junto a ellos, la base de datos se estropearía. Aquí vale cualquier nombre de archivo.
   */
  private async writtenBeside(rows: readonly Row[], recased: ReadonlyMap<string, string>, known: ReadonlyMap<string, ReadonlySet<string>>): Promise<Set<string>> {
    const found = new Set<string>();
    // Con otras mayúsculas sigue siendo la misma, y lo de al lado, suyo.
    const same = new Set(rows.filter(({ path, after }) => after && after === recased.get(path)).map(({ path }) => keyOf(path)));
    await pool([...new Set(rows.map(({ path }) => databaseOf(path)))].filter(main => !same.has(keyOf(main))), 16, async main => {
      for (const place of sideData.map(end => main + end)) {
        if (!await hasData(join(this.projectRoot, place))) continue;
        const id = await this.currentId(place);
        if (id && !known.get(keyOf(place))?.has(id)) found.add(main);
      }
    });
    return found;
  }

  /**
   * Deja la carpeta como estaba antes de una unión a medias. Lo que la persona cambió después no se toca. Si otro programa no
   * deja devolver algo, lo termina la siguiente operación antes de empezar: si no, pasaría por trabajo de la persona.
   */
  private async putBack(done: readonly Row[], known: ReadonlyMap<string, ReadonlySet<string>>) {
    this.halfway = [done, known];
    let failure: unknown;
    for (const row of [...done].reverse()) {
      try {
        if (await this.currentId(row.path) !== row.after) continue;
        // Alguien escribió ya en la nueva: con la de antes debajo, se estropearía.
        if (row.after && (await this.writtenBeside([row], new Map(), known)).size) continue;
        const [content] = row.before ? (await this.blobs([row.before])).values() : [];
        await this.put(row.path, content);
      } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
    this.halfway = undefined;
    delete this.stored.applying;
    this.save();
  }

  /** Archivos nuevos que son uno retirado con otras mayúsculas, y lo que ese contenía. */
  private recasedRows(rows: Row[]): Map<string, string> {
    const retired = new Map(rows.filter(row => !row.after).map(row => [keyOf(row.path), row.before!]));
    return new Map(rows.flatMap(({ path, before }) => { const old = before ? undefined : retired.get(keyOf(path)); return old ? [[path, old]] : []; }));
  }

  /** Da por hecho un cambio que ya está en la carpeta. */
  private finish(joined: LiveJoin) {
    const { joins } = this.stored;
    delete this.stored.applying;
    this.stored.trunk = joined.commit;
    // Git conserva la lista entera; aquí basta con el principio.
    if (!joins.some(join => join.id === joined.id)) joins.push({ ...joined, files: joined.files.slice(0, 200) });
    // Quitar una retirada vuelve a dejar vigente lo que esa retirada quitó, y ponerla otra vez lo quita de nuevo.
    const mark = (id: string, by?: string) => {
      const join = joins.find(item => item.id === id);
      if (!join) return;
      if (by) join.undoneBy = by; else delete join.undoneBy;
      for (const inner of join.covers ?? []) mark(inner, by ? undefined : join.id);
    };
    for (const id of joined.covers ?? []) {
      mark(id, joined.id);
    }
    if (joins.length > maxJoins) joins.splice(0, joins.length - maxJoins);
    this.save();
  }

  /**
   * Si ARCONTE se cerró a mitad de una unión, la termina. Si entretanto la persona cambió alguno de esos archivos, la
   * deshace: el trabajo sigue en la copia y se une otra vez contando con lo suyo.
   */
  private async recover() {
    const pending = this.stored.applying;
    if (!pending) return;
    const rows = inOrder((await this.difference(pending.from, pending.to)).rows), recased = this.recasedRows(rows);
    const written = new Set(rows.map(row => this.target(row.path)));
    for (const folder of new Set([...written].map(dirname))) {
      for (const name of await readdir(folder).catch(() => [])) {
        const [, file] = leftover.exec(name) ?? [];
        if (file && written.has(join(folder, file))) await rm(join(folder, name), { force: true });
      }
    }
    const added = new Map(rows.flatMap(({ path, after }) => after ? [[keyOf(path), after]] : []));
    const known = await this.besideIn(pending.from, pending.to), used = await this.writtenBeside(rows, recased, known);
    let theirs = false;
    for (const { path, before, after } of rows) {
      const current = await this.currentId(path);
      // Con la base de datos aún sin escribir, lo que hay al lado es de la de antes. Si ya estaba, es de la nueva.
      if (used.has(databaseOf(path)) && current === before && before !== after) theirs = true;
      // Un archivo que pasa a ser carpeta, o que solo cambia de mayúsculas, comparte sitio con el que lo sustituye.
      const between = current === 'carpeta' ? !before || !after : current === (before ? added.get(keyOf(path)) : recased.get(path));
      if (current !== before && current !== after && !between) theirs = true;
    }
    if (!theirs) for (const group of await this.groups(rows)) {
      const contents = await this.blobs(group.flatMap(row => row.after ?? []));
      for (const row of group) {
        const current = await this.currentId(row.path);
        if (current === row.before) {
          await this.put(row.path, row.after ? contents.get(row.after) : undefined);
          if (recased.has(row.path)) await matchCase(this.projectRoot, row.path);
        } else if (row.after && current !== row.after) theirs = true;
      }
    }
    if (theirs) { await this.putBack(rows, known); return; }
    const copy = this.stored.copies[pending.join.author];
    if (copy?.base === pending.from) { copy.base = pending.to; delete copy.kept; }
    this.finish(pending.join);
  }
}

/**
 * Borra una carpeta sin seguir accesos: los enlaces de dependencias se retiran, nunca su destino. Un antivirus suelta enseguida lo
 * que mira, así que se insiste un poco. `rm` lo hace en cada carpeta por la que pasa, y las esperas se multiplican hasta durar
 * minutos; además, si algo falla, lo dice con lo demás todavía borrándose.
 */
export function removeTree(path: string): Promise<void> {
  // Los nombres van como bytes: uno cortado a mitad de un emoji cambia al leerlo como texto y ya no se encuentra.
  const erase = async (at: Buffer): Promise<void> => {
    for (let tried = 1; ; tried++) {
      try {
        // Node no sabe mirar un socket, pero sí quitarlo.
        const folder = await lstat(at).then(item => item.isDirectory(), error => { if (missing(error)) throw error; return false; });
        return await (folder ? rmdir(at) : unlink(at));
      } catch (error) {
        if (missing(error)) return;
        if (tried > 5) throw error;
        const full = ['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code!);
        // Si vuelve a tener algo, un programa sigue escribiendo en ella: se le espera.
        if (!full || tried > 2) await later(tried * 100);
        if (!full) continue;
        const failed: unknown[] = [];
        await pool(await readdir(at, { encoding: 'buffer' }).catch(() => []), 8, name => erase(Buffer.concat([at, Buffer.from(sep), name])).catch(error => { failed.push(error); }));
        if (failed.length) throw failed[0];
      }
    }
  };
  return erase(Buffer.from(toNamespacedPath(path)));
}
