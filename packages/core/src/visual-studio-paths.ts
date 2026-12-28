import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readdirSync, unlinkSync, writeSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  visualImageExtensions,
  VisualStudioError,
  type ScanProjectImagesResult,
} from '../../contracts/src/visual-studio.ts';
import { assertPlainDirectory, readAcpWorkspaceSources } from '../../storage/src/acp-workspace-store.ts';
import {
  assertCanonicalProjectPath,
  assertLocalPath,
  assertNoSymlinkSegments,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
} from './security-primitives.ts';
import type { WorkflowProjectInfo } from './workflow-studio-service.ts';

export const IMAGE_EXT_SET = new Set<string>(visualImageExtensions);
export const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  '.next',
  'coverage',
  '.turbo',
  '.cache',
]);
export const CREATE_ONLY_EXISTS =
  'Ya existe un archivo en esa ruta del proyecto; elige otro nombre para la imagen nueva.';
export const FORBIDDEN_PATH_CHARS_PATTERN = /[:*?"<>|]/;
export const WINDOWS_RESERVED_NAME_PATTERN =
  /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/i;

/** Segmentos que un agente no puede elegir: ocultos (.git, .github, .env…), alias 8.3 (GIT~1) o recortables por Windows. */
export function unsafeAgentSegment(segment: string): boolean {
  return !segment || segment !== segment.trim() || /[. ]$/.test(segment) || segment.startsWith('.') || /~\d/.test(segment);
}

/** Política de nombres sin acceso al disco; también permite podar el recorrido por segmento. */
export function assertSafeProjectSegment(
  segment: string,
  options: { createOnly?: boolean } = {},
): void {
  if (!segment || segment === '.' || segment === '..' || segment !== segment.trim()) {
    throw new VisualStudioError('unsafe-source', 'La ruta de destino contiene segmentos inválidos.');
  }
  if (FORBIDDEN_PATH_CHARS_PATTERN.test(segment)) {
    throw new VisualStudioError('unsafe-source', 'La ruta de destino contiene caracteres no permitidos.');
  }
  if (/[. ]$/.test(segment)) {
    throw new VisualStudioError('unsafe-source', 'Los segmentos de la ruta no pueden terminar en punto ni espacio.');
  }
  const dot = segment.lastIndexOf('.');
  if (dot > 0 && /[. ]$/.test(segment.slice(0, dot))) {
    throw new VisualStudioError('unsafe-source', 'El nombre del archivo no puede terminar en punto ni espacio.');
  }
  if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
    throw new VisualStudioError('unsafe-source', `Nombre de ruta reservado en Windows no permitido: ${segment}.`);
  }
  if (options.createOnly && unsafeAgentSegment(segment)) {
    throw new VisualStudioError(
      'unsafe-source',
      'Un agente no puede guardar imágenes en carpetas ocultas o reservadas del proyecto.',
    );
  }
}

export function assertSafeProjectRelativePath(
  projectRoot: string,
  relPath: string,
  absPath: string,
  options: { createOnly?: boolean } = {},
): void {
  if (!isPathWithinRoot(projectRoot, absPath)) {
    throw new VisualStudioError('unsafe-source', `La ruta "${relPath}" escapa de la carpeta del proyecto.`);
  }
  const normalizedRel = relPath.replaceAll('\\', '/');
  for (const segment of normalizedRel.split('/')) {
    assertSafeProjectSegment(segment, options);
  }
  if (isSensitiveProjectPath(normalizedRel)) {
    throw new VisualStudioError(
      'unsafe-source',
      'No se permite acceder a rutas sensibles o reservadas del proyecto.',
    );
  }
  try {
    assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
    assertCanonicalProjectPath(projectRoot, absPath);
  } catch (error) {
    if (error instanceof VisualStudioError) throw error;
    throw new VisualStudioError(
      'unsafe-source',
      error instanceof Error ? error.message : 'La ruta de destino no es segura.',
    );
  }
}

/** Crea el archivo sin reemplazar nada: falla si ya existe (también si es un enlace). */
export function writeBytesExclusive(path: string, data: Buffer): void {
  let fd: number;
  try {
    fd = openSync(path, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
      throw new VisualStudioError('invalid-input', CREATE_ONLY_EXISTS);
    }
    throw error;
  }
  let complete = false;
  try {
    let offset = 0;
    while (offset < data.length) offset += writeSync(fd, data, offset, data.length - offset, offset);
    fsyncSync(fd);
    complete = true;
  } finally {
    closeSync(fd);
    if (!complete) {
      try {
        unlinkSync(path);
      } catch {
        /* El archivo parcial era nuestro; si no se puede borrar, se informa el error original. */
      }
    }
  }
}

export function toPosixRelative(projectRoot: string, absPath: string): string {
  return relative(projectRoot, absPath).split(sep).join('/');
}

