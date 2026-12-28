import { ModelChoice, ModelLabel, ModelPicker } from '../../ui/model-identity.tsx';
import { DecisionButton } from '../../ui/decision-button.tsx';
import { canDelegate } from '../../../../../../packages/contracts/src/agent-capabilities.ts';
import { ProjectField } from '../shared/ProjectField.tsx';
import type { FormEvent } from 'react';
import type { CodexModelOption } from '../../../../../../packages/contracts/src/codex-project.ts';
import type { ArconteHubProjectInfo } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import type { PolicyAgentId } from '../../../../../../packages/contracts/src/policy-broker.ts';
import type {
  EgmReviewerPersonaId,
  EgmStageAction,
  EgmStageConfig,
  EgmStageRole,
  EgmStandardId,
  EgmWorkflowRun,
  WorkflowStudioSnapshot,
} from '../../../../../../packages/contracts/src/workflow-studio.ts';

export interface EgmFactorySectionProps {
  snapshot: WorkflowStudioSnapshot | null;
  projects: ArconteHubProjectInfo[];
  projectId: string;
  fixedProjectId?: string;
  fixedProjectName?: string;
  busy: boolean;
  codexModels: CodexModelOption[];
  codexCatalogError: string;
  egmStandardId: EgmStandardId;
  setEgmStandardId: (id: EgmStandardId) => void;
  egmTitle: string;
  setEgmTitle: (value: string) => void;
  egmSourceFilesCsv: string;
  setEgmSourceFilesCsv: (value: string) => void;
  egmObjective: string;
  setEgmObjective: (value: string) => void;
  egmPersonas: EgmReviewerPersonaId[];
  egmStages: EgmStageConfig[];
  egmProviderOptions: ReadonlyArray<{ id: PolicyAgentId; label: string }>;
  egmActionOptions: ReadonlyArray<{ id: EgmStageAction; label: string }>;
  getModelsForAgent: (
    agentId: PolicyAgentId,
    codexCatalog: CodexModelOption[],
    currentModel?: string,
  ) => Array<{ id: string; name: string }>;
  implExecutorsByRun: Record<string, PolicyAgentId>;
  setImplExecutorsByRun: (
    updater: (prev: Record<string, PolicyAgentId>) => Record<string, PolicyAgentId>,
  ) => void;
  onSelectProject: (nextProjectId: string) => void;
  onTogglePersona: (personaId: EgmReviewerPersonaId) => void;
  onSwapRoles: () => void;
  onUpdateStage: (role: EgmStageRole, patch: Partial<EgmStageConfig>) => void;
  onGrantPermissions: () => void;
  onSaveConfig: () => void;
  onRunEgm: (event: FormEvent) => void;
  onRetryRun: (egmRun: EgmWorkflowRun) => void;
  onDecideRun: (egmRunId: string, decision: 'approved' | 'rejected') => void;
  onLaunchImplementation: (egmRun: EgmWorkflowRun) => void;
}

