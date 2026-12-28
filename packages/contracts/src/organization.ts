import type { Task } from './task.ts';
import type { AcpProject, AcpTask } from './acp-workspace.ts';

export const organizationKinds = ['organization', 'product', 'project', 'repository', 'workspace'] as const;
export type OrganizationKind = typeof organizationKinds[number];
/** A location describes an association. It never authorizes reading or moving files. */
export interface OrganizationLocation { kind: 'local-path' | 'remote-url'; value: string }
/** Native identifiers are opaque data, including legacy tabs/newlines. */
export interface OrganizationSourceRef {
  provider: 'tasks-v1' | 'acp-v1'; kind: 'workspace' | 'project' | 'task'; nativeId: string;
}
export interface OrganizationEntity {
  id: string; kind: OrganizationKind; name: string; revision: number;
  createdAt: string; updatedAt: string; archivedAt: string | null;
  location: OrganizationLocation | null; source: OrganizationSourceRef | null;
}
export interface OrganizationRelation { parentId: string; childId: string; createdAt: string }
export interface OrganizationTaskReference {
  id: string; source: OrganizationSourceRef; contextId: string;
  title: string; createdAt: string; available: boolean;
}
export interface OrganizationSnapshot {
  schemaVersion: 1; entities: OrganizationEntity[]; relations: OrganizationRelation[];
  taskReferences: OrganizationTaskReference[];
}
export interface CreateOrganizationEntity {
  kind: OrganizationKind; name: string; location?: OrganizationLocation | null;
}
export interface UpdateOrganizationEntity {
  id: string; expectedRevision: number; name: string; location?: OrganizationLocation | null;
}
export interface ArchiveOrganizationEntity { id: string; expectedRevision: number; archived: boolean }
export interface CreateProjectTask { projectId: string; expectedRevision: number; title: string }
export interface OrganizationRelationInput {
  parentId: string; childId: string; parentRevision: number; childRevision: number;
}
/** Complete authoritative snapshots, read by the caller; this service never opens the sources. */
export interface OrganizationSources {
  tasks: readonly Pick<Task, 'id' | 'workspaceId' | 'title' | 'createdAt'>[];
  acpProjects: readonly Pick<AcpProject, 'id' | 'name' | 'root' | 'createdAt'>[];
  acpTasks: readonly Pick<AcpTask, 'id' | 'projectId' | 'title' | 'createdAt'>[];
}
export interface OrganizationApi {
  snapshot(): Promise<OrganizationSnapshot>;
  create(input: CreateOrganizationEntity): Promise<OrganizationSnapshot>;
  update(input: UpdateOrganizationEntity): Promise<OrganizationSnapshot>;
  setArchived(input: ArchiveOrganizationEntity): Promise<OrganizationSnapshot>;
  relate(input: OrganizationRelationInput): Promise<OrganizationSnapshot>;
  unrelate(input: OrganizationRelationInput): Promise<OrganizationSnapshot>;
  createProjectTask(input: CreateProjectTask): Promise<OrganizationSnapshot>;
}
export type OrganizationErrorCode = 'invalid-input' | 'not-found' | 'stale-revision' | 'archived' |
  'already-related' | 'not-related' | 'incompatible-kinds' | 'incompatible-store' | 'closed' |
  'invalid-task-title';
export class OrganizationError extends Error {
  readonly code: OrganizationErrorCode;
  constructor(code: OrganizationErrorCode, message: string) { super(message); this.name = 'OrganizationError'; this.code = code; }
}
export const organizationContainment: readonly (readonly [OrganizationKind, OrganizationKind])[] = [
  ['organization', 'project'], ['product', 'project'], ['project', 'repository'], ['project', 'workspace'], ['repository', 'workspace'],
];
