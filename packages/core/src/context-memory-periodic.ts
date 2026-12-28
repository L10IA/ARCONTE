import { basename, resolve } from 'node:path';
import type {
  ContextMemoryImportResult, ContextMemoryPeriodicStatus, ContextMemorySourceInput,
} from '../../contracts/src/context-memory.ts';
import { ContextMemorySyncScheduler } from './context-memory-scheduler.ts';
import type { ContextMemoryService } from './context-memory-service.ts';

type Admit = (operation: () => ContextMemoryImportResult) => Promise<ContextMemoryImportResult>;
type Target = Pick<ContextMemoryService, 'importIncremental'>;

/** Session grants come only from Main. No timer, disk discovery or import on construction. */
export class PeriodicMemory {
  private grants = new Map<string, ContextMemorySourceInput>();
  private timer?: ContextMemorySyncScheduler;
  private lastChecked: string | null = null;
  private revision: number | null = null;
  private lastImported = 0;
  private incomplete = false;

  private readonly target: Target;
  private readonly admit: Admit;

  constructor(target: Target, admit: Admit) {
    this.target = target;
    this.admit = admit;
  }

  status(): ContextMemoryPeriodicStatus {
    return {
      files: [...this.grants.values()].map(({provider, filePath}) => ({provider, name: basename(filePath)})),
      updating: this.timer?.getStatus().inFlight ?? false,
      lastChecked: this.lastChecked, revision: this.revision, lastImported: this.lastImported, incomplete: this.incomplete,
    };
  }

  stop(): ContextMemoryPeriodicStatus {
    this.timer?.dispose();
    this.timer = undefined;
    this.grants.clear();
    this.lastChecked = null;
    this.revision = null;
    this.lastImported = 0;
    this.incomplete = false;
    return this.status();
  }

  add(sources: readonly ContextMemorySourceInput[]): ContextMemoryPeriodicStatus {
    if (!sources.length) return this.status();
    const next = new Map(this.grants);
    for (const source of sources) {
      const filePath = resolve(source.filePath);
      const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
      if (next.has(key) && next.get(key)!.provider !== source.provider) {
        throw new Error('El archivo ya se actualiza con otro cliente.');
      }
      next.set(key, {filePath, provider: source.provider});
    }
    // Omit the generic mtime prefilter. The service also checks SQLite WAL changes.
    const timer: ContextMemorySyncScheduler = new ContextMemorySyncScheduler({
      importIncremental: input => this.admit(() => {
        if (this.timer !== timer || !input?.sources?.length ||
            !input.sources.every(source => next.get(process.platform === 'win32'
              ? source.filePath.toLowerCase() : source.filePath)?.provider === source.provider)) {
          throw new Error('Actualización detenida.');
        }
        return this.target.importIncremental({
          sources: input.sources, manualSourcesOnly: true,
          claudeRoot: null, codexRoot: null, antigravityRoot: null, geminiRoot: null, openCodeRoot: null,
        });
      }),
    }, {
      runOnStart: true, intervalMs: 60_000, baseBackoffMs: 60_000, batchSize: 1,
      sources: [...next.values()],
      onCycleError: () => {
        if (this.timer !== timer) return;
        this.lastChecked = new Date().toISOString();
        this.lastImported = 0;
        this.incomplete = true;
      },
      onCycleComplete: cycle => {
        if (this.timer !== timer) return;
        this.lastChecked = new Date().toISOString();
        this.lastImported = cycle.result?.messagesImported ?? 0;
        this.revision = cycle.result?.snapshot.revision ?? this.revision;
        this.incomplete = !cycle.ok || !cycle.result || cycle.result.budgetExhausted ||
          cycle.result.skipped.length > 0 || cycle.result.linesMalformed > 0;
      },
    });
    this.stop();
    this.grants = next;
    this.timer = timer;
    timer.start();
    return this.status();
  }
}
