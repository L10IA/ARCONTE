export interface WorkspaceError { message: string; detail: string; field?: 'folder' }

export interface SubmittedDraft<T extends { prompt: string; file: string }> {
  draft: T;
  previousRunId: string | null;
  runId?: string;
}

export interface ReconciledDraftResult {
  status: 'pending' | 'completed' | 'cancelled' | 'failed';
  runId?: string;
  clearDraft: boolean;
  notice?: string;
}

export function stripIpcErrorPrefix(error: unknown, fallback = 'No se pudo completar la operación. Vuelve a intentarlo.'): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    : fallback;
}

export function reconcileSubmittedDraft<T extends { prompt: string; file: string }>(
  runs: ReadonlyArray<{ id: string; status: 'running' | 'cancelling' | 'completed' | 'cancelled' | 'interrupted' | 'failed'; prompt: string }>,
  tracked: SubmittedDraft<T>,
  currentDraft: T,
): ReconciledDraftResult {
  const matched = tracked.runId
    ? runs.find(run => run.id === tracked.runId)
    : runs.find(run => run.id !== tracked.previousRunId && run.prompt === tracked.draft.prompt.trim());
  if (!matched) return { status: 'pending', clearDraft: false };
  if (matched.status === 'running' || matched.status === 'cancelling') {
    return { status: 'pending', runId: matched.id, clearDraft: false };
  }
  if (matched.status === 'completed') {
    const unchanged = currentDraft.prompt === tracked.draft.prompt && currentDraft.file === tracked.draft.file;
    return { status: 'completed', runId: matched.id, clearDraft: unchanged };
  }
  if (matched.status === 'cancelled') {
    return { status: 'cancelled', runId: matched.id, clearDraft: false, notice: 'Envío cancelado: tu borrador se conservó.' };
  }
  return {
    status: 'failed',
    runId: matched.id,
    clearDraft: false,
    notice: 'La ejecución no se completó: tu borrador se conservó para que puedas revisarlo o reintentarlo.',
  };
}

export function workspaceError(error: unknown, context = ''): WorkspaceError {
  const detail = error instanceof Error ? error.message : String(error);
  const message = stripIpcErrorPrefix(error, detail);
  const folder = context === 'Guardando proyecto…';
  if (folder && /Esta carpeta ya pertenece a un proyecto/.test(message)) return { message: 'Esta carpeta ya pertenece a un proyecto. Elígelo en la lista de proyectos o selecciona otra carpeta.', detail, field: 'folder' };
  if (/ENOENT|ENOTDIR/i.test(detail)) return {
    message: folder ? 'No encontramos esa carpeta. Elige una carpeta existente y vuelve a guardar el proyecto.'
      : context === 'Abriendo resultado…' ? 'El archivo ya no está en esa ubicación. Actualiza la lista de archivos y vuelve a intentarlo.'
      : 'No encontramos un archivo necesario. Revisa la ubicación y vuelve a intentarlo.',
    detail, field: folder ? 'folder' : undefined,
  };
  if (/EACCES|EPERM/i.test(detail)) return { message: 'No se pudo acceder a la ubicación. Comprueba que tengas permiso para usarla y vuelve a intentarlo.', detail, field: folder ? 'folder' : undefined };
  // Preserve actionable domain messages; keep runtime/transport diagnostics in a disclosure.
  const known = /^(No se encontró |No encontramos |No se pudo abrir|No se pudieron cerrar|No se reconoce |Se denegó |Elige |Selecciona |Conecta |Recupera |Confirma |Escribe |Espera |Ya hay |La carpeta |El historial supera |Solo se abren |Usa una ruta |El agente |El modelo |La conexión |La sesión |El resultado |El visor |El control de revisión |La revisión |Los datos de entrada |Parámetros? de proyecto |No hay una ejecución |Esta tarea |Este permiso |Este proyecto |Operación |Acción |Movimiento |Aspecto |Opción de configuración )/;
  return { message: known.test(message) ? message : 'No se pudo completar la operación. Vuelve a intentarlo.', detail };
}
