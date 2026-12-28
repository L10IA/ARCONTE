import type {
  DeliverableOutcomeRecord,
  DeliverableOutcomeStatus,
  ReadDeliverableResult,
} from '../../../../../../packages/contracts/src/deliverables.ts';

const WATCH_STATUS_LABELS: Record<'in-sync' | 'changed' | 'missing', string> = {
  'in-sync': 'sin cambios',
  changed: 'cambió',
  missing: 'no encontrada',
};

const OUTCOME_STATUS_LABELS: Record<DeliverableOutcomeStatus, string> = {
  pending: 'Pendiente',
  met: 'Cumplido',
  missed: 'Incumplido',
  inconclusive: 'No concluyente',
};

export function localOutcomeDate() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export interface SourcesAndOutcomesSectionProps {
  loaded: ReadDeliverableResult;
  busy: boolean;
  watchSourcePath: string;
  setWatchSourcePath: (value: string) => void;
  watchLastSummary: string;
  onLinkWatchedSource: () => void;
  onCheckWatchedSources: () => void;
  outcomeId: string;
  outcomeMetric: string;
  setOutcomeMetric: (value: string) => void;
  outcomeUnit: string;
  setOutcomeUnit: (value: string) => void;
  outcomeBaseline: string;
  setOutcomeBaseline: (value: string) => void;
  outcomeTarget: string;
  setOutcomeTarget: (value: string) => void;
  outcomeDate: string;
  setOutcomeDate: (value: string) => void;
  outcomeMeasured: string;
  setOutcomeMeasured: (value: string) => void;
  outcomeStatus: DeliverableOutcomeStatus;
  setOutcomeStatus: (status: DeliverableOutcomeStatus) => void;
  outcomeNotes: string;
  setOutcomeNotes: (value: string) => void;
  onSelectOutcome: (outcome?: DeliverableOutcomeRecord) => void;
  onRecordOutcome: () => void;
}

