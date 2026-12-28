import type { FormAnswers } from '../../../../packages/contracts/src/conversation-form.ts';
import type { CodexProjectRun, CodexProjectSnapshot } from '../../../../packages/contracts/src/codex-project.ts';
import type { CliAgentRun, CliAgentSnapshot } from '../../../../packages/contracts/src/cli-agent-project.ts';
import { draftVaultLimits } from '../../../../packages/contracts/src/draft-vault.ts';
import { either, flag, isRecord, list, shape, table, text, type Reader } from './kept-shapes.ts';

export const clients = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode', kimi: 'Kimi', deepseek: 'DeepSeek' };
export type ChatClient = keyof typeof clients;
export type Run = CodexProjectRun | CliAgentRun;
export type Snapshot = CodexProjectSnapshot | CliAgentSnapshot;
export const statusText = {
  running: 'Respondiendo…', cancelling: 'Cancelando…', completed: 'Completada',
  cancelled: 'Cancelada', failed: 'No completada', interrupted: 'Interrumpida',
};

export interface StudioTarget {
  studio: 'LIENZO' | 'FORJA';
  id: string;
  label: string;
  stamp: string;
  busy: boolean;
  instruction: string;
  context: string;
  example: string;
  initialPrompt?: string;
  sendLabel?: string;
  propose: (response: string) => { changes: Array<[string, string, string]>; apply: () => Promise<void> };
}
export interface ChatEntry {
  typed: string;
  run?: Run;
  stamp?: string;
  applied?: boolean;
  discarded?: boolean;
}
export interface QuestionDraft {
  answers?: Record<string, FormAnswers>;
  deferred?: boolean;
  prepared?: string;
}
export interface ChatDraft {
  questions?: Record<string, QuestionDraft>;
  prompt: string;
  file: string;
  model?: string;
  save?: boolean;
  history?: string;
  messages: Record<string, ChatEntry>;
  saved?: Record<string, { prompt: string; file: string }>;
  pending?: { harnessRunId?: string; prior: string[]; body: string; typed: string; file: string; stamp?: string };
  notice?: string;
  error?: string;
}
export const emptyChat: ChatDraft = { prompt: '', file: '', messages: {} };
export function isRunning(run: Run) {
  return run.status === 'running' || run.status === 'cancelling';
}

// Only Main can verify the provider account, extensions and project ownership again.
export function nativeThread(run?: Run) {
  if (!run?.dispatchAccountKey || run.status !== 'completed') return null;
  if ('provider' in run) {
    return run.provider === 'claude' && run.profileId === 'desktop:claude' && run.readOnly !== false ? run.sessionId : null;
  }
  return run.profileId === 'desktop:codex' && run.ephemeral === false && run.sandboxMode !== 'workspace-write'
    ? run.threadId ?? null : null;
}

type KeptChat = Omit<ChatDraft, 'messages' | 'notice' | 'error'>;
export const formAnswers = shape<FormAnswers>({ values: table(either(text, either(flag, list(text)))), comment: text }, {});
const composed = shape<{ prompt: string; file: string }>({ prompt: text, file: text }, {});
const keptChat = shape<KeptChat>({ prompt: text, file: text }, {
  model: text, save: flag, history: text, saved: table(composed),
  questions: table(shape<QuestionDraft>({}, { answers: table(formAnswers), deferred: flag, prepared: text })),
  pending: shape<NonNullable<ChatDraft['pending']>>({ prior: list(text), body: text, typed: text, file: text }, { harnessRunId: text, stamp: text }),
});
const optionalText = (value: unknown) => value == null || typeof value === 'string';
const finishedRun: Reader<Run> = value => isRecord(value) &&
  [value.id, value.projectId, value.prompt, value.file, value.output, value.startedAt].every(field => typeof field === 'string') &&
  typeof value.status === 'string' && Object.hasOwn(statusText, value.status) && !isRunning(value as unknown as Run) &&
  [value.model, value.message, value.effort, value.requestedModel].every(optionalText) &&
  (value.generatedImages === undefined || list(shape<{ relativePath: string }>({ relativePath: text }, {}))(value.generatedImages))
  ? value as unknown as Run : undefined;
const keptTurns = table(shape<ChatEntry>({ typed: text }, { run: finishedRun, stamp: text, applied: flag, discarded: flag }));
const room = draftVaultLimits.value - 1024;
const size = (value: unknown) => JSON.stringify(value).length;

