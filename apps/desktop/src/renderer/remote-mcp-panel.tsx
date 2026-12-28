import { useEffect, useId, useRef, useState } from 'react';
import type { RemoteListing, SlashEntry } from '../../../../packages/contracts/src/extension-review.ts';
import './remote-mcp-panel.css';
import { extensionError } from './ui/local-extension-scope.tsx';

const batchLimit = 8;
const libraryLimit = 64;
const messages = {
  load: 'Leyendo herramientas instaladas…',
  discover: 'Confirma la conexión en la ventana de ARCONTE para consultar el catálogo.',
  install: 'Revisión de seguridad en curso. Comprueba las solicitudes de autorización de ARCONTE.',
  remove: 'Retirando la herramienta de ARCONTE…',
  revoke: 'Revocando el permiso…',
};
const errors = {
  load: 'No se pudo leer la lista de herramientas instaladas. Actualízala para continuar.',
  discover: 'Consulta cancelada o sin respuesta válida. Comprueba que el servidor MCP acepte HTTPS público sin iniciar sesión.',
  install: 'Instalación sin confirmar. Hace falta una revisión favorable del agente y tu aprobación. Actualiza la lista antes de volver a consultar el servidor.',
  remove: 'Retirada sin confirmar. Actualiza la lista para comprobar si la herramienta sigue disponible.',
  revoke: 'Revocación sin confirmar. Actualiza la lista para comprobar el permiso.',
};
type Operation = keyof typeof messages;

// A quick hint only. Main checks the full address and the actual destination before connecting.
export function plausibleAddress(text: string) {
  return text.length <= 512 && /^https:\/\/[a-z0-9.-]+\.[a-z]{2,63}(?::443)?(?:\/[a-z0-9_./~-]*)?$/i.test(text) &&
    !/[a-z0-9_-]{32,}/i.test(text.slice(8));
}

function Schema({ schema }: {schema: Record<string, unknown>}) {
  return <details><summary>Ver esquema de entrada</summary><pre dir="ltr">{JSON.stringify(schema, null, 2)}</pre></details>;
}

