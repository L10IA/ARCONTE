import { useEffect, useRef, useState } from 'react';
import type {
  ExtensionCandidate, ExtensionScan, ExtensionScope, LocalExtension, LocalExtensionKind,
} from '../../../../../packages/contracts/src/local-extensions.ts';
import { ExtensionDialog, ScopeDialog, extensionError, formatCount, scopeName, useScopeDirectory } from './local-extension-scope.tsx';
import { ActionIcon } from './icons.tsx';
import { useLiveAnnounce } from './use-live-announce.ts';
import { ExtensionContentDialog } from './local-extension-content.tsx';
import './local-extensions.css';

const labels = { skill: 'skills', plugin: 'plugins' };
const statusLabels = { new: 'Nuevo', current: 'Ya importado', update: 'Actualización' };
const pending: ExtensionScope = { mode: 'pending' };
export interface ExtensionLibraryTarget { kind: LocalExtensionKind; id?: string }

export function extensionSearch(text: string) {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-MX');
}

/** Lo que se marca de entrada. Si no cabe en una revisión, elige la persona: marcarlo todo acababa siempre en un rechazo. */
function preselected(items: readonly ExtensionCandidate[]) {
  const own = items.filter(item => !item.bundled && item.capability !== 'text-v1');
  return own.length > 8 ? [] : own.map(item => item.id);
}

/** Onboarding, Organización y la biblioteca conservan la vista que abrió esta revisión. */
export function LocalExtensionImporter({ onLibrary }: { onLibrary: (target: ExtensionLibraryTarget) => void }) {
  const [target, setTarget] = useState<ExtensionLibraryTarget | null>(null);
  useEffect(() => {
    function open(event: Event) {
      const value: unknown = (event as CustomEvent<unknown>).detail;
      if (value === 'skill' || value === 'plugin') setTarget(current => current ?? { kind: value });
      else if (value && typeof value === 'object' && 'kind' in value && 'id' in value) {
        const { kind, id } = value;
        if ((kind === 'skill' || kind === 'plugin') && typeof id === 'string' && id) setTarget(current => current ?? { kind, id });
      }
    }
    window.addEventListener('arconte:import-local-extension', open);
    return () => window.removeEventListener('arconte:import-local-extension', open);
  }, []);
  return target && <ImportReview kind={target.kind} onlyId={target.id} onClose={() => setTarget(null)}
    onLibrary={next => { setTarget(null); onLibrary(next); }} />;
}

