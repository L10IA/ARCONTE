import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DesktopUpdateApi, UpdateProblem, UpdateState } from '../../../../../packages/contracts/src/desktop-update.ts';
import './desktop-update.css';

type Action = Exclude<keyof DesktopUpdateApi, 'get' | 'choose' | 'onChange'>;
const megabytes = (bytes: number) => Math.max(1, Math.round(bytes / 1_048_576));
const checkedAt = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

const problems: Record<UpdateProblem, string> = {
  network: 'No se pudo completar la descarga. Revisa tu conexión y vuelve a intentarlo.',
  verification: 'El archivo descargado no coincide con la versión firmada. ARCONTE lo borró y no instaló nada.',
  space: 'No hay espacio suficiente en el disco para descargar la actualización.',
  files: 'No se pudo guardar o leer la descarga en tu equipo. Puede que otro programa la esté usando. ARCONTE no instaló nada.',
  backup: 'No se pudo guardar la copia de seguridad, así que ARCONTE no se cerró. Vuelve a intentarlo.',
};

export function useDesktopUpdate() {
  const [state, setState] = useState<UpdateState | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const stop = window.arconte.desktopUpdate?.onChange(setState);
    window.arconte.desktopUpdate?.get().then(next => { if (active) setState(last => last ?? next); }).catch(() => {});
    return () => { active = false; stop?.(); };
  }, []);
  const settle = (call: Promise<UpdateState>) => {
    setFailed(false);
    call.then(setState).catch(() => setFailed(true));
  };
  return {
    state, failed,
    act: (action: Action) => settle(window.arconte.desktopUpdate[action]()),
    choose: (choice: 'on' | 'off') => settle(window.arconte.desktopUpdate.choose(choice)),
  };
}
type Update = ReturnType<typeof useDesktopUpdate>;

const working = (state: UpdateState) => ['downloading', 'preparing', 'closing'].includes(state.phase);

/** Aviso dentro de ARCONTE. En los estudios y en Configuración (`quiet`) solo muestra lo que está a punto de cerrar la aplicación. */
export function UpdateNotice({ quiet }: { quiet: boolean }) {
  const update = useDesktopUpdate();
  const { state } = update;
  if (!state?.configured) return null;
  if (quiet && !working(state)) return null;
  if (state.outcome) return <Outcome update={update} state={state} />;
  if (state.choice === 'ask' && !working(state)) return <Question update={update} />;
  if (!working(state) && (state.choice !== 'on' || state.postponed)) return null;
  return <Offer update={update} state={state} />;
}

