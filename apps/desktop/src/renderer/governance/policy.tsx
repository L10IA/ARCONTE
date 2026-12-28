import { ModelChoice, ModelLabel, ModelPicker } from '../ui/model-identity.tsx';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AGENT_IDS, orderAgentIds, POLICY_CAPABILITIES } from '../../../../../packages/contracts/src/agent.ts';
import type {
  PolicyAgentId,
  PolicyBrokerSnapshot,
  PolicyCapability,
  PolicyEvaluateResult,
  PolicyGrant,
  PolicySimulationResult,
  RecordQuotaInput,
  VerifyReviewWorkflowResult,
} from '../../../../../packages/contracts/src/policy-broker.ts';
import { delegationDecisionLabels, describeDelegation } from '../../../../../packages/contracts/src/delegation-view.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { errorText } from './panel-feedback.ts';
import { ChatTextPermissions } from '../chat-text-permissions.tsx';

const AGENTS = orderAgentIds(AGENT_IDS, ['codex', 'claude-code']);

const CAPABILITY_LABELS: Record<PolicyCapability, string> = {
  'file-read': 'Lectura de archivos',
  'file-write': 'Escritura de archivos',
  'child-process': 'Procesos hijos / CLI',
  network: 'Acceso a red',
};
const CAPABILITIES = POLICY_CAPABILITIES.map(value => ({ value, label: CAPABILITY_LABELS[value] }));

