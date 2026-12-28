import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { OrganizationEntity, OrganizationSnapshot } from '../../contracts/src/organization.ts';
import { OrganizationStore } from '../../storage/src/organization-store.ts';
import { OrganizationService } from './organization-service.ts';
import { isLocalAbsolutePath } from './security-primitives.ts';
import { currentEdition, readExtensionLibrary } from './local-extension-library.ts';
import type { DiscoveryProject } from './local-extension-discovery.ts';
import { selectExtensionInstructions } from './local-extension-selection.ts';

export interface ExtensionExecutionContext { projectId?: string; workspaceId?: string; projectRoot?: string }

function localRoot(entity: OrganizationEntity): string[] {
  return entity.location?.kind === 'local-path' && isLocalAbsolutePath(entity.location.value) ? [entity.location.value] : [];
}

/** ACP projects own a workspace entity for the folder. Native projects can set a folder directly. */
export function extensionProjects(snapshot: OrganizationSnapshot): DiscoveryProject[] {
  const active = new Map(snapshot.entities.filter(e => !e.archivedAt).map(e => [e.id, e]));
  const children = new Map<string, OrganizationEntity[]>();
  for (const relation of snapshot.relations) {
    const child = active.get(relation.childId);
    if (!child) continue;
    const list = children.get(relation.parentId) ?? [];
    list.push(child);
    children.set(relation.parentId, list);
  }
  const result: DiscoveryProject[] = [];
  for (const entity of active.values()) {
    if (entity.kind !== 'project') continue;
    const roots = new Set(localRoot(entity));
    for (const child of children.get(entity.id) ?? []) {
      if (child.kind === 'repository' || child.kind === 'workspace') {
        localRoot(child).forEach(path => roots.add(path));
        if (child.kind === 'repository') for (const workspace of children.get(child.id) ?? []) {
          if (workspace.kind === 'workspace') localRoot(workspace).forEach(path => roots.add(path));
        }
      }
    }
    for (const root of roots) result.push({ id: entity.id, name: entity.name, root });
  }
  return result;
}

const normalized = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);

function currentProject(snapshot: OrganizationSnapshot, context: ExtensionExecutionContext): string | undefined {
  const projects = snapshot.entities.filter(e => e.kind === 'project' && !e.archivedAt);
  const roots = extensionProjects(snapshot);
  if (context.projectRoot && !isLocalAbsolutePath(context.projectRoot)) return;
  const matchingRoots = new Set(roots.filter(p => context.projectRoot && normalized(p.root) === normalized(context.projectRoot)).map(p => p.id));
  if (context.projectId || context.workspaceId) {
    const matches = projects.filter(e => context.projectId
      ? e.id === context.projectId || e.source?.provider === 'acp-v1' && e.source.kind === 'project' && e.source.nativeId === context.projectId
      : context.workspaceId === 'arconte:project:v1:' + createHash('sha256').update(e.id).digest('hex'));
    if (matches.length !== 1) return;
    const id = matches[0]!.id;
    if (context.projectRoot && roots.some(p => p.id === id) && !matchingRoots.has(id)) return;
    return id;
  }
  return matchingRoots.size === 1 ? [...matchingRoots][0] : undefined;
}

/** The caller supplies the verified dispatch identity. The renderer never supplies membership or an extension list. */
export function resolveActiveExtensionSet(dataRoot: string, context: ExtensionExecutionContext, purpose: 'prompt' | 'commands' = 'prompt') {
  // Changing a manual program must neither restart an agent's session nor add
  // its name, description or source to any automatically assembled context.
  const enabled = readExtensionLibrary(dataRoot).items.filter(item => item.enabled && item.scope.mode !== 'pending' &&
    (purpose === 'commands' || currentEdition(item).descriptor.capability === 'instructions'));
  let project: string | undefined;
  const organizations = new Set<string>();
  if (enabled.some(item => item.scope.mode === 'selected') && existsSync(join(dataRoot, 'organization.sqlite'))) {
    const service = new OrganizationService(new OrganizationStore(dataRoot));
    try {
      const snapshot = service.snapshot();
      project = currentProject(snapshot, context);
      if (project) {
        const live = new Set(snapshot.entities.filter(e => e.kind === 'organization' && !e.archivedAt).map(e => e.id));
        for (const link of snapshot.relations) if (link.childId === project && live.has(link.parentId)) organizations.add(link.parentId);
      }
    } finally { service.close(); }
  }
  const eligible = enabled.filter(({ scope }) => scope.mode === 'global' || scope.mode === 'selected' && project &&
    (scope.projectIds.includes(project) || scope.organizationIds.some(id => organizations.has(id))));
  eligible.sort((a, b) => a.id.localeCompare(b.id));
  // A digest covers every authorized edition, including ones omitted from this turn's excerpts.
  const identity = createHash('sha256');
  const editions = eligible.map(item => {
    const edition = currentEdition(item);
    identity.update(JSON.stringify([item.id, item.current, item.revision, edition.descriptor.name, edition.descriptor.description]))
      .update('\0').update(edition.instructions).update('\0');
    return edition;
  });
  const sha256 = editions.length ? identity.digest('hex') : undefined;
  return { sha256, editions, instructionsFor: (prompt: string) => selectExtensionInstructions(editions, prompt) };
}

export function readActiveExtensionInstructions(dataRoot: string, context: ExtensionExecutionContext, prompt = ''): string {
  return resolveActiveExtensionSet(dataRoot, context).instructionsFor(prompt);
}
