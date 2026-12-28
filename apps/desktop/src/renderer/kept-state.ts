import { useSyncExternalStore } from 'react';
import { draftVaultLimits, type DraftVaultApi } from '../../../../packages/contracts/src/draft-vault.ts';

export interface KeptShape<T> {
  /** Reconstruye un valor guardado, o `undefined` si ya no sirve. */
  read(value: unknown, key: string): T | undefined;
  /** Lo que merece guardarse. `undefined` retira la entrada. */
  keep(value: T): unknown;
}
type Values<T> = Readonly<Record<string, T>>;
export interface KeptRecord<T> {
  get(): Values<T>;
  set(next: Values<T> | ((old: Values<T>) => Values<T>)): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Estado de la ventana que sobrevive al cierre. Cada cambio sale hacia Main en cuanto termina el gesto,
 * sin esperas: así no queda nada pendiente cuando la ventana se cierra o se recarga.
 */
export function createKeptState(port: () => DraftVaultApi | undefined) {
  /** Última versión de cada entrada, tal como la guarda Main. */
  const stored = new Map<string, string>();
  const dirty = new Set<string>();
  const oversized = new Set<string>();
  const reopened: Array<() => void> = [];
  const listeners = new Set<() => void>();
  let scheduled = false;
  let accepted = true;
  let last = true;

  const safe = () => accepted && !oversized.size;
  function report(kept: boolean) {
    accepted = kept;
    if (last === safe()) return;
    last = safe();
    for (const notify of listeners) notify();
  }

  async function send() {
    scheduled = false;
    const api = port();
    if (!api) return;
    const keys = [...dirty];
    dirty.clear();
    if (!keys.length) { report(accepted); return; }
    try {
      report((await api.save(keys.map(key => [key, stored.get(key) ?? null]))).kept);
    } catch {
      // Se reenvía la versión que haya entonces, nunca la que falló.
      for (const key of keys) dirty.add(key);
      report(false);
    }
  }

  function write(key: string, value: unknown) {
    const text = value === undefined ? undefined : JSON.stringify(value);
    if (text !== undefined && (key.length > draftVaultLimits.key || text.length > draftVaultLimits.value)) oversized.add(key);
    else {
      oversized.delete(key);
      if (stored.get(key) !== text) {
        if (text === undefined) stored.delete(key);
        else stored.set(key, text);
        dirty.add(key);
      }
    }
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { void send(); });
  }

  function record<T>(name: string, shape: KeptShape<T>): KeptRecord<T> {
    const prefix = name + ':';
    const watchers = new Set<() => void>();
    let values: Values<T> | undefined;
    function restore() {
      const found: Array<[string, T]> = [];
      for (const [name, text] of stored) {
        if (!name.startsWith(prefix)) continue;
        const key = name.slice(prefix.length);
        try {
          const value = shape.read(JSON.parse(text), key);
          if (value !== undefined) found.push([key, value]);
        } catch { /* Una entrada ilegible no impide abrir las demás. */ }
      }
      return Object.fromEntries(found);
    }
    function replace(next: Values<T>) {
      values = next;
      for (const notify of watchers) notify();
    }
    reopened.push(() => { if (values) replace({ ...restore(), ...values }); });
    const get = () => values ??= restore();
    return {
      get,
      set(next) {
        const before = get();
        const after = typeof next === 'function' ? next(before) : next;
        const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
          .filter(key => before[key] !== after[key] || Object.hasOwn(before, key) !== Object.hasOwn(after, key));
        if (!changed.length) return;
        for (const key of changed) write(prefix + key, Object.hasOwn(after, key) ? shape.keep(after[key]!) : undefined);
        replace(after);
      },
      subscribe(listener) {
        watchers.add(listener);
        return () => { watchers.delete(listener); };
      },
    };
  }

  return {
    record, safe,
    /** Nunca falla: sin lo guardado, la ventana debe poder abrirse igual. */
    async load() {
      try {
        const snapshot = await port()?.load();
        if (!snapshot) return;
        for (const [key, text] of snapshot.entries) if (!stored.has(key) && !dirty.has(key)) stored.set(key, text);
        for (const merge of reopened) merge();
        report(snapshot.kept);
      } catch { report(false); }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const state = createKeptState(() => (window.arconte as { drafts?: DraftVaultApi } | undefined)?.drafts);
export const loadKept = state.load;
export const keptRecord = state.record;

/** Falso cuando lo escrito se perdería al cerrar ARCONTE. */
export function useKeptSafe() {
  return useSyncExternalStore(state.subscribe, state.safe);
}

/** Como `useState` con un registro por clave, pero compartido y conservado entre reinicios. */
export function useKept<T>(record: KeptRecord<T>): [Values<T>, KeptRecord<T>['set']] {
  return [useSyncExternalStore(record.subscribe, record.get), record.set];
}
