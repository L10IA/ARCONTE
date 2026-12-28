import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  assertCanonicalProjectPath,
  assertLocalPath,
  assertNoSymlinkSegments,
  isSensitiveProjectPath,
  isUncOrDevicePath,
} from './security-primitives.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';

export interface SafeForgePathOptions {
  mustExist: boolean;
  projectRoot?: string;
  allowedExtensions: string[];
}

export function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath));
}

export function normalizeComparisonPath(targetPath: string): string {
  const resolved = resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const PROTECTED_UNSCOPED_SEGMENTS = [
  '\\.ssh\\',
  '\\.aws\\',
  '\\.gnupg\\',
  '\\.codex\\',
  '\\.claude\\',
  '\\.gemini\\',
  '\\appdata\\local\\arconte\\',
  '\\windows\\system32\\',
];

const PROTECTED_UNSCOPED_MESSAGE = 'Acceso bloqueado a directorios protegidos o de credenciales fuera de un proyecto.';

function matchesProtectedSegment(candidate: string): boolean {
  const normalized = (process.platform === 'win32' ? candidate.toLowerCase() : candidate).replace(/\//g, '\\') + '\\';
  return PROTECTED_UNSCOPED_SEGMENTS.some(blocked => normalized.includes(blocked));
}

/**
 * Forma larga de la ruta: el ancestro existente más profundo pasa por `realpathSync.native`,
 * que en Windows expande los nombres cortos 8.3 (por ejemplo `APPDATA~1`), y se le añade el
 * resto que todavía no existe. Si el ancestro no se puede abrir, la ruta no se acepta.
 */
function longFormOf(resolvedPath: string): string {
  let ancestor = resolvedPath;
  const missing: string[] = [];
  for (;;) {
    if (lstatSync(ancestor, { throwIfNoEntry: false })) break;
    const parent = dirname(ancestor);
    if (parent === ancestor) return resolvedPath;
    missing.unshift(ancestor.slice(parent.length).replace(/^[\\/]+/, ''));
    ancestor = parent;
  }
  let real: string;
  try {
    real = realpathSync.native(ancestor);
  } catch {
    throw new Error(PROTECTED_UNSCOPED_MESSAGE);
  }
  return missing.length > 0 ? resolve(real, ...missing) : real;
}

function assertNotProtectedUnscopedPath(resolvedPath: string): void {
  if (matchesProtectedSegment(resolvedPath) || matchesProtectedSegment(longFormOf(resolvedPath))) {
    throw new Error(PROTECTED_UNSCOPED_MESSAGE);
  }
}

/** Rutas de archivo que trae una petición de FORJA, para comprobarlas en Main antes del servicio. */
export function forgeRequestPaths(method: string, payload: Record<string, unknown>): unknown[] {
  const optional = (value: unknown): unknown[] =>
    value === undefined || value === null || (typeof value === 'string' && !value.trim()) ? [] : [value];
  switch (method) {
    case 'inspectPdf':
    case 'inspectImage':
      return [payload.path];
    case 'composePdf':
      return [...(Array.isArray(payload.inputPaths) ? payload.inputPaths : [payload.inputPaths]), payload.outputPath];
    case 'previewImage':
    case 'optimizeImage':
      return [payload.inputPath, ...optional(payload.outputPath)];
    default:
      return [];
  }
}

export function assertSafeForgePath(requestedPath: string, options: SafeForgePathOptions): string {
  const trimmed = requestedPath.trim();
  if (isUncOrDevicePath(trimmed)) {
    throw new Error('No se permiten rutas UNC ni espacios de dispositivo en FORJA.');
  }
  try { assertLocalPath(requestedPath); } catch {
    throw new Error('Ruta de archivo invalida para FORJA.');
  }

  let resolved: string;
  if (options.projectRoot) {
    const trimmedRoot = options.projectRoot.trim();
    try { assertLocalPath(options.projectRoot); } catch {
      throw new Error('Raiz de proyecto invalida para FORJA.');
    }
    if (!isAbsolute(trimmedRoot)) {
      throw new Error('Raiz de proyecto invalida para FORJA.');
    }
    const root = resolve(trimmedRoot);
    if (isUncOrDevicePath(root)) {
      throw new Error('No se permiten rutas UNC ni espacios de dispositivo en FORJA.');
    }
    assertNoSymlinkSegments(root, { allowMissingSuffix: true });
    if (lstatSync(root, { throwIfNoEntry: false })) assertPlainDirectory(root);
    const rawCandidate = isAbsolute(trimmed) ? trimmed : `${root}${sep}${trimmed}`;
    assertNoSymlinkSegments(rawCandidate, { allowMissingSuffix: true });
    resolved = resolve(rawCandidate);
    const within = relative(root, resolved);
    if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) {
      throw new Error('La ruta debe mantenerse dentro del proyecto seleccionado.');
    }
    if (isSensitiveProjectPath(within)) {
      throw new Error('Acceso bloqueado a archivos o carpetas reservadas del proyecto en FORJA.');
    }
    assertCanonicalProjectPath(root, resolved);
  } else {
    if (!isAbsolute(trimmed)) {
      throw new Error('Usa una ruta absoluta o selecciona un proyecto valido.');
    }
    assertNoSymlinkSegments(trimmed, { allowMissingSuffix: true });
    resolved = resolve(trimmed);
    if (isUncOrDevicePath(resolved)) {
      throw new Error('No se permiten rutas UNC ni espacios de dispositivo en FORJA.');
    }
    assertNotProtectedUnscopedPath(resolved);
  }

  assertNoSymlinkSegments(resolved, { allowMissingSuffix: true });
  const extension = extname(resolved).toLowerCase();
  if (!options.allowedExtensions.includes(extension)) {
    throw new Error(
      `Extension no permitida (${extension || 'sin extension'}). Permitidas: ${options.allowedExtensions.join(', ')}.`,
    );
  }

  if (options.mustExist) {
    const item = lstatSync(resolved, { throwIfNoEntry: false });
    if (!item) {
      throw new Error(`No existe el archivo solicitado: ${resolved}`);
    }
    if (!item.isFile() || item.isSymbolicLink()) {
      throw new Error('El archivo de entrada debe ser un archivo regular (sin symlinks).');
    }
  } else {
    const parent = dirname(resolved);
    if (lstatSync(parent, { throwIfNoEntry: false })) {
      assertPlainDirectory(parent);
    }
    const existing = lstatSync(resolved, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isFile() || existing.isSymbolicLink()) {
        throw new Error('El destino existe y no es un archivo regular seguro.');
      }
    }
  }

  return resolved;
}

export function assertDistinctOutputPath(inputPaths: string[], outputPath: string): void {
  const resolvedOut = normalizeComparisonPath(outputPath);
  assertNoSymlinkSegments(outputPath, { allowMissingSuffix: true });
  const realOut = lstatSync(outputPath, { throwIfNoEntry: false }) ? normalizeComparisonPath(realpathSync(outputPath)) : resolvedOut;
  for (const input of inputPaths) {
    const resolvedIn = normalizeComparisonPath(input);
    assertNoSymlinkSegments(input, { allowMissingSuffix: true });
    const realIn = lstatSync(input, { throwIfNoEntry: false }) ? normalizeComparisonPath(realpathSync(input)) : resolvedIn;
    if (resolvedIn === resolvedOut || realIn === realOut) {
      throw new Error('La ruta de salida no puede sobrescribir un archivo de entrada; elige un destino nuevo.');
    }
  }
}
