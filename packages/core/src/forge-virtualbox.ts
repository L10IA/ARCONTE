import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { assertPlainDirectory, assertPlainFile } from '../../storage/src/acp-workspace-store.ts';
import { markForgeGuestOutput } from '../../agents/src/forge-agent-broker.ts';
import type { ForgeGuestWork, ForgeIsolatedBackend } from './forge-isolated-executor.ts';

const invoke = promisify(execFile);
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const guestPowerShell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const minimumFreeBytes = 6 * 1024 ** 3;
const jobFiles = ['module.ps1', 'payload.json', 'runner.ps1'];

export const FORGE_VM_INSPECT_TIMEOUT_MS = 10_000;
export const FORGE_VM_MEDIUM_INFO_TIMEOUT_MS = 10_000;
export const FORGE_VM_COLD_CHECK_TIMEOUT_MS = 30_000;
export const FORGE_VM_LIST_RUNNING_TIMEOUT_MS = 10_000;
export const FORGE_VM_SNAPSHOT_RESTORE_TIMEOUT_MS = 60_000;
export const FORGE_VM_RESTORE_RETRY_DELAY_MS = 2_000;
export const FORGE_VM_RAM_WAIT_TIMEOUT_MS = 180_000;
export const FORGE_VM_RAM_SUSTAINED_MS = 45_000;
export const FORGE_VM_RAM_POLL_INTERVAL_MS = 3_000;
export const FORGE_VM_RAM_MONITOR_INTERVAL_MS = 250;
export const FORGE_VM_STARTVM_TIMEOUT_MS = 45_000;
export const FORGE_VM_GUEST_DIRECTORY_TIMEOUT_MS = 210_000;
export const FORGE_VM_GUEST_RUNLEVEL_POLL_MS = 3_000;
export const FORGE_VM_GUEST_PROBE_TIMEOUT_MS = 35_000;
export const FORGE_VM_GUEST_PROFILE_POLL_MS = 4_000;
export const FORGE_VM_GUEST_MKDIR_TIMEOUT_MS = 20_000;
export const FORGE_VM_GUEST_COPY_TIMEOUT_MS = 20_000;
export const FORGE_VM_RUNNER_TIMEOUT_MS = 90_000;
export const FORGE_VM_GUEST_TIMEOUT_MARGIN_MS = 500;
export const FORGE_VM_POWEROFF_TIMEOUT_MS = 30_000;
export const FORGE_VM_RESTORE_AFTER_SHUTDOWN_TIMEOUT_MS = 120_000;

/**
 * Peor caso acotado desde el inicio de `execute()` hasta devolver stdout de `runner.ps1`:
 * 3 inspecciones `assertCold()` acotadas a 30 s cada una (`showvminfo` + cadena VDI),
 * restauración inicial (60 s), espera RAM acotada (180 s), `list runningvms` (10 s),
 * `startvm` (45 s), `guestDirectory` acotado (210 s), `mkdir` (20 s), 3x `copyto` (60 s)
 * y ejecución de `runner.ps1` (90 s).
 */
export const FORGE_VM_OUTPUT_DEADLINE_MS =
  3 * FORGE_VM_COLD_CHECK_TIMEOUT_MS +
  FORGE_VM_SNAPSHOT_RESTORE_TIMEOUT_MS +
  FORGE_VM_RAM_WAIT_TIMEOUT_MS +
  FORGE_VM_LIST_RUNNING_TIMEOUT_MS +
  FORGE_VM_STARTVM_TIMEOUT_MS +
  FORGE_VM_GUEST_DIRECTORY_TIMEOUT_MS +
  FORGE_VM_GUEST_MKDIR_TIMEOUT_MS +
  jobFiles.length * FORGE_VM_GUEST_COPY_TIMEOUT_MS +
  FORGE_VM_RUNNER_TIMEOUT_MS;

/**
 * Peor caso acotado de la limpieza en `finally` de `execute()`:
 * inspección de estado (10 s), `controlvm poweroff` (30 s), `restoreAfterShutdown()` acotado (120 s)
 * y verificación final `assertCold()` acotada (30 s).
 */
export const FORGE_VM_CLEANUP_DEADLINE_MS =
  FORGE_VM_INSPECT_TIMEOUT_MS +
  FORGE_VM_POWEROFF_TIMEOUT_MS +
  FORGE_VM_RESTORE_AFTER_SHUTDOWN_TIMEOUT_MS +
  FORGE_VM_COLD_CHECK_TIMEOUT_MS;

