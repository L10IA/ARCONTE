import { useEffect, useState, type ReactNode } from 'react';
import type { WorkMode } from '../../../../packages/contracts/src/chat-work.ts';
import { ActionIcon } from './ui/icons.tsx';

export type ChatMode = 'direct' | 'live' | WorkMode;
export const modeNames = {
  direct: 'Directo', live: 'En equipo', individual: 'Tarea individual', mentions: '@Menciones', auto: 'Automático',
} as const;

const icons = { direct: 'chat', live: 'team', individual: 'rename', auto: 'list' } as const;

export function ChatModes({ mode, select, children }: { mode: ChatMode; select: (mode: ChatMode) => void; children?: ReactNode }) {
  return <div className="cw-modes" role="group" aria-label="Cómo quieres trabajar">
    {(Object.keys(modeNames) as ChatMode[]).map(key =>
      <button type="button" key={key} data-testid={'chat-mode-' + key} aria-pressed={key === mode} onClick={() => select(key)}>
        {key !== 'mentions' && <ActionIcon name={icons[key]} />}
        {modeNames[key]}
      </button>)}
    {children}
  </div>;
}

// This is a writing aid. Only Main parses instructions and chooses the recipients of a job.
export function useMentionChoice(prompt: string, scope: string, transfer?: (text: string) => void) {
  const [literal, setLiteral] = useState(false);
  const [last, setLast] = useState({ scope, prompt });
  const same = last.scope === scope && last.prompt === prompt;
  if (!same) {
    setLiteral(false);
    setLast({ scope, prompt });
  }
  const detected = !!transfer && /(?:^|[\s,;:])@/u.test(prompt);
  const requiresChoice = detected && !(literal && same);
  useEffect(() => { if (!transfer) setLiteral(false); }, [transfer === undefined]);
  const suggestion = detected && <div className="cw-mention" data-testid="chat-mention-suggestion">
    <p>{requiresChoice ? '¿Quieres asignar trabajo con @Codex o @Claude? Solo se copiará el texto a Menciones.' :
      'Se enviará como texto al cliente actual. Las menciones no asignarán trabajo.'}</p>
    <div className="cw-tools">
      <button type="button" className="button" onClick={() => transfer(prompt)}>Pasar a @Menciones</button>
      <button type="button" className="button" aria-pressed={!requiresChoice} onClick={() => setLiteral(!literal)}>
        {requiresChoice ? 'Mantener como texto' : 'Reconsiderar'}
      </button>
    </div>
  </div>;
  return { requiresChoice, suggestion };
}
