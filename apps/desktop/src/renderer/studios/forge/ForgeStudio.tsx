import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { SlashEntry } from '../../../../../../packages/contracts/src/extension-review.ts';
import type { ForgeTab } from '../../forge-workspace.tsx';
import { ChatInvocation } from '../../chat-invocation.tsx';
import { LocalMcpPanel } from '../../local-mcp.tsx';
import { plausibleAddress } from '../../remote-mcp-panel.tsx';
import { ActionIcon, ForjaWordmark } from '../../ui/icons.tsx';
import { openLocalExtensionImporter } from '../../ui/local-extension-entry.ts';
import type { ExtensionLibraryTarget } from '../../ui/local-extension-importer.tsx';
import type { ForgeChatRenderer } from './ForgeAcquisitionSection.tsx';
import { ForgeMaker } from './ForgeMaker.tsx';
import { useForgeProjectState } from './use-forge-project-state.ts';
import { searchTools, useForgeInventory, type ForgeTool } from './use-forge-inventory.ts';
import './forge-studio.css';

const areas = { home: 'Para ti', capture: 'Captar', library: 'Biblioteca', consoles: 'Consolas' };
export type ForgeArea = keyof typeof areas;
const sequence = Object.keys(areas) as ForgeArea[];
const groups = { included: 'Incluidas en FORJA', mcp: 'MCP local', remote: 'MCP remoto', plugin: 'Plugins', skill: 'Skills' };
type Filter = keyof typeof groups | 'all';
const kinds = Object.keys(groups) as ForgeTool['kind'][];

interface Props {
  active: boolean;
  area: ForgeArea;
  select: (area: ForgeArea) => void;
  projectId: string;
  projectName: string;
  selector: ReactNode;
  /** Lo que llega escrito desde el chat o desde una sugerencia. */
  ask: { seq: number; text: string } | null;
  advanced: boolean;
  setAdvanced: (open: boolean) => void;
  notices: ReactNode;
  children: ReactNode;
  renderChat?: ForgeChatRenderer;
  onUseInChat?: (projectId: string, command: string) => void;
  heading: RefObject<HTMLHeadingElement | null>;
  pending: number;
  suggestions: ReactNode;
  openTool: (tab: ForgeTab) => void;
  manage?: (target: ExtensionLibraryTarget) => void;
}
type Modal = { projectId: string; command?: SlashEntry; serverId?: string; address?: string };

function SearchExamples({ choose }: { choose: (text: string) => void }) {
  const examples = ['Reducir el peso de una foto', 'Anotar una imagen', 'Unir varios PDF'];
  return <div className="fs-examples" role="group" aria-label="Ejemplos de búsqueda">
    <span>Prueba con</span>
    {examples.map(text => <button type="button" key={text} onClick={() => choose(text)}>{text}</button>)}
  </div>;
}

