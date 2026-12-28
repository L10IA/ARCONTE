import { execFile } from 'node:child_process';
import { win32 } from 'node:path';

/** Forma mínima del proceso hijo que se necesita para terminarlo; la cumplen `ChildProcess` y los dobles de prueba. */
export interface TerminableProcess {
  readonly pid?: number | undefined;
  readonly exitCode?: number | null | undefined;
  readonly signalCode?: NodeJS.Signals | null | undefined;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export type TaskkillRunner = (executable: string, args: readonly string[], done: (error: Error | null) => void) => void;

export interface ProcessTreeTerminationOptions {
  /** Resultado técnico del comando, independiente de la comprobación de cada descendiente. */
  onTaskkillResult?: (result: 'ok' | 'timeout' | 'error' | number) => void;
  platform?: NodeJS.Platform;
  systemRoot?: string;
  /** Solo para pruebas: sustituye la invocación real de taskkill. */
  runTaskkill?: TaskkillRunner;
  /** Notificación opcional cuando tanto taskkill como child.kill() han finalizado. */
  onSettled?: () => void;
}

/** Tiempo máximo que se espera a taskkill antes de señalar solo al proceso principal. */
export const taskkillTimeoutMs = 3000;

const defaultRunTaskkill: TaskkillRunner = (executable, args, done) => {
  execFile(executable, [...args], { windowsHide: true, timeout: taskkillTimeoutMs }, error => done(error));
};

/** Ruta absoluta de taskkill dentro del directorio del sistema; nunca se resuelve por PATH ni por el directorio de trabajo. */
export function systemTaskkillPath(systemRoot: string | undefined = process.env.SystemRoot ?? process.env.SYSTEMROOT): string {
  const root = typeof systemRoot === 'string' && /^[A-Za-z]:[\\/]/.test(systemRoot.trim()) ? systemRoot.trim() : 'C:\\Windows';
  return win32.join(root, 'System32', 'taskkill.exe');
}

/**
 * Termina el proceso hijo y, en Windows, también sus descendientes (servidores MCP, shells).
 * El árbol se termina ANTES de señalar al proceso principal: si el principal muere primero,
 * taskkill ya no puede recorrer a los descendientes y quedan huérfanos.
 * Nunca lanza; si taskkill falla o no arranca, queda la señal directa al proceso principal.
 */
export function terminateCliProcessTree(child: TerminableProcess, options: ProcessTreeTerminationOptions = {}): void {
  let signalled = false;
  const signalMain = (): void => {
    if (signalled) return;
    signalled = true;
    try {
      child.kill();
    } catch {
      /* Mejor esfuerzo: el proceso pudo haber terminado ya. */
    }
    try {
      options.onSettled?.();
    } catch {
      /* Mejor esfuerzo. */
    }
  };
  let pid: number | undefined;
  let alreadyExited = false;
  try {
    pid = child.pid;
    // Un proceso que Node ya vio terminar pudo liberar su PID; no se pide terminar un árbol ajeno.
    alreadyExited = (child.exitCode !== null && child.exitCode !== undefined) ||
      (child.signalCode !== null && child.signalCode !== undefined);
  } catch {
    pid = undefined;
  }
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32' || alreadyExited || typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    signalMain();
    return;
  }
  const report = (error: (Error & {code?:unknown; killed?:boolean}) | null) => {
    if (signalled) return;
    try {
      options.onTaskkillResult?.(!error ? 'ok' : error.killed ? 'timeout' :
        typeof error.code === 'number' && Number.isInteger(error.code) ? error.code : 'error');
    } catch { /* El diagnóstico nunca impide la cancelación. */ }
    signalMain();
  };
  try {
    (options.runTaskkill ?? defaultRunTaskkill)(systemTaskkillPath(options.systemRoot), ['/PID', String(pid), '/T', '/F'], report);
  } catch {
    report(new Error());
  }
}
