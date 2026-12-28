import { ModelChoice, ModelPicker } from './ui/model-identity.tsx';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  deliverableFormats,
  type DeliverableFormat,
  type DeliverableOutcomeRecord,
  type DeliverableOutcomeStatus,
  type DeliverableProvenanceKind,
  type DeliverableRecord,
  type DeliverablesSnapshot,
  type ReadDeliverableResult,
} from '../../../../packages/contracts/src/deliverables.ts';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import type { StructuredTextDiff } from '../../../../packages/contracts/src/workflow-studio.ts';
import { usePanelFeedback } from './governance-panel.tsx';
import { DeliverableEditorSection } from './studios/deliverables/DeliverableEditorSection.tsx';
import { editSelection, initialDraft, recoverDraft, rememberDraft, type EditDraft } from './studios/deliverables/editor-draft.ts';
import { localOutcomeDate, SourcesAndOutcomesSection } from './studios/deliverables/SourcesAndOutcomesSection.tsx';
import { ProjectField } from './studios/shared/ProjectField.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

const formatLabels: Record<DeliverableFormat, string> = {
  markdown: 'Markdown', text: 'Texto', json: 'JSON', csv: 'CSV',
};

export function DeliverablesPanel({
  active,
  fixedProjectId,
  fixedProjectName,
}: {
  active: boolean;
  fixedProjectId?: string;
  fixedProjectName?: string;
}) {
  const api = window.arconte.deliverables;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<DeliverablesSnapshot | null>(null);
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const { busy, error, setError, notice, runAction } = usePanelFeedback();

  // Create form state
  const [projectId, setProjectId] = useState(fixedProjectId ?? '');
  const [title, setTitle] = useState('Especificación local del proyecto');
  const [relativePath, setRelativePath] = useState('docs/entregable-local.md');
  const [format, setFormat] = useState<DeliverableFormat>('markdown');
  const [taskId, setTaskId] = useState('');
  const [workflowRunId, setWorkflowRunId] = useState('');
  const [provKind, setProvKind] = useState<DeliverableProvenanceKind>('user-authored');
  const [provAgentId, setProvAgentId] = useState<'claude-code' | 'codex' | 'antigravity'>('claude-code');
  const [provNote, setProvNote] = useState('Creado en ARCONTE');
  const [importNote, setImportNote] = useState('Archivo existente del proyecto');
  const [importFromDisk, setImportFromDisk] = useState(false);
  const [createContent, setCreateContent] = useState('# Entregable\n- Línea inicial\n');

  // Selected deliverable & bounded editor state
  const [loaded, setLoaded] = useState<ReadDeliverableResult | null>(null);
  const [draft, setDraft] = useState<EditDraft>(initialDraft);
  const [conflict, setConflict] = useState<EditDraft | null>(null);
  const selection = editSelection(loaded?.content ?? '', draft);
  const [lastDiff, setLastDiff] = useState<StructuredTextDiff | null>(null);
  const [compareDiff, setCompareDiff] = useState<StructuredTextDiff | null>(null);

  // Watched sources + Delivery Outcome Tracking state
  const [watchSourcePath, setWatchSourcePath] = useState('data/metrics.csv');
  const [watchLastSummary, setWatchLastSummary] = useState('');
  const [outcomeId, setOutcomeId] = useState('');
  const [outcomeMetric, setOutcomeMetric] = useState('Tiempo de respuesta p95');
  const [outcomeUnit, setOutcomeUnit] = useState('ms');
  const [outcomeBaseline, setOutcomeBaseline] = useState('250');
  const [outcomeTarget, setOutcomeTarget] = useState('120');
  const [outcomeDate, setOutcomeDate] = useState(localOutcomeDate());
  const [outcomeMeasured, setOutcomeMeasured] = useState('');
  const [outcomeStatus, setOutcomeStatus] = useState<DeliverableOutcomeStatus>('pending');
  const [outcomeNotes, setOutcomeNotes] = useState('Seguimiento inicial posterior a entrega.');

  useEffect(() => {
    if (fixedProjectId) setProjectId(fixedProjectId);
  }, [fixedProjectId]);

  const refresh = useCallback(async () => {
    try {
      const [delivSnap, hubSnap] = await Promise.all([
        api.getSnapshot(fixedProjectId || undefined),
        window.arconte.arconteHub.getSnapshot(),
      ]);
      setSnapshot(delivSnap);
      setProjects(hubSnap.knownProjects);
      setProjectId(cur => {
        if (fixedProjectId) return fixedProjectId;
        return cur && hubSnap.knownProjects.some(p => p.id === cur)
          ? cur
          : (hubSnap.knownProjects[0]?.id ?? '');
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los entregables.');
    }
  }, [api, fixedProjectId, setError]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  function selectOutcome(outcome?: DeliverableOutcomeRecord) {
    setOutcomeId(outcome?.id ?? '');
    setOutcomeMetric(outcome?.metricName ?? 'Tiempo de respuesta p95');
    setOutcomeUnit(outcome?.unit ?? 'ms');
    setOutcomeBaseline(outcome?.baselineValue ?? '250');
    setOutcomeTarget(outcome?.targetValue ?? '120');
    setOutcomeDate(outcome?.checkDate ?? localOutcomeDate());
    setOutcomeMeasured(outcome?.measuredValue ?? '');
    setOutcomeStatus(outcome?.status ?? 'pending');
    setOutcomeNotes(outcome?.notes ?? 'Seguimiento inicial posterior a entrega.');
  }

  function showDocument(file: ReadDeliverableResult, diff: StructuredTextDiff | null = null) {
    const restored = recoverDraft(file);
    setLoaded(file);
    setDraft(restored.draft);
    setConflict(restored.conflict);
    setLastDiff(diff);
    setCompareDiff(null);
  }

  function updateDraft(change: Partial<EditDraft>) {
    if (!loaded || conflict || busy) return;
    if (selection.dirty && (change.mode || change.start !== undefined || change.end !== undefined)) return;
    const next = { ...draft, ...change };
    const { dirty, pending } = editSelection(loaded.content, next);
    if (!dirty) next.text = null;
    rememberDraft(loaded, pending ? next : null);
    setDraft(next);
  }

  const openDeliverable = (record: DeliverableRecord) =>
    void runAction(async () => {
      const res = await api.readDeliverableContent(record.id);
      showDocument(res);
      selectOutcome(res.deliverable.outcomes[0]);
      setWatchLastSummary('');
    });

  const handleCreate = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const cleanNote = (importFromDisk ? importNote : provNote).trim();
      if (!cleanNote) {
        throw new Error('Indica una nota de procedencia no vacía.');
      }
      const cleanWorkflowRunId = workflowRunId.trim();
      const targetProjectId = (fixedProjectId ?? projectId).trim();
      const res = await api.createDeliverable({
        projectId: targetProjectId,
        title: title.trim(),
        relativePath: relativePath.trim(),
        format,
        ...(taskId.trim() ? { taskId: taskId.trim() } : {}),
        ...(cleanWorkflowRunId ? { workflowRunId: cleanWorkflowRunId } : {}),
        ...(importFromDisk ? { importFromDisk: true } : { content: createContent }),
        provenance: {
          kind: provKind,
          agentId: provKind === 'user-authored' ? null : provAgentId,
          model: null,
          sourceRunId: cleanWorkflowRunId || null,
          sourceNote: cleanNote,
          authority: 'local-authored',
        },
      });
      setSnapshot(res.snapshot);
      const opened = await api.readDeliverableContent(res.deliverable.id);
      showDocument(opened);
      selectOutcome(opened.deliverable.outcomes[0]);
      setWatchLastSummary('');
    }, importFromDisk ? 'Archivo registrado como v1. El original se conserva.' : 'Entregable creado. Ya puedes editar la versión 1.');
  };

  const handleSaveEdit = (event: FormEvent) => {
    event.preventDefault();
    if (!loaded || !selection.valid || conflict || !loaded.currentDiskSha256 || busy) return;
    if (!selection.pending && loaded.diskMatchesVersion) return;
    void runAction(async () => {
      const cleanSummary = draft.summary.trim();
      if (!cleanSummary) {
        throw new Error('Indica un resumen de versión no vacío.');
      }
      const cleanNote = draft.note.trim();
      if (!cleanNote) {
        throw new Error('Indica una nota de procedencia no vacía.');
      }
      const current = loaded.deliverable;
      const res = await api.saveBoundedEdit({
        deliverableId: current.id,
        expectedVersion: current.currentVersion,
        ...(loaded.currentDiskSha256 ? { expectedDiskSha256: loaded.currentDiskSha256 } : {}),
        mode: draft.mode,
        ...(draft.mode === 'replace-content'
          ? { content: selection.text }
          : {
              startLine: selection.start,
              endLine: selection.end,
              replacement: selection.text,
            }),
        summary: cleanSummary,
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: current.workflowRunId ?? null,
          sourceNote: cleanNote,
          authority: 'local-authored',
        },
      });
      setSnapshot(res.snapshot);
      rememberDraft(loaded, null);
      const reloaded = await api.readDeliverableContent(res.deliverable.id);
      showDocument(reloaded, res.diff);
    }, 'Versión guardada. Revisa los cambios debajo del editor.');
  };

  const handleCompareVersion = (fromVersion: number, toVersion: number) => {
    if (!loaded) return;
    void runAction(async () => {
      setCompareDiff(await api.compareVersions(loaded.deliverable.id, fromVersion, toVersion));
    });
  };

  const handleRestoreVersion = (targetVersion: number) => {
    if (!loaded || selection.pending || conflict || !loaded.diskMatchesVersion || busy) return;
    void runAction(async () => {
      const res = await api.restoreVersion({
        deliverableId: loaded.deliverable.id,
        targetVersion,
        expectedVersion: loaded.deliverable.currentVersion,
        ...(loaded.currentDiskSha256
          ? { expectedDiskSha256: loaded.currentDiskSha256 }
          : {}),
      });
      setSnapshot(res.snapshot);
      rememberDraft(loaded, null);
      const reopened = await api.readDeliverableContent(res.deliverable.id);
      showDocument(reopened, res.diff);
    }, `Restaurado desde v${targetVersion}.`);
  };

  const handleLinkWatchedSource = () => {
    if (!loaded || !watchSourcePath.trim()) return;
    void runAction(async () => {
      const res = await api.linkWatchedSource({
        deliverableId: loaded.deliverable.id,
        relativePath: watchSourcePath.trim(),
      });
      setSnapshot(res.snapshot);
      setLoaded(prev => (prev ? { ...prev, deliverable: res.deliverable } : prev));
      setWatchLastSummary(`Fuente vinculada: ${watchSourcePath.trim()}.`);
    }, 'Fuente local vinculada al entregable.');
  };

  const handleCheckWatchedSources = () => {
    if (!loaded) return;
    void runAction(async () => {
      const res = await api.checkWatchedSources({
        deliverableId: loaded.deliverable.id,
      });
      setSnapshot(res.snapshot);
      setLoaded(prev => (prev ? { ...prev, deliverable: res.deliverable } : prev));
      setWatchLastSummary(
        `Comprobadas ${res.checkedCount} fuentes · cambios: ${res.changedCount} · tareas creadas: ${res.createdTasks.length}` +
          (res.createdTasks.length > 0 ? ` (${res.createdTasks.map(t => t.title).join('; ')})` : ''),
      );
    }, 'Revisión de fuentes vinculadas completada.');
  };

  const handleRecordOutcome = () => {
    if (!loaded) return;
    void runAction(async () => {
      const res = await api.recordOutcome({
        deliverableId: loaded.deliverable.id,
        outcomeId: outcomeId || undefined,
        metricName: outcomeMetric.trim(),
        unit: outcomeUnit.trim(),
        baselineValue: outcomeBaseline.trim(),
        targetValue: outcomeTarget.trim(),
        checkDate: outcomeDate.trim(),
        measuredValue: outcomeMeasured.trim() || null,
        status: outcomeStatus,
        notes: outcomeNotes.trim(),
      });
      setSnapshot(res.snapshot);
      setLoaded(prev => (prev ? { ...prev, deliverable: res.deliverable } : prev));
      selectOutcome(res.outcome);
    }, 'Métrica de resultado registrada en el entregable.');
  };

  const effectiveProjectId = fixedProjectId ?? projectId;
  const visibleDeliverables = fixedProjectId
    ? (snapshot?.deliverables.filter(d => d.projectId === fixedProjectId) ?? [])
    : (snapshot?.deliverables ?? []);

  return (
    <div className="forge-workbench" data-testid="deliverables-panel">
      <div className="acp-section-heading">
        {fixedProjectId ? <h3>Entregables del proyecto</h3> : <h2>Entregables vinculados</h2>}
        <span className="acp-badge">
          {snapshot ? (visibleDeliverables.length === 1 ? '1 entregable' : `${visibleDeliverables.length} entregables`) : '…'}
        </span>
      </div>

      {error && (
        <div className="status-banner is-error" role="alert" data-testid="deliverables-error">
          {error.includes('importFromDisk=true') ? 'Ya existe un archivo en esa ruta. Selecciona «Registrar un archivo existente» o cambia la ruta.' : error}
        </div>
      )}
      {notice && (
        <p className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="deliverables-notice">
          {notice}
        </p>
      )}

      <form onSubmit={handleCreate} className="acp-entry">
        <h3>Primera versión del entregable</h3>
        <label className="org-check">
          <input
            id="deliv-import"
            aria-describedby="deliv-import-hint"
            type="checkbox"
            checked={importFromDisk}
            disabled={busy}
            onChange={e => setImportFromDisk(e.target.checked)}
          />
          Registrar un archivo existente
        </label>
        <p id="deliv-import-hint" className="acp-note" role="status">
          {importFromDisk
            ? 'ARCONTE guardará la primera versión sin modificar el archivo original.'
            : 'ARCONTE creará un archivo en la carpeta del proyecto. Elige una ruta libre.'}
          {' '}Admite archivos de texto UTF-8 de hasta 256 KB.
        </p>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <ProjectField
            id="deliv-project"
            testId="deliverables-project-select"
            projects={projects}
            value={effectiveProjectId}
            fixedProjectId={fixedProjectId}
            fixedProjectName={fixedProjectName}
            busy={busy}
            onChange={setProjectId}
          />
          <div className="acp-field">
            <label htmlFor="deliv-title">Título del entregable</label>
            <input
              id="deliv-title"
              maxLength={200}
              value={title}
              required
              disabled={busy}
              onChange={e => setTitle(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-rel-path">Ruta relativa dentro del proyecto</label>
            <input
              id="deliv-rel-path"
              value={relativePath}
              required
              disabled={busy}
              onChange={e => setRelativePath(e.target.value)}
              placeholder="docs/nota.md"
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-format">Formato</label>
            <select
              id="deliv-format"
              value={format}
              disabled={busy}
              onChange={e => setFormat(e.target.value as DeliverableFormat)}
            >
              {deliverableFormats.map(fmt => (
                <option key={fmt} value={fmt}>{formatLabels[fmt]}</option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-task-id">ID tarea (opcional)</label>
            <input
              id="deliv-task-id"
              value={taskId}
              disabled={busy}
              onChange={e => setTaskId(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-wf-id">ID flujo (opcional)</label>
            <input
              id="deliv-wf-id"
              value={workflowRunId}
              disabled={busy}
              onChange={e => setWorkflowRunId(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="deliv-prov-kind">Procedencia</label>
            <select
              id="deliv-prov-kind"
              value={provKind}
              disabled={busy}
              onChange={e => setProvKind(e.target.value as DeliverableProvenanceKind)}
            >
              <option value="user-authored">Autoría local del usuario</option>
              <option value="hybrid-edited">Edición híbrida</option>
              <option value="agent-generated">Generado por agente autorizado</option>
            </select>
          </div>
          {provKind !== 'user-authored' ? (
            <div className="acp-field">
              <label htmlFor="deliv-prov-agent">Agente autor</label>
              <ModelPicker
                id="deliv-prov-agent"
                value={provAgentId}
                disabled={busy}
                onChange={e =>
                  setProvAgentId(e.target.value as 'claude-code' | 'codex' | 'antigravity')
                }
              >
                <ModelChoice value="claude-code">Claude Code</ModelChoice>
                <ModelChoice value="codex">Codex</ModelChoice>
                <ModelChoice value="antigravity">Antigravity</ModelChoice>
              </ModelPicker>
            </div>
          ) : null}
          <div className="acp-field">
            <label htmlFor="deliv-prov-note">Nota de procedencia</label>
            <input
              id="deliv-prov-note"
              value={importFromDisk ? importNote : provNote}
              maxLength={500}
              required
              disabled={busy}
              onChange={e => (importFromDisk ? setImportNote : setProvNote)(e.target.value)}
            />
          </div>
        </div>
        {!importFromDisk && (
          <div className="acp-field" style={{ marginTop: 8 }}>
            <label htmlFor="deliv-content">Contenido inicial</label>
            <textarea
              id="deliv-content"
              rows={3}
              value={createContent}
              disabled={busy}
              onChange={e => setCreateContent(e.target.value)}
            />
          </div>
        )}
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !effectiveProjectId || !title.trim() || !relativePath.trim()}
            data-testid="deliverables-create-btn"
          >
            {importFromDisk ? 'Registrar archivo' : 'Crear entregable'}
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void refresh()}>
            Actualizar lista
          </button>
        </div>
      </form>

      {snapshot && visibleDeliverables.length > 0 && (
        <section className="acp-entry" data-testid="deliverables-list">
          <h3>Entregables del espacio ({visibleDeliverables.length})</h3>
          <ul className="org-tasks" style={{ marginTop: 8 }}>
            {visibleDeliverables.map(item => (
              <li key={item.id}>
                <strong>{item.title} ({item.relativePath})</strong>
                <span>
                  v{item.currentVersion} · {formatLabels[item.format]} · SHA-256 {item.currentSha256.slice(0, 12)}
                  {item.taskId ? ` · tarea ${item.taskId}` : ''}
                </span>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`deliverables-open-${item.id}`}
                  aria-label={`Abrir editor y versiones de ${item.title}`}
                  onClick={() => openDeliverable(item)}
                >
                  Abrir editor y versiones
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loaded && (
        <>
          <DeliverableEditorSection
            key={`${loaded.deliverable.id}:${loaded.deliverable.currentVersion}`}
            loaded={loaded}
            draft={draft}
            updateDraft={updateDraft}
            selection={selection}
            conflict={conflict}
            onDiscard={() => {
              rememberDraft(loaded, null);
              setDraft(initialDraft);
              setConflict(null);
            }}
            lastDiff={lastDiff}
            compareDiff={compareDiff}
            busy={busy}
            onSaveEdit={handleSaveEdit}
            onCompareVersion={handleCompareVersion}
            onRestoreVersion={handleRestoreVersion}
          />
          <SourcesAndOutcomesSection
            loaded={loaded}
            busy={busy}
            watchSourcePath={watchSourcePath}
            setWatchSourcePath={setWatchSourcePath}
            watchLastSummary={watchLastSummary}
            onLinkWatchedSource={handleLinkWatchedSource}
            onCheckWatchedSources={handleCheckWatchedSources}
            outcomeId={outcomeId}
            outcomeMetric={outcomeMetric}
            setOutcomeMetric={setOutcomeMetric}
            outcomeUnit={outcomeUnit}
            setOutcomeUnit={setOutcomeUnit}
            outcomeBaseline={outcomeBaseline}
            setOutcomeBaseline={setOutcomeBaseline}
            outcomeTarget={outcomeTarget}
            setOutcomeTarget={setOutcomeTarget}
            outcomeDate={outcomeDate}
            setOutcomeDate={setOutcomeDate}
            outcomeMeasured={outcomeMeasured}
            setOutcomeMeasured={setOutcomeMeasured}
            outcomeStatus={outcomeStatus}
            setOutcomeStatus={setOutcomeStatus}
            outcomeNotes={outcomeNotes}
            setOutcomeNotes={setOutcomeNotes}
            onSelectOutcome={selectOutcome}
            onRecordOutcome={handleRecordOutcome}
          />
        </>
      )}
    </div>
  );
}