function ImportReview({ kind, onlyId, onClose, onLibrary }: { kind: LocalExtensionKind; onlyId?: string; onClose: () => void; onLibrary: (target: ExtensionLibraryTarget) => void }) {
  const announce = useLiveAnnounce();
  const directory = useScopeDirectory();
  const [scan, setScan] = useState<ExtensionScan | null>(null);
  const [inventory, setInventory] = useState<LocalExtension[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scopes, setScopes] = useState<Record<string, ExtensionScope>>({});
  const [scopeTarget, setScopeTarget] = useState<ExtensionCandidate[] | null>(null);
  const [preview, setPreview] = useState<ExtensionCandidate | null>(null);
  const [text, setText] = useState('');
  const [source, setSource] = useState('');
  const [limit, setLimit] = useState(40);
  const [attempt, setAttempt] = useState(0);
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [addingFolder, setAddingFolder] = useState(false);
  const locked = busy || addingFolder;
  const [folderNotice, setFolderNotice] = useState('');
  const inFlight = useRef(false);
  const [receipt, setReceipt] = useState<{ added: number; updated: number; disabled: number } | null>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    setScanning(true);
    setError('');
    void Promise.all([window.arconte.localExtensions.scan(kind), window.arconte.localExtensions.list()])
      .then(([next, stored]) => {
        if (!current) return;
        const candidates = onlyId ? next.candidates.filter(item => item.id === onlyId) : next.candidates;
        setScan({ ...next, candidates });
        setInventory(stored);
        setSelected(previous => new Set(attempt === 0 ? preselected(candidates.filter(item => item.status === (onlyId ? 'update' : 'new')))
          : candidates.filter(item => item.status !== 'current' && item.capability !== 'text-v1' && previous.has(item.id)).map(item => item.id)));
      }).catch(cause => { if (current) setError(extensionError(cause, 'No se pudieron revisar las ubicaciones locales.')); })
      .finally(() => { if (current) setScanning(false); });
    return () => { current = false; };
  }, [attempt, kind, onlyId]);
  useEffect(() => { if (receipt) receiptHeading.current?.focus(); }, [receipt]);

  const candidates = scan?.candidates ?? [];
  const query = extensionSearch(text.trim());
  const visible = candidates.filter(item => (!source || item.source === source)
    && extensionSearch([item.name, item.source, item.description].join(' ')).includes(query));
  const eligible = visible.filter(item => item.status !== 'current');
  const allSelected = eligible.length > 0 && eligible.every(item => selected.has(item.id));
  const chosen = candidates.filter(item => selected.has(item.id) && item.status !== 'current');
  const newChosen = chosen.filter(item => item.status === 'new');
  const storedById = new Map(inventory.map(item => [item.id, item]));

  function toggleMany(items: ExtensionCandidate[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const item of items) { if (checked) next.add(item.id); else next.delete(item.id); }
      return next;
    });
  }
  async function addFolder() {
    if (inFlight.current || scanning) return;
    inFlight.current = true;
    setAddingFolder(true);
    try {
      const next = await window.arconte.localExtensions.chooseFolder(kind);
      if (!next) return;
      const previousIds = new Set(candidates.map(item => item.id));
      const results = onlyId ? next.candidates.filter(item => item.id === onlyId) : next.candidates;
      const added = results.filter(item => !previousIds.has(item.id));
      setSelected(previous => new Set([
        ...results.filter(item => item.status !== 'current' && item.capability !== 'text-v1' && previous.has(item.id)).map(item => item.id),
        ...preselected(added.filter(item => item.status === (onlyId ? 'update' : 'new')))]));
      setScan({ ...next, candidates: results });
      setError('');
      setFolderNotice(added.length ? formatCount(added.length, 'elemento añadido a la revisión.', 'elementos añadidos a la revisión.')
        : 'La carpeta se revisó. No se encontraron elementos adicionales.');
    } catch (cause) {
      setError(extensionError(cause, 'No se pudo revisar la carpeta elegida.'));
    } finally { inFlight.current = false; setAddingFolder(false); }
  }
  async function persist() {
    if (inFlight.current || scanning || !chosen.length) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await window.arconte.localExtensions.importItems(chosen.map(item => ({
        id: item.id, digest: item.digest, ...(item.status === 'new' ? { scope: scopes[item.id] ?? pending } : {}),
      })));
      const previouslyActive = new Set(chosen.filter(item => storedById.get(item.id)?.enabled).map(item => item.id));
      const disabled = next.filter(item => previouslyActive.has(item.id) && !item.enabled).length;
      setReceipt({ added: newChosen.length, updated: chosen.length - newChosen.length, disabled });
      window.dispatchEvent(new Event('arconte:local-extensions-changed'));
    } catch (cause) {
      setError(extensionError(cause, 'No se pudieron importar los elementos. Vuelve a buscar para revisar cualquier cambio.'));
    } finally { inFlight.current = false; setBusy(false); }
  }
  const mixedScopes = scopeTarget?.some(item => JSON.stringify(scopes[item.id] ?? pending) !== JSON.stringify(scopes[scopeTarget[0]!.id] ?? pending));
  return <>
    <ExtensionDialog title={onlyId ? 'Revisar actualización' : 'Importar ' + labels[kind]} busy={locked} onClose={onClose}
      subtitle={receipt ? undefined : onlyId ? storedById.get(onlyId)?.name : 'Revisa los elementos encontrados en este equipo y elige cuáles traer a ARCONTE.'}
      footer={receipt ? <><button className="button" type="button" onClick={() => onLibrary({ kind, id: chosen.length === 1 ? chosen[0]?.id : undefined })}>Abrir biblioteca</button>
        <button className="button primary" type="button" onClick={onClose}>Listo</button></>
        : <><span className="extension-footer-count">{formatCount(chosen.length, 'seleccionado', 'seleccionados')}</span>
          <button className="button" type="button" disabled={locked} onClick={onClose}>Cancelar</button>
          <button className="button primary" type="button" disabled={locked || scanning || !chosen.length} onClick={() => void persist()}>
            {busy ? 'Importando…' : 'Importar selección'}</button></>}>
      {!receipt && <p className="extension-caption">Un agente debe revisar la selección completa antes de instalar. Elige hasta 8 elementos y 48 000 bytes incluidos los metadatos. Se te pedirá permiso antes de consumir cuota.</p>}
      {!receipt && kind === 'plugin' && <p className="extension-caption">Para importar código de texto v1, elige una carpeta que solo contenga <code translate="no">plugin.json</code>. Revisa el código y selecciona el plugin.</p>}
      {receipt ? <div className="extension-receipt"><ActionIcon name="check" size={28} />
        <div><h3 tabIndex={-1} ref={receiptHeading}>Importación completada</h3>
          {receipt.added > 0 && <p>{formatCount(receipt.added, 'elemento nuevo guardado', 'elementos nuevos guardados')}. Puedes activarlos desde la biblioteca.</p>}
          {receipt.updated > 0 && <p>{formatCount(receipt.updated, 'elemento actualizado', 'elementos actualizados')}. Se conserva el alcance. Vuelve a activar la versión revisada para usarla.</p>}
          {receipt.disabled > 0 && <p>{formatCount(receipt.disabled, 'elemento quedó inactivo', 'elementos quedaron inactivos')} después de la actualización.</p>}
        </div></div> : <>
        {error && <p className="form-error" role="alert">{error}</p>}
        {folderNotice && <p className="extension-notice" role="status" aria-live={announce ? 'polite' : 'off'}>{folderNotice}</p>}
        {scanning && <p role="status" aria-live={announce ? 'polite' : 'off'} className="extension-empty">Buscando {labels[kind]}…</p>}
        {!scanning && <div className="extension-scan-heading">
          <strong>{formatCount(candidates.length, 'elemento encontrado', 'elementos encontrados')}</strong>
          <div className="extension-actions">
            <button className="button" type="button" disabled={locked} onClick={() => void addFolder()}>
              <ActionIcon name="folder" />{addingFolder ? 'Revisando carpeta…' : 'Añadir carpeta'}</button>
            <button className="extension-link" type="button" disabled={locked} onClick={() => { setFolderNotice(''); setAttempt(n => n + 1); }}>
              <ActionIcon name="retry" />Volver a buscar</button></div>
        </div>}
        {(scan?.warnings.length ?? 0) > 0 && <details className="extension-warnings"><summary>Avisos de la búsqueda ({scan!.warnings.length})</summary>
          <ul>{scan!.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        {!scanning && scan && !candidates.length && <p className="extension-empty">{onlyId
          ? 'No se encontró esta instalación en las ubicaciones revisadas.' : 'No se encontraron ' + labels[kind] + ' compatibles en las ubicaciones revisadas.'}</p>}
        {!scanning && candidates.length > 0 && <>
          {!onlyId && <><p className="extension-caption">Los elementos nuevos entran desactivados. Puedes elegir su alcance ahora o después en la biblioteca.</p>
          <div className="extension-filters"><label>Buscar<input type="search" value={text} placeholder="Nombre o descripción" disabled={locked}
            onChange={event => { setText(event.target.value); setLimit(40); }} /></label>
            <label><span id="extension-scan-source">Origen</span><select aria-labelledby="extension-scan-source" value={source} disabled={locked} onChange={event => { setSource(event.target.value); setLimit(40); }}>
              <option value="">Todos los orígenes</option>{[...new Set(candidates.map(item => item.source))].sort().map(value => <option key={value}>{value}</option>)}
            </select></label></div>
          <div className="extension-selection-bar">
            <label className="extension-check"><input type="checkbox" disabled={locked || !eligible.length} checked={allSelected}
              onChange={event => toggleMany(eligible, event.target.checked)} />Seleccionar coincidencias ({eligible.length})</label>
            <button type="button" className="extension-link" disabled={locked || !newChosen.length}
              onClick={() => setScopeTarget(newChosen)}>Asignar alcance a la selección</button></div></>}
          {!visible.length && <p className="extension-empty">Ningún elemento coincide con la búsqueda.</p>}
          <ul className="extension-list" aria-label={'Resultados de ' + labels[kind]}>{visible.slice(0, limit).map(item => {
            const previous = storedById.get(item.id);
            return <li key={item.id} className="extension-row">
              <input type="checkbox" disabled={locked || item.status === 'current'} aria-label={'Importar ' + item.name}
                checked={selected.has(item.id)} onChange={event => toggleMany([item], event.target.checked)} />
              <div className="extension-item"><strong>{item.name}</strong>
                <span className="extension-meta">{item.source} · {item.status === 'update' && previous ? previous.version + ' → ' : ''}{item.version}</span>
                {item.description && <p>{item.description}</p>}
                {item.notice && <small>{item.notice}</small>}
                {item.capability === 'text-v1' && <button type="button" className="extension-link" disabled={locked}
                  aria-label={'Ver código de ' + item.name} onClick={() => setPreview(item)}>Ver código</button>}
                {item.capability === 'instructions' && <button type="button" className="extension-link" disabled={locked}
                  aria-label={'Ver instrucciones de ' + item.name} onClick={() => setPreview(item)}>Ver instrucciones</button>}
              </div>
              <div className="extension-row-end"><span className="extension-tag" data-tone={item.status === 'update' ? 'attention' : 'neutral'}>{statusLabels[item.status]}</span>
                {item.status === 'new'
                  ? <button className="extension-link" type="button" aria-label={'Cambiar alcance de ' + item.name} disabled={locked} onClick={() => setScopeTarget([item])}>
                    <ActionIcon name="folder" />{scopeName(scopes[item.id] ?? pending, directory.snapshot)}</button>
                  : previous && <small>{scopeName(previous.scope, directory.snapshot)}</small>}</div>
            </li>;
          })}</ul>
          {visible.length > limit && <button className="button" type="button" disabled={locked} onClick={() => setLimit(n => n + 40)}>Mostrar más resultados</button>}
        </>}
      </>}
    </ExtensionDialog>
    {preview && <ExtensionContentDialog target={{ source: 'scan', item: preview }} onClose={() => setPreview(null)} />}
    {scopeTarget && <ScopeDialog scope={mixedScopes ? pending : scopes[scopeTarget[0]!.id] ?? pending} directory={directory}
      label={scopeTarget.length === 1 ? scopeTarget[0]!.name : formatCount(scopeTarget.length, 'elemento nuevo', 'elementos nuevos') + (mixedScopes ? ' · Reemplaza sus alcances actuales.' : '')}
      onCancel={() => setScopeTarget(null)} onSave={scope => {
        setScopes(previous => ({ ...previous, ...Object.fromEntries(scopeTarget.map(item => [item.id, scope])) }));
        setScopeTarget(null);
      }} />}
  </>;
}
