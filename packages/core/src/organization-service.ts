import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import {
  OrganizationError, organizationContainment, organizationKinds,
  type ArchiveOrganizationEntity, type CreateOrganizationEntity, type OrganizationEntity,
  type OrganizationKind, type OrganizationLocation, type OrganizationRelationInput,
  type CreateProjectTask, type OrganizationSnapshot, type OrganizationSourceRef, type OrganizationSources, type OrganizationTaskReference,
  type UpdateOrganizationEntity,
} from '../../contracts/src/organization.ts';
import { OrganizationStore } from '../../storage/src/organization-store.ts';
import type { CreateTaskInput, Task } from '../../contracts/src/task.ts';

const control = /[\u0000-\u001f\u007f]/;
const ownIdentifier = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const now = (): string => new Date().toISOString();
function invalid(message: string): never { throw new OrganizationError('invalid-input', message); }
function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Los datos de organización no son válidos.');
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !ownIdentifier.test(value)) invalid('El identificador de organización no es válido.');
  return value;
}
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) >= Number.MAX_SAFE_INTEGER) invalid('La revisión de organización no es válida.');
  return Number(value);
}
function name(value: unknown): string {
  if (typeof value !== 'string' || !value.isWellFormed() || control.test(value) || !value.trim() || value.trim().length > 180) invalid('Escribe un nombre de 1 a 180 caracteres, sin caracteres de control.');
  return value.trim();
}
function kind(value: unknown): OrganizationKind {
  if (!organizationKinds.includes(value as OrganizationKind)) invalid('El tipo de organización no es válido.');
  return value as OrganizationKind;
}
function location(value: unknown, entityKind: OrganizationKind): OrganizationLocation | null {
  if (value === null || value === undefined) return null;
  if (!['repository', 'workspace'].includes(entityKind)) invalid('Solo los repositorios y espacios de trabajo tienen una ubicación.');
  object(value);
  if (typeof value.value !== 'string' || !value.value.isWellFormed() || !value.value.trim() || value.value.length > 32000 || control.test(value.value)) invalid('La ubicación no es válida.');
  const text = value.value.trim();
  if (value.kind === 'local-path') {
    if (!isAbsolute(text)) invalid('La carpeta debe indicarse mediante una ruta absoluta.');
    // Descriptive reference only: no stat, traversal, create, open, or execution.
    return { kind: 'local-path', value: text };
  }
  if (value.kind === 'remote-url') {
    if (entityKind !== 'repository') invalid('Los espacios de trabajo solo admiten una carpeta local.');
    if (text.length > 2048) invalid('La dirección remota es demasiado larga.');
    let accepted = false;
    try {
      const url = new URL(text);
      accepted = url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.search && !url.hash &&
        !/[\s?#\\]/.test(text) && !control.test(decodeURIComponent(url.pathname)) && /^https:\/\//i.test(text);
    } catch { /* Not an allowed remote reference. */ }
    if (!accepted) invalid('Usa una dirección HTTPS sin credenciales, parámetros ni fragmentos.');
    return { kind: 'remote-url', value: text };
  }
  return invalid('El tipo de ubicación no es válido.');
}
function sourceText(value: unknown, max = 4096): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length === 0 || value.length > max) invalid('La referencia de origen no es válida.');
  return value; // Never trim or normalize legacy identifiers.
}
function date(value: unknown): string {
  const text = sourceText(value, 100);
  if (!Number.isFinite(Date.parse(text))) invalid('La fecha de origen no es válida.');
  return text;
}
function clipDisplayText(wellFormed: string, limit: number): string {
  const text = wellFormed.slice(0, limit);
  return text.isWellFormed() ? text : text.slice(0, -1);
}
function sourceLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') invalid('El texto de origen no es válido.');
  // 0.1.11 could persist isolated UTF-16 surrogates. Repair only the catalog's display copy.
  const label = clipDisplayText(value.toWellFormed(), 4096);
  return label.trim() ? label : fallback;
}
function displayName(value: string, fallback: string): string {
  return clipDisplayText(value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim(), 180) || fallback;
}
function taskReference(provider: OrganizationSourceRef['provider'], nativeId: string, contextId: string,
  title: string, createdAt: string): OrganizationTaskReference {
  const id = createHash('sha256').update(JSON.stringify([provider, 'task', nativeId])).digest('hex');
  return { id, source: { provider, kind: 'task', nativeId }, contextId, title, createdAt, available: true };
}
function taskOrder(a: OrganizationTaskReference, b: OrganizationTaskReference): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}
/** A reserved scope for a project, distinct from user-visible legacy workspace names. */
function projectTaskScope(projectId: string): string {
  return 'arconte:project:v1:' + createHash('sha256').update(projectId).digest('hex');
}
type Row = Record<string, unknown>;
function fromRow(row: Row): OrganizationEntity {
  return {
    id: String(row.id), kind: row.kind as OrganizationKind, name: String(row.name), revision: Number(row.revision),
    createdAt: String(row.createdAt), updatedAt: String(row.updatedAt), archivedAt: row.archivedAt === null ? null : String(row.archivedAt),
    location: row.locationKind === null ? null : { kind: row.locationKind as OrganizationLocation['kind'], value: String(row.locationValue) },
    source: row.sourceProvider === null ? null : { provider: row.sourceProvider as OrganizationSourceRef['provider'], kind: row.sourceKind as OrganizationSourceRef['kind'], nativeId: String(row.nativeId) },
  };
}

