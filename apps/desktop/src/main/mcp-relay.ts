import { app } from 'electron';
import { join } from 'node:path';
import { validateNativeExecutable } from '../../../../packages/core/src/security-primitives.ts';

/** Ruta de `ArconteMcp.exe`, o `null` si esta instalación no lo trae (en desarrollo, `npm run build:mcp:win`). */
export function resolveMcpRelay(): string | null {
  return validateNativeExecutable(app.isPackaged
    ? join(process.resourcesPath, 'arconte-mcp', 'ArconteMcp.exe')
    : join(app.getAppPath(), 'packages', 'arconte-mcp', 'bin', 'ArconteMcp.exe'), 'ArconteMcp.exe');
}
