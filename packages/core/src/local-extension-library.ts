import { approvalSnapshot, requireReviews, digest as sealReview, type Material } from './extension-review.ts';
import { basename, join, parse, resolve } from 'node:path';
import { lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ExtensionCandidate, ExtensionCreation, ExtensionDescriptor, ExtensionEdit, ExtensionImportSelection, ExtensionManagement, ExtensionRead, ExtensionScan, ExtensionScope,
  LocalExtension, LocalExtensionKind } from '../../contracts/src/local-extensions.ts';
import type { OrganizationSnapshot } from '../../contracts/src/organization.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile } from '../../storage/src/store-security.ts';
import { authorizedDiscoveryOrigins, discoverOrigins, readExtensionPackage, type DiscoveryLocation, type ExtensionOrigin, type ExtensionPackage } from './local-extension-discovery.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, isLocalAbsolutePath } from './security-primitives.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import { parseProgram, programNotice } from './local-extension-program.ts';

interface StoredEdition { descriptor: ExtensionDescriptor; instructions: string; baseDigest?: string }
export interface StoredExtension {
  id: string; context: string; current: string; revision: number; scope: ExtensionScope; enabled: boolean; editions: StoredEdition[];
}
interface Library { schemaVersion: 1; sequence: number; items: StoredExtension[] }
interface ReviewedOrigin { origin: ExtensionOrigin; before?: string; digest: string }
type SourceInventory = DiscoveryLocation[] | { locations: DiscoveryLocation[]; warnings: string[] };

const hex = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const fail = (message: string): never => { throw new Error(message); };
const pending = (): ExtensionScope => ({ mode: 'pending' });
const stateFile = (root: string) => join(root, 'local-extensions', 'catalog-v1.json');
const maxStoreBytes = 64 * 1024 * 1024;
// Separate authored records from discovery roots, including subsequent scans by content.
const authoredContext = 'arconte:local-author';
const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const authorFields = { name: 'nombre', description: 'descripción', instructions: 'instrucciones' };
function authorText(value: unknown, field: keyof typeof authorFields): string {
  const multiline = field === 'instructions';
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
      (!multiline && /[\t\r\n\u2028\u2029]/u.test(value))) return fail('Revisa el campo de ' + authorFields[field] + '. Usa texto legible.');
  if (field === 'name' && (value.length > 160 || !/[\p{L}\p{N}]/u.test(value))) return fail('Escribe un nombre de hasta 160 caracteres con alguna letra o número.');
  if (field === 'description' && value.length > 800) return fail('La descripción admite hasta 800 caracteres.');
  if (multiline && Buffer.byteLength(value) > 2 * 1024 * 1024) return fail('Las instrucciones admiten hasta 2 MiB.');
  const clean = value.trim();
  if (redactSensitiveText(clean) !== clean) return fail('Retira los datos sensibles del campo de ' + authorFields[field] + ' antes de guardar.');
  return clean;
}
function scopeShape(value: unknown): value is ExtensionScope {
  if (!record(value)) return false;
  if (value.mode === 'global' || value.mode === 'pending') return true;
  const ids = (list: unknown) => Array.isArray(list) && list.length <= 5000 && list.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128);
  return value.mode === 'selected' && ids(value.projectIds) && ids(value.organizationIds) &&
    (value.projectIds as string[]).length + (value.organizationIds as string[]).length > 0;
}

function checkScope(input: unknown, snapshot: () => OrganizationSnapshot): ExtensionScope {
  if (!scopeShape(input)) return fail('Elige un alcance válido para los elementos.');
  if (input.mode !== 'selected') return { mode: input.mode };
  const entities = new Map(snapshot().entities.filter(item => !item.archivedAt).map(item => [item.id, item.kind]));
  const organizationIds = [...new Set(input.organizationIds)].sort();
  const projectIds = [...new Set(input.projectIds)].sort();
  if (organizationIds.some(id => entities.get(id) !== 'organization') || projectIds.some(id => entities.get(id) !== 'project')) {
    return fail('Una organización o proyecto ya no está disponible. Revisa el alcance.');
  }
  return { mode: 'selected', organizationIds, projectIds };
}

