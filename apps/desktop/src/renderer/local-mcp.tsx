import { useEffect, useId, useRef, useState } from 'react';
import type { LocalServer } from '../../../../packages/contracts/src/local-mcp.ts';
import { ActionIcon } from './ui/icons.tsx';
import './local-mcp.css';
import { RemoteMcpPanel } from './remote-mcp-panel.tsx';
import { extensionError } from './ui/local-extension-scope.tsx';

type Draft = Pick<LocalServer, 'name' | 'description' | 'template'> & Partial<Pick<LocalServer, 'id' | 'revision'>>;
const empty: Draft = { name: '', description: '', template: '' };
/** Marker in stored templates. People see and type `marker`, in the interface language.
 * The trailing space gives it its own entry in the English catalog. */
const storedMarker = '{{texto}}';
const marker = '{{texto}} '.trim();
const shown = (template: string) => template.replaceAll(storedMarker, marker);
const stored = (template: string) => template.replaceAll(marker, storedMarker);
const limit = 24;
const example: Draft = {
  name: 'resumen_notas',
  description: 'Prepara una solicitud de resumen a partir de mis notas.',
  template: 'Resume estas notas en tres puntos y destaca los próximos pasos.\n\n{{texto}}',
};
const errors = {
  load: 'No se pudo leer la lista local. Vuelve a cargarla.',
  save: 'No se pudo guardar. Comprueba el nombre y la plantilla. Evita rutas privadas, datos sensibles y código.',
  toggle: 'No se pudo cambiar el estado. Actualiza la lista antes de continuar.',
  remove: 'No se pudo quitar el servidor. Actualiza la lista para comprobar su estado.',
  call: 'No se pudo probar. Revisa los datos de entrada y comprueba que el servidor siga activo.',
  insert: 'No se pudo insertar. Comprueba el espacio del borrador y vuelve a probar el servidor.',
  export: 'No se pudo exportar. Elige un archivo nuevo en una carpeta donde puedas escribir.',
};
type Operation = keyof typeof errors;

