import type { LiveNewAgent, LiveProvider } from '../../../../../packages/contracts/src/live-chat.ts';
import { isModelEffort } from '../../../../../packages/contracts/src/model-effort.ts';
import { list, oneOf, shape, text } from '../kept-shapes.ts';
import { keptRecord } from '../kept-state.ts';

const written = { read: text, keep: (value: string) => value || undefined };

/** Conversación abierta en cada proyecto. Vacía en la pantalla de inicio. */
export const liveOpen = keptRecord('live-open', written);
/** Texto sin enviar, por conversación, por agente de una conversación o por `newDraft(proyecto)`. */
export const liveDrafts = keptRecord('live-draft', written);
export const newDraft = (projectId: string) => 'nuevo:' + projectId;
export const agentDraft = (id: string, agent: string) => id + ':' + agent;
/** Lo que quedó escrito en una conversación que se borra. */
export const forgetDrafts = (id: string) => liveDrafts.set(all => Object.fromEntries(Object.entries(all).filter(([key]) => key !== id && !key.startsWith(agentDraft(id, '')))));

/** Con quién se empezó la última vez en cada proyecto. */
export const liveTeams = keptRecord<LiveNewAgent[]>('live-team', {
  read: list(shape<LiveNewAgent>(
    { provider: oneOf<LiveProvider>(['claude-code', 'codex', 'antigravity', 'opencode']), model: text },
    { effort: value => isModelEffort(value) ? value : undefined },
  )),
  keep: team => team.length ? team : undefined,
});

export type LiveLayout = 'columns' | 'thread';
export const liveLayout = keptRecord<LiveLayout>('live-layout', { read: oneOf<LiveLayout>(['columns', 'thread']), keep: value => value });

/** Añade un texto a lo que haya escrito en el chat de ese proyecto, sin enviarlo. */
export function writeLive(projectId: string, text: string) {
  const key = liveOpen.get()[projectId] || newDraft(projectId);
  if (text) liveDrafts.set(all => ({ ...all, [key]: [all[key], text].filter(Boolean).join('\n\n') }));
}

/** Hay algo escrito sin enviar en el chat en vivo de este proyecto. */
export const unsentLive = (projectId: string) => !!liveDrafts.get()[liveOpen.get()[projectId] || newDraft(projectId)]?.trim();
