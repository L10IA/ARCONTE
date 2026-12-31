import { useCallback, useEffect, useState } from 'react';
import type { AcpProject } from '../../../../../../packages/contracts/src/acp-workspace.ts';
import type { DecideForgeSuggestionInput, ForgeSuggestionsSnapshot } from '../../../../../../packages/contracts/src/forge-suggestions.ts';

type Props = {
  active: boolean;
  projects: AcpProject[];
  onPendingCountChange?: (count: number) => void;
  /** Lleva la propuesta al cuadro de FORJA. */
  onCreate?: (projectId: string, need: string) => void;
};

type ViewProps = {
  projects: AcpProject[];
  snapshot: ForgeSuggestionsSnapshot | null;
  authorized: string[];
  setAuthorized: (ids: string[]) => void;
  allowQaFailures: boolean;
  setAllowQaFailures: (value: boolean) => void;
  allowArtifactReuse: boolean;
  setAllowArtifactReuse: (value: boolean) => void;
  allowImportedSessions: boolean;
  setAllowImportedSessions: (value: boolean) => void;
  busy: boolean;
  canRetry: boolean;
  error: string;
  reload: () => void;
  evaluate: () => void;
  decide: (input: DecideForgeSuggestionInput, projectId: string, need?: string) => void;
  unsilence: (ruleId: string) => void;
};

export function ForgeSuggestionsView(props: ViewProps) {
  const { projects, snapshot, authorized, busy } = props;
  const pending = snapshot?.suggestions.filter(item => item.status === 'pending') ?? [];
  return (
    <section className="forge-suggestions" data-testid="forge-suggestions-section" aria-labelledby="forge-suggestions-title">
      <div><h2 id="forge-suggestions-title">Sugerencias para FORJA</h2>
        <p>Evalúa únicamente los proyectos y fuentes que autorices. La evaluación es de solo lectura.</p></div>
      <fieldset disabled={busy} className="forge-suggestions-scope">
        <legend>Proyectos autorizados para evaluar</legend>
        {projects.length === 0 && <p>No hay proyectos disponibles.</p>}
        {projects.map(p => <label key={p.id}><input type="checkbox" checked={authorized.includes(p.id)} onChange={event => props.setAuthorized(event.target.checked ? [...authorized, p.id] : authorized.filter(id => id !== p.id))} /> {p.name}</label>)}
      </fieldset>
      <fieldset disabled={busy} className="forge-suggestions-scope">
        <legend>Fuentes opcionales</legend>
        <label><input type="checkbox" checked={props.allowQaFailures} onChange={event => props.setAllowQaFailures(event.target.checked)} /> Fallos de QA</label>
        <label><input type="checkbox" checked={props.allowArtifactReuse} onChange={event => props.setAllowArtifactReuse(event.target.checked)} /> Reutilización de artefactos</label>
        <label><input type="checkbox" checked={props.allowImportedSessions} onChange={event => props.setAllowImportedSessions(event.target.checked)} /> Sesiones importadas</label>
      </fieldset>
      <div className="forge-suggestions-actions">
        <button type="button" className="button" disabled={busy || !projects.some(p => authorized.includes(p.id))} onClick={props.evaluate}>Evaluar proyectos autorizados</button>
        {props.canRetry && (
          <button type="button" className="button" onClick={props.reload}>Reintentar carga</button>
        )}
      </div>
      {props.error && <p className="forge-suggestions-error" role="alert">{props.error}</p>}
      {pending.length === 0 ? <p>No hay propuestas pendientes.</p> : <div className="forge-cards-grid">{pending.map(item => {
        const { proposedCapability: capability, estimatedBenefit: benefit, evidenceRefs } = item.card;
        const permissions = capability.minimalPermissions;
        return <article key={item.suggestionId} className="forge-cap-card forge-suggestion-card">
          <h3>{capability.name}</h3><p>{item.card.summary}</p>
          <p><strong>Evidencia:</strong> {item.level} · {item.occurrences} ocurrencias</p>
          <ul>{evidenceRefs.map((ref, index) => <li key={`${ref}-${index}`}>{ref}</li>)}</ul>
          <p><strong>Propuesta:</strong> {capability.strategy} · {capability.origin} · Licencia: {capability.expectedLicense}</p>
          <p><strong>Beneficio:</strong> {benefit.summary} · {benefit.stepsSaved} pasos y {benefit.tokensSaved} tokens ahorrados{benefit.determinismGain ? ' · determinismo' : ''}{benefit.reproducibilityGain ? ' · reproducibilidad' : ''}{benefit.blockingResolved ? ' · resuelve bloqueo' : ''}</p>
          <p><strong>Permisos mínimos:</strong> archivos: {permissions.files.join(', ') || 'ninguno'}; procesos: {permissions.processes.join(', ') || 'ninguno'}; red: {permissions.network.join(', ') || 'ninguno'}; cuentas: {permissions.accounts.join(', ') || 'ninguna'}. Elevación de privilegios: {String(permissions.allowPrivilegeEscalation)}; control de energía: {String(permissions.allowPowerControl)}; inyección en renderer privilegiado: {String(permissions.injectsIntoPrivilegedRenderer)}.</p>
          <div className="forge-suggestions-actions">
            <button type="button" className="button" disabled={busy} onClick={() => props.decide({ suggestionId: item.suggestionId, action: 'create-in-forge' }, item.projectId, capability.name + '. ' + item.card.summary)}>Crear en FORJA</button>
            <button type="button" className="button" disabled={busy} onClick={() => props.decide({ suggestionId: item.suggestionId, action: 'postpone', postponeHours: 24 }, item.projectId)}>Posponer</button>
            <button type="button" className="button" disabled={busy} onClick={() => props.decide({ suggestionId: item.suggestionId, action: 'dismiss-here', silenceScope: 'project' }, item.projectId)}>No sugerir esto aquí</button>
          </div>
        </article>;
      })}</div>}
      <details><summary>Reglas silenciadas ({snapshot?.silenceRules.length ?? 0})</summary>
        {snapshot?.silenceRules.map(rule => <div className="forge-silence-rule" key={rule.ruleId}>
          <span>{rule.level} · {rule.scope === 'global' ? 'Todos los proyectos' : projects.find(p => p.id === rule.projectId)?.name ?? 'Proyecto'}{rule.reason ? ` · ${rule.reason}` : ''}</span>
          <button type="button" className="button" disabled={busy} onClick={() => props.unsilence(rule.ruleId)}>Reactivar sugerencia</button>
        </div>)}
      </details>
    </section>
  );
}