export function LocalMcpPanel({ close, insert, initialServer, initialAddress }: {
  close: () => void; insert?: (text: string) => void;
  initialServer?: string; initialAddress?: string;
}) {
  const uid = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const cancelRemove = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const output = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const alive = useRef(false);
  const ticket = useRef(0);
  const lock = useRef(false);
  const [servers, setServers] = useState<LocalServer[]>([]);
  const [activeId, setActiveId] = useState(initialServer ?? '');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [input, setInput] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState<Operation | null>('load');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [remote, setRemote] = useState(initialAddress !== undefined);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const server = servers.find(item => item.id === activeId);
  const locked = !!pending;
  const matches = draft ? draft.template.split(marker).length - 1 : 0;
  const length = draft ? stored(draft.template).length : 0;
  const invalidTemplate = matches > 1 || length > 4000;
  const takesInput = server?.template.includes(storedMarker);
  const badName = !!draft && !/^[a-z][a-z0-9_-]{0,47}$/.test(draft.name);
  const duplicate = !!draft && servers.some(s => s.id !== draft.id && s.name === draft.name);
  const invalid = !!draft && (badName || duplicate || !draft.description.trim() || !draft.template.trim() || invalidTemplate);
  const canNew = !locked && !removing && servers.length < limit && !draft;

  function focus(ref: { current: HTMLElement | null }) {
    requestAnimationFrame(() => { if (alive.current) ref.current?.focus(); });
  }
  function clearFeedback() { setError(''); setStatus(''); }
  function select(next?: LocalServer) {
    clearFeedback();
    setActiveId(next?.id ?? '');
    setDraft(next ? null : empty);
    setRemoving(false);
    setInput('');
    setResult(null);
    focus(next ? title : nameField);
  }
  function edit(current?: LocalServer) {
    clearFeedback();
    setResult(null);
    setRemoving(false);
    setDraft(current ? { id: current.id, revision: current.revision, name: current.name,
      description: current.description, template: shown(current.template) } : empty);
    focus(nameField);
  }
  function dismiss() {
    if (remoteBusy || (lock.current && pending !== 'load')) return;
    if (removing) { setRemoving(false); focus(removeButton); return; }
    close();
  }
  function addMarker() {
    if (!draft || !body.current || locked || matches) return;
    const { selectionStart: start, selectionEnd: end } = body.current;
    const next = draft.template.slice(0, start) + marker + draft.template.slice(end);
    if (stored(next).length > 4000) { setError('Deja espacio para el marcador en la plantilla.'); return; }
    clearFeedback();
    setDraft({ ...draft, template: next });
    requestAnimationFrame(() => {
      body.current?.focus();
      body.current?.setSelectionRange(start + marker.length, start + marker.length);
    });
  }

  async function run(op: Operation) {
    if (lock.current || !alive.current) return;
    lock.current = true;
    const generation = ++ticket.current;
    const current = () => alive.current && generation === ticket.current;
    setPending(op);
    clearFeedback();
    try {
      const api = window.arconte.localMcp;
      if (op === 'load') {
        const list = await api.list();
        if (!current()) return;
        setServers(list);
        select(list.find(s => s.id === activeId) ?? (initialServer ? undefined : list[0]));
      } else if (op === 'save') {
        if (!draft || invalid) return;
        const saved = await api.install({ ...draft, template: stored(draft.template) });
        if (!current()) return;
        setServers(draft.id ? servers.map(s => s.id === saved.id ? saved : s) : [saved, ...servers]);
        select(saved);
        setStatus(draft.id ? 'Cambios guardados.' : 'Servidor instalado en ARCONTE.');
      } else if (server && !draft) {
        const { id, revision, enabled } = server;
        if (op === 'toggle') {
          const updated = await api.enable(id, revision, !enabled);
          if (!current()) return;
          setServers(servers.map(s => s.id === id ? updated : s));
          select(updated);
          setStatus(updated.enabled ? 'Servidor activado.' : 'Servidor desactivado.');
        } else if (op === 'remove' && removing) {
          await api.remove(id, revision);
          if (!current()) return;
          const next = servers.filter(s => s.id !== id);
          setServers(next);
          select(next[0]);
          setStatus('Servidor retirado de ARCONTE.');
        } else if (enabled && op === 'call') {
          setResult(null);
          const text = await api.call(id, revision, takesInput ? input : '');
          if (!current()) return;
          setResult(text);
          setStatus('Prueba local completada.');
          focus(output);
        } else if (enabled && op === 'insert' && result && insert) {
          const list = await api.list();
          if (!current()) return;
          if (!list.some(s => s.id === id && s.enabled && s.revision === revision)) {
            setServers(list);
            select(list.find(s => s.id === id) ?? list[0]);
            setError('El servidor cambió. Revisa la versión actual y vuelve a probarla.');
            return;
          }
          insert(result);
          close();
        } else if (enabled && op === 'export') {
          const exported = await api.exportServer(id, revision);
          if (current()) setStatus(exported ? 'Servidor exportado. Puedes ejecutarlo con Node.js.' : 'Exportación cancelada.');
        }
      }
    } catch (cause) {
      if (current()) { setError(extensionError(cause,errors[op])); focus(alert); }
    } finally {
      if (current()) { lock.current = false; setPending(null); }
    }
  }

  useEffect(() => {
    const dialog = modal.current!;
    alive.current = true;
    dialog.showModal();
    const initial = ++ticket.current;
    queueMicrotask(() => { if (ticket.current === initial) void run('load'); });
    return () => { alive.current = false; ++ticket.current; dialog.close(); };
  }, []);

  const blocked = locked || !!draft || removing;
  const toggle = (current: LocalServer) => <button className="button" type="button" data-testid="mcp-enable"
    disabled={locked} onClick={() => void run('toggle')}>{current.enabled ? 'Desactivar' : 'Activar'}</button>;

  return <dialog className="mcp-local" data-testid="local-mcp" ref={modal} aria-labelledby={uid + '-heading'}
    onCancel={e => { e.preventDefault(); dismiss(); }} onKeyDown={e => e.stopPropagation()}>
    <header className="mcp-local-head">
      <div className="mcp-local-line mcp-source-switch">
        <h2 id={uid + '-heading'}>{remote ? 'Servidores MCP externos' : 'Servidores MCP locales'}</h2>
        <button className="button" type="button" disabled={locked || removing || remoteBusy}
          data-testid="mcp-source" onClick={() => setRemote(!remote)}>
          {remote ? 'Volver a servidores locales' : 'Conectar servidor HTTPS'}
        </button>
      </div>
      <button className="button" type="button" aria-label="Cerrar" disabled={remoteBusy || (locked && pending !== 'load')}
        onClick={dismiss}><ActionIcon name="close" size={18}/></button>
    </header>
    {remote ? <RemoteMcpPanel onBusyChange={setRemoteBusy} initialAddress={initialAddress}/> : <div className="mcp-local-grid">
      <aside aria-label="Servidores instalados">
        <div className="mcp-local-line">
          <strong>Instalados · {servers.length}/{limit}</strong>
          <button className="button" type="button" data-testid="mcp-new" disabled={!canNew}
            onClick={() => edit()}><ActionIcon name="plus"/>Nuevo</button>
        </div>
        {servers.length > 0 && <>
          <ul>{servers.map(item => <li key={item.id}><button type="button" disabled={blocked}
            aria-pressed={item.id === activeId} onClick={() => select(item)}>
            <strong>{item.name}</strong><span>{item.enabled ? 'Activo' : 'Desactivado'}</span>
          </button></li>)}</ul>
          <select className="mcp-local-switch" aria-label="Servidor instalado" disabled={blocked}
            value={activeId} onChange={e => select(servers.find(s => s.id === e.target.value))}>
            {servers.map(s => <option value={s.id} key={s.id}>{s.name} · {s.enabled ? 'Activo' : 'Desactivado'}</option>)}
          </select>
        </>}
        {servers.length === limit && <p>Para crear otro, quita uno de los instalados.</p>}
        <p className="mcp-local-guide">Cada servidor ofrece una herramienta que da formato a texto. Funciona en este equipo, sin red ni scripts externos.</p>
      </aside>

      <section className="mcp-local-body" aria-label="Configuración de servidor">
        <div role="status" aria-live="polite">{pending === 'load' ? 'Leyendo servidores locales…'
          : pending === 'export' ? 'Elige dónde guardar el servidor…' : locked ? 'Procesando…' : status}</div>
        {error && <div role="alert" ref={alert} tabIndex={-1} className="mcp-local-message">
          <p>{error}</p>
          {!draft && <button type="button" className="button" disabled={locked} onClick={() => void run('load')}>Actualizar lista</button>}
        </div>}
        {draft ? <>
          <div className="mcp-local-line">
            <h3>{draft.id ? 'Editar servidor' : 'Crear servidor'}</h3>
            {!draft.id && !draft.name && !draft.description && !draft.template &&
              <button className="button" type="button" disabled={locked}
                onClick={() => { setDraft(example); focus(nameField); }}>Usar ejemplo</button>}
          </div>
          <label>Nombre de la herramienta
            <input ref={nameField} data-testid="mcp-name" spellCheck={false} autoComplete="off" maxLength={48}
              placeholder="resumen_notas" value={draft.name} disabled={locked} aria-describedby={uid + '-name'}
              aria-invalid={!!draft.name && (badName || duplicate)}
              onChange={e => { clearFeedback(); setDraft({ ...draft, name: e.target.value }); }}/>
          </label>
          <p id={uid + '-name'} className={duplicate || (draft.name && badName) ? 'mcp-local-error' : ''}>{duplicate
            ? 'Ya tienes una herramienta con este nombre.' : 'Empieza por una letra de la a a la z. Usa minúsculas, números, guiones o guiones bajos.'}</p>
          <label>Descripción
            <input data-testid="mcp-description" autoComplete="off" maxLength={240} placeholder="Explica para qué sirve"
              disabled={locked} value={draft.description} onChange={e => { clearFeedback(); setDraft({ ...draft, description: e.target.value }); }}/>
          </label>
          <label>Plantilla
            <textarea ref={body} data-testid="mcp-template" rows={5} value={draft.template} maxLength={4000}
              disabled={locked} aria-describedby={uid + '-marker'} aria-invalid={invalidTemplate}
              placeholder={'Resume estas notas en tres puntos.\n\n' + marker}
              onChange={e => { clearFeedback(); setDraft({ ...draft, template: e.target.value }); }}/>
          </label>
          <div className="mcp-local-line">
            <button type="button" className="button" disabled={locked || !!matches} onClick={addMarker}>Insertar {marker}</button>
            <span>{length}/4000</span>
          </div>
          <p id={uid + '-marker'} className={invalidTemplate ? 'mcp-local-error' : ''}>{length > 4000 ? 'Deja espacio para el marcador en la plantilla.' : matches > 1
            ? 'La plantilla solo admite un marcador.' : 'Donde pongas ' + marker + ' aparecerá tu entrada. Sin marcador se usa texto fijo.'}</p>
          <p>Antes de guardar, un agente revisará la plantilla. Puede consumir cuota. Evita datos privados. {draft.id ? 'Al editar, quedará desactivado hasta que lo actives.' : 'Al instalar, el servidor quedará activo en ARCONTE.'}</p>
          <div className="mcp-local-actions">
            <button className="button" type="button" disabled={locked}
              onClick={() => server ? select(server) : close()}>Cancelar</button>
            <button type="button" className="button primary" data-testid="mcp-install" disabled={locked || invalid}
              onClick={() => void run('save')}>{draft.id ? 'Guardar cambios' : 'Instalar'}</button>
          </div>
        </> : server && (removing ? <>
          <h3>¿Quitar «{server.name}»?</h3>
          <p>Se eliminará esta plantilla de ARCONTE. Las copias que hayas exportado seguirán funcionando.</p>
          <div className="mcp-local-actions">
            <button className="button" type="button" disabled={locked} ref={cancelRemove} onClick={dismiss}>Cancelar</button>
            <button type="button" className="button mcp-local-danger" data-testid="mcp-confirm-remove"
              disabled={locked} onClick={() => void run('remove')}>Quitar de ARCONTE</button>
          </div>
        </> : <>
          <h3 tabIndex={-1} ref={title}>{server.name}</h3>
          <p>{server.description}</p>
          <div className="mcp-local-actions">
            {toggle(server)}
            <button type="button" className="button" data-testid="mcp-edit" disabled={locked} onClick={() => edit(server)}>Editar</button>
            <button type="button" className="button" data-testid="mcp-remove" disabled={locked} ref={removeButton}
              onClick={() => { clearFeedback(); setRemoving(true); focus(cancelRemove); }}>Quitar</button>
          </div>
          <details key={server.revision}><summary>Ver plantilla</summary><pre>{shown(server.template)}</pre></details>
          {server.enabled ? <>
            {takesInput && <label>Texto de prueba
              <textarea rows={3} data-testid="mcp-input" value={input} maxLength={4000} disabled={locked}
                placeholder="Escribe una entrada de ejemplo" onChange={e => { clearFeedback(); setInput(e.target.value); setResult(null); }}/>
            </label>}
            <div className="mcp-local-actions">
              <button type="button" className="button primary" data-testid="mcp-call" disabled={locked}
                onClick={() => void run('call')}><ActionIcon name="play"/>Probar</button>
              <span>Sin envíos ni consumo de tokens</span>
            </div>
            {result !== null && <div className="mcp-local-result">
              <h4 ref={output} tabIndex={-1}>Resultado</h4>
              <pre data-testid="mcp-result">{result}</pre>
              {insert && <><button type="button" className="button" data-testid="mcp-insert" disabled={locked || !result.trim()}
                onClick={() => void run('insert')}><ActionIcon name="plus"/>Insertar en borrador</button>
              <p>Podrás revisarlo antes de enviarlo.</p></>}
            </div>}
            <div className="mcp-local-export">
              <h4>Usar en otro cliente MCP</h4>
              <p>Guarda un archivo .mjs con la plantilla para Node.js por entrada y salida estándar. La copia será independiente. ARCONTE deja intactos tus otros clientes.</p>
              <button type="button" className="button" data-testid="mcp-export" disabled={locked}
                onClick={() => void run('export')}><ActionIcon name="download"/>Exportar servidor</button>
            </div>
          </> : <p className="mcp-local-message">Servidor desactivado. Actívalo para probarlo o exportarlo.</p>}
        </>)}
      </section>
    </div>}
  </dialog>;
}
