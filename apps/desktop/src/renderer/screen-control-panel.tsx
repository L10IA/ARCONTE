import { useEffect, useRef, useState } from 'react';
import type { ScreenControlAction, ScreenControlSnapshot, ScreenReviewSource } from '../../../../packages/contracts/src/screen-control.ts';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import './screen-control.css';

const phaseLabels = {
  idle: 'Sin revisión abierta', ready: 'Visor listo · tienes el control', acting: 'ARCONTE está desplazando el visor',
  pausing: 'Deteniendo · esperando confirmación del visor', paused: 'Pausa confirmada · no hay acciones pendientes',
  human: 'Tienes el control · reanudación manual', completed: 'Ciclo de lectura completado · tienes el control',
  cancelled: 'Revisión cancelada', failed: 'La revisión se detuvo por un error',
};

type FocusableActionKey = 'open' | 'start' | 'pause' | 'takeControl' | 'resume' | 'cancel' | 'close';

/** Mount in navigation or within a project. This panel does not start provider work. */
/** Mensaje de error sin el prefijo técnico del canal entre procesos. */
function screenError(cause: unknown): string {
  return cause instanceof Error
    ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : 'No se pudo consultar el control de pantalla.';
}

export function ScreenControlPanel({ projectId, active = true }: { projectId?: string; active?: boolean }) {
  const [sources, setSources] = useState<ScreenReviewSource[]>([]);
  const [selection, setSelection] = useState('');
  const [snapshot, setSnapshot] = useState<ScreenControlSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pollErrorRef = useRef('');
  const announce = useLiveAnnounce();
  const actionRefs = useRef<Partial<Record<FocusableActionKey, HTMLButtonElement | null>>>({});
  const key = (item: ScreenReviewSource) => JSON.stringify([item.taskId, item.relativePath]);
  const available = sources.filter(item => !projectId || item.projectId === projectId);
  const selected = available.find(item => key(item) === selection);
  const phase = snapshot?.state.phase ?? 'idle';
  const previousPhaseRef = useRef(phase);
  const pendingFocusPhaseRef = useRef<typeof phase | null>(null);

  const openDisabled = busy || !selected;
  const refreshDisabled = busy;
  const startDisabled = busy || !['ready', 'completed'].includes(phase);
  const pauseDisabled = busy || phase !== 'acting';
  const takeControlDisabled = busy || !['acting', 'pausing', 'paused'].includes(phase);
  const resumeDisabled = busy || !['human', 'paused'].includes(phase);
  const cancelDisabled = busy || ['idle', 'cancelled', 'failed'].includes(phase);
  const closeDisabled = busy || phase === 'idle';

  useEffect(() => {
    let live = true;
    void window.arconte.screenControl.sources().then(value => { if (live) setSources(value); }).catch(cause => { if (live) setError(screenError(cause)); });
    return () => { live = false; };
  }, [projectId]);

  // El estado del visor solo se consulta con Proyectos a la vista, y cada lectura espera a la
  // anterior: no hay llamadas superpuestas entre procesos.
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      // Una lectura correcta retira solo el aviso que dejó un fallo anterior del propio sondeo;
      // el error de una acción del usuario se conserva hasta la siguiente acción.
      try {
        const value = await window.arconte.screenControl.snapshot();
        if (live) {
          setSnapshot(value);
          const stale = pollErrorRef.current;
          if (stale) { pollErrorRef.current = ''; setError(current => (current === stale ? '' : current)); }
        }
      } catch (cause) {
        if (live) { const message = screenError(cause); pollErrorRef.current = message; setError(message); }
      }
      if (live) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [active]);

  useEffect(() => {
    if (previousPhaseRef.current !== phase) {
      previousPhaseRef.current = phase;
      pendingFocusPhaseRef.current = phase;
    }
    if (busy || !pendingFocusPhaseRef.current) return;
    const targetPhase = pendingFocusPhaseRef.current;
    pendingFocusPhaseRef.current = null;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (!activeEl) return;
    const disabledByKey: Record<FocusableActionKey, boolean> = {
      open: openDisabled,
      start: startDisabled,
      pause: pauseDisabled,
      takeControl: takeControlDisabled,
      resume: resumeDisabled,
      cancel: cancelDisabled,
      close: closeDisabled,
    };
    const focusedKey = (Object.keys(actionRefs.current) as FocusableActionKey[]).find(
      actionKey => actionRefs.current[actionKey] === activeEl,
    );
    if (!focusedKey || !disabledByKey[focusedKey]) return;
    const nextOrder: Record<typeof targetPhase, FocusableActionKey[]> = {
      idle: ['open'],
      ready: ['start', 'close'],
      completed: ['start', 'close'],
      acting: ['pause', 'takeControl', 'cancel', 'close'],
      pausing: ['takeControl', 'cancel', 'close'],
      paused: ['resume', 'takeControl', 'cancel', 'close'],
      human: ['resume', 'cancel', 'close'],
      cancelled: ['close', 'open'],
      failed: ['close', 'open'],
    };
    const nextKey = nextOrder[targetPhase].find(candidate => !disabledByKey[candidate]);
    if (nextKey) actionRefs.current[nextKey]?.focus();
  }, [busy, phase, openDisabled, startDisabled, pauseDisabled, takeControlDisabled, resumeDisabled, cancelDisabled, closeDisabled]);

  const perform = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await work(); setSnapshot(await window.arconte.screenControl.snapshot()); } catch (cause) { setError(screenError(cause)); }
    finally { setBusy(false); }
  };
  const act = (action: ScreenControlAction, isDisabled: boolean) => {
    if (isDisabled) return;
    void perform(() => window.arconte.screenControl.act(action));
  };
  return <section className="screen-review-panel" aria-labelledby="screen-review-heading">
    <header className="screen-review-heading"><div><p className="screen-review-kicker">Encuadre</p><h2 id="screen-review-heading">Revisión en pantalla</h2></div><span className="screen-review-local">ARCONTE · revisión local</span></header>
    <p>Lee un resultado del proyecto en un visor de solo lectura. Encuadre identifica la ventana en la que actúa ARCONTE y te permite recuperar el control.</p>
    <div className="screen-review-source">
      <label htmlFor="screen-review-output">Resultado del proyecto</label>
      <select id="screen-review-output" value={selection} onChange={event => setSelection(event.target.value)} disabled={busy}>
        <option value="">Selecciona un resultado</option>
        {available.map(item => <option key={key(item)} value={key(item)}>{item.projectName} · {item.taskTitle} · {item.relativePath}</option>)}
      </select>
      <div className="screen-review-actions">
        <button
          type="button"
          ref={el => { actionRefs.current.open = el; }}
          aria-disabled={openDisabled}
          onClick={() => {
            if (openDisabled || !selected) return;
            void perform(() => window.arconte.screenControl.open(selected.taskId, selected.relativePath, document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
          }}
        >Abrir visor de revisión</button>
        <button
          type="button"
          aria-disabled={refreshDisabled}
          onClick={() => {
            if (refreshDisabled) return;
            void perform(async () => setSources(await window.arconte.screenControl.sources()));
          }}
        >Actualizar resultados</button>
      </div>
      {!available.length && <p className="screen-review-muted">Aún no hay resultados de texto disponibles. Aquí aparecerán los archivos .md, .txt, .csv y .json guardados por una tarea del proyecto.</p>}
    </div>
    <div className="screen-review-status" role="status" aria-live={announce ? 'polite' : 'off'}><strong>{phaseLabels[phase]}</strong>{snapshot?.source && <span>{snapshot.source.projectName} · {snapshot.source.relativePath}</span>}<span>Responsable: {snapshot?.state.owner === 'local' ? 'ARCONTE · revisión local' : snapshot?.state.owner === 'human' ? 'Tú' : 'Ninguno'}</span></div>
    <p className="screen-review-muted">Al iniciar o reanudar, autorizas hasta 8 avances de lectura, separados por 5 segundos, únicamente en este visor. El archivo permanece sin cambios. Puedes desplazarte manualmente después de tomar el control.</p>
    <div className="screen-review-actions">
      <button type="button" ref={el => { actionRefs.current.start = el; }} aria-disabled={startDisabled} onClick={() => act('start', startDisabled)}>Iniciar lectura guiada</button>
      <button type="button" ref={el => { actionRefs.current.pause = el; }} aria-disabled={pauseDisabled} onClick={() => act('pause', pauseDisabled)}>Pausar</button>
      <button type="button" ref={el => { actionRefs.current.takeControl = el; }} aria-disabled={takeControlDisabled} onClick={() => act('takeControl', takeControlDisabled)}>Tomar control</button>
      <button type="button" ref={el => { actionRefs.current.resume = el; }} aria-disabled={resumeDisabled} onClick={() => act('resume', resumeDisabled)}>Reanudar lectura</button>
      <button type="button" ref={el => { actionRefs.current.cancel = el; }} aria-disabled={cancelDisabled} onClick={() => act('cancel', cancelDisabled)}>Cancelar revisión</button>
      <button type="button" ref={el => { actionRefs.current.close = el; }} aria-disabled={closeDisabled} onClick={() => act('close', closeDisabled)}>Cerrar visor</button>
    </div>
    {(error || snapshot?.state.error) && <p className="screen-review-error status-banner is-error" role="alert">{error || snapshot?.state.error}</p>}
    <aside className="screen-review-capability"><strong>Control del proveedor: no disponible</strong><p>{snapshot?.providerControl.reason ?? 'El adaptador ACP actual no ofrece un contrato verificado de control de pantalla. La revisión local actúa únicamente en el visor de ARCONTE.'}</p><p>Esta lectura no envía el documento a un modelo, no pausa las tareas ACP y no controla otras aplicaciones.</p></aside>
  </section>;
}
