import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { assertLocalProjectPath, assertPlainDirectory, readAcpWorkspaceSources } from '../../storage/src/acp-workspace-store.ts';
import { ARCONTE_APPLICATION_ID, transaction } from '../../storage/src/migrations/index.ts';
import { openVerifiedDatabase } from '../../storage/src/open-database.ts';
import { externalRelease } from './forge-external-catalog.ts';
import type { TrustedPublicKeyMap } from '../../contracts/src/forge-verifier.ts';
import { ForgeActivationGateService, isolatedPackageEvidence } from './forge-independent-verifier.ts';
import { ForgeIsolatedExecutor, type ForgeIsolatedBackend, type ForgeRunApproval } from './forge-isolated-executor.ts';
import { ForgeLocalBackend } from './forge-local-backend.ts';
import { localCatalogIdentity, localPackageEvidence } from './forge-local-evidence.ts';
import { PolicyBrokerService } from './policy-broker-service.ts';

type Provider = 'desktop' | 'codex' | 'claude-code' | 'antigravity';
export interface ForgeExternalActor {
  provider: Provider;
  sessionId: string;
  activationId?: string;
}

const providers: readonly Provider[] = ['desktop', 'codex', 'claude-code', 'antigravity'];
const schema = [
  'CREATE TABLE forge_releases (project TEXT PRIMARY KEY, scope TEXT NOT NULL, epoch TEXT NOT NULL, qualified INTEGER NOT NULL DEFAULT 0, activation TEXT) STRICT',
  'CREATE TABLE forge_events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, project TEXT NOT NULL, package TEXT NOT NULL, action TEXT NOT NULL, provider TEXT, session TEXT, evidence TEXT) STRICT',
];
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const revoked = () => new Error('[forge:revoked] Cambió la autorización o el alcance de esta capacidad.');
// La huella de una aprobación guardada usa siempre este nombre: el visible cambia con el idioma.
const approvedName = 'CRC-32 de texto UTF-8';
const metadata = () => {
  const { id, name, action, version, origin, revision, license, licenseSha256, sourceSha256, packageSha256 } = externalRelease;
  return { id, name, action, version, origin, revision, license, licenseSha256, sourceSha256, packageSha256 };
};

function verifyDatabase(db: DatabaseSync) {
  const actual = db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY sql").all().map(row => row.sql);
  if (db.prepare('PRAGMA application_id').get()?.application_id !== ARCONTE_APPLICATION_ID ||
      db.prepare('PRAGMA user_version').get()?.user_version !== 1 || actual.join('\n') !== [...schema].sort().join('\n')) {
    throw new Error('[forge:registry] Registro externo incompatible.');
  }
}

function localCatalog() {
  return {
    identity: localCatalogIdentity,
    backend: () => new ForgeLocalBackend('catalog'),
  };
}

type LegacyLab = (dataRoot: string) => { identity: string; backend: () => ForgeIsolatedBackend };

export class ForgeExternalService {
  private readonly dataRoot: string;
  private readonly lab: LegacyLab | typeof localCatalog;
  private readonly useLocalAdapter: boolean;
  private readonly policy: PolicyBrokerService;
  private db?: DatabaseSync;
  private readonly gate: ForgeActivationGateService;
  private readonly getTrustedKeys: () => TrustedPublicKeyMap;
  constructor(dataRoot: string, lab?: LegacyLab, getTrustedKeys: () => TrustedPublicKeyMap = () => ({})) {
    this.dataRoot = dataRoot;
    this.useLocalAdapter = lab === undefined;
    this.lab = lab ?? localCatalog;
    this.policy = new PolicyBrokerService(dataRoot);
    this.gate = new ForgeActivationGateService(dataRoot);
    this.getTrustedKeys = getTrustedKeys;
  }