function validEdition(value: unknown, itemId: string): value is StoredEdition {
  if (!record(value) || typeof value.instructions !== 'string' || !record(value.descriptor)) return false;
  const d = value.descriptor;
  return d.id === itemId && hex(d.digest) && (value.baseDigest === undefined || hex(value.baseDigest)) && ['skill', 'plugin'].includes(String(d.kind)) &&
    (d.capability === (value.instructions ? 'instructions' : 'catalog') ||
      (d.kind === 'plugin' && d.capability === 'text-v1' && !!value.instructions && value.instructions.length <= 8192)) &&
    [d.name, d.version, d.description, d.source, d.notice].every(v => typeof v === 'string');
}

/** Changes every time the library is saved, so a caller can tell cheaply whether what it read still holds. */
export function extensionLibraryStamp(dataRoot: string): string {
  const file = lstatSync(stateFile(dataRoot), { throwIfNoEntry: false });
  return file ? `${file.mtimeMs}:${file.size}` : '';
}

export function readExtensionLibrary(dataRoot: string): Library {
  const path = stateFile(dataRoot);
  // Only a missing file means an empty library. Invalid or newer data must survive a retry.
  if (!lstatSync(path, { throwIfNoEntry: false })) return { schemaVersion: 1, sequence: 0, items: [] };
  const invalid = () => fail('La biblioteca de skills y plugins no se puede leer. Se conservó la copia guardada.');
  let data: unknown;
  try { data = JSON.parse(readPossiblyEncryptedJsonFile(path, { maxBytes: maxStoreBytes }).raw); }
  catch { return invalid(); }
  if (!record(data) || data.schemaVersion !== 1 || !Number.isSafeInteger(data.sequence) || Number(data.sequence) < 0 || !Array.isArray(data.items)) return invalid();
  const ids = new Set<string>();
  for (const item of data.items) {
    if (!record(item) || !hex(item.id) || ids.has(item.id) || typeof item.context !== 'string' ||
        !scopeShape(item.scope) || typeof item.enabled !== 'boolean' || !Number.isSafeInteger(item.revision) ||
        Number(item.revision) < 1 || Number(item.revision) > Number(data.sequence) || !Array.isArray(item.editions) ||
        !item.editions.every(e => validEdition(e, item.id as string)) || !item.editions.some(e => e.descriptor.digest === item.current) ||
        item.enabled && (item.scope.mode === 'pending' || !item.editions.some(e => e.descriptor.digest === item.current && e.descriptor.capability !== 'catalog'))) return invalid();
    ids.add(item.id);
  }
  const state = data as unknown as Library;
  const trusted=approvalSnapshot(dataRoot);
  for (const item of state.items) if (item.enabled && !trusted(reviewMaterial(item))) item.enabled = false;
  return state;
}

