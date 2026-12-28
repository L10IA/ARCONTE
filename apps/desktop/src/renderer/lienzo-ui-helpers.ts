// Lógica pura de la interfaz de LIENZO. No depende de React ni del puente IPC
// para poder probarse aislada.

/** Resultado de cerrar la edición de un campo del inspector. */
export type LienzoFieldOutcome<T> =
  | { kind: 'commit'; value: T }
  | { kind: 'unchanged' }
  | { kind: 'invalid'; message?: string };

/**
 * Campo numérico del inspector. Un campo vacío o no numérico no se confirma
 * (el inspector restaura el valor anterior) y solo se confirma si cambió.
 */
export function resolveLienzoNumberField(
  raw: string,
  current: string,
  min = Number.NEGATIVE_INFINITY,
): LienzoFieldOutcome<number> {
  const text = raw.trim();
  const parsed = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(parsed)) return { kind: 'invalid' };
  const value = Math.max(min, parsed);
  return value === Number(current) ? { kind: 'unchanged' } : { kind: 'commit', value };
}

/**
 * Campo de texto del inspector. Recorta los extremos salvo que `trim` sea
 * `false`; un campo obligatorio vacío no se confirma.
 */
export function resolveLienzoTextField(
  raw: string,
  current: string,
  options: { trim?: boolean; required?: boolean; requiredMessage?: string } = {},
): LienzoFieldOutcome<string> {
  const value = options.trim === false ? raw : raw.trim();
  if (options.required && !value.trim()) {
    return options.requiredMessage ? { kind: 'invalid', message: options.requiredMessage } : { kind: 'invalid' };
  }
  return value === current ? { kind: 'unchanged' } : { kind: 'commit', value };
}

/** Indica si dos referencias apuntan al mismo documento del mismo proyecto. */
export function isSameLienzoDocument(
  a: { projectId: string; id: string } | null | undefined,
  b: { projectId: string; id: string } | null | undefined,
): boolean {
  return !!a && !!b && a.projectId === b.projectId && a.id === b.id;
}

/** Duración de SFX dentro del intervalo que acepta el conector (0.5 a 22 s). */
export function clampElevenLabsSfxDuration(raw: string): number {
  return Math.max(0.5, Math.min(22, Number(raw) || 3));
}

/** Estimación que el usuario confirma antes de una llamada de pago a ElevenLabs. */
export function elevenLabsCostLabel(mode: 'speech' | 'sfx', text: string, sfxDurationRaw: string): string {
  return mode === 'sfx'
    ? `SFX ${clampElevenLabsSfxDuration(sfxDurationRaw)}s en tu cuenta ElevenLabs`
    : `~${text.trim().length} caracteres en tu cuenta ElevenLabs`;
}

/** Estimación que el usuario confirma antes de enviar un trabajo a Higgsfield. */
export const HIGGSFIELD_COST_LABEL = '1 generación de video en tu cuenta Higgsfield (sin reintentos)';

/**
 * Guarda de secuencia: solo la solicitud más reciente puede aplicar su
 * resultado. `next()` abre una solicitud y devuelve cómo saber si sigue vigente.
 */
export function createLatestRequestGuard(): { next(): () => boolean } {
  let latest = 0;
  return {
    next() {
      const token = ++latest;
      return () => token === latest;
    },
  };
}

/**
 * Turno único para acciones sobre el documento. `run` descarta la acción si
 * hay otra en curso (devuelve `false`); `runQueued` espera su turno en orden
 * de llegada. El trabajo recibe `waited` cuando tuvo que esperar.
 */
export function createLienzoActionTurn(): {
  readonly busy: boolean;
  run(work: (waited: boolean) => Promise<void>): Promise<boolean>;
  runQueued(work: (waited: boolean) => Promise<void>): Promise<boolean>;
} {
  let inFlight = false;
  let settled: Promise<void> = Promise.resolve();

  async function take(work: (waited: boolean) => Promise<void>, waited: boolean): Promise<boolean> {
    if (inFlight) return false;
    inFlight = true;
    let release!: () => void;
    settled = new Promise<void>(resolve => { release = resolve; });
    try {
      await work(waited);
      return true;
    } finally {
      inFlight = false;
      release();
    }
  }

  return {
    get busy() { return inFlight; },
    run: work => take(work, false),
    async runQueued(work) {
      let waited = false;
      // Si al despertar otra acción ya tomó el turno, vuelve a esperar.
      while (inFlight) {
        waited = true;
        await settled;
      }
      return take(work, waited);
    },
  };
}

/**
 * Reconoce el rechazo del servicio por revisión desactualizada. El error llega
 * por IPC como texto, a veces con el prefijo de Electron delante.
 */
export function isLienzoRevisionConflict(error: unknown): boolean {
  return error instanceof Error && /El documento cambió \(revisión actual \d+, esperada \d+\)/.test(error.message);
}
