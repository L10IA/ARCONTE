import { ModelLabel } from './ui/model-identity.tsx';
import { useEffect, useId, useRef, useState } from 'react';
import type { PairingView } from '../../../../packages/contracts/src/codex-pairing.ts';
import { ActionIcon } from './ui/icons.tsx';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import './codex-pairing.css';

type Pending = 'inspect' | 'save' | 'login' | 'cancel';
const failure: Record<Pending, string> = {
  inspect: 'No se pudieron leer las instrucciones locales. Comprueba que Codex esté disponible y vuelve a revisar.',
  save: 'No se pudo confirmar la selección. Vuelve a leer el archivo y revisa las secciones antes de guardar.',
  login: 'No se confirmó la conexión. Comprueba el inicio de sesión en el navegador y vuelve a revisar.',
  cancel: 'No se pudo confirmar la cancelación. Cierra la página de inicio de sesión y vuelve a revisar.',
};

export function CodexPairing({ close }: { close: () => void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const preview = useRef<HTMLPreElement>(null);
  const sequence = useRef(0);
  const active = useRef<Pending | null>(null);
  const [pending, setPending] = useState<Pending | null>('inspect');
  const [view, setView] = useState<PairingView>();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const sections = view?.sections ?? [];
  const available = sections.filter(s => !s.blocked);
  const blocked = sections.length - available.length;
  const selected = available.filter(s => checked.has(s.id));
  const dirty = !view?.saved || view.needsRenewal || view.changed || selected.length !== view.selected.length ||
    selected.some(s => !view.selected.includes(s.id));
  const ready = !!view && !dirty && !error;
  const canConnect = ready && !view?.connected;
  const locked = !!pending || !!error;
  const count = selected.length;
  const changed = !!view?.changed;
  const connecting = pending === 'login';
  const saving = pending === 'save';

  function choose(next: Set<string>) {
    if (active.current) return;
    setChecked(next);
    setNotice('');
    if (preview.current) preview.current.scrollTop = 0;
  }

  async function run(op: Pending) {
    if (op === 'cancel' ? active.current !== 'login' : active.current !== null) return;
    if (op === 'login' && !ready) return;
    if (op === 'save' && (!view || !dirty || !!error)) return;
    const ticket = ++sequence.current;
    active.current = op;
    setPending(op);
    setError('');
    setNotice('');
    try {
      const api = window.arconte.codexPairing;
      if (op === 'cancel') await api.cancelLogin();
      if (ticket !== sequence.current) return;
      const next = op === 'save' ? await api.save(view!.revision, selected.map(s => s.id))
        : op === 'login' ? await api.login() : await api.inspect();
      if (ticket !== sequence.current) return;
      // Only restore a choice for the exact revision confirmed by Main.
      const ids = next.changed || !next.saved ? [] : next.selected;
      setChecked(new Set(next.sections.filter(s => !s.blocked && ids.includes(s.id)).map(s => s.id)));
      setView(next);
      if (next.changed) setNotice('El archivo cambió. Revisa la nueva versión antes de guardar.');
      else if (op === 'save') setNotice(next.saved ? 'Selección guardada.' : 'Revisa las secciones para confirmar tu selección.');
      else if (op === 'login') setNotice(next.connected ? 'Codex está conectado. Puedes volver al chat.' : 'La sesión sigue pendiente.');
      else if (op === 'cancel') setNotice(next.connected ? 'La conexión ya se había completado.' : 'Inicio de sesión cancelado.');
    } catch (cause) {
      // Main ya decide qué se puede contar: una causa conocida (sesión, cuota, red) o nada.
      const known = stripIpcErrorPrefix(cause, '');
      if (ticket === sequence.current) setError(known && !known.startsWith('No se confirmó el emparejamiento') ? known : failure[op]);
    } finally {
      if (ticket === sequence.current) {
        active.current = null;
        setPending(null);
        if (op !== 'inspect' || view) requestAnimationFrame(() => {
          if (ticket === sequence.current) status.current?.focus();
        });
      }
    }
  }

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    heading.current?.focus();
    // Ignore an effect that React immediately tears down before first paint.
    const initial = ++sequence.current;
    queueMicrotask(() => { if (sequence.current === initial) void run('inspect'); });
    return () => {
      ++sequence.current;
      if (active.current === 'login') void window.arconte.codexPairing.cancelLogin().catch(() => {});
      active.current = null;
      modal.close();
    };
  }, []);

  function dismiss() {
    if (active.current === 'login') { void run('cancel'); return; }
    if (active.current !== 'save' && active.current !== 'cancel') close();
  }

  const progress = pending === 'inspect' ? 'Buscando instrucciones en este equipo…'
    : saving ? 'Guardando selección…'
    : connecting ? 'Completa el inicio de sesión en el navegador y vuelve aquí.'
    : pending === 'cancel' ? 'Cancelando el inicio de sesión…' : '';
  const hint = canConnect ? 'Se abrirá el inicio de sesión oficial en tu navegador. ARCONTE usará esa sesión de Codex en el chat, los equipos, EGM, LIENZO 1.1 y las imágenes.'
    : ready ? 'Tu selección está lista para el chat.' : 'Guardar esta selección no envía mensajes ni inicia sesión.';

  return <dialog ref={dialog} className="cx-pair" data-testid="codex-pairing" aria-labelledby={id + '-heading'}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header className="cx-pair-head">
      <h2 ref={heading} tabIndex={-1} id={id + '-heading'}><ModelLabel id="codex">Emparejar Codex</ModelLabel></h2>
      {view && !error && <span className="cx-pair-connection">
        <ActionIcon name={view.connected ? 'check' : 'link'} />{view.connected ? 'Conectado' : 'Sin conectar'}
      </span>}
      <button className="button cx-pair-close" type="button" aria-label="Cerrar" onClick={dismiss}
        disabled={connecting || saving || pending === 'cancel'}><ActionIcon name="close" size={18}/></button>
    </header>

    {view && !error && <div className="cx-pair-body" key={view.revision}>
      <section className="cx-pair-choice" aria-labelledby={id + '-choose'}>
        <h3 id={id + '-choose'}>Elige qué instrucciones sincronizar</h3>
        <p>El chat de ARCONTE incluirá solo lo que elijas al enviar mensajes a Codex. Tu archivo original queda intacto.</p>
        {view.needsRenewal && <p className="cx-pair-alert">La sesión administrada cambió o ya no está disponible.
          Guarda para preparar otra y vuelve a conectar. La carpeta anterior queda intacta.</p>}
        {changed && <p className="cx-pair-alert">Las instrucciones cambiaron. La selección anterior queda en pausa hasta que la revises.</p>}
        {sections.length ? <>
          <div className="cx-pair-source">
            <strong>{view.source}</strong>
            <span aria-live="polite" aria-atomic="true">{count} de {available.length} seleccionadas</span>
          </div>
          <div className="cx-pair-tools" role="group" aria-label="Selección rápida">
            <button type="button" className="button" onClick={() => choose(new Set(available.map(s => s.id)))}
              disabled={locked || !available.length}>Todas</button>
            <button type="button" className="button" onClick={() => choose(new Set())} disabled={locked}>Ninguna</button>
            <button type="button" className="button cx-pair-jump" onClick={() => {
              document.getElementById(id + '-preview')?.focus();
            }}>Ver selección</button>
          </div>
          {blocked > 0 && <p className="cx-pair-privacy"><ActionIcon name="shield"/>
            {blocked === 1 ? 'Se excluyó una sección por privacidad.' : 'Se excluyeron ' + blocked + ' secciones por privacidad.'}
          </p>}
          <ul className="cx-pair-sections" aria-label="Secciones del archivo">
            {sections.map((section, index) => {
              const selected = !section.blocked && checked.has(section.id);
              const title = section.blocked ? 'Contenido privado' : section.title || 'Sin título';
              return <li key={section.id} data-selected={selected}>
                <label>
                  <input type="checkbox" checked={selected} disabled={locked || section.blocked}
                    onChange={event => {
                      const next = new Set(checked);
                      if (event.currentTarget.checked) next.add(section.id);
                      else next.delete(section.id);
                      choose(next);
                    }}/>
                  <span><bdi>{title}</bdi>
                    {!section.blocked && section.text.trim().split('\n')[0]!==title &&
                      <small className="cx-excerpt">{section.text.trim().split('\n')[0]?.slice(0,92)}</small>}</span>
                </label>
                {!section.blocked && <details>
                  <summary>Leer sección<span className="visually-hidden"> {index + 1}</span></summary>
                  <pre>{section.text}</pre>
                </details>}
              </li>;
            })}
          </ul>
        </> : <p className="cx-pair-alert">{view.source
          ? 'El archivo no contiene secciones disponibles.'
          : 'No se encontraron instrucciones globales de Codex en este equipo.'} Puedes continuar sin ellas.</p>}
      </section>
      <section className="cx-pair-preview" aria-labelledby={id + '-preview'}>
        <h3 tabIndex={-1} id={id + '-preview'}>Vista previa</h3>
        {count > 0 ? <>
          <p>Texto que acompañará a tus mensajes</p>
          <pre tabIndex={0} ref={preview} data-testid="codex-pairing-preview"
            aria-label="Instrucciones seleccionadas">{selected.map(section => section.text).join('\n\n')}</pre>
        </> : <div className="cx-pair-empty" data-testid="codex-pairing-preview">
          <ActionIcon name="shield" size={24}/>
          <strong>Sin instrucciones globales</strong>
          <p>Con esta selección, ninguna sección del archivo se incluirá en tus consultas.</p>
        </div>}
        <p>Si el archivo cambia, tendrás que revisar las instrucciones de nuevo.</p>
      </section>
    </div>}

    <footer className="cx-pair-foot">
      <div>
        <p ref={status} tabIndex={-1} role={error ? 'alert' : 'status'} className={error ? 'cx-pair-error' : undefined}
          aria-atomic="true">{error || progress || notice || hint}</p>
        {!!notice && !pending && !error && canConnect && <p>{hint}</p>}
      </div>
      <div className="cx-pair-buttons">
        {connecting || pending === 'cancel'
          ? <button type="button" className="button" disabled={!connecting} onClick={() => void run('cancel')}>Cancelar inicio de sesión</button>
          : <>
            {ready && view?.connected && <button type="button" className="button" disabled={locked}
              onClick={()=>void run('login')}>Volver a conectar</button>}
            {!ready || canConnect ? <button type="button" className="button" disabled={saving} onClick={dismiss}>Cancelar</button> : null}
            {error ? <button className="button primary" type="button" onClick={() => void run('inspect')}>Volver a revisar</button>
              : view && (dirty ? <button className="button primary" type="button" disabled={locked}
                onClick={() => void run('save')}>Guardar selección</button>
                : canConnect ? <button type="button" className="button primary" disabled={locked}
                  onClick={() => void run('login')}><ActionIcon name="open"/>Conectar Codex</button>
                  : <button type="button" className="button primary" disabled={locked} onClick={dismiss}>Listo</button>)}
          </>}
      </div>
    </footer>
  </dialog>;
}
