import { useId, useRef, useState } from 'react';

/** Texto local y efímero. Este editor no tiene acceso al historial, a los archivos ni al envío. */
export function ChatTransfer({ announce, onOpen }: { announce: boolean; onOpen: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const heading = useId();
  const help = useId();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');

  async function copy() {
    if (!text.trim() || pending) return;
    setPending(true);
    try {
      await navigator.clipboard.writeText(text);
      if (dialog.current?.open) setNotice('Resumen copiado. Pégalo en el otro chat y revisa el destino antes de enviar.');
    } catch {
      if (dialog.current?.open) {
        setNotice('No se pudo copiar. El texto está seleccionado. Usa Ctrl + C para copiarlo.');
        editor.current?.focus();
        editor.current?.select();
      }
    } finally { setPending(false); }
  }

  return <>
    <button className="button chat-transfer-open" type="button" ref={trigger} aria-haspopup="dialog" onClick={() => {
      onOpen();
      setText('');
      setNotice('');
      dialog.current?.showModal();
      editor.current?.focus();
    }}>Resumen para otro chat</button>
    <dialog className="chat-transfer" ref={dialog} aria-labelledby={heading}
      onKeyDown={event => event.stopPropagation()}
      onClose={() => { if (!dialog.current?.open) { setText(''); setNotice(''); trigger.current?.focus(); } }}>
      <h2 id={heading}>Resumen para otro chat</h2>
      <p id={help}>Escribe solo lo que quieras compartir. Evita datos personales y claves.
        Se copiará al portapapeles del sistema. Los archivos, el historial y los permisos quedan en este chat.</p>
      <label>Texto para copiar
        <textarea ref={editor} rows={5} value={text} readOnly={pending} aria-describedby={help}
          placeholder="Qué hice, qué falta y qué necesito del otro chat"
          onChange={event => { setText(event.target.value); setNotice(''); }} />
      </label>
      <p>Al cerrar se borra este borrador. Copiarlo no envía mensajes.</p>
      <div role="status" aria-live={announce ? 'polite' : 'off'}>{notice}</div>
      <div className="acp-actions">
        <button type="button" className="button primary" disabled={!text.trim()} aria-disabled={pending || !text.trim()} onClick={() => void copy()}>Copiar resumen</button>
        <button type="button" className="button" onClick={() => dialog.current?.close()}>Cerrar</button>
      </div>
    </dialog>
  </>;
}