export function SourcesAndOutcomesSection({
  loaded,
  busy,
  watchSourcePath,
  setWatchSourcePath,
  watchLastSummary,
  onLinkWatchedSource,
  onCheckWatchedSources,
  outcomeId,
  outcomeMetric,
  setOutcomeMetric,
  outcomeUnit,
  setOutcomeUnit,
  outcomeBaseline,
  setOutcomeBaseline,
  outcomeTarget,
  setOutcomeTarget,
  outcomeDate,
  setOutcomeDate,
  outcomeMeasured,
  setOutcomeMeasured,
  outcomeStatus,
  setOutcomeStatus,
  outcomeNotes,
  setOutcomeNotes,
  onSelectOutcome,
  onRecordOutcome,
}: SourcesAndOutcomesSectionProps) {
  const sources = loaded.deliverable.watchedSources;
  const needsReview = sources.filter(source => source.status !== 'in-sync').length;
  const outcomeReady = !!(outcomeMetric.trim() && outcomeBaseline.trim() && outcomeTarget.trim() && outcomeDate.trim());
  return (
    <>
      <section className="acp-entry" style={{ marginTop: 12 }} data-testid="deliv-watch-card">
        <div className="acp-entry-heading">
          <h3>Comprobación manual de fuentes</h3>
          <span className="acp-badge">{sources.length} vinculadas · {needsReview} por revisar</span>
        </div>
        <p id="deliv-watch-hint" className="acp-note">
          {!sources.length ? 'Vincula el archivo del proyecto que sustenta este entregable. Por ejemplo, el CSV con las mediciones.'
            : needsReview ? 'Revisa los cambios y las fuentes faltantes antes de compartir el entregable.'
            : 'Vuelve a comprobar las fuentes antes de compartir esta versión.'}
        </p>
        <p className="acp-note">
          ARCONTE no vigila las fuentes en segundo plano: compara su huella cuando pulsas «Comprobar fuentes ahora».
        </p>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="deliv-watch-path">Ruta relativa dentro del proyecto</label>
            <input
              id="deliv-watch-path"
              aria-describedby="deliv-watch-hint"
              data-testid="deliv-watch-path-input"
              value={watchSourcePath}
              disabled={busy}
              onChange={e => setWatchSourcePath(e.target.value)}
              placeholder="data/metrics.csv"
            />
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="button"
            disabled={busy || !watchSourcePath.trim()}
            data-testid="deliv-watch-link-btn"
            onClick={onLinkWatchedSource}
          >
            Vincular fuente al entregable
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || loaded.deliverable.watchedSources.length === 0}
            data-testid="deliv-watch-check-btn"
            onClick={onCheckWatchedSources}
          >
            Comprobar fuentes ahora
          </button>
        </div>
        {watchLastSummary && <p className="acp-note" style={{ marginTop: 6 }}>{watchLastSummary}</p>}
        <ul className="org-tasks" style={{ marginTop: 6 }} data-testid="deliv-watch-list">
          {loaded.deliverable.watchedSources.map(w => (
            <li key={w.id}>
              <strong>
                {w.relativePath} · estado: {WATCH_STATUS_LABELS[w.status] ?? w.status}
              </strong>
              <span>
                Actual: {w.lastObservedSha256.slice(0, 10)}
                {w.previousSha256 ? ` · Anterior: ${w.previousSha256.slice(0, 10)}` : ''}
                {w.driftTaskTitle ? ` · Tarea borrador: ${w.driftTaskTitle}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="acp-entry" style={{ marginTop: 12 }} data-testid="deliv-outcomes-card">
        <h3>Medición de resultados posteriores</h3>
        <p className="acp-note">
          {outcomeId ? 'Actualizarás la métrica elegida. Registra lo que mediste y decide si alcanzaste el objetivo.'
            : 'Ajusta los valores de ejemplo y la fecha. Puedes guardar la meta ahora y volver después para registrar el resultado.'}
        </p>
        <label>
          Métrica a registrar o actualizar
          <select
            data-testid="deliv-outcome-select"
            value={outcomeId}
            disabled={busy}
            onChange={e =>
              onSelectOutcome(loaded.deliverable.outcomes.find(outcome => outcome.id === e.target.value))
            }
          >
            <option value="">Nueva métrica</option>
            {loaded.deliverable.outcomes.map(outcome => (
              <option key={outcome.id} value={outcome.id}>
                {outcome.metricName} · {outcome.checkDate}
              </option>
            ))}
          </select>
        </label>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="deliv-out-metric">Métrica de negocio o técnica</label>
            <input
              id="deliv-out-metric"
              maxLength={120}
              data-testid="deliv-outcome-metric"
              value={outcomeMetric}
              disabled={busy}
              onChange={e => setOutcomeMetric(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-unit">Unidad</label>
            <input
              id="deliv-out-unit"
              maxLength={40}
              value={outcomeUnit}
              disabled={busy}
              onChange={e => setOutcomeUnit(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-base">Valor inicial</label>
            <input
              id="deliv-out-base"
              maxLength={80}
              data-testid="deliv-outcome-baseline"
              value={outcomeBaseline}
              disabled={busy}
              onChange={e => setOutcomeBaseline(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-target">Objetivo</label>
            <input
              id="deliv-out-target"
              maxLength={80}
              data-testid="deliv-outcome-target"
              value={outcomeTarget}
              disabled={busy}
              onChange={e => setOutcomeTarget(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-date">Fecha de comprobación</label>
            <input
              id="deliv-out-date"
              data-testid="deliv-outcome-date"
              type="date"
              value={outcomeDate}
              disabled={busy}
              onChange={e => setOutcomeDate(e.target.value)}
            />
            <button type="button" className="button" disabled={busy} onClick={() => setOutcomeDate(localOutcomeDate())} data-testid="deliv-outcome-today">Usar la fecha de hoy</button>
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-measured">Resultado medido (opcional)</label>
            <input
              id="deliv-out-measured"
              maxLength={80}
              data-testid="deliv-outcome-measured"
              value={outcomeMeasured}
              disabled={busy}
              onChange={e => setOutcomeMeasured(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-status">Veredicto manual</label>
            <select
              id="deliv-out-status"
              data-testid="deliv-outcome-status"
              value={outcomeStatus}
              disabled={busy}
              onChange={e => setOutcomeStatus(e.target.value as DeliverableOutcomeStatus)}
            >
              <option value="pending">{OUTCOME_STATUS_LABELS.pending}</option>
              <option value="met">{OUTCOME_STATUS_LABELS.met}</option>
              <option value="missed">{OUTCOME_STATUS_LABELS.missed}</option>
              <option value="inconclusive">{OUTCOME_STATUS_LABELS.inconclusive}</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-out-notes">Notas</label>
            <input
              id="deliv-out-notes"
              maxLength={500}
              data-testid="deliv-outcome-notes"
              value={outcomeNotes}
              disabled={busy}
              onChange={e => setOutcomeNotes(e.target.value)}
            />
          </div>
        </div>
        <div className="forge-proof" style={{ marginTop: 12 }} data-testid="deliv-outcome-preview">
          {outcomeReady ? <>
            <strong>{outcomeMetric.trim()} · {outcomeDate}</strong>
            <div className="forge-form-grid">
              <div><span className="acp-note">Valor inicial</span><br />{outcomeBaseline.trim()} {outcomeUnit.trim()}</div>
              <div><span className="acp-note">Objetivo</span><br />{outcomeTarget.trim()} {outcomeUnit.trim()}</div>
              <div><span className="acp-note">Resultado medido</span><br />
                {outcomeMeasured.trim() ? <>{outcomeMeasured.trim()} {outcomeUnit.trim()}</> : 'Sin medición'}
              </div>
            </div>
            <p className="acp-note">{OUTCOME_STATUS_LABELS[outcomeStatus]} · El veredicto lo eliges tú.</p>
          </> : <p className="acp-note">Completa la métrica, el valor inicial, el objetivo y la fecha para guardar.</p>}
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="button primary"
            disabled={busy || !outcomeReady}
            data-testid="deliv-outcome-save-btn"
            onClick={onRecordOutcome}
          >
            {outcomeId ? 'Guardar resultado de la métrica' : 'Registrar métrica de resultado'}
          </button>
        </div>
        <ul className="org-tasks" style={{ marginTop: 6 }} data-testid="deliv-outcomes-list">
          {loaded.deliverable.outcomes.map(o => (
            <li key={o.id}>
              <strong>
                {o.metricName} · {OUTCOME_STATUS_LABELS[o.status]} · {o.baselineValue} → {o.targetValue} {o.unit}
              </strong>
              <span>
                Fecha: {o.checkDate} · Medido: {o.measuredValue ?? 'pendiente'}
                {o.notes ? ` · ${o.notes}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
