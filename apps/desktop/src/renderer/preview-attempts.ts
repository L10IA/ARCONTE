// Registro de intentos de miniaturas. Los paneles de conversación vuelven a
// evaluar qué miniaturas pedir cada vez que llega un sondeo (cada 700 ms con
// una ejecución en curso). Sin memoria de fallos, una miniatura que no se
// puede generar se pedía al proceso principal sin fin.
export interface PreviewAttempts {
  /** `true` si la miniatura no está en curso ni agotó sus intentos. */
  shouldRequest(key: string): boolean;
  start(key: string): void;
  /** La petición terminó sin resultado utilizable para esta vista; no cuenta como fallo. */
  release(key: string): void;
  succeed(key: string): void;
  fail(key: string): void;
  trackedFailures(): number;
}

export function createPreviewAttempts({ maxFailures = 2, maxTracked = 500 }: { maxFailures?: number; maxTracked?: number } = {}): PreviewAttempts {
  const pending = new Set<string>();
  const failures = new Map<string, number>();
  return {
    shouldRequest: key => !pending.has(key) && (failures.get(key) ?? 0) < maxFailures,
    start: key => { pending.add(key); },
    release: key => { pending.delete(key); },
    succeed: key => {
      pending.delete(key);
      failures.delete(key);
    },
    fail: key => {
      pending.delete(key);
      const count = (failures.get(key) ?? 0) + 1;
      failures.delete(key);
      failures.set(key, count);
      while (failures.size > maxTracked) {
        const oldest = failures.keys().next().value;
        if (oldest === undefined) break;
        failures.delete(oldest);
      }
    },
    trackedFailures: () => failures.size,
  };
}
