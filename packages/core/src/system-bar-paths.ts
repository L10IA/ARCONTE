import {
  assertNoSymlinkSegments,
  buildCleanChildEnv,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  writeBytesAtomic,
} from './security-primitives.ts';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isLanguageCode, type LanguageCode } from '../../contracts/src/language.ts';
import type { SystemBarTheme, SystemBarThemeSyncPayload } from '../../contracts/src/system-bar.ts';

export interface ResolveSystemBarExecutableOptions {
  packaged: boolean;
  resourcesPath?: string;
  repoRoot?: string;
}

export interface BuildSystemBarLaunchEnvOptions {
  baseEnv?: NodeJS.ProcessEnv;
  dataRoot: string;
  dataDirOverride?: string;
}

export interface ResolveSystemBarDataDirOptions {
  dataRoot: string;
  dataDirOverride?: string;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface WriteSystemBarThemeSyncOptions {
  dataDirOverride?: string;
  baseEnv?: NodeJS.ProcessEnv;
  now?: () => Date;
  language?: LanguageCode;
}

const VALID_BAR_THEMES = new Set<SystemBarTheme>(['system', 'light', 'dark']);

/**
 * Resuelve la ruta segura de `ArconteBar.exe` en modo empaquetado o desarrollo
 * validando archivo regular sin UNC, enlaces simbólicos ni junctions.
 */
export function resolveSystemBarExecutable(options: ResolveSystemBarExecutableOptions): string | null {
  const base = options.packaged ? options.resourcesPath : options.repoRoot;
  if (!isLocalAbsolutePath(base)) return null;
  const trimmedBase = base.trim();

  const candidate = options.packaged
    ? resolve(join(trimmedBase, 'arconte-bar', 'ArconteBar.exe'))
    : resolve(join(trimmedBase, 'packages', 'arconte-bar', 'bin', 'ArconteBar.exe'));

  try {
    assertNoSymlinkSegments(candidate);
    const stat = lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return candidate;
  } catch {
    return null;
  }
}

/**
 * Vincula la barra al puente del perfil de Desktop que la lanzó.
 */
export function buildSystemBarLaunchEnv(
  options: BuildSystemBarLaunchEnvOptions,
): NodeJS.ProcessEnv {
  const allowed = new Set([
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'CODEX_HOME',
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC',
    'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES',
    'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA', 'CLAUDE_CONFIG_DIR', 'CODEX_BIN',
  ]);
  const env = buildCleanChildEnv({ allowedKeys: allowed, baseEnv: options.baseEnv });
  if (typeof options.dataDirOverride === 'string' && options.dataDirOverride.trim()) {
    env.ARCONTE_HUB_ENDPOINT = join(options.dataRoot, 'local-bridge', 'endpoint-v1.json');
    env.ARCONTE_BAR_DATA_DIR = join(options.dataRoot, 'bar');
  }
  return env;
}

/**
 * Resuelve el directorio de datos de Barra ARCONTE sin abrir jamás `hub.db`.
 */
export function resolveSystemBarDataDir(options: ResolveSystemBarDataDirOptions): string | null {
  if (typeof options.dataDirOverride === 'string' && options.dataDirOverride.trim()) {
    if (!isLocalAbsolutePath(options.dataRoot)) return null;
    return resolve(join(options.dataRoot.trim(), 'bar'));
  }
  const env = options.baseEnv ?? process.env;
  const explicitBarDir = env.ARCONTE_BAR_DATA_DIR?.trim();
  if (isLocalAbsolutePath(explicitBarDir)) {
    return resolve(explicitBarDir);
  }
  const localAppData = env.LOCALAPPDATA?.trim();
  if (isLocalAbsolutePath(localAppData)) {
    return resolve(join(localAppData, 'ARCONTE', 'bar'));
  }
  if (isLocalAbsolutePath(options.dataRoot)) {
    return resolve(join(options.dataRoot.trim(), 'bar'));
  }
  return null;
}

/**
 * Publica atómicamente `<barDataDir>/desktop-sync.json` para que ArconteBar.exe
 * actualice su tema bajo su propio mutex y SQLite (Desktop jamás abre `hub.db`).
 */
export function writeSystemBarThemeSync(
  dataRoot: string,
  theme: SystemBarTheme,
  options: WriteSystemBarThemeSyncOptions = {},
): { path: string; payload: SystemBarThemeSyncPayload } {
  if (!VALID_BAR_THEMES.has(theme)) {
    throw new Error(`Tema inválido para sincronizar con Barra ARCONTE: ${String(theme)}`);
  }
  return writeSync(dataRoot, { theme }, options);
}

/** Publica solo el idioma y conserva el tema que ya estaba guardado. */
export function writeSystemBarLanguageSync(
  dataRoot: string,
  language: LanguageCode,
  options: WriteSystemBarThemeSyncOptions = {},
): { path: string; payload: SystemBarThemeSyncPayload } {
  return writeSync(dataRoot, {}, { ...options, language });
}

function writeSync(dataRoot: string, change: Pick<SystemBarThemeSyncPayload, 'theme'>, options: WriteSystemBarThemeSyncOptions) {
  const barDir = resolveSystemBarDataDir({
    dataRoot,
    dataDirOverride: options.dataDirOverride,
    baseEnv: options.baseEnv,
  });
  if (!barDir) {
    throw new Error('No se pudo resolver una carpeta local segura para Barra ARCONTE.');
  }
  ensurePlainDirectory(barDir);
  const targetPath = resolve(join(barDir, 'desktop-sync.json'));
  assertNoSymlinkSegments(targetPath, { allowMissingSuffix: true });
  const stored = readSync(targetPath);
  const theme = change.theme ?? stored.theme;
  const language = options.language ?? stored.language;
  const payload: SystemBarThemeSyncPayload = {
    schemaVersion: 1,
    ...(theme && { theme }),
    ...(language && { language }),
    // Sin un tema nuevo se conserva la fecha: la Barra la usa para saber si debe volver a aplicarlo.
    updatedAt: (!change.theme && stored.updatedAt) || (options.now ? options.now() : new Date()).toISOString(),
  };
  writeBytesAtomic(targetPath, JSON.stringify(payload, null, 2) + '\n');
  return { path: targetPath, payload };
}

function readSync(path: string): Partial<SystemBarThemeSyncPayload> {
  try {
    if (!existsSync(path) || lstatSync(path).size > 64 * 1024) return {};
    const { theme, language, updatedAt } = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    return {
      ...(VALID_BAR_THEMES.has(theme as SystemBarTheme) && { theme: theme as SystemBarTheme }),
      ...(isLanguageCode(language) && { language }),
      ...(typeof updatedAt === 'string' && { updatedAt }),
    };
  } catch {
    return {}; // Un archivo dañado se sustituye por uno nuevo.
  }
}
