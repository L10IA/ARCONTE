import { assertNoSymlinkSegments, isLocalAbsolutePath } from './security-primitives.ts';
import { execFile } from 'node:child_process';
import { terminateCliProcessTree } from '../../agents/src/process-tree.ts';
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

export const SAFE_GIT_BASE_ARGS: readonly string[] = [
  '--no-pager', '--no-optional-locks', '--no-replace-objects',
  '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=' + devNull,
  '-c', 'status.submoduleSummary=false', '-c', 'diff.ignoreSubmodules=all',
];

/** Conserva la salida binaria (Git usa NUL para separar rutas) y corta el árbol antes que el lanzador. */
export function execFileGit(git: string, args: string[], options: {
  cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; shell: false; input?: Uint8Array | string;
  /** Mira lo que Git advierte cuando termina bien. Si devuelve un error, cuenta como un fallo. */
  warned?: (text: string) => Error | undefined;
}): Promise<Buffer> {
  const { timeout, input, warned, ...execution } = options;
  return new Promise((resolveOutput, reject) => {
    let settled = false;
    const child = execFile(git, args, { ...execution, encoding: 'buffer', windowsHide: true }, (error, stdout, stderr) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const failure = error ?? (stderr.length ? warned?.(stderr.toString()) : undefined);
      if (failure) reject(Object.assign(failure, { stdout, stderr }));
      else resolveOutput(stdout);
    });
    // Git puede terminar sin leer toda la entrada; el resultado del proceso ya informa del fallo.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
    const timer = timeout > 0 ? setTimeout(() => {
      if (settled) return;
      settled = true;
      terminateCliProcessTree(child, {
        onSettled: () => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          const fail = () => reject(Object.assign(new Error('Se agotó el tiempo de espera de Git.'), { code: 'ETIMEDOUT' }));
          if (child.exitCode !== null || child.signalCode !== null) { fail(); return; }
          // Hasta que termina del todo, Git tiene abiertos sus candados y los archivos que escribía.
          const most = setTimeout(fail, 5000);
          child.once('exit', () => { clearTimeout(most); fail(); });
        },
      });
    }, timeout) : undefined;
  });
}

/** Resolve Git outside the project and working directory before inspecting a repository. */
export function resolveGitExecutable(projectRoot: string): string | null {
  const windows = process.platform === 'win32';
  if (!isLocalAbsolutePath(projectRoot)) return null;
  assertNoSymlinkSegments(projectRoot);
  const project = realpathSync.native(projectRoot);
  if (!isLocalAbsolutePath(project)) return null;
  const cwd = realpathSync.native(process.cwd());
  const install = join(process.env.ProgramFiles || 'C:\\Program Files', 'Git');
  // El de `cmd` es un lanzador: con él, cada orden abre dos programas. Desde la 2.56, el de verdad está en `ucrt64`.
  const directories = windows
    ? [...['ucrt64', 'mingw64', 'mingw32'].map(name => join(install, name, 'bin')), join(install, 'cmd')]
    : ['/usr/bin', '/usr/local/bin'];
  directories.push(...(process.env.PATH ?? '').split(delimiter));
  for (const directory of new Set(directories)) {
    if (!isLocalAbsolutePath(directory)) continue;
    try {
      const executable = join(directory, windows ? 'git.exe' : 'git');
      assertNoSymlinkSegments(executable);
      if (!lstatSync(executable).isFile()) continue;
      const canonical = realpathSync.native(executable);
      const inside = relative(project, canonical);
      if (!isLocalAbsolutePath(canonical) || relative(cwd, dirname(canonical)) === '' ||
          (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep))) continue;
      accessSync(canonical, windows ? constants.R_OK : constants.X_OK);
      return canonical;
    } catch { /* Try the next installation directory. */ }
  }
  return null;
}
