import { preferencesFolder } from './preferences-service.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readlinkSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type {
  BackupFileEntry,
  BackupManifest,
  BackupRestoreResult,
  BackupVerificationResult,
  ContinuityBackupApi,
  ContinuitySnapshot,
  DesktopRestoreReceipt,
} from '../../contracts/src/continuity-backup.ts';
import {
  assertNoSymlinkSegments,
  copyFileAtomicByFd,
  hashBoundedFileByFd,
  isPathWithinRoot,
  ensurePlainDirectory,
} from './security-primitives.ts';
import { assertPlainDirectory, assertPlainFile, maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import {
  StoreDecryptionError,
  readPossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFile,
  type StoreSecretCipher,
} from '../../storage/src/store-security.ts';

import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { DeliverableRecord } from '../../contracts/src/deliverables.ts';
import type { TaskRestorePointManifest } from '../../contracts/src/work-queue.ts';
import type { EgmWorkflowRun, WorkflowRun } from '../../contracts/src/workflow-studio.ts';
import type { ArconteHubFileItem } from '../../contracts/src/arconte-hub.ts';
import type { PolicyGrant } from '../../contracts/src/policy-broker.ts';
import { assertCompatibleDatabase, isBlankDatabase } from '../../storage/src/migrations/index.ts';
import { assertCompatibleOrganizationDatabase } from '../../storage/src/organization-store.ts';
import { retireRestoredLeases, snapshotContinuityDatabases } from '../../storage/src/harness-store.ts';

const DATABASES = ['arconte.sqlite', 'harness-v1.sqlite', 'organization.sqlite'] as const;
const LIENZO_PROTOTYPES = 'lienzo/prototypes-v1';
export const TREES = [
  'deliverables/snapshots',
  'work-queue/restore-points',
  'workflows/evidence',
  'local-bridge/files',
  'project-editor/snapshots',
  LIENZO_PROTOTYPES,
  'artifacts/blobs',
  'forge/acquisitions',
  'governance/repair-receipts',
  'imported',
];
const DELIVERABLES = 'deliverables/deliverables-v1.json';
const QUEUE = 'work-queue/work-queue-v1.json';
const WORKFLOWS = 'workflows/workflow-studio-v1.json';
const LOCAL_BRIDGE = 'local-bridge/local-bridge-v1.json';
const PREFERENCES = 'preferences/user-preferences-v1.json';
const APP_PREFERENCES = 'arconte-preferences/user-preferences-v1.json';
// Keep the v1/v2 manifest key stable. Only the live profile uses a different path.
function profilePath(root: string, rel: string): string {
  return rel === PREFERENCES && preferencesFolder(root) === 'arconte-preferences' ? APP_PREFERENCES : rel;
}
const TEAM = 'team-execution/team-runs-v1.json';
const POLICY = 'policy/policy-broker-v1.json';
// These task stores were added after the v2 manifest shipped. A backup that
// omits one cannot declare that the current profile should lose it.
const ADDITIONAL_TASK_STORES = ['local-extensions/catalog-v1.json', 'governance/side-chat-v1.json', 'lienzo/state-v1.json',
  'research-experiments-v1.json', 'qa/evaluation-v1.json', 'project-editor/history-v1.json',
  'chat-inbox-v1.json', 'chat-work-v1.json', 'drafts-v1.json'] as const;
export const BACKUP_CANDIDATES = [
  ...ADDITIONAL_TASK_STORES,
  'acp/workspace-v1.json',
  'codex/project-runs-v1.json',
  'cli-agents/project-runs-v1.json',
  'context-memory/context-memory-v1.json',
  'forge/forge-state-v1.json',
  'forge-suggestions-v1.json',
  'forge/activation-gate-v1.json',
  'forge/capability-registry-v1.json',
  'forge/acquisitions/acquisitions-v1.json',
  'policy/policy-broker-v1.json',
  'workflows/workflow-studio-v1.json',
  'deliverables/deliverables-v1.json',
  'governance/profiles-security-v1.json',
  'governance/coordinated-release-v1.json',
  'governance/diagnostics-portable-v1.json',
  'governance/power-and-alerts-v1.json',
  'governance/shutdown-drain-v1.json',
  'governance/event-queue-v1.json',
  'qa/qa-factory-v1.json',
  'work-queue/work-queue-v1.json',
  'visual-studio/visual-studio-v1.json',
  'collaboration/collaboration-v1.json',
  PREFERENCES,
  TEAM,
  'api-workers/connections-v1.json',
  'team-templates/templates-v1.json',
  'authorized-savings-v1.json',
  'artifacts/registry-v1.json',
  'global-quota-coverage-v1.json',
  LOCAL_BRIDGE,
] as const;

export const EXCLUDED_BACKUP_PATHS = [
  'api-workers/keys',
  'support',
  'quota-checkpoints',
  '.arconte-data-root',
  'organization.sqlite.initialization.json',
  'bar/desktop-sync.json',
  // Las copias de los agentes y su Git privado. Una conversación en equipo no sirve sin ellos y pueden ocupar varios proyectos.
  'vivo',
] as const;

const BACKUP_CANDIDATE_SET = new Set<string>([...BACKUP_CANDIDATES, ...DATABASES,
  ...['arconte.sqlite', 'organization.sqlite'].flatMap(db => [db + '-shm', db + '-wal']),
]);

const RUN_STATE_FILES = ['cli-agents/project-runs-v1.json', 'codex/project-runs-v1.json'] as const;

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath: string): string {
  return hashBoundedFileByFd(filePath, Number.MAX_SAFE_INTEGER).sha256;
}

function isExcludedBackupPath(rel: string): boolean {
  const normalized = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return EXCLUDED_BACKUP_PATHS.some(
    excluded => normalized === excluded || normalized.startsWith(excluded + '/'),
  );
}