function Notice({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  // Al pulsar, el botón puede desaparecer: el foco pasa al aviso o al título de la vista.
  const keepFocus = () => setTimeout(() => {
    if (document.activeElement !== document.body) return;
    const headings = document.querySelectorAll<HTMLElement>('#contenido h1[tabindex]');
    (box.current?.isConnected ? box.current : [...headings].find(item => item.offsetParent))?.focus();
  }, 150);
  return (
    <section ref={box} tabIndex={-1} className="update-notice" aria-label="Actualización de ARCONTE" data-testid="update-notice" onClick={keepFocus}>
      <h2>{title}</h2>
      {children}
      <div className="acp-actions">{actions}</div>
    </section>
  );
}

function Question({ update }: { update: Update }) {
  return (
    <Notice title="¿Quieres que ARCONTE busque versiones nuevas?" actions={<>
      <button type="button" className="button primary" data-testid="update-allow" onClick={() => update.choose('on')}>Sí, buscar una vez al día</button>
      <button type="button" className="button" data-testid="update-decline" onClick={() => update.choose('off')}>No buscar</button>
    </>}>
      <p>ARCONTE preguntará a GitHub cuál es la última versión. GitHub verá tu dirección IP, como en cualquier descarga. No se envía nada de tus proyectos ni de tus conversaciones.</p>
      <p>Nada se instala sin que lo pulses. Puedes cambiar tu respuesta en Configuración → Actualizaciones.</p>
      {update.failed && <p role="alert">No se pudo guardar tu respuesta. Vuelve a intentarlo.</p>}
    </Notice>
  );
}

function Outcome({ update, state }: { update: Update; state: UpdateState }) {
  const { result, version } = state.outcome!;
  if (result === 'updated') {
    return (
      <Notice title={`ARCONTE se actualizó a ${version}`} actions={<>
        <button type="button" className="button" data-testid="update-notes" onClick={() => update.act('openNotes')}>Ver novedades</button>
        <button type="button" className="button" data-testid="update-dismiss" onClick={() => update.act('dismiss')}>Entendido</button>
      </>}><p role="status">Ya puedes seguir trabajando.</p></Notice>
    );
  }
  return (
    <Notice title={`La actualización a ${version} no terminó`} actions={<>
      {state.available && <button type="button" className="button primary" data-testid="update-start"
        onClick={() => { update.act('dismiss'); update.act('update'); }}>Reintentar</button>}
      <button type="button" className="button" data-testid="update-downloads" onClick={() => update.act('openDownloads')}>Ir a la página de descarga</button>
      <button type="button" className="button" data-testid="update-dismiss" onClick={() => update.act('dismiss')}>Cerrar aviso</button>
    </>}><p role="status">{`Sigues usando ARCONTE ${state.currentVersion}. Si Windows bloqueó el instalador, puedes descargarlo desde la página de ARCONTE.`}</p></Notice>
  );
}

function Offer({ update, state }: { update: Update; state: UpdateState }) {
  const { available, phase, progress, busyWith, problem } = state;
  if (!available || phase === 'checking') return null;
  const { version } = available;
  if (phase === 'downloading') {
    const { received, total } = progress ?? { received: 0, total: available.sizeBytes };
    return (
      <Notice title={`Descargando ARCONTE ${version}`} actions={
        <button type="button" className="button" data-testid="update-cancel" onClick={() => update.act('cancel')}>Cancelar descarga</button>
      }>
        <progress max={total} value={received} aria-label="Descarga de la actualización" />
        <p>{`${Math.round(received / 1_048_576)} de ${megabytes(total)} MB. Al terminar, ARCONTE se cerrará y abrirá el instalador.`}</p>
      </Notice>
    );
  }
  if (phase === 'preparing' || phase === 'closing') {
    return <Notice title={`Preparando ARCONTE ${version}`} actions={null}>
      <p role="status">{phase === 'preparing' ? 'Guardando una copia de seguridad…' : 'Cerrando ARCONTE para abrir el instalador…'}</p>
    </Notice>;
  }
  const ready = phase === 'ready';
  return (
    <Notice title={ready ? `ARCONTE ${version} está listo para instalarse` : `ARCONTE ${version} está disponible`} actions={<>
      <button type="button" className="button primary" data-testid="update-start" onClick={() => update.act('update')}>{ready ? 'Instalar' : 'Actualizar'}</button>
      <button type="button" className="button" data-testid="update-notes" onClick={() => update.act('openNotes')}>Ver novedades</button>
      {problem && <button type="button" className="button" data-testid="update-downloads" onClick={() => update.act('openDownloads')}>Ir a la página de descarga</button>}
      {!state.postponed && <button type="button" className="button" data-testid="update-later" onClick={() => update.act('later')}>Más tarde</button>}
    </>}>
      {problem && <p role="alert">{problems[problem]}</p>}
      {busyWith.length > 0 && <p role="alert">{`ARCONTE no se cierra mientras haya trabajo en curso: ${busyWith.join(', ')}. Cuando termine, pulsa «Instalar».`}</p>}
      {!problem && !busyWith.length && <p>{ready ? 'El instalador ya está descargado y comprobado.' :
        `Se descargan ${megabytes(available.sizeBytes)} MB. ARCONTE comprueba el instalador, guarda una copia de seguridad de sus datos y se cierra para instalarlo.`}</p>}
      <p className="meta">Si otros programas usan ARCONTE por MCP, el instalador te pedirá cerrarlos.</p>
    </Notice>
  );
}

export function UpdateSettings() {
  const update = useDesktopUpdate();
  const { state } = update;
  const last = state?.lastCheck;
  const results = {
    current: 'Estás al día.',
    available: 'Hay una versión nueva.',
    failed: 'No se pudo comprobar. Revisa tu conexión y vuelve a intentarlo.',
  };
  return (
    <section className="settings-card" aria-labelledby="settings-updates">
      <h2 id="settings-updates" tabIndex={-1}>Actualizaciones</h2>
      {!state ? <p className="meta">Cargando…</p> : <>
        <p>Versión instalada: <strong data-testid="update-current">{state.currentVersion}</strong></p>
        {!state.configured ? <p className="meta">Esta copia de ARCONTE no busca versiones nuevas.</p> : <>
          <p className="meta" role="status" data-testid="update-status">
            {state.phase === 'checking' ? 'Buscando versiones nuevas…' : last ? results[last.result] : 'Todavía no se ha buscado ninguna versión.'}
          </p>
          {last && <p className="meta">Última comprobación: <time dateTime={last.at}>{checkedAt.format(new Date(last.at))}</time></p>}
          <label className="settings-check">
            <input type="checkbox" data-testid="update-daily" checked={state.choice === 'on'}
              onChange={event => update.choose(event.currentTarget.checked ? 'on' : 'off')} />
            Buscar versiones nuevas una vez al día
          </label>
          <p className="meta">Al buscar, GitHub ve tu dirección IP. No se envía nada de tus proyectos. Nada se instala sin que lo pulses.</p>
          <div className="acp-actions">
            <button type="button" className="button" data-testid="update-check" disabled={state.phase !== 'idle'}
              onClick={() => update.act('check')}>Buscar ahora</button>
          </div>
          {update.failed && <p role="alert">No se pudo completar la acción. Vuelve a intentarlo.</p>}
          {state.outcome ? <Outcome update={update} state={state} /> : <Offer update={update} state={state} />}
        </>}
      </>}
    </section>
  );
}
