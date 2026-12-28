import type { FormAnswers } from '../../../../packages/contracts/src/conversation-form.ts';
import { formAnswers } from './chat-session-model.ts';
import { flag, shape, table, text } from './kept-shapes.ts';
import { keptRecord } from './kept-state.ts';

const written = { read: text, keep: (value: string) => value || undefined };

// Proyectos con agente. Cada agente conserva su propio texto.
export const acpDrafts = keptRecord('acp', written);
export const acpTaskTitles = keptRecord('acp-title', written);
export const acpAnswers = keptRecord('acp-answers', {
  read: table(formAnswers), keep: (value: Record<string, FormAnswers>) => Object.keys(value).length ? value : undefined,
});
export interface RunDraft { file: string; prompt: string }
const runDraft = {
  read: shape<RunDraft>({ file: text, prompt: text }, {}),
  keep: (value: RunDraft) => value.file || value.prompt ? value : undefined,
};
export const codexDrafts = keptRecord('codex', runDraft);
export const codexModels = keptRecord('codex-model', written);
export const cliDrafts = keptRecord('cli', runDraft);
export const cliModels = keptRecord('cli-model', written);
export const cliSessions = keptRecord('cli-session', { read: flag, keep: value => value });

export interface SideDraft { file: string; start: string; end: string; question: string }
export const sideDrafts = keptRecord('side', {
  read: shape<SideDraft>({ file: text, start: text, end: text, question: text }, {}),
  keep: value => Object.values(value).some(Boolean) ? value : undefined,
});
export const sideProject = keptRecord('side-project', written);

export const localTaskTitle = keptRecord('local-task', written);
