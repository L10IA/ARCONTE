import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { terminateCliProcessTree } from '../../agents/src/process-tree.ts';
import {
  ProcessContainmentError,
  type ContainedProcessReceipt,
  type ContainmentNetworkPolicy,
  type ContainmentProbeResult,
  type NetworkPolicyEvaluation,
  type RunContainedProcessInput,
} from '../../contracts/src/process-containment.ts';
import { clampText, serializeWithinLimit } from './bounded-json-store.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  buildCleanChildEnv,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';
import { findUserNode, NODE_NOT_FOUND } from './user-node.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 128 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 60_000;
const SAFE_ENV_KEYS = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec'];
// El registro guarda una copia recortada de cada salida: quien llama recibe la salida completa,
// pero el archivo de recibos no puede crecer hasta superar el tope con el que se lee.
const MAX_STORED_OUTPUT_CHARS = 64 * 1024;
// Con proxy bloqueado, el loopback se exceptúa solo cuando la política lo permite.
const LOOPBACK_NO_PROXY = 'localhost,127.0.0.1,::1,[::1]';
const GRANDCHILD_EXIT_WAIT_MS = 6000;

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Solo ESRCH confirma la ausencia. Un fallo de permisos o de consulta no prueba el cierre.
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

async function waitForProcessExit(pid: number, maxWaitMs: number): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (isProcessAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  return true;
}

interface ProcessContainmentStoreState {
  schemaVersion: 1;
  runs: ContainedProcessReceipt[];
  probes: ContainmentProbeResult[];
}

function sha256Buffer(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function isPrivateOrLinkLocalIp(host: string): boolean {
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) return true;
  return false;
}

export function evaluateNetworkDestination(
  policy: ContainmentNetworkPolicy,
  targetHostOrUrl: string,
  allowedHosts: readonly string[] = [],
): NetworkPolicyEvaluation {
  const trimmed = targetHostOrUrl.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    return { allowed: false, reason: 'Destino de red inválido.' };
  }
  let host: string;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { allowed: false, reason: 'URL de red malformada.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { allowed: false, reason: `Esquema no permitido: ${parsed.protocol}` };
    }
    if (parsed.username || parsed.password) {
      return { allowed: false, reason: 'No se permiten credenciales incrustadas en URL.' };
    }
    host = normalizeHost(parsed.hostname);
  } else {
    host = normalizeHost(trimmed.split('/')[0] ?? trimmed);
  }
  if (!host) {
    return { allowed: false, reason: 'Host vacío.' };
  }
  if (policy === 'deny-all') {
    return { allowed: false, reason: `Política deny-all bloquea acceso a ${host}.`, normalizedHost: host };
  }
  if (policy === 'loopback-only') {
    return isLoopbackHost(host)
      ? { allowed: true, reason: `Loopback autorizado: ${host}`, normalizedHost: host }
      : { allowed: false, reason: `Política loopback-only bloquea host externo: ${host}`, normalizedHost: host };
  }
  if (isPrivateOrLinkLocalIp(host)) {
    return { allowed: false, reason: `Host privado o link-local bloqueado: ${host}`, normalizedHost: host };
  }
  const normalizedAllowed = new Set(allowedHosts.map(normalizeHost).filter(Boolean));
  if (!normalizedAllowed.has(host)) {
    return { allowed: false, reason: `Host fuera de allowlist: ${host}`, normalizedHost: host };
  }
  return { allowed: true, reason: `Host autorizado en allowlist: ${host}`, normalizedHost: host };
}

// Banderas cuyo valor es un secreto aunque vaya en el argumento siguiente (`--password valor`).
// La redacción por patrón solo reconoce pares con «=» o «:» dentro del mismo texto.
const SENSITIVE_FLAG_RE =
  /^--?(?:[a-z0-9]+[-_])*(?:password|passwd|pass|pwd|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|key|auth|authorization|bearer|credentials?|cookie)$/i;

function redactCommandArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    const previous = index > 0 ? args[index - 1]! : '';
    if (SENSITIVE_FLAG_RE.test(previous) && !arg.startsWith('-')) return '[REDACTED:flag-value]';
    return redactSensitiveText(arg);
  });
}