  private registry() {
    if (this.db) return this.db;
    assertPlainDirectory(this.dataRoot);
    const directory = join(this.dataRoot, 'forge');
    mkdirSync(directory, { recursive: true });
    assertPlainDirectory(directory);
    const db = openVerifiedDatabase(join(directory, 'external-v1.sqlite'), verifyDatabase, true);
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF;');
      transaction(db, () => {
        if (!db.prepare('SELECT name FROM sqlite_schema LIMIT 1').get() &&
            db.prepare('PRAGMA application_id').get()?.application_id === 0 &&
            db.prepare('PRAGMA user_version').get()?.user_version === 0) {
          db.exec(schema.join(';') + '; PRAGMA user_version=1; PRAGMA application_id=' + ARCONTE_APPLICATION_ID);
        }
        verifyDatabase(db);
      });
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close() { this.db?.close(); this.db = undefined; }

  private project(projectId: string) {
    const project = readAcpWorkspaceSources(this.dataRoot).projects.find(p => p.id === projectId && p.id !== 'global');
    if (!project) throw new Error('[forge:project] Selecciona un proyecto registrado.');
    assertLocalProjectPath(project.root);
    assertPlainDirectory(project.root);
    const root = realpathSync.native(project.root);
    const stat = statSync(root, { bigint: true });
    if (!stat.ino) throw new Error('[forge:project] Falta la identidad física de la carpeta.');
    return { id: project.id, root, device: String(stat.dev), inode: String(stat.ino) };
  }

  private evidence(run: Pick<ForgeRunApproval, 'packageId' | 'version' | 'packageSha256' | 'sources'>) {
    // Legacy laboratory drivers are injected by their own test harness, never selected by the user profile.
    return this.useLocalAdapter ? localPackageEvidence('catalog', run) : isolatedPackageEvidence('catalog', run);
  }

  private scope(project: ReturnType<ForgeExternalService['project']>, lab: string) {
    const grant = this.policy.inspectAccess({ projectId: project.id, agentId: 'forja', capability: 'child-process' });
    if (!grant.allowed || !grant.grantId) throw new Error('[forge:permission] FORJA requiere permiso de procesos para este proyecto.');
    const signature = this.gate.requireIsolatedAttestation(this.evidence({
      packageId: externalRelease.id, version: externalRelease.version, packageSha256: externalRelease.packageSha256, sources: [],
    }), this.getTrustedKeys());
    return digest(JSON.stringify([project, { ...metadata(), name: approvedName }, signature, lab, providers, 'child-process', grant.grantId, 8192,
      externalRelease.qaInput, externalRelease.qaOutput]));
  }

  private current(projectId: string) {
    return this.registry().prepare('SELECT scope, epoch, qualified, activation FROM forge_releases WHERE project=?').get(projectId);
  }

  private record(projectId: string, action: string, actor?: ForgeExternalActor, evidence?: string) {
    this.registry().prepare('INSERT INTO forge_events(at,project,package,action,provider,session,evidence) VALUES(?,?,?,?,?,?,?)')
      .run(new Date().toISOString(), projectId, externalRelease.packageSha256, action, actor?.provider ?? null,
        actor ? digest(actor.sessionId) : null, evidence ?? null);
  }

  review(projectId: string) {
    const row = this.current(projectId);
    let matches = false;
    if (row) {
      try { matches = this.scope(this.project(projectId), this.lab(this.dataRoot).identity) === row.scope; }
      catch { /* A missing configuration invalidates the live approval. The catalog and rollback remain available. */ }
    } else this.project(projectId);
    const qaPassed = matches && row?.qualified === 1;
    const activationId = qaPassed && typeof row?.activation === 'string' ? row.activation : null;
    const { licenseNotice, licenseText, qaInput, qaOutput } = externalRelease;
    const rollbackId = typeof row?.epoch === 'string' ? row.epoch : null;
    return { ...metadata(), licenseNotice, licenseText, qaInput, qaOutput, qaPassed, active: activationId !== null, activationId, rollbackId };
  }

  private async execute(projectId: string, epoch: string, scope: string, text: string, approve: (summary: ForgeRunApproval) => Promise<boolean>,
    userSignal: AbortSignal) {
    const lab = this.lab(this.dataRoot);
    const checkEpoch = () => {
      const row = this.current(projectId);
      if (row?.epoch !== epoch || row.scope !== scope) throw revoked();
    };
    const ensure = () => {
      checkEpoch();
      if (this.scope(this.project(projectId), this.lab(this.dataRoot).identity) !== scope) throw revoked();
    };
    ensure();
    if (this.scope(this.project(projectId), lab.identity) !== scope) throw revoked();
    const control = new AbortController();
    const signal = AbortSignal.any([userSignal, control.signal]);
    const check = setInterval(() => { try { ensure(); } catch (error) { control.abort(error); } }, 250);
    try {
      const bytes = externalRelease.packageBytes;
      if (digest(bytes) !== externalRelease.packageSha256) throw new Error('[forge:integrity] Cambió el paquete revisado.');
      const backend = lab.backend();
      if (('executeLocal' in backend) !== this.useLocalAdapter) throw revoked();
      const executor = new ForgeIsolatedExecutor(this.policy, backend, undefined,
        summary => {
          checkEpoch();
          return this.gate.requireIsolatedAttestation(this.evidence(summary), this.getTrustedKeys());
        });
      const result = await executor.runBundled(projectId, bytes, Buffer.from(text, 'utf8'), async summary => {
        if (summary.packageSha256 !== externalRelease.packageSha256 || summary.packageId !== externalRelease.id ||
            summary.version !== externalRelease.version || summary.sources.length) throw new Error('[forge:integrity] Manifiesto incompatible.');
        const allowed = await approve(summary);
        ensure();
        return allowed === true;
      }, signal);
      ensure();
      signal.throwIfAborted();
      const output = result.stdout.replace(/\r?\n$/, '');
      if (!/^[0-9A-F]{8}$/.test(output)) throw new Error('[forge:output] Resultado CRC-32 no válido.');
      return output;
    } finally { clearInterval(check); }
  }

  async qualify(projectId: string, approve: (summary: ForgeRunApproval) => Promise<boolean>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const scope = this.scope(this.project(projectId), this.lab(this.dataRoot).identity);
    const epoch = randomUUID();
    const db = this.registry();
    transaction(db, () => {
      const row = this.current(projectId);
      if (row?.scope === scope && row.activation) throw new Error('[forge:active] Revierte la activación antes de repetir la prueba.');
      db.prepare('INSERT INTO forge_releases(project,scope,epoch) VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET scope=excluded.scope,epoch=excluded.epoch,qualified=0,activation=NULL')
        .run(projectId, scope, epoch);
      this.record(projectId, 'qa-start');
    });
    try {
      const output = await this.execute(projectId, epoch, scope, externalRelease.qaInput, approve, signal);
      if (output !== externalRelease.qaOutput) throw new Error('[forge:qa] El vector conocido difiere del valor esperado.');
      transaction(db, () => {
        if (!db.prepare('UPDATE forge_releases SET qualified=1 WHERE project=? AND epoch=?').run(projectId, epoch).changes) throw revoked();
        this.record(projectId, 'qa-pass', undefined, digest(JSON.stringify([scope, externalRelease.qaInput, output])));
      });
    } catch (error) {
      this.record(projectId, 'qa-failed');
      throw error;
    }
  }

  async activate(projectId: string, expectedHash: string, approve: (review: ReturnType<ForgeExternalService['review']>) => Promise<boolean>) {
    const before = this.review(projectId);
    const row = this.current(projectId);
    if (!row || expectedHash !== before.packageSha256 || !before.qaPassed || before.rollbackId !== row.epoch) throw new Error('[forge:qualification] Se requiere QA del paquete exacto.');
    if (before.active) return;
    if ((await approve(before)) !== true) {
      this.record(projectId, 'activation-denied');
      throw new Error('[forge:approval] El usuario denegó la activación.');
    }
    const db = this.registry();
    transaction(db, () => {
      if (!this.review(projectId).qaPassed) throw revoked();
      const activation = randomUUID();
      if (!db.prepare('UPDATE forge_releases SET activation=?,epoch=? WHERE project=? AND epoch=? AND qualified=1 AND activation IS NULL')
        .run(activation, activation, projectId, row.epoch!).changes) throw revoked();
      this.record(projectId, 'activated', undefined, JSON.stringify({ activation, scope: row.scope }));
    });
  }

  rollback(projectId: string, expectedId?: string) {
    const db = this.registry();
    transaction(db, () => {
      const row = this.current(projectId);
      if (!row) return;
      if (expectedId !== undefined && row.epoch !== expectedId) throw revoked();
      db.prepare('DELETE FROM forge_releases WHERE project=? AND epoch=?').run(projectId, row.epoch!);
      this.record(projectId, 'rolled-back');
    });
  }

  async invoke(projectId: string, actor: ForgeExternalActor, text: string, signal: AbortSignal): Promise<string> {
    if (!providers.includes(actor.provider) || typeof actor.sessionId !== 'string' || !actor.sessionId.trim() || actor.sessionId.length > 256 ||
        typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text, 'utf8') > 8192) {
      throw new Error('[forge:input] Sesión o texto UTF-8 no válido (máximo 8192 bytes).');
    }
    const review = this.review(projectId);
    const row = this.current(projectId);
    if (!review.activationId || typeof row?.scope !== 'string' || row.activation !== review.activationId ||
        ((actor.provider !== 'desktop' || actor.activationId !== undefined) && actor.activationId !== review.activationId)) throw revoked();
    this.record(projectId, 'invoke-start', actor);
    try {
      const output = await this.execute(projectId, review.activationId, row.scope, text, async () => true, signal);
      if (this.current(projectId)?.activation !== review.activationId) throw revoked();
      this.record(projectId, 'invoke-ok', actor, digest(output));
      return output;
    } catch (error) {
      this.record(projectId, 'invoke-failed', actor);
      throw error;
    }
  }
}
