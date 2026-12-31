import { useId, useRef, useState } from 'react';
import { ChatSession } from './chat-session.tsx';
import { forgeTarget, lienzoTarget, type ForgeChatArgs, type LienzoChatArgs } from './studio-chat-targets.ts';
import type { StudioTarget } from './chat-session-model.ts';
import { ActionIcon } from './ui/icons.tsx';

function StudioChat({ projectId, target, active, initial = false }: {
  projectId: string; target: StudioTarget | null; active: boolean; initial?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  const [visited, setVisited] = useState(initial);
  const region = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const studio = target?.studio ?? 'LIENZO';
  return <div className="studio-chat" data-product={studio} data-open={open}>
    <div className="studio-chat-heading">
      <button ref={toggle} type="button" className="button" aria-controls={region} aria-expanded={open}
        onClick={() => { setVisited(true); setOpen(!open); }}>
        <ActionIcon name="chat" /> Chat de {studio}
      </button>
      <span>{open ? 'Revisa antes de aplicar' : 'Pide cambios al agente'}</span>
    </div>
    <div id={region} hidden={!open} onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus();
    }}>
      {!projectId ? <p className="acp-note">Elige un proyecto en {studio} para conversar sobre este trabajo.</p>
        : !target ? <p className="acp-note">Selecciona un marco o una capa desbloqueada para pedir cambios.</p>
        : visited && <ChatSession active={active && open} studio={target} projectId={projectId} />}
    </div>
  </div>;
}

export function LienzoChat({ selection, active }: { selection: LienzoChatArgs; active: boolean }) {
  return <StudioChat projectId={selection.doc.projectId} target={lienzoTarget(selection)} active={active} />;
}
export function ForgeChat({ selection, active }: { selection: ForgeChatArgs; active: boolean }) {
  return <StudioChat projectId={selection.projectId} target={forgeTarget(selection)} active={active} initial={selection.open} />;
}
