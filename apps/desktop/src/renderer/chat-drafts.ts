import type { FormAnswers } from '../../../../packages/contracts/src/conversation-form.ts';
import type { InboxClient, InboxParticipant } from '../../../../packages/contracts/src/chat-inbox.ts';
import type { WorkAgent, WorkJob } from '../../../../packages/contracts/src/chat-work.ts';
import type { FreeDraft } from './chat-inbox.tsx';
import type { DirectClient } from './chat-provider.tsx';
import type { ChatMode } from './chat-work-modes.tsx';
import type { PlanEdit, WorkDraft } from './chat-work.tsx';
import { clients, emptyChat, formAnswers, keepChat, keepTurns, readChat, readTurns, type ChatClient, type ChatDraft, type ChatEntry, type StudioTarget } from './chat-session-model.ts';
import { list, oneOf, shape, table, text } from './kept-shapes.ts';
import { keptRecord } from './kept-state.ts';
import { liveOpen, unsentLive } from './live-chat/live-drafts.ts';

export interface ChatPlace {
  projectId: string;
  studio?: Pick<StudioTarget, 'studio' | 'id'>;
}
export const chatKey = ({ projectId, studio }: ChatPlace, client: ChatClient) =>
  JSON.stringify([projectId, client, studio?.studio, studio?.id]);

// Los turnos van aparte: así cada tecla solo vuelve a guardar lo que se escribe.
const turns = keptRecord<Record<string, ChatEntry>>('chat-turns', { read: readTurns, keep: keepTurns });
export const chats = keptRecord<ChatDraft>('chat', {
  read: (value, key) => {
    const draft = readChat(value);
    return draft && { ...draft, messages: turns.get()[key] ?? {} };
  },
  keep: keepChat,
});
export function writeChat(key: string, patch: Partial<ChatDraft>) {
  const next = { ...(chats.get()[key] ?? emptyChat), ...patch };
  turns.set(all => ({ ...all, [key]: next.messages }));
  chats.set(all => ({ ...all, [key]: next }));
}

const written = { read: text, keep: (value: string) => value || undefined };
/** Conversación de Antigravity abierta en cada proyecto. Vacía cuando es un chat nuevo. */
export const agyThreads = keptRecord('agy-thread', written);
export const agyDrafts = keptRecord('agy', written);
/** Adjunto que dejó en su cliente cada texto que pasó a Antigravity, que aquí no los admite. */
const agyFiles = keptRecord<{ key: string; file: string }>('agy-file', { read: shape({ key: text, file: text }, {}), keep: value => value });
// Enviado o borrado ese texto, el adjunto no es de lo que se escriba después.
agyDrafts.subscribe(() => {
  const drafts = agyDrafts.get(), files = Object.entries(agyFiles.get()), kept = files.filter(([key]) => drafts[key]?.trim());
  if (kept.length < files.length) agyFiles.set(Object.fromEntries(kept));
});
/** El adjunto de lo escrito en Antigravity, si sigue solo en el cliente del que salió. */
function waitingFile(key: string) {
  const left = agyFiles.get()[key], there = left && chats.get()[left.key];
  return there && !there.pending && !there.prompt.trim() && there.file === left.file ? left : undefined;
}
/** Al enviarlo, lo escrito pasa a la conversación que se crea para él. Si no llega a salir, sigue teniendo su adjunto. */
export function moveAgyDraft(from: string, to: string, text: string) {
  const left = agyFiles.get()[from];
  agyDrafts.set(all => ({ ...all, [from]: '', [to]: text }));
  if (left) agyFiles.set(all => ({ ...all, [to]: left }));
}
/** Respuestas a medias de los formularios, por mensaje y pregunta. */
export const agyAnswers = keptRecord('agy-answers', {
  read: table(formAnswers), keep: (value: Record<string, FormAnswers>) => Object.keys(value).length ? value : undefined,
});

export const clientNames: Record<DirectClient, string> = { ...clients, antigravity: 'Antigravity', gemini: 'Gemini' };
export const chatClients = keptRecord<DirectClient>('chat-client', {
  read: oneOf(Object.keys(clientNames) as DirectClient[]), keep: value => value,
});
/** El cliente de este chat o, si es nuevo, el último que se eligió en la misma superficie. */
export function clientAt({ projectId, studio }: ChatPlace, choices = chatClients.get()): DirectClient {
  return choices[JSON.stringify([projectId, studio?.studio, studio?.id])] ?? choices[JSON.stringify([studio?.studio ?? 'chat'])] ?? 'codex';
}

export function openClient({ projectId, studio }: ChatPlace, client: DirectClient) {
  chatClients.set(all => ({ ...all, [JSON.stringify([projectId, studio?.studio, studio?.id])]: client, [JSON.stringify([studio?.studio ?? 'chat'])]: client }));
}

