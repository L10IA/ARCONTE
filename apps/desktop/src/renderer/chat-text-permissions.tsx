import { useRef, useState } from 'react';
import type { ChatTextGrant } from '../../../../packages/contracts/src/policy-broker.ts';
import { ModelLabel } from './ui/model-identity.tsx';

const modes = {direct:'Directo', individual:'Tarea individual', mentions:'@Menciones', auto:'Automático · encargos'};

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
    <p>«Permitir siempre» guarda el permiso de texto para el alcance que elegiste. Los archivos, las referencias de memoria y las acciones requieren otra revisión.</p>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {busy ? <p role="status">Comprobando permisos…</p> : !error && grants?.length === 0 &&
      <p>No hay permisos de envío guardados en este ámbito.</p>}
    {!!grants?.length && <ul className="org-tasks">{grants.map(g => {
      const title = [g.agent === 'codex' ? 'Codex' : 'Claude Code', g.model, modes[g.mode], g.effort].filter(Boolean).join(' · ');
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
