import type { ReadDeliverableResult } from '../../../../../../packages/contracts/src/deliverables.ts';

export interface EditDraft {
  mode: 'replace-content' | 'patch-range';
  start: string;
  end: string;
  text: string | null;
  summary: string;
  note: string;
}

export const initialDraft: EditDraft = {
  mode: 'replace-content', start: '1', end: '1', text: null,
  summary: 'Actualización del entregable', note: 'Edición manual en ARCONTE',
};

// El servicio cuenta el salto final como una línea vacía y acepta ambos extremos.
export function editSelection(content: string, draft: EditDraft) {
  const partial = draft.mode === 'patch-range';
  const lines = partial && content ? content.replace(/\r\n?/g, '\n').split('\n') : [];
  const start = Number(draft.start);
  const end = Number(draft.end);
  const valid = !partial || (Number.isInteger(start) && Number.isInteger(end)
    && start >= 1 && start <= end && end <= lines.length);
  const original = !partial ? content : valid ? lines.slice(start - 1, end).join('\n') : '';
  const text = draft.text ?? original;
  const dirty = text !== original;
  const pending = dirty || draft.summary !== initialDraft.summary || draft.note !== initialDraft.note;
  return { start, end, count: lines.length, valid, text, dirty, pending };
}

// El panel se desmonta al navegar. Solo se guardan en memoria los borradores editados.
const drafts = new Map<string, { hash: string | null; version: number; draft: EditDraft }>();
function key({ deliverable }: ReadDeliverableResult) {
  return JSON.stringify([deliverable.projectId, deliverable.id]);
}

export function rememberDraft(file: ReadDeliverableResult, draft: EditDraft | null) {
  drafts.delete(key(file));
  if (!draft) return;
  drafts.set(key(file), { hash: file.currentDiskSha256, version: file.deliverable.currentVersion, draft });
  if (drafts.size > 32) drafts.delete(drafts.keys().next().value!);
}

export function recoverDraft(file: ReadDeliverableResult) {
  const cached = drafts.get(key(file));
  if (!cached) return { draft: initialDraft, conflict: null };
  if (cached.version !== file.deliverable.currentVersion || cached.hash !== file.currentDiskSha256) {
    return { draft: initialDraft, conflict: cached.draft };
  }
  return { draft: cached.draft, conflict: null };
}
