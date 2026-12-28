import { constants, copyFileSync, linkSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashBoundedFileByFd,
  writeBytesAtomic,
} from '../../../../../packages/core/src/security-primitives.ts';

/**
 * Publica el temporal sin sustituir un archivo existente: el destino se nombra
 * por contenido, así que un nombre ocupado solo es válido si guarda lo mismo.
 */
export function publishWithoutReplacing(temporary: Parameters<typeof linkSync>[0], target: Parameters<typeof linkSync>[1]): void {
  try {
    linkSync(temporary, target);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw cause;
    // Algunos volúmenes locales no admiten enlaces duros. La copia también es exclusiva.
    copyFileSync(temporary, target, constants.COPYFILE_EXCL);
  }
  unlinkSync(temporary);
}

function resolveInsideProject(projectRoot: string, relativePath: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(relativePath) || relativePath.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('Ruta de recurso no admitida.');
  }
  return resolve(projectRoot, relativePath);
}

/**
 * Comprueba, antes de una llamada de pago o de una descarga, que la carpeta de
 * destino existe dentro del proyecto y no pasa por enlaces. Así un proyecto sin
 * permisos de escritura falla antes de gastar, no después.
 */
export function prepareProjectAssetDirectory(projectRoot: string, relativeDirectory: string): void {
  const directory = resolveInsideProject(projectRoot, relativeDirectory);
  assertNoSymlinkSegments(projectRoot);
  ensurePlainDirectory(directory);
}

/**
 * Guarda bytes ya verificados dentro de la carpeta del proyecto, con nombre por
 * contenido. Repetir la misma descarga reutiliza la copia existente; un nombre
 * ocupado por otro contenido se rechaza en vez de sobrescribirse.
 */
export function saveProjectAssetByContent(
  projectRoot: string,
  relativePath: string,
  content: Uint8Array,
  sha256: string,
): void {
  const destination = resolveInsideProject(projectRoot, relativePath);
  assertNoSymlinkSegments(projectRoot);
  ensurePlainDirectory(dirname(destination));
  try {
    writeBytesAtomic(destination, content, { replaceFile: publishWithoutReplacing });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    if (hashBoundedFileByFd(destination, Math.max(1, content.byteLength), { projectRoot }).sha256 !== sha256) throw cause;
  }
}
