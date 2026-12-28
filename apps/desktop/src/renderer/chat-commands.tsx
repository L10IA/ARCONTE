import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ActionIcon, type ActionIconName } from './ui/icons.tsx';
import { localChatHelp } from '../../../../packages/contracts/src/chat-local-help.ts';
import { LocalMcpPanel } from './local-mcp.tsx';
import type { SlashEntry } from '../../../../packages/contracts/src/extension-review.ts';
import { ChatInvocation, slashKind } from './chat-invocation.tsx';
import './chat-commands.css';

export type ChatCommand = 'instrucciones' | 'skills' | 'plugins' | 'mcp' | 'lienzo' | 'forja' |
  'proyecto' | 'historial' | 'memoria' | 'grupo' | 'delegar' | 'ayuda';

// `name` is what people type, in the interface language. `id` never changes.
const commands: ReadonlyArray<{ id: ChatCommand; name: string; icon: ActionIconName; description: string }> = [
  { id: 'instrucciones', name: '/instrucciones', icon: 'shield', description: 'Emparejar instrucciones de Codex' },
  { id: 'skills', name: '/skills', icon: 'list', description: 'Abrir la biblioteca de habilidades' },
  { id: 'plugins', name: '/plugins', icon: 'panel', description: 'Abrir la biblioteca de complementos' },
  { id: 'mcp', name: '/mcp', icon: 'link', description: 'Crear o configurar puentes MCP' },
  { id: 'lienzo', name: '/lienzo', icon: 'rename', description: 'Abrir el estudio creativo' },
  { id: 'forja', name: '/forja', icon: 'settings', description: 'Explorar capacidades locales' },
  { id: 'proyecto', name: '/proyecto', icon: 'folder', description: 'Crear un proyecto' },
  { id: 'historial', name: '/historial', icon: 'history', description: 'Buscar conversaciones anteriores' },
  { id: 'memoria', name: '/memoria', icon: 'filter', description: 'Revisar la memoria y el ahorro' },
  { id: 'grupo', name: '/grupo', icon: 'team', description: 'Insertar @all para el grupo' },
  { id: 'delegar', name: '/delegar', icon: 'send', description: 'Preparar una tarea individual' },
  { id: 'ayuda', name: '/ayuda', icon: 'info', description: 'Consultar la ayuda de ARCONTE' },
];

/** All leading slashes stay local. Labels vary by language, ids never do. */
export function lookupChatCommand(text: string): ChatCommand | undefined {
  const key = text.trim().toLowerCase();
  return commands.find(item => item.name === key)?.id;
}

export function isChatCommandPrefix(text: string): boolean {
  return text.trimStart().startsWith('/') && !lookupChatCommand(text);
}

type Props = {
  text: string; choose: (id: ChatCommand) => void; editor: RefObject<HTMLTextAreaElement | null>;
  projectId: string | null; scope: string; max: number; setText: (text: string) => void;
};
type Choice = { icon: ActionIconName; description: string } & (
  { id: ChatCommand; name: string; entry?: undefined } | { id: string; entry: SlashEntry }
);
const icons = { skill:'list', plugin:'panel', mcp:'link', remote:'link' } as const;

export function ChatCommands(props: Props) {
  if (!props.text.trimStart().startsWith('/')) return null;
  // Changing thread, project, model or attachment discards the open preview and late results.
  return <SlashBrowser key={props.scope} {...props}/>;
}