export function ForgeSuggestionsSection({ active, projects, onPendingCountChange, onCreate }: Props) {
  const [snapshot, setSnapshot] = useState<ForgeSuggestionsSnapshot | null>(null);
  const [authorized, setAuthorized] = useState<string[]>([]);
  const [allowQaFailures, setAllowQaFailures] = useState(false);
  const [allowArtifactReuse, setAllowArtifactReuse] = useState(false);
  const [allowImportedSessions, setAllowImportedSessions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const api = typeof window === 'undefined' ? undefined : window.arconte?.forgeSuggestions;

  const reload = useCallback(() => {
    if (!api) return;
    setBusy(true);
    setError('');
    void api.getSnapshot()
      .then(next => {
        setSnapshot(next);
        onPendingCountChange?.(next.pendingCount);
      })
      .catch(() => setError('No se pudieron cargar las sugerencias.'))
      .finally(() => setBusy(false));
  }, [api, onPendingCountChange]);

  useEffect(() => {
    if (!active || !api) return;
    let cancelled = false;
    setError('');
    void api.getSnapshot().then(next => {
      if (!cancelled) { setSnapshot(next); onPendingCountChange?.(next.pendingCount); }
    }).catch(() => { if (!cancelled) setError('No se pudieron cargar las sugerencias.'); });
    return () => { cancelled = true; };
  }, [active, api, onPendingCountChange]);

  async function run(work: () => Promise<ForgeSuggestionsSnapshot>, after?: () => void) {
    setBusy(true); setError('');
    try {
      const next = await work();
      setSnapshot(next);
      onPendingCountChange?.(next.pendingCount);
      after?.();
    } catch { setError('No se pudo completar la operación de sugerencias.'); }
    finally { setBusy(false); }
  }

  return <ForgeSuggestionsView projects={projects} snapshot={snapshot} authorized={authorized} setAuthorized={setAuthorized}
    allowQaFailures={allowQaFailures} setAllowQaFailures={setAllowQaFailures} allowArtifactReuse={allowArtifactReuse} setAllowArtifactReuse={setAllowArtifactReuse}
    allowImportedSessions={allowImportedSessions} setAllowImportedSessions={setAllowImportedSessions}
    busy={busy || !api || !snapshot}
    canRetry={!busy && !!api && !snapshot}
    error={error}
    reload={reload}
    evaluate={() => {
      if (!api) return;
      void run(async () => {
        await api.evaluateAuthorized({
          authorizedProjectIds: authorized.filter(id => projects.some(p => p.id === id)),
          allowQaFailures,
          allowArtifactReuse,
          allowImportedSessions,
        });
        return api.getSnapshot();
      });
    }}
    decide={(input, projectId, need) => {
      if (!api) return;
      void run(
        async () => (await api.decide(input)).snapshot,
        need && onCreate ? () => onCreate(projectId, need) : undefined,
      );
    }}
    unsilence={ruleId => { if (api) void run(() => api.unsilence(ruleId)); }} />;
}
