import { createHash } from 'node:crypto';
import fsSync, { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { TeamExecutionRun } from '../../contracts/src/team-execution.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { execFileGit, resolveGitExecutable } from './project-git.ts';
import {
  assertNoSymlinkSegments,
  buildCleanGitEnv,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
} from './security-primitives.ts';

export const MAX_SOURCE_FILES = 8;
export const MAX_SOURCE_BYTES = 128 * 1024;
export const MAX_GIT_FILES = 256;
export const MAX_GIT_BYTES = 64 * 1024 * 1024;
export const activeGitDirectories = new Set<string>();
export const cleanupOptions = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 };

export function normalizeRel(projectRoot: string, rawPath: string): { absPath: string; relPath: string } {
  const clean = rawPath.trim();
  if (!clean || clean.includes('\0') || clean.includes(':') || isAbsolute(clean)) {
    throw new Error(`[team:unsafe-source] Ruta relativa inválida para investigación: "${rawPath}"`);
  }
  const segments = clean.replaceAll('\\', '/').split('/').filter(Boolean);
  if (segments.length === 0 || segments.some(seg => seg === '.' || seg === '..')) {
    throw new Error(`[team:unsafe-source] La ruta "${rawPath}" no puede salir de la carpeta del proyecto.`);
  }
  assertPlainDirectory(projectRoot);
  const absPath = resolve(projectRoot, ...segments);
  const rel = relative(projectRoot, absPath);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`[team:unsafe-source] "${rawPath}" queda fuera de la carpeta autorizada.`);
  }
  assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
  return { absPath, relPath: segments.join('/') };
}

export function teamReadError(error: unknown, absPath: string): never {
  switch ((error as NodeJS.ErrnoException).code) {
    case 'ERR_FILE_TOO_LARGE': throw new Error(`[team:source-too-large] "${absPath}" supera el límite de lectura.`, { cause: error });
    case 'ERR_UNSAFE_FILE': throw new Error(`[team:unsafe-source] "${absPath}" debe ser un archivo regular único dentro del proyecto.`, { cause: error });
    case 'ERR_FILE_CHANGED': throw new Error(`[team:source-changed] "${absPath}" cambió durante la lectura.`, { cause: error });
    default: throw error;
  }
}

export async function readSafeSourceFile(projectRoot: string, relPath: string) {
  const { absPath, relPath: relativePath } = normalizeRel(projectRoot, relPath);
  try {
    const { sha256, content: bytes } = hashAndReadBoundedFileByFd(absPath, MAX_SOURCE_BYTES, { projectRoot });
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { relativePath, sha256, content };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`[team:source-missing] No se encontró la fuente "${relativePath}".`, { cause: error });
    }
    return teamReadError(error, absPath);
  }
}