export function RemoteMcpPanel({ onBusyChange, initialAddress = '' }: {
  onBusyChange: (busy: boolean) => void; initialAddress?: string;
}) {
  const uid = useId();
  const field = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const installedHeading = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const alert = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const live = useRef(false);
  const lock = useRef(false);
  const [pending, setPending] = useState<Operation | null>('load');
  const [address, setAddress] = useState(initialAddress);
  const [listing, setListing] = useState<RemoteListing | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [installed, setInstalled] = useState<SlashEntry[] | null>(null);
  const [removing, setRemoving] = useState<SlashEntry | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const url = address.trim();
  const valid = plausibleAddress(url);
  const locked = !!pending || !!removing;
  const max = Math.min(batchLimit, libraryLimit - (installed?.length ?? libraryLimit));
  const canDiscover = !locked && valid && max > 0;
  const canInstall = !locked && !!listing && names.length > 0 && names.length <= max;

  function focus(ref: { current: HTMLElement | null }) {
    requestAnimationFrame(() => { if (live.current) ref.current?.focus(); });
  }
  function clearListing() {
    setListing(null);
    setNames([]);
    setStatus('');
    setError('');
  }

  async function run(op: Operation, target?: SlashEntry) {
    if (!live.current || lock.current || (op === 'discover' && !canDiscover) ||
        (op === 'install' && !canInstall) || (op === 'remove' && !removing)) return;
    lock.current = true;
    onBusyChange(op !== 'load');
    setPending(op);
    if (op !== 'load') requestAnimationFrame(() => {
      if (live.current && lock.current) progress.current?.focus();
    });
    setError('');
    setStatus('');
    let failure: Operation = op;
    try {
      const api = window.arconte.extensions;
      if (op === 'discover') {
        clearListing();
        const result = await api.discover(url);
        if (!live.current) return;
        const current = await api.remote();
        if (!live.current) return;
        setInstalled(current);
        setListing(result);
        focus(heading);
        return;
      }
      if (op === 'install' && listing) {
        await api.install(listing.revision, [...names]);
        if (!live.current) return;
        clearListing();
        setAddress('');
        setStatus('Instalación completada. Escribe / en el chat para elegir una herramienta.');
      }
      if (op === 'remove' && removing) {
        await api.removeRemote(removing.id, removing.revision);
        if (!live.current) return;
        setRemoving(null);
        setStatus('Herramienta retirada de ARCONTE.');
      }
      if (op === 'revoke' && target?.alwaysAllowed) {
        await api.revokeRemote(target.id,target.revision);
        if (!live.current) return;
        setStatus('Permiso revocado. La próxima consulta volverá a pedir autorización.');
      }
      failure = 'load';
      const list = await api.remote();
      if (!live.current) return;
      setInstalled(list);
      if (op !== 'load') focus(installedHeading);
    } catch (cause) {
      if (!live.current) return;
      if (op !== 'discover') {
        setInstalled(null);
        setRemoving(null);
        setListing(null);
        setNames([]);
      }
      setError(extensionError(cause,errors[failure]));
      focus(alert);
    } finally {
      if (live.current) {
        lock.current = false;
        onBusyChange(false);
        setPending(null);
      }
    }
  }

  useEffect(() => {
    live.current = true;
    focus(field);
    void run('load');
    return () => { live.current = false; };
  }, []);

  return <div className="mcp-remote" data-testid="remote-mcp">
    <div role="status" aria-live="polite" ref={progress} tabIndex={-1}>{pending ? messages[pending] : status}</div>
    {error && <div role="alert" tabIndex={-1} ref={alert} className="mcp-local-message">
      <p>{error}</p>
      {!installed && <button type="button" className="button" disabled={locked}
        onClick={() => void run('load')}>Actualizar lista</button>}
    </div>}
    {!listing ? <section aria-label="Conexión HTTPS">
      <label htmlFor={uid}>Dirección HTTPS del servidor</label>
      <div className="mcp-remote-address">
        <input id={uid} type="text" inputMode="url" autoComplete="off" spellCheck={false} dir="ltr"
          data-testid="remote-mcp-url" placeholder="https://example.org/mcp" value={address}
          readOnly={locked} aria-describedby={uid + '-format'} aria-invalid={!!url && !valid}
          onChange={e => { setAddress(e.target.value); if (installed) clearListing(); }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (canDiscover) void run('discover'); }
          }}/>
        <button type="button" className="button primary" disabled={!canDiscover}
          data-testid="remote-mcp-discover" onClick={() => void run('discover')}>Consultar herramientas</button>
      </div>
      <p id={uid + '-format'} className={url && !valid ? 'mcp-local-error' : ''}>Usa un dominio público sin credenciales, direcciones IP, parámetros ni enlaces privados.</p>
      <p>Antes de conectar, ARCONTE te pedirá permiso. El servidor verá tu IP, el nombre y la versión de ARCONTE. La consulta solicita el catálogo sin enviar conversaciones ni archivos.</p>
    </section> : <section aria-labelledby={uid + '-choose'}>
      <div className="mcp-local-line">
        <h3 id={uid + '-choose'} ref={heading} tabIndex={-1}>Elige las herramientas</h3>
        <button type="button" className="button" disabled={locked}
          onClick={() => { clearListing(); focus(field); }}>Cambiar dirección</button>
      </div>
      <code dir="ltr">{listing.endpoint}</code>
      {listing.tools[0] && <p>Versión del servidor · <bdi translate="no">{listing.tools[0].server.version}</bdi></p>}
      {listing.tools.length === 0 ? <p>Ninguna herramienta compatible. ARCONTE admite entradas sencillas y exige que el servidor declare la herramienta de solo lectura.</p> : <>
        <p>El servidor declara estas herramientas de solo lectura. Las descripciones proceden del servidor y no garantizan su comportamiento.</p>
        <ul aria-label="Herramientas disponibles">
          {listing.tools.map(tool => {
            const selected = names.includes(tool.name);
            return <li key={tool.name}>
              <label className="mcp-remote-choice">
                <input type="checkbox" checked={selected} disabled={locked || (!selected && names.length >= max)}
                  onChange={e => setNames(e.target.checked ? [...names, tool.name] : names.filter(n => n !== tool.name))}/>
                <bdi>{tool.name}</bdi>
              </label>
              <p dir="auto">{tool.description}</p>
              <Schema schema={tool.inputSchema}/>
            </li>;
          })}
        </ul>
        <p>El agente recibirá la dirección y las definiciones elegidas. Revisará su seguridad sin acceso al código del servidor. Puede consumir cuota.</p>
        <p>Solo se guardarán tras una revisión favorable y tu confirmación. Quedarán disponibles en todos los proyectos sin instalar programas en el equipo.</p>
        <div className="mcp-local-line">
          <strong aria-live="polite">Seleccionadas · {names.length} de {max}</strong>
          <button type="button" className="button primary" data-testid="remote-mcp-install"
            disabled={!canInstall} onClick={() => void run('install')}>Revisar e instalar</button>
        </div>
      </>}
    </section>}
    <section aria-labelledby={uid + '-installed'}>
      <h3 id={uid + '-installed'} ref={installedHeading} tabIndex={-1}>Herramientas instaladas{installed && ' · ' + installed.length + '/' + libraryLimit}</h3>
      <p>Escribe <code>/</code> y elige una herramienta. Al consultar puedes permitir el envío una vez o siempre. El permiso guardado cubre solo las consultas manuales a esa herramienta y versión en todos los chats y proyectos de este perfil.</p>
      <p>Usa solo datos públicos. Si cambia el servidor o la herramienta, vuelve a revisarla e instalarla.</p>
      {installed?.length === 0 && <p>Aún no has conectado herramientas externas.</p>}
      {installed && installed.length >= libraryLimit && <p>Quita una herramienta para instalar otra.</p>}
      {!!installed?.length && <ul aria-label="Herramientas externas instaladas">{installed.map(entry =>
        <li key={entry.id}>
          <div className="mcp-local-line">
            <strong>{entry.needsReview ? 'Sin revisión vigente · quita y vuelve a instalar' : <code dir="ltr">/{entry.command}</code>} · <bdi>{entry.name}</bdi></strong>
            <button type="button" className="button" aria-label={'Quitar ' + entry.name} disabled={locked}
              onClick={e => { opener.current = e.currentTarget; setRemoving(entry); focus(cancel); }}>Quitar</button>
          </div>
          <code dir="ltr">{entry.endpoint}</code>
          {entry.serverVersion && <p>Versión del servidor · <bdi translate="no">{entry.serverVersion}</bdi></p>}
          {!entry.needsReview && <div className="mcp-local-line">
            <strong>{entry.alwaysAllowed ? 'Permitir siempre · Este perfil' : 'Preguntar en cada consulta'}</strong>
            {entry.alwaysAllowed && <button type="button" className="button" disabled={locked}
              aria-label={'Revocar permiso de ' + entry.name} onClick={()=>void run('revoke',entry)}>Revocar permiso</button>}
          </div>}
          {entry.id === removing?.id ? <>
            <p>¿Quitar esta herramienta de todos los proyectos?</p>
            <div className="mcp-local-actions">
              <button type="button" className="button" disabled={!!pending} ref={cancel}
                onClick={() => { setRemoving(null); focus(opener); }}>Cancelar</button>
              <button type="button" className="button mcp-local-danger" disabled={!!pending}
                onClick={() => void run('remove')}>Confirmar retirada</button>
            </div>
          </> : <>
            <p dir="auto">{entry.description}</p>
            {entry.inputSchema && <Schema schema={entry.inputSchema}/>}
          </>}
        </li>
      )}</ul>}
    </section>
  </div>;
}
