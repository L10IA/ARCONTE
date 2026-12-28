import { ModelLabel } from '../../ui/model-identity.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DeliverableProvenanceKind, ReadDeliverableResult } from '../../../../../../packages/contracts/src/deliverables.ts';
import type { StructuredTextDiff } from '../../../../../../packages/contracts/src/workflow-studio.ts';
import { StructuredDiffView } from '../shared/StructuredDiffView.tsx';
import type { EditDraft, editSelection } from './editor-draft.ts';

const PROVENANCE_LABELS: Record<DeliverableProvenanceKind, string> = {
  'user-authored': 'autoría del usuario',
  'agent-generated': 'generado por agente',
  'hybrid-edited': 'edición híbrida',
  'imported-untrusted': 'importado sin verificar',
};

export interface DeliverableEditorSectionProps {
  loaded: ReadDeliverableResult;
  draft: EditDraft;
  updateDraft: (change: Partial<EditDraft>) => void;
  selection: ReturnType<typeof editSelection>;
  conflict: EditDraft | null;
  onDiscard: () => void;
  lastDiff: StructuredTextDiff | null;
  compareDiff: StructuredTextDiff | null;
  busy: boolean;
  onSaveEdit: (event: FormEvent) => void;
  onCompareVersion: (fromVersion: number, toVersion: number) => void;
  onRestoreVersion: (targetVersion: number) => void;
}

