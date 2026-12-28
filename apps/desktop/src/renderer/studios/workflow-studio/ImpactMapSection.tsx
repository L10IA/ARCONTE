import type { FormEvent } from 'react';
import type { WorkflowStudioSnapshot } from '../../../../../../packages/contracts/src/workflow-studio.ts';

export interface ImpactMapSectionProps {
  projectId: string;
  busy: boolean;
  snapshot: WorkflowStudioSnapshot | null;
  impactPathsCsv: string;
  setImpactPathsCsv: (value: string) => void;
  impactRunId: string;
  setImpactRunId: (value: string) => void;
  impactComparisonId: string;
  setImpactComparisonId: (value: string) => void;
  onAnalyzeImpact: (event: FormEvent) => void;
}

export function ImpactMapSection({
  projectId,
  busy,
  snapshot,
  impactPathsCsv,
  setImpactPathsCsv,
  impactRunId,
  setImpactRunId,
  impactComparisonId,
  setImpactComparisonId,
  onAnalyzeImpact,
}: ImpactMapSectionProps) {
  return (
    <form onSubmit={onAnalyzeImpact} className="acp-entry">
      <h3>Mapa determinista de impacto de archivos (solo lectura)</h3>
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="wfstudio-impact-paths">Archivos modificados (separados por coma)</label>
          <input
            id="wfstudio-impact-paths"
            value={impactPathsCsv}
            disabled={busy}
            onChange={e => setImpactPathsCsv(e.target.value)}
            placeholder="src/core.ts, docs/architecture.md"
          />
        </div>
        <div className="acp-field">
          <label htmlFor="wfstudio-impact-run">Vincular ejecución (opcional)</label>
          <select
            id="wfstudio-impact-run"
            value={impactRunId}
            disabled={busy}
            onChange={e => setImpactRunId(e.target.value)}
          >
            <option value="">Sin ejecución</option>
            {(snapshot?.runs ?? []).map(r => (
              <option key={r.id} value={r.id}>{r.title}</option>
            ))}
          </select>
        </div>
        <div className="acp-field">
          <label htmlFor="wfstudio-impact-cmp">Vincular comparación (opcional)</label>
          <select
            id="wfstudio-impact-cmp"
            value={impactComparisonId}
            disabled={busy}
            onChange={e => setImpactComparisonId(e.target.value)}
          >
            <option value="">Sin comparación</option>
            {(snapshot?.comparisons ?? []).map(c => (
              <option key={c.id} value={c.id}>{c.promptSummary}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="submit"
          className="button primary"
          disabled={busy || !projectId}
          data-testid="wfstudio-impact-btn"
        >
          Calcular mapa de impacto
        </button>
      </div>

      {snapshot?.lastImpactMap && (
        <div style={{ marginTop: 10 }} data-testid="wfstudio-impact-result">
          <p className="acp-note">
            Escaneados: {snapshot.lastImpactMap.scannedFilesCount} archivos ·{' '}
            Afectados: {snapshot.lastImpactMap.touchedFiles.length} ·{' '}
            Dependencias directas: {snapshot.lastImpactMap.directDependencies.length} ·{' '}
            Dependientes inversos: {snapshot.lastImpactMap.reverseDependents.length} ·{' '}
            Riesgos de solapamiento: {snapshot.lastImpactMap.overlapRisks.length}
          </p>
          {snapshot.lastImpactMap.overlapRisks.length > 0 && (
            <ul className="org-tasks" style={{ marginTop: 6 }}>
              {snapshot.lastImpactMap.overlapRisks.map((risk, idx) => (
                <li key={`${risk.relativePath}-${idx}`}>
                  <strong>[{risk.severity}] {risk.relativePath} ({risk.reason})</strong>
                  <span>{risk.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}
