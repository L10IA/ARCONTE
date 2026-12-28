import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AlertChannel, PowerAndAlertsSnapshot } from '../../../../../packages/contracts/src/power.ts';
import type {
  ShutdownDrainMode,
  ShutdownDrainPolicy,
  ShutdownDrainSnapshot,
} from '../../../../../packages/contracts/src/power-e9.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { errorText, usePanelFeedback } from './panel-feedback.ts';

const IN_PROGRESS_STATES = ['armed', 'draining', 'finalizing', 'countdown', 'executing', 'executed'];

export function ShutdownDrainPanel({ active }: { active: boolean }) {
  const api = window.arconte.power;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<ShutdownDrainSnapshot | null>(null);
  const { busy, error, setError, notice, runAction } = usePanelFeedback();

  const [mode, setMode] = useState<ShutdownDrainMode>('forced');
  const [policy, setPolicy] = useState<ShutdownDrainPolicy>('standard');
  const [reason, setReason] = useState('Fin de jornada controlada');
  const [countdownSeconds, setCountdownSeconds] = useState('60');
  const [cancelReason, setCancelReason] = useState('Cancelado por el usuario desde ventana');

  const refresh = useCallback(async () => {
    try {
      setSnapshot(await api.getDrainSnapshot());
    } catch (err) {
      setError(errorText(err));
    }
  }, [api, setError]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  const liveDrainState = snapshot?.state;
  useEffect(() => {
    if (!active || !liveDrainState) return;
    if (!IN_PROGRESS_STATES.includes(liveDrainState)) return;
    const timer = setInterval(() => {
      void refresh();
    }, 1000);
    return () => clearInterval(timer);
  }, [active, liveDrainState, refresh]);

  const handleArm = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const parsed = Number.parseInt(countdownSeconds, 10);
      const next = await api.armDrainShutdown({
        mode,
        policy,
        reason: reason.trim(),
        countdownSeconds: Number.isFinite(parsed) ? parsed : 60,
        // El aviso está a la vista y el proceso principal lo confirma con un diálogo nativo.
        ...(mode === 'forced' ? { acknowledgeForced: true } : {}),
      });
      setSnapshot(next);
    }, 'Apagado automático armado.');
  };

  const handleRefresh = () =>
    void runAction(async () => {
      setSnapshot(await api.refreshDrainShutdown());
    }, 'Inventario y estado de apagado actualizados.');

  const handleCancel = () =>
    void runAction(async () => {
      setSnapshot(await api.cancelDrainShutdown(cancelReason.trim() || 'Cancelado por el usuario'));
    }, 'Apagado automático cancelado.');

  const inProgress = Boolean(snapshot && IN_PROGRESS_STATES.includes(snapshot.state));
  const cancellable = Boolean(
    snapshot && ['armed', 'draining', 'finalizing', 'countdown'].includes(snapshot.state),
  );

  return (
    <section className="settings-card" data-testid="shutdown-drain-panel">
      <div className="acp-section-heading">
        <h2>Apagado automático con drenaje</h2>
        <span className="acp-badge" data-testid="drain-state-badge">
          Estado: {snapshot?.state ?? '…'}
        </span>
      </div>
      <p className="acp-note">
        Inventario en vivo de tareas, cola y agentes activos. También puedes cancelar el apagado desde el icono de la
        bandeja del sistema.
      </p>

      {error && (
        <p className="status-banner is-error" role="alert" data-testid="drain-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="drain-notice">
          {notice}
        </p>
      )}

      {snapshot?.forcedModeActive && snapshot.intent?.forcedWarning && (
        <div className="status-banner is-error" role="alert" data-testid="drain-active-forced-warning">
          <strong>MODO FORZADO ACTIVO:</strong> {snapshot.intent.forcedWarning}
        </div>
      )}

      <form onSubmit={handleArm} className="acp-entry">
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="drain-mode">Modo de apagado</label>
            <select
              id="drain-mode"
              data-testid="drain-mode-select"
              value={mode}
              disabled={busy}
              onChange={e => setMode(e.target.value === 'forced' ? 'forced' : 'normal')}
            >
              <option value="forced">Forzado (cierra los programas abiertos)</option>
              <option value="normal">Normal (un programa abierto puede impedirlo)</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="drain-policy">Política de drenaje</label>
            <select
              id="drain-policy"
              data-testid="drain-policy-select"
              value={policy}
              disabled={busy}
              onChange={e => setPolicy(e.target.value === 'strict' ? 'strict' : 'standard')}
            >
              <option value="standard">Estándar (esperar a que todo termine)</option>
              <option value="strict">Estricta (solo si resultados requeridos pasan)</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="drain-reason">Motivo</label>
            <input
              id="drain-reason"
              data-testid="drain-reason-input"
              value={reason}
              required
              disabled={busy}
              onChange={e => setReason(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="drain-countdown">Cuenta regresiva visible (10–3600 s)</label>
            <input
              id="drain-countdown"
              data-testid="drain-countdown-input"
              type="number"
              min={10}
              max={3600}
              value={countdownSeconds}
              disabled={busy}
              onChange={e => setCountdownSeconds(e.target.value)}
            />
          </div>
        </div>

        {mode === 'forced' && (
          <div className="status-banner is-error" role="alert" style={{ marginTop: 8 }} data-testid="drain-forced-warning">
            <strong>AVISO DE MODO FORZADO:</strong> al terminar el trabajo de ARCONTE, Windows cerrará a la fuerza los
            demás programas. Guarda antes lo que tengas abierto: ARCONTE no ve ni espera el trabajo de otras aplicaciones.
          </div>
        )}

        <div className="acp-field" style={{ marginTop: 8 }}>
          <label htmlFor="drain-cancel-reason">Motivo de cancelación (opcional)</label>
          <input
            id="drain-cancel-reason"
            value={cancelReason}
            disabled={busy}
            onChange={e => setCancelReason(e.target.value)}
          />
        </div>

        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || inProgress}
            data-testid="drain-arm-btn"
          >
            Armar apagado
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid="drain-refresh-btn"
            onClick={handleRefresh}
          >
            Actualizar estado
          </button>
          <button
            type="button"
            className="button"
            disabled={busy || !cancellable}
            data-testid="drain-cancel-btn"
            onClick={handleCancel}
          >
            Cancelar / desarmar apagado
          </button>
        </div>
      </form>

      {snapshot && (
        <div className="acp-note" style={{ marginTop: 8 }} data-testid="drain-summary-info">
          Admisión: <strong>{snapshot.admission}</strong> · Trabajos activos observados:{' '}
          <strong>{snapshot.inventory?.activeWorkCount ?? 0}</strong> · Cuenta restante:{' '}
          <strong>{snapshot.intent ? `${snapshot.intent.countdownRemainingSeconds} s` : '—'}</strong>
          {snapshot.blockedReason && <> · Bloqueo: {snapshot.blockedReason}</>}
          {snapshot.cancelReason && <> · Cancelación: {snapshot.cancelReason}</>}
          {snapshot.failureReason && <> · Fallo: {snapshot.failureReason}</>}
        </div>
      )}
    </section>
  );
}

