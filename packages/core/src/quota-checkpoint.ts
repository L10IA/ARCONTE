import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ContinuityBackupApi } from '../../contracts/src/continuity-backup.ts';
import { assertPlainDirectory, assertPlainFile, maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { copyFileAtomicByFd, readBoundedFileByFd } from './security-primitives.ts';

interface Evidence { cycleId: string; remainingPercent: number }
interface WorkItem {
  source: string; id: string; state: string; outcome: 'pending' | 'saved' | 'unconfirmed';
  detail?: string; taskId?: string; projectId?: string; sessionId?: string;
}
interface Work {
  collect(): Promise<WorkItem[]>;
  stop(): Promise<WorkItem[]>;
}
type Phase = 'idle' | 'saving' | 'paused' | 'partial';
interface Checkpoint {
  id: string;
  startedAt: string;
  phase: Exclude<Phase, 'idle'>;
  detail: string;
  before: WorkItem[];
  receipts: WorkItem[];
  after: WorkItem[];
  backupId: string | null;
}
interface State { version: 1; dismissedCycle: string | null; checkpoint: Checkpoint | null }
interface Options {
  readEvidence(): Promise<Evidence | null>;
  ask(reading: Evidence): Promise<'accept' | 'cancel' | 'defer'>;
  canOffer(): boolean;
  canRelease?(): boolean;
  work: Work;
  waitForIdle(): Promise<void>;
  backups: Pick<ContinuityBackupApi, 'createBackup' | 'verifyBackup'>;
  stopTimeoutMs?: number;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const identity = (item: WorkItem) => JSON.stringify([item.source, item.id]);
const inventoryError = (item: WorkItem) => item.id === 'inventory' && item.state === 'unavailable' && item.outcome === 'unconfirmed';
function mergeReceipts(prior: WorkItem[], current: WorkItem[]): WorkItem[] {
  // The adapter polls every source on every stop. A fresh inventory supersedes
  // a transient source error; only an explicit receipt can supersede a real job.
  const rows = new Map(prior.filter(row => !inventoryError(row)).map(row => [identity(row), row]));
  for (const row of current) rows.set(identity(row), row);
  return [...rows.values()];
}

function checked(reading: Evidence | null): Evidence | null {
  return reading && typeof reading.cycleId === 'string' && reading.cycleId.length > 0 &&
    Number.isFinite(reading.remainingPercent) && reading.remainingPercent >= 0 && reading.remainingPercent <= 100 ? reading : null;
}

export class QuotaCheckpointCoordinator {
  private readonly directory: string;
  private readonly path: string;
  private state: State;
  private checking = false;
  private stopping: Promise<WorkItem[]> | undefined;
  private lateStop?: { id: string; receipts: WorkItem[] };
  private reading: Evidence | null = null;
  private admissionEpoch = 0;
  private closed = false;
  private unreadable: string | null = null;
  private readonly options: Options;

  constructor(dataRoot: string, options: Options) {
    this.options = options;
    this.directory = join(dataRoot, 'quota-checkpoints');
    this.path = join(this.directory, 'current-v1.json');
    assertPlainDirectory(dataRoot);
    this.state = { version: 1, dismissedCycle: null, checkpoint: null };
    try {
      if (existsSync(this.directory)) assertPlainDirectory(this.directory);
      assertPlainFile(this.path);
      if (!existsSync(this.path)) return;
      const state = JSON.parse(readBoundedFileByFd(this.path, maxProjectStateBytes, { projectRoot: dataRoot }).toString('utf8')) as State;
      if (!state || state.version !== 1 || (state.dismissedCycle !== null && typeof state.dismissedCycle !== 'string')) {
        throw new Error('Formato de registro desconocido.');
      }
      const cut = state.checkpoint;
      if (cut !== null && (!cut || !/^[a-f0-9-]{36}$/.test(cut.id) || !['saving', 'partial', 'paused'].includes(cut.phase) ||
        !Array.isArray(cut.before) || !Array.isArray(cut.receipts) || !Array.isArray(cut.after))) {
        throw new Error('Datos de checkpoint incompletos.');
      }
      this.state = state;
      if (cut?.phase === 'saving') this.state.checkpoint = { ...cut, phase: 'partial',
        detail: 'Se interrumpió el guardado. El trabajo sigue en pausa. Reintenta para verificar el checkpoint.' };
    } catch (error) {
      const id = randomUUID();
      this.unreadable = join(this.directory, id + '.original');
      this.state.checkpoint = { id, phase: 'partial', startedAt: new Date().toISOString(), before: [], receipts: [], after: [], backupId: null,
        detail: 'No se pudo leer el registro de cuota en ' + this.path + '. El trabajo está en pausa. ' + reason(error) };
    }
  }

  private persist(next: State): void {
    mkdirSync(this.directory, { recursive: true });
    assertPlainDirectory(this.directory);
    if (this.unreadable) {
      // An explicit recovery preserves the original bytes before replacing the damaged record.
      assertPlainFile(this.path);
      if (existsSync(this.path)) copyFileAtomicByFd(this.path, this.unreadable, maxProjectStateBytes);
      this.unreadable = null;
    }
    writeProjectState(this.path, next);
    this.state = next;
  }

  private update(checkpoint: Checkpoint): void {
    if (this.lateStop?.id === checkpoint.id) {
      checkpoint = { ...checkpoint, receipts: mergeReceipts(checkpoint.receipts, this.lateStop.receipts) };
    }
    this.persist({ ...this.state, checkpoint });
  }

  get snapshot(): { phase: Phase; detail: string; backupId: string | null; remainingPercent: number | null } {
    const cut = this.state.checkpoint;
    return { phase: cut?.phase ?? 'idle', detail: cut?.detail ?? '', backupId: cut?.backupId ?? null,
      remainingPercent: this.reading?.remainingPercent ?? null };
  }

  get paused(): boolean { return this.state.checkpoint !== null; }

  /** A permission obtained before a pause cannot dispatch later, even after the user unpauses. */
  admission(): () => void {
    const epoch = this.admissionEpoch;
    const assert = () => {
      if (this.closed || this.paused || epoch !== this.admissionEpoch) throw new Error('El trabajo está en pausa por el checkpoint de cuota.');
    };
    assert();
    return assert;
  }

  invalidateReading(): void { this.reading = null; }

  close(): void { this.closed = true; }

  async poll(): Promise<void> {
    if (this.closed || this.checking || this.paused || !this.options.canOffer()) return;
    this.checking = true;
    try {
      this.reading = checked(await this.options.readEvidence());
      const first = this.reading;
      if (!first || this.closed || this.paused) return;
      if (first.remainingPercent > 2) {
        if (this.state.dismissedCycle !== null) this.persist({ ...this.state, dismissedCycle: null });
        return;
      }
      if (this.state.dismissedCycle === first.cycleId) return;
      const decision = await this.options.ask(first);
      if (decision === 'defer' || this.closed || !this.options.canOffer()) return;
      this.reading = checked(await this.options.readEvidence());
      if (!this.reading || this.reading.cycleId !== first.cycleId || this.reading.remainingPercent > 2 || this.closed || !this.options.canOffer()) return;
      if (decision === 'cancel') {
        this.persist({ ...this.state, dismissedCycle: first.cycleId });
        return;
      }
      const cut: Checkpoint = { id: randomUUID(), startedAt: new Date().toISOString(), phase: 'saving',
        detail: 'Deteniendo las tareas y guardando su estado…', before: [], receipts: [], after: [], backupId: null };
      // Fence admission immediately, including when a full disk won't record the intent.
      this.admissionEpoch++;
      this.state = { version: 1, dismissedCycle: first.cycleId, checkpoint: cut };
      const problems: string[] = [];
      try { this.persist(this.state); }
      catch (error) { problems.push('No se pudo registrar la aceptación en disco: ' + reason(error)); }
      await this.save(cut, problems);
    } finally { this.checking = false; }
  }

  async retry(): Promise<void> {
    const cut = this.state.checkpoint;
    if (cut?.phase !== 'partial' || this.stopping) throw new Error('Espera a que termine la parada antes de reintentar.');
    const next: Checkpoint = { ...cut, phase: 'saving', detail: 'Volviendo a comprobar el estado de las tareas…' };
    this.update(next);
    this.lateStop = undefined;
    await this.save(next);
  }

  resume(): void {
    const cut = this.state.checkpoint;
    if (!cut) return;
    if (cut.phase === 'saving' || this.stopping || this.options.canRelease?.() === false) {
      throw new Error('Hay operaciones de la pausa que todavía no han terminado.');
    }
    // Keep the entire per-task receipt after this and subsequent checkpoints.
    writeProjectState(join(this.directory, cut.id + '.json'), { ...cut, releasedAt: new Date().toISOString() });
    this.persist({ ...this.state, checkpoint: null });
  }

  private async stopWork(checkpointId: string): Promise<WorkItem[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const job = this.options.work.stop();
    this.stopping = job;
    void job.then(receipts => {
      this.stopping = undefined;
      const cut = this.state.checkpoint;
      if (timedOut && cut?.id === checkpointId) {
        this.lateStop = { id: checkpointId, receipts };
        const updated = { ...cut, receipts: mergeReceipts(cut.receipts, receipts) };
        try {
          this.update(updated);
          if (updated.phase === 'partial') writeProjectState(join(this.directory, updated.id + '.json'), updated);
        } catch { this.state = { ...this.state, checkpoint: updated }; }
      }
    }, () => { this.stopping = undefined; });
    try {
      return await Promise.race([job, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error('Todavía hay órdenes de parada sin confirmar.'));
        }, this.options.stopTimeoutMs ?? 45_000);
      })]);
    } finally { clearTimeout(timer); }
  }

  private async save(initial: Checkpoint, problems: string[] = []): Promise<void> {
    let cut = initial;
    try {
      try {
        const inventory = await this.options.work.collect();
        // On retry preserve the original observations from before the stop request.
        const seen = new Set(cut.before.map(identity));
        cut = { ...cut, before: [...cut.before, ...inventory.filter(row => !seen.has(identity(row)))] };
        if (inventory.some(inventoryError)) problems.push('No se pudo leer una fuente del inventario inicial.');
        this.update(cut);
      } catch (error) { problems.push('Inventario inicial: ' + reason(error)); }
      try {
        const receipts = await this.stopWork(cut.id);
        cut = { ...cut, receipts: mergeReceipts(cut.receipts, receipts) };
        this.update(cut);
      } catch (error) { problems.push('Parada: ' + reason(error)); }
      // A dialog or write admitted before consent may finish after the model was stopped.
      // Fence those operations before reading the final inventory or capturing SQLite snapshots.
      let idle = !this.stopping;
      try { await this.options.waitForIdle(); }
      catch (error) { idle = false; problems.push(reason(error)); }
      try {
        cut = { ...cut, after: await this.options.work.collect() };
        this.update(cut);
      } catch (error) { idle = false; problems.push('Inventario final: ' + reason(error)); }
      if (this.lateStop?.id === cut.id) cut = { ...cut, receipts: mergeReceipts(cut.receipts, this.lateStop.receipts) };
      const unknown = [...cut.receipts.filter(item => item.outcome === 'unconfirmed'),
        ...cut.after.filter(item => item.outcome !== 'saved')];
      const confirmed = new Set([...cut.receipts, ...cut.after].filter(row => row.outcome === 'saved').map(identity));
      for (const item of cut.before) {
        if (item.outcome !== 'saved' && !inventoryError(item) && !confirmed.has(identity(item))) unknown.push(item);
      }
      if (unknown.length) problems.push('Trabajo sin confirmar: ' + [...new Set(unknown.map(item => item.source + '/' + item.id))].join(', '));
      if (idle) {
        const { manifest } = await this.options.backups.createBackup({ label: 'Checkpoint de cuota ' + cut.id });
        cut = { ...cut, backupId: manifest.backupId };
        this.update(cut);
        const verification = await this.options.backups.verifyBackup(manifest.backupId);
        if (!verification.valid || verification.status !== 'verified') problems.push(verification.detail);
      } else {
        problems.push('Hay actividad sin confirmar. Se conservó el inventario para reintentar el respaldo.');
      }
    } catch (error) { problems.push(reason(error)); }
    if (this.lateStop?.id === cut.id) cut = { ...cut, receipts: mergeReceipts(cut.receipts, this.lateStop.receipts) };
    const phase = problems.length ? 'partial' : 'paused';
    const receiptPath = join(this.directory, cut.id + '.json');
    const result = phase === 'paused' ? 'Tareas en pausa. Se guardó y verificó el checkpoint local.' :
      'Checkpoint parcial. ' + problems.join(' ');
    cut = { ...cut, phase, detail: result + ' Registro de tareas: ' + receiptPath };
    try {
      writeProjectState(receiptPath, cut);
      this.update(cut);
    } catch (error) {
      // Keep admission closed in memory even if the disk could not record consent.
      this.state = { ...this.state, checkpoint: { ...cut, phase: 'partial',
        detail: 'No se pudo confirmar el guardado del checkpoint. Reintenta. ' + reason(error) } };
    }
  }
}
