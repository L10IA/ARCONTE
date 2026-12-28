import { useEffect, useRef, useState } from 'react';
import type { ExtensionDescriptor, LocalExtension } from '../../../../../packages/contracts/src/local-extensions.ts';
import { ExtensionDialog, extensionError } from './local-extension-scope.tsx';

type ContentTarget = { source: 'scan'; item: ExtensionDescriptor } | { source: 'library'; item: LocalExtension };

export function ExtensionContentDialog({ target, edit = false, onClose, onSaved }: {
  target: ContentTarget; edit?: boolean; onClose: () => void; onSaved?: (next: LocalExtension[]) => void;
}) {
  const [original, setOriginal] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const inFlight = useRef(false);
  const dirty = edit && original !== null && value !== original;
  const { source, item } = target;
  const program = item.capability === 'text-v1';
  useEffect(() => {
    let current = true;
    setError('');
    void window.arconte.localExtensions.read({ id: item.id, digest: item.digest, source }).then(text => {
      if (current) { setOriginal(text); setValue(text); }
    }).catch(cause => { if (current) setError(extensionError(cause, 'No se pudieron leer las instrucciones de esta versión.')); });
    return () => { current = false; };
  }, [attempt, item.id, item.digest, source]);
  function cancel() { if (dirty) setDiscard(true); else onClose(); }
  async function save() {
    if (inFlight.current || !dirty || !value.trim() || target.source !== 'library' ||
        (target.item.kind !== 'skill' && !target.item.authored)) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await window.arconte.localExtensions.saveCopy({ id: item.id, revision: target.item.revision, instructions: value });
      onSaved?.(next);
    } catch (cause) { setError(extensionError(cause, 'No se pudo guardar la copia editada.')); }
    finally { inFlight.current = false; setBusy(false); }
  }
  const editTitle = item.kind === 'skill' ? 'Editar copia de la skill' : 'Editar copia del plugin';
  return <ExtensionDialog title={discard ? '¿Descartar los cambios?' : edit ? editTitle : program ? 'Código del plugin' : 'Instrucciones'}
    subtitle={item.name + ' · ' + item.version} busy={busy} onClose={discard ? () => setDiscard(false) : cancel}
    footer={discard ? <><button type="button" className="button" onClick={onClose}>Descartar</button>
      <button type="button" className="button primary" onClick={() => setDiscard(false)}>Seguir editando</button></>
      : <><button className="button" type="button" disabled={busy} onClick={cancel}>{edit ? 'Cancelar' : 'Volver'}</button>
        {edit && <button className="button primary" type="button" disabled={busy || !dirty || !value.trim()} onClick={() => void save()}>
          {busy ? 'Guardando…' : 'Guardar versión'}</button>}</>}>
    {discard ? <p>Se perderán los cambios que hiciste desde que abriste el editor.</p> : <>
      {error && <p className="form-error" role="alert">{error} {original === null &&
        <button className="extension-link" type="button" onClick={() => setAttempt(n => n + 1)}>Reintentar lectura</button>}</p>}
      {program && <p>{item.notice}</p>}
      {original === null && !error && <p role="status">Cargando contenido…</p>}
      {original !== null && (edit ? <label className="extension-editor">{program ? 'Código JSON' : 'Instrucciones de la copia'}
        <textarea rows={13} value={value} translate="no" spellCheck={false} disabled={busy} onChange={event => setValue(event.target.value)} />
        <small>ARCONTE guardará una versión en la biblioteca. Podrás restaurar la anterior.
          {target.source === 'library' && target.item.authored && target.item.enabled && ' Tendrás que volver a activar la copia.'}</small></label>
        : original ? <pre className="extension-instructions" tabIndex={0} translate="no" aria-label={program ? 'Código JSON' : 'Contenido de las instrucciones'}>{original}</pre>
          : <p>Esta versión contiene una ficha de catálogo.</p>)}
    </>}
  </ExtensionDialog>;
}