/** Peor caso total de `execute()`, incluyendo ejecución del invitado y limpieza del clon en `finally`. */
export const FORGE_VM_TOTAL_DEADLINE_MS = FORGE_VM_OUTPUT_DEADLINE_MS + FORGE_VM_CLEANUP_DEADLINE_MS;
const isolationSettings = {
  VMState: 'poweroff', clipboard: 'disabled', clipboard_file_transfers: 'off', draganddrop: 'disabled',
  usb: 'off', ehci: 'off', xhci: 'off', vrde: 'off', audio: 'none', audio_in: 'off', audio_out: 'off',
  teleporterenabled: 'off', 'autostart-enabled': 'off', recording_enabled: 'off', recording_started: 'off',
  uart1: 'off', uart2: 'off', uart3: 'off', uart4: 'off', lpt1: 'off', lpt2: 'off',
  nic1: 'none', nic2: 'none', nic3: 'none', nic4: 'none', nic5: 'none', nic6: 'none', nic7: 'none', nic8: 'none',
} as const;

export interface ForgeVirtualBoxConfig {
  vmId: string;
  snapshotId: string;
  username: string;
  passwordFile: string;
}

export type ForgeVirtualBoxEvent =
  | { stage: 'boot'; ram: Array<{ at: string; elapsedMs: number; freeBytes: number }> }
  | { stage: 'module'; guestDirectory: string }
  | { stage: 'restored' };

export class ForgeVirtualBoxCleanupError extends Error {
  constructor(cause: unknown) {
    super('[forge:cleanup] No se pudo confirmar el apagado y la restauración. El clon queda bloqueado para revisión.', { cause });
  }
}

function requireLocalPath(path: string): void {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || /[\u0000-\u001F]/.test(path)) {
    throw new Error('[forge:configuration] Se necesita una ruta local absoluta.');
  }
}

function parseVBoxInfo(stdout: string): Map<string, string> {
  const properties = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const pair = /^"?([^="]+)"?=(.*)$/.exec(line);
    if (!pair?.[1] || pair[2] === undefined) continue;
    if (properties.has(pair[1])) throw new Error('[forge:isolation] VirtualBox devolvió una propiedad duplicada.');
    const raw = pair[2];
    // VBoxManage machine-readable fields are quoted but are not JSON (e.g. VideoMode).
    const value = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/\\([\\"])/g, '$1') : raw;
    properties.set(pair[1], value);
  }
  return properties;
}

function inside(root: string, name: string): boolean {
  const tail = relative(root, name);
  return Boolean(tail) && tail !== '..' && !tail.startsWith('..' + sep) && !isAbsolute(tail);
}

function encodeGuest(command: string): string {
  return Buffer.from(command, 'utf16le').toString('base64');
}

async function waitAbortably(milliseconds: number, signal: AbortSignal): Promise<void> {
  try {
    await sleep(milliseconds, undefined, { signal });
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
}

export function readForgeVirtualBoxConfig(dataRoot: string): ForgeVirtualBoxConfig {
  const directory = join(dataRoot, 'forge');
  const configPath = join(directory, 'virtualbox.json');
  if (!existsSync(configPath)) throw new Error('[forge:backend-unavailable] Provisiona un clon dedicado en forge/virtualbox.json.');
  assertPlainDirectory(directory);
  assertPlainFile(configPath);
  return JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')) as ForgeVirtualBoxConfig;
}

function removeForgeJob(directory: string): boolean {
  assertPlainDirectory(directory);
  const entries = readdirSync(directory, { withFileTypes: true });
  if (entries.some(file => !file.isFile() || !jobFiles.includes(file.name))) return false;
  for (const entry of entries) unlinkSync(join(directory, entry.name));
  rmdirSync(directory);
  return true;
}

/** Reclaim interrupted jobs of previous desktop processes; the clone lock is independent. */
export function cleanupForgeTemporaryJobs(dataRoot: string): void {
  const root = join(dataRoot, 'forge');
  if (!existsSync(root)) return;
  assertPlainDirectory(root);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = /^vm-job-(?:(\d+)-)?[a-zA-Z0-9]{6}$/.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    if (match[1]) {
      try {
        process.kill(Number(match[1]), 0);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue;
      }
    }
    removeForgeJob(join(root, entry.name));
  }
}

