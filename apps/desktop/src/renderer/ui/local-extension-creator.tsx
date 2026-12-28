import { useEffect, useId, useRef, useState } from 'react';
import type { ExtensionScope, LocalExtension, LocalExtensionKind } from '../../../../../packages/contracts/src/local-extensions.ts';
import { ExtensionDialog, ScopeDialog, extensionError, scopeName, type useScopeDirectory } from './local-extension-scope.tsx';

const example = '["trim-lines", "nonempty-lines", "unique-lines", "sort-lines"]';

export function ExtensionCreator({ kind, directory, onClose, onCreated }: {
  kind: LocalExtensionKind;
  directory: ReturnType<typeof useScopeDirectory>;
  onClose: () => void;
  onCreated: (id: string, items: LocalExtension[]) => void;
}) {
  const form = useId();
  const warning = useRef<HTMLParagraphElement>(null);
  const installing = useRef(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [code, setCode] = useState('');
  const [program, setProgram] = useState(false);
  const [scope, setScope] = useState<ExtensionScope>({ mode: 'pending' });
  const [choosing, setChoosing] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const skill = kind === 'skill';
  const valid = !!(name.trim() && description.trim() && (program ? code : instructions).trim());
  function cancel() {
    if (name || description || instructions || code || scope.mode !== 'pending') setDiscard(true);
    else onClose();
  }
  useEffect(() => { if (error && !discard) warning.current?.focus(); }, [error, discard]);
  async function install() {
    if (!valid || choosing || discard || installing.current) return;
    installing.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await window.arconte.localExtensions.create({ kind, name, description, scope,
        instructions: program ? code : instructions, ...(program && { capability: 'text-v1' as const }) });
      onCreated(result.id, result.items);
    } catch (cause) {
      setError(extensionError(cause, 'No se pudo confirmar la instalación. Revisa la biblioteca antes de repetirla.'));
    } finally { installing.current = false; setBusy(false); }
  }
  return <>
    <ExtensionDialog title={discard ? '¿Descartar el borrador?' : 'Crear ' + kind} busy={busy}
      subtitle={discard ? undefined : skill ? 'Describe un procedimiento que quieras repetir.' : 'Elige entre instrucciones para el agente y código que transforma texto en tu equipo.'}
      onClose={discard ? () => setDiscard(false) : cancel}
      footer={discard ? <>
        <button type="button" className="button" onClick={onClose}>Descartar</button>
        <button type="button" className="button primary" onClick={() => setDiscard(false)}>Seguir editando</button>
      </> : <>
        <button type="button" className="button" disabled={busy} onClick={cancel}>Cancelar</button>
        <button type="submit" form={form} data-testid="extension-install" className="button primary" disabled={!valid || busy}>
          {busy ? 'Instalando…' : 'Instalar ' + kind}</button>
      </>}>
      {discard ? <p>Perderás los datos que escribiste y el alcance elegido.</p> :
        <form id={form} className="extension-creator" onSubmit={e => { e.preventDefault(); void install(); }}>
          {error && <p ref={warning} tabIndex={-1} className="form-error" role="alert">{error}</p>}
          {!skill && <label>Tipo de plugin
            <select data-testid="extension-type" value={program ? 'text-v1' : 'instructions'} disabled={busy}
              onChange={e => { setProgram(e.target.value === 'text-v1'); setError(''); }}>
              <option value="instructions">Instrucciones para el agente</option>
              <option value="text-v1">Código de texto v1 · Ejecución local</option>
            </select></label>}
          <label>Nombre
            <input required value={name} maxLength={160} disabled={busy} autoComplete="off"
              placeholder={skill ? 'Resumen de reunión' : program ? 'Ordenar lista' : 'Guía editorial'} onChange={e => setName(e.target.value)} /></label>
          <label>Descripción
            <input required value={description} maxLength={800} disabled={busy} autoComplete="off"
              placeholder={skill ? 'Para convertir notas en acuerdos.' : program ? 'Ordena las líneas y quita duplicados.' : 'Para revisar artículos antes de publicarlos.'}
              onChange={e => setDescription(e.target.value)} /></label>
          {program ? <>
            <label className="extension-editor">Código JSON
              <textarea required rows={5} spellCheck={false} disabled={busy} value={code} translate="no"
                placeholder={example} data-testid="extension-program" onChange={e => setCode(e.target.value)} /></label>
            <div className="extension-actions">
              <button type="button" className="extension-link" disabled={busy || !!code}
                onClick={() => setCode(example)}>Usar ejemplo de lista sin duplicados</button>
            </div>
            <p>El plugin solo lee el texto que le das en el chat con /. No accede a archivos, procesos ni red. Ejecútalo y revisa el resultado antes de insertarlo.</p>
            <details><summary>Pasos y límites</summary>
              <p>Combina hasta 16 pasos en una lista JSON. Usa hasta 128 caracteres por literal y 4000 por transformación. Tiempo máximo de 50 ms.</p>
              <pre className="extension-instructions" translate="no">{'["trim", "lower", "upper"]\n' + example +
                '\n[["replace", "A", "B"], ["prepend", "• "], ["append", "."]]'}</pre>
            </details>
          </> : <label className="extension-editor">Instrucciones
            <textarea required rows={6} spellCheck={false} disabled={busy} value={instructions}
              placeholder={skill ? 'Enumera los acuerdos, los responsables y las fechas. Indica qué datos faltan.' :
                'Revisa los títulos y las fuentes. Señala las afirmaciones sin respaldo y sugiere una redacción más clara.'}
              onChange={e => setInstructions(e.target.value)} /></label>}
          <p>Evita datos privados. Un agente debe revisar el contenido completo antes de instalarlo. La revisión admite 48 000 bytes con los metadatos y consume cuota. Al activarlo podrás usarlo desde / en el chat.</p>
          <div className="extension-actions">
            <button type="button" className="button" disabled={busy} onClick={() => setChoosing(true)}>Configurar alcance</button>
            <span role="status">{scopeName(scope, directory.snapshot)}</span>
          </div>
          <p>{scope.mode === 'pending' ? 'Podrás elegir el alcance al activar.' : 'La activación se hace por separado en la biblioteca.'}</p>
        </form>}
    </ExtensionDialog>
    {choosing && <ScopeDialog scope={scope} directory={directory} label={name.trim() || 'Crear ' + kind}
      onSave={value => { setScope(value); setChoosing(false); }} onCancel={() => setChoosing(false)} />}
  </>;
}