export function normalizeLookupKey(relPath: string): string {
  const posix = relPath.replaceAll('\\', '/').replace(/^\.\//, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

export function requireNonEmptyText(value: unknown, maxChars: number, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new VisualStudioError('invalid-input', `El campo ${fieldName} es obligatorio.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxChars) {
    throw new VisualStudioError(
      'invalid-input',
      `El campo ${fieldName} debe tener entre 1 y ${maxChars} caracteres.`,
    );
  }
  return trimmed;
}

export async function resolveAuthorizedProjectRoot(params: {
  dataRoot: string;
  getProjects?: () => readonly WorkflowProjectInfo[] | Promise<readonly WorkflowProjectInfo[]>;
  projectIdInput: unknown;
  rawInput?: unknown;
}): Promise<{ projectId: string; projectRoot: string }> {
  if (params.rawInput && typeof params.rawInput === 'object' && 'projectRoot' in params.rawInput) {
    throw new VisualStudioError(
      'unsafe-source',
      'No se admite projectRoot en la entrada; especifica únicamente un projectId autorizado.',
    );
  }
  const projectId = requireNonEmptyText(params.projectIdInput, 200, 'projectId');
  let rawRoot: string | null = null;
  if (params.getProjects) {
    const custom = await Promise.resolve(params.getProjects());
    const fromCustom = custom.find(p => p.id === projectId && p.root);
    if (fromCustom?.root) {
      rawRoot = fromCustom.root;
    }
  } else {
    try {
      const acp = readAcpWorkspaceSources(params.dataRoot).projects.find(p => p.id === projectId);
      if (acp?.root) rawRoot = acp.root;
    } catch {
      /* Ignore unreadable ACP workspace when store does not exist. */
    }
  }

  if (!isLocalAbsolutePath(rawRoot)) {
    throw new VisualStudioError(
      'project-not-found',
      `El proyecto "${projectId}" no existe o no tiene una carpeta local autorizada.`,
    );
  }
  const projectRoot = resolve(rawRoot);
  try {
    assertNoSymlinkSegments(projectRoot, { allowMissingSuffix: true });
  } catch {
    throw new VisualStudioError('unsafe-source', 'La carpeta del proyecto contiene enlaces simbólicos o no es accesible.');
  }
  if (!existsSync(projectRoot)) {
    throw new VisualStudioError('not-found', `La carpeta del proyecto no existe: ${projectRoot}`);
  }
  try {
    assertPlainDirectory(projectRoot);
  } catch (error) {
    throw new VisualStudioError(
      'unsafe-source',
      error instanceof Error ? error.message : 'La carpeta del proyecto no es un directorio seguro.',
    );
  }
  return { projectId, projectRoot };
}

export function resolveSafeProjectFile(
  projectRoot: string,
  rawRelativePath: unknown,
  allowedExtensions: Set<string> | null,
): { absPath: string; relPath: string } {
  if (typeof rawRelativePath !== 'string') {
    throw new VisualStudioError('invalid-input', 'La ruta relativa del archivo es obligatoria.');
  }
  const trimmed = rawRelativePath.trim();
  try {
    assertLocalPath(rawRelativePath);
    if (isAbsolute(trimmed)) throw new Error();
  } catch {
    throw new VisualStudioError('unsafe-source', 'La ruta del archivo debe ser relativa al proyecto.');
  }
  const candidate = resolve(projectRoot, trimmed);
  assertSafeProjectRelativePath(projectRoot, trimmed, candidate);
  let stat;
  try {
    stat = lstatSync(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new VisualStudioError('not-found', `No existe el archivo en el proyecto: ${trimmed}`);
    }
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new VisualStudioError('unsafe-source', `El archivo debe ser regular sin enlaces simbólicos: ${trimmed}`);
  }

  if (allowedExtensions) {
    const ext = extname(candidate).toLowerCase();
    if (!allowedExtensions.has(ext)) {
      throw new VisualStudioError(
        'unsupported-format',
        `Extensión no admitida (${ext || 'sin extensión'}) para "${trimmed}".`,
      );
    }
  }

  return { absPath: candidate, relPath: toPosixRelative(projectRoot, candidate) };
}

export function walkProjectFiles(
  projectRoot: string,
  allowedExtensions: Set<string>,
  maxFiles: number,
): { files: string[]; truncated: boolean; skippedFiles: ScanProjectImagesResult['skippedFiles'] } {
  const found: string[] = [];
  const skippedFiles: ScanProjectImagesResult['skippedFiles'] = [];
  let truncated = false;
  const walk = (dirPath: string): void => {
    if (truncated) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) break;
      const { name } = entry;
      if (IGNORED_SCAN_DIRS.has(name) || isSensitiveProjectPath(name)) continue;
      const ext = extname(name).toLowerCase();
      // Directory metadata may only discard files. Every entry we might
      // traverse or read still gets an independent link and path check.
      if (entry.isFile() && !allowedExtensions.has(ext)) continue;
      const abs = join(dirPath, name);
      let stat;
      try {
        stat = lstatSync(abs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      try {
        assertSafeProjectSegment(name);
      } catch {
        if (stat.isFile() && allowedExtensions.has(ext)) {
          skippedFiles.push({
            relativePath: toPosixRelative(projectRoot, abs),
            reason: 'Nombre de archivo no permitido por la política de rutas del proyecto.',
          });
        }
        continue;
      }
      if (stat.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!stat.isFile()) continue;
      if (allowedExtensions.has(ext)) {
        // readdir devuelve nombres reales y lstat descarta enlaces. Conservamos además la
        // guarda canónica completa para los archivos que el escaneo o la auditoría leerán.
        try {
          assertSafeProjectRelativePath(projectRoot, toPosixRelative(projectRoot, abs), abs);
        } catch {
          continue;
        }
        if (found.length >= maxFiles) {
          truncated = true;
          return;
        }
        found.push(abs);
      }
    }
  };
  walk(projectRoot);
  return { files: found, truncated, skippedFiles };
}