export function currentEdition(item: StoredExtension): StoredEdition {
  return item.editions.find(edition => edition.descriptor.digest === item.current)!;
}
function libraryView(state: Library): LocalExtension[] {
  return state.items.map(item => ({
    ...currentEdition(item).descriptor, scope: item.scope, revision: item.revision, enabled: item.enabled,
    ...(item.context === authoredContext ? { authored: true as const } : {}),
    versions: item.editions.map(({ descriptor }) => ({ version: descriptor.version, digest: descriptor.digest })).reverse(),
  })).sort((a, b) => a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id));
}
function reviewMaterial(item: StoredExtension): Material {
  const { descriptor: d, instructions } = currentEdition(item);
  const s = item.scope;
  return { kind: d.kind, name: d.name, description: d.description, version: d.version,
    source: d.source.split(' · ')[0]!, content: instructions, identity: sealReview([item.context, d, s]),
    ...(d.capability === 'text-v1' && { program: d.capability }),
    ...(s.mode==='selected' && {localTargets:[...s.projectIds,...s.organizationIds]}),
    scope: s.mode === 'selected' ? s.projectIds.length + ' proyectos y ' + s.organizationIds.length + ' organizaciones' : s.mode };
}
function save(root: string, state: Library) {
  const before = new Map(readExtensionLibrary(root).items.map(item=>[item.id,item]));
  const changes = state.items.filter(item=>before.get(item.id)?.revision !== item.revision);
  const installs = changes.filter(item=>before.get(item.id)?.current !== item.current);
  const reviews = changes.filter(item=>installs.includes(item)||item.enabled).map(reviewMaterial);
  for (const review of reviews) if (review.program) parseProgram(review.content);
  requireReviews(root, reviews, installs.length>0);
  ensurePlainDirectory(join(root, 'local-extensions'));
  writePossiblyEncryptedJsonFile(stateFile(root), state, { keepBackups: 0, maxBytes: maxStoreBytes });
}
function batch(value: unknown): asserts value is { id: string }[] {
  if (!Array.isArray(value) || !value.length || value.length > 4000 ||
      !value.every(v => record(v) && hex(v.id)) || new Set(value.map(v => v.id)).size !== value.length) {
    fail('Selecciona elementos válidos sin repetirlos.');
  }
}

export class LocalExtensionLibrary {
  private readonly root: string;
  private readonly locations: () => SourceInventory;
  private readonly organization: () => OrganizationSnapshot;
  private readonly reviews = new Map<LocalExtensionKind, Map<string, ReviewedOrigin>>();
  private readonly extraFolders = new Map<string, DiscoveryLocation>();

  constructor(root: string, locations: () => SourceInventory, organization: () => OrganizationSnapshot) {
    this.root = root;
    this.locations = locations;
    this.organization = organization;
  }
  list(): LocalExtension[] { return libraryView(readExtensionLibrary(this.root)); }

  /** Never accept renderer-provided identifiers, paths, sources or activation. */
  create(input: ExtensionCreation): { id: string; items: LocalExtension[] } {
    if (!record(input) || (input.kind !== 'skill' && input.kind !== 'plugin') ||
        Object.keys(input).some(key => !['kind','name','description','instructions','scope','capability'].includes(key)) ||
        (Object.hasOwn(input,'capability') && (input.kind !== 'plugin' || input.capability !== 'text-v1')) ||
        !scopeShape(input.scope) || Object.keys(input.scope).length !== (input.scope.mode === 'selected' ? 3 : 1)) {
      return fail('Revisa los datos de la extensión y su alcance.');
    }
    const kind = input.kind;
    const name = authorText(input.name, 'name');
    const description = authorText(input.description, 'description');
    const program = input.kind === 'plugin' && input.capability === 'text-v1';
    if (program) parseProgram(input.instructions);
    const instructions = authorText(input.instructions, 'instructions');
    const scope = checkScope(input.scope, this.organization);
    const state = readExtensionLibrary(this.root);
    const normalized = nameKey(name);
    if (state.items.some(item => {
      const other = currentEdition(item).descriptor;
      return other.kind === kind && nameKey(other.name) === normalized;
    })) return fail('Ya hay un elemento de este tipo con ese nombre. Elige otro nombre o edita la copia existente.');
    const revision = ++state.sequence;
    const id = createHash('sha256').update(JSON.stringify([authoredContext, kind, name, revision])).digest('hex');
    const digest = createHash('sha256').update(JSON.stringify([id, description, instructions])).digest('hex');
    const descriptor: ExtensionDescriptor = {
      id, kind, name, description, digest, source: 'ARCONTE', version: 'Versión 1', capability: program ? 'text-v1' : 'instructions',
      notice: program ? programNotice : 'Instrucciones locales. Menciona el nombre en un proyecto compatible para darles prioridad.',
    };
    state.items.push({ id, revision, scope, context: authoredContext, current: digest, enabled: false,
      editions: [{ descriptor, instructions }] });
    save(this.root, state);
    return { id, items: libraryView(state) };
  }

