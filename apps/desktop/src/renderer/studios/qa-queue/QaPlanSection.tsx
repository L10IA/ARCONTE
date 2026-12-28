import { ModelChoice, ModelLabel, ModelPicker } from '../../ui/model-identity.tsx';
import type { FormEvent } from 'react';
import type { PolicyAgentId } from '../../../../../../packages/contracts/src/policy-broker.ts';
import {
  qaOutcomes,
  type DeliverableCoherenceReport,
  type DisagreementVerdict,
  type QaFactorySnapshot,
  type QaOutcome,
  type QaPlan,
} from '../../../../../../packages/contracts/src/qa.ts';

const OUTCOME_LABELS: Record<QaOutcome, string> = {
  passed: 'Aprobado (único válido)',
  failed: 'Fallido',
  blocked: 'Bloqueado (no aprueba)',
  skipped: 'Omitido (no aprueba)',
  flaky: 'Inestable (no aprueba)',
  inconclusive: 'No concluyente (no aprueba)',
};

const VERDICT_LABELS: Record<DisagreementVerdict, string> = {
  A: 'Gana postura A (con evidencia)',
  B: 'Gana postura B (con evidencia)',
  'both-refuted': 'Ambas refutadas por la evidencia',
  inconclusive: 'Evidencia no concluyente',
};

/** Una fila del constructor de coherencia; vacíos = no se exige. */
export interface CoherenceRow { relativePath: string; expectedVersion: string; expectedSha256: string }

const SEVERITY_LABELS: Record<string, string> = { high: 'gravedad alta', medium: 'gravedad media' };

export interface QaPlanSectionProps {
  projectPrefix: (id: string) => string;
  projectId: string;
  busy: boolean;
  agents: readonly PolicyAgentId[];
  resolutionEvidence: QaFactorySnapshot['evidence'];
  plans: QaPlan[];
  selectedPlan: QaPlan | undefined;
  objective: string;
  setObjective: (value: string) => void;
  criterionTitle: string;
  setCriterionTitle: (value: string) => void;
  criterionMethod: string;
  setCriterionMethod: (value: string) => void;
  criterionCommand: string;
  setCriterionCommand: (value: string) => void;
  onCreatePlan: (event: FormEvent) => void;
  setEvPlanId: (value: string) => void;
  evCriterionId: string;
  setEvCriterionId: (value: string) => void;
  evRunId: string;
  setEvRunId: (value: string) => void;
  evSnapshot: string;
  setEvSnapshot: (value: string) => void;
  evOutcome: QaOutcome | '';
  setEvOutcome: (value: QaOutcome | '') => void;
  evCommand: string;
  setEvCommand: (value: string) => void;
  evExcerpt: string;
  setEvExcerpt: (value: string) => void;
  evidenceReady: boolean;
  onRecordEvidence: (event: FormEvent) => void;
  cohRows: CoherenceRow[];
  setCohRows: (rows: CoherenceRow[]) => void;
  coherenceReports: DeliverableCoherenceReport[];
  onCheckCoherence: (event: FormEvent) => void;
  disTopic: string;
  setDisTopic: (value: string) => void;
  disAgentA: PolicyAgentId;
  setDisAgentA: (value: PolicyAgentId) => void;
  disClaimA: string;
  setDisClaimA: (value: string) => void;
  disAgentB: PolicyAgentId;
  setDisAgentB: (value: PolicyAgentId) => void;
  disClaimB: string;
  setDisClaimB: (value: string) => void;
  disRule: string;
  setDisRule: (value: string) => void;
  onOpenDisagreement: (event: FormEvent) => void;
  resolveEvidenceId: string;
  setResolveEvidenceId: (value: string) => void;
  resolveWinner: DisagreementVerdict;
  setResolveWinner: (value: DisagreementVerdict) => void;
  resolveSummary: string;
  setResolveSummary: (value: string) => void;
  disagreements: QaFactorySnapshot['disagreements'];
  onResolveDisagreement: (disagreementId: string) => void;
}