export function DeliverableEditorSection({
  loaded,
  draft,
  updateDraft,
  selection,
  conflict,
  onDiscard,
  lastDiff,
  compareDiff,
  busy,
  onSaveEdit,
  onCompareVersion,
  onRestoreVersion,
}: DeliverableEditorSectionProps) {
  const [pendingRestore, setPendingRestore] = useState<number | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const blocked = busy || Boolean(conflict) || !loaded.currentDiskSha256;
  const canRestore = !blocked && !selection.pending && loaded.diskMatchesVersion;
  return (
    <form onSubmit={onSaveEdit} className="acp-entry" data-testid="deliverables-editor">
      <div className="acp-entry-heading">
        <h3 ref={heading} tabIndex={-1}>
          Editar «{loaded.deliverable.title}» (v{loaded.deliverable.currentVersion})
        </h3>
        <span className="acp-badge">
          {loaded.diskMatchesVersion ? 'Disco sincronizado' : loaded.currentDiskSha256 ? 'Cambios externos' : 'Archivo ausente'}
        </span>
      </div>
      <p className="acp-project-path">{loaded.deliverable.relativePath}</p>
      {!loaded.diskMatchesVersion && (
        <p className="status-banner is-warning" role="status">
          {loaded.currentDiskSha256
            ? 'El archivo cambió fuera de ARCONTE. Revisa el contenido actual y guárdalo como una versión antes de restaurar otra.'
            : 'El archivo ya no está en la carpeta del proyecto. Recupera el archivo y vuelve a abrirlo para editarlo.'}
        </p>
      )}
      {conflict && (
        <div className="status-banner is-warning" role="alert">
          <p>Tu borrador corresponde a otra versión. Copia lo que necesites antes de descartarlo para editar el archivo actual.</p>
          <label className="acp-field">Borrador anterior {conflict.mode === 'patch-range' && `(líneas ${conflict.start} a ${conflict.end})`}
            <textarea readOnly value={conflict.text ?? ''} rows={4} />
          </label>
          <p>{conflict.summary} · {conflict.note}</p>
        </div>
      )}
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="deliv-edit-mode">Modo de edición</label>
          <select
            id="deliv-edit-mode"
            value={draft.mode}
            disabled={blocked || selection.dirty}
            onChange={e => updateDraft({ mode: e.target.value === 'patch-range' ? 'patch-range' : 'replace-content' })}
          >
            <option value="replace-content">Archivo completo</option>
            <option value="patch-range" disabled={!loaded.content}>Solo algunas líneas</option>
          </select>
        </div>
        {draft.mode === 'patch-range' && (
          <>
            <div className="acp-field">
              <label htmlFor="deliv-start-line">Primera línea</label>
              <input
                id="deliv-start-line"
                type="number"
                min={1}
                max={selection.count}
                required
                aria-describedby="deliv-range-hint"
                aria-invalid={!selection.valid}
                value={draft.start}
                disabled={blocked || selection.dirty}
                onChange={e => updateDraft({ start: e.target.value })}
              />
            </div>
            <div className="acp-field">
              <label htmlFor="deliv-end-line">Última línea</label>
              <input
                id="deliv-end-line"
                type="number"
                min={1}
                max={selection.count}
                required
                aria-describedby="deliv-range-hint"
                aria-invalid={!selection.valid}
                value={draft.end}
                disabled={blocked || selection.dirty}
                onChange={e => updateDraft({ end: e.target.value })}
              />
            </div>
          </>
        )}
        <div className="acp-field">
          <label htmlFor="deliv-edit-summary">Resumen de la versión</label>
          <input
            id="deliv-edit-summary"
            value={draft.summary}
            maxLength={300}
            required
            disabled={blocked}
            onChange={e => updateDraft({ summary: e.target.value })}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="deliv-edit-note">Nota de procedencia</label>
          <input
            id="deliv-edit-note"
            value={draft.note}
            maxLength={500}
            required
            disabled={blocked}
            onChange={e => updateDraft({ note: e.target.value })}
          />
        </div>
      </div>
      <div className="acp-field" style={{ marginTop: 8 }}>
        <label htmlFor="deliv-edit-content">
          {draft.mode === 'replace-content' ? 'Contenido completo' : 'Líneas de reemplazo'}
        </label>
        {draft.mode === 'patch-range' && (
          <p id="deliv-range-hint" role="status" className={selection.valid ? 'acp-note' : 'status-banner is-warning'}>
            {selection.valid
              ? `Se reemplazará desde la línea ${selection.start} hasta la ${selection.end}, ambas incluidas. El resto del archivo se conserva.`
              : `Elige líneas del 1 al ${selection.count}. La primera debe ser igual o anterior a la última.`}
          </p>
        )}
        <textarea
          id="deliv-edit-content"
          rows={5}
          value={selection.text}
          readOnly={blocked || !selection.valid}
          onChange={e => { setConfirmDiscard(false); setPendingRestore(null); updateDraft({ text: e.target.value }); }}
        />
      </div>
      {selection.pending && <p className="acp-note" role="status">
        Borrador sin guardar. Solo se conserva durante esta sesión. Guarda o descarta los cambios antes de
        {selection.dirty ? ' cambiar de modo, seleccionar otras líneas o restaurar una versión.' : ' restaurar una versión.'}
      </p>}
      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="submit"
          className="button primary"
          disabled={blocked || !selection.valid || (!selection.pending && loaded.diskMatchesVersion)}
          data-testid="deliverables-save-btn"
        >
          Guardar nueva versión
        </button>
        {(selection.pending || conflict) && (confirmDiscard ? (
          <span role="group" aria-label="¿Descartar el borrador sin guardar?">
            <button type="button" className="button" disabled={busy} onClick={() => { setConfirmDiscard(false); onDiscard(); }}>Confirmar descarte</button>
            <button type="button" className="button" disabled={busy} onClick={() => setConfirmDiscard(false)}>Cancelar</button>
          </span>
        ) : (
          <button type="button" className="button" disabled={busy} onClick={() => setConfirmDiscard(true)}>Descartar borrador</button>
        ))}
      </div>

      {lastDiff && <StructuredDiffView diff={lastDiff} testId="deliverables-last-diff" />}

      <div style={{ marginTop: 10 }} data-testid="deliverables-versions-list">
        <h3>Historial de versiones inmutables</h3>
        <ul className="org-tasks" style={{ marginTop: 6 }}>
          {[...loaded.deliverable.versions].reverse().map(ver => (
            <li key={ver.version}>
              <strong>
                v{ver.version} · {ver.summary}
              </strong>
              <span>
                Autor: {ver.author} · {PROVENANCE_LABELS[ver.provenance.kind] ?? ver.provenance.kind}
                {ver.provenance.agentId && <> (<ModelLabel id={ver.provenance.agentId}>{ver.provenance.agentId}</ModelLabel>)</>} · huella{' '}
                {ver.contentSha256.slice(0, 12)}
              </span>
              <div className="acp-actions" style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="button"
                  disabled={busy || ver.version === loaded.deliverable.currentVersion}
                  data-testid={`deliverables-cmp-${ver.version}`}
                  aria-label={`Comparar v${ver.version} con v${loaded.deliverable.currentVersion}`}
                  onClick={() => onCompareVersion(ver.version, loaded.deliverable.currentVersion)}
                >
                  Comparar contra v{loaded.deliverable.currentVersion}
                </button>
                {pendingRestore === ver.version ? (
                  <span role="group" aria-label={`Confirmar restauración de v${ver.version}`}>
                    <span className="acp-note">
                      Se creará v{loaded.deliverable.currentVersion + 1} con el contenido de v{ver.version}. Las versiones anteriores se conservan.
                    </span>{' '}
                    <button
                      type="button"
                      className="button primary"
                      disabled={!canRestore}
                      data-testid={`deliverables-restore-confirm-${ver.version}`}
                      onClick={() => { setPendingRestore(null); onRestoreVersion(ver.version); }}
                    >
                      Confirmar restauración
                    </button>{' '}
                    <button type="button" className="button" disabled={busy} onClick={() => setPendingRestore(null)}>
                      Cancelar
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="button"
                    disabled={!canRestore || ver.version === loaded.deliverable.currentVersion}
                    data-testid={`deliverables-restore-${ver.version}`}
                    onClick={() => setPendingRestore(ver.version)}
                  >
                    Restaurar v{ver.version}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      {compareDiff && <StructuredDiffView diff={compareDiff} testId="deliverables-compare-diff" />}
    </form>
  );
}