  async addFolder(kind: LocalExtensionKind, path: string): Promise<ExtensionScan> {
    if ((kind !== 'skill' && kind !== 'plugin') || !isLocalAbsolutePath(path) || resolve(path) === parse(path).root) {
      return fail('Elige una carpeta local de skills o plugins.');
    }
    assertNoSymlinkSegments(path);
    if (!lstatSync(path).isDirectory()) return fail('Elige una carpeta local.');
    const canonical = process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
    const sourceKey = createHash('sha256').update(canonical).digest('hex');
    this.extraFolders.set(kind + ':' + sourceKey, { directory: path, layout: kind === 'skill' ? 'skills' : 'plugins',
      context: 'personal', source: 'Carpeta · ' + basename(path), sourceKey, manual: true });
    return this.scan(kind);
  }

  private sourceInventory() {
    const source = this.locations();
    const { locations, warnings } = Array.isArray(source) ? { locations: source, warnings: [] } : source;
    return { roots: [...locations, ...this.extraFolders.values()], warnings };
  }

  async scan(kind: LocalExtensionKind): Promise<ExtensionScan> {
    if (kind !== 'plugin' && kind !== 'skill') return fail('El tipo de importación es inválido.');
    const inventory = this.sourceInventory();
    const { origins, warnings } = await discoverOrigins(inventory.roots, kind);
    warnings.push(...inventory.warnings);
    const state = readExtensionLibrary(this.root);
    const byId = new Map(state.items.map(item => [item.id, item]));
    const key = (context: string, hash: string) => context + '/' + hash;
    const candidates: ExtensionCandidate[] = [];
    const reviewed = new Map<string, ReviewedOrigin>();
    const failures = new Map<string, number>();
    const discovered: { descriptor: ExtensionDescriptor; origin: ExtensionOrigin }[] = [];
    for (const origin of origins) {
      try {
        const { descriptor } = await readExtensionPackage(origin);
        discovered.push({ origin, descriptor });
      } catch {
        failures.set(origin.root.source, (failures.get(origin.root.source) ?? 0) + 1);
      }
    }
    // Bind exact installations first. A duplicate in an earlier search root cannot conceal a
    // real update, even when that duplicate still contains the previously imported version.
    const present = new Set(discovered.map(item => item.descriptor.id));
    const byContent = new Map(state.items.filter(item => !present.has(item.id))
      .map(item => [key(item.context, currentEdition(item).baseDigest ?? item.current), item.id]));
    discovered.sort((a, b) => Number(byId.has(b.descriptor.id)) - Number(byId.has(a.descriptor.id)));
    for (const { descriptor, origin } of discovered) {
      const content = key(origin.root.context, descriptor.digest);
      const id = byId.has(descriptor.id) ? descriptor.id : byContent.get(content) ?? descriptor.id;
      if (reviewed.has(id)) continue;
      const existing = byId.get(id);
      byContent.set(content, id);
      reviewed.set(id, { origin, digest: descriptor.digest, before: existing?.current });
      const activeSource = existing && (currentEdition(existing).baseDigest ?? existing.current);
      candidates.push({ ...descriptor, id, status: !existing ? 'new' : activeSource === descriptor.digest ? 'current' : 'update',
        ...(origin.key.startsWith('.system/') && { bundled: true as const }) });
    }
    for (const [source, count] of failures) warnings.push(source + ' · elementos que no se pudieron leer: ' + count + '.');
    this.reviews.set(kind, reviewed);
    candidates.sort((a, b) => a.name.localeCompare(b.name, 'es') || a.source.localeCompare(b.source, 'es') || a.id.localeCompare(b.id));
    return { candidates, warnings };
  }