export function readChat(value: unknown): ChatDraft | undefined {
  const draft = keptChat(value);
  return draft && { ...draft, messages: {} };
}
/** Los avisos pertenecen al intento que los mostró. Los turnos se guardan aparte, con `keepTurns`. */
export function keepChat({ messages, notice, error, ...draft }: ChatDraft): KeptChat | undefined {
  // Lo que se está escribiendo siempre cabe: antes ceden las respuestas y los borradores apartados más antiguos.
  for (const part of ['questions', 'saved'] as const) {
    while (Object.keys(draft[part] ?? {}).length && size(draft) > room) draft[part] = Object.fromEntries(Object.entries(draft[part]!).slice(1));
  }
  const empty = !Object.keys(messages).length &&
    Object.values(draft).every(value => !value || typeof value === 'object' && !Object.keys(value).length);
  return empty ? undefined : draft;
}
export const readTurns: Reader<Record<string, ChatEntry>> = keptTurns;
/** Los turnos más recientes que caben. La respuesta completa también está en el historial del proyecto. */
export function keepTurns(messages: Record<string, ChatEntry>): Record<string, ChatEntry> | undefined {
  const kept: Array<[string, ChatEntry]> = [];
  let left = room;
  for (const [id, entry] of Object.entries(messages).reverse()) {
    const fits = [entry, { ...entry, run: undefined }].find(value => size([id, value]) <= left);
    if (!fits) break;
    left -= size([id, fits]);
    kept.unshift([id, fits]);
  }
  return kept.length ? Object.fromEntries(kept) : undefined;
}

export function relevantRuns(snapshot: Snapshot | null, projectId: string, client: ChatClient) {
  return (snapshot?.runs ?? []).filter(run => run.projectId === projectId &&
    ('provider' in run ? run.provider === client : client === 'codex'));
}

/** Aparta lo escrito al abrir otra conversación, sin perder el borrador que ya esperaba en esta. */
export function setAside({ prompt, file, history, saved = {} }: ChatDraft): NonNullable<ChatDraft['saved']> {
  if (!prompt && !file) return { ...saved };
  const id = history ?? 'new';
  const waiting = saved[id];
  const both = waiting?.prompt.trim() && waiting.prompt !== prompt ? [waiting.prompt, prompt].filter(text => text.trim()).join('\n\n') : prompt;
  return { ...saved, [id]: { prompt: both, file: file || waiting?.file || '' } };
}

function pendingRun(sent: ChatDraft['pending'], runs: Run[]) {
  if (!sent) return;
  const matches = runs.filter(row => row.prompt === sent.body && row.file === sent.file &&
    (sent.harnessRunId ? sent.harnessRunId === row.harnessRunId : !sent.prior.includes(row.id)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function reconcileChat(draft: ChatDraft, runs: Run[]): ChatDraft {
  const sent = draft.pending;
  if (!sent) return draft;
  const match = pendingRun(sent, runs);
  if (!match || isRunning(match)) return draft;
  const completed = match.status === 'completed';
  const same = draft.prompt === sent.typed && draft.file === sent.file;
  return {
    ...draft, pending: undefined, history: completed ? match.id : draft.history,
    messages: Object.fromEntries([...Object.entries(draft.messages),
      [match.id, { typed: sent.typed, stamp: sent.stamp, ...(sent.stamp ? {run:match} : {}) }],
    ].slice(sent.stamp ? -24 : 0)),
    ...(same && completed ? { prompt: '', file: '' } : {}),
    notice: completed ? '' : 'Tu mensaje se conserva como borrador. Puedes revisarlo y volver a enviarlo.',
  };
}

export function visibleRuns(draft: ChatDraft, runs: Run[], studio: boolean) {
  const selected = runs.find(row => row.id === draft.history);
  const thread = studio ? null : nativeThread(selected);
  const pending = pendingRun(draft.pending, runs);
  if (studio) {
    const previous = Object.entries(draft.messages).flatMap(([id, entry]) => runs.find(r => r.id === id) ?? entry.run ?? []);
    return pending ? [...previous, pending] : previous;
  }
  return runs.filter(row => row === selected || Object.hasOwn(draft.messages, row.id) ||
    (thread && nativeThread(row) === thread) ||
    row === pending
  ).reverse();
}
