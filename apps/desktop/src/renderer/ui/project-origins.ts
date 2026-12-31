import type { ArconteHubProjectInfo } from '../../../../../packages/contracts/src/arconte-hub.ts';
import type { ContextMemoryImportResult, ContextMemoryProvider } from '../../../../../packages/contracts/src/context-memory.ts';
import { migrationFolderKey } from './workspace-migration.ts';

const byName = new Intl.Collator('es', { numeric: true });

export const providerNames: Record<ContextMemoryProvider, string> = {
  codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity', opencode: 'OpenCode', gemini: 'Gemini CLI',
};

export function searchKey(value: string): string {
  return value.trim().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('\\', '/').toLowerCase();
}

export function registryName(project: ArconteHubProjectInfo): string {
  if (project.registry === 'workspace') return 'Proyectos';
  if (project.registry === 'organization') return 'Organización';
  return 'Registro local';
}

export function groupRegisteredProjects(projects: ArconteHubProjectInfo[]) {
  const groups = new Map<string, ArconteHubProjectInfo[]>();
  for (const project of projects) {
    // Keep distinct identities even when two registries refer to the same folder.
    const key = project.root ? 'folder:' + migrationFolderKey(project.root) : 'id:' + project.id;
    const group = groups.get(key) ?? [];
    group.push(project);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => byName.compare(a[0]!.name, b[0]!.name));
}

function nearest(key: string, folders: ReadonlyMap<string, unknown>): string | undefined {
  for (let at = key; at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) if (folders.has(at)) return at;
  return undefined;
}

export function suggestFolders(history: ContextMemoryImportResult, manual: readonly string[]) {
  const registered = new Set(history.snapshot.projects.map(project => migrationFolderKey(project.root)));
  const explicit = new Set(manual.map(migrationFolderKey));
  const folders = new Map<string, { root: string; manual: boolean; providers: Set<ContextMemoryProvider>; count: number }>();
  for (const root of [...manual, ...(history.discoveredProjectRoots ?? [])]) {
    const key = migrationFolderKey(root);
    if (!registered.has(key) && !folders.has(key)) {
      folders.set(key, { root, manual: explicit.has(key), providers: new Set(), count: 0 });
    }
  }
  if (!folders.size) return [];
  for (const conversation of history.snapshot.conversations) {
    if (conversation.classification.projectId) continue;
    // Lo hecho en una subcarpeta cuenta para la carpeta más cercana que la contiene.
    for (const key of new Set(conversation.cwds.flatMap(cwd => nearest(migrationFolderKey(cwd), folders) ?? []))) {
      const item = folders.get(key)!;
      item.providers.add(conversation.provider);
      item.count++;
    }
  }
  return [...folders.values()].sort((a, b) => Number(b.manual) - Number(a.manual) || b.count - a.count || byName.compare(a.root, b.root));
}
