import { execFile, type ExecFileOptions } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  PowerE9Error,
  type ShutdownAdapter,
  type ShutdownExecutionRequest,
  type ShutdownExecutionReceipt,
} from '../../contracts/src/power-e9.ts';
import { assertLocalPath, assertNoSymlinkSegments } from './security-primitives.ts';

function execFileWithCode(
  file: string,
  args: string[],
  options: ExecFileOptions,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      let code: number | null = null;
      if (error) {
        const err = error as NodeJS.ErrnoException & { exitCode?: number; code?: unknown };
        code =
          typeof err.exitCode === 'number'
            ? err.exitCode
            : typeof err.code === 'number'
              ? err.code
              : null;
      } else {
        code = 0;
      }
      const toText = (value: unknown): string =>
        typeof value === 'string' ? value : Buffer.isBuffer(value) ? value.toString('utf8') : '';
      resolve({ code, stdout: toText(stdout), stderr: toText(stderr) });
    });
  });
}

export class WindowsShutdownAdapter implements ShutdownAdapter {
  readonly id = 'windows-shutdown' as const;

  private readonly allowRealSystemShutdown: boolean;
  private readonly serverAuthorized: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly systemRoot: string;
  private readonly platform: NodeJS.Platform;
  private readonly execRunner?: (
    exe: string,
    args: string[],
  ) => Promise<{ exitCode: number | null; detail: string }>;

  constructor(options: {
    allowRealSystemShutdown?: boolean;
    serverAuthorized?: boolean;
    env?: NodeJS.ProcessEnv;
    systemRoot?: string;
    /** Solo para pruebas: plataforma efectiva. Fuera de win32 el adaptador se niega. */
    platform?: NodeJS.Platform;
    execRunner?: (
      exe: string,
      args: string[],
    ) => Promise<{ exitCode: number | null; detail: string }>;
  } = {}) {
    this.allowRealSystemShutdown = options.allowRealSystemShutdown === true;
    this.serverAuthorized = options.serverAuthorized === true;
    this.env = options.env ?? process.env;
    this.systemRoot = options.systemRoot ?? this.env.SystemRoot ?? 'C:\\Windows';
    this.platform = options.platform ?? process.platform;
    this.execRunner = options.execRunner;
  }

  async executeShutdown(request: ShutdownExecutionRequest): Promise<ShutdownExecutionReceipt> {
    // Doble cerrojo fail-closed: antes de tocar cualquier proceso.
    if (this.allowRealSystemShutdown !== true || !this.serverAuthorized) {
      throw new PowerE9Error(
        'real-shutdown-blocked',
        'Apagado físico bloqueado: se requiere autorización programática del servidor.',
      );
    }
    if ((this.env.ARCONTE_ALLOW_PHYSICAL_SHUTDOWN ?? '') !== '1') {
      throw new PowerE9Error(
        'real-shutdown-blocked',
        'Apagado físico bloqueado: ARCONTE_ALLOW_PHYSICAL_SHUTDOWN debe ser "1".',
      );
    }

    // Un fallo en una prueba no debe apagar el equipo de quien la ejecuta.
    if (!this.execRunner && process.env.NODE_TEST_CONTEXT !== undefined) {
      throw new PowerE9Error('real-shutdown-blocked', 'Apagado físico bloqueado: hay pruebas en ejecución.');
    }

    if (this.platform !== 'win32') {
      throw new PowerE9Error('real-shutdown-blocked', `Apagado físico no disponible en la plataforma ${this.platform}.`);
    }
    if (request.mode !== 'normal' && request.mode !== 'forced') {
      throw new PowerE9Error('invalid-input', `Modo de apagado inválido: ${String(request.mode)}.`);
    }

    // Validar delaySeconds.
    if (!Number.isInteger(request.delaySeconds) || request.delaySeconds < 0 || request.delaySeconds > 3600) {
      throw new PowerE9Error(
        'invalid-input',
        `delaySeconds inválido: ${request.delaySeconds}. Debe ser un entero entre 0 y 3600.`,
      );
    }

    // Resolver y validar ruta de shutdown.exe.
    const resolvedSystemRoot = this.systemRoot;
    let shutdownExe: string;
    try {
      assertLocalPath(resolvedSystemRoot);
      if (!isAbsolute(resolvedSystemRoot)) throw new Error('SystemRoot debe ser una ruta absoluta.');
      shutdownExe = join(resolvedSystemRoot, 'System32', 'shutdown.exe');
      assertLocalPath(shutdownExe);
      assertNoSymlinkSegments(shutdownExe);
    } catch (error) {
      throw new PowerE9Error(
        'real-shutdown-blocked',
        `Ruta de shutdown.exe no válida o insegura: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Verificar archivo regular cuando no hay execRunner inyectado.
    if (!this.execRunner) {
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(shutdownExe);
      } catch {
        throw new PowerE9Error(
          'real-shutdown-blocked',
          `No se puede acceder a shutdown.exe: ${shutdownExe}`,
        );
      }
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new PowerE9Error(
          'real-shutdown-blocked',
          `shutdown.exe no es un archivo regular: ${shutdownExe}`,
        );
      }
    }

    const args = ['/s', ...(request.mode === 'forced' ? ['/f'] : []), '/t', String(request.delaySeconds)];

    let exitCode: number | null;
    let detail: string;

    if (this.execRunner) {
      const result = await this.execRunner(shutdownExe, args);
      exitCode = result.exitCode ?? null;
      detail = result.detail;
      if (exitCode !== 0) {
        throw new PowerE9Error(
          'adapter-failed',
          `shutdown.exe falló con código ${exitCode ?? 'desconocido'}. ${String(detail).slice(0, 500)}`,
        );
      }
    } else {
      const execution = await execFileWithCode(shutdownExe, args, {
        shell: false,
        windowsHide: true,
        timeout: 10_000,
        env: { SYSTEMROOT: resolvedSystemRoot },
      });
      exitCode = execution.code ?? null;
      detail = execution.stdout.trim() || execution.stderr.trim() || 'Apagado iniciado correctamente.';

      if (exitCode !== 0) {
        throw new PowerE9Error(
          'adapter-failed',
          `shutdown.exe falló con código ${exitCode ?? 'desconocido'}. ${execution.stderr.slice(0, 500)}`,
        );
      }
    }

    return {
      adapterId: 'windows-shutdown',
      executed: true,
      exitCode,
      command: `"${shutdownExe}" ${args.join(' ')}`,
      executedAt: new Date().toISOString(),
      detail,
    };
  }
}

export class MockShutdownAdapter implements ShutdownAdapter {
  readonly id = 'mock-shutdown' as const;
  requests: ShutdownExecutionRequest[] = [];
  calls = 0;

  private readonly failWith?: string | (() => Error);

  constructor(options: { failWith?: string | (() => Error) } = {}) {
    this.failWith = options.failWith;
  }

  reset(): void {
    this.requests = [];
    this.calls = 0;
  }

  async executeShutdown(request: ShutdownExecutionRequest): Promise<ShutdownExecutionReceipt> {
    this.calls += 1;
    this.requests.push({ ...request });

    if (this.failWith) {
      const source = typeof this.failWith === 'function' ? this.failWith() : new Error(this.failWith);
      throw new PowerE9Error('adapter-failed', source instanceof Error ? source.message : String(source));
    }

    return {
      adapterId: 'mock-shutdown',
      executed: true,
      exitCode: 0,
      command: 'mock-shutdown',
      executedAt: new Date().toISOString(),
      detail: 'Apagado simulado ejecutado correctamente.',
    };
  }
}