import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExtensionManagement, ExtensionScope, LocalExtension, LocalExtensionKind } from '../../../../../packages/contracts/src/local-extensions.ts';
import { ActionIcon } from '../ui/icons.tsx';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { ExtensionContentDialog } from '../ui/local-extension-content.tsx';
import { ExtensionCreator } from '../ui/local-extension-creator.tsx';
import { openLocalExtensionImporter } from '../ui/local-extension-entry.ts';
import { extensionSearch, type ExtensionLibraryTarget } from '../ui/local-extension-importer.tsx';
import { ExtensionDialog, ScopeDialog, extensionError, formatCount, matchesDestination, scopeName, useScopeDirectory } from '../ui/local-extension-scope.tsx';

type Draft = { items: LocalExtension[]; action: 'scope' | 'enable' | 'remove' | 'rollback'; digest?: string; version?: string };
const titles = { skill: 'Skills', plugin: 'Plugins' };
const pending: ExtensionScope = { mode: 'pending' };

function status(item: LocalExtension) {
  if (item.capability === 'catalog') return 'Solo catálogo';
  if (item.enabled) return 'Activo';
  return item.scope.mode === 'pending' ? 'Por asignar' : 'Inactivo';
}

export function LocalExtensionLibrary({ initial }: { initial?: ExtensionLibraryTarget }) {
  const announce = useLiveAnnounce();
  const directory = useScopeDirectory();
  const [items, setItems] = useState<LocalExtension[]>([]);
  const [kind, setKind] = useState<LocalExtensionKind>(initial?.kind ?? 'skill');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [text, setText] = useState('');
  const [state, setState] = useState('');
  const [place, setPlace] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState(initial?.id ?? '');
  const [limit, setLimit] = useState(40);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [creating, setCreating] = useState(false);
  const [content, setContent] = useState<{ item: LocalExtension; edit: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const request = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailRow = useRef<HTMLButtonElement>(null);
  const revealed = useRef(false);

  const refresh = useCallback(async (keepError = false) => {
    const ticket = ++request.current;
    if (!keepError) setError('');
    try {
      const next = await window.arconte.localExtensions.list();
      if (ticket !== request.current) return;
      setItems(next);
      setChecked(current => new Set(next.filter(item => current.has(item.id)).map(item => item.id)));
      setReady(true);
    } catch (cause) {
      if (ticket !== request.current) return;
      setReady(true);
      setError(extensionError(cause, 'No se pudo leer la biblioteca.'));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const changed = () => { void refresh(); setNotice('Biblioteca actualizada.'); };
    window.addEventListener('arconte:local-extensions-changed', changed);
    return () => { ++request.current; window.removeEventListener('arconte:local-extensions-changed', changed); };
  }, [refresh]);
  useEffect(() => {
    if (!initial?.id || revealed.current || !ready) return;
    const index = items.filter(item => item.kind === initial.kind).findIndex(item => item.id === initial.id);
    if (index >= limit) { setLimit(index + 1); return; }
    revealed.current = true;
    detailRow.current?.focus();
  }, [initial, items, limit, ready]);
  const graph = directory.snapshot;
  const query = extensionSearch(text.trim());
  const inTab = items.filter(item => item.kind === kind);
  const visible = inTab.filter(item => (!state || status(item) === state)
    && matchesDestination(item.scope, place, graph) && extensionSearch([item.name, item.source, item.description].join(' ')).includes(query));
  const chosen = visible.filter(item => checked.has(item.id));
  const detail = visible.find(item => item.id === openId);
  const targets = (graph?.entities ?? []).filter(entity => !entity.archivedAt);
  function clearSelection() { setChecked(new Set()); setLimit(40); }
  function created(id: string, next: LocalExtension[]) {
    ++request.current;
    const rows = next.filter(item => item.kind === kind);
    const index = rows.findIndex(item => item.id === id);
    setItems(next);
    setChecked(new Set());
    setText(''); setState(''); setPlace('');
    setLimit(Math.max(40, index + 1));
    setCreating(false);
    setOpenId(id);
    setNotice(kind === 'skill' ? 'Skill instalada e inactiva. Puedes activarla en sus detalles.' :
      'Plugin instalado e inactivo. Puedes activarlo en sus detalles.');
    requestAnimationFrame(() => detailRow.current?.focus());
  }
  function begin(input: Draft) { setError(''); setActionError(''); setNotice(''); setDraft(input); }
  function cancel() { setActionError(''); setDraft(null); }
  function toggle(ids: string[], value: boolean) {
    setChecked(previous => {
      const next = new Set(previous);
      for (const id of ids) { if (value) next.add(id); else next.delete(id); }
      return next;
    });
  }
  async function manage(action: ExtensionManagement['action'], selected: LocalExtension[], options: { scope?: ExtensionScope; digest?: string } = {}) {
    if (!selected.length || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setActionError('');
    ++request.current;
    try {
      const next = await window.arconte.localExtensions.manage({
        action, items: selected.map(({ id, revision }) => ({ id, revision })), ...options,
      });
      setItems(next);
      const count = selected.length;
      const message = { enable: ['elemento activado', 'elementos activados'], disable: ['elemento desactivado', 'elementos desactivados'],
        scope: ['alcance actualizado', 'alcances actualizados'], remove: ['elemento quitado', 'elementos quitados'],
        rollback: ['versión restaurada', 'versiones restauradas'] } as const;
      setNotice(formatCount(count, message[action][0], message[action][1]) + '.');
      setDraft(null);
      setChecked(new Set());
      if (action === 'remove') { setOpenId(''); requestAnimationFrame(() => heading.current?.focus()); }
    } catch (cause) {
      const detail = extensionError(cause, 'No se pudo guardar el cambio en la biblioteca.');
      if (draft) setActionError(detail); else setError(detail);
      // Los borradores conservan la revisión original hasta que el usuario los vuelva a abrir.
      void refresh(true);
    } finally { inFlight.current = false; setBusy(false); }
  }
  function activate(selected: LocalExtension[]) {
    if (selected.some(item => item.scope.mode === 'pending')) begin({ action: 'enable', items: selected });
    else void manage('enable', selected);
  }
  const canEnable = chosen.length > 0 && chosen.every(item => item.capability !== 'catalog') && chosen.some(item => !item.enabled);
  const sameScope = draft?.items.every(item => JSON.stringify(item.scope) === JSON.stringify(draft.items[0]!.scope));
  return <section className="extension-library" aria-labelledby="extension-library-title">
    <header className="extension-library-heading">
      <div><h2 ref={heading} tabIndex={-1} id="extension-library-title">Skills y plugins</h2>
        <p>Crea o importa instrucciones y plugins de código de texto. Elige dónde puede usarlos ARCONTE.</p></div>
      <div className="extension-actions">
        <button type="button" className="button primary" data-testid="extension-create" disabled={busy || !ready}
          onClick={() => { setNotice(''); setError(''); setCreating(true); }}><ActionIcon name="plus" />Crear {kind}</button>
        <button type="button" className="button" disabled={busy} onClick={() => openLocalExtensionImporter(kind)}><ActionIcon name="download" />Importar {titles[kind].toLowerCase()}</button>
      </div>
    </header>
    <div className="extension-switch" role="group" aria-label="Tipo de extensión">
      {(['skill', 'plugin'] as const).map(value => <button type="button" key={value} aria-pressed={kind === value}
        onClick={() => { setKind(value); setText(''); setState(''); setPlace(''); clearSelection(); setOpenId(''); setNotice(''); }}>
        {titles[value]} <span>{items.filter(item => item.kind === value).length}</span></button>)}
    </div>
    {error && <div className="form-error" role="alert">{error} <button className="extension-link" type="button" onClick={() => void refresh()}>Recargar biblioteca</button></div>}
    <p className={notice ? 'extension-notice' : 'visually-hidden'} role="status" aria-live={announce ? 'polite' : 'off'}>{notice}</p>
    {!ready && <p role="status" className="extension-empty">Cargando biblioteca…</p>}
    {ready && inTab.length === 0 && !error && <div className="extension-empty extension-first"><ActionIcon name={kind === 'skill' ? 'folder' : 'link'} size={27} />
      <h3>Aún no has importado {titles[kind].toLowerCase()}</h3><p>Usa «Crear {kind}» para escribir instrucciones o «Importar {titles[kind].toLowerCase()}» para revisar lo que ya tienes en este equipo.</p></div>}
    {inTab.length > 0 && <>
      <div className="extension-filters"><label>Buscar en la biblioteca<input type="search" value={text} placeholder="Nombre, descripción u origen"
        onChange={event => { setText(event.target.value); clearSelection(); }} /></label>
        <label><span id="extension-filter-state">Estado</span><select aria-labelledby="extension-filter-state" value={state} onChange={event => { setState(event.target.value); clearSelection(); }}>
          <option value="">Todos</option>{['Activo', 'Inactivo', 'Por asignar', 'Solo catálogo'].map(value => <option key={value}>{value}</option>)}</select></label>
        <label><span id="extension-filter-scope">Alcance</span><select aria-labelledby="extension-filter-scope" value={place} onChange={event => { setPlace(event.target.value); clearSelection(); }}>
          <option value="">Todos</option><option value="global">En todo ARCONTE</option><option value="pending">Por asignar</option>
          {(['organization', 'project'] as const).map((type, index) =>
            <optgroup key={type} label={index ? 'Proyectos' : 'Organizaciones'}>{targets.filter(e => e.kind === type).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>)}
        </select></label>
      </div>
      {directory.error && <p className="form-error" role="alert">{directory.error} <button className="extension-link" type="button" onClick={directory.retry}>Recargar destinos</button></p>}
      {visible.length === 0 ? <div className="extension-empty"><p>Ningún elemento coincide con los filtros.</p>
        <button className="extension-link" type="button" onClick={() => { setText(''); setState(''); setPlace(''); clearSelection(); }}>Limpiar filtros</button></div>
        : <>
          <div className="extension-selection-bar"><label className="extension-check"><input type="checkbox" disabled={busy}
            checked={chosen.length === visible.length} onChange={event => toggle(visible.map(item => item.id), event.target.checked)} />
            Seleccionar coincidencias ({visible.length})</label>
            {!!chosen.length && <span aria-live={announce ? 'polite' : 'off'}>{formatCount(chosen.length, 'seleccionado', 'seleccionados')}</span>}</div>
          {chosen.length > 0 && <div className="extension-actions" role="group" aria-label="Acciones de la selección">
            <button className="button" type="button" disabled={busy} onClick={() => begin({ items: chosen, action: 'scope' })}><ActionIcon name="folder" />Cambiar alcance</button>
            <button className="button" type="button" disabled={busy || !canEnable} onClick={() => activate(chosen)}>Activar</button>
            <button className="button" type="button" disabled={busy || !chosen.some(item => item.enabled)} onClick={() => void manage('disable', chosen)}>Desactivar</button>
            <button className="extension-link" type="button" disabled={busy} onClick={() => begin({ items: chosen, action: 'remove' })}>Quitar</button>
          </div>}
          <ul className="extension-list" aria-label={'Biblioteca de ' + titles[kind].toLowerCase()}>{visible.slice(0, limit).map(item =>
            <li key={item.id} className={'extension-row' + (detail?.id === item.id ? ' is-selected' : '')}>
              <input type="checkbox" disabled={busy} aria-label={'Seleccionar ' + item.name} checked={checked.has(item.id)} onChange={event => toggle([item.id], event.target.checked)} />
              <div className="extension-item"><button className="extension-name" type="button" aria-expanded={detail?.id === item.id} ref={openId === item.id ? detailRow : undefined}
                aria-controls={detail?.id === item.id ? 'extension-detail' : undefined} onClick={() => setOpenId(detail?.id === item.id ? '' : item.id)}>
                {item.name}</button>
                <span className="extension-meta">{item.source} · {item.version}{item.capability === 'text-v1' && ' · Código de texto v1'}</span></div>
              <div className="extension-row-end"><span className="extension-tag" data-tone={item.enabled ? 'active' : item.scope.mode === 'pending' ? 'attention' : 'neutral'}>{status(item)}</span>
                <button className="extension-link" type="button" aria-label={'Cambiar alcance de ' + item.name} disabled={busy}
                  onClick={() => begin({ action: 'scope', items: [item] })}><ActionIcon name="folder" />{scopeName(item.scope, graph)}</button></div>
              {detail?.id === item.id && <div className="extension-detail" id="extension-detail" role="region" aria-label={'Detalles de ' + item.name}>
                {item.description && <p>{item.description}</p>}
                {item.notice && <p className="extension-note"><ActionIcon name="info" />{item.notice}</p>}
                {item.capability === 'catalog' && !item.notice && <p>Esta ficha está disponible en la biblioteca. El cliente de origen gestiona la ejecución.</p>}
                <div className="extension-actions">
                  {item.capability !== 'catalog' && <button className="button" type="button" disabled={busy} onClick={() => setContent({ item, edit: false })}>{item.capability === 'text-v1' ? 'Ver código' : 'Ver instrucciones'}</button>}
                  {(item.kind === 'skill' || item.authored) && item.capability !== 'catalog' && <button type="button" className="button" disabled={busy}
                    onClick={() => setContent({ item, edit: true })}><ActionIcon name="rename" />Editar copia</button>}
                  {item.capability !== 'catalog' && <button className="button primary" type="button" disabled={busy}
                    onClick={() => item.enabled ? void manage('disable', [item]) : activate([item])}>{item.enabled ? 'Desactivar' : 'Activar'} {item.kind}</button>}
                  {!item.authored && <button type="button" className="button" disabled={busy} onClick={() => openLocalExtensionImporter(kind, item.id)}><ActionIcon name="retry" />Revisar actualizaciones</button>}
                  <button type="button" className="extension-link" disabled={busy} onClick={() => begin({ action: 'remove', items: [item] })}>Quitar de la biblioteca</button></div>
                {item.versions.some(version => version.digest !== item.digest) && <details><summary>Versiones guardadas</summary>
                  <ul className="extension-versions">{item.versions.filter(v => v.digest !== item.digest).map(version =>
                    <li key={version.digest}><span>{version.version} <small>· {version.digest.slice(0, 8)}</small></span>
                      <button className="extension-link" type="button" disabled={busy} onClick={() => begin({ action: 'rollback', items: [item], ...version })}>Restaurar versión</button></li>)}</ul></details>}
              </div>}
            </li>)}</ul>
          {visible.length > limit && <button type="button" className="button" onClick={() => setLimit(n => n + 40)}>Mostrar más elementos</button>}
        </>}
    </>}
    {creating && <ExtensionCreator kind={kind} directory={directory} onClose={() => setCreating(false)} onCreated={created} />}
    {content && <ExtensionContentDialog target={{ source: 'library', item: content.item }} edit={content.edit} onClose={() => setContent(null)}
      onSaved={next => { ++request.current; setItems(next); setNotice('Versión editada guardada en la biblioteca. Actívala para usarla desde el chat.'); setContent(null); }} />}
    {draft && (draft.action === 'scope' || draft.action === 'enable') && <ScopeDialog directory={directory} busy={busy} error={actionError}
      scope={sameScope ? draft.items[0]!.scope : pending} requireScope={draft.action === 'enable'}
      label={draft.items.length === 1 ? draft.items[0]!.name : formatCount(draft.items.length, 'elemento', 'elementos') + ' · El alcance elegido se aplicará a toda la selección.'}
      onCancel={cancel} onSave={scope => void manage(draft.action === 'enable' ? 'enable' : 'scope', draft.items, { scope })} />}
    {draft && (draft.action === 'remove' || draft.action === 'rollback') && <ExtensionDialog compact busy={busy} onClose={cancel}
      title={draft.action === 'remove' ? 'Quitar de la biblioteca' : 'Restaurar versión'}
      subtitle={draft.items.length === 1 ? draft.items[0]!.name : formatCount(draft.items.length, 'elemento seleccionado', 'elementos seleccionados')}
      footer={<><button className="button" type="button" disabled={busy} onClick={cancel}>Cancelar</button>
        <button className="button primary" type="button" disabled={busy} onClick={() => void manage(draft.action, draft.items, draft.digest ? { digest: draft.digest } : {})}>
          {busy ? 'Guardando…' : draft.action === 'remove' ? 'Confirmar y quitar' : 'Restaurar'}</button></>}>
      <p>{draft.action === 'remove' ? 'Se quitarán las copias y versiones guardadas en ARCONTE. Las extensiones creadas aquí no tienen una copia externa.'
        : 'Se usará la versión ' + draft.version + ' guardada en esta biblioteca.'}</p>
      {actionError && <p role="alert" className="form-error">{actionError}</p>}
    </ExtensionDialog>}
  </section>;
}
