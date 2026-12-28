import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  BackupManifest,
  BackupVerificationResult,
  ContinuitySnapshot,
} from '../../../../../packages/contracts/src/continuity-backup.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { errorText } from './panel-feedback.ts';
import { QuotaCoveragePanel } from './quota-checkpoint.tsx';

const dateTimeFormat = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatBackupDate(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : dateTimeFormat.format(parsed);
}

export function BackupVerificationNotice({ result }: { result: BackupVerificationResult }) {
  const announce = useLiveAnnounce();
  const count = result.missingFiles.length;
  const label =
    result.status === 'incomplete-legacy'
      ? 'Incompleto (formato anterior, ' + count + (count === 1 ? ' referencia sin archivo)' : ' referencias sin archivo)')
      : result.status === 'verified-with-omissions'
        ? 'Íntegro con ausencias declaradas (' + count + ')'
        : result.valid
          ? 'Íntegro'
          : 'Corrupto';
  return (
    <p
      className={`status-banner ${result.valid ? 'is-success' : 'is-error'}`}
      data-testid="continuity-verification"
      aria-live={announce ? 'polite' : 'off'}
    >
      Verificación de {result.backupId}: <strong>{label}</strong> — {result.detail}
    </p>
  );
}

export function ContinuityBackupPanel({ active }: { active: boolean }) {
  const api = window.arconte.continuity;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<ContinuitySnapshot | null>(null);
  const [label, setLabel] = useState('Respaldo manual previo a cambios');
  const [verification, setVerification] = useState<BackupVerificationResult | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<BackupManifest | null>(null);
  const restoreDialogRef = useRef<HTMLDialogElement>(null);

  const refresh = useCallback(async () => {
    try {
      const current = await api.getSnapshot();
      setSnapshot(current);
      if (current.lastRestore) setStatusMessage(current.lastRestore.detail);
    } catch (err) {
      setError(errorText(err));
    }
  }, [api]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  useEffect(() => {
    const dialogEl = restoreDialogRef.current;
    if (!dialogEl) return;
    if (pendingRestore) {
      if (!dialogEl.open && typeof dialogEl.showModal === 'function') {
        dialogEl.showModal();
      }
    } else if (dialogEl.open) {
      dialogEl.close();
    }
  }, [pendingRestore]);

  const runAction = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setStatusMessage('');
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await api.createBackup({ label: label.trim() || undefined });
      setSnapshot(res.snapshot);
      setStatusMessage(`Respaldo ${res.manifest.backupId} creado (${res.manifest.files.length} archivos con SHA-256).`);
    });
  };

  const handleConfirmRestore = () => {
    if (!pendingRestore) return;
    const targetId = pendingRestore.backupId;
    setPendingRestore(null);
    void runAction(async () => {
      await api.restoreBackup(targetId);
      setStatusMessage('Restauración programada. ARCONTE se reiniciará para aplicarla.');
    });
  };

  return (
    <div className="forge-workbench" data-testid="continuity-backup-panel">
      <div className="acp-section-heading">
        <h2>Copias de seguridad verificadas y restauración</h2>
        <span className="acp-badge">{snapshot ? `${snapshot.backups.length} respaldos` : '…'}</span>
      </div>

      {error && (
        <p className="status-banner is-error" role="alert" data-testid="continuity-error">
          {error}
        </p>
      )}
      {statusMessage && (
        <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="continuity-status">
          {statusMessage}
        </p>
      )}

      <form onSubmit={handleCreate} className="acp-entry">
        <div className="acp-field">
          <label htmlFor="continuity-label">Etiqueta del respaldo</label>
          <input id="continuity-label" value={label} disabled={busy} onChange={e => setLabel(e.target.value)} />
        </div>
        <div className="acp-actions">
          <button type="submit" className="button primary" disabled={busy} data-testid="continuity-create-btn">
            Crear respaldo verificado
          </button>
        </div>
      </form>

      {verification && <BackupVerificationNotice result={verification} />}

      <QuotaCoveragePanel />

      {snapshot && snapshot.backups.length > 0 && (
        <ul className="org-tasks" data-testid="continuity-backups-list">
          {snapshot.backups.map(bkp => (
            <li key={bkp.backupId}>
              <strong>
                {bkp.label} ({bkp.backupId})
              </strong>
              <span>
                {formatBackupDate(bkp.createdAt)} · v{bkp.appVersion} · {bkp.files.length} archivo(s) · huella{' '}
                {bkp.manifestSha256.slice(0, 12)}
              </span>
              <div className="acp-actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`continuity-verify-${bkp.backupId}`}
                  onClick={() =>
                    void runAction(async () => {
                      setVerification(await api.verifyBackup(bkp.backupId));
                    })
                  }
                >
                  Verificar integridad
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`continuity-restore-${bkp.backupId}`}
                  onClick={() => setPendingRestore(bkp)}
                >
                  {bkp.schemaVersion === 1
                    ? 'Restaurar parcialmente (formato anterior)'
                    : bkp.declaredMissing?.length
                      ? 'Restaurar con ausencias declaradas'
                      : 'Restaurar respaldo'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <dialog
        ref={restoreDialogRef}
        id="continuity-restore-confirm-dialog"
        data-testid="continuity-restore-confirm-dialog"
        aria-labelledby="continuity-restore-dialog-title"
        className="settings-confirm-dialog"
        onCancel={event => {
          event.preventDefault();
          setPendingRestore(null);
        }}
      >
        {pendingRestore && (
          <div className="settings-dialog-body">
            <h3 id="continuity-restore-dialog-title">Confirmar restauración de respaldo</h3>
            <p>
              Vas a restaurar <strong>{pendingRestore.label}</strong> ({pendingRestore.backupId}), creado el{' '}
              {formatBackupDate(pendingRestore.createdAt)} con {pendingRestore.files.length} archivo(s) (v
              {pendingRestore.appVersion}).
            </p>
            <p className="meta">
              ARCONTE creará primero una reserva previa, revocará los permisos activos al restaurar y se reiniciará
              automáticamente para completar la operación.
            </p>
            <div className="acp-actions">
              <button
                type="button"
                className="button"
                data-testid="continuity-restore-cancel-btn"
                onClick={() => setPendingRestore(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                data-testid="continuity-restore-confirm-btn"
                onClick={handleConfirmRestore}
              >
                Confirmar y reiniciar ARCONTE
              </button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