function composer(place: ChatPlace, client: DirectClient) {
  if (client === 'antigravity' || client === 'gemini') {
    const thread = agyThreads.get()[place.projectId] ?? '';
    const key = JSON.stringify([place.projectId, thread]);
    return {
      key, prompt: agyDrafts.get()[key] ?? '', file: '', busy: false,
      write(prompt: string) {
        // Fijar la conversación evita que una tarea en curso oculte lo que se trae.
        agyThreads.set(all => ({ ...all, [place.projectId]: thread }));
        agyDrafts.set(all => ({ ...all, [key]: prompt }));
      },
    };
  }
  const key = chatKey(place, client);
  const draft = chats.get()[key] ?? emptyChat;
  return {
    key, prompt: draft.prompt, file: draft.file, busy: !!draft.pending,
    write: (prompt: string, file: string) => writeChat(key, { prompt, file, ...(prompt ? {} : { notice: '' }) }),
  };
}

/** Hay algo escrito o un envío por confirmar en el chat que está a la vista. */
export function unsentAt(place: ChatPlace) {
  const { prompt, busy } = composer(place, clientAt(place));
  return busy || !!prompt.trim();
}

/**
 * Cambia de cliente y lleva consigo lo escrito y su adjunto. Nunca sustituye otro borrador, aunque solo sea un
 * adjunto, ni mueve un envío en curso: devuelve `stayed` cuando el texto se queda en el cliente anterior.
 */
export function changeClient(place: ChatPlace, next: DirectClient): 'stayed' | undefined {
  const from = composer(place, clientAt(place));
  const to = composer(place, next);
  openClient(place, next);
  if (from.key === to.key || from.busy || !from.prompt.trim()) return;
  const waiting = waitingFile(from.key);
  if (to.busy || to.prompt.trim() || to.file && to.key !== waiting?.key) return 'stayed';
  if (waiting) writeChat(waiting.key, { file: '' });
  to.write(from.prompt, from.file || waiting?.file || '');
  // Antigravity no admite adjuntos aquí: el archivo espera en su cliente.
  const stays = next === 'antigravity' || next === 'gemini' ? from.file : '';
  from.write('', stays);
  if (stays) agyFiles.set(all => ({ ...all, [to.key]: { key: from.key, file: stays } }));
}

const inboxClient = oneOf<InboxClient>(['codex', 'claude']);
/** Texto del chat libre, por conversación. */
export const freeDrafts = keptRecord<FreeDraft>('free', {
  read: shape<FreeDraft>({ text }, {
    members: list(shape<InboxParticipant>({ client: inboxClient, model: text }, {})),
    file: text, client: inboxClient, model: text, uncertain: text, sending: text, projectId: text,
  }),
  // Tras un cierre nadie espera la respuesta: el envío en curso queda por comprobar en el historial.
  keep: ({ sending, ...draft }) => draft.text.trim() || draft.file || draft.members?.length || draft.uncertain || sending
    ? { ...draft, uncertain: draft.uncertain ?? sending } : undefined,
});

const agent = oneOf<WorkAgent>(['codex', 'claude-code']);
const planEdit = shape<PlanEdit>({ id: text, jobs: list(shape<WorkJob>({ agent, instruction: text }, {})) }, {});
const workKey = (project: { id: string; root: string }, mode: ChatMode) => JSON.stringify([project.id, project.root, mode]);
/** Encargos por preparar, por proyecto y modo. */
export const workDrafts = keptRecord<WorkDraft>('work', {
  read: shape<WorkDraft>({ prompt: text, files: text, agent }, {
    models: shape<NonNullable<WorkDraft['models']>>({}, { codex: text, 'claude-code': text }), edit: planEdit, pendingEdit: planEdit, closed: text,
  }),
  keep: draft => draft.prompt.trim() || draft.files.trim() || draft.edit || draft.pendingEdit || draft.closed ? draft : undefined,
});

export interface ChatSpot { chat: string | null; projectId: string; mode: ChatMode }
export const lastPlace = keptRecord<ChatSpot>('chat-place', {
  read: value => {
    const spot = shape<Omit<ChatSpot, 'chat'>>({ projectId: text, mode: oneOf<ChatMode>(['direct', 'live', 'individual', 'mentions', 'auto']) }, {})(value);
    return spot && { ...spot, chat: text((value as { chat?: unknown }).chat) ?? null };
  },
  keep: value => value,
});
/** El último chat abierto, si tiene algo sin enviar o un equipo a medias y su proyecto sigue disponible. */
export function unfinishedPlace(projects: Array<{ id: string; root: string }>): ChatSpot | undefined {
  const { last } = lastPlace.get();
  if (!last) return;
  const project = projects.find(item => item.id === last.projectId);
  if (last.projectId && !project) return;
  const free = last.chat ? freeDrafts.get()[last.chat] : undefined;
  const unfinished = last.chat ? !!free && (!!free.text.trim() || !!free.uncertain)
    : !!project && (last.mode === 'direct' ? unsentAt({ projectId: project.id })
      : last.mode === 'live' ? !!liveOpen.get()[project.id] || unsentLive(project.id) : !!workDrafts.get()[workKey(project, last.mode)]?.prompt.trim());
  return unfinished ? last : undefined;
}
