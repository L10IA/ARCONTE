import type { ProjectTokenTotals } from '../../../../../packages/contracts/src/codex-project.ts';

export function ProjectUsage({ totals }: { totals?: ProjectTokenTotals }) {
  if (!totals) return null;
  const quota = totals.latestQuotaWindow;
  const fields: string[] = [];
  if (totals.reportedTotalRuns) fields.push(`${totals.totalTokens.toLocaleString('es-MX')} tokens registrados en el proyecto`);
  if (quota) {
    const percent = quota.remainingPercent != null ? `${quota.remainingPercent} % disponible`
      : quota.usedPercent != null ? `${quota.usedPercent} % consumido` : '';
    const observed = new Date(quota.observedAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
    fields.push([`Cuota ${quota.windowLabel}`, percent, `observada el ${observed}`].filter(Boolean).join(', '));
  }
  return fields.length ? (
    <p className="acp-note tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }}>
      {fields.join(' · ')}
    </p>
  ) : null;
}
