import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { LiveProvider } from '../../contracts/src/live-chat.ts';
import { buildCleanChildEnv, validateNativeExecutable } from '../../core/src/security-primitives.ts';
import { codexAllowedEnvKeys } from './codex-app-server.ts';
import { buildAllowedCliEnv } from './cli-agent-runner.ts';
import { LiveAgentError } from './live-agent.ts';
import { terminateCliProcessTree } from './process-tree.ts';

/**
 * Abre el inicio de sesión oficial de cada cliente. ARCONTE no ve contraseñas, códigos ni direcciones: solo espera a que termine
 * y después le pregunta al cliente si ya tiene cuenta.
 */

/** `browser`: se completa en el navegador. `window`: el cliente lo pide en su propia ventana de consola. */
export const signInRoutes: Record<LiveProvider, { args: readonly string[]; place: 'browser' | 'window' }> = {
  'claude-code': { args: ['auth', 'login'], place: 'browser' },
  codex: { args: ['login'], place: 'browser' },
  opencode: { args: ['auth', 'login'], place: 'window' },
  antigravity: { args: [], place: 'window' },
};

const names: Record<LiveProvider, readonly string[]> = {
  'claude-code': ['claude.exe'], codex: ['codex.exe'], opencode: ['opencode.exe', 'opencode-cli.exe'], antigravity: ['agy.exe'],
};

export interface SignInOptions {
  provider: LiveProvider;
  executable: string;
  /** Carpeta vacía: ningún proyecto influye en la cuenta que se conecta. */
  cwd: string;
  /** Perfil propio de ARCONTE para Codex. */
  codexHome?: string;
  signal: AbortSignal;
  wait?: number;
  /** Solo para pruebas. */
  start?: (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => ChildProcess;
}

export async function signInClient({ provider, executable, cwd, codexHome, signal, wait = 10 * 60_000, start }: SignInOptions): Promise<void> {
  signal.throwIfAborted();
  const { args, place } = signInRoutes[provider];
  const safe = names[provider].map(name => validateNativeExecutable(executable, name)).find(Boolean);
  if (!safe) throw new LiveAgentError('client', 'No encontramos el programa de este cliente. Vuelve a instalarlo.');
  const env = provider === 'codex' ? buildCleanChildEnv({ allowedKeys: codexAllowedEnvKeys, extraEnv: codexHome ? { CODEX_HOME: codexHome } : {} })
    : buildAllowedCliEnv(provider === 'claude-code' ? 'claude' : provider === 'opencode' ? 'opencode' : 'gemini');
  // Un programa de consola solo recibe una ventana con teclado si la abre Windows. La ruta y los argumentos, que son fijos, van por el entorno.
  const [command, argv] = place === 'browser' ? [safe, args] as const
    : [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
      'if ($env:ARCONTE_CLIENT_ARGS) { Start-Process -Wait -FilePath $env:ARCONTE_CLIENT -ArgumentList $env:ARCONTE_CLIENT_ARGS } else { Start-Process -Wait -FilePath $env:ARCONTE_CLIENT }']] as const;
  if (place === 'window') Object.assign(env, { ARCONTE_CLIENT: safe, ARCONTE_CLIENT_ARGS: args.join(' ') });
  // Con la entrada cerrada, Claude Code da por cancelado el acceso antes de que el navegador responda.
  const child = (start ?? ((file, list, environment) => spawn(file, [...list], { cwd, env: environment, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })))(command, argv, env);
  const stop = () => { if (child.pid && child.exitCode === null) void terminateCliProcessTree(child as Parameters<typeof terminateCliProcessTree>[0]); };
  const timer = setTimeout(stop, wait);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const code = await new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('close', done); });
    signal.throwIfAborted();
    if (code !== 0 && place === 'browser') throw new LiveAgentError('account', 'No se completó el inicio de sesión. Vuelve a intentarlo.');
  } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
}
