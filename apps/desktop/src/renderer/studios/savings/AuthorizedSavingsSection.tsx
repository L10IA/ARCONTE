import { useEffect, useRef, useState } from 'react';
import type {
  AuthorizedSavingsSnapshot, SavingsSummaryReport, SavingsTechniqueId,
} from '../../../../../../packages/contracts/src/authorized-savings.ts';
import type { ArconteHubProjectInfo as Project } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import { useLiveAnnounce } from '../../ui/use-live-announce.ts';
import { ActionIcon } from '../../ui/icons.tsx';
import './savings.css';

const chat = ['prompt-deduplication', 'context-window-trim', 'verified-resume-summary'] as const;
const other = ['demonstration-replay', 'worker-offload-routing'] as const;
const options: Record<SavingsTechniqueId, [string, string]> = {
  'prompt-deduplication': ['Evitar repeticiones', 'Quita copias exactas del contexto compatible. Conserva tus instrucciones y los archivos originales.'],
  'context-window-trim': ['Compactar el contexto', 'Reduce fragmentos redundantes hasta el límite que elijas. Revisa qué detalles quedan antes de enviar.'],
  'verified-resume-summary': ['Recordar hechos del proyecto', 'Puede incluir hasta dos hechos relevantes y comprobados de Memoria de contexto. Verás el texto antes de compartirlo. Puede aumentar el consumo.'],
  'demonstration-replay': ['Reutilizar demostraciones', 'Permite repetir pasos de una demostración comprobada mediante una utilidad local compatible.'],
  'worker-offload-routing': ['Delegar trabajo auxiliar', 'Permite encargar borradores o pruebas a modelos auxiliares configurados. Su uso puede generar cargos y requiere permisos aparte.'],
};
type State = { snapshot: AuthorizedSavingsSnapshot; summary: SavingsSummaryReport };
const number = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 4 });
const fmt = (n: number) => number.format(n);
const difference = (n: number) => n === 0 ? 'Sin cambio en tokens' : fmt(Math.abs(n)) + ' tokens ' + (n > 0 ? 'menos' : 'más');

function Comparisons({ snapshot, summary }: State) {
  const verified = summary.verifiedParityCount;
  const comparisons = snapshot.comparisons.filter(item => item.projectId === summary.projectId);
  return <section className="savings-results" data-testid="savings-summary">
    <h3>Ahorro comprobado</h3>
    {verified ? <p><strong>{difference(summary.tokensSavedWithParity)}</strong> · {verified === 1
      ? '1 comparación con resultado equivalente' : fmt(verified) + ' comparaciones con resultado equivalente'}.</p>
      : <p>Aún no hay comparaciones con resultado equivalente.</p>}
    {!!summary.degradedOrFailedCount && <p>{fmt(summary.degradedOrFailedCount)} sin equivalencia. Se excluyen del ahorro comprobado.</p>}
    <p>Se comparan los tokens de entrada y salida con y sin la técnica. Para revisar una respuesta, abre «Contexto y consumo» en Chat. En Automático, el consumo del plan se muestra aparte.</p>
    {!!comparisons.length && <details>
      <summary>Ver comparaciones ({fmt(summary.totalComparisons)})</summary>
      <p>Incluidas las que no conservaron el resultado · {difference(summary.tokensSavedTotal)}.
        {' '}Variación media del consumo · {fmt(-summary.averageTokenSavingsPct)} %.</p>
      <ul>{comparisons.slice().reverse().map(c => <li key={c.comparisonId}>
        <strong>{options[c.techniqueId][0]}</strong> · {c.evaluationSuiteId} · {c.functionalParityPreserved ? 'Resultado equivalente' : 'Sin equivalencia'}<br/>
        {fmt(c.totalTokensBaseline)} → {fmt(c.totalTokensOptimized)} tokens · {difference(c.tokensSaved)}
      </li>)}</ul>
    </details>}
  </section>;
}