function allowedFile(rel: string): boolean {
  if (isExcludedBackupPath(rel)) return false;
  if (BACKUP_CANDIDATE_SET.has(rel)) return true;
  // Only the per-project histories belong in this tree. Never restore arbitrary sidecars.
  if (rel.startsWith(LIENZO_PROTOTYPES + '/')) return /^[0-9a-f]{64}\.json$/.test(rel.slice(LIENZO_PROTOTYPES.length + 1));
  return TREES.some(tree => rel.startsWith(tree + '/')) && rel.split('/').every(segment =>
    segment.length > 0 && !/[. ]$|[<>:"\\|?*\x00-\x1f]/.test(segment) &&
    !/^(?:con|prn|aux|nul|(?:com|lpt)[1-9])(?:\.|$)/i.test(segment));
}

function copyInventory(root: string, filesDir: string, files: BackupFileEntry[], rel: string, seen = new Set<string>()): void {
  if (isExcludedBackupPath(rel)) return;
  const src = join(root, profilePath(root, rel));
  assertNoSymlinkSegments(src, { allowMissingSuffix: true });
  const stat = lstatSync(src, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isDirectory() && (TREES.includes(rel) || allowedFile(rel) && !BACKUP_CANDIDATE_SET.has(rel))) {
    for (const name of readdirSync(src)) copyInventory(root, filesDir, files, rel + '/' + name, seen);
    return;
  }
  if (!stat.isFile() || stat.nlink !== 1 || !allowedFile(rel)) throw new Error('Archivo de respaldo inseguro: ' + rel);
  if (seen.has(rel)) return;
  seen.add(rel);
  const dst = join(filesDir, rel);
  ensurePlainDirectory(dirname(dst));
  copyFileAtomicByFd(src, dst, stat.size);
  files.push({ relativePath: rel, sizeBytes: lstatSync(dst).size, sha256: sha256File(dst) });
}

function deliverableSnapshot(record: DeliverableRecord, version: DeliverableRecord['versions'][number]): string {
  const rel = 'deliverables/snapshots/' + record.id + '/v' + version.version + '.txt';
  if (!record.id || /[\\/]/.test(record.id) || !Number.isSafeInteger(version.version) || version.version < 1 ||
      !allowedFile(rel) || !version.snapshotPath.replace(/\\/g, '/').endsWith('/' + rel)) {
    throw new Error('Ruta de versión de entregable inválida.');
  }
  return rel;
}

function hubFile(item: ArconteHubFileItem): string {
  const rel = 'local-bridge/files/' + item.requestId + '-' + item.fileName;
  if (!item.requestId || !item.fileName || /[\\/]/.test(item.requestId + item.fileName) || !allowedFile(rel) ||
      !item.storedPath?.replace(/\\/g, '/').endsWith('/' + rel)) throw new Error('Ruta de archivo del conector local inválida.');
  return rel;
}

/** Verify the references from the backed-up indexes, independently of the manifest inventory. */
function checkReferences(filesDir: string, files: BackupFileEntry[], missing: Set<string>, damaged: Set<string>): void {
  const byPath = new Map(files.map(entry => [entry.relativePath, entry]));
  function required(rel: string, sha?: string, bytes?: number): boolean {
    if (!allowedFile(rel)) throw new Error('Referencia no permitida.');
    const file = byPath.get(rel);
    if (!file) missing.add(rel);
    else if ((sha !== undefined && sha !== file.sha256) || (bytes !== undefined && bytes !== file.sizeBytes)) damaged.add(rel);
    return !!file && !missing.has(rel) && !damaged.has(rel);
  }
  for (const index of [DELIVERABLES, QUEUE, WORKFLOWS, LOCAL_BRIDGE]) {
    if (!byPath.has(index) || damaged.has(index) || missing.has(index)) continue;
    try {
      const value = JSON.parse(readFileSync(join(filesDir, index), 'utf8')) as {
        items?: ArconteHubFileItem[]; deliverables?: DeliverableRecord[]; restorePoints?: TaskRestorePointManifest[]; runs?: WorkflowRun[]; egmRuns?: EgmWorkflowRun[];
      };
      if (index === LOCAL_BRIDGE) {
        for (const item of value.items ?? []) {
          if (item.entryType === 'file-transfer' && item.mode === 'copy') required(hubFile(item), item.sha256, item.byteLength);
        }
      } else if (index === DELIVERABLES) {
        for (const record of value.deliverables ?? []) {
          for (const v of record.versions) required(deliverableSnapshot(record, v), v.contentSha256, v.byteLength);
        }
      } else if (index === QUEUE) {
        for (const point of value.restorePoints ?? []) {
          if (!point.restorePointId || /[\\/]/.test(point.restorePointId)) throw new Error('Punto inválido.');
          const base = 'work-queue/restore-points/' + point.restorePointId + '/';
          const path = base + 'manifest.json';
          if (required(path) && !isDeepStrictEqual(point, JSON.parse(readFileSync(join(filesDir, path), 'utf8')))) damaged.add(path);
          for (const blob of point.files) {
            if (!blob.existed) continue;
            if (blob.blobRelativePath !== 'files/' + blob.relativePath || !blob.sha256) throw new Error('Blob inválido.');
            required(base + blob.blobRelativePath, blob.sha256, blob.sizeBytes);
          }
        }
      } else {
        // EGM projects its existing deliverables into workflow runs without writing gate archives.
        const projections = new Set(value.egmRuns?.map(egm => egm.workflowRunId));
        const implementations = new Set(value.egmRuns?.map(egm => egm.implementationRunId));
        for (const egm of value.egmRuns ?? []) {
          for (const stage of egm.stages ?? []) {
            const proof = stage.checkpoint;
            if (!proof?.outputSha256) continue;
            if (!/^[a-f0-9]{64}$/.test(proof.outputSha256)) throw new Error('Huella de respuesta parcial inválida.');
            required('workflows/evidence/egm-partial-' + proof.outputSha256 + '.txt', proof.outputSha256, proof.outputBytes);
          }
        }
        for (const run of value.runs ?? []) {
          if (projections.has(run.id) || !run.steps.some(step => step.gateRequiresApproval)) continue;
          for (const step of run.steps) {
            if (implementations.has(run.id) && step.id === 'plan') continue;
            for (const file of step.trackedFiles ?? []) {
              const digest = file.sha256AtImplementation;
              if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('Sello inválido.');
              const rel = 'workflows/evidence/' + digest + '.json';
              if (required(rel)) {
                const encoded = JSON.parse(readFileSync(join(filesDir, rel), 'utf8'));
                if (typeof encoded !== 'string' || sha256Buffer(Buffer.from(encoded, 'base64')) !== digest) damaged.add(rel);
              }
            }
          }
        }
      }
    } catch {
      damaged.add(index);
    }
  }
}

function describeMissingReferences(files: string[]): string {
  return files.length ? 'Referencias sin archivo: ' + files.join(', ') : 'Sin referencias faltantes identificadas en el inventario histórico.';
}

function computeManifestDigest(manifest: Omit<BackupManifest, 'manifestSha256'>): string {
  const canonical = JSON.stringify({
    backupId: manifest.backupId,
    schemaVersion: manifest.schemaVersion,
    appVersion: manifest.appVersion,
    createdAt: manifest.createdAt,
    label: manifest.label,
    files: [...manifest.files].sort((a, b) => manifest.schemaVersion === 1
      ? a.relativePath.localeCompare(b.relativePath)
      : a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0),
    ...(manifest.declaredMissing && { declaredMissing: [...manifest.declaredMissing].sort() }),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

interface PublicationFile { rel: string; before: string | null; after: string | null }
interface Publication {
  version: 1; phase: 'prepared' | 'committed'; stage: string; requestId: string;
  result: BackupRestoreResult; files: PublicationFile[];
}

function sealedWrite(path: string, value: unknown): void {
  writeProjectState(path, { value, sha256: sha256Buffer(Buffer.from(JSON.stringify(value))) });
}

function sealedRead<T>(path: string): T | null {
  assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  assertPlainFile(path);
  const { value, sha256 } = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || sha256 !== sha256Buffer(Buffer.from(JSON.stringify(value)))) throw new Error('Sello inválido en ' + basename(path));
  return value as T;
}

const COMPANIONS = DATABASES.flatMap(db => ['-wal', '-shm', '-journal'].map(suffix => db + suffix));
const UNITS = [
  ...DATABASES,
  ...COMPANIONS,
  ...BACKUP_CANDIDATES.filter(rel => !TREES.some(tree => rel.startsWith(tree + '/'))),
  ...TREES,
];
const PARENTS = new Set(UNITS.filter(rel => rel.includes('/')).map(rel => rel.split('/')[0]!));
// Lo que ya inventariaba el primer manifiesto v2. Solo de estas unidades puede un
// respaldo v2 afirmar «no existía»: todo lo que se añadió después puede faltar en
// el respaldo simplemente porque es anterior, y restaurarlo no debe retirar del
// perfil datos que el respaldo nunca conoció.
const FIRST_V2_STORES = [
  'acp/workspace-v1.json', 'codex/project-runs-v1.json', 'cli-agents/project-runs-v1.json',
  'context-memory/context-memory-v1.json', 'forge/forge-state-v1.json', POLICY, WORKFLOWS, DELIVERABLES,
  'governance/profiles-security-v1.json', 'qa/qa-factory-v1.json', QUEUE, 'visual-studio/visual-studio-v1.json',
  'deliverables/snapshots', 'work-queue/restore-points', 'workflows/evidence',
];
const FIRST_V2_UNITS = new Set<string>([
  ...DATABASES, ...COMPANIONS, ...FIRST_V2_STORES, ...FIRST_V2_STORES.map(rel => rel.split('/')[0]!),
]);
const teamBundle = /^team-execution\/bundle-[0-9a-f-]{36}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const stageName = /^\.restore-[a-zA-Z0-9]{6}$/;
const isUnit = (rel: string) => rel === APP_PREFERENCES || allowedFile(rel) || UNITS.includes(rel) || PARENTS.has(rel) || teamBundle.test(rel);

function flushFile(path: string): void {
  const handle = openSync(path, 'r+');
  try { fsyncSync(handle); } finally { closeSync(handle); }
}

async function moveFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(from, to); return; } catch (error) {
      if (attempt >= 49 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise<void>(resolveDelay => setTimeout(resolveDelay, 20));
    }
  }
}

/** A managed tree is one publication unit. Links are fingerprinted as entries, never followed.
 * For a raw reserve, copy ordinary bytes and retain opaque originals by rename on the same volume. */
function unitDigest(path: string, copy?: string, opaque?: string[]): string | null {
  assertNoSymlinkSegments(dirname(path), { allowMissingSuffix: true });
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) {
    opaque?.push(path);
    const identity = stat.isSymbolicLink() ? ['link', readlinkSync(path)] : ['opaque', stat.dev, stat.ino, stat.mode, stat.size];
    return sha256Buffer(Buffer.from(JSON.stringify(identity)));
  }
  if (stat.isFile()) {
    if (copy) {
      ensurePlainDirectory(dirname(copy));
      copyFileAtomicByFd(path, copy, stat.size);
    }
    return sha256Buffer(Buffer.from('file:' + sha256File(copy ?? path)));
  }
  if (copy) ensurePlainDirectory(copy);
  const entries = readdirSync(path).sort().map(name => [name, unitDigest(join(path, name), copy && join(copy, name), opaque)]);
  return sha256Buffer(Buffer.from(JSON.stringify(['directory', entries])));
}

