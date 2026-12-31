import { useEffect, useRef, useState } from 'react';
import type { InboxMessage } from '../../../../packages/contracts/src/chat-inbox.ts';
import { chatIntent } from './chat-intents.ts';
import { ActionIcon } from './ui/icons.tsx';
import type { ChatMode } from './chat-work-modes.tsx';

export type ProjectRequest = {
  kind: 'create' | 'move' | 'work' | 'choose';
  name?: string;
  mode?: ChatMode;
  text?: string;
  imported?: InboxMessage[];
  omitted?: number;
  command?: string;
};

export function CodexProfileHelp({ message }: {message?: string | null}) {
  if (!message?.includes('Codex cargó instrucciones externas')) return null;
  return <details className="chat-disclosure">
    <summary>Elegir las instrucciones de Codex</summary>
    <p>Abre «Emparejar Codex» en el menú «Más» del chat. Elige las reglas que quieras compartir, guarda y conecta tu cuenta. ARCONTE se ocupa de la configuración y conserva el archivo original.</p>
  </details>;
}

// Project requests are local actions. They never become agent prompts implicitly.
export function useProjectRequest(text: string, projectId: string, file: string, attach: (file: string) => void,
  request?: (ask: ProjectRequest) => void, scope='') {
  const intent = request && chatIntent(text);
  const key = JSON.stringify([text,projectId,file,scope]);
  const [bypass,setBypass] = useState('');
  const [lookup,setLookup] = useState<{key:string; paths:string[]}>();
  const signature = intent?.kind === 'overview' && projectId && !file ? projectId : '';
  useEffect(() => {
    if (!signature) return;
    let alive = true;
    void window.arconte.chatContext(signature).then(paths => {
      if (alive) setLookup({key: signature, paths});
    }).catch(() => { if (alive) setLookup({key: signature, paths: []}); });
    return () => { alive = false; };
  },[signature]);
  useEffect(() => { setBypass(''); },[key]);
  if (!intent || !request || bypass === key || (intent.kind === 'overview' && file)) return null;
  const explicit: ProjectRequest | undefined = intent.kind === 'overview' ? undefined : {kind:intent.kind,name:intent.name};
  const paths = lookup?.key === signature ? lookup.paths : undefined;
  const action = explicit?.kind === 'move' ? 'Mover chat' : explicit ? 'Crear proyecto' : 'Elegir proyecto';
  return {
    action: explicit ? () => request({...explicit,command:text}) : undefined,
    label: explicit ? action : undefined,
    hint: <div className="ci-intent" data-testid="chat-intent">
      {explicit ? <span>Acción local · {action}{explicit.name ? ' · ' + explicit.name : ''}. Tú confirmas la carpeta.</span>
      : !projectId ? <><span>Este chat aún no tiene proyecto.</span>
          <button type="button" className="button" onClick={() => request({kind:'choose', text})}>Elegir proyecto</button></>
      : !paths ? <span>Buscando una descripción del proyecto…</span>
      : <><span>{paths.length ? 'Elige una fuente para responder con contexto.' : 'Elige un archivo de texto del proyecto con el botón de adjuntar.'}</span>
          {paths.map(path => <button type="button" className="button" key={path} onClick={() => attach(path)}>
            <ActionIcon name="plus" />{path}</button>)}</>}
      <button type="button" className="ci-link" onClick={() => setBypass(key)}>{explicit ? 'Tratar como texto' : 'Preguntar sin archivos'}</button>
    </div>,
  };
}

export function LocalDialog({ title, close, children, busy }: {
  title: string; close: () => void; children: React.ReactNode; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const target = dialog.querySelector<HTMLElement>('[data-initial-focus]');
    target?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="ci-dialog" aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <div className="ci-line"><h2>{title}</h2><button type="button" className="button" aria-label="Cerrar" disabled={busy} onClick={close}><ActionIcon name="close" /></button></div>
    {children}
  </dialog>;
}
