import type { StructuredTextDiff } from '../../../../../../packages/contracts/src/workflow-studio.ts';

/** Diferencias por bloques; cada bloque se puede recorrer con el teclado. */
export function StructuredDiffView({
  diff,
  testId,
}: {
  diff: StructuredTextDiff;
  testId?: string;
}) {
  return (
    <div className="acp-entry" data-testid={testId}>
      <div className="acp-entry-heading">
        <strong>{diff.path ? `Diferencias: ${diff.path}` : 'Diferencias estructuradas'}</strong>
        <span className="acp-badge">
          +{diff.addedLines} / -{diff.removedLines} · similitud {Math.round(diff.similarityRatio * 100)}%
        </span>
      </div>
      {diff.truncated && (
        <p className="acp-note">Resumen de diferencias truncado por tamaño. Los recuentos y la similitud son aproximados.</p>
      )}
      {diff.identical ? (
        <p className="acp-note">Sin diferencias entre ambas versiones.</p>
      ) : diff.onlyWhitespaceDiff ? (
        <p className="acp-note">Solo difieren espacios o saltos de línea.</p>
      ) : (
        <div className="proposed-diff">
          {diff.hunks.map((hunk, hIdx) => (
            <pre key={hIdx} tabIndex={0}>
              {`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n`}
              {hunk.lines.map((line, lIdx) => {
                const prefix = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' ';
                const cls =
                  line.kind === 'added'
                    ? 'diff-added'
                    : line.kind === 'removed'
                      ? 'diff-removed'
                      : undefined;
                return (
                  <span key={lIdx} className={cls}>
                    {`${prefix} ${line.text}\n`}
                  </span>
                );
              })}
            </pre>
          ))}
        </div>
      )}
    </div>
  );
}
