import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { desktopChannels } from '../desktop-api.ts';

const pausedMessage = 'El trabajo está en pausa por el checkpoint de cuota. Puedes habilitarlo desde ARCONTE.';

export class DesktopCheckpointAdmission {
  private readonly active = new Set<Promise<void>>();
  private paused: () => boolean = () => false;

  bind(paused: () => boolean): void { this.paused = paused; }

  get isIdle(): boolean { return this.active.size === 0; }

  async run<T>(channel: string, firstArg: unknown, operation: () => T): Promise<T> {
    // The checkpoint controls use a separate, sender-validated handler. Keep safe startup
    // and continuity reads available while all other activity is fenced.
    if (this.paused()) {
      const allowedWhilePaused = channel === desktopChannels.inspect && !(firstArg && typeof firstArg === 'object' && 'probeAuth' in firstArg && firstArg.probeAuth) ||
        // In-memory status and revocation only. Picker, imports and scheduled reads remain fenced.
        channel === desktopChannels.contextMemory && (firstArg === 'periodicStatus' || firstArg === 'stopPeriodic') ||
        channel === desktopChannels.preferences && firstArg === 'get' ||
        channel === desktopChannels.continuity && (firstArg === 'getSnapshot' || firstArg === 'verifyBackup') ||
        // Lo que se escribe no inicia trabajo. Cerrarlo aquí haría que se perdiera durante la pausa.
        channel === desktopChannels.drafts ||
        channel === desktopChannels.desktopUpdate && firstArg === 'get' ||
        channel === desktopChannels.globalShortcutStatus;
      if (!allowedWhilePaused) throw new Error(pausedMessage);
      return await operation();
    }
    const done = Promise.withResolvers<void>();
    this.active.add(done.promise);
    // Keep the invocation registered from admission through its last awaited mutation.
    try { return await operation(); }
    finally { this.active.delete(done.promise); done.resolve(); }
  }

  async waitForIdle(timeoutMs = 20_000): Promise<void> {
    if (!this.active.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([...this.active]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Operaciones de escritorio aún pendientes: ' + this.active.size + '.')), timeoutMs);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }
}

export const desktopCheckpointAdmission = new DesktopCheckpointAdmission();

export function handleDesktopIpc(ipc: Pick<IpcMain, 'handle'>, channel: string,
  assertSender: (event: IpcMainInvokeEvent) => void, listener: Parameters<IpcMain['handle']>[1]): void {
  ipc.handle(channel, async (event, ...args) => {
    assertSender(event);
    return desktopCheckpointAdmission.run(channel, args[0], () => listener(event, ...args));
  });
}