// Mount a fresh panel per project. No unscoped reads, even before a project is selected.
export function ProjectSavings({ project, native = false }: { project: Project; native?: boolean }) {
  const api = window.arconte.authorizedSavings;
  const announce = useLiveAnnounce();
  const id = project.id;
  const [state, setState] = useState<State>();
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [percent, setPercent] = useState('');
  const [author, setAuthor] = useState('');
  const [reason, setReason] = useState('');
  const generation = useRef(0);
  const lock = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const live = state?.snapshot.authorizations.filter(a => a.projectId === id && a.status === 'authorized') ?? [];
  const allowed = (technique: SavingsTechniqueId) => live.find(a => a.techniqueId === technique);
  const available = (technique: SavingsTechniqueId) => state?.snapshot.techniques.some(t => t.id === technique);
  const raw = percent.trim().replace(',', '.');
  const invalid = !!raw && (!/^\d+(?:\.\d+)?$/.test(raw) || !(Number(raw) / 100 > 0 && Number(raw) <= 90));

  async function refresh(techniqueId?: SavingsTechniqueId) {
    if (!api || !id || lock.current) return;
    const active = techniqueId && allowed(techniqueId);
    if (techniqueId && (!available(techniqueId) || (!active && techniqueId === 'context-window-trim' && invalid))) return;
    const seq = ++generation.current;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (techniqueId) {
        if (active) {
          await api.revokeAuthorization({ projectId: id, techniqueId, ...(reason.trim() && { reason: reason.trim() }) });
        } else {
          await api.grantAuthorization({ projectId: id, techniqueId, ...(author.trim() && { grantedBy: author.trim() }),
            ...(techniqueId === 'context-window-trim' && raw && { maxContextTrimRatio: Number(raw) / 100 }) });
        }
        if (seq !== generation.current) return;
      }
      const [snapshot, summary] = await Promise.all([api.getSnapshot(id), api.getProjectSummary(id)]);
      if (seq !== generation.current) return;
      if (summary.projectId !== id || snapshot.comparisons.some(c => c.projectId !== id) ||
          snapshot.authorizations.some(a => a.projectId !== id)) throw Error('scope');
      setState({ snapshot, summary });
      if (techniqueId) {
        const confirmed = snapshot.authorizations.some(a => a.techniqueId === techniqueId && a.status === 'authorized');
        if (confirmed === !!active) throw Error('unconfirmed');
        setNotice(options[techniqueId][0] + (confirmed ? ' · Permiso concedido.' : ' · Permiso retirado.'));
        setReason('');
        if (techniqueId === 'context-window-trim') setPercent('');
      }
    } catch {
      if (seq !== generation.current) return;
      setState(undefined);
      setError(techniqueId ? 'No pudimos confirmar el cambio. Actualiza los permisos antes de volver a decidir.'
        : 'No se pudieron consultar los permisos de este proyecto. Comprueba que siga disponible.');
    } finally {
      if (seq === generation.current) {
        lock.current = false;
        setBusy(false);
        if (techniqueId) requestAnimationFrame(() => {
          const target = feedback.current;
          if (!target) return;
          const dialog = target.closest('dialog');
          if (dialog) dialog.scrollTop = 0;
          target.focus();
        });
      }
    }
  }

  useEffect(() => {
    void refresh();
    return () => { generation.current++; lock.current = false; };
  }, [api, id]);

  function permission(key: SavingsTechniqueId) {
    const record = allowed(key);
    const [title, hint] = options[key];
    const trim = key === 'context-window-trim';
    return <div key={key} className="savings-option" data-testid={'savings-' + key}>
      <div>
        <h4>{title}</h4>
        <p>{hint}</p>
        {trim && (record ? <p>Límite autorizado · {fmt((record.maxContextTrimRatio ?? 0.25) * 100)} %. Retira el permiso para cambiarlo.</p>
          : <label className="savings-percent">Recorte máximo (%)
            <input id="savings-trim-ratio" inputMode="decimal" placeholder="25" value={percent} maxLength={9} disabled={busy}
              aria-invalid={invalid} aria-describedby="savings-limit" onChange={e => setPercent(e.target.value)}/>
            <span id="savings-limit">{invalid ? 'Escribe un valor mayor que 0 y hasta 90.' : '25 % por defecto. Máximo 90 %.'}</span>
          </label>)}
      </div>
      <div className="savings-actions">
        <span data-allowed={!!record}>{record ? 'Autorizado' : 'Sin permiso'}</span>
        <button type="button" className={'button' + (record ? ' savings-remove' : '')}
          data-testid={record ? 'savings-revoke-btn' : 'savings-grant-btn'} disabled={busy || (trim && invalid && !record)}
          aria-label={(record ? 'Retirar permiso para ' : 'Autorizar ') + title}
          onClick={() => void refresh(key)}>{record ? 'Retirar' : 'Autorizar'}</button>
      </div>
    </div>;
  }

  const count = chat.filter(allowed).length;
  return <div className="savings-panel">
    <div className="savings-project">
      <div><h3>{project.name}</h3><p>{project.root || id}</p></div>
      <button type="button" className="button" disabled={!api || busy} onClick={() => void refresh()}>
        <ActionIcon name="retry"/>Actualizar</button>
    </div>
    <p>Estas opciones se aplican automáticamente a los chats compatibles de este proyecto. Tú decides qué enviar y a quién.</p>
    {native && <p className="savings-info">Estás en un hilo del cliente. Aquí solo se pueden reducir repeticiones en adjuntos de texto compatibles. El cliente conserva su propia continuidad.</p>}
    {!api ? <p role="alert">Los controles de ahorro no están disponibles.</p> :
      <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} aria-live={error ? 'assertive' : announce ? 'polite' : 'off'}
        className={error ? 'acp-warning' : 'savings-state'}>{error || (busy ? 'Consultando permisos…' :
          notice || count + ' de 3 permisos de Chat activos')}</p>}
    {state && <>
      <div className="savings-list">
        {chat.filter(available).map(permission)}
      </div>
      <Comparisons {...state}/>
      <details><summary>Otros permisos del proyecto</summary>
        <p>Son independientes de Chat. Autorizar una técnica no cambia de proveedor ni inicia consultas.</p>
        <div className="savings-list">{other.filter(available).map(permission)}</div>
      </details>
      <details><summary>Registro de permisos</summary>
        <p>Si lo deseas, añade una nota antes de conceder o retirar un permiso.</p>
        <label>Autorizado por (opcional)<input id="savings-granted-by" maxLength={120} value={author}
          onChange={e => setAuthor(e.target.value)} disabled={busy}/></label>
        <label>Motivo de retirada (opcional)<input id="savings-revoke-reason" maxLength={240} value={reason}
          onChange={e => setReason(e.target.value)} disabled={busy}/></label>
        {!state.snapshot.authorizations.length && <p>Aún no se han registrado cambios.</p>}
        <ul>{state.snapshot.authorizations.slice().reverse().map(a => <li key={a.authorizationId}>
          <strong>{options[a.techniqueId][0]}</strong> · {a.status === 'authorized' ? 'Autorizado' : 'Retirado'} · {a.grantedBy === 'user' ? 'Usuario' : a.grantedBy}
          {a.revokeReason && ' · ' + a.revokeReason}</li>)}</ul>
      </details>
    </>}
  </div>;
}

export function AuthorizedSavingsSection({ active, projects }: { active: boolean; projects: Project[] }) {
  const [selected, setSelected] = useState('');
  const [open, setOpen] = useState(false);
  const project = projects.find(p => p.id === selected);
  return <details className="forge-panel savings-settings" data-testid="authorized-savings-section"
    onToggle={e => setOpen(e.currentTarget.open)}>
    <summary id="settings-savings">Memoria inteligente y ahorro de tokens</summary>
    <p>Elige un proyecto o abre «Memoria y ahorro» en Chat para revisar sus permisos.</p>
    <label className="acp-field">Proyecto
      <select id="savings-project" value={project?.id ?? ''} onChange={e => setSelected(e.target.value)}>
        <option value="">Selecciona un proyecto</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name} · {p.root || p.id}</option>)}
      </select>
    </label>
    {!projects.length && <p>Cuando tengas un proyecto podrás activar su memoria aquí.</p>}
    {active && open && project && <ProjectSavings key={JSON.stringify([project.id,project.root])} project={project}/>}
  </details>;
}
