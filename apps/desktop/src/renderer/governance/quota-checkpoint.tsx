import { ModelLabel } from '../ui/model-identity.tsx';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  quotaProviders, type QuotaCheckpointApi, type QuotaCheckpointSnapshot, type QuotaCoverage, type QuotaProvider,
} from '../../../../../packages/contracts/src/quota-checkpoint.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { errorText } from './panel-feedback.ts';

const labels: Record<QuotaProvider, string> = {
  codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity', other: 'Otra cuenta o proveedor',
};
const percent = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2, roundingMode: 'ceil' });
type Operation = (api: QuotaCheckpointApi) => Promise<QuotaCheckpointSnapshot>;

interface QuotaView {
  snapshot: QuotaCheckpointSnapshot | null;
  error: string;
  busy: boolean;
  refresh(): Promise<void>;
  change(operation: Operation): Promise<boolean>;
}

const QuotaContext = createContext<QuotaView | null>(null);

/** The checkpoint channel remains readable while normal work admission is paused. */
export function QuotaCheckpointProvider({ children }: { children: ReactNode }) {
  const api = window.arconte.quotaCheckpoint;
  const [snapshot, setSnapshot] = useState<QuotaCheckpointSnapshot | null>(null);
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const changing = useRef(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    if (!api || changing.current) return;
    const ticket = ++revision.current;
    try {
      const latest = await api.getSnapshot();
      if (revision.current === ticket) {
        setSnapshot(latest);
        setReadError('');
      }
    } catch (err) {
      if (revision.current === ticket) setReadError(errorText(err));
    }
  }, [api]);

  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      if (document.visibilityState !== 'hidden') await refresh();
      if (active) timer = window.setTimeout(() => void poll(), 5_000);
    };
    void poll();
    const onVisible = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      ++revision.current;
      window.clearTimeout(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  async function change(operation: Operation) {
    if (!api || changing.current) return false;
    changing.current = true;
    ++revision.current;
    setBusy(true);
    setActionError('');
    try {
      setSnapshot(await operation(api));
      setReadError('');
      return true;
    } catch (err) {
      setActionError(errorText(err));
      return false;
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }

  return <QuotaContext.Provider value={{ snapshot, error: actionError || readError, busy, refresh, change }}>{children}</QuotaContext.Provider>;
}

export function QuotaCheckpointNotice({ onResume }: { onResume: () => void }) {
  const view = useContext(QuotaContext);
  const announce = useLiveAnnounce();
  const state = view?.snapshot;
  if (!view || !state || state.phase === 'idle') return null;
  return (
    <section className="status-banner is-warning" aria-label="Punto de control por cuota" data-testid="quota-pause-notice">
      <h2 aria-live={announce ? 'polite' : 'off'}>
        {state.phase === 'saving' ? 'Guardando el punto de control' :
          state.phase === 'paused' ? 'Trabajo en pausa · punto de control guardado' : 'Trabajo en pausa · guardado incompleto'}
      </h2>
      <p>{state.detail}</p>
      {state.backupId && <p>Respaldo <code>{state.backupId}</code></p>}
      {state.phase === 'partial' && <p>Puedes reintentar el guardado antes de habilitar trabajo nuevo.</p>}
      {state.phase === 'paused' && <p>Al habilitar el trabajo, tú eliges qué tareas retomar.</p>}
      {view.error && <p role="alert">{view.error}</p>}
      <div className="acp-actions">
        <button className="button" type="button" disabled={view.busy} onClick={() => void view.refresh()}>
          Actualizar estado
        </button>
        {state.phase === 'partial' && <button className="button primary" type="button" disabled={view.busy}
          onClick={() => void view.change(api => api.retry())}>Reintentar guardado</button>}
        {state.phase !== 'saving' && <button className="button" type="button" disabled={view.busy}
          onClick={async () => { if (await view.change(api => api.resume())) onResume(); }}>Habilitar trabajo</button>}
      </div>
    </section>
  );
}

export function QuotaCoveragePanel() {
  const view = useContext(QuotaContext);
  const [draft, setDraft] = useState<QuotaCoverage | null>(null);
  const [saved, setSaved] = useState(false);
  const announce = useLiveAnnounce();
  if (!view) return null;
  const { snapshot, error, busy, change } = view;
  const current = draft ?? snapshot?.coverage;
  const editable = !!snapshot && snapshot.phase === 'idle' && !busy;
  const canReconfirm = snapshot?.remainingPercent === null && snapshot.coverage.complete &&
    snapshot.coverage.providers.every(provider => provider === 'codex' || provider === 'claude-code');
  const toSave = draft ?? (canReconfirm ? snapshot.coverage : null);
  function select(provider: QuotaProvider, checked: boolean) {
    if (!current) return;
    const providers = checked ? [...current.providers, provider] : current.providers.filter(item => item !== provider);
    setDraft({ providers, complete: false });
    setSaved(false);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (toSave && editable && await change(api => api.setCoverage(toSave))) {
      setDraft(null);
      setSaved(true);
    }
  }
  return (
    <section aria-label="Punto de control por cuota" data-testid="quota-coverage-panel">
      <h3>Punto de control por cuota</h3>
      <p>Si queda un 2 % o menos de la cuota de todas tus cuentas y modelos, ARCONTE te ofrecerá pausar las tareas y guardar su estado.</p>
      {error && <p role="alert" className="status-banner is-error">{error}</p>}
      {current && snapshot ? (
        <form onSubmit={save} className="acp-entry">
          <p>En Barra ARCONTE, abre «Ajustes» → «Cuotas». Para cada cuenta de Codex o Claude Code que uses,
            pulsa «Conectar». Si el botón dice «Pausar», ya está conectada. Pulsa «Actualizar ahora» y deja la barra abierta
            para que siga consultando el saldo.</p>
          <fieldset disabled={!editable}>
            <legend>Cuentas que usas en ARCONTE</legend>
            {quotaProviders.map(provider => (
              <label key={provider} className="settings-check">
                <input type="checkbox" checked={current.providers.includes(provider)}
                  onChange={event => select(provider, event.target.checked)} />
                <ModelLabel id={provider}>{labels[provider]}</ModelLabel>
              </label>
            ))}
            <p className="meta">Si usas una segunda cuenta del mismo proveedor, marca también «Otra cuenta o proveedor».</p>
            <label className="settings-check">
              <input type="checkbox" checked={current.complete} disabled={!current.providers.length}
                onChange={event => { setDraft({ ...current, complete: event.target.checked }); setSaved(false); }} />
              Confirmo que incluí todas mis cuentas
            </label>
          </fieldset>
          {snapshot.remainingPercent === null ? <>
            <p>Cuota global desconocida. El aviso está inactivo.</p>
            <p className="meta">Para activar el aviso, ARCONTE necesita un saldo vigente que cubra todos los modelos de cada cuenta.
              El saldo adicional, una lectura parcial, los modelos por API, Antigravity o una segunda cuenta del mismo proveedor
              impiden verificar la cuota global.</p>
          </> : <p>Queda como máximo un {percent.format(snapshot.remainingPercent)} % de la cuota global.</p>}
          {canReconfirm && !draft && editable && <p className="meta">Si cambiaste de cuenta, comprueba la sesión en la barra.
            Pulsa «Actualizar ahora» y vuelve a pulsar «Guardar cuentas» aquí para vincular la cuenta actual.</p>}
          <div className="acp-actions">
            <button className="button" type="submit" disabled={!editable || !toSave}>Guardar cuentas</button>
          </div>
          {saved && <p aria-live={announce ? 'polite' : 'off'}>Cuentas guardadas.</p>}
        </form>
      ) : <p role="status">{error ? 'La configuración de cuota está pendiente de lectura.' : 'Consultando las cuentas…'}</p>}
    </section>
  );
}
