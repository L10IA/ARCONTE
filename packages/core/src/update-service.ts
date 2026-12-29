import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readdirSync, renameSync, rmdirSync, rmSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { UpdateChoice, UpdatePhase, UpdateProblem, UpdateState } from '../../contracts/src/desktop-update.ts';
import type { SignedUpdateManifest } from '../../contracts/src/updater.ts';
import type { ContinuityBackupService } from './continuity-backup-service.ts';
import { verifyUpdateNotice } from './local-update-notice.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';
import { UPDATE_ARTIFACT, UPDATE_MANIFEST_URL, updateArtifactUrl } from './update-channel.ts';
import { compareSemver, VerifiedUpdaterService } from './verified-updater-service.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOTICE_LIMIT = 32 * 1024;
const SPARE_BYTES = 200 * 1024 * 1024;

export interface UpdateResponse { status: number; body: AsyncIterable<Uint8Array> }

export interface UpdateServiceOptions {
  dataRoot: string;
  currentVersion: string;
  keys: readonly string[];
  choice: { get(): UpdateChoice; set(value: UpdateChoice): void };
  /** Única salida a la red. Rechaza los destinos ajenos al canal. */
  open(url: string, signal: AbortSignal): Promise<UpdateResponse>;
  freeBytes(): number;
  /** Nombres del trabajo que se perdería al cerrar. */
  busy(): string[];
  backup(label: string): Promise<void>;
  /** Pide el cierre ordenado. Devuelve false si la persona lo cancela. */
  quit(): boolean;
  /** Abre el instalador ya comprobado. Devuelve false si Windows no lo inició. */
  launch(path: string): boolean;
  changed(state: UpdateState): void;
  now?(): Date;
  stallMs?: number;
}

interface Kept {
  lastCheck?: { at: string; result: 'current' | 'available' | 'failed' };
  later?: { version: string; at: string };
  pending?: { version: string };
  /** La versión más alta que llegó firmada. */
  seen?: string;
}

class UpdateFailure extends Error {
  readonly problem: UpdateProblem;
  constructor(problem: UpdateProblem) { super(problem); this.problem = problem; }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isStable = (value: unknown): value is string => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value);

