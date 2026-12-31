import { lstatSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';

/** Carpetas donde los clientes guardan su propio estado y las copias de trabajo de sus agentes. */
const AGENT_FOLDERS = new Set(['.claude', '.codex', '.gemini']);
/** Carpetas que Windows reserva en la raíz de cada disco. */
const DRIVE_FOLDERS = new Set(['$recycle.bin', 'system volume information']);

const PERSONAL_FOLDERS = new Set(['documents', 'documentos', 'desktop', 'escritorio', 'downloads', 'descargas', 'pictures', 'imágenes', 'videos', 'vídeos', 'music', 'música', 'onedrive', 'appdata']);

/** Carpetas temporales y de Windows de este equipo. */
export function systemFolders(): string[] {
  const { TEMP, TMP, LOCALAPPDATA, SystemRoot, ProgramFiles, ProgramW6432, ProgramData, 'ProgramFiles(x86)': programFilesX86 } = process.env;
  return [tmpdir(), TEMP, TMP, LOCALAPPDATA && join(LOCALAPPDATA, 'Temp'), SystemRoot, ProgramFiles, programFilesX86, ProgramW6432, ProgramData]
    .filter(isLocalAbsolutePath);
}

function canonical(path: string): string {
  let target = resolve(path);
  try { target = realpathSync.native(target); } catch { /* Una carpeta ausente se compara por su ruta. */ }
  return process.platform === 'win32' ? target.toLowerCase() : target;
}

function contains(parent: string, child: string): boolean {
  const rest = relative(parent, child);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

/**
 * Git guarda en las copias de trabajo un archivo `.git` que apunta a «worktrees» del repositorio original. No
 * registra quién creó la copia, así que se omiten todas: el repositorio original sí se propone.
 */
function isLinkedWorktree(path: string): boolean {
  for (let current = path; ; current = dirname(current)) {
    const marker = join(current, '.git');
    try {
      const item = lstatSync(marker, { throwIfNoEntry: false });
      if (item?.isFile()) return /^gitdir: .*[\\/]worktrees[\\/][^\\/\r\n]+\s*$/.test(readBoundedFileByFd(marker, 4096).toString('utf8'));
      if (item) return false;
    } catch { return false; }
    if (dirname(current) === current) return false;
  }
}

/**
 * El repositorio al que pertenece una carpeta, o la carpeta misma. Quien abre un cliente en `proyecto/src` trabaja en
 * `proyecto`: proponer cada subcarpeta llena la lista de entradas que no son proyectos.
 */
export function projectFolderOf(path: string): string {
  for (let current = resolve(path); ; current = dirname(current)) {
    if (lstatSync(join(current, '.git'), { throwIfNoEntry: false })?.isDirectory()) return isPersonalFolder(current) ? resolve(path) : current;
    if (dirname(current) === current) return resolve(path);
  }
}

/** La carpeta personal, lo que la contiene y las que Windows crea dentro para guardar de todo: no son un proyecto. */
export function isPersonalFolder(path: string, home = homedir()): boolean {
  const target = canonical(path), own = canonical(home);
  return contains(target, own) || dirname(target) === own && PERSONAL_FOLDERS.has(basename(target)) ||
    dirname(dirname(target)) === own && basename(dirname(target)).startsWith('onedrive') && PERSONAL_FOLDERS.has(basename(target));
}

/**
 * Decide si la migración puede registrar por su cuenta una carpeta citada en un historial. Las temporales, las de
 * Windows y las copias de trabajo se omiten; la persona las puede elegir a mano.
 */
export function isAutomaticProjectFolder(path: string, excluded: readonly string[] = systemFolders()): boolean {
  const target = canonical(path);
  const segments = target.split(sep);
  return !segments.some(segment => AGENT_FOLDERS.has(segment)) && !DRIVE_FOLDERS.has(segments[1] ?? '') &&
    !excluded.some(folder => contains(canonical(folder), target)) && !isLinkedWorktree(target);
}
