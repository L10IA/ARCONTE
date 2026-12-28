import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AuthorizedRepairReceipt,
  DiagnosticsPortableSnapshot,
  ExportEncryptedPortableBundleResult,
  ExportPortableBundleResult,
  GlobalShortcutStatus,
  ImportPortableBundleResult,
  IntegrationDiagnosticReport,
  PortableBundleVerificationResult,
  PortableImportPreview,
} from '../../../../packages/contracts/src/diagnostics-portable.ts';
import type {
  ExportSupportBundleResult,
  SupportBundlePreview,
  SupportRetentionReport,
} from '../../../../packages/contracts/src/support-bundle.ts';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import { usePanelFeedback } from './governance-panel.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { ExportProjectPicker } from './ui/project-pickers.tsx';

export type DiagnosticsPortableSection = 'all' | 'shortcut' | 'diagnostics' | 'portable';

function isCurrentProject(project: ArconteHubProjectInfo, projects: ArconteHubProjectInfo[]) {
  return projects.some(p => p.id === project.id && p.name === project.name &&
    p.root === project.root && p.registry === project.registry);
}

export function DiagnosticsPortablePanel({
  active,
  section = 'all',
}: {
  active: boolean;
  section?: DiagnosticsPortableSection;
}) {
  const api = window.arconte.diagnosticsPortable;
  const supportApi = window.arconte.supportBundle;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<DiagnosticsPortableSnapshot | null>(null);
  const [shortcut, setShortcut] = useState<GlobalShortcutStatus | null>(null);
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  // Diagnostics & E8-1 authorized repair state
  const [repoRoot, setRepoRoot] = useState('');
  const [report, setReport] = useState<IntegrationDiagnosticReport | null>(null);
  const [repairReceipt, setRepairReceipt] = useState<AuthorizedRepairReceipt | null>(null);

  // Portable bundle export & E8-2 encrypted / import state
  const [chosen, setChosen] = useState<ArconteHubProjectInfo>();
  const selectedProject = useRef(chosen);
  const projectId = chosen?.id ?? '';
  const [projectName, setProjectName] = useState('');
  const [outputPath, setOutputPath] = useState('');
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportResult, setExportResult] = useState<
    ExportPortableBundleResult | ExportEncryptedPortableBundleResult | null
  >(null);

  // Portable verify / preview / import state
  const [inspectPath, setInspectPath] = useState('');
  const [inspectPassphrase, setInspectPassphrase] = useState('');
  const [verifyResult, setVerifyResult] = useState<PortableBundleVerificationResult | null>(null);
  const [previewResult, setPreviewResult] = useState<PortableImportPreview | null>(null);
  const [importTargetRoot, setImportTargetRoot] = useState('');
  const [importConfirmed, setImportConfirmed] = useState(false);
  const [importResult, setImportResult] = useState<ImportPortableBundleResult | null>(null);

  // X-13 Support bundle & retention state
  const [supportOutputPath, setSupportOutputPath] = useState('');
  const [supportMaxLogFiles, setSupportMaxLogFiles] = useState('10');
  const [supportMaxTraceAgeDays, setSupportMaxTraceAgeDays] = useState('14');
  const [supportNotes, setSupportNotes] = useState('');
  const [retentionReport, setRetentionReport] = useState<SupportRetentionReport | null>(null);
  const [supportPreview, setSupportPreview] = useState<SupportBundlePreview | null>(null);
  const [supportApproved, setSupportApproved] = useState(false);
  const [supportExportResult, setSupportExportResult] = useState<ExportSupportBundleResult | null>(null);

  const chooseProject = useCallback((project?: ArconteHubProjectInfo) => {
    selectedProject.current = project;
    setChosen(project);
    setProjectName(project?.name ?? '');
    setOutputPath(project?.root ? `${project.root}/arconte-portable.json` : '');
    setExportPassphrase('');
    setExportResult(null);
    setNotice('');
    setError('');
  }, [setNotice, setError]);

  const refresh = useCallback(async () => {
    try {
      const [diagSnap, shortcutStat, hubSnap] = await Promise.all([
        api.getSnapshot(),
        window.arconte.globalShortcutStatus(),
        window.arconte.arconteHub.getSnapshot(),
      ]);
      setSnapshot(diagSnap);
      setShortcut(shortcutStat);
      if (diagSnap.lastDiagnostics) setReport(diagSnap.lastDiagnostics);
      setProjects(hubSnap.knownProjects);

      const prior = selectedProject.current;
      if (prior && !isCurrentProject(prior, hubSnap.knownProjects)) {
        chooseProject();
        setError('El proyecto elegido cambió o ya no está disponible. Elige de nuevo el origen del paquete.');
      }
    } catch (err) {
      setProjects([]);
      chooseProject();
      setError(
        err instanceof Error ? err.message : 'No se pudo cargar el panel de diagnóstico y continuidad portable.',
      );
    }
  }, [api, setError, chooseProject]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  const handleRefreshShortcut = () =>
    void runAction(async () => {
      const status = await window.arconte.globalShortcutStatus();
      setShortcut(status);
    }, 'Estado del atajo global actualizado.');

  const handleRunDiagnostics = () =>
    void runAction(async () => {
      const next = await api.runIntegrationDiagnostics(
        repoRoot.trim() ? { repoRoot: repoRoot.trim() } : undefined,
      );
      setReport(next);
      setSnapshot(await api.getSnapshot());
    }, 'Diagnóstico de solo lectura completado sin alterar cuentas ni conversaciones.');

  async function checkSelection() {
    const { knownProjects } = await window.arconte.arconteHub.getSnapshot();
    if (!chosen || chosen !== selectedProject.current || !isCurrentProject(chosen, knownProjects)) {
      setProjects(knownProjects);
      chooseProject();
      throw new Error('El proyecto cambió antes de exportar. Elige de nuevo el origen y revisa la ruta de destino.');
    }
  }

  function invalidateImport() {
    setImportConfirmed(false);
    setPreviewResult(null);
    setImportResult(null);
  }

  function changePackage(path: string) {
    invalidateImport();
    setInspectPath(path);
    setInspectPassphrase('');
    setVerifyResult(null);
  }

  const handleExportBundle = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !projectId || exportPassphrase) return;
    void runAction(async () => {
      await checkSelection();
      const res = await api.exportPortableBundle({
        projectId: projectId.trim(),
        projectName: projectName.trim(),
        outputPath: outputPath.trim(),
      });
      setExportResult(res);
      changePackage(res.outputPath);
      setSnapshot(await api.getSnapshot());
    }, 'Paquete portable exportado y sellado con SHA-256. Revísalo manualmente antes de compartir.');
  };

  const handleVerifyBundle = () =>
    void runAction(async () => {
      const options = inspectPassphrase ? { passphrase: inspectPassphrase } : undefined;
      const res = await api.verifyPortableBundle(inspectPath.trim(), options);
      setVerifyResult(res);
    }, 'Verificación de integridad y patrones conocidos completada. Revisa el paquete manualmente.');

  const handlePreviewImport = () =>
    void runAction(async () => {
      const hasOptions = Boolean(inspectPassphrase || importTargetRoot.trim());
      const options = hasOptions
        ? {
            ...(inspectPassphrase ? { passphrase: inspectPassphrase } : {}),
            ...(importTargetRoot.trim() ? { targetDataRoot: importTargetRoot.trim() } : {}),
          }
        : undefined;
      const res = await api.previewPortableImport(inspectPath.trim(), options);
      setPreviewResult(res);
    }, 'Previsualización de importación generada como referencia externa sin autoridad.');

  const handleAuthorizedRepair = () =>
    void runAction(async () => {
      const receipt = await api.executeAuthorizedRepairAction({
        actionId: 'clear-corrupt-diagnostics-cache',
        authorized: true,
      });
      setRepairReceipt(receipt);
      setSnapshot(await api.getSnapshot());
    }, 'Acción de reparación autorizada ejecutada con respaldo.');

  const handleExportEncryptedBundle = () =>
    void runAction(async () => {
      await checkSelection();
      const res = await api.exportEncryptedPortableBundle({
        projectId: projectId.trim(),
        projectName: projectName.trim(),
        outputPath: outputPath.trim(),
        passphrase: exportPassphrase,
      });
      setExportResult(res);
      changePackage(res.outputPath);
      setSnapshot(await api.getSnapshot());
    }, 'Paquete portable cifrado (AES-256-GCM) exportado.');

  const handleImportPortable = () =>
    void runAction(async () => {
      if (!importConfirmed) {
        throw new Error('Debes confirmar explícitamente la importación portable.');
      }
      setImportConfirmed(false);
      const res = await api.importPortableBundle({
        bundlePath: inspectPath.trim(),
        targetDataRoot: importTargetRoot.trim(),
        confirmImport: true,
        ...(inspectPassphrase ? { passphrase: inspectPassphrase } : {}),
      });
      setImportResult(res);
    }, 'Continuidad importada como referencia externa sin autoridad (requiere revalidación).');

  const handleApplyRetention = () =>
    void runAction(async () => {
      const maxLogFiles = Number.parseInt(supportMaxLogFiles, 10);
      const maxTraceAgeDays = Number.parseInt(supportMaxTraceAgeDays, 10);
      const next = await supportApi.applyRetention({
        ...(Number.isFinite(maxLogFiles) && maxLogFiles > 0 ? { maxLogFiles } : {}),
        ...(Number.isFinite(maxTraceAgeDays) && maxTraceAgeDays > 0 ? { maxTraceAgeDays } : {}),
      });
      setRetentionReport(next);
    }, 'Retención de logs y artefactos de soporte aplicada.');

  const handlePreviewSupportBundle = () =>
    void runAction(async () => {
      const maxLogFiles = Number.parseInt(supportMaxLogFiles, 10);
      const maxTraceAgeDays = Number.parseInt(supportMaxTraceAgeDays, 10);
      const preview = await supportApi.previewSupportBundle({
        outputPath: supportOutputPath.trim(),
        retentionPolicy: {
          ...(Number.isFinite(maxLogFiles) && maxLogFiles > 0 ? { maxLogFiles } : {}),
          ...(Number.isFinite(maxTraceAgeDays) && maxTraceAgeDays > 0 ? { maxTraceAgeDays } : {}),
        },
        ...(supportNotes.trim() ? { notes: supportNotes.trim() } : {}),
      });
      setSupportPreview(preview);
      setSupportApproved(false);
      setSupportExportResult(null);
    }, 'Vista previa redactada generada. Revísala antes de exportar.');

  const handleExportSupportBundle = () =>
    void runAction(async () => {
      if (!supportPreview) {
        throw new Error('Genera primero la vista previa del paquete de soporte.');
      }
      const exported = await supportApi.exportSupportBundle({
        previewId: supportPreview.previewId,
        previewSha256: supportPreview.previewSha256,
        userReviewedAndApproved: supportApproved,
        destinationPath: supportOutputPath.trim() || supportPreview.outputPath,
      });
      setSupportExportResult(exported);
    }, 'Paquete de soporte revisado exportado con SHA-256.');

  const showShortcut = section === 'all' || section === 'shortcut';
  const showDiagnostics = section === 'all' || section === 'diagnostics';
  const showPortable = section === 'all' || section === 'portable';

  return (
    <div className="forge-workbench" data-testid="diagnostics-portable-panel">
      {section === 'all' && (
        <div className="acp-section-heading">
          <h2>Diagnóstico, atajo global y continuidad portable</h2>
          <span className="acp-badge">
            {report ? `Estado general: ${report.overallStatus}` : 'Diagnóstico pendiente'}
          </span>
        </div>
      )}

      {error && (
        <p className="status-banner is-error" role="alert" data-testid="diag-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="diag-notice">
          {notice}
        </p>
      )}

      {showShortcut && (
        <section className="acp-entry" data-testid="diag-shortcut-card">
          <div className="acp-section-heading">
            <h3>Atajo global de recuperación de ventana</h3>
            <span className="acp-badge" data-testid="diag-shortcut-badge">
              {shortcut
                ? `${shortcut.accelerator} · ${shortcut.registered ? 'Registrado' : 'No concedido'}`
                : 'Cargando…'}
            </span>
          </div>
          <p className="acp-note">{shortcut?.detail ?? 'Consultando estado del atajo global en el proceso principal.'}</p>
          <div className="acp-actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              data-testid="diag-shortcut-refresh-btn"
              onClick={handleRefreshShortcut}
            >
              Comprobar atajo global
            </button>
          </div>
        </section>
      )}

      {showDiagnostics && (
        <section className="acp-entry">
          <h3>Diagnóstico de conectores y herramientas (solo lectura)</h3>
          <p className="acp-note">
            Inspecciona ejecutables locales, almacenes de datos y atajo global sin ejecutar consultas ni alterar
            sesiones reales.
          </p>
          <div className="forge-form-grid">
            <div className="acp-field">
              <label htmlFor="diag-repo-root">Raíz de repositorio (opcional)</label>
              <input
                id="diag-repo-root"
                value={repoRoot}
                disabled={busy}
                onChange={e => setRepoRoot(e.target.value)}
                placeholder="Detectada automáticamente"
              />
            </div>
          </div>
          <div className="acp-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              data-testid="diag-run-btn"
              onClick={handleRunDiagnostics}
            >
              Ejecutar diagnóstico de solo lectura
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              data-testid="diag-repair-btn"
              onClick={handleAuthorizedRepair}
            >
              Limpiar caché de diagnóstico corrupto (con respaldo)
            </button>
          </div>

          {repairReceipt && (
            <div className="status-banner is-success" style={{ marginTop: 8 }} data-testid="diag-repair-result">
              Reparación {repairReceipt.outcome} · {repairReceipt.detail}
              {repairReceipt.backupPath && (
                <>
                  {' '}· Respaldo: <span className="forge-meta-mono">{repairReceipt.backupPath}</span>
                </>
              )}
            </div>
          )}

          {report && (
            <div data-testid="diag-report">
              <div className="status-banner is-notice">
                <strong>{report.overallStatus}</strong> · Solo lectura: {report.readOnly ? 'Sí' : 'No'} ·{' '}
                {report.summary}
              </div>
              <div className="forge-audit-list" data-testid="diag-tools-list">
                {report.tools.map(tool => (
                  <div key={tool.id} className="forge-audit-item">
                    <span>
                      <strong>{tool.executableName}</strong> · {tool.status}
                      {tool.version ? ` · v${tool.version}` : ''}
                    </span>
                    <span className="acp-note">{tool.detail}</span>
                  </div>
                ))}
              </div>
              <div className="forge-audit-list" data-testid="diag-stores-list">
                {report.stores.map(store => (
                  <div key={store.id} className="forge-audit-item">
                    <span>
                      <strong>{store.relativePath}</strong> · {store.present ? 'Presente' : 'Ausente'} · {store.status}
                    </span>
                    <span className="acp-note">{store.detail}</span>
                  </div>
                ))}
              </div>
              {report.repairSteps.length > 0 && (
                <div className="forge-audit-list" data-testid="diag-repair-steps">
                  {report.repairSteps.map((step, idx) => (
                    <div key={`${step.target}-${idx}`} className="forge-audit-item">
                      <strong>
                        [{step.severity}] {step.target}
                      </strong>
                      <span className="acp-note">{step.instruction}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {showPortable && (
        <>
          <form onSubmit={handleExportBundle} className="acp-entry">
            <h3>Exportación portable con revisión de patrones conocidos (SHA-256)</h3>
            <ExportProjectPicker projects={projects} selected={chosen} disabled={busy} onChoose={chooseProject} />
            <div className="forge-form-grid">
              <div className="acp-field">
                <label htmlFor="portable-project-name">Nombre en el paquete</label>
                <input
                  id="portable-project-name"
                  value={projectName}
                  required
                  disabled={busy || !projectId}
                  onChange={e => setProjectName(e.target.value)}
                />
              </div>
              <div className="acp-field">
                <label htmlFor="portable-output-path">Ruta de destino (.json)</label>
                <input
                  id="portable-output-path"
                  value={outputPath}
                  required
                  disabled={busy || !projectId}
                  onChange={e => setOutputPath(e.target.value)}
                />
              </div>
              <div className="acp-field">
                <label htmlFor="portable-export-passphrase">Frase de paso opcional (AES-256-GCM)</label>
                <input
                  id="portable-export-passphrase"
                  type="password"
                  data-testid="portable-export-passphrase"
                  value={exportPassphrase}
                  disabled={busy || !projectId}
                  onChange={e => setExportPassphrase(e.target.value)}
                  placeholder="Obligatoria para exportación cifrada"
                />
              </div>
            </div>
            <div className="acp-actions">
              <button
                type="submit"
                className="button primary"
                disabled={busy || !projectId || !projectName.trim() || !outputPath.trim() || !!exportPassphrase}
                data-testid="portable-export-btn"
              >
                Exportar paquete portable
              </button>
              <button
                type="button"
                className="button"
                disabled={busy || !projectId || !projectName.trim() || !outputPath.trim() || !exportPassphrase}
                data-testid="portable-export-encrypted-btn"
                onClick={handleExportEncryptedBundle}
              >
                Exportar paquete cifrado (AES-256-GCM)
              </button>
            </div>

            {exportResult && (
              <div className="status-banner is-success" data-testid="portable-export-result">
                Exportado: <span className="forge-meta-mono">{exportResult.outputPath}</span> · SHA-256:{' '}
                <span className="forge-meta-mono">{exportResult.bundleSha256.slice(0, 16)}</span>
                {'ciphertextSha256' in exportResult && (
                  <>
                    {' '}· Cifrado SHA-256:{' '}
                    <span className="forge-meta-mono">{exportResult.ciphertextSha256.slice(0, 16)}</span>
                  </>
                )}{' '}
                · Redacciones: {exportResult.redactionCount}
              </div>
            )}
          </form>

          <section className="acp-entry">
            <h3>Verificar, previsualizar e importar paquete portable</h3>
            <div className="forge-form-grid">
              <div className="acp-field">
                <label htmlFor="portable-inspect-path">Ruta del paquete (.json)</label>
                <input
                  id="portable-inspect-path"
                  value={inspectPath}
                  disabled={busy}
                  onChange={e => changePackage(e.target.value)}
                  placeholder="Ruta del archivo exportado"
                />
              </div>
              <div className="acp-field">
                <label htmlFor="portable-inspect-passphrase">Frase de paso (si el paquete está cifrado)</label>
                <input
                  id="portable-inspect-passphrase"
                  type="password"
                  data-testid="portable-inspect-passphrase"
                  value={inspectPassphrase}
                  disabled={busy}
                  onChange={e => {
                    invalidateImport();
                    setVerifyResult(null);
                    setInspectPassphrase(e.target.value);
                  }}
                  placeholder="Opcional en texto claro"
                />
              </div>
              <div className="acp-field">
                <label htmlFor="portable-import-target">Carpeta destino de importación (targetDataRoot)</label>
                <input
                  id="portable-import-target"
                  data-testid="portable-import-target"
                  value={importTargetRoot}
                  disabled={busy}
                  onChange={e => {
                    invalidateImport();
                    setImportTargetRoot(e.target.value);
                  }}
                  placeholder="Ruta absoluta de la instalación destino"
                />
              </div>
            </div>
            <div style={{ marginTop: 8 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  data-testid="portable-import-confirm"
                  checked={importConfirmed}
                  disabled={busy}
                  onChange={e => setImportConfirmed(e.target.checked)}
                />
                <span>
                  Confirmo importar este paquete como referencia externa (`imported-untrusted`, sin permisos heredados).
                </span>
              </label>
            </div>
            <div className="acp-actions" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="button"
                disabled={busy || !inspectPath.trim()}
                data-testid="portable-verify-btn"
                onClick={handleVerifyBundle}
              >
                Verificar SHA-256 y patrones conocidos
              </button>
              <button
                type="button"
                className="button"
                disabled={busy || !inspectPath.trim()}
                data-testid="portable-preview-btn"
                onClick={handlePreviewImport}
              >
                Previsualizar importación segura
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy || !inspectPath.trim() || !importTargetRoot.trim() || !importConfirmed}
                data-testid="portable-import-btn"
                onClick={handleImportPortable}
              >
                Importar paquete portable
              </button>
            </div>

            {verifyResult && (
              <div
                className={`status-banner ${verifyResult.valid ? 'is-success' : 'is-error'}`}
                data-testid="portable-verify-result"
              >
                Válido: {verifyResult.valid ? 'Sí' : 'No'} · Esquema: {verifyResult.schemaValid ? 'OK' : 'Error'} ·
                SHA-256 íntegro: {verifyResult.integrityValid ? 'OK' : 'Alterado'} · Sin patrones conocidos de secretos:{' '}
                {verifyResult.secretsClean ? 'Limpio' : `Hallazgos (${verifyResult.secretHits.length})`} ·{' '}
                {verifyResult.detail}
              </div>
            )}

            {previewResult && (
              <div className="status-banner is-notice" data-testid="portable-preview-result">
                Importable: {previewResult.canImport ? 'Sí' : 'No'} · Autoriza acciones:{' '}
                {previewResult.canAuthorizeActions ? 'Sí' : 'No'} · Dispara agentes:{' '}
                {previewResult.agentTriggered ? 'Sí' : 'No'} · Redacciones: {previewResult.redactionCount}
                {previewResult.warnings.length > 0 ? ` · Avisos: ${previewResult.warnings.join(' | ')}` : ''}
              </div>
            )}

            {importResult && (
              <div className="status-banner is-success" style={{ marginTop: 8 }} data-testid="portable-import-result">
                Importado en <span className="forge-meta-mono">{importResult.importedPath}</span> · Autoridad:{' '}
                <strong>{importResult.authority}</strong> · Autoriza acciones:{' '}
                {importResult.canAuthorizeActions ? 'Sí' : 'No'} · Revalidaciones pendientes:{' '}
                {importResult.revalidationRequired.length}
                {importResult.revalidationRequired.length > 0 && (
                  <ul className="org-tasks" style={{ marginTop: 6 }}>
                    {importResult.revalidationRequired.map(item => (
                      <li key={`${item.item}-${item.reason}`}>
                        <strong>{item.item}</strong>: {item.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {snapshot && snapshot.recentExports.length > 0 && (
              <div className="forge-audit-list" data-testid="portable-exports-list">
                {snapshot.recentExports.slice(0, 5).map((item, idx) => (
                  <div key={`${item.bundleSha256}-${idx}`} className="forge-audit-item">
                    <strong>{item.projectName}</strong> · SHA {item.bundleSha256.slice(0, 12)} · Redacciones:{' '}
                    {item.redactionCount} · <span className="forge-meta-mono">{item.outputPath}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="acp-entry" data-testid="support-bundle-section">
            <h3>Revisar el paquete de soporte y su conservación</h3>
            <p className="acp-note">
              Aplica retención configurable a logs y artefactos de soporte, previsualiza el contenido redactado y
              aprueba manualmente antes de exportar.
            </p>
            <div className="forge-form-grid">
              <div className="acp-field">
                <label htmlFor="support-output-path">Destino del paquete de soporte (.json)</label>
                <input
                  id="support-output-path"
                  data-testid="support-output-path"
                  value={supportOutputPath}
                  disabled={busy}
                  onChange={e => setSupportOutputPath(e.target.value)}
                  placeholder="Ruta absoluta fuera de dataRoot"
                />
              </div>
              <div className="acp-field">
                <label htmlFor="support-max-logs">Máximo de logs rotados</label>
                <input
                  id="support-max-logs"
                  type="number"
                  min={1}
                  value={supportMaxLogFiles}
                  disabled={busy}
                  onChange={e => setSupportMaxLogFiles(e.target.value)}
                />
              </div>
              <div className="acp-field">
                <label htmlFor="support-max-days">Retención de trazas (días)</label>
                <input
                  id="support-max-days"
                  type="number"
                  min={1}
                  value={supportMaxTraceAgeDays}
                  disabled={busy}
                  onChange={e => setSupportMaxTraceAgeDays(e.target.value)}
                />
              </div>
              <div className="acp-field">
                <label htmlFor="support-notes">Notas para soporte (opcional)</label>
                <input
                  id="support-notes"
                  value={supportNotes}
                  disabled={busy}
                  onChange={e => setSupportNotes(e.target.value)}
                />
              </div>
            </div>
            <div className="acp-actions" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="button"
                disabled={busy}
                data-testid="support-retention-btn"
                onClick={handleApplyRetention}
              >
                Aplicar retención
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy || !supportOutputPath.trim()}
                data-testid="support-preview-btn"
                onClick={handlePreviewSupportBundle}
              >
                Previsualizar paquete de soporte
              </button>
            </div>

            {retentionReport && (
              <div className="status-banner is-notice" style={{ marginTop: 8 }} data-testid="support-retention-result">
                Escaneados: {retentionReport.scannedFiles} · Eliminados: {retentionReport.removedFiles} (
                {retentionReport.removedBytes} B) · Restantes: {retentionReport.remainingFiles} (
                {retentionReport.remainingBytes} B)
              </div>
            )}

            {supportPreview && (
              <div className="acp-entry" style={{ marginTop: 8 }} data-testid="support-preview-result">
                <div>
                  <strong>Vista previa {supportPreview.previewId}</strong> · Destino congelado:{' '}
                  <span className="forge-meta-mono">{supportPreview.outputPath}</span> · SHA-256:{' '}
                  <span className="forge-meta-mono">{supportPreview.previewSha256}</span> · Redacciones:{' '}
                  {supportPreview.redactions.totalRedactions} · Archivos: {supportPreview.files.length}
                </div>
                <p className="acp-note">{supportPreview.privacyDisclaimer}</p>
                {supportPreview.logExcerpt.length > 0 && (
                  <div className="forge-audit-item" data-testid="support-preview-logs">
                    <strong>Logs redactados ({supportPreview.logExcerpt.length})</strong>
                    <pre className="forge-meta-mono" style={{ whiteSpace: 'pre-wrap' }}>
                      {supportPreview.logExcerpt
                        .slice(-6)
                        .map(entry => `${entry.timestamp} [${entry.level}] ${entry.source}: ${entry.message}`)
                        .join('\n')}
                    </pre>
                  </div>
                )}
                {supportPreview.fileExcerpts.slice(0, 4).map(ex => (
                  <div key={ex.relativePath} className="forge-audit-item">
                    <strong>{ex.relativePath}</strong> ({ex.section})
                    <pre className="forge-meta-mono" style={{ whiteSpace: 'pre-wrap' }}>
                      {ex.previewText}
                    </pre>
                  </div>
                ))}
                <div style={{ marginTop: 8 }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      data-testid="support-approve-checkbox"
                      checked={supportApproved}
                      disabled={busy}
                      onChange={e => setSupportApproved(e.target.checked)}
                    />
                    <span>He revisado el contenido redactado y apruebo exportar este paquete de soporte.</span>
                  </label>
                </div>
                <div className="acp-actions" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy || !supportApproved}
                    data-testid="support-export-btn"
                    onClick={handleExportSupportBundle}
                  >
                    Exportar paquete de soporte aprobado
                  </button>
                </div>
              </div>
            )}

            {supportExportResult && (
              <div className="status-banner is-success" style={{ marginTop: 8 }} data-testid="support-export-result">
                Paquete de soporte exportado en{' '}
                <span className="forge-meta-mono">{supportExportResult.exportedPath}</span> · SHA-256{' '}
                <span className="forge-meta-mono">{supportExportResult.bundleSha256.slice(0, 16)}</span>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