export class ProcessContainmentService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly sandboxesDir: string;
  readonly statePath: string;
  private readonly now: () => Date;
  private readonly findNode: () => string | null;

  constructor(dataRoot: string, options: { now?: () => Date; findNode?: () => string | null } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new ProcessContainmentError('invalid-input', 'ProcessContainmentService requiere dataRoot local absoluto.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'process-containment');
    this.sandboxesDir = join(this.baseDir, 'sandboxes');
    this.statePath = join(this.baseDir, 'receipts-v1.json');
    this.now = options.now ?? (() => new Date());
    this.findNode = options.findNode ?? findUserNode;
  }

  private loadState(): ProcessContainmentStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, runs: [], probes: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as ProcessContainmentStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.runs) || !Array.isArray(parsed.probes)) {
      throw new ProcessContainmentError('invalid-state', 'Registro de ProcessContainmentService corrupto.');
    }
    return parsed;
  }

  private saveState(state: ProcessContainmentStoreState): void {
    ensurePlainDirectory(this.baseDir);
    let json: string;
    try {
      // Es un registro de ejecuciones: si no cabe, se retira lo más antiguo y se conserva lo reciente.
      json = serializeWithinLimit(state, MAX_STORE_BYTES, current => {
        if (current.runs.length > 1) {
          current.runs.shift();
          return true;
        }
        if (current.probes.length > 1) {
          current.probes.shift();
          return true;
        }
        return false;
      });
    } catch {
      throw new ProcessContainmentError('invalid-state', 'El recibo no cabe en el registro de ProcessContainmentService.');
    }
    writeBytesAtomic(this.statePath, json);
  }

  async runContainedProcess(input: RunContainedProcessInput): Promise<ContainedProcessReceipt> {
    return this.runContained(input, process.env);
  }

  private async runContained(input: RunContainedProcessInput, baseEnv: NodeJS.ProcessEnv,
    onTaskkillResult?: (result:string|number)=>void): Promise<ContainedProcessReceipt> {
    if (!input.projectId.trim() || !input.executable.trim()) {
      throw new ProcessContainmentError('invalid-input', 'projectId y executable son obligatorios.');
    }
    if (!isLocalAbsolutePath(input.workspaceRoot)) {
      throw new ProcessContainmentError('path-rejected', 'workspaceRoot debe ser una ruta local absoluta.');
    }
    const workspaceRoot = resolve(input.workspaceRoot);
    assertNoSymlinkSegments(workspaceRoot);

    const args = (input.args ?? []).map(arg => {
      if (typeof arg !== 'string' || /[\0\r\n]/.test(arg)) {
        throw new ProcessContainmentError('invalid-input', 'Argumento contiene caracteres prohibidos.');
      }
      return arg;
    });

    for (const target of input.declaredNetworkTargets ?? []) {
      const evalRes = evaluateNetworkDestination(input.networkPolicy, target, input.allowedHosts);
      if (!evalRes.allowed) {
        throw new ProcessContainmentError('boundary-violation', evalRes.reason);
      }
    }

    const runId = `ctr-${randomUUID().slice(0, 12)}`;
    ensurePlainDirectory(this.sandboxesDir);
    const sandboxEnvDir = join(this.sandboxesDir, runId);
    const appDataDir = join(sandboxEnvDir, 'AppData', 'Roaming');
    const localAppDataDir = join(sandboxEnvDir, 'AppData', 'Local');
    const tempDir = join(sandboxEnvDir, 'Temp');
    mkdirSync(appDataDir, { recursive: true });
    mkdirSync(localAppDataDir, { recursive: true });
    mkdirSync(tempDir, { recursive: true });

    const proxyBlockEnv: Record<string, string> =
      input.networkPolicy === 'allowlist'
        ? {}
        : {
            HTTP_PROXY: 'http://127.0.0.1:0',
            HTTPS_PROXY: 'http://127.0.0.1:0',
            ALL_PROXY: 'http://127.0.0.1:0',
            NO_PROXY: input.networkPolicy === 'loopback-only' ? LOOPBACK_NO_PROXY : '',
          };

    const childEnv = buildCleanChildEnv({
      allowedKeys: SAFE_ENV_KEYS,
      baseEnv,
      extraEnv: {
        HOME: sandboxEnvDir,
        USERPROFILE: sandboxEnvDir,
        APPDATA: appDataDir,
        LOCALAPPDATA: localAppDataDir,
        TEMP: tempDir,
        TMP: tempDir,
        ARCONTE_CONTAINED: '1',
        ARCONTE_NETWORK_POLICY: input.networkPolicy,
        ...proxyBlockEnv,
      },
    });

    const maxOutputBytes = Math.min(Math.max(1024, input.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES), 1024 * 1024);
    const timeoutMs = Math.min(Math.max(100, input.timeoutMs ?? DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS);
    const startedAt = this.now().toISOString();

    let outcome: {
      status: 'completed' | 'failed' | 'timed-out';
      exitCode: number | null;
      stdout: string;
      stderr: string;
      truncated: boolean;
    };

    try {
      outcome = await new Promise(resolveRun => {
        const child = spawn(input.executable, args, {
          cwd: workspaceRoot,
          shell: false,
          windowsHide: true,
          env: childEnv,
        });

        let stdoutBytes = 0;
        let stderrBytes = 0;
        let truncated = false;
        let timedOut = false;
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];

        const timer = setTimeout(() => {
          timedOut = true;
          terminateCliProcessTree(child, onTaskkillResult ? {onTaskkillResult} : {});
        }, timeoutMs);
        timer.unref?.();

        child.stdout?.on('data', (chunk: Buffer) => {
          if (stdoutBytes >= maxOutputBytes) {
            truncated = true;
            return;
          }
          const slice = chunk.subarray(0, maxOutputBytes - stdoutBytes);
          if (slice.length < chunk.length) truncated = true;
          stdoutChunks.push(slice);
          stdoutBytes += slice.length;
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderrBytes >= maxOutputBytes) {
            truncated = true;
            return;
          }
          const slice = chunk.subarray(0, maxOutputBytes - stderrBytes);
          if (slice.length < chunk.length) truncated = true;
          stderrChunks.push(slice);
          stderrBytes += slice.length;
        });

        child.on('error', err => {
          clearTimeout(timer);
          resolveRun({
            status: 'failed',
            exitCode: null,
            stdout: redactSensitiveText(Buffer.concat(stdoutChunks).toString('utf8')),
            stderr: redactSensitiveText(`${Buffer.concat(stderrChunks).toString('utf8')}\n${err.message}`.trim()),
            truncated,
          });
        });

        child.on('close', code => {
          clearTimeout(timer);
          resolveRun({
            status: timedOut ? 'timed-out' : code === 0 ? 'completed' : 'failed',
            exitCode: code,
            stdout: redactSensitiveText(Buffer.concat(stdoutChunks).toString('utf8')),
            stderr: redactSensitiveText(Buffer.concat(stderrChunks).toString('utf8')),
            truncated,
          });
        });
      });
    } finally {
      try {
        rmSync(sandboxEnvDir, { recursive: true, force: true });
      } catch {
        // Mejor esfuerzo: el sandbox temporal ya no contiene secretos
      }
    }

    const finishedAt = this.now().toISOString();
    const evidenceSha256 = sha256Buffer(
      Buffer.from(
        JSON.stringify({
          runId,
          projectId: input.projectId,
          networkPolicy: input.networkPolicy,
          status: outcome.status,
          exitCode: outcome.exitCode,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
        }),
        'utf8',
      ),
    );

    const receipt: ContainedProcessReceipt = {
      runId,
      projectId: input.projectId,
      workspaceRoot,
      executable: redactSensitiveText(input.executable),
      args: redactCommandArgs(args),
      networkPolicy: input.networkPolicy,
      status: outcome.status,
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      truncated: outcome.truncated,
      sandboxEnvDir,
      evidenceSha256,
      startedAt,
      finishedAt,
    };

    const state = this.loadState();
    state.runs.push({
      ...receipt,
      stdout: clampText(receipt.stdout, MAX_STORED_OUTPUT_CHARS),
      stderr: clampText(receipt.stderr, MAX_STORED_OUTPUT_CHARS),
    });
    this.saveState(state);
    return structuredClone(receipt);
  }

  async runContainmentProbe(input: { projectId: string; workspaceRoot: string }): Promise<ContainmentProbeResult> {
    const node = this.findNode();
    if (!node) throw new ProcessContainmentError('execution-failed', NODE_NOT_FOUND);
    const details: string[] = [];
    const workspaceRoot = resolve(input.workspaceRoot);

    // 1. Sonda de credenciales y entorno aislado. El secreto de prueba viaja en una copia del
    // entorno: no se toca process.env, que comparten las demás tareas del proceso principal.
    let credentialBoundaryPassed = false;
    let proxyEnvIsolated = false;
    const envProbe = await this.runContained(
      {
        projectId: input.projectId,
        workspaceRoot,
        executable: node,
        args: [
          '-e',
          'const p = require("node:path"); console.log(JSON.stringify({ hasSecret: Boolean(process.env.ARCONTE_TEST_PARENT_SECRET), profileLeaf: p.basename(process.env.USERPROFILE || ""), parentLeaf: p.basename(p.dirname(process.env.USERPROFILE || "")), httpsProxy: process.env.HTTPS_PROXY || "" }))',
        ],
        networkPolicy: 'deny-all',
        timeoutMs: 5000,
      },
      { ...process.env, ARCONTE_TEST_PARENT_SECRET: 'parent-secret-must-not-leak' },
    );
    try {
      const parsed = JSON.parse(envProbe.stdout.trim()) as {
        hasSecret: boolean;
        profileLeaf: string;
        parentLeaf: string;
        httpsProxy: string;
      };
      credentialBoundaryPassed =
        envProbe.status === 'completed' &&
        !parsed.hasSecret &&
        parsed.profileLeaf.startsWith('ctr-') &&
        parsed.parentLeaf === 'sandboxes';
      proxyEnvIsolated = parsed.httpsProxy === 'http://127.0.0.1:0';
    } catch {
      // Una salida que no se puede leer cuenta como frontera no demostrada.
    }
    details.push(`Credenciales aisladas=${credentialBoundaryPassed}; proxy bloqueado=${proxyEnvIsolated}`);

    // 2. Frontera de archivos: se comprueba la política de rutas, no una barrera sobre el proceso hijo.
    const outsideBlocked = !isPathWithinRoot(workspaceRoot, resolve(workspaceRoot, '..', 'outside.txt'));
    const gitBlocked = isSensitiveProjectPath('.git/config');
    const fileBoundaryPassed = outsideBlocked && gitBlocked;
    details.push(
      `Frontera archivos=${fileBoundaryPassed} (política de rutas: outsideBlocked=${outsideBlocked}, gitBlocked=${gitBlocked}; no medida sobre el proceso hijo)`,
    );

    // 3. Árbol de procesos: el hijo informa el PID de un nieto durmiente y, tras vencer el tiempo,
    // se comprueba por PID que ese nieto ya no existe. El nieto se lanza separado (detached): uno
    // corriente muere solo al morir su padre y la sonda aprobaría sin que la terminación de árbol funcione.
    let treeCommand = 'sin confirmar';
    const treeProbe = await this.runContained(
      {
        projectId: input.projectId,
        workspaceRoot,
        executable: node,
        args: [
          '-e',
          'const { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", "setTimeout(()=>{}, 30000)"], { stdio: "ignore", detached: true, windowsHide: true }); console.log(String(g.pid)); setTimeout(()=>{}, 30000);',
        ],
        networkPolicy: 'deny-all',
        timeoutMs: 2500,
      },
      process.env,
      result => { treeCommand=String(result); },
    );
    const grandchildPid = Number.parseInt(treeProbe.stdout.trim(), 10);
    let grandchildExited = false;
    if (Number.isInteger(grandchildPid) && grandchildPid > 0) {
      grandchildExited = await waitForProcessExit(grandchildPid, GRANDCHILD_EXIT_WAIT_MS);
      // El testigo termina solo a los 30 s. No enviar una señal tardía a un PID que podría haberse reutilizado.
    }
    const processTreeBoundaryPassed = treeProbe.status === 'timed-out' && grandchildExited;
    details.push(
      Number.isInteger(grandchildPid) && grandchildPid > 0
        ? `Terminación de árbol=${processTreeBoundaryPassed} (${treeProbe.status}; nieto ${grandchildPid} terminado=${grandchildExited}; taskkill=${treeCommand})`
        : `Terminación de árbol=false (${treeProbe.status}; el hijo no informó el PID del nieto y no se pudo medir)`,
    );

    // 4. Frontera de red: se comprueba la política declarada y las variables de proxy del hijo.
    // No se mide ninguna conexión: un programa que ignore el proxy conserva la red del usuario.
    const extBlocked = !evaluateNetworkDestination('deny-all', 'https://example.com').allowed;
    const loopbackBlockedOnDenyAll = !evaluateNetworkDestination('deny-all', 'http://127.0.0.1:8080').allowed;
    const networkBoundaryPassed = extBlocked && loopbackBlockedOnDenyAll && proxyEnvIsolated;
    details.push(`Frontera red=${networkBoundaryPassed} (política declarada y variables de proxy; no se midió ninguna conexión)`);

    const result: ContainmentProbeResult = {
      probeId: `probe-${randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      workspaceRoot,
      backend: 'windows-isolated-env-and-process-tree',
      credentialBoundaryPassed,
      fileBoundaryPassed,
      processTreeBoundaryPassed,
      networkBoundaryPassed,
      allPassed: credentialBoundaryPassed && fileBoundaryPassed && processTreeBoundaryPassed && networkBoundaryPassed,
      details,
      declaredLimits: [
        'Aísla entorno, perfil HOME/APPDATA, variables proxy y árbol de procesos hijos con taskkill /T /F.',
        'La contención fuerte a nivel kernel/firewall para binarios nativos arbitrarios no confiables requiere AppContainer o clon VM desechable.',
        'Las fronteras de archivos y de red de esta sonda verifican la política declarada, no una barrera del sistema operativo: el proceso contenido conserva el acceso a archivos y a red del usuario.',
      ],
      createdAt: this.now().toISOString(),
    };

    const state = this.loadState();
    state.probes.push(result);
    this.saveState(state);
    return structuredClone(result);
  }

  listRuns(projectId?: string): ContainedProcessReceipt[] {
    return structuredClone(this.loadState().runs.filter(r => !projectId || r.projectId === projectId));
  }

  listProbes(projectId?: string): ContainmentProbeResult[] {
    return structuredClone(this.loadState().probes.filter(p => !projectId || p.projectId === projectId));
  }
}
