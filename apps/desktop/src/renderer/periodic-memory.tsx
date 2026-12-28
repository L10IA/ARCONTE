import { ModelChoice, ModelLabel, ModelPicker } from './ui/model-identity.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ContextMemoryPeriodicStatus, ContextMemoryProvider } from '../../../../packages/contracts/src/context-memory.ts';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

const clients: Record<ContextMemoryProvider, string> = {
  codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity', gemini: 'Gemini', opencode: 'OpenCode',
};

export function PeriodicMemoryControls({ active, busy, refresh, revision }: {
  active: boolean; busy: boolean; refresh: () => Promise<void>; revision?: number;
}) {
  const api = window.arconte.contextMemory;
  const announce = useLiveAnnounce();
  const [client, setClient] = useState<ContextMemoryProvider>('codex');
  const [status, setStatus] = useState<ContextMemoryPeriodicStatus>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [available, setAvailable] = useState<number | null>(null);
  const version = useRef(0);
  const choose = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  // El botón vuelve a estar habilitado cuando React pinta el final de la operación.
  useLayoutEffect(() => {
    if (pending || !restoreFocus.current) return;
    restoreFocus.current = false;
    (choose.current?.getClientRects().length ? choose.current : toggle.current)?.focus();
  }, [pending]);
  const count = status?.files.length ?? 0;

  useEffect(() => {
    if (!active || pending || !api.periodicStatus) return;
    const ticket = ++version.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      let again = 0;
      try {
        const current = await api.periodicStatus!();
        if (version.current !== ticket) return;
        setStatus(current);
        setError('');
        // Leave citations, focus and evidence verification alone until the reader chooses to refresh.
        if (current.revision !== null) setAvailable(current.revision);
        if (current.files.length) again = !current.lastChecked || current.updating ? 800 : 5000;
      } catch {
        if (version.current !== ticket) return;
        setError('No se pudo consultar la actualización periódica. Volveremos a comprobarlo.');
        again = 5000;
      }
      if (again && version.current === ticket) timer = setTimeout(poll, again);
    }
    void poll();
    return () => { version.current++; clearTimeout(timer); };
  }, [active, api, pending]);

  if (!api.periodicStatus || !api.addPeriodicFiles || !api.stopPeriodic) return null;
  async function change(stop: boolean) {
    if (pending) return;
    version.current++;
    setPending(true); setError(''); setNotice('');
    try {
      const next = stop ? await api.stopPeriodic!() : await api.addPeriodicFiles!(client);
      if (next) {
        setStatus(next);
        if (stop) setNotice('Actualización detenida. Se conserva el historial ya importado.');
      } else setNotice('Selección cancelada. No se cambió la configuración.');
    } catch {
      setNotice(stop ? 'No se pudo detener la actualización. Vuelve a intentarlo.'
        : 'No se añadieron archivos. Comprueba el cliente, el formato y los permisos de lectura.');
    } finally {
      restoreFocus.current = true;
      setPending(false);
    }
  }

  return <div className="acp-note" data-testid="periodic-memory">
    <details>
      <summary ref={toggle} data-testid="periodic-summary">
        Actualización periódica · {status ? count ? 'Activada' : 'Desactivada' : 'Consultando…'}
      </summary>
      <p>Elige archivos de historial de este equipo. ARCONTE los lee ahora y cada minuto, incluso minimizado.
        Al salir de la aplicación termina el permiso. Al volver tendrás que elegir los archivos de nuevo.</p>
      <div className="extension-import-actions">
        <label>Cliente del historial{' '}
          <ModelPicker data-testid="periodic-client" value={client} disabled={pending}
            onChange={e => setClient(e.target.value as ContextMemoryProvider)}>
            {Object.entries(clients).map(([id, name]) => <ModelChoice key={id} value={id}>{name}</ModelChoice>)}
          </ModelPicker>
        </label>
        <button type="button" className="button" ref={choose} data-testid="periodic-choose"
          disabled={!status || pending || busy} onClick={() => void change(false)}>
          {count ? 'Añadir archivos' : 'Elegir archivos y activar'}
        </button>
      </div>
      {client === 'opencode' && <p>Una base de OpenCode puede contener conversaciones de varios proyectos. Se actualiza la base entera.</p>}
      {!!count && <ul>{status!.files.map((file, index) =>
        <li key={index} style={{overflowWrap:'anywhere'}}><ModelLabel id={file.provider}>{clients[file.provider]}</ModelLabel> · {file.name}</li>)}</ul>}
    </details>
    {!!count && <button type="button" className="button" data-testid="periodic-stop"
      disabled={pending} onClick={() => void change(true)}>Detener actualización</button>}
    {available !== null && available > (revision ?? -1) && <button type="button" className="button"
      disabled={busy || pending} data-testid="periodic-refresh" onClick={() => void refresh()}>
      Ver historial actualizado
    </button>}
    <div role="status" aria-live={announce ? 'polite' : 'off'} aria-atomic="true">
      {count > 0 && status && <span data-testid="periodic-state">
        {count === 1 ? '1 archivo' : count + ' archivos'} · {status.updating || !status.lastChecked ? 'Actualizando…'
          : status.incomplete ? 'Actualización incompleta. Revisa el acceso y el formato. Se volverá a intentar.'
          : 'Última revisión a las ' + new Date(status.lastChecked).toLocaleTimeString('es-MX') +
            ' · ' + status.lastImported + (status.lastImported === 1 ? ' mensaje nuevo' : ' mensajes nuevos')}
      </span>}
      {notice && <p>{notice}</p>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