export function EgmFactorySection({
  snapshot,
  projects,
  projectId,
  fixedProjectId,
  fixedProjectName,
  busy,
  codexModels,
  codexCatalogError,
  egmStandardId,
  setEgmStandardId,
  egmTitle,
  setEgmTitle,
  egmSourceFilesCsv,
  setEgmSourceFilesCsv,
  egmObjective,
  setEgmObjective,
  egmPersonas,
  egmStages,
  egmProviderOptions,
  egmActionOptions,
  getModelsForAgent,
  implExecutorsByRun,
  setImplExecutorsByRun,
  onSelectProject,
  onTogglePersona,
  onSwapRoles,
  onUpdateStage,
  onGrantPermissions,
  onSaveConfig,
  onRunEgm,
  onRetryRun,
  onDecideRun,
  onLaunchImplementation,
}: EgmFactorySectionProps) {
  const projectRuns = snapshot?.egmRuns.filter(r => !projectId || r.projectId === projectId) ?? [];
  const incompatible = egmStages.some(stage => stage.enabled && !canDelegate(stage.agentId, 'egm-stage'));

  return (
    <form onSubmit={event => incompatible ? event.preventDefault() : onRunEgm(event)} className="acp-entry" data-testid="egm-workflow-card">
      {codexCatalogError && (
        <p className="status-banner is-error" role="alert" data-testid="egm-codex-catalog-error">
          Catálogo de Codex: {codexCatalogError}
        </p>
      )}
      <div className="acp-entry-heading">
        <h3>
          Revisión de diseño asistida · {snapshot?.egmPack.displayName ?? 'Modelo de revisión'}{' '}
          (v{snapshot?.egmPack.version ?? '0.1.1'} · {snapshot?.egmPack.license ?? 'Apache-2.0'})
        </h3>
        <span className="acp-badge">Preinstalado en ARCONTE</span>
      </div>
      <p className="acp-note">
        Escribe el objetivo una vez. La revisión se hace en una sesión nueva de solo lectura.
        Para los ajustes, Claude Code puede retomar el borrador si se confirman la cuenta, el modelo y la sesión.
        Encontrarás los informes en Entregables.
      </p>

      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <ProjectField
          id="egm-project"
          testId="egm-project-select"
          projects={projects}
          value={projectId}
          fixedProjectId={fixedProjectId}
          fixedProjectName={fixedProjectName}
          busy={busy}
          onChange={onSelectProject}
        />
        <div className="acp-field">
          <label htmlFor="egm-standard">Estándar de revisión</label>
          <select
            id="egm-standard"
            data-testid="egm-standard-select"
            value={egmStandardId}
            disabled={busy}
            onChange={e => setEgmStandardId(e.target.value as EgmStandardId)}
          >
            {(snapshot?.egmPack.standards ?? []).map(std => (
              <option key={std.id} value={std.id}>
                {std.name}
              </option>
            ))}
          </select>
        </div>
        <div className="acp-field">
          <label htmlFor="egm-title">Título breve (opcional)</label>
          <input
            id="egm-title"
            data-testid="egm-title-input"
            value={egmTitle}
            disabled={busy}
            onChange={e => setEgmTitle(e.target.value)}
            placeholder="Ejemplo: Arquitectura del conector"
          />
        </div>
        <div className="acp-field">
          <label htmlFor="egm-source-files">Archivos fuente del proyecto (opcional, separados por coma)</label>
          <input
            id="egm-source-files"
            data-testid="egm-source-files-input"
            value={egmSourceFilesCsv}
            disabled={busy}
            onChange={e => setEgmSourceFilesCsv(e.target.value)}
            placeholder="README.md, src/core.ts"
          />
        </div>
      </div>

      <div className="acp-field" style={{ marginTop: 8 }}>
        <label htmlFor="egm-objective">Objetivo único para todo el flujo</label>
        <textarea
          id="egm-objective"
          data-testid="egm-objective-input"
          rows={2}
          required
          value={egmObjective}
          disabled={busy}
          onChange={e => setEgmObjective(e.target.value)}
          placeholder="Describe el problema, restricciones y criterios que redactará y auditará el flujo."
        />
      </div>

      {snapshot?.egmPack && (
        <div style={{ marginTop: 8 }}>
          <span className="acp-note">Perspectivas activas en la etapa de revisión:</span>
          <div className="acp-actions" style={{ marginTop: 4, flexWrap: 'wrap', gap: 8 }}>
            {snapshot.egmPack.personas.map(persona => (
              <label key={persona.id} className="org-check">
                <input
                  type="checkbox"
                  data-testid={`egm-persona-${persona.id}`}
                  checked={egmPersonas.includes(persona.id)}
                  disabled={busy}
                  onChange={() => onTogglePersona(persona.id)}
                />
                {persona.name}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="button"
          disabled={busy || egmStages.length < 2}
          data-testid="egm-swap-roles-btn"
          onClick={onSwapRoles}
        >
          Intercambiar redactor ↔ revisor
        </button>
        <label className="org-check">
          <input
            type="checkbox"
            data-testid="egm-stop-after-review-toggle"
            checked={!(egmStages.find(s => s.id === 'propose-adjustments')?.enabled ?? true)}
            disabled={busy}
            onChange={e => onUpdateStage('propose-adjustments', { enabled: !e.target.checked })}
          />
          Terminar tras la revisión (sin etapa de ajustes)
        </label>
      </div>

      <div style={{ marginTop: 10 }}>
        {egmStages.map(stage => {
          const draftStage = egmStages.find(s => s.id === 'draft');
          const isProposalStage = stage.id === 'propose-adjustments';
          const supportsAuthorReuse = draftStage?.agentId === 'claude-code' && stage.agentId === 'claude-code';
          const willReuseAuthor =
            isProposalStage &&
            stage.enabled &&
            supportsAuthorReuse &&
            !stage.freshSession &&
            draftStage.model === stage.model;
          const availableModels = getModelsForAgent(stage.agentId, codexModels, stage.model);
          const unlistedCodexModel =
            stage.agentId === 'codex' &&
            !!stage.model &&
            !availableModels.some(m => m.id === stage.model);
          return (
            <div key={stage.id} className="acp-entry" style={{ marginTop: 8 }}>
              <div className="acp-entry-heading">
                <strong>{stage.title}</strong>
                <span className="acp-badge">
                  {stage.id === 'review'
                    ? 'Sesión nueva aislada · solo lectura'
                    : isProposalStage && !stage.enabled
                      ? 'Omitida (termina tras revisión)'
                      : stage.agentId === 'codex'
                        ? 'Sesión nueva efímera (solo lectura)'
                        : willReuseAuthor
                          ? 'Puede retomar la sesión del redactor'
                          : isProposalStage && draftStage?.agentId === 'codex'
                            ? 'Sesión nueva (redactor Codex efímero)'
                            : isProposalStage
                              ? 'Sesión nueva (modelo o proveedor distinto)'
                              : 'Sesión inicial (solo lectura)'}
                </span>
              </div>
              <div className="forge-form-grid" style={{ marginTop: 6 }}>
                <div className="acp-field">
                  <label htmlFor={`egm-action-${stage.id}`}>Acción</label>
                  <select
                    id={`egm-action-${stage.id}`}
                    data-testid={`egm-stage-action-${stage.id}`}
                    value={stage.action}
                    disabled={busy || (isProposalStage && !stage.enabled)}
                    onChange={e => onUpdateStage(stage.id, { action: e.target.value as EgmStageAction })}
                  >
                    {egmActionOptions.map(opt => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="acp-field">
                  <label htmlFor={`egm-agent-${stage.id}`}>Proveedor</label>
                  <ModelPicker
                    id={`egm-agent-${stage.id}`}
                    data-testid={`egm-stage-agent-${stage.id}`}
                    value={stage.agentId}
                    disabled={busy || (isProposalStage && !stage.enabled)}
                    onChange={e => onUpdateStage(stage.id, { agentId: e.target.value as PolicyAgentId })}
                  >
                    {egmProviderOptions.map(opt => (
                      <ModelChoice key={opt.id} value={opt.id} disabled={!canDelegate(opt.id, 'egm-stage') || (opt.id === 'codex' && !codexModels.length)}>
                        {opt.label}{!canDelegate(opt.id, 'egm-stage') && ' (solo con supervisión)'}
                      </ModelChoice>
                    ))}
                  </ModelPicker>
                  {stage.enabled && !canDelegate(stage.agentId, 'egm-stage') && (
                    <p role="alert">Elige otro proveedor para esta etapa. La selección guardada requiere supervisión y no permite limitar la consulta al texto aprobado.</p>
                  )}
                </div>
                <div className="acp-field">
                  <label htmlFor={`egm-model-${stage.id}`}>Modelo de la etapa</label>
                  <ModelPicker
                    id={`egm-model-${stage.id}`}
                    data-testid={`egm-stage-model-${stage.id}`}
                    value={stage.model}
                    disabled={busy || !availableModels.length || (isProposalStage && !stage.enabled)}
                    onChange={e => onUpdateStage(stage.id, { model: e.target.value })}
                  >
                    {unlistedCodexModel && (
                      <ModelChoice value={stage.model} disabled>
                        {stage.model} (configurado, disponibilidad sin verificar)
                      </ModelChoice>
                    )}
                    {availableModels.map(m => (
                      <ModelChoice key={m.id} value={m.id}>
                        {m.name}
                      </ModelChoice>
                    ))}
                  </ModelPicker>
                </div>
              </div>
              <div className="acp-field" style={{ marginTop: 6 }}>
                <label htmlFor={`egm-instr-${stage.id}`}>Instrucciones de esta etapa</label>
                <textarea
                  id={`egm-instr-${stage.id}`}
                  data-testid={`egm-stage-instructions-${stage.id}`}
                  rows={2}
                  value={stage.instructions}
                  disabled={busy || (isProposalStage && !stage.enabled)}
                  onChange={e => onUpdateStage(stage.id, { instructions: e.target.value })}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="acp-actions" style={{ marginTop: 10 }}>
        <button
          type="button"
          className="button"
          disabled={busy || incompatible || !projectId || egmStages.length !== 3}
          data-testid="egm-grant-perms-btn"
          onClick={onGrantPermissions}
        >
          Autorizar permisos de ejecución
        </button>
        <button
          type="button"
          className="button"
          disabled={busy || !projectId || egmStages.length !== 3}
          data-testid="egm-save-config-btn"
          onClick={onSaveConfig}
        >
          Guardar configuración del proyecto
        </button>
        <button
          type="submit"
          className="button primary"
          disabled={busy || incompatible || !projectId || !egmObjective.trim() || egmStages.length !== 3}
          data-testid="egm-run-btn"
        >
          Ejecutar flujo de revisión
        </button>
      </div>

      {snapshot && projectRuns.length > 0 && (
        <div style={{ marginTop: 12 }} data-testid="egm-runs-list">
          <h3>Ejecuciones de revisión en este proyecto ({projectRuns.length})</h3>
          <ul className="org-tasks" style={{ marginTop: 6 }}>
            {projectRuns.map(run => {
              const chosenExecutor =
                implExecutorsByRun[run.id] ??
                run.stages.find(s => s.id === 'draft')?.agentId ??
                'claude-code';
              return (
                <li key={run.id} data-testid={`egm-run-${run.id}`}>
                  <strong>
                    {run.title} · estándar {run.standardId} · estado {run.status} ({run.approvalStatus})
                  </strong>
                  <span>Objetivo: {run.objective}</span>
                  {run.status === 'partial-failed' && (
                    <p className="status-banner is-error" role="alert">
                      Fallo en etapa {run.failedStageId}: {run.failureMessage}. Puedes cambiar proveedor o modelo arriba y reintentar sin perder las etapas previas.
                    </p>
                  )}
                  <ul className="org-tasks" style={{ marginTop: 4 }}>
                    {run.stages.map(st => (
                      <li key={`${run.id}-${st.id}`}>
                        <strong>
                          {st.title} · <ModelLabel id={st.effectiveModel || st.requestedModel || st.agentId}>{st.agentId}</ModelLabel>/{st.effectiveModel ?? `${st.requestedModel} (no confirmado)`} —{' '}
                          {st.status}
                        </strong>
                        <span>
                          Sesión: {st.sessionMode}
                          {st.sessionId ? ` (${st.sessionId})` : ''} · Solo lectura: {st.readOnly ? 'sí' : 'no'}
                          {st.deliverablePath ? ` · Entregable: ${st.deliverablePath}` : ''}
                        </span>
                        {st.error && <p className="acp-note">{st.error}</p>}
                        {st.checkpoint?.outputSha256 && <p>
                          El texto recibido antes de la pausa está en{' '}
                          <code>{`workflows/evidence/egm-partial-${st.checkpoint.outputSha256}.txt`}</code>{' '}
                          dentro de los datos locales de ARCONTE.
                        </p>}
                        {st.outputExcerpt && <pre style={{ whiteSpace: 'pre-wrap' }}>{st.outputExcerpt}</pre>}
                      </li>
                    ))}
                  </ul>
                  <div className="acp-actions" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                    {run.status === 'partial-failed' && (
                      <button
                        type="button"
                        className="button primary"
                        disabled={busy || incompatible}
                        data-testid={`egm-retry-${run.id}`}
                        onClick={() => onRetryRun(run)}
                      >
                        Reintentar desde etapa fallida con configuración actual
                      </button>
                    )}
                    {run.status === 'awaiting-approval' && run.approvalStatus === 'pending' && (
                      <>
                        <DecisionButton
                          type="button"
                          decision="allow"
                          disabled={busy}
                          data-testid={`egm-approve-${run.id}`}
                          onClick={() => onDecideRun(run.id, 'approved')}
                        >
                          Aprobar propuesta
                        </DecisionButton>
                        <DecisionButton
                          type="button"
                          decision="deny"
                          disabled={busy}
                          data-testid={`egm-reject-${run.id}`}
                          onClick={() => onDecideRun(run.id, 'rejected')}
                        >
                          Rechazar propuesta
                        </DecisionButton>
                      </>
                    )}
                    {run.status === 'completed' &&
                      run.approvalStatus === 'approved' &&
                      (run.implementationRunId ? (
                        <span className="acp-badge" data-testid={`egm-impl-linked-${run.id}`}>
                          Implementación vinculada: {run.implementationRunId}
                        </span>
                      ) : (
                        <>
                          <ModelPicker
                            aria-label="Ejecutor de implementación posterior"
                            data-testid={`egm-impl-executor-${run.id}`}
                            value={chosenExecutor}
                            disabled={busy}
                            onChange={e =>
                              setImplExecutorsByRun(prev => ({
                                ...prev,
                                [run.id]: e.target.value as PolicyAgentId,
                              }))
                            }
                          >
                            {egmProviderOptions.map(opt => (
                              <ModelChoice key={opt.id} value={opt.id}>
                                {opt.label}
                              </ModelChoice>
                            ))}
                          </ModelPicker>
                          <button
                            type="button"
                            className="button primary"
                            disabled={busy}
                            data-testid={`egm-launch-impl-${run.id}`}
                            onClick={() => onLaunchImplementation(run)}
                          >
                            Crear flujo de implementación con este ejecutor
                          </button>
                        </>
                      ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </form>
  );
}
