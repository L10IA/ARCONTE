import { ModelChoice, ModelLabel, ModelPicker } from '../../ui/model-identity.tsx';
import type { FormEvent } from 'react';
import type { PolicyAgentId } from '../../../../../../packages/contracts/src/policy-broker.ts';
import type {
  ParallelComparisonResult,
  WorkflowStudioSnapshot,
} from '../../../../../../packages/contracts/src/workflow-studio.ts';
import { StructuredDiffView } from '../shared/StructuredDiffView.tsx';

export interface ParallelCompareSectionProps {
  projectId: string;
  busy: boolean;
  agents: readonly PolicyAgentId[];
  snapshot: WorkflowStudioSnapshot | null;
  leftAgent: PolicyAgentId;
  setLeftAgent: (agent: PolicyAgentId) => void;
  rightAgent: PolicyAgentId;
  setRightAgent: (agent: PolicyAgentId) => void;
  compareTargetsCsv: string;
  setCompareTargetsCsv: (value: string) => void;
  leftPrompt: string;
  setLeftPrompt: (value: string) => void;
  rightPrompt: string;
  setRightPrompt: (value: string) => void;
  describeComparison: (cmp: ParallelComparisonResult) => string;
  onParallelCompare: (event: FormEvent) => void;
  onChooseBranch: (comparisonId: string, chosenSlot: 'A' | 'B') => void;
}

export function ParallelCompareSection({
  projectId,
  busy,
  agents,
  snapshot,
  leftAgent,
  setLeftAgent,
  rightAgent,
  setRightAgent,
  compareTargetsCsv,
  setCompareTargetsCsv,
  leftPrompt,
  setLeftPrompt,
  rightPrompt,
  setRightPrompt,
  describeComparison,
  onParallelCompare,
  onChooseBranch,
}: ParallelCompareSectionProps) {
  return (
    <form onSubmit={onParallelCompare} className="acp-entry">
      <h3>Comparación paralela de dos propuestas</h3>
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="wfstudio-left-agent">Rama A (agente)</label>
          <ModelPicker
            id="wfstudio-left-agent"
            value={leftAgent}
            disabled={busy}
            onChange={e => setLeftAgent(e.target.value as PolicyAgentId)}
          >
            {agents.map(a => <ModelChoice key={a} value={a}>{a}</ModelChoice>)}
          </ModelPicker>
        </div>
        <div className="acp-field">
          <label htmlFor="wfstudio-right-agent">Rama B (agente)</label>
          <ModelPicker
            id="wfstudio-right-agent"
            value={rightAgent}
            disabled={busy}
            onChange={e => setRightAgent(e.target.value as PolicyAgentId)}
          >
            {agents.map(a => <ModelChoice key={a} value={a}>{a}</ModelChoice>)}
          </ModelPicker>
        </div>
        <div className="acp-field">
          <label htmlFor="wfstudio-cmp-targets">Archivos objetivo (opcional, separados por coma)</label>
          <input
            id="wfstudio-cmp-targets"
            value={compareTargetsCsv}
            disabled={busy}
            onChange={e => setCompareTargetsCsv(e.target.value)}
            placeholder="src/core.ts"
          />
        </div>
      </div>
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="wfstudio-left-prompt">Instrucción Rama A</label>
          <textarea
            id="wfstudio-left-prompt"
            rows={2}
            value={leftPrompt}
            disabled={busy}
            onChange={e => setLeftPrompt(e.target.value)}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="wfstudio-right-prompt">Instrucción Rama B</label>
          <textarea
            id="wfstudio-right-prompt"
            rows={2}
            value={rightPrompt}
            disabled={busy}
            onChange={e => setRightPrompt(e.target.value)}
          />
        </div>
      </div>
      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="submit"
          className="button primary"
          disabled={busy || !projectId || !leftPrompt.trim() || !rightPrompt.trim()}
          data-testid="wfstudio-compare-btn"
        >
          Ejecutar comparación en paralelo
        </button>
      </div>

      {snapshot && snapshot.comparisons.length > 0 && (
        <div style={{ marginTop: 10 }} data-testid="wfstudio-comparisons-list">
          {snapshot.comparisons.slice(0, 3).map(cmp => (
            <div key={cmp.id} className="acp-entry">
              <div className="acp-entry-heading">
                <strong>
                  <ModelLabel id={cmp.left.agentId}>{cmp.left.agentId}</ModelLabel> (A) frente a <ModelLabel id={cmp.right.agentId}>{cmp.right.agentId}</ModelLabel> (B)
                </strong>
                <span className="acp-badge">
                  {cmp.chosenSlot ? `Ganadora: Rama ${cmp.chosenSlot}` : 'Pendiente de elección'}
                </span>
              </div>
              <p className="acp-note">{describeComparison(cmp)}</p>
              <p className="acp-note">
                {[cmp.left, cmp.right].map((branch, index) => (
                  <span key={branch.slot}>
                    {index > 0 && ' · '}{branch.slot}:{' '}
                    {(cmp.executorKind === 'external' || branch.status === 'failed' || branch.status === 'cancelled') &&
                      `${branch.status} · `}
                    SHA-256 {branch.outputSha256.slice(0, 10)}
                  </span>
                ))}
              </p>
              <StructuredDiffView diff={cmp.responseDiff} />
              <div className="acp-actions" style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`wfstudio-choose-a-${cmp.id}`}
                  onClick={() => onChooseBranch(cmp.id, 'A')}
                >
                  Elegir rama A
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`wfstudio-choose-b-${cmp.id}`}
                  onClick={() => onChooseBranch(cmp.id, 'B')}
                >
                  Elegir rama B
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </form>
  );
}
