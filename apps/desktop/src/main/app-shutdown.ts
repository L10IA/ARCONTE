/**
 * Cierre ordenado de los servicios que pueden tener trabajo en curso al salir.
 *
 * Cada servicio se cierra en paralelo con un plazo común: si alguno no termina (un diálogo abierto,
 * una prueba en VirtualBox que no responde), la salida no queda colgada con el proceso vivo, sin
 * ventana y reteniendo el candado de instancia única. Lo que no terminó se informa por nombre.
 */
export interface ShutdownParticipant {
  readonly name: string;
  close(): Promise<unknown> | unknown;
}

export interface ShutdownOutcome {
  readonly name: string;
  readonly status: 'closed' | 'failed' | 'timed-out';
  readonly reason?: unknown;
}

export const DEFAULT_SHUTDOWN_DEADLINE_MS = 30_000;

export async function closeWithDeadline(
  participants: readonly ShutdownParticipant[],
  deadlineMs = DEFAULT_SHUTDOWN_DEADLINE_MS,
  schedule: (done: () => void, ms: number) => { cancel(): void } = (done, ms) => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
    return { cancel: () => clearTimeout(timer) };
  },
): Promise<ShutdownOutcome[]> {
  const outcomes: ShutdownOutcome[] = participants.map(({ name }) => ({ name, status: 'timed-out' }));
  const settled = participants.map((participant, index) =>
    Promise.resolve()
      .then(() => participant.close())
      .then(
        () => { outcomes[index] = { name: participant.name, status: 'closed' }; },
        reason => { outcomes[index] = { name: participant.name, status: 'failed', reason }; },
      ));
  let timer: { cancel(): void } | undefined;
  const deadline = new Promise<void>(resolve => { timer = schedule(resolve, deadlineMs); });
  try {
    await Promise.race([Promise.all(settled), deadline]);
  } finally {
    timer?.cancel();
  }
  return outcomes.map(outcome => ({ ...outcome }));
}

/** Resumen legible para el registro y el aviso de cierre; no incluye rutas ni datos del error. */
export function describeShutdownProblems(outcomes: readonly ShutdownOutcome[]): string | null {
  const timedOut = outcomes.filter(item => item.status === 'timed-out').map(item => item.name);
  const failed = outcomes.filter(item => item.status === 'failed').map(item => item.name);
  if (timedOut.length === 0 && failed.length === 0) return null;
  const parts: string[] = [];
  if (timedOut.length) parts.push(`no terminaron a tiempo: ${timedOut.join(', ')}`);
  if (failed.length) parts.push(`fallaron al cerrar: ${failed.join(', ')}`);
  return `Algunos servicios ${parts.join('; ')}.`;
}

/** Nombres de los trabajos activos que se detendrían al salir, para el aviso de confirmación. */
export function activeWorkNames(sources: readonly { readonly name: string; readonly active: boolean }[]): string[] {
  return sources.filter(source => source.active).map(source => source.name);
}