function SlashBrowser(props: Props) {
  const { text, projectId, editor } = props;
  const [entries,setEntries] = useState<SlashEntry[]>();
  const [unavailable,setUnavailable] = useState(false);
  const [selection,setSelection] = useState<{ entry: SlashEntry; draft: string }>();
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => window.arconte.extensions.commands(projectId)).then(rows => {
      if (live) setEntries(rows);
    }).catch(() => { if (live) setUnavailable(true); });
    return () => { live = false; };
  }, [projectId]);
  useEffect(() => { setSelection(previous => previous?.draft===text ? previous : undefined); }, [text]);
  const match = /^\/([a-z0-9_-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  const prefix = match?.[1]?.toLowerCase() ?? '';
  const args = match?.[2] ?? '';
  if (selection && selection.draft === text) {
    return <ChatInvocation entry={selection.entry} projectId={projectId} args={args} max={props.max}
      close={()=>setSelection(undefined)} insert={value=>{
        if (!editor.current?.isConnected || editor.current.matches(':disabled') || editor.current.readOnly || editor.current.value !== text) return;
        setSelection(undefined);
        props.setText(value);
        editor.current.focus();
      }}/>;
  }
  const native = match && !args ? commands.filter(item => item.name.slice(1).startsWith(prefix)) : [];
  const extra: Choice[] = [];
  if (match && entries) {
    for (const entry of entries) {
      const id = entry.command;
      if (args ? id !== prefix : !id.startsWith(prefix)) continue;
      extra.push({ id, entry, icon: icons[entry.kind], description: slashKind[entry.kind] + ' · ' + entry.name });
    }
  }
  const items: Choice[] = prefix ? [...native,...extra] : [...native.slice(0,4),...extra,...native.slice(4)];
  // Do not let a native prefix or a suffixed homonym hide an exact command.
  const exact = items.findIndex(item => (item.entry ? item.id : item.name.slice(1)) === prefix);
  if (exact > 0) items.unshift(...items.splice(exact,1));
  const note = unavailable ? 'No se pudieron comprobar las extensiones. Vuelve a escribir / para actualizar.' :
    !entries ? 'Buscando extensiones activas…' : !items.length ? 'Comando no disponible. Escribe / para ver los comandos de este chat.' : '';
  return <CommandMenu key={text} text={text} editor={editor} items={items} note={note} count={extra.length}
    choose={item=>item.entry ? setSelection({entry:item.entry,draft:text}) : props.choose(item.id)}/>;
}

type MenuProps = Pick<Props,'text' | 'editor'> & {
  choose: (item: Choice) => void; items: Choice[]; note: string; count: number;
};
function CommandMenu({ text, choose, editor, items, note, count }: MenuProps) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [highlight,setHighlight] = useState<string>();
  const selected = items.find(item => item.id === highlight) ?? items[0];

  function enabled(field: HTMLTextAreaElement) {
    return field.isConnected && !field.matches(':disabled') && !field.readOnly &&
      field.value === text && field === document.activeElement && field.getClientRects().length > 0;
  }
  function run(command: Choice) {
    if (!editor.current || !enabled(editor.current)) return;
    setOpen(false);
    choose(command);
  }

  useLayoutEffect(() => {
    const field = editor.current;
    if (!field) return;
    const sync = () => setOpen(enabled(field));
    const close = () => setOpen(false);
    sync();
    field.addEventListener('focus', sync);
    field.addEventListener('blur', close);
    const observer = new MutationObserver(sync);
    observer.observe(field, { attributes: true, attributeFilter: ['readonly', 'disabled'] });
    return () => {
      observer.disconnect();
      field.removeEventListener('focus', sync);
      field.removeEventListener('blur', close);
    };
  }, [editor, text]);

  useLayoutEffect(() => {
    const field = editor.current;
    const menu = panel.current;
    if (!open || !field || !menu) return;
    // The scrollable chat and side panels can clip descendants. Anchor a body portal
    // to the textarea and leave the entire field free, even on a narrow screen.
    const position = () => {
      const rect = field.getBoundingClientRect();
      const top = rect.top - 14;
      const bottom = window.innerHeight - rect.bottom - 14;
      const above = top >= bottom;
      const width = Math.min(Math.max(rect.width, 320), 520, window.innerWidth - 16);
      const room = Math.min(Math.max(top, bottom), window.innerHeight * .44, 380);
      const style = menu.style;
      style.width = width + 'px';
      style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px';
      style.top = above ? 'auto' : rect.bottom + 6 + 'px';
      style.bottom = above ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
      style.maxHeight = Math.max(0, room) + 'px';
      menu.classList.toggle('ar-chat-commands-compact', room < 165);
      menu.hidden = !rect.width || rect.bottom <= 0 || rect.top >= window.innerHeight || room < 52;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(field);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [editor, open]);

  useLayoutEffect(() => {
    const field = editor.current;
    if (!open || !field) return;
    const active = selected ? id + '-' + selected.id : undefined;
    const attributes = new Map<string, string | null>();
    for (const [name, value] of Object.entries({
      'aria-controls': id, 'aria-haspopup': 'listbox', 'aria-autocomplete': 'list', ...(active && { 'aria-activedescendant': active }),
      'aria-describedby': [field.getAttribute('aria-describedby'), id + '-hint'].filter(Boolean).join(' '),
    })) {
      attributes.set(name, field.getAttribute(name));
      field.setAttribute(name, value);
    }
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || !enabled(field)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !panel.current?.hidden && selected) run(selected);
      } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
          !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (selected) {
          const next = (items.indexOf(selected) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          setHighlight(items[next]?.id);
        }
      }
    };
    // Handle Enter before the composer's React Ctrl+Enter shortcut.
    field.addEventListener('keydown', onKey);
    return () => {
      field.removeEventListener('keydown', onKey);
      for (const [key, previous] of attributes) {
        if (previous === null) field.removeAttribute(key);
        else field.setAttribute(key, previous);
      }
    };
  }, [editor, open, selected, id, items, choose]);

  if (!open) return null;
  return createPortal(<div className="ar-chat-commands" ref={panel} data-testid="chat-commands"
    onMouseDown={event => event.preventDefault()}>
    <div className="ar-chat-command-header" id={id + '-hint'}>
      <strong>Comandos{count > 0 && <> · {count === 1 ? '1 extensión' : count + ' extensiones'}</>}</strong>
      <span>↑ ↓ elegir · Enter abrir · Esc cerrar</span>
    </div>
    {note && <p className="ar-command-state" role="status">{note}</p>}
    <div id={id} role="listbox" aria-label="Comandos del chat">
      {items.map(item => <button key={item.id} id={id + '-' + item.id} type="button" role="option"
        data-testid={'chat-command-' + item.id} aria-selected={selected?.id === item.id}
        tabIndex={-1} onClick={() => run(item)}>
        <ActionIcon name={item.icon} size={18}/>
        <strong translate="no">{item.entry ? '/' + item.id : item.name}</strong>
        <span>{item.description}{item.entry?.kind==='remote' && <> · <bdi>{item.entry.endpoint}</bdi></>}</span>
      </button>)}
    </div>
  </div>, document.body);
}

