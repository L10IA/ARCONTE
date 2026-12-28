import type { FormEvent } from 'react';
import type { VisualA11yAuditReport, WcagContrastResult } from '../../../../../../packages/contracts/src/visual-studio.ts';

const AUDIT_STATUS_LABELS: Record<VisualA11yAuditReport['status'], string> = {
  pass: 'Aprobada (pass)',
  'needs-fixes': 'Requiere correcciones (needs-fixes)',
  undeterminable: 'Indeterminable automáticamente (undeterminable)',
  'no-targets': 'Sin archivos objetivo (no-targets)',
};

export interface WcagAuditSectionProps {
  projectId: string;
  busy: boolean;
  auditFg: string;
  setAuditFg: (value: string) => void;
  auditBg: string;
  setAuditBg: (value: string) => void;
  auditPaths: string;
  setAuditPaths: (value: string) => void;
  wcagEvaluation: { result: WcagContrastResult | null; error: string | null };
  reports: VisualA11yAuditReport[];
  onRunAudit: (event: FormEvent) => void;
}

/** Inspector de contraste en vivo y auditoría visual y de accesibilidad de archivos del proyecto. */
export function WcagAuditSection({
  projectId,
  busy,
  auditFg,
  setAuditFg,
  auditBg,
  setAuditBg,
  auditPaths,
  setAuditPaths,
  wcagEvaluation,
  reports,
  onRunAudit,
}: WcagAuditSectionProps) {
  return (
    <form onSubmit={onRunAudit} className="acp-entry" aria-labelledby="vs-audit-heading">
      <h3 id="vs-audit-heading">4. Inspector de contraste en vivo y auditoría visual y de accesibilidad</h3>
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="vs-audit-fg">Color de primer plano (#RGB o #RRGGBB)</label>
          <input
            id="vs-audit-fg"
            value={auditFg}
            disabled={busy}
            onChange={e => setAuditFg(e.target.value)}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="vs-audit-bg">Color de fondo (#RGB o #RRGGBB)</label>
          <input
            id="vs-audit-bg"
            value={auditBg}
            disabled={busy}
            onChange={e => setAuditBg(e.target.value)}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="vs-audit-paths">Rutas relativas a auditar (opcional; vacío = automático)</label>
          <input
            id="vs-audit-paths"
            value={auditPaths}
            disabled={busy}
            placeholder="index.html, styles.css"
            onChange={e => setAuditPaths(e.target.value)}
          />
        </div>
      </div>

      <div className="acp-note" data-testid="vs-wcag-preview" aria-live="polite" style={{ marginTop: 8 }}>
        {wcagEvaluation.result ? (
          <>
            Contraste WCAG 2.1 ({wcagEvaluation.result.foreground} / {wcagEvaluation.result.background}):{' '}
            <strong>{wcagEvaluation.result.ratio}:1</strong> · AA normal:{' '}
            {wcagEvaluation.result.aaNormal ? 'Sí' : 'No'} · AA grande:{' '}
            {wcagEvaluation.result.aaLarge ? 'Sí' : 'No'} · AAA normal:{' '}
            {wcagEvaluation.result.aaaNormal ? 'Sí' : 'No'} · AAA grande:{' '}
            {wcagEvaluation.result.aaaLarge ? 'Sí' : 'No'}
          </>
        ) : (
          <span>Error WCAG: {wcagEvaluation.error}</span>
        )}
      </div>

      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="submit"
          className="button primary"
          disabled={busy || !projectId}
          data-testid="vs-run-audit-btn"
        >
          Ejecutar auditoría visual y de accesibilidad
        </button>
      </div>

      <div className="forge-audit-list" data-testid="vs-audit-results" style={{ marginTop: 10 }}>
        {reports.map(report => (
          <div key={report.id} className="forge-audit-item">
            <div>
              <strong>{AUDIT_STATUS_LABELS[report.status]}</strong> · Archivos: {report.filesAnalyzed} · Imágenes:{' '}
              {report.imagesChecked} · Pares de color: {report.colorPairsChecked}
            </div>
            <div className="acp-note">
              Errores: {report.counts.errors} · Advertencias: {report.counts.warnings} · Información:{' '}
              {report.counts.info} · Indeterminables: {report.counts.undeterminable} · Aprobadas:{' '}
              {report.counts.passedChecks}
            </div>
            <div className="acp-note">{report.summary}</div>
            {report.findings.map(finding => (
              <div key={finding.id} className="acp-note">
                [{finding.severity}] {finding.ruleId} · {finding.file}:{finding.line} — {finding.message}
              </div>
            ))}
          </div>
        ))}
      </div>
    </form>
  );
}