/** Local organization and validation of where an explicitly created task belongs. */
export class OrganizationService {
  private readonly store: OrganizationStore;
  // Never persist task text or IDs: deleting the Tasks database must really remove its content.
  private taskReferences: OrganizationSnapshot['taskReferences'] = [];
  constructor(store: OrganizationStore) { this.store = store; }
  snapshot(): OrganizationSnapshot {
    this.store.assertOpen();
    const db = this.store.database;
    // One read transaction prevents a mixed snapshot if another legitimate connection commits.
    db.exec('BEGIN');
    try {
      const result: OrganizationSnapshot = {
        schemaVersion: 1,
        entities: db.prepare('SELECT * FROM entities ORDER BY createdAt,id').all().map(fromRow),
        relations: db.prepare('SELECT parentId,childId,createdAt FROM relations ORDER BY parentId,childId').all() as unknown as OrganizationSnapshot['relations'],
        taskReferences: structuredClone(this.taskReferences),
      };
      db.exec('COMMIT'); return result;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* Keep read failure. */ } throw error; }
  }
  private get(identifier: string): OrganizationEntity {
    const row = this.store.database.prepare('SELECT * FROM entities WHERE id=?').get(identifier);
    if (!row) throw new OrganizationError('not-found', 'El elemento de organización ya no existe.');
    return fromRow(row);
  }
  private expected(identifier: string, expectedRevision: number): OrganizationEntity {
    const entity = this.get(identifier);
    if (entity.revision !== expectedRevision) throw new OrganizationError('stale-revision', 'Este elemento cambió. Actualiza la vista antes de guardar.');
    return entity;
  }
  private active(entity: OrganizationEntity): void {
    if (entity.archivedAt !== null) throw new OrganizationError('archived', 'Restaura el elemento archivado antes de modificarlo o añadir relaciones.');
  }
  private log(entityId: string, rev: number, action: string, at: string, detail: unknown): void {
    this.store.database.prepare('INSERT INTO changes(entityId,revision,action,at,detail) VALUES(?,?,?,?,?)')
      .run(entityId, rev, action, at, JSON.stringify(detail));
  }
  private insert(entityKind: OrganizationKind, entityName: string, place: OrganizationLocation | null,
    source: OrganizationSourceRef | null = null, createdAt = now()): string {
    const identifier = randomUUID();
    this.store.database.prepare(`INSERT INTO entities(id,kind,name,revision,createdAt,updatedAt,archivedAt,
      locationKind,locationValue,sourceProvider,sourceKind,nativeId) VALUES(?,?,?,0,?,?,NULL,?,?,?,?,?)`)
      .run(identifier, entityKind, entityName, createdAt, createdAt, place?.kind ?? null, place?.value ?? null,
        source?.provider ?? null, source?.kind ?? null, source?.nativeId ?? null);
    this.log(identifier, 0, 'created', createdAt, { kind: entityKind, name: entityName, location: place, source });
    return identifier;
  }
  private bump(entity: OrganizationEntity, action: string, detail: unknown, at: string): void {
    if (entity.revision >= Number.MAX_SAFE_INTEGER - 1) invalid('Se alcanzó el límite de revisiones del elemento.');
    const changed = this.store.database.prepare('UPDATE entities SET revision=revision+1,updatedAt=? WHERE id=? AND revision=?')
      .run(at, entity.id, entity.revision);
    if (changed.changes !== 1) throw new OrganizationError('stale-revision', 'La organización cambió antes de guardar.');
    this.log(entity.id, entity.revision + 1, action, at, detail);
  }
  create(input: CreateOrganizationEntity): OrganizationSnapshot {
    object(input); const entityKind = kind(input.kind); const entityName = name(input.name); const place = location(input.location, entityKind);
    this.store.transaction(() => this.insert(entityKind, entityName, place));
    return this.snapshot();
  }
  update(input: UpdateOrganizationEntity): OrganizationSnapshot {
    object(input); const identifier = id(input.id); const rev = revision(input.expectedRevision); const entityName = name(input.name);
    this.store.transaction(() => {
      const entity = this.expected(identifier, rev); this.active(entity);
      const place = input.location === undefined ? entity.location : location(input.location, entity.kind);
      if (entity.name === entityName && JSON.stringify(entity.location) === JSON.stringify(place)) return;
      const at = now();
      this.store.database.prepare('UPDATE entities SET name=?,locationKind=?,locationValue=? WHERE id=?')
        .run(entityName, place?.kind ?? null, place?.value ?? null, entity.id);
      this.bump(entity, 'updated', { before: { name: entity.name, location: entity.location }, after: { name: entityName, location: place } }, at);
    });
    return this.snapshot();
  }
  setArchived(input: ArchiveOrganizationEntity): OrganizationSnapshot {
    object(input); const identifier = id(input.id); const rev = revision(input.expectedRevision);
    if (typeof input.archived !== 'boolean') invalid('El estado de archivo no es válido.');
    this.store.transaction(() => {
      const entity = this.expected(identifier, rev);
      if ((entity.archivedAt !== null) === input.archived) return;
      const at = now();
      this.store.database.prepare('UPDATE entities SET archivedAt=? WHERE id=?').run(input.archived ? at : null, entity.id);
      this.bump(entity, input.archived ? 'archived' : 'restored', { archived: input.archived }, at);
    });
    return this.snapshot();
  }
  /** Archiva o restaura un proyecto de «Proyectos con agente» y su carpeta cuando allí se quita o se vuelve a añadir. */
  setSourceProjectArchived(projectId: string, archived: boolean): void {
    const nativeId = sourceText(projectId);
    this.store.transaction(() => {
      const at = now();
      const rows = this.store.database.prepare("SELECT * FROM entities WHERE sourceProvider='acp-v1' AND sourceKind IN ('project','workspace') AND nativeId=?").all(nativeId);
      for (const entity of rows.map(fromRow)) {
        if ((entity.archivedAt !== null) === archived) continue;
        this.store.database.prepare('UPDATE entities SET archivedAt=? WHERE id=?').run(archived ? at : null, entity.id);
        this.bump(entity, archived ? 'archived' : 'restored', { archived }, at);
      }
    });
  }
  private relation(input: OrganizationRelationInput, remove: boolean): OrganizationSnapshot {
    object(input); const parentId = id(input.parentId); const childId = id(input.childId);
    const parentRevision = revision(input.parentRevision); const childRevision = revision(input.childRevision);
    if (parentId === childId) invalid('Un elemento no puede contenerse a sí mismo.');
    this.store.transaction(() => {
      const parent = this.expected(parentId, parentRevision); const child = this.expected(childId, childRevision);
      if (!remove) { this.active(parent); this.active(child); }
      if (!organizationContainment.some(([p, c]) => p === parent.kind && c === child.kind)) {
        throw new OrganizationError('incompatible-kinds', 'Estos tipos de elemento no pueden relacionarse en ese orden.');
      }
      const exists = this.store.database.prepare('SELECT 1 FROM relations WHERE parentId=? AND childId=?').get(parentId, childId);
      if (remove && !exists) throw new OrganizationError('not-related', 'La relación ya no existe.');
      if (!remove && exists) throw new OrganizationError('already-related', 'Estos elementos ya están relacionados.');
      const at = now();
      if (remove) this.store.database.prepare('DELETE FROM relations WHERE parentId=? AND childId=?').run(parentId, childId);
      else this.store.database.prepare('INSERT INTO relations(parentId,childId,createdAt) VALUES(?,?,?)').run(parentId, childId, at);
      const detail = { parentId, childId }; const action = remove ? 'unrelated' : 'related';
      this.bump(parent, action, detail, at); this.bump(child, action, detail, at);
    });
    return this.snapshot();
  }
  relate(input: OrganizationRelationInput): OrganizationSnapshot { return this.relation(input, false); }
  unrelate(input: OrganizationRelationInput): OrganizationSnapshot { return this.relation(input, true); }
  createProjectTask(input: CreateProjectTask, saveTask: (input: CreateTaskInput) => Task): OrganizationSnapshot {
    object(input);
    this.store.assertOpen();
    const project = this.expected(id(input.projectId), revision(input.expectedRevision));
    if (project.kind !== 'project') invalid('Selecciona un proyecto antes de crear una tarea.');
    this.active(project);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || typeof input.title !== 'string' || input.title.length > 180 || !title.isWellFormed() || control.test(title)) {
      throw new OrganizationError('invalid-task-title', 'Escribe un título de 1 a 180 caracteres sin caracteres de control.');
    }
    const workspaceId = projectTaskScope(project.id);
    // Prepare the result before the insert. A failed source reread must not report a committed task as failed.
    const result = this.snapshot();
    const created = saveTask({ title, workspaceId });
    result.taskReferences.push(taskReference('tasks-v1', created.id, project.id, created.title, created.createdAt));
    result.taskReferences.sort(taskOrder);
    this.taskReferences = structuredClone(result.taskReferences);
    return result;
  }
  private sourceEntity(entityKind: OrganizationKind, entityName: string, source: OrganizationSourceRef,
    place: OrganizationLocation | null = null, createdAt = now()): { id: string; added: boolean } {
    const existing = this.store.database.prepare('SELECT id FROM entities WHERE sourceProvider=? AND sourceKind=? AND nativeId=?')
      .get(source.provider, source.kind, source.nativeId);
    if (existing) return { id: String(existing.id), added: false };
    return { id: this.insert(entityKind, entityName, place, source, createdAt), added: true };
  }
  syncSources(input: OrganizationSources): OrganizationSnapshot {
    object(input);
    if (!Array.isArray(input.tasks) || !Array.isArray(input.acpProjects) || !Array.isArray(input.acpTasks) ||
        input.tasks.length + input.acpProjects.length + input.acpTasks.length > 100000) invalid('Se necesita una lectura completa y válida de las fuentes.');
    // Validate every source before beginning any write. A partial/broken source is not an empty source.
    const taskIds = new Set<string>(); const projectIds = new Set<string>(); const acpTaskIds = new Set<string>();
    const tasks = input.tasks.map(task => {
      object(task); const nativeId = sourceText(task.id); const workspace = sourceText(task.workspaceId);
      if (taskIds.has(nativeId)) invalid('La fuente de Tareas contiene identificadores duplicados.'); taskIds.add(nativeId);
      return { nativeId, workspace, title: sourceLabel(task.title, 'Tarea importada'), createdAt: date(task.createdAt) };
    });
    const projects = input.acpProjects.map(project => {
      object(project); const nativeId = sourceText(project.id);
      if (projectIds.has(nativeId)) invalid('La fuente ACP contiene proyectos duplicados.'); projectIds.add(nativeId);
      const projectName = displayName(sourceLabel(project.name, 'Proyecto importado'), 'Proyecto importado');
      const place = location({ kind: 'local-path', value: sourceText(project.root, 32000) }, 'workspace')!;
      return { nativeId, name: projectName, place, createdAt: date(project.createdAt) };
    });
    const acpTasks = input.acpTasks.map(task => {
      object(task); const nativeId = sourceText(task.id); const project = sourceText(task.projectId);
      if (acpTaskIds.has(nativeId)) invalid('La fuente ACP contiene tareas duplicadas.'); acpTaskIds.add(nativeId);
      if (!projectIds.has(project)) invalid('Una conversación ACP no tiene un proyecto en la lectura recibida.');
      return { nativeId, project, title: sourceLabel(task.title, 'Conversación importada'), createdAt: date(task.createdAt) };
    });
    const projectedReferences: OrganizationSnapshot['taskReferences'] = [];
    this.store.transaction(() => {
      this.sourceEntity('workspace', 'Espacio local', { provider: 'tasks-v1', kind: 'workspace', nativeId: 'local' });
      const projectContexts = new Map<string, string>();
      for (const project of projects) {
        const entity = this.sourceEntity('project', project.name, { provider: 'acp-v1', kind: 'project', nativeId: project.nativeId }, null, project.createdAt);
        const workspace = this.sourceEntity('workspace', displayName(`${project.name} · carpeta`, 'Carpeta de proyecto'),
          { provider: 'acp-v1', kind: 'workspace', nativeId: project.nativeId }, project.place, project.createdAt);
        projectContexts.set(project.nativeId, entity.id);
        // Initial association only. Do not undo a later manual removal, rename, location correction or archive.
        if (entity.added && workspace.added) {
          this.store.database.prepare('INSERT INTO relations(parentId,childId,createdAt) VALUES(?,?,?)').run(entity.id, workspace.id, project.createdAt);
        }
      }
      // Only a scope that matches a project in this catalog is a project task.
      const scopedProjects = this.store.database.prepare("SELECT id FROM entities WHERE kind='project'").all();
      const taskContexts = new Map(scopedProjects.map(row => [projectTaskScope(String(row.id)), String(row.id)]));
      for (const task of tasks) {
        const context = taskContexts.get(task.workspace) ?? this.sourceEntity('workspace',
          task.workspace === 'local' ? 'Espacio local' : displayName(task.workspace, 'Espacio importado'),
          { provider: 'tasks-v1', kind: 'workspace', nativeId: task.workspace }).id;
        projectedReferences.push(taskReference('tasks-v1', task.nativeId, context, task.title, task.createdAt));
      }
      for (const task of acpTasks) projectedReferences.push(taskReference('acp-v1', task.nativeId, projectContexts.get(task.project)!, task.title, task.createdAt));
    });
    // Invalid/failed source synchronization preserves the old projection and committed catalog.
    this.taskReferences = projectedReferences.sort(taskOrder);
    return this.snapshot();
  }
  close(): void { this.store.close(); }
}
