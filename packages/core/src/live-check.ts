import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { terminateCliProcessTree } from '../../agents/src/process-tree.ts';
import { liveTempEnv } from '../../agents/src/live-agent.ts';
import type { LiveCheck, LiveCheckResult } from './live-session.ts';
import { buildCleanChildEnv } from './security-primitives.ts';

/** La comprobación propia del proyecto, que se ejecuta sobre cada unión antes de que llegue a la carpeta. */

const timeLimit = 5 * 60_000, keptOutput = 8 * 1024;

/** Lo que necesitan las herramientas de desarrollo para encontrarse. Ninguna de estas variables guarda credenciales. */
const allowedKeys = [
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'OS', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'JAVA_HOME', 'ANDROID_HOME', 'GRADLE_USER_HOME', 'MAVEN_HOME', 'GOPATH', 'GOROOT', 'GOCACHE',
  'GOMODCACHE', 'CARGO_HOME', 'RUSTUP_HOME', 'DOTNET_ROOT', 'NVM_HOME', 'NVM_SYMLINK', 'VOLTA_HOME', 'FNM_DIR', 'PNPM_HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
];

const exists = (root: string, path: string) => lstat(join(root, path)).then(() => true, () => false);
async function read(root: string, path: string): Promise<string> {
  const file = join(root, path);
  try { return (await lstat(file)).size > 1024 * 1024 ? '' : await readFile(file, 'utf8'); }
  catch { return ''; }
}

/** La orden que el proyecto ya usa para probarse. `null` si no tiene ninguna reconocible. */
export async function proposeCheck(projectRoot: string): Promise<string | null> {
  let scripts: Record<string, unknown> = {};
  try { scripts = Object(JSON.parse((await read(projectRoot, 'package.json')).replace(/^\uFEFF/, '') || '{}').scripts); } catch { /* Un `package.json` a medias no propone nada. */ }
  // `npm init` deja una prueba que siempre falla.
  const usable = (name: string) => typeof scripts[name] === 'string' && !!scripts[name].trim() && !/no test specified/i.test(scripts[name]);
  if (usable('test')) return 'npm test';
  for (const name of ['typecheck', 'type-check', 'check']) if (usable(name)) return 'npm run ' + name;
  if (await exists(projectRoot, 'Cargo.toml')) return 'cargo test';
  if (await exists(projectRoot, 'go.mod')) return 'go test ./...';
  const python = await exists(projectRoot, 'pytest.ini') || /^\[tool\.pytest/m.test(await read(projectRoot, 'pyproject.toml')) ||
    /^\[tool:pytest\]/m.test(await read(projectRoot, 'setup.cfg'));
  if (!python) return null;
  for (const folder of ['.venv', 'venv']) if (await exists(projectRoot, folder + '/Scripts/python.exe')) return folder + '\\Scripts\\python -m pytest';
  return 'python -m pytest';
}

export interface ProjectCheckOptions {
  /** Carpeta temporal propia; se vacía en cada ejecución. */
  temp: string;
  limit?: number;
}

export function projectCheck(command: string, { temp, limit = timeLimit }: ProjectCheckOptions): LiveCheck {
  return {
    command,
    async run(folder, signal): Promise<LiveCheckResult> {
      await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
      await mkdir(temp, { recursive: true });
      if (signal.aborted) return { state: 'slow' };
      return new Promise(resolve => {
        const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
          cwd: folder, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: true,
          // Con `CI` los corredores de pruebas terminan en vez de quedarse vigilando.
          env: buildCleanChildEnv({ allowedKeys, extraEnv: { ...liveTempEnv(temp), CI: '1', NO_COLOR: '1' } }),
        });
        let output = '', slow = false;
        const collect = (chunk: string) => { output = (output + chunk).slice(-keptOutput); };
        child.stdout.setEncoding('utf8').on('data', collect);
        child.stderr.setEncoding('utf8').on('data', collect);
        const kill = () => terminateCliProcessTree(child);
        const timer = setTimeout(() => { slow = true; kill(); }, limit);
        signal.addEventListener('abort', kill, { once: true });
        const end = (code: number | null) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', kill);
          resolve(slow || signal.aborted ? { state: 'slow' } : code === 0 ? { state: 'passed' } : { state: 'failed', output: output.trim() });
        };
        child.once('error', () => end(null));
        child.once('close', end);
      });
    },
  };
}
