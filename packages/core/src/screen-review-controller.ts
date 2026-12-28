import type { ScreenReviewState } from '../../contracts/src/screen-control.ts';

export interface ScreenReviewDriver {
  /** Only the owned, read-only review window may receive this operation. */
  step(): Promise<{ before: number; after: number; maximum: number }>;
  isAlive(): boolean;
  close(): void;
}

/** Local guided reading, not a provider agent or general desktop input API. */
export class ScreenReviewController {
  private state: ScreenReviewState = { phase: 'idle', owner: 'none', steps: 0 };
  private driver: ScreenReviewDriver | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> | null = null;
  private releasePending: (() => void) | null = null;
  private generation = 0;
  private cycleSteps = 0;
  private readonly changed: (state: ScreenReviewState) => void;
  private readonly options: { cadenceMs?: number; ackTimeoutMs?: number; maxSteps?: number };
  constructor(changed: (state: ScreenReviewState) => void,
    options: { cadenceMs?: number; ackTimeoutMs?: number; maxSteps?: number } = {}) {
    this.changed = changed; this.options = options;
  }

  snapshot(): ScreenReviewState { return { ...this.state }; }
  private publish(patch: Partial<ScreenReviewState>): void { this.state = { ...this.state, ...patch }; this.changed(this.snapshot()); }
  private stopTimer(): void { if (this.timer) clearTimeout(this.timer); this.timer = undefined; }

  open(driver: ScreenReviewDriver): void {
    this.close();
    if (this.state.phase === 'failed') { driver.close(); throw new Error(this.state.error); }
    if (!driver.isAlive()) { driver.close(); throw new Error('El visor no está disponible.'); }
    this.driver = driver;
    this.state = { phase: 'ready', owner: 'human', steps: 0 };
    this.changed(this.snapshot());
  }

  /** Called only after an explicit start/resume gesture. Opening never starts scrolling. */
  start(): void {
    if (!this.driver || !['ready', 'paused', 'human', 'completed'].includes(this.state.phase)) throw new Error('La revisión no se puede iniciar en este estado.');
    if (!this.driver.isAlive()) { this.fail(new Error('El visor se cerró.')); return; }
    this.cycleSteps = 0;
    this.publish({ phase: 'acting', owner: 'local', error: undefined });
    this.next();
  }

  private next(): void {
    if (this.state.phase !== 'acting' || !this.driver || this.pending) return;
    const driver = this.driver;
    const generation = this.generation;
    if (!driver.isAlive()) { this.fail(new Error('El visor se cerró.')); return; }
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const operation = Promise.resolve().then(() => {
      // A pause can arrive between scheduling and invoking the native operation.
      if (generation !== this.generation || this.state.phase !== 'acting') return null;
      return driver.step();
    });
    const stopped = new Promise<null>(resolve => { this.releasePending = () => resolve(null); });
    const work = Promise.race([operation, stopped, new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('El visor no confirmó la detención; se cerró la revisión.')), this.options.ackTimeoutMs ?? 5000);
    })]).then(result => {
      if (generation !== this.generation || !result) return;
      if (![result.before, result.after, result.maximum].every(Number.isFinite) || result.maximum < 0) throw new Error('Respuesta inválida del visor.');
      this.cycleSteps++;
      this.publish({ steps: this.state.steps + 1 });
      if (this.state.phase === 'acting' && (result.after >= result.maximum || result.after <= result.before || this.cycleSteps >= (this.options.maxSteps ?? 8))) {
        this.publish({ phase: 'completed', owner: 'human' });
      }
    }).catch(error => { if (generation === this.generation) this.fail(error); }).finally(() => {
      if (deadline) clearTimeout(deadline);
      if (this.pending === work) { this.pending = null; this.releasePending = null; }
      if (generation === this.generation && this.state.phase === 'acting') {
        this.timer = setTimeout(() => { this.timer = undefined; this.next(); }, this.options.cadenceMs ?? 5000);
      }
    });
    this.pending = work;
  }

  async pause(): Promise<void> {
    if (['paused', 'human', 'ready', 'completed'].includes(this.state.phase)) return;
    if (!['acting', 'pausing'].includes(this.state.phase)) throw new Error('No hay una revisión activa que pausar.');
    this.stopTimer();
    this.publish({ phase: 'pausing' });
    const generation = this.generation;
    await this.pending;
    if (generation === this.generation && this.state.phase === 'pausing') this.publish({ phase: 'paused', owner: 'none' });
    if (this.state.phase === 'failed') throw new Error(this.state.error);
  }

  async takeControl(): Promise<void> {
    const generation = this.generation;
    await this.pause();
    if (generation !== this.generation || !this.driver?.isAlive()) return;
    this.publish({ phase: 'human', owner: 'human' });
  }

  cancel(): void {
    const error = this.closeDriver();
    this.publish(error ? { phase: 'failed', owner: 'none', error: error.message } : { phase: 'cancelled', owner: 'none' });
  }
  close(): void {
    const error = this.closeDriver();
    this.state = error ? { phase: 'failed', owner: 'none', steps: 0, error: error.message } : { phase: 'idle', owner: 'none', steps: 0 };
    this.changed(this.snapshot());
  }
  fail(error: unknown): void {
    const closingError = this.closeDriver();
    this.publish({ phase: 'failed', owner: 'none', error: (error instanceof Error ? error.message : String(error)) + (closingError ? ` · ${closingError.message}` : '') });
  }
  private closeDriver(): Error | null {
    ++this.generation;
    this.stopTimer();
    const driver = this.driver;
    this.driver = null;
    this.releasePending?.();
    this.releasePending = null;
    this.pending = null;
    try { driver?.close(); return null; }
    catch (error) { return new Error(`No se pudo cerrar el visor: ${error instanceof Error ? error.message : String(error)}`); }
  }
}