function profileUnits(root: string): string[] {
  const names = new Set(UNITS.map(rel => profilePath(root, rel)));
  for (const parent of PARENTS) {
    if (parent === 'preferences' && !names.has(PREFERENCES)) continue;
    const path = join(root, parent);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      for (const rel of names) if (rel.startsWith(parent + '/')) names.delete(rel);
      names.add(parent);
    } else if (parent === 'team-execution') {
      for (const child of readdirSync(path)) if (teamBundle.test(parent + '/' + child)) names.add(parent + '/' + child);
    }
  }
  return [...names];
}

function collectRemoved(root: string, stage: string, rel: string, removed: string[]): void {
  const next = lstatSync(join(stage, rel), { throwIfNoEntry: false });
  if (!next) { removed.push(rel); return; }
  const before = lstatSync(join(root, rel));
  if (before.isDirectory() && !before.isSymbolicLink() && next.isDirectory() && !next.isSymbolicLink()) {
    for (const name of readdirSync(join(root, rel))) collectRemoved(root, stage, rel + '/' + name, removed);
  }
}

function validateDatabase(path: string): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const rows = db.prepare('PRAGMA integrity_check').all();
    if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok') throw new Error('La base perdió integridad: ' + basename(path));
    if (basename(path) === 'arconte.sqlite' && !isBlankDatabase(db)) assertCompatibleDatabase(db);
    if (basename(path) === 'organization.sqlite') assertCompatibleOrganizationDatabase(db);
  } catch (cause) {
    throw new Error('SQLite incompatible en ' + basename(path) + ': ' + (cause instanceof Error ? cause.message : String(cause)), { cause });
  } finally { db.close(); }
}

export class RestoreRecoveryError extends Error {}

interface Reserve {
  id: string; path: string; draft: string; raw: boolean; units: string[];
}

/** Main-process admission gate. The activity check and the latch run in one JS turn. */
export class DesktopRestoreGate {
  private scheduled = false;
  readonly service: ContinuityBackupService;
  private readonly activeWork: () => string | undefined;
  private readonly quit: () => void;

  constructor(service: ContinuityBackupService, activeWork: () => string | undefined, quit: () => void) {
    this.service = service;
    this.activeWork = activeWork;
    this.quit = quit;
  }
  get pending(): boolean { return this.scheduled; }
  assertAccepting(): void {
    if (this.scheduled) throw new Error('Restauración programada. Espera al reinicio antes de iniciar otro trabajo.');
  }
  schedule(backupId: string): { backupId: string; status: 'scheduled' } {
    this.assertAccepting();
    const busy = this.activeWork();
    if (busy) throw new Error('Termina el trabajo en curso antes de restaurar: ' + busy + '.');
    this.scheduled = true;
    try { this.service.requestDesktopRestore(backupId); }
    catch (error) { this.scheduled = false; throw error; }
    setImmediate(this.quit);
    return { backupId, status: 'scheduled' };
  }
}

export class ContinuityBackupService implements ContinuityBackupApi {
  readonly dataRoot: string;
  readonly backupsRoot: string;
  readonly appVersion: string;
  private readonly cipher?: StoreSecretCipher;
  private pendingReceipt: DesktopRestoreReceipt | null = null;

  constructor(
    dataRoot: string,
    appVersionOrOptions: string | { appVersion?: string; cipher?: StoreSecretCipher } = '0.1.14',
    options: { cipher?: StoreSecretCipher } = {},
  ) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('ContinuityBackupService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.backupsRoot = join(dataRoot, 'backups');
    if (typeof appVersionOrOptions === 'string') {
      this.appVersion = appVersionOrOptions;
      this.cipher = options.cipher;
    } else {
      this.appVersion = appVersionOrOptions.appVersion ?? '0.1.14';
      this.cipher = appVersionOrOptions.cipher ?? options.cipher;
    }
  }

  private manifestPath(backupId: string): string {
    if (!/^(?!\.{1,2}$)[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(backupId)) {
      throw new Error(`Identificador de respaldo inválido: ${backupId}`);
    }
    const candidate = resolve(this.backupsRoot, backupId, 'manifest.json');
    if (!isPathWithinRoot(this.backupsRoot, candidate)) {
      throw new Error(`Identificador de respaldo fuera de backupsRoot: ${backupId}`);
    }
    return candidate;
  }

  private listBackups(): BackupManifest[] {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.backupsRoot)) return [];
    assertPlainDirectory(this.backupsRoot);