/** Un fallo del disco local no dice nada sobre la firma del archivo. */
const localFailure = (error: unknown) =>
  new UpdateFailure((error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC' ? 'space' : 'files');

function readKept(raw: unknown): Kept {
  if (!isRecord(raw)) return {};
  const kept: Kept = {};
  const { lastCheck, later, pending, seen } = raw;
  if (isRecord(lastCheck) && isDate(lastCheck.at) && ['current', 'available', 'failed'].includes(String(lastCheck.result))) {
    kept.lastCheck = { at: lastCheck.at, result: lastCheck.result as 'current' };
  }
  if (isRecord(later) && isDate(later.at) && isStable(later.version)) kept.later = { version: later.version, at: later.at };
  if (isRecord(pending) && isStable(pending.version)) kept.pending = { version: pending.version };
  if (isStable(seen)) kept.seen = seen;
  return kept;
}

/**
 * Busca, descarga y entrega una versión nueva de ARCONTE. Solo para Main.
 * Nada sale a la red sin el permiso de la persona o sin que ella pulse un botón, y nada se
 * abre sin una firma válida. Quien instala, y vuelve atrás si algo falla, es el instalador.
 */
export class UpdateService {
  private readonly options: UpdateServiceOptions;
  private readonly folder: string;
  private readonly download: string;
  private kept: Kept = {};
  private phase: UpdatePhase = 'idle';
  private offer?: { manifest: SignedUpdateManifest; key: string };
  private progress?: { received: number; total: number };
  private problem?: UpdateProblem;
  private outcome?: UpdateState['outcome'];
  private busyWith: string[] = [];
  private armed = false;
  private work?: Promise<void>;
  private abort?: AbortController;
  private timer?: ReturnType<typeof setInterval>;

  constructor(options: UpdateServiceOptions) {
    this.options = options;
    this.folder = join(options.dataRoot, 'updates');
    this.download = join(this.folder, 'download');
  }

  state(): UpdateState {
    const { later, lastCheck } = this.kept;
    const manifest = this.offer?.manifest;
    const waited = later ? this.now() - Date.parse(later.at) : -1;
    return {
      configured: this.options.keys.length > 0,
      choice: this.options.choice.get(),
      currentVersion: this.options.currentVersion,
      phase: this.phase,
      ...(lastCheck && { lastCheck: { ...lastCheck } }),
      ...(manifest && { available: { version: manifest.version, sizeBytes: manifest.artifactSizeBytes } }),
      postponed: Boolean(manifest && later?.version === manifest.version && waited >= 0 && waited < DAY),
      ...(this.progress && { progress: { ...this.progress } }),
      busyWith: [...this.busyWith],
      ...(this.problem && { problem: this.problem }),
      ...(this.outcome && { outcome: { ...this.outcome } }),
    };
  }

  /** Lee lo guardado y dice cómo terminó la última instalación. No sale a la red. */
  start(): void {
    if (!this.options.keys.length) return;
    try {
      this.kept = readKept(JSON.parse(this.read('state-v1.json').toString('utf8')));
    } catch { this.kept = {}; }
    try {
      const notice = verifyUpdateNotice(this.read('latest.json'), this.channel);
      if (notice.status === 'available') this.offer = notice;
    } catch { /* Todavía no hay aviso. */ }
    const pending = this.kept.pending;
    if (pending) {
      const updated = compareSemver(this.options.currentVersion, pending.version) >= 0;
      this.outcome = { result: updated ? 'updated' : 'incomplete', version: pending.version };
      delete this.kept.pending;
      this.keep();
    }
    if (!this.offer) {
      // La versión anunciada ya está instalada o su aviso caducó: ni se anuncia ni se conserva.
      if (this.kept.lastCheck?.result === 'available') delete this.kept.lastCheck;
      try { this.clean(true); } catch { /* Se limpiará en la próxima descarga. */ }
    }
    this.timer = setInterval(() => { void this.tick(); }, HOUR);
    this.timer.unref();
    this.changed();
  }

  /** Comprobación periódica: una al día, o una por hora mientras no haya conexión. */
  async tick(): Promise<void> {
    // El instalador que abrió esta versión seguía en marcha al arrancar: ahora ya se puede borrar.
    if (!this.offer && this.phase === 'idle') { try { this.clean(true); } catch { /* Más tarde. */ } }
    if (this.options.choice.get() !== 'on') return;
    const last = this.kept.lastCheck;
    const since = last ? this.now() - Date.parse(last.at) : Infinity;
    if (since >= 0 && since < (last?.result === 'failed' ? HOUR : DAY)) return;
    await this.check();
  }

  /** Lanza un error si la respuesta no se pudo guardar: entonces tampoco busca. */
  choose(choice: 'on' | 'off'): Promise<void> {
    this.options.choice.set(choice);
    this.changed();
    return choice === 'on' ? this.check() : Promise.resolve();
  }

  /** Con permiso permanente o porque la persona acaba de pulsar «Buscar ahora». */
  check(): Promise<void> {
    if (this.phase !== 'idle') return this.work ?? Promise.resolve();
    return this.run(async signal => {
      this.enter('checking');
      let result: 'current' | 'available' | 'failed' = 'failed';
      try {
        const parts: Uint8Array[] = [];
        await this.receive(UPDATE_MANIFEST_URL, NOTICE_LIMIT, signal, chunk => { parts.push(chunk); });
        const bytes = Buffer.concat(parts);
        const notice = verifyUpdateNotice(bytes, this.channel);
        const { seen } = this.kept;
        // Un aviso anterior al último visto es uno repetido: no sustituye a nada ni dice «al día».
        if ((notice.status === 'available' || notice.status === 'not-newer') &&
          !(seen && compareSemver(notice.manifest.version, seen) < 0)) {
          ensurePlainDirectory(this.folder);
          writeBytesAtomic(join(this.folder, 'latest.json'), bytes);
          this.kept.seen = notice.manifest.version;
          this.offer = notice.status === 'available' ? notice : undefined;
          result = notice.status === 'available' ? 'available' : 'current';
        }
      } catch { /* Sin conexión o sin una respuesta válida: «No se pudo comprobar». */ }
      this.kept.lastCheck = { at: new Date(this.now()).toISOString(), result };
      this.keep();
    });
  }

  /** Descarga si hace falta, comprueba, respalda y pide el cierre. */
  update(): Promise<void> {
    if (this.phase !== 'idle' && this.phase !== 'ready') return this.work ?? Promise.resolve();
    const offer = this.offer;
    if (!offer || !this.options.keys.length) return Promise.resolve();
    return this.run(async signal => {
      // Un aviso caducado desde que se encontró no justifica descargar nada.
      try { this.checker(offer).verifyManifest(offer.manifest); } catch { throw new UpdateFailure('verification'); }
      if (!this.launchable(offer)) await this.fetchInstaller(offer, signal);
      signal.throwIfAborted();
      if (this.waits()) return 'ready';
      this.enter('preparing');
      try { await this.options.backup(`Antes de actualizar a ${offer.manifest.version}`); }
      catch { this.problem = 'backup'; return 'ready'; }
      // Lo mismo que se exigirá al abrirlo: si no se va a poder, ARCONTE no se cierra.
      if (!this.launchable(offer)) {
        this.clean(false);
        throw new UpdateFailure('verification');
      }
      if (this.waits()) return 'ready';
      this.kept.pending = { version: offer.manifest.version };
      // Se guarda antes de cerrar: si el equipo se apaga a mitad, la próxima vez se explica.
      this.keep();
      this.armed = true;
      this.enter('closing');
      if (this.options.quit()) return 'closing';
      this.release();
      return 'ready';
    });
  }

  cancel(): void { if (this.phase === 'downloading') this.abort?.abort(); }

  later(): void {
    if (!this.offer) return;
    this.kept.later = { version: this.offer.manifest.version, at: new Date(this.now()).toISOString() };
    this.keep();
    this.changed();
  }

  dismiss(): void {
    this.outcome = undefined;
    this.problem = undefined;
    this.changed();
  }

  /** La persona canceló el cierre: un cierre posterior ya no abre el instalador. */
  disarm(): void {
    if (!this.armed) return;
    this.release();
    this.phase = 'ready';
    this.changed();
  }

  /** Última acción antes de salir, con los servicios y la Barra ya cerrados. */
  launchPending(): 'none' | 'launched' | 'failed' {
    if (!this.armed || !this.offer) return 'none';
    this.armed = false;
    try {
      return this.launchable(this.offer) && this.options.launch(join(this.download, UPDATE_ARTIFACT)) ? 'launched' : 'failed';
    } catch { return 'failed'; }
  }

  /** Versión de la que se pueden abrir las notas: la anunciada o la recién instalada. */
  get version(): string | undefined { return this.offer?.manifest.version ?? this.outcome?.version; }

  dispose(): void {
    clearInterval(this.timer);
    this.abort?.abort();
  }

  private get channel() {
    return { currentVersion: this.options.currentVersion, pinnedPublicKeys: this.options.keys };
  }

  private now(): number { return (this.options.now?.() ?? new Date()).getTime(); }

  private read(name: string): Buffer {
    return readBoundedFileByFd(join('updates', name), NOTICE_LIMIT, { projectRoot: this.options.dataRoot });
  }

  private keep(): void {
    try {
      ensurePlainDirectory(this.folder);
      writeBytesAtomic(join(this.folder, 'state-v1.json'), JSON.stringify(this.kept, null, 2) + '\n');
    } catch { /* Perder la fecha solo adelanta la próxima comprobación. */ }
  }

  private changed(): void { this.options.changed(this.state()); }

  private enter(phase: UpdatePhase): void {
    this.phase = phase;
    this.changed();
  }

  private release(): void {
    this.armed = false;
    delete this.kept.pending;
    this.keep();
  }

  private waits(): boolean {
    this.busyWith = this.options.busy();
    return this.busyWith.length > 0;
  }

  private run(task: (signal: AbortSignal) => Promise<UpdatePhase | void>): Promise<void> {
    if (!this.options.keys.length) return Promise.resolve();
    const abort = this.abort = new AbortController();
    this.problem = undefined;
    this.busyWith = [];
    const work = (async () => {
      let next: UpdatePhase = 'idle';
      try {
        next = await task(abort.signal) ?? 'idle';
      } catch (error) {
        if (!abort.signal.aborted) this.problem = (error instanceof UpdateFailure ? error : localFailure(error)).problem;
      }
      this.progress = undefined;
      this.work = undefined;
      // `disarm` puede llegar dentro del propio cierre: entonces ya no se está cerrando.
      this.enter(next === 'closing' && !this.armed ? 'ready' : next);
    })();
    this.work = work;
    return work;
  }

  /** Recibe como mucho `limit` bytes y corta si la conexión se detiene. */
  private async receive(url: string, limit: number, signal: AbortSignal, take: (chunk: Uint8Array) => void): Promise<number> {
    const stall = new AbortController();
    const both = AbortSignal.any([signal, stall.signal]);
    const stopped = Promise.withResolvers<never>();
    stopped.promise.catch(() => {});
    both.addEventListener('abort', () => stopped.reject(new UpdateFailure('network')), { once: true });
    if (both.aborted) throw new UpdateFailure('network');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(), this.options.stallMs ?? 30_000);
    };
    let received = 0;
    try {
      alive();
      const response = await Promise.race([this.options.open(url, both), stopped.promise]);
      if (response.status !== 200) throw new UpdateFailure('network');
      const reader = response.body[Symbol.asyncIterator]();
      try {
        for (;;) {
          const part = await Promise.race([reader.next(), stopped.promise]);
          if (part.done) return received;
          if (both.aborted) throw new UpdateFailure('network');
          alive();
          received += part.value.length;
          if (received > limit) throw new UpdateFailure('verification');
          take(part.value);
        }
      } finally { void Promise.resolve(reader.return?.()).catch(() => {}); }
    } catch (error) {
      if (error instanceof UpdateFailure) throw error;
      throw new UpdateFailure('network');
    } finally {
      clearTimeout(timer);
      stall.abort();
    }
  }

  private async fetchInstaller({ manifest }: { manifest: SignedUpdateManifest }, signal: AbortSignal): Promise<void> {
    const total = manifest.artifactSizeBytes;
    this.progress = { received: 0, total };
    this.enter('downloading');
    let free = 0;
    try { free = this.options.freeBytes(); } catch { /* Sin dato no se descarga. */ }
    if (free < total + SPARE_BYTES) throw new UpdateFailure('space');
    this.clean(false);
    ensurePlainDirectory(this.download);
    const path = join(this.download, UPDATE_ARTIFACT);
    const partial = path + '.part';
    const hash = createHash('sha256');
    let shown = 0;
    let done = false;
    const file = openSync(partial, 'wx');
    let open = true;
    try {
      const received = await this.receive(updateArtifactUrl(manifest.version), total, signal, chunk => {
        try { for (let at = 0; at < chunk.length;) at += writeSync(file, chunk, at); }
        catch (error) { throw localFailure(error); }
        hash.update(chunk);
        const now = this.progress!.received += chunk.length;
        if (now - shown < total / 100 && now < total) return;
        shown = now;
        this.changed();
      });
      if (received !== total || hash.digest('hex') !== manifest.artifactSha256) throw new UpdateFailure('verification');
      fsyncSync(file);
      closeSync(file);
      open = false;
      renameSync(partial, path);
      done = true;
    } finally {
      if (open) closeSync(file);
      if (!done) rmSync(partial, { force: true });
    }
  }

  /** NSIS busca sus bibliotecas primero en su propia carpeta: no puede haber nada más en ella. */
  private launchable(offer: { manifest: SignedUpdateManifest; key: string }): boolean {
    try { return this.verified(offer) && readdirSync(this.download).length === 1; } catch { return false; }
  }

  /** Vuelve a comprobar la firma del aviso y el archivo completo en disco. */
  private verified(offer: { manifest: SignedUpdateManifest; key: string }): boolean {
    const path = join(this.download, UPDATE_ARTIFACT);
    if (!existsSync(path)) return false;
    try {
      const checker = this.checker(offer);
      checker.verifyManifest(offer.manifest);
      checker.verifyArtifact(offer.manifest, path);
      return true;
    } catch { return false; }
  }

  private checker({ key }: { key: string }): VerifiedUpdaterService {
    return new VerifiedUpdaterService({
      currentVersion: this.options.currentVersion, pinnedPublicKeyPem: key, dataRoot: this.options.dataRoot,
      stagingDir: this.download, allowedSourceRoot: this.download,
      // Aquí solo verifica: el respaldo lo hace el servicio de continuidad de la aplicación.
      backupService: {} as ContinuityBackupService,
    });
  }

  /** Borra los archivos, enlaces y carpetas vacías de la descarga. No entra en ninguna carpeta. */
  private clean(folderToo: boolean): void {
    if (!existsSync(this.download)) return;
    assertNoSymlinkSegments(this.download);
    try {
      for (const name of readdirSync(this.download)) {
        const path = join(this.download, name);
        if (lstatSync(path).isDirectory()) rmdirSync(path);
        else rmSync(path, { force: true });
      }
      if (folderToo) rmdirSync(this.download);
    } catch (error) {
      if (!folderToo) throw error;
      // El instalador puede seguir cerrándose: se limpiará en la próxima descarga.
    }
  }
}
