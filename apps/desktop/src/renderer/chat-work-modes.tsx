import { useEffect, useState } from 'react';
import type { WorkMode } from '../../../../packages/contracts/src/chat-work.ts';
import { ActionIcon } from './ui/icons.tsx';

export type ChatMode = 'direct' | 'live' | WorkMode;
export const modeNames = {
  direct: 'Conversar sin tocar archivos', live: 'Trabajar con agentes', individual: 'Preparar una tarea', mentions: 'Repartir con @menciones', auto: 'Repartir en automático',
} as const;

const icons = { direct: 'chat', live: 'team', individual: 'rename', auto: 'list' } as const;

/** El chat de un proyecto ya cubre estos casos. Siguen aquí para quien los use y para sus encargos guardados. */
export function ModeOptions({ mode, select }: { mode: ChatMode; select: (mode: ChatMode) => void }) {
  return <section role="group" aria-label="Otras formas de trabajar"><h3>Otras formas de trabajar</h3>
    {(Object.keys(modeNames) as ChatMode[]).map(key =>
      <button type="button" className="lc-option" key={key} data-testid={'chat-mode-' + key} aria-pressed={key === mode} onClick={() => select(key)}>
        <ActionIcon name={key === 'mentions' ? 'team' : icons[key]} />
        <span>{modeNames[key]}</span>{key === mode && <ActionIcon name="check" />}
      </button>)}
  </section>;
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
    <p>{requiresChoice ? '¿Quieres que @Codex o @Claude trabajen en una carpeta? Tu texto pasa al chat del proyecto sin enviarse.' :
      'Se enviará como texto al cliente actual. Las menciones no asignarán trabajo.'}</p>
    <div className="cw-tools">
      <button type="button" className="button" onClick={() => transfer(prompt)}>Trabajar con agentes</button>
      <button type="button" className="button" aria-pressed={!requiresChoice} onClick={() => setLiteral(!literal)}>
        {requiresChoice ? 'Mantener como texto' : 'Reconsiderar'}
      </button>
    </div>
  </div>;
  return { requiresChoice, suggestion };
}
