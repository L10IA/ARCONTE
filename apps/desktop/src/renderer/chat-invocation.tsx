import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { extensionError } from './ui/local-extension-scope.tsx';
import type { SlashEntry } from '../../../../packages/contracts/src/extension-review.ts';

export const slashKind = { skill: 'Skill', plugin: 'Plugin', mcp: 'MCP local', remote: 'MCP remoto' };

type Props = {
  entry: SlashEntry; projectId: string | null; args: string; max: number;
  /** Absent in FORJA, where the result stays in the console. */
  insert?: (text: string) => void; close: () => void;
};

function validObject(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    return !!value && typeof value === 'object' && !Array.isArray(value);
  } catch { return false; }
}

export function ChatInvocation({entry, projectId, args, max, insert, close}: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const resultTitle = useRef<HTMLHeadingElement>(null);
  const lock = useRef(false);
  const live = useRef(false);
  const program = entry.kind === 'plugin' && entry.program !== undefined;
  const instructions = entry.kind === 'skill' || (entry.kind === 'plugin' && !program);
  const remote = entry.kind === 'remote';
  const fields = Object.entries(entry.inputSchema?.properties ?? {});
  const single = remote && fields.length === 1 && (fields[0]?.[1] as {type?:string})?.type === 'string'
    ? fields[0]![0] : undefined;
  const [plain, setPlain] = useState(!!single && !/^[\[{]/.test(args.trimStart()));
  const [input, setInput] = useState(instructions ? '' : args || (remote && !plain ? '{}' : ''));
  const payload = single && plain ? JSON.stringify({[single]:input}) : input;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const invalid = instructions ? '' : remote && payload.length > 1500 ? 'Reduce el JSON a 1.500 caracteres.' : input.length > 4000 ? 'Reduce la entrada a 4.000 caracteres.' :
    remote && !validObject(payload) ? 'Escribe un objeto JSON entre llaves.' :
    !input.trim() ? 'Añade texto para preparar la vista previa.' : '';
  // A returned slash or group mention must never become the first token of the composer.
  const label = slashKind[entry.kind] + ' /' + entry.command;
  const draft = result ? label + '\n' + result + '\n\n' + (instructions ? args : '') : '';
  const exceeds = draft.length > max;

  async function current(beforeSend=false) {
    const entries = await window.arconte.extensions.commands(projectId);
    return entries.some(row => row.id === entry.id && row.command === entry.command &&
      row.kind === entry.kind && row.name === entry.name && row.revision === entry.revision &&
      row.program === entry.program &&
      row.endpoint === entry.endpoint && (!remote || !beforeSend || !!row.alwaysAllowed===!!entry.alwaysAllowed));
  }

  async function act(step: 'review' | 'insert') {
    if (!live.current || lock.current || invalid || (step === 'insert' && (!insert || !result || exceeds))) return;
    lock.current = true;
    setBusy(true);
    setError('');
    const stale = 'El comando cambió o dejó de estar activo. Cierra la vista y escribe / de nuevo.';
    try {
      if (!(await current(step==='review'))) { if (live.current) { setResult(''); setError(stale); } return; }
      if (!live.current) return;
      if (step === 'insert') { insert?.(draft); return; }
      setResult('');
      const value = await window.arconte.extensions.invoke(projectId, entry.id, entry.revision, payload);
      if (!live.current) return;
      const valid = await current();
      if (!live.current) return;
      if (!valid) setError(stale);
      else if (!value.trim()) setError('El comando no devolvió texto para insertar.');
      else setResult(value);
    } catch (cause) {
      if (live.current) {
        setResult('');
        setError(extensionError(cause,'No se pudo confirmar el resultado. Revisa el comando y sus permisos. El borrador sigue intacto.'));
      }
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }

  useLayoutEffect(() => {
    const modal = dialog.current!;
    live.current = true;
    modal.showModal();
    title.current?.focus();
    // Only preview stored instructions automatically. Programs and MCP require an explicit click.
    let active = true;
    if (instructions) queueMicrotask(() => { if (active) void act('review'); });
    return () => { active = false; live.current = false; modal.close(); };
  }, []);
  useLayoutEffect(() => { if (result) resultTitle.current?.focus(); }, [result]);

  return createPortal(<dialog ref={dialog} className="ar-invoke" data-testid="chat-invocation"
    onCancel={event => { event.preventDefault(); close(); }} aria-labelledby={id}>
    <header>
      <span>{slashKind[entry.kind]} · <bdi>{entry.name}</bdi></span>
      <h2 id={id} tabIndex={-1} ref={title} translate="no">/{entry.command}</h2>
      <p><bdi>{entry.description}</bdi></p>
    </header>
    <div className="ar-invoke-body">
      {program && <>
        <p>Este plugin solo transforma el texto de entrada en tu equipo. No accede a archivos, red ni otros procesos.</p>
        <details><summary>Ver código del plugin</summary>
          <pre tabIndex={0} translate="no">{entry.program}</pre></details>
      </>}
      {remote && <>
        <p><strong>Destino</strong> <bdi translate="no">{entry.endpoint}</bdi></p>
        {entry.serverVersion && <p>Versión del servidor · <bdi translate="no">{entry.serverVersion}</bdi></p>}
        <p>{entry.alwaysAllowed
          ? 'Permitir siempre está activo en este perfil. Enviar consulta compartirá estos datos sin otra confirmación. Puedes revocar el permiso en /mcp.'
          : 'Al revisar el envío podrás permitir una consulta o recordar tu permiso para esta herramienta.'}</p>
        <p>Usa solo datos públicos. El servidor puede conservarlos.</p>
        {entry.inputSchema && <details><summary>Ver formato de entrada</summary>
          <pre tabIndex={0}>{JSON.stringify(entry.inputSchema, null, 2)}</pre></details>}
      </>}
      {!instructions && <>
        <label htmlFor={id + '-input'}>{plain ? 'Texto para «' + single + '»' : remote ? 'Argumentos JSON' : 'Texto de entrada'}</label>
        <textarea id={id + '-input'} data-testid="invocation-input" rows={4} value={input}
          aria-describedby={invalid ? id + '-invalid' : undefined} aria-invalid={!!invalid}
          autoComplete="off" spellCheck={false} disabled={busy} onChange={event => {
            setInput(event.target.value); setError(''); setResult('');
          }}/>
        {plain && <button type="button" className="button" disabled={busy}
          onClick={()=>{setInput(payload);setPlain(false);setError('');setResult('');}}>Editar como JSON</button>}
        {invalid && <p role="status" id={id + '-invalid'}>{invalid}</p>}
      </>}
      {busy && <p role="status">{remote && !result ? 'Esperando autorización y respuesta…' : 'Comprobando el comando…'}</p>}
      {error && <p role="alert">{error}</p>}
      {result && <>
        <h3 ref={resultTitle} tabIndex={-1}>{!insert ? 'Resultado' : instructions ? 'Instrucciones y petición' : 'Vista previa del borrador'}</h3>
        <pre tabIndex={0} data-testid="invocation-preview" translate="no">{insert ? draft : result}</pre>
        {insert ? <p>{instructions ? 'Puedes añadir tu petición después de insertar las instrucciones.' :
          'Revisa el texto de la herramienta antes de compartirlo con un modelo.'} El mensaje quedará sin enviar.</p>
          : <p>El resultado se muestra solo aquí. Para usar la herramienta en el chat, escribe <code translate="no">/{entry.command}</code>.</p>}
        {insert && exceeds && <p role="alert">El texto supera el límite de {max} caracteres. El borrador se conserva.</p>}
      </>}
    </div>
    <footer>
      <button type="button" className="button" onClick={close}>Cerrar</button>
      {!instructions && !result && <button type="button" data-testid="invocation-review" className="button primary"
        data-remote-id={remote ? entry.id : undefined} data-remote-revision={remote ? entry.revision : undefined}
        data-remote-project={remote ? projectId ?? '' : undefined} data-remote-field={remote && plain ? single : undefined}
        disabled={busy || !!invalid} onClick={()=>void act('review')}>
        {remote ? (entry.alwaysAllowed ? 'Enviar consulta' : 'Revisar envío') : program ? 'Ejecutar en este equipo' : 'Preparar vista previa'}</button>}
      {insert && result && <button type="button" data-testid="invocation-insert" className="button primary"
        disabled={busy || exceeds} onClick={()=>void act('insert')}>Insertar en el borrador</button>}
    </footer>
  </dialog>, document.body);
}
