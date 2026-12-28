import type { AcpWorkspaceApi } from '../../../../../packages/contracts/src/acp-workspace.ts';
import type { ContextMemoryApi, ContextMemoryImportResult } from '../../../../../packages/contracts/src/context-memory.ts';

export function migrationFolderKey(root: string): string {
  return root.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

export interface WorkspaceMigration {
  added: number;
  reused: number;
  failedFolders: string[];
  history: ContextMemoryImportResult | null;
  associationPending?: boolean;
  registeredOnly?: boolean;
}

export async function migrateWorkspace(
  folders: readonly string[],
  workspace: Pick<AcpWorkspaceApi, 'snapshot' | 'createProject'>,
  memory: Pick<ContextMemoryApi, 'importIncremental'>,
  discoveredHistory?: ContextMemoryImportResult,
): Promise<WorkspaceMigration> {
  const projects = new Set((await workspace.snapshot()).projects.map(project => migrationFolderKey(project.root)));
  const selection = new Map(folders.map(folder => [migrationFolderKey(folder), folder]));
  const result: WorkspaceMigration = { added: 0, reused: 0, failedFolders: [], history: discoveredHistory ?? null };

  for (const [key, folder] of selection) {
    if (projects.has(key)) {
      result.reused++;
      continue;
    }
    const name = folder.split(/[\\/]/).filter(Boolean).at(-1);
    try {
      await workspace.createProject(name?.slice(0, 100).toWellFormed() || 'Proyecto', folder);
      result.added++;
    } catch {
      result.failedFolders.push(folder);
    }
  }

  if (result.added + result.reused > 0) {
    try {
      if (discoveredHistory) {
        const attached = await memory.importIncremental({ reclassifyOnly: true });
        result.history = { ...discoveredHistory, snapshot: attached.snapshot };
      } else {
        // ACP projects are already persisted. Context memory reads them from the same data directory.
        result.history = await memory.importIncremental();
      }
    } catch {
      if (discoveredHistory) result.associationPending = true;
    }
  }
  return result;
}