export function ForgeStudio({active, area, select, projectId, projectName, selector, heading, pending, suggestions, openTool, manage,
  ask, advanced, setAdvanced, notices, children, renderChat, onUseInChat}: Props) {
  const { tools, ready, failed, refresh } = useForgeInventory(active, projectId || null);
  // Lo escrito no cambia con el proyecto: muchas veces se elige después de contar qué hace falta.
  const [query, setQuery] = useState('');
  const [making, setMaking] = useForgeProjectState<'agent' | 'hand' | ''>(projectId, '');
  const [waiting, setWaiting] = useState<'agent' | 'hand' | ''>('');
  const [search, setSearch] = useForgeProjectState(projectId, '');
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(30);
  const [modal, setModal] = useState<Modal | null>(null);
  const tabs = useRef<Partial<Record<ForgeArea, HTMLButtonElement | null>>>({});
  const box = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLHeadingElement>(null);
  const librarySearch = useRef<HTMLInputElement>(null);
  const answered = useRef(0);
  useEffect(() => {
    if (!active || !ask || answered.current === ask.seq) return;
    answered.current = ask.seq;
    const text = ask.text.replace(/\s+/g, ' ').trim().slice(0, 800);
    if (text) { setQuery(text); setMaking(''); }
    // Al cambiar de vista, la ventana enfoca el contenido en el cuadro siguiente.
    requestAnimationFrame(() => box.current?.focus());
  }, [active, ask, setMaking]);
  useEffect(() => {
    if (!projectId || !waiting) return;
    setMaking(waiting);
    setWaiting('');
  }, [projectId, waiting, setMaking]);
  // The shell displays the header before it finishes activating the workspace.
  // Preserve an explicit setup click during that transition. Never carry a
  // dialog across projects or back into FORJA after leaving the workspace.
  useLayoutEffect(() => {
    setModal(current => active && current?.projectId === projectId ? current : null);
  }, [active, projectId]);
  const consoles = tools.filter(item => item.command && item.kind !== 'skill');
  const counts = { home: pending, capture: 0, library: tools.length, consoles: consoles.length };
  const request = query.trim();
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(request);
  const compatible = address && plausibleAddress(request);
  const matches = !address && request ? searchTools(tools, request) : [];
  const library = area === 'consoles' ? consoles : tools;
  const visible = searchTools(library.filter(tool => area === 'consoles' || filter === 'all' || tool.kind === filter), search);
  function activate(next: ForgeArea) {
    select(next);
    setLimit(30);
    if (advanced) { tabs.current[next]?.focus(); return; }
    setAdvanced(true);
    requestAnimationFrame(() => tabs.current[next]?.focus());
  }
  function create(how: 'agent' | 'hand') {
    if (projectId) { setMaking(how); return; }
    setWaiting(how);
    document.getElementById('forge-isolated-project')?.focus();
  }
  function searchLibrary(text: string) {
    setSearch(text);
    setFilter('all');
    setLimit(30);
    librarySearch.current?.focus();
  }
  function close() {
    setModal(null);
    refresh();
    // Updating the list can remove the control that opened the console.
    requestAnimationFrame(() => (advanced ? tabs.current[area] : box.current)?.focus({ preventScroll: true }));
  }
  function setup(serverId?: string, url?: string) {
    setModal({projectId, serverId, address: url});
  }
  function row(item: ForgeTool) {
    const { command, extension, target } = item;
    const usable = item.kind === 'skill' && command && projectId && onUseInChat;
    return <article key={item.id} className="fs-tool" data-kind={item.kind}>
      <div><h4><bdi>{item.name}</bdi></h4>{command && <code translate="no">/{command.command}</code>}
        {command?.endpoint && <div><bdi translate="no">{command.endpoint}</bdi></div>}</div>
      <p dir="auto">{item.description}</p>
      <span className="fs-state" data-enabled={!!command}>{command?.kind === 'remote'
        ? (command.alwaysAllowed ? 'Permitir siempre · Este perfil' : 'Preguntar en cada consulta')
        : command?.program !== undefined ? 'Código de texto v1' : item.state}</span>
      <div className="fs-actions">
        {target && <button type="button" className="button" onClick={() => openTool(target)}>Abrir herramienta</button>}
        {usable && <button type="button" className="button primary" onClick={() => onUseInChat(projectId, command.command)}>Usar en el chat</button>}
        {command && <button type="button" className={usable ? 'button' : 'button primary'} onClick={() => setModal({ projectId, command })}>
          {item.kind === 'skill' || (item.kind === 'plugin' && command.program === undefined)
            ? 'Ver instrucciones' : 'Abrir consola'}</button>}
        {extension && manage && <button type="button" className="button" onClick={() => manage(extension)}>Administrar</button>}
        {item.kind === 'mcp' && <button type="button" className="button" onClick={() => setup(item.serverId)}>Administrar</button>}
        {item.kind === 'remote' && <button type="button" className="button" onClick={() => setup(undefined, '')}>Gestionar servidor</button>}
      </div>
    </article>;
  }
  const catalog = area === 'library' || area === 'consoles';
  return <>
  <div className="forge-studio" data-testid="forge-studio">
    <header className="forge-studio-band">
      <div className="fs-top">
        <h1 id="forge-title" ref={heading} tabIndex={-1}>
          <svg aria-hidden="true" width="36" height="36" viewBox="0 0 24 24">
            <path fill="#ed6255" d="M10.9 11.45h5.4v2.65h-5.4zM15 9.5l.85-.85h3.7v1.95l-.75.75v2.5l.85 1.5-.7 1h-1.35l-1.8-1.4V10.8l-.8-.7z"/>
            <path fill="#c74f44" d="M6.75 11.6l.75-.7H11l.65.55v2.65l-.65.55H7.5l-.75-.7z"/>
            <path fill="#e4ae89" d="M8 3h13l-4 4h-7l-3 3v8l-4 4V8z"/>
          </svg>
          <ForjaWordmark width={96} height={20}/><span> · Taller de capacidades</span>
        </h1>
        {selector}
      </div>
      <form className="fs-ask" onSubmit={event => { event.preventDefault(); results.current?.focus(); }}>
        <label htmlFor="forge-need">¿Qué herramienta necesitas?</label>
        <input id="forge-need" ref={box} type="search" autoComplete="off" spellCheck={false} maxLength={800} value={query}
          onChange={event => setQuery(event.target.value)} placeholder="Por ejemplo, resumir las notas de una reunión"/>
        <button className="button" type="submit"><ActionIcon name="search"/>Buscar</button>
      </form>
      {!request && !making && <div className="fs-ask-examples"><SearchExamples choose={text => { setQuery(text); box.current?.focus(); }}/></div>}
    </header>
    <div className="fs-space">
      {request && !making && <div className="fs-step">
        {address ? compatible ? <>
          <h2 ref={results} tabIndex={-1}>Revisa el destino antes de conectar</h2><code translate="no">{request}</code>
          <button type="button" className="button primary" onClick={() => setup(undefined, request)}>Preparar conexión MCP</button>
        </> : <p role="alert">Usa una dirección MCP pública con HTTPS, sin claves ni parámetros. No se ha enviado nada.</p>
        : <>
          <h2 ref={results} tabIndex={-1}>{matches.length ? 'Esto ya lo tienes' : ready ? 'Todavía no tienes nada así' : 'Buscando en tu biblioteca…'}</h2>
          {matches.slice(0, 4).map(row)}
          {matches.length > 4 && <button type="button" className="button" onClick={() => {
            setSearch(request); setFilter('all'); activate('library');
          }}>Ver todas las coincidencias</button>}
        </>}
      </div>}
      {!making && !address && <div className="fs-create">
        <div className="fs-actions">
          <button type="button" className="button primary" data-testid="forge-create" onClick={() => create('agent')}>Crearla con un agente</button>
          <button type="button" className="button" data-testid="forge-create-by-hand" onClick={() => create('hand')}>Escribirla yo</button>
        </div>
        {waiting ? <p role="alert">Elige arriba el proyecto donde la usarás.</p>
          : <p>La revisas, la instalas y la usas en el chat.</p>}
      </div>}
      <ForgeMaker active={active} open={!!making} byHand={making === 'hand'} projectId={projectId} projectName={projectName}
        need={address ? '' : request} renderChat={renderChat} close={() => { setMaking(''); box.current?.focus(); }} onUseInChat={onUseInChat}/>
    </div>
    {active && modal && modal.projectId === projectId && (modal.command
      ? <ChatInvocation entry={modal.command} projectId={projectId || null} args="" max={0} close={close}/>
      : <LocalMcpPanel close={close} initialServer={modal.serverId} initialAddress={modal.address}/>)}
  </div>
  {notices}
  <details className="forge-advanced" data-testid="forge-advanced" open={advanced}
    onToggle={event => setAdvanced(event.currentTarget.open)}>
    <summary><strong>Avanzado</strong><span>PDF, imágenes, plugins, servidores MCP y adaptaciones</span>
      {pending > 0 && <span>Sugerencias pendientes · {pending}</span>}</summary>
    <div className="forge-view">
    <div className="forge-studio">
    <header className="forge-studio-band">
      <div className="fs-nav" role="tablist" aria-label="Espacios de FORJA" onKeyDown={event => {
        const current = sequence.indexOf(area);
        const next = event.key === 'ArrowRight' ? (current + 1) % sequence.length :
          event.key === 'ArrowLeft' ? (current + sequence.length - 1) % sequence.length :
          event.key === 'Home' ? 0 : event.key === 'End' ? sequence.length - 1 : -1;
        if (next === -1) return;
        event.preventDefault(); activate(sequence[next]!);
      }}>
        {sequence.map(key => <button key={key} type="button" role="tab" ref={node => { tabs.current[key] = node; }}
          data-testid={'forge-area-' + key} id={'forge-area-' + key} aria-controls={key === area ? 'forge-area' : undefined}
          aria-selected={area === key} tabIndex={area === key ? 0 : -1} onClick={() => activate(key)}>
          {areas[key]}{counts[key] > 0 && (key === 'home' || (ready && !failed)) && <span>{counts[key]}</span>}
        </button>)}
      </div>
    </header>
    <section className="fs-space" id="forge-area" role="tabpanel" aria-labelledby={'forge-area-' + area} tabIndex={0}>
      {failed && <div className="fs-warning" role="alert">
        No se pudo leer la biblioteca completa. Las herramientas incluidas siguen disponibles.
        <button type="button" className="button" onClick={refresh}>Reintentar carga</button></div>}
      <div hidden={area !== 'home'}>
        <div className="fs-line">
          <h2>Herramientas para tu trabajo</h2>
          <button type="button" className="button" onClick={() => activate('library')}>Ver biblioteca</button>
        </div>
        <div className="fs-start">
          <button type="button" onClick={() => activate('capture')}><ActionIcon name="plus" size={22}/>
            <strong>Incorporar una herramienta</strong><span>Skills, plugins y servidores MCP</span></button>
          <button type="button" onClick={() => openTool('pdf')}><ActionIcon name="copy" size={22}/>
            <strong>Trabajar con PDF</strong><span>Unir, extraer y reordenar páginas</span></button>
          <button type="button" onClick={() => openTool('image')}><ActionIcon name="panel" size={22}/>
            <strong>Optimizar una imagen</strong><span>Comparar tamaño y calidad</span></button>
        </div>
        {suggestions}
      </div>
      {area === 'capture' && <>
        <h2>Captar una herramienta</h2>
        <div className="fs-step">
          <h3>Elige el origen</h3>
          <div className="fs-start">
            <button type="button" onClick={() => openLocalExtensionImporter('skill')}><ActionIcon name="folder"/>
              <strong>Importar skills</strong><span>Revisa las instrucciones de una carpeta.</span></button>
            <button type="button" onClick={() => openLocalExtensionImporter('plugin')}><ActionIcon name="folder"/>
              <strong>Importar plugins</strong><span>Comprueba la versión y su alcance.</span></button>
            <button type="button" onClick={() => setup(undefined, '')}><ActionIcon name="link"/>
              <strong>Conectar servidor HTTPS</strong><span>Consulta las herramientas que ofrece.</span></button>
          </div>
          <p>Un agente revisa el contenido de terceros con tu permiso. La revisión puede consumir cuota. Solo tú puedes confirmar la instalación en ARCONTE.</p>
          <p>La revisión del catálogo remoto no comprueba el código del servidor.</p>
          <div className="fs-actions">
            <button type="button" className="button" onClick={() => setup()}>Configurar MCP local</button>
            <button type="button" className="button" onClick={() => openTool('external')}>Preparar adaptación</button>
          </div>
        </div>
      </>}
      {catalog && <>
        <div className="fs-line"><h2>{area === 'consoles' ? 'Consolas de tus herramientas' : 'Tu biblioteca de herramientas'}</h2>
          <button type="button" className="button" aria-disabled={!ready} onClick={() => { if (ready) refresh(); }}><ActionIcon name="retry"/>Actualizar</button></div>
        <p>{area === 'consoles'
          ? 'Prueba los plugins y MCP locales sin enviar datos. Las consultas MCP remotas van al servidor indicado. Los resultados se quedan en esta vista.'
          : 'Solo las herramientas disponibles en el ámbito seleccionado muestran un comando. Escribe / en el chat para usarlas.'}</p>
        <div className="fs-line">
          <input ref={librarySearch} type="search" value={search} aria-label="Buscar en la biblioteca" placeholder="Buscar por nombre o función"
            onChange={event => { setSearch(event.target.value); setLimit(30); }}/>
          {area === 'library' && <div className="fs-filters" role="group" aria-label="Tipo de herramienta">
            {(['all', ...kinds] as Filter[]).map(key => <button type="button" key={key} aria-pressed={filter === key}
              onClick={() => { setLimit(30); setFilter(key); }}>{key === 'all' ? 'Todas' : groups[key]}</button>)}
          </div>}
        </div>
        <p role="status">{!ready ? 'Leyendo herramientas instaladas…' : !visible.length ?
          'No hay herramientas que coincidan.' : `Resultados · ${visible.length}`}</p>
        {area === 'library' && filter === 'all' && (!search.trim() || (ready && !visible.length)) &&
          <SearchExamples choose={searchLibrary}/>}
        {ready && !visible.length && (search.trim() || (area === 'library' && filter !== 'all')) &&
          <div className="fs-actions"><button type="button" className="button" onClick={() => searchLibrary('')}>
            Limpiar búsqueda y filtros
          </button></div>}
        {kinds.map(kind => {
          const rows = visible.slice(0, limit).filter(item => item.kind === kind);
          return rows.length > 0 && <section key={kind} className="forge-studio-group"><h3>{groups[kind]}</h3>
            <div className={area === 'consoles' ? 'fs-consoles' : 'fs-list'}>{rows.map(row)}</div></section>;
        })}
        <div className="fs-actions">
          {visible.length > limit && <button type="button" className="button" onClick={() => setLimit(limit + 30)}>Mostrar más</button>}
          <button type="button" className="button" onClick={() => activate('capture')}>Incorporar una herramienta</button>
          <button type="button" className="button" onClick={() => setup()}>Configurar MCP local</button>
        </div>
      </>}
    </section>
    </div>
    {children}
    </div>
  </details>
  </>;
}