    const manifests: BackupManifest[] = [];
    for (const entry of readdirSync(this.backupsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const mPath = join(this.backupsRoot, entry.name, 'manifest.json');
      if (!existsSync(mPath)) continue;
      const stat = lstatSync(mPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      try {
        const parsed = JSON.parse(readFileSync(mPath, 'utf8')) as BackupManifest;
        // Un manifiesto copiado a mano puede no traer createdAt: sin él no se puede ordenar el listado.
        if (parsed && (parsed.schemaVersion === 1 || parsed.schemaVersion === 2) && Array.isArray(parsed.files) &&
            typeof parsed.createdAt === 'string') {
          manifests.push(parsed);
        }
      } catch {
        /* Ignore unreadable entry; verifyBackup inspects manifests directly. */
      }
    }
    return manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getSnapshot(): Promise<ContinuitySnapshot> {
    return {
      backupsRoot: this.backupsRoot,
      backups: this.listBackups(),
    };
  }

  async createBackup(input?: { label?: string }): Promise<{ snapshot: ContinuitySnapshot; manifest: BackupManifest }> {
    return this.capture(input?.label?.trim() || 'Respaldo manual de continuidad', this.dataRoot);
  }

  private async capture(label: string, databaseRoot: string): Promise<{ snapshot: ContinuitySnapshot; manifest: BackupManifest }> {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.backupsRoot, { recursive: true });
    assertPlainDirectory(this.backupsRoot);

    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const suffix = randomBytes(3).toString('hex');
    const backupId = `bkp-${stamp}-${suffix}`;
    const backupDir = join(this.backupsRoot, backupId);
    const filesDir = join(backupDir, 'files');
    mkdirSync(backupDir);
    mkdirSync(filesDir);

    const files: BackupFileEntry[] = [];
    const missing = new Set<string>();
    try {
      const databases = DATABASES.filter(name => {
        const path = join(databaseRoot, name);
        const main = lstatSync(path, { throwIfNoEntry: false });
        for (const suffix of ['', '-wal', '-shm', '-journal']) {
          assertNoSymlinkSegments(path + suffix, { allowMissingSuffix: true });
          const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
          if (stat && (!main || !stat.isFile() || stat.nlink !== 1)) throw new Error('Archivo SQLite inválido: ' + name + suffix);
        }
        return !!main;
      });
      snapshotContinuityDatabases(databaseRoot, filesDir, databases, () => {
        for (const name of databases) {
          const image = join(filesDir, name);
          flushFile(image);
          files.push({ relativePath: name, sizeBytes: lstatSync(image).size, sha256: sha256File(image) });
        }
        const seen = new Set<string>();
        for (const rel of [...BACKUP_CANDIDATES, ...TREES]) copyInventory(this.dataRoot, filesDir, files, rel, seen);
      });
      const damaged = new Set<string>();
      checkReferences(filesDir, files, missing, damaged);
      if (damaged.size) {
        throw new Error('Respaldo dañado: ' + [...damaged].join(', '));
      }
    } catch (error) {
      rmSync(backupDir, { recursive: true, force: true });
      throw error;
    }

    const baseManifest = {
      backupId,
      schemaVersion: 2 as const,
      appVersion: this.appVersion,
      createdAt: now.toISOString(),
      label,
      files,
      ...(missing.size > 0 && { declaredMissing: [...missing].sort() }),
    };
    const manifest: BackupManifest = {
      ...baseManifest,
      manifestSha256: computeManifestDigest(baseManifest),
    };
    writeProjectState(join(backupDir, 'manifest.json'), manifest);

    return {
      snapshot: await this.getSnapshot(),
      manifest,
    };
  }

  async verifyBackup(backupId: string): Promise<BackupVerificationResult> {
    return this.inspectBackup(backupId).result;
  }

  private inspectBackup(backupId: string): { manifest?: BackupManifest; result: BackupVerificationResult } {
    assertPlainDirectory(this.dataRoot);
    const mPath = this.manifestPath(backupId);
    assertNoSymlinkSegments(mPath, { allowMissingSuffix: true });
    if (!existsSync(mPath)) {
      return { result: {
        backupId,
        status: 'corrupt',
        valid: false,
        checkedFiles: 0,
        tamperedFiles: [],
        missingFiles: ['manifest.json'],
        detail: `No existe el manifiesto para el respaldo ${backupId}.`,
      } };
    }
    const mStat = lstatSync(mPath);
    if (!mStat.isFile() || mStat.isSymbolicLink()) {
      throw new Error(`Manifiesto inválido o enlace simbólico en respaldo: ${backupId}`);
    }

    const parsed = JSON.parse(readFileSync(mPath, 'utf8')) as BackupManifest;
    if (!Array.isArray(parsed?.files) || parsed.files.some(entry => typeof entry?.relativePath !== 'string')) {
      return { result: { backupId, status: 'corrupt', valid: false, checkedFiles: 0, missingFiles: [], tamperedFiles: ['manifest.json'],
        detail: 'El inventario del respaldo es inválido.' } };
    }
    if (parsed.declaredMissing !== undefined && (parsed.schemaVersion !== 2 || !Array.isArray(parsed.declaredMissing) ||
        parsed.declaredMissing.some(rel => typeof rel !== 'string' || !allowedFile(rel)) ||
        new Set(parsed.declaredMissing).size !== parsed.declaredMissing.length)) {
      return { result: { backupId, status: 'corrupt', valid: false, checkedFiles: 0, missingFiles: [], tamperedFiles: ['manifest.json'],
        detail: 'Inventario de ausencias inválido.' } };
    }
    const expectedDigest = computeManifestDigest(parsed);
    if ((parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) || parsed.backupId !== backupId || expectedDigest !== parsed.manifestSha256) {
      return { result: {
        backupId,
        status: 'corrupt',
        valid: false,
        checkedFiles: parsed.files.length,
        tamperedFiles: ['manifest.json'],
        missingFiles: [],
        detail: 'El manifiesto del respaldo fue alterado (manifestSha256 no coincide).',
      } };
    }

    const damaged = new Set<string>(), missing = new Set<string>(), paths = new Set<string>();
    const filesDir = join(this.backupsRoot, backupId, 'files');

    for (const entry of parsed.files) {
      if (typeof entry?.relativePath !== 'string' || !allowedFile(entry.relativePath)) {
        damaged.add(String(entry?.relativePath ?? 'unknown'));
        continue;
      }
      const key = process.platform === 'win32' ? entry.relativePath.toLowerCase() : entry.relativePath;
      if (paths.has(key)) damaged.add('manifest.json');
      paths.add(key);
      const candidate = resolve(filesDir, entry.relativePath);
      if (!isPathWithinRoot(filesDir, candidate)) {
        damaged.add(entry.relativePath);
        continue;
      }
      try {
        assertNoSymlinkSegments(candidate, { allowMissingSuffix: true });
      } catch {
        damaged.add(entry.relativePath);
        continue;
      }
      if (!existsSync(candidate)) {
        missing.add(entry.relativePath);
        continue;
      }
      const stat = lstatSync(candidate);
      if (!stat.isFile() || stat.nlink !== 1 || stat.isSymbolicLink()) {
        damaged.add(entry.relativePath);
        continue;
      }
      if (stat.size !== entry.sizeBytes || sha256File(candidate) !== entry.sha256) {
        damaged.add(entry.relativePath);
      }
    }

    // A missing inventoried file or changed byte invalidates both formats. A v2 writer must also
    // account for every reference already missing at capture.
    const inventoryIntact = !missing.size && !damaged.size;
    checkReferences(filesDir, parsed.files, missing, damaged);
    const missingFiles = [...missing];
    const declarations = parsed.declaredMissing ?? [];
    const declarationsMatch = declarations.length === missing.size && declarations.every(rel => missing.has(rel));
    if (parsed.schemaVersion === 2 && !declarationsMatch) damaged.add('manifest.json');
    const tamperedFiles = [...damaged];
    const valid = parsed.schemaVersion === 2 && inventoryIntact && !damaged.size && declarationsMatch;
    const partial = parsed.schemaVersion === 1 && inventoryIntact && !damaged.size;
    const status = valid ? (missing.size ? 'verified-with-omissions' : 'verified') : partial ? 'incomplete-legacy' : 'corrupt';
    return { manifest: parsed, result: {
      backupId, status, valid,
      checkedFiles: parsed.files.length,
      tamperedFiles,
      missingFiles,
      detail: status === 'verified-with-omissions'
        ? 'Inventario íntegro con ausencias declaradas en origen. ' + describeMissingReferences(missingFiles)
        : valid ? `Respaldo íntegro: ${parsed.files.length} archivo(s) verificados por SHA-256.`
        : partial ? 'Respaldo histórico incompleto. ' + describeMissingReferences(missingFiles)
        : `Respaldo corrupto: alterados [${tamperedFiles.join(', ')}], faltantes [${missingFiles.join(', ')}].`,
    } };
  }

  private reconcileInFlightRuns(dataRoot: string): number {
    let reconciled = 0;
    for (const rel of RUN_STATE_FILES) {
      const fullPath = resolve(dataRoot, rel);
      if (!existsSync(fullPath)) continue;
      try {
        const raw = JSON.parse(readFileSync(fullPath, 'utf8')) as {
          runs?: Array<{ status?: string; message?: string | null }>;
          projects?: Array<{ runs?: Array<{ status?: string; message?: string | null }> }>;
        };
        let modified = false;
        const fixRuns = (runs?: Array<{ status?: string; message?: string | null }>): void => {
          if (!Array.isArray(runs)) return;
          for (const run of runs) {
            if (run && (run.status === 'running' || run.status === 'cancelling')) {
              run.status = 'interrupted';
              run.message = 'Reconciliado tras restauración sin repetir efectos externos.';
              reconciled++;
              modified = true;
            }
          }
        };
        fixRuns(raw.runs);
        if (Array.isArray(raw.projects)) {
          for (const project of raw.projects) fixRuns(project.runs);
        }
        if (modified) {
          writeProjectState(fullPath, raw);
        }
      } catch {
        /* Preserve unknown formats cleanly. */
      }
    }

    const acpPath = resolve(dataRoot, 'acp/workspace-v1.json');
    if (existsSync(acpPath)) {
      try {
        const { raw, wasEncrypted } = readPossiblyEncryptedJsonFile(acpPath, {
          cipher: this.cipher,
          maxBytes: maxProjectStateBytes,
        });
        const acpRaw = JSON.parse(raw) as {
          tasks?: Array<{ state?: string; stopReason?: string | null }>;
        };
        let modified = false;
        if (Array.isArray(acpRaw.tasks)) {
          for (const task of acpRaw.tasks) {
            if (task && typeof task.state === 'string' && ['running', 'waiting-permission', 'cancelling'].includes(task.state)) {
              task.state = 'interrupted';
              task.stopReason = null;
              reconciled++;
              modified = true;
            }
          }
        }
        if (modified) {
          writePossiblyEncryptedJsonFile(acpPath, acpRaw, {
            cipher: wasEncrypted ? this.cipher : undefined,
            keepBackups: 0,
            maxBytes: maxProjectStateBytes,
          });
        }
      } catch (error) {
        if (error instanceof StoreDecryptionError) {
          throw error;
        }
        /* Preserve unknown formats cleanly. */
      }
    }
    return reconciled;
  }

  private requireClosedDatabases(files: Set<string>, unreadable = new Set<string>()): void {
    // Exclusive locking mode requires the WAL index lock even for idle attached WAL clients.
    for (const name of DATABASES.filter(name => files.has(name))) {
      const dst = join(this.dataRoot, name);
      if (unreadable.has(name)) continue; // The exact opaque set has been reserved without opening the original.
      assertNoSymlinkSegments(dst, { allowMissingSuffix: true });
      if (existsSync(dst)) {
        const db = new DatabaseSync(dst);
        try { db.exec('PRAGMA trusted_schema = OFF; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT'); } catch (cause) {
          throw new Error('Cierra las conexiones SQLite antes de restaurar ' + name, { cause });
        } finally { db.close(); }
      }
      for (const suffix of ['-wal', '-shm', '-journal']) {
        if (lstatSync(dst + suffix, { throwIfNoEntry: false })) throw new Error('Cierra las conexiones SQLite antes de restaurar ' + name);
      }
    }
  }

  private async prepareReserve(stage: string, backupId: string): Promise<Reserve> {
    const units = profileUnits(this.dataRoot);
    const draft = join(stage, 'raw-reserve');
    const rawFiles = join(draft, 'files');
    mkdirSync(rawFiles, { recursive: true });
    const opaque: string[] = [];
    const files = units.flatMap(rel => {
      const unitSha256 = unitDigest(join(this.dataRoot, rel), join(rawFiles, rel), opaque);
      return unitSha256 ? [{ rel, unitSha256 }] : [];
    });
    const unreadable = new Set<string>();
    const issues: string[] = [];
    const probes = join(stage, 'probes');
    mkdirSync(probes);
    for (const name of DATABASES) {
      if (opaque.some(path => [name, ...COMPANIONS.filter(c => c.startsWith(name + '-'))].includes(relative(this.dataRoot, path)))) {
        unreadable.add(name);
      } else if (existsSync(join(rawFiles, name))) {
        // Validate a second private copy: SQLite can consolidate or remove sidecars even while inspecting.
        const probe = join(probes, name);
        for (const suffix of ['', '-wal', '-journal']) {
          const path = join(rawFiles, name + suffix);
          const stat = lstatSync(path, { throwIfNoEntry: false });
          if (stat) copyFileAtomicByFd(path, probe + suffix, stat.size);
        }
        try { validateDatabase(probe); } catch (error) {
          unreadable.add(name); issues.push(name + ': ' + String(error));
        }
      } else if (COMPANIONS.some(rel => rel.startsWith(name + '-') && existsSync(join(rawFiles, rel)))) {
        unreadable.add(name); issues.push('Hay archivos auxiliares sin base para ' + name);
      }
    }
    this.requireClosedDatabases(new Set(units), unreadable);
    if (!opaque.length && !unreadable.size) {
      try {
        // Use the verified locking/snapshot path for sound stores. This also checks the harness schema.
        // Only the private probes go through SQLite, so a failed schema check leaves the raw set byte-exact.
        const privateService = new ContinuityBackupService(rawFiles, this.appVersion, { cipher: this.cipher });
        const { manifest } = await privateService.capture('Pre-restauración automática (' + backupId + ')', probes);
        return { id: manifest.backupId, path: join(this.backupsRoot, manifest.backupId),
          draft: join(privateService.backupsRoot, manifest.backupId), raw: false, units };
      } catch (error) { issues.push(String(error)); }
    }
    const id = 'raw-' + randomUUID();
    sealedWrite(join(draft, 'reserve.json'), { version: 1, kind: 'raw-unverified', backupId, files, issues,
      opaque: opaque.map(path => relative(this.dataRoot, path)), createdAt: new Date().toISOString() });
    return { id, path: join(this.backupsRoot, id), draft, raw: true, units };
  }

  private get publicationPath(): string { return join(this.backupsRoot, '.restore-publication-v1.json'); }

  lastRestoreReceipt(): DesktopRestoreReceipt | null {
    return this.pendingReceipt ?? sealedRead<DesktopRestoreReceipt>(join(this.backupsRoot, '.restore-receipt-v1.json'));
  }

  recordRestoreReceipt(receipt: DesktopRestoreReceipt): void {
    sealedWrite(join(this.backupsRoot, '.restore-receipt-v1.json'), receipt);
    this.pendingReceipt = null;
  }

  restoreManifestDigest(backupId: string): string {
    const { manifest, result } = this.inspectBackup(backupId);
    if (!manifest || result.status === 'corrupt') throw new Error('Restauración abortada: ' + result.detail);
    return manifest.manifestSha256;
  }

  private get intentPath(): string { return join(this.backupsRoot, '.desktop-restore-intent-v1.json'); }

  requestDesktopRestore(backupId: string): void {
    const manifestSha256 = this.restoreManifestDigest(backupId);
    if (lstatSync(this.intentPath, { throwIfNoEntry: false }) || lstatSync(this.publicationPath, { throwIfNoEntry: false })) {
      throw new Error('Ya hay una restauración pendiente.');
    }
    sealedWrite(this.intentPath, { version: 1, requestId: randomUUID(), backupId, manifestSha256 });
  }

  cancelDesktopRestore(reason: string): void {
    const intent = sealedRead<{ requestId: string; backupId: string }>(this.intentPath);
    if (!intent) return;
    this.recordRestoreReceipt({ ...intent, status: 'failed', detail: reason });
    rmSync(this.intentPath);
  }

  private removeStage(name: string): void {
    if (!stageName.test(name)) return;
    const path = resolve(this.backupsRoot, name);
    if (dirname(path) !== resolve(this.backupsRoot)) return;
    assertPlainDirectory(this.backupsRoot);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory() && !stat.isSymbolicLink()) rmSync(path, { recursive: true, force: true });
  }