export function PowerAndAlertsPanel({
  active,
  labSimulatorsEnabled = true,
}: {
  active: boolean;
  labSimulatorsEnabled?: boolean;
}) {
  const api = window.arconte.power;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<PowerAndAlertsSnapshot | null>(null);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  // Shutdown controls
  const [mode, setMode] = useState<'normal' | 'forced'>('normal');
  const [reason, setReason] = useState('Fin de jornada controlada');
  const [countdownSeconds, setCountdownSeconds] = useState('15');
  const [activeWorkCount, setActiveWorkCount] = useState('1');
  const [blockedReason, setBlockedReason] = useState('');
  const [cancelReason, setCancelReason] = useState('Pospuesto por revisión del usuario');

  // Verified alerts controls
  const [alertChannel, setAlertChannel] = useState<AlertChannel>('muse-verified');
  const [alertProjectId, setAlertProjectId] = useState('Arconte-Desktop');
  const [alertTitle, setAlertTitle] = useState('Aviso de entrega');
  const [alertMessage, setAlertMessage] = useState('Verificación local completada sin errores.');
  const [alertProvenance, setAlertProvenance] = useState('arconte:governance-panel');

  const refresh = useCallback(async () => {
    try {
      setSnapshot(await api.getSnapshot());
    } catch (err) {
      setError(errorText(err));
    }
  }, [api]);

  useEffect(() => {
    if (active && labSimulatorsEnabled) void refresh();
  }, [active, labSimulatorsEnabled, refresh]);

  const handleArm = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const parsedCountdown = Number.parseInt(countdownSeconds, 10);
      const parsedActive = Number.parseInt(activeWorkCount, 10);
      const next = await api.armShutdown({
        mode,
        reason: reason.trim(),
        countdownSeconds: Number.isFinite(parsedCountdown) ? parsedCountdown : 15,
        activeWorkCount: Number.isFinite(parsedActive) ? parsedActive : 0,
      });
      setSnapshot(next);
    }, 'Secuencia de apagado simulada armada.');
  };

  const handleAdvance = () =>
    void runAction(async () => {
      const parsedActive = Number.parseInt(activeWorkCount, 10);
      const next = await api.advanceShutdown({
        activeWorkCount: Number.isFinite(parsedActive) ? parsedActive : 0,
        ...(blockedReason.trim() ? { blockedReason: blockedReason.trim() } : {}),
      });
      setSnapshot(next);
    }, 'Estado de apagado simulado actualizado.');

  const handleCancel = () =>
    void runAction(async () => {
      const next = await api.cancelShutdown({
        ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
      });
      setSnapshot(next);
    }, 'Secuencia de apagado cancelada.');

  const handleSendAlert = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await api.sendVerifiedAlert({
        channel: alertChannel,
        projectId: alertProjectId.trim(),
        title: alertTitle.trim(),
        message: alertMessage.trim(),
        provenance: alertProvenance.trim(),
      });
      setSnapshot(res.snapshot);
      setNotice(
        `Aviso ${res.receipt.channel} (${res.receipt.status}) registrado con SHA-256 ${res.receipt.payloadSha256.slice(0, 12)}.`,
      );
    });
  };

  if (!labSimulatorsEnabled) {
    return (
      <div className="forge-workbench" data-testid="power-panel-disabled">
        <p className="status-banner is-notice">
          El simulador de energía no está disponible en la versión distribuida.
        </p>
      </div>
    );
  }

  return (
    <div className="forge-workbench" data-testid="power-panel">
      <div className="acp-section-heading">
        <h2>Simulador de energía y avisos verificados (laboratorio)</h2>
        <span className="acp-badge" data-testid="power-state-badge">
          Estado: {snapshot?.state ?? '…'}
        </span>
      </div>

      <p className="acp-note" data-testid="power-adapter-badge">
        Adaptador activo: <strong>{snapshot?.adapter ?? 'simulated-safe'}</strong> · Ejecución real de{' '}
        <code>shutdown.exe</code> bloqueada permanentemente ({snapshot?.realExecutionBlocked ? 'verificado' : '…'}).
      </p>

      {error && <p className="status-banner is-error" role="alert" data-testid="power-error">{error}</p>}
      {notice && <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="power-notice">{notice}</p>}

      <form onSubmit={handleArm} className="acp-entry">
        <strong>Máquina de estados determinista de apagado seguro</strong>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="power-mode">Modo</label>
            <select
              id="power-mode"
              value={mode}
              disabled={busy}
              onChange={e => setMode(e.target.value === 'forced' ? 'forced' : 'normal')}
            >
              <option value="normal">Normal (espera drenado)</option>
              <option value="forced">Forzado (simulado)</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="power-reason">Motivo del apagado</label>
            <input
              id="power-reason"
              value={reason}
              required
              disabled={busy}
              onChange={e => setReason(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="power-countdown">Cuenta regresiva (s)</label>
            <input
              id="power-countdown"
              type="number"
              min={0}
              max={3600}
              value={countdownSeconds}
              disabled={busy}
              onChange={e => setCountdownSeconds(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="power-active-work">Trabajos activos observados</label>
            <input
              id="power-active-work"
              type="number"
              min={0}
              value={activeWorkCount}
              disabled={busy}
              onChange={e => setActiveWorkCount(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="power-blocked-reason">Motivo de bloqueo al avanzar (opcional)</label>
            <input
              id="power-blocked-reason"
              value={blockedReason}
              disabled={busy}
              onChange={e => setBlockedReason(e.target.value)}
              placeholder="Ej. Archivo abierto sin guardar"
            />
          </div>
          <div className="acp-field">
            <label htmlFor="power-cancel-reason">Motivo de cancelación</label>
            <input
              id="power-cancel-reason"
              value={cancelReason}
              disabled={busy}
              onChange={e => setCancelReason(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button type="submit" className="button primary" disabled={busy} data-testid="power-arm-btn">
            Armar apagado simulado
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid="power-advance-btn"
            onClick={handleAdvance}
          >
            Avanzar estado
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid="power-cancel-btn"
            onClick={handleCancel}
          >
            Cancelar apagado
          </button>
        </div>

        {snapshot && (
          <div className="acp-note" style={{ marginTop: 8 }} data-testid="power-intent-info">
            {snapshot.intent
              ? `Intención ${snapshot.intent.id} · modo ${snapshot.intent.mode} · estado ${snapshot.state} · trabajos activos ${snapshot.activeWorkCount}`
              : 'Sin intención de apagado armada.'}
            {snapshot.simulatedCommand && (
              <>
                {' '}· Comando simulado: <span className="forge-meta-mono">{snapshot.simulatedCommand}</span>
              </>
            )}
            {snapshot.blockedReason && <> · Bloqueo: {snapshot.blockedReason}</>}
            {snapshot.cancelReason && <> · Cancelación: {snapshot.cancelReason}</>}
          </div>
        )}
      </form>

      <form onSubmit={handleSendAlert} className="acp-entry">
        <strong>Avisos verificados con recibo SHA-256 (bandeja local / Muse)</strong>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="alert-channel">Canal</label>
            <select
              id="alert-channel"
              value={alertChannel}
              disabled={busy}
              onChange={e =>
                setAlertChannel(e.target.value === 'local-tray' ? 'local-tray' : 'muse-verified')
              }
            >
              <option value="muse-verified">Muse verificado</option>
              <option value="local-tray">Bandeja local</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="alert-project">Proyecto</label>
            <input
              id="alert-project"
              value={alertProjectId}
              required
              disabled={busy}
              onChange={e => setAlertProjectId(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="alert-title">Título del aviso</label>
            <input
              id="alert-title"
              value={alertTitle}
              required
              disabled={busy}
              onChange={e => setAlertTitle(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="alert-provenance">Procedencia verificable</label>
            <input
              id="alert-provenance"
              value={alertProvenance}
              required
              disabled={busy}
              onChange={e => setAlertProvenance(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-field" style={{ marginTop: 8 }}>
          <label htmlFor="alert-message">Mensaje</label>
          <input
            id="alert-message"
            value={alertMessage}
            required
            disabled={busy}
            onChange={e => setAlertMessage(e.target.value)}
          />
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy}
            data-testid="power-alert-send-btn"
          >
            Enviar aviso verificado
          </button>
        </div>
      </form>

      {snapshot && snapshot.alerts.length > 0 && (
        <div className="acp-entry" data-testid="power-alerts-list">
          <strong>Recibos de avisos verificados ({snapshot.alerts.length})</strong>
          <ul className="org-tasks" style={{ marginTop: 8 }}>
            {[...snapshot.alerts].reverse().map(receipt => (
              <li key={receipt.id}>
                <strong>{receipt.title} ({receipt.channel} · {receipt.status})</strong>
                <span>
                  Proyecto {receipt.projectId} · procedencia {receipt.provenance} · sha256{' '}
                  {receipt.payloadSha256.slice(0, 12)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
