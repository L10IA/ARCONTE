import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  RestoreTaskPointResult,
  TaskRestorePointManifest,
  WorkQueueItem,
} from '../../../../../../packages/contracts/src/work-queue.ts';

export interface RestorePointsSectionProps {
  projectPrefix: (id: string) => string;
  busy: boolean;
  items: WorkQueueItem[];
  restorePoints: TaskRestorePointManifest[];
  rpItemId: string;
  setRpItemId: (value: string) => void;
  rpPaths: string;
  setRpPaths: (value: string) => void;
  rpLabel: string;
  setRpLabel: (value: string) => void;
  lastRestoreResult: RestoreTaskPointResult | null;
  onCreateRestorePoint: (event: FormEvent) => void;
  onRestorePoint: (restorePointId: string) => void;
}

/** Puntos de restauración por tarea: crear, listar y restaurar con confirmación previa. */
export function RestorePointsSection({
  projectPrefix,
  busy,
  items,
  restorePoints,
  rpItemId,
  setRpItemId,
  rpPaths,
  setRpPaths,
  rpLabel,
  setRpLabel,
  lastRestoreResult,
  onCreateRestorePoint,
  onRestorePoint,
}: RestorePointsSectionProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [confirming, setConfirming] = useState<TaskRestorePointManifest | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirming && !dialog.open) dialog.showModal();
    else if (!confirming && dialog.open) dialog.close();
  }, [confirming]);

  const confirm = () => {
    if (!confirming) return;
    const id = confirming.restorePointId;
    setConfirming(null);
    onRestorePoint(id);
  };

  return (
    <section className="acp-entry" aria-labelledby="rp-heading">
      <form onSubmit={onCreateRestorePoint}>
        <h3 id="rp-heading" tabIndex={-1}>6. Puntos de restauración por tarea (máx. 2 MB por archivo · 10 MB en total)</h3>
        <p className="acp-note qa-advice" id="rp-paths-hint">
          {items.length
            ? 'Elige la tarea antes de editar los archivos. Indica las rutas desde la carpeta de su proyecto, separadas por comas. El respaldo solo incluye esos archivos.'
            : 'Agrega una tarea a la cola para guardar una copia de sus archivos antes de modificarlos.'}
        </p>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="rp-item-id">Tarea de la cola</label>
            <select
              id="rp-item-id"
              data-testid="rp-item-select"
              value={rpItemId}
              disabled={busy || !items.length}
              onChange={e => setRpItemId(e.target.value)}
            >
              {!items.length ? (
                <option value="">Encola primero una tarea</option>
              ) : (
                items.map(item => (
                  <option key={item.id} value={item.id}>
                    {projectPrefix(item.projectId)}{item.title} ({item.id})
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="rp-paths">Rutas relativas a respaldar</label>
            <input
              id="rp-paths"
              aria-describedby="rp-paths-hint"
              value={rpPaths}
              required
              disabled={busy}
              onChange={e => setRpPaths(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="rp-label">Etiqueta</label>
            <input
              id="rp-label"
              value={rpLabel}
              disabled={busy}
              onChange={e => setRpLabel(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !rpItemId}
            data-testid="rp-create-btn"
          >
            Crear punto de restauración
          </button>
        </div>
      </form>

      {lastRestoreResult && (
        <div className="acp-note" data-testid="rp-last-restore" style={{ marginTop: 8 }}>
          Restaurado {lastRestoreResult.restorePointId} · {lastRestoreResult.restoredFiles} archivo(s) ·
          Respaldo previo automático: {lastRestoreResult.preRestorePointId} · {lastRestoreResult.detail}
        </div>
      )}

      <div className="forge-audit-list" data-testid="rp-list" style={{ marginTop: 10 }}>
        {restorePoints.map(rp => (
          <div key={rp.restorePointId} className="forge-audit-item">
            <div>
              <strong>{projectPrefix(rp.projectId)}{rp.label}</strong> ({rp.restorePointId}) · tarea {rp.queueItemId} ·{' '}
              {rp.files.length} archivo(s) · {rp.totalBytes} B · SHA{' '}
              <span className="forge-meta-mono">{rp.manifestSha256.slice(0, 12)}</span>
            </div>
            <div className="acp-actions" style={{ marginTop: 4 }}>
              <button
                type="button"
                className="button"
                disabled={busy}
                data-testid={`rp-restore-${rp.restorePointId}`}
                onClick={() => setConfirming(rp)}
              >
                Restaurar punto
              </button>
            </div>
          </div>
        ))}
      </div>

      <dialog
        ref={dialogRef}
        data-testid="rp-confirm-dialog"
        aria-labelledby="rp-confirm-title"
        onCancel={() => setConfirming(null)}
      >
        <h3 id="rp-confirm-title">{confirming && projectPrefix(confirming.projectId)}¿Restaurar este punto?</h3>
        {confirming && (
          <>
            <p>
              <strong>{confirming.label}</strong> · tarea {confirming.queueItemId} · {confirming.files.length} archivo(s)
            </p>
            <p className="acp-note">
              Los archivos de este punto sustituirán a los actuales. Antes, ARCONTE guarda un respaldo automático del estado actual.
            </p>
          </>
        )}
        <div className="acp-actions">
          <button type="button" className="button" onClick={() => setConfirming(null)}>
            Cancelar
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            data-testid="rp-confirm-restore"
            onClick={confirm}
          >
            Restaurar
          </button>
        </div>
      </dialog>
    </section>
  );
}
