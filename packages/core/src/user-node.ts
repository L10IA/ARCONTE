import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { executablePathDirectories, validateNativeExecutable } from './security-primitives.ts';

export const NODE_NOT_FOUND = 'No se encontró Node.js en este equipo.';

/**
 * Node.js con el que ARCONTE ejecuta JavaScript en otro proceso, o `null` si no está instalado.
 * ARCONTE no puede hacer de Node: dentro de Electron `process.execPath` es ARCONTE.exe y su modo Node
 * va apagado en el paquete (ADR 0014).
 */
export function findUserNode(options: { electron?: boolean; pathEnv?: string } = {}): string | null {
  if (!(options.electron ?? process.versions.electron !== undefined)) return process.execPath;
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const directory of executablePathDirectories(options.pathEnv ?? process.env.PATH ?? '')) {
    try {
      // Los gestores de versiones publican Node con un enlace: se valida y se ejecuta el archivo real.
      const found = validateNativeExecutable(realpathSync.native(join(directory, name)), name);
      if (found) return found;
    } catch { /* No está en esta carpeta. */ }
  }
  return null;
}