  private async reviewedPackage(id: string, digest: string, authorized: (origin: ExtensionOrigin) => boolean) {
    const review = this.reviews.get('skill')?.get(id) ?? this.reviews.get('plugin')?.get(id);
    if (!review || !hex(digest) || digest !== review.digest) return fail('Vuelve a buscar para revisar la copia actual.');
    if (!authorized(review.origin)) return fail('La ubicación revisada ya no está disponible para este proyecto. Vuelve a buscar.');
    let pkg: ExtensionPackage;
    try { pkg = await readExtensionPackage(review.origin); }
    catch { return fail('Una fuente cambió o ya no está disponible. Vuelve a buscar.'); }
    if (pkg.descriptor.digest !== digest) return fail('El contenido cambió desde la revisión. Vuelve a buscar antes de importar.');
    pkg.descriptor.id = id;
    return { pkg, review };
  }

  async read(input: ExtensionRead): Promise<string> {
    if (!record(input) || !hex(input.id) || !hex(input.digest)) return fail('Selecciona una versión de la biblioteca.');
    if (input.source === 'scan') {
      const { pkg, review } = await this.reviewedPackage(input.id, input.digest, authorizedDiscoveryOrigins(this.sourceInventory().roots));
      if (!authorizedDiscoveryOrigins(this.sourceInventory().roots)(review.origin)) return fail('La ubicación revisada dejó de estar disponible.');
      return pkg.instructions;
    }
    if (input.source !== 'library') return fail('Origen de revisión desconocido.');
    const item = readExtensionLibrary(this.root).items.find(entry => entry.id === input.id);
    const edition = item?.editions.find(e => e.descriptor.digest === input.digest);
    if (!edition) return fail('La copia elegida ya no está disponible.');
    return edition.instructions;
  }

  saveCopy(input: ExtensionEdit): LocalExtension[] {
    if (!record(input) || !hex(input.id) || !Number.isSafeInteger(input.revision) || typeof input.instructions !== 'string' ||
        !input.instructions.trim() || Buffer.byteLength(input.instructions) > 2 * 1024 * 1024 || input.instructions.includes('\0')) {
      return fail('Escribe instrucciones de texto de hasta 2 MiB.');
    }
    const state = readExtensionLibrary(this.root);
    const item = state.items.find(entry => entry.id === input.id);
    if (!item || item.revision !== input.revision) return fail('La copia cambió. Vuelve a abrir sus instrucciones.');
    const edition = currentEdition(item);
    const authored = item.context === authoredContext;
    if (edition.descriptor.kind !== 'skill' && (!authored || edition.descriptor.capability === 'catalog')) {
      return fail('Solo se pueden editar skills y plugins de texto creados en ARCONTE.');
    }
    if (edition.descriptor.capability === 'text-v1') parseProgram(input.instructions);
    const text = authored ? authorText(input.instructions, 'instructions') : redactSensitiveText(input.instructions.trim());
    if (text === edition.instructions) return libraryView(state);
    const baseDigest = edition.baseDigest ?? item.current;
    const digest = createHash('sha256').update(JSON.stringify([baseDigest, text])).digest('hex');
    if (!item.editions.some(e => e.descriptor.digest === digest)) {
      item.editions.push({ descriptor: { ...edition.descriptor, version: (authored ? 'Versión ' : 'Copia ') + (item.editions.length + 1), digest },
        instructions: text, baseDigest });
    }
    item.current = digest;
    item.enabled = false;
    item.revision = ++state.sequence;
    save(this.root, state);
    return libraryView(state);
  }