export class ForgeVirtualBoxBackend implements ForgeIsolatedBackend {
  private readonly dataRoot: string;
  private readonly config: ForgeVirtualBoxConfig;
  private readonly observe?: (event: ForgeVirtualBoxEvent) => void;
  private readonly executable: string;
  private readonly guestAccess: readonly string[];

  constructor(dataRoot: string, config: ForgeVirtualBoxConfig, observe?: (event: ForgeVirtualBoxEvent) => void) {
    if (process.platform !== 'win32' || !process.env.ProgramFiles) throw new Error('[forge:backend-unavailable] Se necesita VirtualBox para Windows.');
    if (!config || ![config.vmId, config.snapshotId].every(value => typeof value === 'string' && uuidPattern.test(value)) ||
        typeof config.username !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,31}$/i.test(config.username) || typeof config.passwordFile !== 'string') {
      throw new Error('[forge:configuration] El clon, la instantánea y la cuenta de laboratorio deben estar identificados.');
    }
    this.dataRoot = dataRoot;
    this.config = { ...config, vmId: config.vmId.toLowerCase(), snapshotId: config.snapshotId.toLowerCase() };
    this.observe = observe;
    requireLocalPath(dataRoot);
    requireLocalPath(config.passwordFile);
    assertPlainDirectory(dirname(config.passwordFile));
    assertPlainFile(config.passwordFile);
    this.executable = join(process.env.ProgramFiles, 'Oracle', 'VirtualBox', 'VBoxManage.exe');
    assertPlainDirectory(dirname(this.executable));
    assertPlainFile(this.executable);
    if (!existsSync(this.executable) || !existsSync(config.passwordFile)) throw new Error('[forge:backend-unavailable] Falta VirtualBox o el acceso de la cuenta de prueba.');
    this.guestAccess = ['--username', config.username, '--passwordfile', config.passwordFile];
  }

  private async command(args: readonly string[], timeout: number, signal?: AbortSignal): Promise<string> {
    // The launcher does not inherit provider credentials or executable search overrides.
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData', 'ProgramFiles']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    try {
      const result = await invoke(this.executable, [...args], { timeout, signal, windowsHide: true, env, maxBuffer: 256 * 1024, encoding: 'utf8' });
      return result.stdout;
    } catch (error) {
      signal?.throwIfAborted();
      // Guest stdout/stderr are untrusted and must not become an error or a command on the host.
      const child = error as { killed?: boolean; code?: number | string };
      const detail = child.killed ? ' por tiempo o tamaño de salida' : typeof child.code === 'number' ? ` con código ${child.code}` : '';
      throw new Error(`[forge:virtualbox] Falló la operación ${args[0] ?? 'desconocida'} del clon FORJA${detail}.`);
    }
  }

  private async inspect(timeoutMs = FORGE_VM_INSPECT_TIMEOUT_MS): Promise<Map<string, string>> {
    const vm = parseVBoxInfo(await this.command(['showvminfo', this.config.vmId, '--machinereadable'], timeoutMs));
    if (vm.get('UUID')?.toLowerCase() !== this.config.vmId) throw new Error('[forge:configuration] La identidad de VirtualBox cambió.');
    return vm;
  }

  private async assertCold(): Promise<string> {
    const deadline = performance.now() + FORGE_VM_COLD_CHECK_TIMEOUT_MS;
    const remainingTimeout = (cap: number) => {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining < 1) throw new Error('[forge:isolation] Se agotó el tiempo al verificar el clon.');
      return Math.min(cap, remaining);
    };
    const vm = await this.inspect(remainingTimeout(FORGE_VM_INSPECT_TIMEOUT_MS));
    for (const [attribute, value] of Object.entries(isolationSettings)) {
      if (vm.get(attribute) !== value) throw new Error(`[forge:isolation] El clon no cumple ${attribute}.`);
    }
    for (const [attribute, value] of vm) {
      if (/^SharedFolderName|^USBFilterActive/i.test(attribute) || (/^nic\d+$/.test(attribute) && value !== 'none')) {
        throw new Error('[forge:isolation] El clon tiene un canal de comunicación adicional.');
      }
    }
    if (vm.get('CurrentSnapshotUUID')?.toLowerCase() !== this.config.snapshotId) {
      throw new Error('[forge:isolation] La instantánea activa difiere de la base aprobada.');
    }
    const memory = Number(vm.get('memory'));
    if (!Number.isInteger(memory) || memory < 2048 || memory > 4096) {
      throw new Error('[forge:isolation] El perfil validado del clon admite entre 2048 y 4096 MiB.');
    }
    const configPath = vm.get('CfgFile') ?? '';
    requireLocalPath(configPath);
    const vmDirectory = dirname(configPath);
    assertPlainDirectory(vmDirectory);
    assertPlainFile(configPath);
    const controllers = [...vm].filter(([name]) => /^storagecontrollername\d+$/.test(name)).map(([, name]) => name);
    const disks: string[] = [];
    for (const [key, attachment] of vm) {
      if (!controllers.some(name => key.startsWith(name + '-') && /^\d+-\d+$/.test(key.slice(name.length + 1)))) continue;
      if (attachment !== 'none' && attachment !== 'emptydrive') disks.push(attachment);
    }
    if (disks.length !== 1) throw new Error('[forge:isolation] El clon debe tener un solo disco virtual y carecer de medios externos.');
    let disk: string | undefined = disks[0];
    const chain = new Set<string>();
    while (disk) {
      requireLocalPath(disk);
      if (!inside(vmDirectory, disk) || extname(disk).toLowerCase() !== '.vdi' || chain.has(disk.toLowerCase()) || chain.size >= 8) {
        throw new Error('[forge:isolation] El disco o su base quedan fuera del VDI dedicado.');
      }
      chain.add(disk.toLowerCase());
      assertPlainDirectory(dirname(disk));
      const entry = lstatSync(disk);
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('[forge:isolation] El VDI debe ser un archivo local regular.');
      const medium = await this.command(['showmediuminfo', 'disk', disk], remainingTimeout(FORGE_VM_MEDIUM_INFO_TIMEOUT_MS));
      if (!/^Storage format:\s+VDI\s*$/mi.test(medium)) throw new Error('[forge:isolation] El formato real del disco debe ser VDI.');
      const parent = /^Parent UUID:\s+(\S+)\s*$/mi.exec(medium)?.[1];
      if (parent === 'base') break;
      if (!parent || !uuidPattern.test(parent)) throw new Error('[forge:isolation] No se pudo verificar la cadena del disco virtual.');
      const parentInfo = await this.command(['showmediuminfo', 'disk', parent], remainingTimeout(FORGE_VM_MEDIUM_INFO_TIMEOUT_MS));
      disk = /^Location:\s+(.+?)\s*$/mi.exec(parentInfo)?.[1];
      if (!disk) throw new Error('[forge:isolation] No se pudo localizar el disco base.');
    }
    return vmDirectory;
  }

  private async waitForRam(signal: AbortSignal) {
    const start = performance.now();
    let first = 0;
    let samples: Array<{ at: string; elapsedMs: number; freeBytes: number }> = [];
    while (performance.now() - start < FORGE_VM_RAM_WAIT_TIMEOUT_MS) {
      signal.throwIfAborted();
      const now = performance.now();
      const freeBytes = freemem();
      if (freeBytes < minimumFreeBytes) {
        samples = [];
      } else {
        if (!samples.length) first = now;
        samples.push({ at: new Date().toISOString(), elapsedMs: now - first, freeBytes });
        if (samples.length >= 5 && now - first >= FORGE_VM_RAM_SUSTAINED_MS) return samples;
      }
      const remaining = Math.floor(FORGE_VM_RAM_WAIT_TIMEOUT_MS - (performance.now() - start));
      if (remaining < 1) break;
      await waitAbortably(Math.min(FORGE_VM_RAM_POLL_INTERVAL_MS, remaining), signal);
    }
    throw new Error('[forge:ram] Se necesitan 6 GiB libres durante al menos 45 segundos.');
  }

  private async guest(args: readonly string[], timeout: number, signal: AbortSignal): Promise<string> {
    return this.command(['guestcontrol', this.config.vmId, 'run', ...this.guestAccess, '--profile', '--exe', guestPowerShell,
      '--wait-stdout', '--wait-stderr', '--timeout', String(timeout - FORGE_VM_GUEST_TIMEOUT_MARGIN_MS), '--', '-NoProfile', '-NonInteractive',
      '-ExecutionPolicy', 'Bypass', ...args], timeout, signal);
  }

  private async guestDirectory(signal: AbortSignal): Promise<string> {
    const name = 'ArconteForgeJob-' + randomUUID();
    const deadline = performance.now() + FORGE_VM_GUEST_DIRECTORY_TIMEOUT_MS;
    const remainingMs = () => Math.floor(deadline - performance.now());
    while (remainingMs() > 0) {
      signal.throwIfAborted();
      const inspectTimeout = Math.min(FORGE_VM_INSPECT_TIMEOUT_MS, remainingMs());
      if (inspectTimeout < 1) break;
      const runLevel = Number((await this.inspect(inspectTimeout)).get('GuestAdditionsRunLevel'));
      if (runLevel < 2 || !Number.isFinite(runLevel)) {
        const wait = Math.min(FORGE_VM_GUEST_RUNLEVEL_POLL_MS, remainingMs());
        if (wait < 1) break;
        await waitAbortably(wait, signal);
        continue;
      }
      // Keep Guest Control bootstrap arguments short. Copy the worker as a file.
      const probeTimeout = Math.min(FORGE_VM_GUEST_PROBE_TIMEOUT_MS, remainingMs());
      if (probeTimeout <= FORGE_VM_GUEST_TIMEOUT_MARGIN_MS) break;
      const result = await this.guest(['-EncodedCommand', encodeGuest('$env:LOCALAPPDATA')], probeTimeout, signal).catch(() => '');
      signal.throwIfAborted();
      const expected = /^C:\\Users\\[A-Za-z0-9_.-]+\\AppData\\Local$/i;
      const profile = result.split(/\r?\n/).map(line => line.trim()).find(line => expected.test(line));
      if (profile) {
        const directory = `${profile}\\${name}`;
        await this.command(['guestcontrol', this.config.vmId, 'mkdir', ...this.guestAccess, directory], FORGE_VM_GUEST_MKDIR_TIMEOUT_MS, signal);
        return directory;
      }
      const retryWait = Math.min(FORGE_VM_GUEST_PROFILE_POLL_MS, remainingMs());
      if (retryWait < 1) break;
      await waitAbortably(retryWait, signal);
    }
    throw new Error('[forge:guest] La cuenta del clon no respondió.');
  }

  private workerScript(): string {
    return `
      $ErrorActionPreference = 'Stop'
      $ProgressPreference = 'SilentlyContinue'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
      $principal = New-Object Security.Principal.WindowsPrincipal($identity)
      $groups = @(& 'C:\\Windows\\System32\\whoami.exe' /groups /fo csv /nh)
      if ($LASTEXITCODE -ne 0 -or $groups.Count -eq 0) { throw 'Grupos de la cuenta no verificados' }
      if ([guid](Get-CimInstance Win32_ComputerSystemProduct).UUID -ne [guid]'${this.config.vmId}' -or
          $env:USERNAME -ine '${this.config.username}' -or
          $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
          $groups -match '"S-1-5-32-544"') { throw 'Identidad incorrecta' }
      Set-Location -LiteralPath $PSScriptRoot
      & '.\\module.ps1'
    `;
  }

  private async restoreAfterShutdown(): Promise<void> {
    // VirtualBox can report poweroff before releasing its machine session lock.
    const deadline = performance.now() + FORGE_VM_RESTORE_AFTER_SHUTDOWN_TIMEOUT_MS;
    const remainingMs = () => Math.floor(deadline - performance.now());
    for (let attempt = 0; ; attempt += 1) {
      const restoreTimeout = Math.min(FORGE_VM_SNAPSHOT_RESTORE_TIMEOUT_MS, remainingMs());
      if (restoreTimeout < 1) {
        throw new Error('[forge:cleanup] Se agotó el tiempo al restaurar la instantánea del clon.');
      }
      try {
        await this.command(['snapshot', this.config.vmId, 'restore', this.config.snapshotId], restoreTimeout);
        return;
      } catch (error) {
        const inspectTimeout = Math.min(FORGE_VM_INSPECT_TIMEOUT_MS, remainingMs());
        if (attempt === 5 || inspectTimeout < 1 || (await this.inspect(inspectTimeout)).get('VMState') !== 'poweroff') throw error;
        const retryDelay = Math.min(FORGE_VM_RESTORE_RETRY_DELAY_MS, remainingMs());
        if (retryDelay < 1) throw error;
        await sleep(retryDelay);
      }
    }
  }

  async execute(work: ForgeGuestWork, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const vmDirectory = await this.assertCold();
    const lockPath = join(vmDirectory, '.arconte-forge.lock');
    let lock: number;
    try {
      lock = openSync(lockPath, 'wx');
    } catch {
      throw new Error('[forge:lock] No se pudo adquirir el bloqueo exclusivo del clon. Revisa su estado.');
    }
    let bootAttempted = false;
    let reusable = false;
    let working: string | undefined;
    try {
      signal.throwIfAborted();
      await this.command(['snapshot', this.config.vmId, 'restore', this.config.snapshotId], FORGE_VM_SNAPSHOT_RESTORE_TIMEOUT_MS);
      if (await this.assertCold() !== vmDirectory) throw new Error('[forge:isolation] La ubicación del clon cambió.');
      const ram = await this.waitForRam(signal);
      const lastSampleAt = performance.now();
      const lastElapsed = ram.at(-1)!.elapsedMs;
      let ramDropped = false;
      const sampleBeforeBoot = () => {
        const freeBytes = freemem();
        ram.push({ at: new Date().toISOString(), elapsedMs: lastElapsed + performance.now() - lastSampleAt, freeBytes });
        if (freeBytes < minimumFreeBytes) ramDropped = true;
      };
      const monitor = setInterval(sampleBeforeBoot, FORGE_VM_RAM_MONITOR_INTERVAL_MS);
      try {
        if (await this.assertCold() !== vmDirectory || (await this.command(['list', 'runningvms'], FORGE_VM_LIST_RUNNING_TIMEOUT_MS)).trim()) {
          throw new Error('[forge:isolation] Cambió el estado antes de arrancar.');
        }
        sampleBeforeBoot();
      } finally {
        clearInterval(monitor);
      }
      if (ramDropped) throw new Error('[forge:ram] La RAM bajó de 6 GiB en la comprobación final.');
      signal.throwIfAborted();
      this.observe?.({ stage: 'boot', ram });
      signal.throwIfAborted();
      bootAttempted = true;
      await this.command(['startvm', this.config.vmId, '--type', 'headless'], FORGE_VM_STARTVM_TIMEOUT_MS);
      const directory = await this.guestDirectory(signal);
      const stateDirectory = join(this.dataRoot, 'forge');
      mkdirSync(stateDirectory, { recursive: true });
      assertPlainDirectory(stateDirectory);
      working = mkdtempSync(join(stateDirectory, `vm-job-${process.pid}-`));
      writeFileSync(join(working, 'module.ps1'), '\uFEFF' + work.script, { flag: 'wx' });
      writeFileSync(join(working, 'payload.json'), JSON.stringify({ inputBase64: work.inputBase64, resources: work.resources }), { flag: 'wx' });
      writeFileSync(join(working, 'runner.ps1'), this.workerScript(), { flag: 'wx' });
      for (const name of jobFiles) {
        await this.command(['guestcontrol', this.config.vmId, 'copyto', ...this.guestAccess, join(working, name), `${directory}\\${name}`], FORGE_VM_GUEST_COPY_TIMEOUT_MS, signal);
      }
      this.observe?.({ stage: 'module', guestDirectory: directory });
      const output = await this.guest(['-File', `${directory}\\runner.ps1`], FORGE_VM_RUNNER_TIMEOUT_MS, signal);
      markForgeGuestOutput();
      return output;
    } finally {
      try {
        if (bootAttempted) {
          const state = await this.inspect().catch(() => null);
          if (state?.get('VMState') !== 'poweroff') {
            await this.command(['controlvm', this.config.vmId, 'poweroff'], FORGE_VM_POWEROFF_TIMEOUT_MS);
          }
          await this.restoreAfterShutdown();
          if (await this.assertCold() !== vmDirectory) throw new Error('[forge:cleanup] Cambió la ubicación del clon.');
          this.observe?.({ stage: 'restored' });
        }
        reusable = true;
      } catch (error) {
        throw new ForgeVirtualBoxCleanupError(error);
      } finally {
        try {
          if (working && !removeForgeJob(working)) throw new Error('Contenido temporal inesperado.');
        } catch (error) {
          reusable = false;
          throw new ForgeVirtualBoxCleanupError(error);
        } finally {
          closeSync(lock);
          if (reusable) unlinkSync(lockPath);
        }
      }
    }
  }
}
