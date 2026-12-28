import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { McpBridgeInspection } from '../../../../packages/contracts/src/collaboration.ts';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import {
  observedStepKinds,
  optimizationProfiles,
  type ObservedStepKind,
  type OptimizationProfileId,
  type ProfilesAndSecuritySnapshot,
} from '../../../../packages/contracts/src/profiles-and-security.ts';
import { usePanelFeedback } from './governance-panel.tsx';
import { ResearchExperimentSection } from './studios/research/ResearchExperimentSection.tsx';
import { AuthorizedSavingsSection } from './studios/savings/AuthorizedSavingsSection.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

export type ProfilesSecuritySection = 'all' | 'profiles' | 'security' | 'mcp';

export function ProfilesAndSecurityPanel({
  active,
  section = 'all',
}: {
  active: boolean;
  section?: ProfilesSecuritySection;
}) {
  const api = window.arconte.profilesSecurity;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<ProfilesAndSecuritySnapshot | null>(null);
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  // Profiles state
  const [projectId, setProjectId] = useState('global');
  const [profileId, setProfileId] = useState<OptimizationProfileId>('ai-engineering');
  const [customRulesText, setCustomRulesText] = useState('');

  // Observed demonstration state
  const [demoTitle, setDemoTitle] = useState('');
  const [demoProvenance, setDemoProvenance] = useState('');
  const [demoStepKind, setDemoStepKind] = useState<ObservedStepKind | ''>('');
  const [demoStepSummary, setDemoStepSummary] = useState('');
  const [demoStepRef, setDemoStepRef] = useState('');
  const [demoReusable, setDemoReusable] = useState(false);
  const demoReady = demoStepKind !== '' && !!demoTitle.trim() && !!demoProvenance.trim() && !!demoStepSummary.trim();

  // Token efficiency state
  const [samplePrompt, setSamplePrompt] = useState('');

  // Supply chain audit state
  const [auditRepoRoot, setAuditRepoRoot] = useState('');
  const [mcpInspection, setMcpInspection] = useState<McpBridgeInspection | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [profSnap, hubSnap] = await Promise.all([
        api.getSnapshot(),
        window.arconte.arconteHub.getSnapshot(),
      ]);
      setSnapshot(profSnap);
      setProjects(hubSnap.knownProjects);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar perfiles y seguridad.');
    }
  }, [api, setError]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  const handleAssignProfile = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const customRules = customRulesText
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
      const next = await api.assignProfile({
        projectId: projectId.trim() || 'global',
        profileId,
        customRules,
      });
      setSnapshot(next);
    }, `Perfil "${profileId}" asignado y guardado.`);
  };

  const handleRecordDemo = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !demoReady) return;
    void runAction(async () => {
      const res = await api.recordDemonstration({
        projectId: projectId.trim() || 'global',
        profileId,
        title: demoTitle.trim(),
        provenance: demoProvenance.trim(),
        reusableTemplate: demoReusable,
        steps: [
          {
            kind: demoStepKind,
            summary: demoStepSummary.trim(),
            ...(demoStepRef.trim() ? { targetRef: demoStepRef.trim() } : {}),
          },
        ],
      });
      setSnapshot(res.snapshot);
      setDemoTitle('');
      setDemoProvenance('');
      setDemoStepKind('');
      setDemoStepSummary('');
      setDemoStepRef('');
      setDemoReusable(false);
    }, 'Demostración observada guardada (requiere aprobación explícita para volver a ejecutarse).');
  };

  const handleAnalyzeEfficiency = () =>
    void runAction(async () => {
      const targetProject = projectId.trim() && projectId !== 'global' ? projectId.trim() : undefined;
      await api.analyzeTokenEfficiency({
        ...(targetProject ? { projectId: targetProject } : {}),
        ...(samplePrompt.trim()
          ? {
              runs: [
                {
                  id: 'sample-local-1',
                  projectId: targetProject ?? 'global',
                  provider: 'codex',
                  promptText: samplePrompt.trim(),
                  provenance: 'muestra-local-panel',
                },
              ],
            }
          : {}),
      });
      await refresh();
    }, 'Análisis determinista de eficiencia de tokens actualizado sin inventar contadores.');

  const handleRunAudit = () =>
    void runAction(async () => {
      await api.runSupplyChainAudit(
        auditRepoRoot.trim() ? { repoRoot: auditRepoRoot.trim() } : undefined,
      );
      await refresh();
    }, 'Auditoría de dependencias, licencias, secretos y empaquetado completada.');

  const handleInspectMcp = () =>
    void runAction(async () => {
      const report = await window.arconte.collaboration.inspectMcpBridges(
        auditRepoRoot.trim() || undefined,
      );
      setMcpInspection(report);
    }, 'Puentes MCP 1.0 verificados por stdio (bridge_ping).');

  const handleCopyMcpJson = async () => {
    const snippet = mcpInspection?.snippets.readOnlyProjectJson;
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setNotice('Configuración JSON de puentes MCP copiada al portapapeles.');
    } catch {
      setError('No se pudo copiar la configuración JSON al portapapeles.');
    }
  };

  const selectedProfileDef = snapshot?.profiles.find(p => p.id === profileId);
  const showProfiles = section === 'all' || section === 'profiles';
  const showSecurity = section === 'all' || section === 'security';
  const showMcp = section === 'all' || section === 'mcp';

  return (
    <div className="forge-workbench" data-testid="profiles-security-panel">
      {section === 'all' && (
        <div className="acp-section-heading">
          <h2>Perfiles operativos, seguridad y puentes MCP</h2>
          <span className="acp-badge">
            {snapshot ? `${snapshot.assignments.length} asignaciones · ${snapshot.demonstrations.length} demos` : '…'}
          </span>
        </div>
      )}

      {error && (
        <p className="status-banner is-error" role="alert" data-testid="profsec-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="profsec-notice">
          {notice}
        </p>
      )}

      {showProfiles && (
        <>
          <AuthorizedSavingsSection active={active && showProfiles} projects={projects} />
          <ResearchExperimentSection active={active && showProfiles} projects={projects} />
          <form onSubmit={handleAssignProfile} className="acp-entry">
            <h3>Perfil operativo predeterminado</h3>
            <div className="forge-form-grid">
              <div className="acp-field">
                <label htmlFor="prof-project">Proyecto (o global)</label>
                <select
                  id="prof-project"
                  value={projectId}
                  disabled={busy}
                  onChange={e => setProjectId(e.target.value)}
                >
                  <option value="global">Global (por defecto)</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="acp-field">
                <label htmlFor="prof-id">Perfil operativo</label>
                <select
                  id="prof-id"
                  value={profileId}
                  disabled={busy}
                  onChange={e => setProfileId(e.target.value as OptimizationProfileId)}
                >
                  {optimizationProfiles.map(id => {
                    const def = snapshot?.profiles.find(p => p.id === id);
                    return (
                      <option key={id} value={id}>
                        {def ? `${def.label} (${id})` : id}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
            {selectedProfileDef && (
              <div className="acp-note">
                {selectedProfileDef.summary} · Flujo preferido:{' '}
                <strong>
                  {selectedProfileDef.preferredPlanner} → {selectedProfileDef.preferredImplementer} →{' '}
                  {selectedProfileDef.preferredReviewer}
                </strong>{' '}
                · Umbral de contexto en línea: {selectedProfileDef.maxInlineContextChars} caracteres
              </div>
            )}
            <div className="acp-field">
              <label htmlFor="prof-custom-rules">Reglas adicionales (una por línea, opcional)</label>
              <textarea
                id="prof-custom-rules"
                rows={2}
                value={customRulesText}
                disabled={busy}
                onChange={e => setCustomRulesText(e.target.value)}
                placeholder="Citar ruta y hash SHA-256 en cada entrega"
              />
              <small className="meta">
                Estas reglas se guardan como referencia operativa del perfil y del proyecto; no modifican
                automáticamente los permisos de ejecución.
              </small>
            </div>
            <div className="acp-actions">
              <button type="submit" className="button primary" disabled={busy} data-testid="profiles-assign-btn">
                Asignar perfil
              </button>
            </div>

            {snapshot && snapshot.assignments.length > 0 && (
              <ul className="org-tasks" data-testid="profiles-assignments-list">
                {snapshot.assignments.map(a => (
                  <li key={a.projectId}>
                    <strong>
                      {a.projectId} → {a.profileId}
                    </strong>
                    <span>
                      Actualizado por {a.updatedBy} · {a.customRules.length} regla(s) extra
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </form>

          {(section === 'all' || section === 'profiles') && (
            <>
              <form onSubmit={handleRecordDemo} className="acp-entry">
                <h3>Demostraciones observadas (sin ejecución automática)</h3>
                <div className="forge-form-grid">
                  <div className="acp-field">
                    <label htmlFor="demo-title">Título de la demostración</label>
                    <input
                      id="demo-title"
                      value={demoTitle}
                      required
                      disabled={busy}
                      onChange={e => setDemoTitle(e.target.value)}
                    />
                  </div>
                  <div className="acp-field">
                    <label htmlFor="demo-provenance">Procedencia verificable</label>
                    <input
                      id="demo-provenance"
                      value={demoProvenance}
                      required
                      disabled={busy}
                      onChange={e => setDemoProvenance(e.target.value)}
                    />
                  </div>
                  <div className="acp-field">
                    <label htmlFor="demo-step-kind">Tipo de paso</label>
                    <select
                      id="demo-step-kind"
                      value={demoStepKind}
                      required
                      disabled={busy}
                      onChange={e => setDemoStepKind(e.target.value as typeof demoStepKind)}
                    >
                      <option value="">Selecciona el tipo de paso observado</option>
                      {observedStepKinds.map(kind => (
                        <option key={kind} value={kind}>
                          {kind}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="acp-field">
                    <label htmlFor="demo-step-ref">Referencia objetivo (opcional)</label>
                    <input
                      id="demo-step-ref"
                      value={demoStepRef}
                      disabled={busy}
                      onChange={e => setDemoStepRef(e.target.value)}
                      placeholder="docs/reporte.pdf"
                    />
                  </div>
                </div>
                <div className="acp-field">
                  <label htmlFor="demo-step-summary">Resumen del paso observado</label>
                  <input
                    id="demo-step-summary"
                    value={demoStepSummary}
                    required
                    disabled={busy}
                    onChange={e => setDemoStepSummary(e.target.value)}
                  />
                </div>
                <label className="org-check">
                  <input
                    type="checkbox"
                    checked={demoReusable}
                    disabled={busy}
                    onChange={e => setDemoReusable(e.target.checked)}
                  />
                  Marcar como plantilla reutilizable (siempre requiere aprobación explícita)
                </label>
                <div className="acp-actions">
                  <button
                    type="submit"
                    className="button"
                    disabled={busy || !demoReady}
                    data-testid="profiles-record-demo-btn"
                  >
                    Registrar demostración
                  </button>
                </div>

                {snapshot && snapshot.demonstrations.length > 0 && (
                  <ul className="org-tasks" data-testid="profiles-demos-list">
                    {[...snapshot.demonstrations].reverse().map(demo => (
                      <li key={demo.id}>
                        <strong>
                          {demo.title} ({demo.profileId} · {demo.stepCount} paso(s))
                        </strong>
                        <span>
                          {demo.provenance} · SHA-256 {demo.payloadSha256.slice(0, 12)} ·{' '}
                          {demo.requiresExplicitReplayApproval ? 'Aprobación explícita requerida' : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </form>

              <div className="acp-entry">
                <h3>Diagnóstico del uso de contexto</h3>
                <p className="acp-note">Identifica texto repetido. Para comprobar el ahorro con resultados equivalentes, abre «Memoria inteligente y ahorro de tokens».</p>
                <div className="acp-field">
                  <label htmlFor="eff-sample-prompt">Muestra opcional de instrucción a inspeccionar</label>
                  <input
                    id="eff-sample-prompt"
                    value={samplePrompt}
                    disabled={busy}
                    onChange={e => setSamplePrompt(e.target.value)}
                    placeholder="Dejar vacío para inspeccionar ejecuciones y cuotas locales reales"
                  />
                </div>
                <div className="acp-actions">
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    data-testid="profiles-analyze-btn"
                    onClick={handleAnalyzeEfficiency}
                  >
                    Analizar contexto
                  </button>
                </div>

                {snapshot?.lastEfficiencyReport && (
                  <div data-testid="profiles-efficiency-report">
                    <p className="acp-note">{snapshot.lastEfficiencyReport.honestyNotice}</p>
                    <p className="acp-note">
                      Ejecuciones inspeccionadas: {snapshot.lastEfficiencyReport.totals.runsInspected} · Caracteres
                      medidos: {snapshot.lastEfficiencyReport.totals.measuredPromptChars} · Redundantes:{' '}
                      {snapshot.lastEfficiencyReport.totals.measurableRedundantChars} · Tokens de entrada reportados:{' '}
                      {snapshot.lastEfficiencyReport.totals.reportedInputTokens ?? 'sin reporte del proveedor'}
                    </p>
                    {snapshot.lastEfficiencyReport.suggestions.length > 0 && (
                      <ul className="org-tasks">
                        {snapshot.lastEfficiencyReport.suggestions.map(s => (
                          <li key={s.id}>
                            <strong>
                              [{s.kind}] {s.title}
                            </strong>
                            <span>
                              {s.evidence} · {s.actionableHint}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}

      {showSecurity && (
        <div className="acp-entry">
          <h3>Auditoría de seguridad, licencias, secretos y empaquetado</h3>
          <div className="acp-field">
            <label htmlFor="audit-repo-root">Carpeta raíz a auditar (opcional; vacío = repositorio actual)</label>
            <input
              id="audit-repo-root"
              value={auditRepoRoot}
              disabled={busy}
              onChange={e => setAuditRepoRoot(e.target.value)}
              placeholder="Raíz del repositorio ARCONTE"
            />
          </div>
          <div className="acp-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              data-testid="profiles-audit-btn"
              onClick={handleRunAudit}
            >
              Ejecutar auditoría de seguridad
            </button>
          </div>

          {snapshot?.lastSupplyChainAudit && (
            <div data-testid="profiles-audit-report">
              <p
                className={`status-banner ${snapshot.lastSupplyChainAudit.passed ? 'is-success' : 'is-warning'}`}
              >
                <strong>{snapshot.lastSupplyChainAudit.passed ? 'Aprobada' : 'Con bloqueos'}</strong> —{' '}
                {snapshot.lastSupplyChainAudit.summary}
              </p>
              <p className="acp-note">
                Paquetes verificados: {snapshot.lastSupplyChainAudit.dependencies.totalPackages} · Licencias copyleft:{' '}
                {snapshot.lastSupplyChainAudit.dependencies.copyleftPackages.length} · Hallazgos de secretos:{' '}
                {snapshot.lastSupplyChainAudit.secrets.hits.length} ({snapshot.lastSupplyChainAudit.secrets.filesScanned}{' '}
                archivos revisados) · Firma de ejecutable:{' '}
                {snapshot.lastSupplyChainAudit.nsisReadiness.signExecutable ? 'Sí' : 'No'} · Elevación de privilegios:{' '}
                {snapshot.lastSupplyChainAudit.nsisReadiness.allowElevation ? 'Sí' : 'No'}
              </p>
              {snapshot.lastSupplyChainAudit.nsisReadiness.blockers.length > 0 && (
                <ul className="org-tasks">
                  {snapshot.lastSupplyChainAudit.nsisReadiness.blockers.map(blocker => (
                    <li key={blocker}>
                      <strong>Bloqueo de distribución pública</strong>
                      <span>{blocker}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {showMcp && (
        <div className="acp-entry" data-testid="mcp-bridges-10-card">
          <h3>Puentes MCP locales (stdio)</h3>
          <p className="acp-note">
            Verifica por entrada y salida estándar (<code>bridge_ping</code>) los servidores locales{' '}
            <code>codex-local</code>, <code>claude-code-local</code> y <code>antigravity-local</code> y genera la
            configuración JSON con raíz fijada por proyecto.
          </p>
          <div className="acp-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              data-testid="mcp-inspect-btn"
              onClick={handleInspectMcp}
            >
              Verificar puentes MCP (stdio)
            </button>
            {mcpInspection && (
              <button
                type="button"
                className="button"
                disabled={busy}
                data-testid="mcp-copy-json-btn"
                onClick={() => void handleCopyMcpJson()}
              >
                Copiar JSON
              </button>
            )}
          </div>

          {mcpInspection && (
            <div data-testid="mcp-bridges-report">
              <p className="acp-note">
                Carpeta: <code>{mcpInspection.bridgesDir}</code> · Política de puentes:{' '}
                <strong>{mcpInspection.policyModulePresent ? 'presente' : 'ausente'}</strong> · Módulos completos:{' '}
                <strong>
                  {mcpInspection.requiredModulesPresent ? 'sí (5/5)' : `faltan ${mcpInspection.missingFiles.join(', ')}`}
                </strong>
              </p>
              <ul className="org-tasks">
                {mcpInspection.servers.map(srv => (
                  <li key={srv.serverId} data-testid={`mcp-srv-${srv.serverId}`}>
                    <strong>
                      {srv.serverId} · v{srv.version ?? 'n/d'} · {srv.pingOk ? 'ARCONTE_OK' : 'ERROR'}
                    </strong>
                    <span>
                      Herramientas disponibles: {srv.tools.join(', ') || 'ninguna'}
                      {srv.error ? ` · ${srv.error}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
              <pre className="settings-code-block">{mcpInspection.snippets.readOnlyProjectJson}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