export function QaPlanSection({
  projectPrefix,
  projectId,
  busy,
  agents,
  resolutionEvidence,
  plans,
  selectedPlan,
  objective,
  setObjective,
  criterionTitle,
  setCriterionTitle,
  criterionMethod,
  setCriterionMethod,
  criterionCommand,
  setCriterionCommand,
  onCreatePlan,
  setEvPlanId,
  evCriterionId,
  setEvCriterionId,
  evRunId,
  setEvRunId,
  evSnapshot,
  setEvSnapshot,
  evOutcome,
  setEvOutcome,
  evCommand,
  setEvCommand,
  evExcerpt,
  setEvExcerpt,
  evidenceReady,
  onRecordEvidence,
  cohRows,
  setCohRows,
  coherenceReports,
  onCheckCoherence,
  disTopic,
  setDisTopic,
  disAgentA,
  setDisAgentA,
  disClaimA,
  setDisClaimA,
  disAgentB,
  setDisAgentB,
  disClaimB,
  setDisClaimB,
  disRule,
  setDisRule,
  onOpenDisagreement,
  resolveEvidenceId,
  setResolveEvidenceId,
  resolveWinner,
  setResolveWinner,
  resolveSummary,
  setResolveSummary,
  disagreements,
  onResolveDisagreement,
}: QaPlanSectionProps) {
  const evidenceHint = !selectedPlan ? 'Crea un plan para vincular los resultados con sus criterios.'
    : !evRunId.trim() ? 'Identifica esta ejecución con un nombre único, por ejemplo, prueba-01.'
    : !evSnapshot.trim() ? 'Indica la versión o revisión exacta que probaste.'
    : !evOutcome ? 'Elige el resultado observado. Solo una prueba aprobada satisface el criterio.'
    : !evCommand.trim() ? 'Anota el comando que usaste o explica por qué omitiste la ejecución.'
    : !evExcerpt.trim() ? 'Incluye el fragmento de salida que respalda el resultado. Retira claves y datos personales.'
    : 'Revisa el criterio y la versión antes de guardar el resultado.';
  return (
    <>
      <form onSubmit={onCreatePlan} className="acp-entry">
        <h3 id="qa-plan-heading" tabIndex={-1}>1. Plan de verificación con criterios</h3>
        <p className="acp-note qa-advice">Define qué debe funcionar y cómo lo comprobarás. Adapta los ejemplos a tu proyecto. Crear el plan no ejecuta el comando.</p>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="qa-objective">Objetivo del plan</label>
            <input
              id="qa-objective"
              value={objective}
              required
              disabled={busy}
              onChange={e => setObjective(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-criterion-title">Criterio inicial</label>
            <input
              id="qa-criterion-title"
              value={criterionTitle}
              required
              disabled={busy}
              onChange={e => setCriterionTitle(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-criterion-method">Método de verificación</label>
            <input
              id="qa-criterion-method"
              value={criterionMethod}
              required
              disabled={busy}
              onChange={e => setCriterionMethod(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-criterion-command">Comando requerido (opcional)</label>
            <input
              id="qa-criterion-command"
              value={criterionCommand}
              disabled={busy}
              onChange={e => setCriterionCommand(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !projectId}
            data-testid="qa-create-plan-btn"
          >
            Crear plan de verificación
          </button>
        </div>
      </form>

      <form onSubmit={onRecordEvidence} className="acp-entry">
        <h3 id="qa-evidence-heading" tabIndex={-1}>2. Registrar evidencia de verificación</h3>
        <p className="acp-note qa-advice">Vincula una prueba real con el criterio que evaluaste. Registra también los fallos para conservar el historial.</p>
        {selectedPlan?.projectId && selectedPlan.projectId !== projectId && (
          <p className="acp-note qa-advice">Este plan pertenece a otro proyecto. El resultado se guardará en el proyecto del plan.</p>
        )}
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="qa-ev-plan">Plan de verificación</label>
            <select
              id="qa-ev-plan"
              data-testid="qa-ev-plan-select"
              value={selectedPlan?.id ?? ''}
              disabled={busy || !plans.length}
              onChange={e => {
                const nextId = e.target.value;
                setEvPlanId(nextId);
                const plan = plans.find(p => p.id === nextId);
                setEvCriterionId(plan?.criteria[0]?.id ?? '');
              }}
            >
              {!plans.length ? (
                <option value="">Crea primero un plan de verificación</option>
              ) : (
                plans.map(plan => (
                  <option key={plan.id} value={plan.id}>
                    {projectPrefix(plan.projectId)}{plan.objective} ({plan.satisfiedCount}/{plan.totalCount})
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-ev-criterion">Criterio</label>
            <select
              id="qa-ev-criterion"
              data-testid="qa-ev-criterion-select"
              value={evCriterionId || selectedPlan?.criteria[0]?.id || ''}
              disabled={busy || !selectedPlan?.criteria.length}
              onChange={e => setEvCriterionId(e.target.value)}
            >
              {!selectedPlan?.criteria.length ? (
                <option value="">Sin criterios</option>
              ) : (
                selectedPlan.criteria.map(crit => (
                  <option key={crit.id} value={crit.id}>
                    {crit.title} ({crit.satisfied ? 'Satisfecho' : crit.latestOutcome ?? 'pendiente'})
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-ev-run-id">Identificador de corrida</label>
            <input
              id="qa-ev-run-id"
              value={evRunId}
              required
              disabled={busy}
              onChange={e => setEvRunId(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-ev-snapshot">Instantánea o revisión</label>
            <input
              id="qa-ev-snapshot"
              value={evSnapshot}
              required
              disabled={busy}
              onChange={e => setEvSnapshot(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-ev-outcome">Resultado observado</label>
            <select
              id="qa-ev-outcome"
              data-testid="qa-ev-outcome"
              value={evOutcome}
              required
              disabled={busy}
              onChange={e => setEvOutcome(e.target.value as typeof evOutcome)}
            >
              <option value="">Selecciona el resultado observado</option>
              {qaOutcomes.map(outcome => (
                <option key={outcome} value={outcome}>
                  {OUTCOME_LABELS[outcome]}
                </option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-ev-command">Comando ejecutado</label>
            <input
              id="qa-ev-command"
              value={evCommand}
              required
              disabled={busy}
              onChange={e => setEvCommand(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-ev-excerpt">Extracto de salida</label>
            <input
              id="qa-ev-excerpt"
              value={evExcerpt}
              required
              disabled={busy}
              onChange={e => setEvExcerpt(e.target.value)}
            />
          </div>
        </div>
        <p className="acp-note qa-advice" id="qa-evidence-hint">{evidenceHint}</p>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !selectedPlan || !evCriterionId || !evidenceReady}
            aria-describedby="qa-evidence-hint"
            data-testid="qa-record-evidence-btn"
          >
            Registrar evidencia
          </button>
        </div>

        <div className="forge-audit-list" data-testid="qa-plans-list" style={{ marginTop: 10 }}>
          {plans.map(plan => (
            <div key={plan.id} className="forge-audit-item">
              <div>
                <strong>{projectPrefix(plan.projectId)}{plan.objective}</strong>{' '}
                <span className="acp-badge">
                  {plan.overallStatus} · {plan.satisfiedCount}/{plan.totalCount}
                </span>
              </div>
              {plan.criteria.map(crit => (
                <div key={crit.id} className="acp-note">
                  {crit.title}: {crit.satisfied ? 'Satisfecho' : 'No satisfecho'} · último:{' '}
                  {crit.latestOutcome ?? 'sin evidencia'} ({crit.latestRunId ?? 'Sin corrida'}) ·{' '}
                  {crit.evidenceCount} registros
                </div>
              ))}
            </div>
          ))}
        </div>
      </form>

      <form onSubmit={onCheckCoherence} className="acp-entry">
        <h3 id="qa-files-heading" tabIndex={-1}>3. Coherencia entre entregables</h3>
        <p className="acp-note qa-advice">Sustituye las rutas de ejemplo por archivos del proyecto. Puedes comprobar enlaces, versiones o la huella SHA-256 sin modificar los archivos.</p>
        <fieldset className="acp-field" style={{ marginTop: 8 }} data-testid="qa-coh-rows">
          <legend>Archivos esperados</legend>
          {cohRows.map((row, index) => {
            const update = (patchRow: Partial<CoherenceRow>) =>
              setCohRows(cohRows.map((r, i) => (i === index ? { ...r, ...patchRow } : r)));
            return (
              <div key={index} className="forge-form-grid" role="group" aria-label={`Archivo esperado ${index + 1}`}>
                <div className="acp-field">
                  <label htmlFor={`qa-coh-path-${index}`}>Ruta relativa</label>
                  <input id={`qa-coh-path-${index}`} value={row.relativePath} disabled={busy} placeholder="docs/indice.md"
                    onChange={e => update({ relativePath: e.target.value })} />
                </div>
                <div className="acp-field">
                  <label htmlFor={`qa-coh-version-${index}`}>Versión esperada (opcional)</label>
                  <input id={`qa-coh-version-${index}`} value={row.expectedVersion} disabled={busy}
                    onChange={e => update({ expectedVersion: e.target.value })} />
                </div>
                <div className="acp-field">
                  <label htmlFor={`qa-coh-sha-${index}`}>Huella SHA-256 esperada (opcional)</label>
                  <input id={`qa-coh-sha-${index}`} value={row.expectedSha256} disabled={busy}
                    onChange={e => update({ expectedSha256: e.target.value })} />
                </div>
                <div className="acp-actions">
                  <button type="button" className="button" disabled={busy || cohRows.length <= 1}
                    aria-label={`Quitar el archivo esperado ${index + 1}`}
                    onClick={() => setCohRows(cohRows.filter((_, i) => i !== index))}>
                    Quitar
                  </button>
                </div>
              </div>
            );
          })}
          <div className="acp-actions">
            <button type="button" className="button" disabled={busy || cohRows.length >= 32} data-testid="qa-coh-add-row"
              onClick={() => setCohRows([...cohRows, { relativePath: '', expectedVersion: '', expectedSha256: '' }])}>
              Añadir archivo
            </button>
          </div>
        </fieldset>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button"
            disabled={busy || !projectId}
            data-testid="qa-check-coherence-btn"
          >
            Comprobar coherencia
          </button>
        </div>
        <div className="forge-audit-list" data-testid="qa-coherence-list" style={{ marginTop: 10 }}>
          {coherenceReports.map(report => (
            <div key={report.id} className="forge-audit-item">
              <div>
                <strong>{projectPrefix(report.projectId)}{report.coherent ? 'Coherente' : 'Inconsistente'}</strong> · Archivos comprobados:{' '}
                {report.checkedFiles} · Hallazgos: {report.issues.length}
              </div>
              {report.issues.map((issue, idx) => (
                <div key={`${issue.relativePath}-${idx}`} className="acp-note">
                  [{SEVERITY_LABELS[issue.severity] ?? issue.severity}] {issue.kind} en {issue.relativePath}: {issue.detail}
                </div>
              ))}
            </div>
          ))}
        </div>
      </form>

      <section className="acp-entry" aria-labelledby="qa-dis-heading">
        <h3 id="qa-dis-heading" tabIndex={-1}>4. Desacuerdos entre agentes resueltos con evidencia</h3>
        <p className="acp-note qa-advice">Describe ambas posturas y acuerda una prueba para decidir. Al resolver, selecciona la ejecución que respalda el veredicto.</p>
        <form onSubmit={onOpenDisagreement}>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="qa-dis-topic">Tema del desacuerdo</label>
            <input
              id="qa-dis-topic"
              value={disTopic}
              required
              disabled={busy}
              onChange={e => setDisTopic(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-dis-agent-a">Agente A</label>
            <ModelPicker
              id="qa-dis-agent-a"
              value={disAgentA}
              disabled={busy}
              onChange={e => setDisAgentA(e.target.value as PolicyAgentId)}
            >
              {agents.map(a => (
                <ModelChoice key={a} value={a}>{a}</ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-dis-claim-a">Afirmación A</label>
            <input
              id="qa-dis-claim-a"
              value={disClaimA}
              required
              disabled={busy}
              onChange={e => setDisClaimA(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-dis-agent-b">Agente B</label>
            <ModelPicker
              id="qa-dis-agent-b"
              value={disAgentB}
              disabled={busy}
              onChange={e => setDisAgentB(e.target.value as PolicyAgentId)}
            >
              {agents.map(a => (
                <ModelChoice key={a} value={a}>{a}</ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-dis-claim-b">Afirmación B</label>
            <input
              id="qa-dis-claim-b"
              value={disClaimB}
              required
              disabled={busy}
              onChange={e => setDisClaimB(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="qa-dis-rule">Regla objetiva de verificación</label>
            <input
              id="qa-dis-rule"
              value={disRule}
              required
              disabled={busy}
              onChange={e => setDisRule(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button"
            disabled={busy || !projectId}
            data-testid="qa-open-disagreement-btn"
          >
            Abrir desacuerdo
          </button>
        </div>
        </form>

        <p className="acp-note qa-advice" id="qa-resolution-help">
          Elige una evidencia de este proyecto y explica cómo respalda el veredicto.
          {disagreements.some(d => d.status === 'open' && d.projectId !== projectId) && <> Para resolver un desacuerdo de otro proyecto, selecciónalo arriba.</>}
        </p>
        <div className="forge-form-grid" style={{ marginTop: 10 }} role="group" aria-label="Resolver un desacuerdo con evidencia">
          <div className="acp-field">
            <label htmlFor="qa-resolve-run-id">Corrida de evidencia para resolver</label>
            <select
              id="qa-resolve-run-id"
              value={resolveEvidenceId}
              disabled={busy || !resolutionEvidence.length}
              aria-describedby="qa-resolution-help"
              onChange={e => setResolveEvidenceId(e.target.value)}
            >
              <option value="">{resolutionEvidence.length ? 'Elige el registro de evidencia' : 'Sin evidencias registradas'}</option>
              {resolutionEvidence.map(ev => (
                <option key={ev.id} value={ev.id}>
                  {projectPrefix(projectId)}{ev.runId} · {ev.snapshot} · {OUTCOME_LABELS[ev.outcome]} · {ev.criterionId} · {ev.id}
                </option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-resolve-winner">Veredicto respaldado por evidencia</label>
            <select
              id="qa-resolve-winner"
              value={resolveWinner}
              disabled={busy || !resolveEvidenceId}
              onChange={e => setResolveWinner(e.target.value as DisagreementVerdict)}
            >
              {(Object.keys(VERDICT_LABELS) as DisagreementVerdict[]).map(v => (
                <option key={v} value={v}>{VERDICT_LABELS[v]}</option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="qa-resolve-summary">Resumen de resolución</label>
            <input
              id="qa-resolve-summary"
              value={resolveSummary}
              maxLength={1000}
              disabled={busy || !resolveEvidenceId}
              onChange={e => setResolveSummary(e.target.value)}
            />
          </div>
        </div>

        <div className="forge-audit-list" data-testid="qa-disagreements-list" style={{ marginTop: 10 }}>
          {disagreements.map(d => (
            <div key={d.id} className="forge-audit-item">
              <div>
                <strong>{projectPrefix(d.projectId)}{d.topic}</strong> · <span className="acp-badge">{d.status}</span>
                {d.verifiedWinner && <span> · Veredicto: {d.verifiedWinner} (corrida {d.evidenceRunId})</span>}
                {d.evidenceId && <span> · <bdi>{d.evidenceId}</bdi></span>}
              </div>
              <div className="acp-note">
                A (<ModelLabel id={d.claimA.agentId}>{d.claimA.agentId}</ModelLabel>): {d.claimA.statement} | B (<ModelLabel id={d.claimB.agentId}>{d.claimB.agentId}</ModelLabel>): {d.claimB.statement}
              </div>
              {d.resolutionSummary && <div className="acp-note">{d.resolutionSummary}</div>}
              {d.status === 'open' && (
                <div className="acp-actions" style={{ marginTop: 4 }}>
                  <button
                    type="button"
                    className="button primary"
                    aria-describedby="qa-resolution-help"
                    disabled={busy || d.projectId !== projectId || !resolveEvidenceId || !resolveSummary.trim()}
                    data-testid={`qa-resolve-disagreement-${d.id}`}
                    onClick={() => onResolveDisagreement(d.id)}
                  >
                    Resolver con evidencia
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