export type ProjectCommand = (name:ChatCommand, text?:string) => void;

/** Native client conversations stay in their own session. A group always starts from
 * a visible draft, with no automatic transfer of files, client history or privileges. */
export function useProjectCommands(props:{
  text:string; active:boolean; locked:boolean; canHelp:boolean;
  editor:RefObject<HTMLTextAreaElement|null>; setText:(value:string)=>void;
  open?:ProjectCommand; max:number; projectId:string; scope:string;
}) {
  const {text,active,locked,canHelp,editor,open,setText,max}=props;
  const [mcp,setMcp]=useState(false);
  const [answer,setAnswer]=useState('');
  const all=!!open && /^@all(?:\s|$)/i.test(text.trimStart());
  const command=open && lookupChatCommand(text);
  const local=open && canHelp && localChatHelp(text);
  const localAction=!!(command || all || local);
  const reserved=!!(localAction || (open && isChatCommandPrefix(text)));
  const allowed=active && !locked && localAction && (!all || text.trim().length<=8000);
  function choose(id:ChatCommand) {
    if(!active||locked||!open) return;
    setText('');
    if(id==='mcp') { setMcp(true); return; }
    if(id==='ayuda') { setAnswer(localChatHelp('¿Qué puedo hacer aquí?')!); return; }
    open(id,all?text.trim():'');
  }
  const handle=()=>{
    if(!reserved) return false;
    if(allowed) {
      if(local){setText('');setAnswer(local);}
      else if(command || all) choose(command || 'grupo');
    }
    return true;
  };
  return {reserved,allowed,handle,label:all?'Preparar grupo':local?'Ver ayuda':command?'Abrir':reserved?'Elige un comando':undefined,
    controls:active && open ? <>
      {!locked && <ChatCommands text={text} editor={editor} choose={choose} projectId={props.projectId}
        scope={props.scope} setText={setText} max={max}/>}
      {mcp && <LocalMcpPanel close={()=>setMcp(false)} insert={value=>{
        if (locked || text.length+value.length>max) throw new Error('Borrador ocupado o lleno.');
        setText(text+value);
      }}/>}
      {answer && <aside className="acp-note" role="status"><strong>ARCONTE · Ayuda local · 0 tokens</strong>
        <p>{answer}</p><button type="button" className="ci-link" onClick={()=>setAnswer('')}>Cerrar ayuda</button></aside>}
      {all && <p role="status" className="acp-note">{text.trim().length>8000 ? 'Reduce la pregunta a 8.000 caracteres.' :
        'Se abrirá un borrador de grupo en este proyecto. Elige los modelos antes de enviar. El historial y los archivos de esta sesión se quedan aquí.'}</p>}
    </> : null};
}