  async importItems(selections: ExtensionImportSelection[]): Promise<LocalExtension[]> {
    batch(selections);
    const authorized = authorizedDiscoveryOrigins(this.sourceInventory().roots);
    const packages: { selection: ExtensionImportSelection; pkg: ExtensionPackage; review: ReviewedOrigin }[] = [];
    let incomingBytes = 0;
    for (const selection of selections) {
      const { pkg, review } = await this.reviewedPackage(selection.id, selection.digest, authorized);
      incomingBytes += Buffer.byteLength(pkg.instructions);
      if (incomingBytes > maxStoreBytes) return fail('La selección supera los 64 MiB de la biblioteca. Revisa qué elementos quieres importar.');
      packages.push({ selection, pkg, review });
    }
    // Electron has a single main writer. Do not await between rereading this file and the atomic commit.
    const state = readExtensionLibrary(this.root);
    const stillAuthorized = authorizedDiscoveryOrigins(this.sourceInventory().roots);
    if (!packages.every(({ review }) => stillAuthorized(review.origin))) return fail('Una de las ubicaciones dejó de estar disponible. Vuelve a buscar.');
    const byId = new Map(state.items.map(item => [item.id, item]));
    const initialSequence = state.sequence;
    let snapshot: OrganizationSnapshot | undefined;
    const org = () => snapshot ??= this.organization();
    for (const { selection, pkg, review } of packages) {
      const item = byId.get(selection.id);
      if (item && (item.current === selection.digest || currentEdition(item).baseDigest === selection.digest)) continue;
      if (item?.current !== review.before) return fail('La biblioteca cambió. Vuelve a revisar los elementos.');
      if (item) {
        if (!item.editions.some(e => e.descriptor.digest === selection.digest)) item.editions.push(pkg);
        item.current = selection.digest;
        item.enabled = false;
        item.revision = ++state.sequence;
      } else {
        state.items.push({ id: selection.id, context: review.origin.root.context, current: selection.digest, revision: ++state.sequence,
          scope: checkScope(selection.scope ?? pending(), org), enabled: false, editions: [pkg] });
      }
    }
    if (state.sequence !== initialSequence) save(this.root, state);
    return libraryView(state);
  }

  manage(input: ExtensionManagement): LocalExtension[] {
    if (!record(input) || !['enable', 'disable', 'scope', 'remove', 'rollback'].includes(input.action)) return fail('Acción de biblioteca desconocida.');
    batch(input.items);
    if (input.action === 'rollback' && (input.items.length !== 1 || !hex(input.digest))) return fail('Elige una versión del elemento.');
    const scope = input.scope === undefined ? undefined : checkScope(input.scope, this.organization);
    if (input.action === 'scope' && !scope) return fail('Elige el alcance que quieres aplicar.');
    const state = readExtensionLibrary(this.root);
    const byId = new Map(state.items.map(item => [item.id, item]));
    const removed = new Set<string>();
    const beforeSequence = state.sequence;
    for (const ref of input.items) {
      const item = byId.get(ref.id);
      if (!item || !Number.isSafeInteger(ref.revision) || item.revision !== ref.revision) return fail('La biblioteca cambió. Actualiza la lista antes de continuar.');
      const beforeEnabled = item.enabled;
      const beforeDigest = item.current;
      const beforeScope = item.scope;
      switch (input.action) {
        case 'remove': removed.add(item.id); break;
        case 'rollback': {
          const edition = item.editions.find(e => e.descriptor.digest === input.digest);
          if (!edition) return fail('La versión elegida ya no está en la biblioteca.');
          if (item.current !== edition.descriptor.digest) item.enabled = false;
          item.current = edition.descriptor.digest;
          break;
        }
        case 'disable': item.enabled = false; break;
        case 'scope':
          item.scope = scope!;
          if (item.scope.mode === 'pending') item.enabled = false;
          break;
        case 'enable':
          if (currentEdition(item).descriptor.capability === 'catalog') return fail('Este elemento requiere su aplicación de origen.');
          if (scope) item.scope = scope;
          if (item.scope.mode === 'pending') return fail('Asigna un alcance antes de activar el elemento.');
          item.enabled = true;
          break;
      }
      if (removed.has(item.id) || item.enabled !== beforeEnabled || item.current !== beforeDigest ||
          JSON.stringify(item.scope) !== JSON.stringify(beforeScope)) item.revision = ++state.sequence;
    }
    if (removed.size) state.items = state.items.filter(item => !removed.has(item.id));
    if (state.sequence !== beforeSequence) save(this.root, state);
    return libraryView(state);
  }
}