  /** Runs while Desktop has its single-instance lock, before constructing any storage or provider. */
  async resumeDesktopRestore(): Promise<DesktopRestoreReceipt | null> {
    const recovered = await this.recoverInterruptedPublication();
    // The active journal is resolved first. If rollback fails, its stage stays intact for manual recovery.
    if (!lstatSync(this.publicationPath, { throwIfNoEntry: false })) {
      try {
        assertPlainDirectory(this.backupsRoot);
        for (const name of readdirSync(this.backupsRoot)) this.removeStage(name);
      } catch { /* Private scratch cleanup can wait for the next startup. */ }
    }
    let intent;
    try {
      intent = sealedRead<{ version: number; requestId: string; backupId: string; manifestSha256: string }>(this.intentPath);
      if (!intent) return recovered;
      if (intent.version !== 1 || typeof intent.backupId !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(intent.requestId) || !/^[a-f0-9]{64}$/.test(intent.manifestSha256)) throw new Error('Solicitud de restauración inválida.');
      this.manifestPath(intent.backupId);
    } catch (error) {
      // Do not process an unverified path. Retire only the fixed intent file itself.
      const reason = 'Se inició con el estado anterior. No se pudo verificar la solicitud de restauración: ' + String(error);
      const receipt: DesktopRestoreReceipt = { requestId: randomUUID(), backupId: '', status: 'failed', detail: reason };
      this.recordRestoreReceipt(receipt);
      rmSync(this.intentPath, { force: true });
      return receipt;
    }
    let receipt = recovered ?? this.lastRestoreReceipt();
    if (receipt?.requestId !== intent.requestId) {
      try {
        await this.restoreBackup(intent.backupId, intent);
        receipt = this.lastRestoreReceipt();
      } catch (error) {
        // A broken recovery journal must prevent opening services on a mixed profile.
        if (lstatSync(this.publicationPath, { throwIfNoEntry: false })) throw error;
        receipt = this.lastRestoreReceipt();
        if (receipt?.requestId !== intent.requestId) {
          receipt = { requestId: intent.requestId, backupId: intent.backupId, status: 'failed',
            detail: 'Se conservó el estado anterior. Restauración abortada: ' + String(error) };
          this.recordRestoreReceipt(receipt);
        }
      }
    }
    if (!receipt || receipt.requestId !== intent.requestId) throw new Error('No se pudo confirmar el resultado de restauración.');
    try { rmSync(this.intentPath); }
    catch (error) {
      if (receipt.status !== 'restored') throw error;
      // The matching receipt (or its committed journal) prevents the retained intent from being replayed.
      receipt.detail += ' La solicitud confirmada quedó pendiente de limpieza en ' + this.intentPath + '.';
      this.pendingReceipt = receipt;
    }
    return receipt;
  }

