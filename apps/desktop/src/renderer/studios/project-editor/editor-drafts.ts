import type { ProjectEditorDocument, ProjectEditorFormat } from '../../../../../../packages/contracts/src/project-editor.ts';

/**
 * Borrador del editor por proyecto. Producción y calidad desmonta el panel al cambiar de pestaña o
 * de vista; sin esto, el texto editado y sin guardar se perdía sin aviso. Vive solo en memoria del
 * renderer durante la sesión: no se escribe en disco.
 */
export interface ProjectEditorDraft {
  path: string;
  format: ProjectEditorFormat | 'auto';
  document: ProjectEditorDocument | null;
  content: string;
  summary: string;
}

const MAX_DRAFTS = 32;
const drafts = new Map<string, ProjectEditorDraft>();

export function readEditorDraft(projectId: string): ProjectEditorDraft | undefined {
  return drafts.get(projectId);
}

export function saveEditorDraft(projectId: string, draft: ProjectEditorDraft): void {
  drafts.delete(projectId);
  drafts.set(projectId, draft);
  while (drafts.size > MAX_DRAFTS) {
    const oldest = drafts.keys().next().value;
    if (oldest === undefined) break;
    drafts.delete(oldest);
  }
}

export function clearEditorDrafts(): void {
  drafts.clear();
}
