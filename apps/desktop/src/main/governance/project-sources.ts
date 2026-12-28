import { existsSync, lstatSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { OrganizationService } from '../../../../../packages/core/src/organization-service.ts';
import type { WorkflowProjectInfo } from '../../../../../packages/core/src/workflow-studio-service.ts';
import type { ArconteHubProjectInfo } from '../../../../../packages/contracts/src/arconte-hub.ts';
import { readAcpWorkspaceSources } from '../../../../../packages/storage/src/acp-workspace-store.ts';
import type { StoreSecretCipher } from '../../../../../packages/storage/src/store-security.ts';
import { OrganizationStore } from '../../../../../packages/storage/src/organization-store.ts';

type RegisteredProject = WorkflowProjectInfo & Pick<ArconteHubProjectInfo, 'registry'>;

interface CachedKnownProjectsEntry {
  stamp: string;
  projects: RegisteredProject[];
}

const knownProjectsCache = new Map<string, CachedKnownProjectsEntry>();

function watchedSourcePaths(dataRoot: string): [string, string, string] {
  return [
    join(dataRoot, 'acp', 'workspace-v1.json'),
    join(dataRoot, 'organization.sqlite'),
    join(dataRoot, 'organization.sqlite-wal'),
  ];
}

function statTokenSync(filePath: string): string {
  try {
    const st = lstatSync(filePath, { throwIfNoEntry: false, bigint: true });
    return st ? `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}` : 'missing';
  } catch {
    return 'error';
  }
}

async function statTokenAsync(filePath: string): Promise<string> {
  try {
    const st = await lstat(filePath, { bigint: true });
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    return 'error';
  }
}

function computeSourcesStampSync(dataRoot: string): string {
  return watchedSourcePaths(dataRoot).map(statTokenSync).join('|');
}

async function computeSourcesStampAsync(dataRoot: string): Promise<string> {
  const tokens = await Promise.all(watchedSourcePaths(dataRoot).map(statTokenAsync));
  return tokens.join('|');
}

function cloneProjects(projects: readonly RegisteredProject[], includeRegistry = false): RegisteredProject[] {
  return projects.map(({ registry, ...project }) => includeRegistry ? { ...project, registry } : project);
}

function loadKnownProjectsUncached(dataRoot: string, options?: { cipher?: StoreSecretCipher }): RegisteredProject[] {
  const byId = new Map<string, RegisteredProject>();
  try {
    const acpSources = readAcpWorkspaceSources(dataRoot, options?.cipher ? { cipher: options.cipher } : {});
    for (const project of acpSources.projects) {
      byId.set(project.id, {
        id: project.id,
        name: project.name,
        root: project.root,
        registry: 'workspace',
      });
    }
  } catch {
    /* Preserve Organization projects if ACP workspace state is unreadable. */
  }

  try {
    if (existsSync(join(dataRoot, 'organization.sqlite'))) {
      const store = new OrganizationStore(dataRoot);
      try {
        const snapshot = new OrganizationService(store).snapshot();
        const entitiesById = new Map(snapshot.entities.map(entity => [entity.id, entity]));
        for (const entity of snapshot.entities) {
          if (entity.kind !== 'project') continue;
          const id = entity.source?.provider === 'acp-v1' ? entity.source.nativeId : entity.id;
          if (entity.archivedAt) {
            byId.delete(id);
            continue;
          }
          let root: string | null = entity.location?.kind === 'local-path' ? entity.location.value : null;
          if (!root) {
            for (const rel of snapshot.relations) {
              if (rel.parentId !== entity.id) continue;
              const child = entitiesById.get(rel.childId);
              if (child && !child.archivedAt && child.location?.kind === 'local-path') {
                root = child.location.value;
                break;
              }
            }
          }
          const existing = byId.get(id);
          if (!existing) {
            byId.set(id, { id, name: entity.name, root, registry: 'organization' });
          } else {
            byId.set(id, { ...existing, name: entity.name, root: existing.root ?? root });
          }
        }
      } finally {
        store.close();
      }
    }
  } catch {
    /* Fail safe without crashing IPC if organization.sqlite cannot be opened. */
  }

  return [...byId.values()];
}

export function resolveKnownProjects(
  dataRoot: string,
  options?: { cipher?: StoreSecretCipher; includeRegistry?: boolean },
): RegisteredProject[] {
  const key = resolve(dataRoot);
  const cipherTag = options?.cipher?.isAvailable() ? 'enc' : 'plain';
  const stamp = `${computeSourcesStampSync(key)}|${cipherTag}`;
  const cached = knownProjectsCache.get(key);
  if (cached && cached.stamp === stamp) {
    return cloneProjects(cached.projects, options?.includeRegistry);
  }
  const projects = loadKnownProjectsUncached(key, options);
  knownProjectsCache.set(key, { stamp, projects });
  return cloneProjects(projects, options?.includeRegistry);
}

export async function resolveKnownProjectsAsync(
  dataRoot: string,
  options?: { cipher?: StoreSecretCipher },
): Promise<WorkflowProjectInfo[]> {
  const key = resolve(dataRoot);
  const cipherTag = options?.cipher?.isAvailable() ? 'enc' : 'plain';
  const stamp = `${await computeSourcesStampAsync(key)}|${cipherTag}`;
  const cached = knownProjectsCache.get(key);
  if (cached && cached.stamp === stamp) {
    return cloneProjects(cached.projects);
  }
  const projects = loadKnownProjectsUncached(key, options);
  knownProjectsCache.set(key, { stamp, projects });
  return cloneProjects(projects);
}

export function resolveDefaultRepoRoot(): string {
  const fromOut = resolve(__dirname, '..');
  if (existsSync(join(fromOut, 'package.json'))) return fromOut;
  return process.cwd();
}