  /** Called with the profile exclusively owned, before reopening any database. Rollback is restartable. */
  async recoverInterruptedPublication(failure?: string): Promise<DesktopRestoreReceipt | null> {
    const journal = sealedRead<Publication>(this.publicationPath);
    if (!journal) return null;
    if (journal.version !== 1 || !['prepared', 'committed'].includes(journal.phase) ||
        !stageName.test(journal.stage) || !Array.isArray(journal.files) ||
        !journal.result || typeof journal.requestId !== 'string') throw new Error('Diario de restauración inválido.');
    const stage = join(this.backupsRoot, journal.stage);
    if (!/^bkp-[a-zA-Z0-9._-]+$|^raw-[a-f0-9-]{36}$/.test(journal.result.preRestoreBackupId)) throw new Error('La reserva del diario es inválida.');
    const previous = join(this.backupsRoot, journal.result.preRestoreBackupId, 'originals');
    try {
      return await this.finishPublication(journal, stage, previous, failure);
    } catch (cause) {
      if (journal.phase !== 'prepared') throw cause;
      throw new RestoreRecoveryError('No se pudo revertir la restauración. ' + String(cause) +
        '\nDiario: ' + this.publicationPath + '\nOriginales de la reserva: ' + previous, { cause });
    }
  }

  private async finishPublication(journal: Publication, stage: string, previous: string, failure?: string): Promise<DesktopRestoreReceipt> {
    if (journal.phase === 'prepared') assertPlainDirectory(stage);
    const names = new Set<string>();
    for (const entry of journal.files) {
      if (!entry || typeof entry.rel !== 'string' || !isUnit(entry.rel) ||
          (entry.before !== null && !digestPattern.test(entry.before)) || (entry.after !== null && !digestPattern.test(entry.after))) {
        throw new Error('Inventario de publicación inválido.');
      }
      if (names.has(entry.rel)) throw new Error('Archivo duplicado en el diario de restauración.');
      names.add(entry.rel);
    }
    // Desktop holds the profile lock here. Opening a half-published SQLite set could mutate its WAL before rollback.
    const rollback = [];
    const warnings: string[] = [];
    for (const { rel, before, after } of [...journal.files].reverse()) {
      const dst = join(this.dataRoot, rel);
      if (journal.phase === 'committed') {
        try {
          if (unitDigest(dst) !== after) warnings.push(rel);
        } catch { warnings.push(rel); }
        continue;
      }
      const current = unitDigest(dst);
      if (current !== before) {
        if (current !== null && current !== after) throw new Error('El destino cambió durante la recuperación: ' + rel);
        const original = before === null ? null : join(previous, rel);
        if (original && unitDigest(original) !== before) throw new Error('No se encuentra la versión anterior de ' + rel);
        rollback.push({ dst, original, exists: current !== null });
      }
    }
    // If interrupted while restoring a name, the previous reserve still owns its preimage.
    for (const { dst, original, exists } of rollback) {
      if (exists) {
        // Move the uncommitted replacement back to scratch instead of deleting a tree by path.
        const displaced = join(stage, 'uncommitted-' + randomUUID());
        await moveFile(dst, displaced);
      }
      if (original) await moveFile(original, dst);
    }
    if (warnings.length) journal.result.detail += ' Advertencia: la publicación está confirmada, pero estas unidades cambiaron o no se pudieron leer: ' +
      warnings.join(', ') + '. Originales en ' + previous + '.';
    const receipt: DesktopRestoreReceipt = journal.phase === 'committed'
      ? { requestId: journal.requestId, backupId: journal.result.backupId, status: 'restored', result: journal.result, detail: journal.result.detail }
      : { requestId: journal.requestId, backupId: journal.result.backupId, status: 'failed',
        detail: (failure || 'Restauración interrumpida durante la publicación.') + ' Se recuperó el estado anterior.' };
    // Keep the committed journal as durable proof if its receipt or cleanup is temporarily unavailable.
    try {
      this.recordRestoreReceipt(receipt);
      rmSync(this.publicationPath);
    } catch (error) {
      if (journal.phase !== 'committed') throw error;
      receipt.detail += ' La confirmación sigue en el diario hasta que se pueda completar el cierre: ' + this.publicationPath + '.';
      this.pendingReceipt = receipt;
      return receipt;
    }
    try { this.removeStage(journal.stage); } catch { /* Only private scratch remains after the durable receipt. */ }
    return receipt;
  }

