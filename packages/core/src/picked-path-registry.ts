import { resolve } from 'node:path';

/**
 * Rutas que el usuario eligió en un diálogo nativo de Main, por emisor IPC.
 *
 * El renderer puede mostrar y reenviar la ruta, pero Main solo la acepta si salió
 * de un diálogo abierto para ese mismo emisor. Así una vista comprometida no puede
 * pedir archivos arbitrarios del perfil (credenciales, llaves, almacenes de otros
 * programas) escribiendo la ruta a mano.
 */
interface PickedPathEntry {
  readonly key: string;
  readonly expiresAt: number;
}

const DEFAULT_PICKED_TTL_MS = 15 * 60 * 1000;

export class PickedPathRegistry {
  private readonly byOwner = new Map<unknown, PickedPathEntry[]>();
  private readonly maxPerOwner: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(maxPerOwner = 256, ttlMs = DEFAULT_PICKED_TTL_MS, now: () => number = Date.now) {
    this.maxPerOwner = maxPerOwner;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  static key(path: string): string {
    const resolved = resolve(path.trim());
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private prune(owner: unknown): PickedPathEntry[] | undefined {
    const list = this.byOwner.get(owner);
    if (!list) return undefined;
    const cutoff = this.now();
    const alive = list.filter(entry => entry.expiresAt > cutoff);
    if (alive.length === 0) {
      this.byOwner.delete(owner);
      return undefined;
    }
    if (alive.length !== list.length) {
      this.byOwner.set(owner, alive);
      return alive;
    }
    return list;
  }

  remember(owner: unknown, paths: readonly string[]): void {
    if (paths.length === 0) return;
    const list = this.prune(owner) ?? [];
    const expiresAt = this.now() + this.ttlMs;
    for (const path of paths) {
      if (typeof path !== 'string' || !path.trim()) continue;
      const key = PickedPathRegistry.key(path);
      const index = list.findIndex(entry => entry.key === key);
      if (index >= 0) list.splice(index, 1);
      list.push({ key, expiresAt });
    }
    while (list.length > this.maxPerOwner) list.shift();
    if (list.length > 0) this.byOwner.set(owner, list);
  }

  has(owner: unknown, path: unknown): boolean {
    if (typeof path !== 'string' || !path.trim() || /[\0\r\n]/.test(path)) return false;
    const list = this.prune(owner);
    if (!list) return false;
    const key = PickedPathRegistry.key(path);
    return list.some(entry => entry.key === key);
  }

  /** Lanza si alguna ruta no salió de un diálogo vigente de este emisor. */
  assertPicked(owner: unknown, paths: readonly unknown[], message: string): void {
    for (const path of paths) {
      if (!this.has(owner, path)) throw new Error(message);
    }
  }

  consume(owner: unknown, path: string): void {
    this.consumeIfPresent(owner, path);
  }

  /** Verifica y consume atómicamente una ruta autorizada y vigente para `owner`. */
  consumeIfPresent(owner: unknown, path: unknown): boolean {
    if (typeof path !== 'string' || !path.trim() || /[\0\r\n]/.test(path)) return false;
    const list = this.prune(owner);
    if (!list) return false;
    const key = PickedPathRegistry.key(path);
    const index = list.findIndex(entry => entry.key === key);
    if (index < 0) return false;
    list.splice(index, 1);
    if (list.length === 0) this.byOwner.delete(owner);
    return true;
  }

  forget(owner: unknown): void {
    this.byOwner.delete(owner);
  }
}

/** Ata la limpieza del registro al cierre del emisor cuando este lo permite (WebContents). */
export function forgetOnDestroyed(registry: PickedPathRegistry, owner: unknown, tracked: WeakSet<object>): void {
  if (!owner || typeof owner !== 'object' || tracked.has(owner)) return;
  const once = (owner as { once?: unknown }).once;
  if (typeof once !== 'function') return;
  tracked.add(owner);
  once.call(owner, 'destroyed', () => registry.forget(owner));
}
