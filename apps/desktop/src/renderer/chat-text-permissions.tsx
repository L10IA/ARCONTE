import { useEffect, useRef, useState } from 'react';
import type { LiveRemembered } from '../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import type { ChatTextGrant } from '../../../../packages/contracts/src/policy-broker.ts';
import { ModelLabel } from './ui/model-identity.tsx';

const modes = {direct:'Directo', individual:'Tarea individual', mentions:'@Menciones', auto:'Automático · encargos'};

const kinds = { agent: 'Trabaja sin volver a preguntarte', check: 'Orden que comprueba cada unión', action: 'Permiso para usar' };

/** Lo permitido «siempre en este proyecto» a los agentes que trabajan en la carpeta. */
export function RememberedPermissions({ projectId }: { projectId: string }) {
  const [list, setList] = useState<LiveRemembered[]>();
  const [error, setError] = useState('');
  const load = (work?: Promise<void>) => Promise.resolve(work).then(() => window.arconte.liveChat.remembered(projectId))
    .then(next => { setList(next); setError(''); }, cause => setError(stripIpcErrorPrefix(cause, 'No se pudieron leer los permisos.')));
  useEffect(() => { void load(); }, [projectId]);
  return <section className="savings-panel" data-testid="live-permissions" aria-labelledby="live-permissions-title">
    <h3 id="live-permissions-title">Permitido siempre en este proyecto</h3>
    {error && <p role="alert">{error}</p>}
    {list?.length === 0 && <p>Todavía no hay nada. Puedes guardarlo al aprobar una conversación o un permiso.</p>}
    {!!list?.length && <ul className="org-tasks">{list.map(({ id, kind, label, at }) => <li key={id}>
      <strong>{label}</strong><span>{kinds[kind]} · {new Date(at).toLocaleString('es-MX')}</span>
      <button className="button" type="button" aria-label={`Retirar «${label}»`} onClick={() => void load(window.arconte.liveChat.forget(id))}>Retirar</button>
    </li>)}</ul>}
  </section>;
}

export function ChatTextPermissions({projectId, onChange}: {
  projectId?: string | null;
  onChange?: () => void;
}) {
  const [grants, setGrants] = useState<ChatTextGrant[]>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const heading = useRef<HTMLElement>(null);
  const current = useRef(0);
  async function refresh(id?: string) {
    const seq = ++current.current;
    setNotice('');
    setError('');
    setBusy(true);
    try {
      const policy = window.arconte.policy;
      const next = await (id ? policy.revokePermission({grantId: id}) : policy.getSnapshot());
      if (seq !== current.current) return;
      setGrants((next.chatGrants ?? []).filter(row => projectId === undefined || row.projectId === projectId));
      if (id) {
        setNotice('Permiso retirado. El siguiente envío volverá a pedir confirmación.');
        heading.current?.focus();
        onChange?.();
      }
    } catch {
      if (seq === current.current) setError('No se pudo confirmar el estado de los permisos. Vuelve a comprobarlo.');
    } finally {
      if (seq === current.current) setBusy(false);
    }
  }
  return <details className="acp-entry" data-testid="chat-text-consents"
    onToggle={event => { if (event.currentTarget.open) void refresh(); }}>
    <summary ref={heading}>Envíos sin confirmación</summary>
    <p>«Permitir siempre» evita la confirmación de lo que envíes a ese agente, con esa cuenta, con cualquier modelo. Cambiar archivos se aprueba aparte.</p>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {busy ? <p role="status">Comprobando permisos…</p> : !error && grants?.length === 0 &&
      <p>No hay permisos de envío guardados en este ámbito.</p>}
    {!!grants?.length && <ul className="org-tasks">{grants.map(g => {
      const title = [g.agent === 'codex' ? 'Codex' : 'Claude Code', g.model, g.mode && modes[g.mode], g.effort].filter(Boolean).join(' · ');
      return <li key={g.id}>
        <strong><ModelLabel id={g.model || g.agent}>{title}</ModelLabel></strong>
        <span>{g.projectId ?? 'Sin proyecto'} · cuenta {g.accountHint} · {new Date(g.grantedAt).toLocaleString('es-MX')}</span>
        <button className="button" type="button" disabled={busy}
          aria-label={`Retirar permiso de envío para ${title}, cuenta ${g.accountHint}`}
          onClick={() => void refresh(g.id)}>Retirar permiso de envío</button>
      </li>;
    })}</ul>}
    {error && <button className="button" type="button" disabled={busy} onClick={() => void refresh()}>Actualizar permisos</button>}
  </details>;
}