export function PolicyBrokerPanel({ active }: { active: boolean }) {
  const api = window.arconte.policy;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<PolicyBrokerSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Grant form state
  const [projectId, setProjectId] = useState('global');
  const [grantFilterProject, setGrantFilterProject] = useState('');
  const [agentId, setAgentId] = useState<PolicyAgentId>('claude-code');
  const [capability, setCapability] = useState<PolicyCapability>('file-read');
  const [pathScope, setPathScope] = useState('');
  const [evalResult, setEvalResult] = useState<PolicyEvaluateResult | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<PolicyGrant | null>(null);
  const revokeDialogRef = useRef<HTMLDialogElement>(null);

  // Rule preview state (F5)
  const [simOp, setSimOp] = useState<'grant' | 'revoke'>('grant');
  const [simGrantId, setSimGrantId] = useState('');
  const [simAgentId, setSimAgentId] = useState<PolicyAgentId>('codex');
  const [simCapability, setSimCapability] = useState<PolicyCapability>('file-write');
  const [simPathScope, setSimPathScope] = useState('');
  const [simResult, setSimResult] = useState<PolicySimulationResult | null>(null);

  // Workflow form state
  const [wfTitle, setWfTitle] = useState('');
  const [wfPlanner, setWfPlanner] = useState<PolicyAgentId>('antigravity');
  const [wfImplementer, setWfImplementer] = useState<PolicyAgentId>('claude-code');
  const [wfReviewer, setWfReviewer] = useState<PolicyAgentId>('codex');
  const [wfTrackedFile, setWfTrackedFile] = useState('');
  const [wfReviewOutcome, setWfReviewOutcome] = useState<VerifyReviewWorkflowResult | null>(null);

  // Quota form state
  const [quotaProvider, setQuotaProvider] = useState<PolicyAgentId | ''>('');
  const [quotaState, setQuotaState] = useState<RecordQuotaInput['state'] | ''>('');
  const [quotaProvenance, setQuotaProvenance] = useState('');
  const [quotaNote, setQuotaNote] = useState('');
  const quotaReady = quotaProvider !== '' && quotaState !== '' && !!quotaProvenance.trim();

  const projectScope = projectId.trim() || 'global';
  const isGlobal = projectScope === 'global';
  const clearEvaluation = () => { setEvalResult(null); setNotice(''); };
  const clearSimulation = () => { setSimResult(null); setNotice(''); };
  const clearResults = () => { clearEvaluation(); clearSimulation(); };

  const refresh = useCallback(async () => {
    setEvalResult(null);
    setSimResult(null);
    try {
      setSnapshot(await api.getSnapshot());
    } catch (err) {
      setError(errorText(err));
    }
  }, [api]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  useEffect(() => {
    const dialogEl = revokeDialogRef.current;
    if (!dialogEl) return;
    if (pendingRevoke) {
      if (!dialogEl.open && typeof dialogEl.showModal === 'function') {
        dialogEl.showModal();
      }
    } else if (dialogEl.open) {
      dialogEl.close();
    }
  }, [pendingRevoke]);

  const runAction = async (work: () => Promise<void>, successMessage?: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGrant = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      clearResults();
      const next = await api.grantPermission({
        projectId: projectScope,
        agentId,
        capability,
        ...(pathScope.trim() ? { pathScope: pathScope.trim() } : {}),
      });
      setSnapshot(next);
    }, 'Permiso concedido y guardado.');
  };

  const handleConfirmRevoke = () => {
    if (!pendingRevoke) return;
    const targetId = pendingRevoke.id;
    setPendingRevoke(null);
    void runAction(async () => {
      clearResults();
      setSnapshot(await api.revokePermission({ grantId: targetId }));
    }, 'Permiso revocado.');
  };

  const handleEvaluate = () =>
    void runAction(async () => {
      // Una nueva consulta cambia también el historial usado por el simulador.
      clearResults();
      const res = await api.evaluateAccess({
        projectId: projectScope,
        agentId,
        capability,
        ...(pathScope.trim() ? { targetPath: pathScope.trim() } : {}),
      });
      setEvalResult(res);
    });

  const simulationGrants = (snapshot?.grants ?? []).filter(g =>
    g.status === 'active' && !g.delegation && (g.projectId === projectScope || g.projectId === 'global'));
  const simulationTarget = simulationGrants.find(g => g.id === simGrantId);

  const handleSimulate = () => {
    if (busy || (simOp === 'revoke' && !simulationTarget)) return;
    void runAction(async () => {
      clearSimulation();
      const res = await api.simulatePolicyChange({
        projectId: projectScope,
        operation: simOp,
        ...(simOp === 'revoke'
          ? { grantId: simGrantId.trim() }
          : {
              agentId: simAgentId,
              capability: simCapability,
              ...(simPathScope.trim() ? { pathScope: simPathScope.trim() } : {}),
            }),
      });
      setSimResult(res);
    }, 'Vista previa de reglas completada sin modificar permisos.');
  };

  const handleCreateWorkflow = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const next = await api.createWorkflow({
        projectId: projectScope,
        title: wfTitle.trim(),
        plannerAgent: wfPlanner,
        implementerAgent: wfImplementer,
        reviewerAgent: wfReviewer,
      });
      setSnapshot(next);
      setWfTitle('');
    }, 'Cadena Plan → Implementación → Revisión creada.');
  };

  const handleRecordQuota = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !quotaReady) return;
    void runAction(async () => {
      const next = await api.recordQuotaObservation({
        provider: quotaProvider,
        state: quotaState,
        provenance: quotaProvenance.trim(),
        ...(quotaNote.trim() ? { resetNote: quotaNote.trim() } : {}),
      });
      setSnapshot(next);
      setQuotaProvider('');
      setQuotaState('');
      setQuotaProvenance('');
      setQuotaNote('');
    }, 'Observación de cuota guardada con su procedencia.');
  };

  const grantProjects = Array.from(new Set((snapshot?.grants ?? []).map(g => g.projectId)));
  const visibleGrants = (snapshot?.grants ?? []).filter(
    g => !grantFilterProject || g.projectId === grantFilterProject,
  );

  return (
    <div className="forge-workbench" data-testid="policy-broker-panel">
      <div className="acp-section-heading">
        <h2>Permisos persistentes y reglas de acceso</h2>
        <span className="acp-badge">
          {snapshot ? `${snapshot.grants.filter(g => g.status === 'active').length + (snapshot.chatGrants?.length ?? 0)} activos` : '…'}
        </span>
      </div>

      {error && (
        <p className="status-banner is-error" role="alert" data-testid="policy-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="status-banner is-notice" aria-live={announce ? 'polite' : 'off'} data-testid="policy-notice">
          {notice}
        </p>
      )}

      <ChatTextPermissions onChange={() => void refresh()} />
      <form onSubmit={handleGrant} className="acp-entry">
        <h3>Conceder o evaluar permiso</h3>
        <p className="acp-note" id="policy-evaluation-help">Probar evaluación consulta las reglas actuales y registra la solicitud en el historial. Conceder permiso guarda una regla activa hasta que la revoques.</p>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="policy-project">Proyecto (o global)</label>
            <input id="policy-project" value={projectId} disabled={busy} aria-describedby="policy-scope-summary"
              onChange={e => { setProjectId(e.target.value); setSimGrantId(''); clearResults(); }} />
          </div>
          <div className="acp-field">
            <label htmlFor="policy-agent">Agente</label>
            <ModelPicker
              id="policy-agent"
              value={agentId}
              disabled={busy}
              onChange={e => { setAgentId(e.target.value as PolicyAgentId); clearEvaluation(); }}
            >
              {AGENTS.map(a => (
                <ModelChoice key={a} value={a}>
                  {a}
                </ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="policy-cap">Capacidad</label>
            <select
              id="policy-cap"
              value={capability}
              disabled={busy}
              onChange={e => { setCapability(e.target.value as PolicyCapability); clearEvaluation(); }}
            >
              {CAPABILITIES.map(c => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="policy-scope">Carpeta o archivo autorizado (opcional)</label>
            <input
              id="policy-scope"
              aria-describedby="policy-scope-summary"
              value={pathScope}
              disabled={busy}
              onChange={e => { setPathScope(e.target.value); clearEvaluation(); }}
              placeholder="C:\ruta\proyecto"
            />
          </div>
        </div>
        <p className={isGlobal ? 'status-banner is-warning' : 'status-banner is-notice'}
          id="policy-scope-summary" data-testid="policy-scope-summary">
          <strong>{isGlobal ? 'Todos los proyectos' : 'Solo este proyecto'}</strong>
          {' · '}<bdi>{projectScope}</bdi>{' · '}<bdi><ModelLabel id={agentId}>{agentId}</ModelLabel></bdi>{' · '}{CAPABILITY_LABELS[capability]}
          <br />
          {isGlobal && <>El campo vacío o con el valor global abarca todos los proyectos. Escribe el identificador del proyecto para limitar el permiso.{' '}</>}
          {pathScope.trim() ? 'El alcance depende de la ruta indicada.' : 'Sin una ruta, esta regla no limita el acceso a una carpeta o archivo.'}
        </p>
        <div className="acp-actions">
          <button type="submit" className="button primary" disabled={busy} data-testid="policy-grant-btn"
            aria-describedby="policy-scope-summary">
            Conceder permiso
          </button>
          <button type="button" className="button" disabled={busy} data-testid="policy-eval-btn" aria-describedby="policy-evaluation-help" onClick={handleEvaluate}>
            Probar evaluación
          </button>
        </div>
        {evalResult && (
          <p className="status-banner is-notice" data-testid="policy-eval-result">
            Resultado: <strong>{evalResult.allowed ? 'Permitido' : 'Denegado'}</strong> — {evalResult.reason}
          </p>
        )}
      </form>

      <div className="acp-entry" data-testid="policy-simulator-card">
        <h3>Vista previa de reglas (evaluación sin aplicar cambios)</h3>
        <p id="policy-sim-history" className="acp-note">
          <strong>Historial de solicitudes</strong>{' · '}<bdi>{projectScope}</bdi><br />
          {isGlobal
            ? 'La simulación solo usa solicitudes registradas con el identificador global. Para consultar un proyecto, escribe su identificador arriba.'
            : 'La simulación solo usa solicitudes de este proyecto. Puedes probar la revocación de sus permisos y de los permisos globales que le afectan.'}
        </p>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="policy-sim-op">Operación candidata</label>
            <select
              id="policy-sim-op"
              data-testid="policy-sim-op"
              value={simOp}
              disabled={busy}
              onChange={e => { setSimOp(e.target.value === 'revoke' ? 'revoke' : 'grant'); clearSimulation(); }}
            >
              <option value="grant">Evaluar nuevo permiso</option>
              <option value="revoke">Evaluar revocación</option>
            </select>
          </div>
          {simOp === 'revoke' ? (
            <div className="acp-field">
              <label htmlFor="policy-sim-grant">Permiso a evaluar revocado</label>
              <ModelPicker
                id="policy-sim-grant"
                data-testid="policy-sim-grant"
                value={simulationTarget?.id ?? ''}
                disabled={busy || !simulationGrants.length}
                onChange={e => { setSimGrantId(e.target.value); clearSimulation(); }}
              >
                <option value="">{simulationGrants.length ? 'Selecciona permiso…' : 'Sin permisos activos para este historial'}</option>
                {simulationGrants.map(g => (
                  <ModelChoice key={g.id} value={g.id} model={g.delegation?.model || g.agentId}>
                    {g.projectId} · {g.agentId} · {CAPABILITY_LABELS[g.capability] ?? g.capability} · {g.pathScope || 'Sin límite de ruta'}
                  </ModelChoice>
                ))}
              </ModelPicker>
            </div>
          ) : (
            <>
              <div className="acp-field">
                <label htmlFor="policy-sim-agent">Agente</label>
                <ModelPicker
                  id="policy-sim-agent"
                  data-testid="policy-sim-agent"
                  value={simAgentId}
                  disabled={busy}
                  onChange={e => { setSimAgentId(e.target.value as PolicyAgentId); clearSimulation(); }}
                >
                  {AGENTS.map(a => (
                    <ModelChoice key={a} value={a}>
                      {a}
                    </ModelChoice>
                  ))}
                </ModelPicker>
              </div>
              <div className="acp-field">
                <label htmlFor="policy-sim-cap">Capacidad</label>
                <select
                  id="policy-sim-cap"
                  data-testid="policy-sim-cap"
                  value={simCapability}
                  disabled={busy}
                  onChange={e => { setSimCapability(e.target.value as PolicyCapability); clearSimulation(); }}
                >
                  {CAPABILITIES.map(c => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="acp-field">
                <label htmlFor="policy-sim-scope">Alcance de ruta (opcional)</label>
                <input
                  id="policy-sim-scope"
                  data-testid="policy-sim-scope"
                  value={simPathScope}
                  disabled={busy}
                  onChange={e => { setSimPathScope(e.target.value); clearSimulation(); }}
                  placeholder="C:\ruta\proyecto"
                />
              </div>
            </>
          )}
        </div>
        <div className="acp-actions">
          <button
            type="button"
            className="button primary"
            aria-describedby="policy-sim-history"
            disabled={busy || (simOp === 'revoke' && !simulationTarget)}
            data-testid="policy-simulate-btn"
            onClick={handleSimulate}
          >
            Evaluar impacto sin activar regla
          </button>
        </div>
        {simResult && (
          <div data-testid="policy-simulate-result">
            <p className="status-banner is-notice">
              <strong>
                Vista previa ({simResult.ruleApplied ? 'regla aplicada' : 'ninguna regla modificada'})
              </strong>{' '}
              — {simResult.summary}
            </p>
            {(simResult.newlyAllowed.length > 0 || simResult.newlyDenied.length > 0) && (
              <ul className="org-tasks">
                {simResult.newlyAllowed.map(d => (
                  <li key={`allow-${d.requestId}`}>
                    <strong>
                      [+Permitida] <ModelLabel id={d.agentId}>{d.agentId}</ModelLabel> · {CAPABILITY_LABELS[d.capability] ?? d.capability}
                    </strong>
                    <span>
                      {d.targetPath ?? '(global)'} · {d.simulatedReason}
                    </span>
                  </li>
                ))}
                {simResult.newlyDenied.map(d => (
                  <li key={`deny-${d.requestId}`}>
                    <strong>
                      [-Bloqueada] <ModelLabel id={d.agentId}>{d.agentId}</ModelLabel> · {CAPABILITY_LABELS[d.capability] ?? d.capability}
                    </strong>
                    <span>
                      {d.targetPath ?? '(global)'} · {d.simulatedReason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {snapshot && snapshot.grants.length > 0 && (
        <div className="acp-entry" data-testid="policy-grants-list">
          <div className="acp-section-heading">
            <h3>Permisos registrados</h3>
            {grantProjects.length > 1 && (
              <div className="acp-field">
                <label htmlFor="policy-filter-project" className="visually-hidden">
                  Filtrar permisos por proyecto
                </label>
                <select
                  id="policy-filter-project"
                  value={grantFilterProject}
                  onChange={e => setGrantFilterProject(e.target.value)}
                >
                  <option value="">Todos los proyectos</option>
                  {grantProjects.map(p => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <ul className="org-tasks">
            {visibleGrants.map(grant => (
              <li key={grant.id} data-testid={`policy-grant-${grant.id}`}>
                <strong>
                  <ModelLabel id={grant.delegation?.model || grant.agentId}>{grant.agentId}</ModelLabel> ·{' '}
                  {grant.delegation ? 'Envío al proveedor' : CAPABILITY_LABELS[grant.capability] ?? grant.capability} ·{' '}
                  {grant.projectId}
                </strong>
                <span>
                  {grant.status === 'revoked'
                    ? 'Revocado'
                    : grant.delegation && !grant.delegation.rootIdentity
                      ? 'Requiere confirmar la carpeta al volver a enviar'
                      : 'Activo'}
                  {grant.pathScope ? ` · ${grant.pathScope}` : ''}
                </span>
                {grant.delegation && (
                  <span>
                    {grant.delegation.projectRoot} · cuenta {grant.delegation.accountKey.slice(0, 8)}
                    {grant.delegation.model && ` · ${grant.delegation.model}`}
                    {grant.delegation.sessionId && ` · sesión ${grant.delegation.sessionId}`}
                    {grant.delegation.bundle
                      ? ` · ${grant.delegation.bundle.label} · SHA-256 ${grant.delegation.bundle.sha256}`
                      : !grant.pathScope && ' · instrucción sin adjunto'}
                  </span>
                )}
                {grant.status === 'active' && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    data-testid={`policy-revoke-${grant.id}`}
                    onClick={() => setPendingRevoke(grant)}
                  >
                    Revocar
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {snapshot?.auditLog.some(entry => entry.delegation) && (
        <details className="acp-entry">
          <summary>Decisiones de delegación</summary>
          <ul className="org-tasks">
            {snapshot.auditLog
              .filter(entry => entry.delegation)
              .reverse()
              .map(entry => {
                const { scope, decision } = entry.delegation!;
                const { client, action } = describeDelegation(scope, null);
                return (
                  <li key={entry.id}>
                    <strong>
                      <ModelLabel id={scope.model || scope.agentId}>{client}</ModelLabel> · {action} · {delegationDecisionLabels[decision]}
                    </strong>
                    <span>
                      {new Date(entry.at).toLocaleString('es-MX')} · {scope.projectRoot} ·{' '}
                      {scope.accountKey ? `Cuenta ${scope.accountKey.slice(0, 8)}` : 'Cuenta sin verificar'}
                    </span>
                    {(scope.targetPath || scope.bundle || scope.destination) && (
                      <span>{[scope.targetPath, scope.bundle?.label, scope.destination].filter(Boolean).join(' · ')}</span>
                    )}
                  </li>
                );
              })}
          </ul>
        </details>
      )}

      <form onSubmit={handleCreateWorkflow} className="acp-entry">
        <h3>Flujo trazable Plan → Implementación → Revisión</h3>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="wf-title">Título del encargo</label>
            <input
              id="wf-title"
              value={wfTitle}
              required
              disabled={busy}
              onChange={e => setWfTitle(e.target.value)}
              placeholder="Ej. Revisión de permisos"
            />
          </div>
          <div className="acp-field">
            <label htmlFor="wf-planner">Plan</label>
            <ModelPicker
              id="wf-planner"
              value={wfPlanner}
              disabled={busy}
              onChange={e => setWfPlanner(e.target.value as PolicyAgentId)}
            >
              {AGENTS.map(a => (
                <ModelChoice key={a} value={a}>
                  {a}
                </ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="wf-impl">Implementa</label>
            <ModelPicker
              id="wf-impl"
              value={wfImplementer}
              disabled={busy}
              onChange={e => setWfImplementer(e.target.value as PolicyAgentId)}
            >
              {AGENTS.map(a => (
                <ModelChoice key={a} value={a}>
                  {a}
                </ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="wf-rev">Revisa</label>
            <ModelPicker
              id="wf-rev"
              value={wfReviewer}
              disabled={busy}
              onChange={e => setWfReviewer(e.target.value as PolicyAgentId)}
            >
              {AGENTS.map(a => (
                <ModelChoice key={a} value={a}>
                  {a}
                </ModelChoice>
              ))}
            </ModelPicker>
          </div>
        </div>
        <div className="acp-field">
          <label htmlFor="wf-tracked-file">Archivo sellado para revisión (opcional)</label>
          <input
            id="wf-tracked-file"
            value={wfTrackedFile}
            disabled={busy}
            onChange={e => setWfTrackedFile(e.target.value)}
            placeholder="C:\ruta\archivo.ts"
          />
        </div>
        <div className="acp-actions">
          <button type="submit" className="button primary" disabled={busy || !wfTitle.trim()} data-testid="wf-create-btn">
            Crear flujo
          </button>
        </div>
        {snapshot && snapshot.workflows.length > 0 && (
          <ul className="org-tasks" data-testid="policy-workflows-list">
            {snapshot.workflows.map(wf => (
              <li key={wf.id}>
                <strong>
                  {wf.title} ({wf.stage} · {wf.reviewVerdict})
                </strong>
                <span>
                  <ModelLabel id={wf.plannerAgent}>{wf.plannerAgent}</ModelLabel> → <ModelLabel id={wf.implementerAgent}>{wf.implementerAgent}</ModelLabel> → <ModelLabel id={wf.reviewerAgent}>{wf.reviewerAgent}</ModelLabel> · Espera: {wf.waitReason}
                </span>
                <div className="acp-actions">
                  {wfTrackedFile.trim() && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      data-testid={`wf-seal-${wf.id}`}
                      onClick={() =>
                        void runAction(async () => {
                          setSnapshot(await api.recordImplementation({ workflowId: wf.id, trackedFilePaths: [wfTrackedFile.trim()] }));
                        }, 'SHA-256 sellado para revisión.')
                      }
                    >
                      Sellar archivo
                    </button>
                  )}
                  <button
                    type="button"
                    className="button"
                    disabled={busy || wf.trackedFiles.length === 0}
                    data-testid={`wf-review-${wf.id}`}
                    onClick={() =>
                      void runAction(async () => {
                        const outcome = await api.verifyAndReviewWorkflow({ workflowId: wf.id, verdict: 'approved' });
                        setSnapshot(outcome.snapshot);
                        setWfReviewOutcome(outcome);
                      })
                    }
                  >
                    Verificar y aprobar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {wfReviewOutcome && (
          <p className="status-banner is-notice" data-testid="wf-review-outcome">
            {wfReviewOutcome.invalidatedByExternalChange
              ? `Revisión invalidada por cambios externos en: ${wfReviewOutcome.changedFiles.join(', ')}`
              : 'Revisión confirmada sin cambios externos.'}
          </p>
        )}
      </form>

      <form onSubmit={handleRecordQuota} className="acp-entry">
        <h3>Estado real de cuotas con procedencia</h3>
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="quota-provider">Proveedor</label>
            <ModelPicker
              id="quota-provider"
              required
              value={quotaProvider}
              disabled={busy}
              onChange={e => setQuotaProvider(e.target.value as typeof quotaProvider)}
            >
              <option value="">Selecciona el proveedor</option>
              {AGENTS.map(a => (
                <ModelChoice key={a} value={a}>
                  {a}
                </ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="quota-state">Estado observado</label>
            <select
              id="quota-state"
              required
              value={quotaState}
              disabled={busy}
              onChange={e => setQuotaState(e.target.value as typeof quotaState)}
            >
              <option value="">Selecciona el estado observado</option>
              <option value="active">Activa</option>
              <option value="exhausted">Agotada</option>
              <option value="unreported">Sin reporte del proveedor</option>
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="quota-prov">Procedencia</label>
            <input
              id="quota-prov"
              value={quotaProvenance}
              required
              disabled={busy}
              onChange={e => setQuotaProvenance(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="quota-note">Nota o ventana de reinicio</label>
            <input id="quota-note" value={quotaNote} disabled={busy} onChange={e => setQuotaNote(e.target.value)} />
          </div>
        </div>
        <div className="acp-actions">
          <button type="submit" className="button" disabled={busy || !quotaReady} data-testid="quota-record-btn">
            Registrar lectura
          </button>
        </div>
        {snapshot && snapshot.quotas.length > 0 && (
          <ul className="org-tasks" data-testid="policy-quotas-list">
            {snapshot.quotas.map(q => (
              <li key={q.provider}>
                <strong>
                  <ModelLabel id={q.provider}>{q.provider}</ModelLabel>: {q.state}
                </strong>
                <span>
                  Procedencia: {q.provenance}
                  {q.resetNote ? ` · ${q.resetNote}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </form>

      <dialog
        ref={revokeDialogRef}
        id="policy-revoke-confirm-dialog"
        data-testid="policy-revoke-confirm-dialog"
        aria-labelledby="policy-revoke-dialog-title"
        className="settings-confirm-dialog"
        onCancel={event => {
          event.preventDefault();
          setPendingRevoke(null);
        }}
      >
        {pendingRevoke && (
          <div className="settings-dialog-body">
            <h3 id="policy-revoke-dialog-title">Confirmar revocación de permiso</h3>
            <p>
              ¿Deseas revocar el permiso de <strong><ModelLabel id={pendingRevoke.agentId}>{pendingRevoke.agentId}</ModelLabel></strong> para{' '}
              <strong>
                {pendingRevoke.delegation
                  ? 'Envío al proveedor'
                  : CAPABILITY_LABELS[pendingRevoke.capability] ?? pendingRevoke.capability}
              </strong>{' '}
              en el proyecto <strong>{pendingRevoke.projectId}</strong>?
            </p>
            <div className="acp-actions">
              <button
                type="button"
                className="button"
                data-testid="policy-revoke-cancel-btn"
                onClick={() => setPendingRevoke(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                data-testid="policy-revoke-confirm-btn"
                onClick={handleConfirmRevoke}
              >
                Revocar permiso
              </button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