export function cleanOrphanGitDirectories(dataRoot: string) {
  if (!existsSync(dataRoot)) return;
  assertPlainDirectory(dataRoot);
  for (const entry of readdirSync(dataRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^team-git-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const path = join(dataRoot, entry.name);
    if (!activeGitDirectories.has(path)) {
      try { fsSync.rmSync(path, cleanupOptions); } catch { /* Reintentar en el siguiente arranque. */ }
    }
  }
}

export const decodePaths = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\0').filter(Boolean);

export function gitFailureReason(error: { code?: string | number; killed?: boolean; stderr?: Buffer | string }) {
  const diagnostic = String(error.stderr ?? '');
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'La enumeración Git supera el límite de 16 MiB.';
  if (error.killed || error.code === 'ETIMEDOUT') return 'Se agotó el tiempo de espera de Git.';
  if (error.code === 'ENOENT') return 'No se encontró el ejecutable de Git.';
  if (/dubious ownership/i.test(diagnostic)) return 'Git rechazó el repositorio por propiedad dudosa.';
  if (/not a git repository/i.test(diagnostic)) return 'La carpeta no pertenece a un repositorio Git.';
  if (/needed a single revision|unknown revision.*HEAD|bad revision.*HEAD/i.test(diagnostic)) {
    return 'La rama no tiene commits o Git no puede resolver HEAD.';
  }
  return null;
}

export async function readGitBaseline(projectRoot: string, dataRoot: string, timeout = 5000, metadataOnly = false) {
  let scratch: string | undefined;
  let reason = 'No se pudo consultar el árbol de trabajo y su commit.';
  try {
    const exe = resolveGitExecutable(projectRoot);
    if (!exe) {
      reason = 'No se encontró el ejecutable de Git.';
      throw new Error();
    }
    const canonicalProject = await fs.realpath(projectRoot);
    const fromProject = relative(canonicalProject, exe);
    if (!isAbsolute(fromProject) && fromProject !== '..' && !fromProject.startsWith('..' + sep)) {
      reason = 'El ejecutable de Git está dentro del proyecto.';
      throw new Error();
    }
    const env = buildCleanGitEnv();
    const git = (args: string[], extraEnv?: NodeJS.ProcessEnv) => execFileGit(exe, [
      '--no-optional-locks', '-c', 'core.hooksPath=' + exe, '-c', 'core.fsmonitor=false',
      '-c', 'core.untrackedCache=false', '-C', projectRoot, ...args,
    ], {
      cwd: dirname(exe), env: { ...env, ...extraEnv }, timeout, shell: false,
      maxBuffer: 16 * 1024 * 1024,
    }).catch(error => {
      reason = gitFailureReason(error) ?? reason;
      throw error;
    });
    const metadata = (await git(['rev-parse', '--path-format=absolute', '--show-toplevel',
      '--git-path', 'index', '--git-path', 'objects', '--verify', 'HEAD'])).toString('utf8').trimEnd().split(/\r?\n/);
    const [root, index, objects, gitCommit] = metadata;
    if (metadata.length !== 4 || !root || !index || !objects || !gitCommit || !/^(?:[\da-f]{40}|[\da-f]{64})$/.test(gitCommit)) throw new Error();
    const canonicalRepo = await fs.realpath(root);
    const prefix = relative(canonicalRepo, canonicalProject);
    if (isAbsolute(prefix) || prefix === '..' || prefix.startsWith('..' + sep)) throw new Error();
    // Si el proyecto es una subcarpeta del repositorio, la línea base cubre solo esa carpeta:
    // los cambios del resto del repositorio no se leen ni invalidan la comparación.
    const inProject = (fullName: string) => {
      if (!prefix) return true;
      const rel = relative(canonicalProject, resolve(canonicalRepo, fullName));
      return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
    };

    // Estos comandos enumeran el índice y los archivos no rastreados sin convertir contenido.
    const stage = await git(['ls-files', '--stage', '--full-name', '-z', '--', ':/']);
    const stageRows = decodePaths(stage).filter(row => inProject(row.slice(row.indexOf('\t') + 1)));
    if (stageRows.some(row => row.startsWith('160000 '))) {
      reason = 'La comparación no cubre el estado interno de los submódulos.';
      throw new Error();
    }
    const untracked = decodePaths(await git(['ls-files', '--others', '--full-name', '--exclude-standard', '-z', '--', ':/']))
      .filter(inProject);
    if (untracked.length > MAX_GIT_FILES) {
      reason = 'La consulta supera el límite de ' + MAX_GIT_FILES + ' archivos para leer.';
      throw new Error();
    }

    // status puede invocar filtros definidos en .git/config. Solo ve un gitdir propio,
    // con HEAD separado, el índice y los objetos originales y sin drivers ni hooks del proyecto.
    assertNoSymlinkSegments(dataRoot);
    scratch = mkdtempSync(join(dataRoot, 'team-git-'));
    activeGitDirectories.add(scratch);
    await fs.mkdir(join(scratch, 'refs'));
    await fs.writeFile(join(scratch, 'HEAD'), gitCommit + '\n');
    const config = gitCommit.length === 64 ? '[core]\nrepositoryFormatVersion=1\n[extensions]\nobjectFormat=sha256\n' : '';
    await fs.writeFile(join(scratch, 'config'), config);
    // Conserva solo ajustes escalares de comparación (p. ej. CRLF y bit ejecutable).
    const safeKeys = '^core\\.(filemode|ignorecase|autocrlf|eol|symlinks|checkstat|trustctime)$';
    const settings = await git(['config', '--null', '--get-regexp', safeKeys], {
      GIT_CONFIG_GLOBAL: undefined,
      GIT_CONFIG_NOSYSTEM: undefined,
      ...(process.env.HOME !== undefined ? { HOME: process.env.HOME } : {}),
      ...(process.env.USERPROFILE !== undefined ? { USERPROFILE: process.env.USERPROFILE } : {}),
    }).catch(error => {
      if (error.code === 1) return Buffer.alloc(0);
      throw error;
    });
    const comparisonArgs = decodePaths(settings).flatMap(entry => {
      const [key, value] = entry.split('\n');
      if (!key || !new RegExp(safeKeys).test(key) || !value || !/^[a-z0-9]+$/i.test(value)) return [];
      return ['-c', key + '=' + value];
    });
    const status = await git([
      ...comparisonArgs, '--git-dir=' + scratch, '--work-tree=' + root,
      'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=all',
    ], { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects });
    const gitStatus = [...decodePaths(status).filter(entry => inProject(entry.slice(3))), ...untracked.map(path => '?? ' + path)];
    if (metadataOnly) return { gitCommit, gitStatus, identity: null, reason: null };
    const paths = gitStatus.filter(entry => entry[1] !== 'D' && !(entry[0] === 'D' && entry[1] === ' '));
    if (paths.length > MAX_GIT_FILES) {
      reason = 'La consulta supera el límite de ' + MAX_GIT_FILES + ' archivos para leer.';
      throw new Error();
    }
    const hash = createHash('sha256').update(gitCommit);
    for (const entry of gitStatus) hash.update(entry).update('\0');
    if (prefix) for (const row of stageRows) hash.update(row).update('\0');
    else hash.update(stage);
    let bytesLeft = MAX_GIT_BYTES;
    for (const entry of paths) {
      const rel = relative(canonicalProject, resolve(canonicalRepo, entry.slice(3)));
      const path = resolve(projectRoot, rel);
      try {
        const file = hashBoundedFileByFd(path, bytesLeft, { projectRoot });
        bytesLeft -= file.size;
        hash.update(file.sha256);
      } catch (error) {
        teamReadError(error, path);
      }
    }
    return { gitCommit, gitStatus, identity: hash.digest('hex'), reason: null };
  } catch (error) {
    if (String(error).includes('[team:source-too-large]')) reason = 'La consulta supera el límite de 64 MiB de lectura.';
    return { gitCommit: null, gitStatus: null, identity: null, reason };
  } finally {
    if (scratch) {
      try { await fs.rm(scratch, cleanupOptions); } catch { /* Se limpia en el próximo arranque. */ }
      finally { activeGitDirectories.delete(scratch); }
    }
  }
}

export async function recordGitAfter(run: TeamExecutionRun, dataRoot: string, timeout?: number) {
  const git = await readGitBaseline(run.baseline.projectRoot, dataRoot, timeout);
  const base = run.baseline;
  base.gitStatusAfter = git.gitStatus;
  base.gitCommitAfter = git.gitCommit;
  base.gitIdentityAfter = git.identity;
  if (base.gitUnchanged !== false) {
    base.gitUnchanged = base.gitIdentityBefore && git.identity ? git.identity === base.gitIdentityBefore : null;
  }
  if (git.reason || base.gitIdentityBefore) base.gitUnknownReason = git.reason;
}