  async restoreBackup(backupId: string, request?: { requestId: string; manifestSha256: string }): Promise<{ snapshot: ContinuitySnapshot; result: BackupRestoreResult }> {
    if (lstatSync(this.publicationPath, { throwIfNoEntry: false })) throw new Error('Hay una restauración pendiente de recuperación.');
    const { manifest, result: check } = this.inspectBackup(backupId);
    if (!manifest || check.status === 'corrupt' || (request && request.manifestSha256 !== manifest.manifestSha256)) {
      throw new Error('Restauración abortada: ' + (request && manifest && request.manifestSha256 !== manifest.manifestSha256
        ? 'el manifiesto cambió desde la solicitud.' : check.detail));
    }
    const filesDir = join(dirname(this.manifestPath(backupId)), 'files');
    const stage = mkdtempSync(join(this.backupsRoot, '.restore-'));
    const publish = new Set<string>();
    let interruptedRunsReconciled = 0;
    let publicationStarted = false;
    let reserve: Reserve | undefined;
    try {
      for (const entry of manifest.files) {
        if (!allowedFile(entry.relativePath)) throw new Error('Ruta de respaldo inválida.');
        const source = join(filesDir, entry.relativePath);
        assertNoSymlinkSegments(source);
        const destination = profilePath(this.dataRoot, entry.relativePath);
        const staged = join(stage, destination);
        ensurePlainDirectory(dirname(staged));
        try {
          copyFileAtomicByFd(source, staged, entry.sizeBytes);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ERR_FILE_TOO_LARGE') {
            throw new Error('Restauración abortada: contenido alterado en ' + entry.relativePath, { cause: error });
          }
          throw error;
        }
        if (lstatSync(staged).size !== entry.sizeBytes || sha256File(staged) !== entry.sha256) {
          throw new Error('Restauración abortada: contenido alterado en ' + entry.relativePath);
        }
        publish.add(destination);
      }

      // Normalize legacy raw WAL sets exclusively in staging. SQLite regenerates the transient SHM index.
      for (const name of DATABASES) {
        const dbPath = join(stage, name);
        const legacy = [name + '-wal', name + '-shm'].filter(rel => publish.delete(rel));
        if (legacy.length && !publish.has(name)) throw new Error('Base ausente para ' + legacy.join(', '));
        if (legacy.length) {
          rmSync(dbPath + '-shm', { force: true });
          const db = new DatabaseSync(dbPath);
          try {
            db.exec('PRAGMA trusted_schema = OFF;');
            db.prepare('VACUUM INTO ?').run(dbPath + '.normalized');
          } finally { db.close(); }
          for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
          renameSync(dbPath + '.normalized', dbPath);
        }
      }
      for (const name of DATABASES) {
        if (publish.has(name)) validateDatabase(join(stage, name));
      }
      reserve = await this.prepareReserve(stage, backupId);
      const previousFiles = join(stage, 'probes');
      const harness = 'harness-v1.sqlite';
      const hadHarness = lstatSync(join(this.dataRoot, harness), { throwIfNoEntry: false }) !== undefined;
      const preservedHarness = !publish.has(harness) && hadHarness;
      if (preservedHarness) {
        const manualHarnessRecovery = 'Cierra todos los trabajadores. Usa un respaldo con arnés sano o asigna ARCONTE_DATA_DIR a una carpeta nueva absoluta, ' +
          'copia la carpeta completa del respaldo elegido a backups dentro de esa raíz y restaura allí.';
        if (!existsSync(join(previousFiles, harness))) {
          await moveFile(reserve.draft, reserve.path);
          throw new Error('El arnés actual no puede abrirse. Se conservó la reserva cruda en ' + reserve.path + '. ' + manualHarnessRecovery);
        }
        // A consistent image includes its committed WAL. Fail before publication if its rows cannot be preserved.
        try {
          snapshotContinuityDatabases(previousFiles, stage, [harness], () => {});
        } catch (error) {
          await moveFile(reserve.draft, reserve.path);
          throw new Error('No se pudo conservar el arnés actual. Reserva en ' + reserve.path + '. ' + manualHarnessRecovery, { cause: error });
        }
        publish.add(harness);
      }
      let unknownFencingFloor = false;
      if (publish.has(harness)) {
        // If the destination harness is damaged, retire all restored tokens even if its sequence cannot be read.
        try {
          if (hadHarness && !existsSync(join(previousFiles, harness))) throw new Error('Secuencia del arnés anterior inaccesible.');
          retireRestoredLeases(join(stage, harness), join(previousFiles, harness));
        }
        catch (error) {
          if (!reserve.raw || preservedHarness) throw error;
          unknownFencingFloor = true;
          retireRestoredLeases(join(stage, harness), join(stage, 'sin-secuencia-anterior'));
        }
      }

      // Historical backups may omit the policy store. Keep its history and retire the destination's active grants.
      if (manifest.schemaVersion === 1 && !publish.has(POLICY) && existsSync(join(this.dataRoot, POLICY))) {
        assertNoSymlinkSegments(join(this.dataRoot, POLICY));
        assertPlainFile(join(this.dataRoot, POLICY));
        mkdirSync(dirname(join(stage, POLICY)), { recursive: true });
        copyFileAtomicByFd(join(this.dataRoot, POLICY), join(stage, POLICY), maxProjectStateBytes);
        publish.add(POLICY);
      }
      // Imported extensions are local copies. An archive cannot reactivate them on the destination.
      const library='local-extensions/catalog-v1.json';
      if (publish.has(library)) {
        const path=join(stage,library);
        const state=JSON.parse(readFileSync(path,'utf8'));
        if (state?.schemaVersion!==1 || !Array.isArray(state.items) || !Number.isSafeInteger(state.sequence)) throw new Error('Biblioteca de extensiones inválida.');
        for (const item of state.items) {
          item.enabled=false;
          item.revision=++state.sequence;
        }
        writeProjectState(path,state);
      }
      if (publish.has(POLICY)) {
        const path = join(stage, POLICY);
        const state = JSON.parse(readFileSync(path, 'utf8')) as { grants?: PolicyGrant[]; chatGrants?: unknown };
        // A restored archive must never suppress future native send confirmations.
        delete state.chatGrants;
        for (const grant of state.grants ?? []) {
          if (grant.status === 'active') {
            grant.status = 'revoked';
            grant.revokedAt = new Date().toISOString();
            grant.revokedReason = 'Restauración de continuidad: se requiere una autorización nueva.';
          }
        }
        writeProjectState(path, state);
      }
      if (publish.has(DELIVERABLES)) {
        const path = join(stage, DELIVERABLES);
        const state = JSON.parse(readFileSync(path, 'utf8')) as { deliverables?: DeliverableRecord[] };
        for (const deliverable of state.deliverables ?? []) {
          for (const version of deliverable.versions) version.snapshotPath = join(this.dataRoot, deliverableSnapshot(deliverable, version));
        }
        writeProjectState(path, state);
      }
      if (publish.has(LOCAL_BRIDGE)) {
        const path = join(stage, LOCAL_BRIDGE);
        const state = JSON.parse(readFileSync(path, 'utf8')) as { items?: ArconteHubFileItem[] };
        for (const item of state.items ?? []) {
          if (item.entryType === 'file-transfer' && item.mode === 'copy') item.storedPath = join(this.dataRoot, hubFile(item));
        }
        writeProjectState(path, state);
      }
      if (publish.has(TEAM)) {
        const path = join(stage, TEAM);
        const state = JSON.parse(readFileSync(path, 'utf8')) as { runs?: { permissionBundleId?: string | null }[] };
        for (const run of state.runs ?? []) if (run.permissionBundleId) run.permissionBundleId = null;
        writeProjectState(path, state);
      }
      interruptedRunsReconciled = this.reconcileInFlightRuns(stage);
      const partial = check.status !== 'verified';
      // A v1 manifest lists individual files. Later managed trees and stores were never in its inventory.
      const units = manifest.schemaVersion === 1
        ? [...new Set([...publish, ...COMPANIONS.filter(rel => DATABASES.some(db => publish.has(db) && rel.startsWith(db + '-')))])]
        : reserve.units.filter(rel => {
          if (FIRST_V2_UNITS.has(rel)) return true;
          // Los paquetes de permisos acompañan al almacén de equipos: se sustituyen solo con él.
          if (teamBundle.test(rel)) return publish.has(TEAM);
          // Unidad posterior al primer v2 (almacén, árbol o su carpeta superior mal formada):
          // se publica solo si el respaldo trae algo de ella.
          return [...publish].some(path => path === rel || path.startsWith(rel + '/'));
        });
      const changes = units.map(rel => ({ rel, before: unitDigest(join(this.dataRoot, rel)), after: unitDigest(join(stage, rel)) }))
        .filter(entry => entry.before !== entry.after);
      const removed: string[] = [];
      if (manifest.schemaVersion === 2) {
        for (const entry of changes) if (entry.before !== null) collectRemoved(this.dataRoot, stage, entry.rel, removed);
      }
      const facts = [
        partial ? (check.status === 'incomplete-legacy' ? 'Restauración parcial del respaldo histórico.' : 'Restauración parcial con ausencias declaradas.') +
          ' ' + describeMissingReferences(check.missingFiles) : 'Restauración completa. Restaurados ' + publish.size + ' archivos.',
        preservedHarness ? 'Se conservó el arnés del destino y se retiraron sus leases.' : '',
        unknownFencingFloor ? 'No se pudo recuperar la secuencia máxima de tokens del arnés anterior. Sus bytes quedaron en la reserva y se retiraron los leases del arnés restaurado.' : '',
        removed.length ? 'Elementos retirados (' + removed.length + ')' + (removed.length <= 20 ? ': ' + removed.join(', ') : '') +
          '. Originales en ' + join(reserve.path, 'originals') + '.' : '',
        (reserve.raw ? 'Reserva cruda sin verificar: ' : 'Respaldo previo: ') + reserve.path,
      ];
      const result: BackupRestoreResult = {
        backupId, mode: partial ? 'partial' : 'complete', missingFiles: check.missingFiles,
        restoredAt: new Date().toISOString(), restoredFiles: publish.size, interruptedRunsReconciled,
        preRestoreBackupId: reserve.id, reservePath: reserve.path, reserveKind: reserve.raw ? 'raw' : 'verified', preservedHarness,
        detail: facts.filter(Boolean).join(' '),
      };
      for (const rel of publish) flushFile(join(stage, rel));
      const journal: Publication = {
        version: 1, phase: 'prepared', stage: basename(stage), requestId: request?.requestId ?? backupId, result,
        files: changes,
      };
      const previous = join(reserve.path, 'originals');
      sealedWrite(this.publicationPath, journal);
      publicationStarted = true;
      await moveFile(reserve.draft, reserve.path);
      for (const { rel, before, after } of journal.files) {
        const dst = join(this.dataRoot, rel);
        ensurePlainDirectory(dirname(dst));
        if (before !== null) {
          const original = join(previous, rel);
          ensurePlainDirectory(dirname(original));
          await moveFile(dst, original);
        }
        if (after !== null) await moveFile(join(stage, rel), dst);
      }
      sealedWrite(this.publicationPath, { ...journal, phase: 'committed' });
      const receipt = await this.recoverInterruptedPublication();
      return { snapshot: await this.getSnapshot(), result: receipt?.result ?? result };
    } catch (error) {
      if (publicationStarted) await this.recoverInterruptedPublication(error instanceof Error ? error.message : String(error));
      else rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }
}
