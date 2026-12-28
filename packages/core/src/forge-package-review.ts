import { randomUUID } from 'node:crypto';
import { lstatSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { ForgePreparationReceipt } from '../../contracts/src/forge.ts';
import type { TrustedPublicKeyMap } from '../../contracts/src/forge-verifier.ts';
import { ForgeVerifierError } from '../../contracts/src/forge-verifier.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { buildForgePackage } from './forge-package-builder.ts';
import { externalRelease } from './forge-external-catalog.ts';
import { isolatedPackageEvidence, type ForgeActivationGateService } from './forge-independent-verifier.ts';
import { localAdapter, localPackageEvidence } from './forge-local-evidence.ts';
import { parseForgePackage, readSelectedFile } from './forge-isolated-executor.ts';
import { assertSafeForgePath, sha256Buffer } from './forge-paths.ts';
import { assertNoSymlinkSegments } from './security-primitives.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import type { PolicyEvaluateInput } from '../../contracts/src/policy-broker.ts';

type Project = { id: string; root: string };
type Evidence = ReturnType<typeof isolatedPackageEvidence>;
type Review = {
  projectId: string; identity: string; receiptId: string; path?: string; evidence: Evidence;
  target: ForgePreparationReceipt['target']; sources: ForgePreparationReceipt['sources'];
};
export interface ForgeReviewDialogs {
  open(extension: '.ps1' | '.json'): Promise<string | null>;
  save(name: string, purpose: 'package' | 'request'): Promise<string | null>;
  assertActive(): void;
}

const fail = (message: string): never => { throw new Error('[forge:review] ' + message); };
const invalid = () => fail('Vuelve a elegir el paquete y el proyecto para preparar la revisión.');

function identity(project: Project): string {
  if (!project.id || project.id === 'global' || !isAbsolute(project.root) || /^[/\\]{2}/.test(project.root)) invalid();
  assertNoSymlinkSegments(project.root);
  assertPlainDirectory(project.root);
  const stat = lstatSync(project.root, { bigint: true });
  if (!stat.ino || !stat.isDirectory() || stat.isSymbolicLink()) invalid();
  return JSON.stringify([project.id, project.root, String(stat.dev), String(stat.ino)]);
}

/** Capture the physical identity, never a mutable project reference. */
export function bindForgeProject(project: Project, lookup: () => Project | undefined, assertSender: () => void) {
  const initial = identity(project);
  return () => {
    assertSender();
    const current = lookup();
    if (!current || current.root !== project.root || current.id !== project.id || identity(current) !== initial) {
      fail('Cambió el proyecto o su carpeta. Vuelve a elegir el paquete.');
    }
  };
}

/** One instance per Desktop window. Only Main retains paths. A receipt is never an execution grant. */
export class ForgePackageReview {
  private readonly receipts = new Map<Review['target'], Review>();
  private busy = false;
  private readonly policy: Pick<PolicyBrokerService, 'evaluateAccess' | 'assertAccessStillAllowed'>;
  private readonly gate: Pick<ForgeActivationGateService, 'requireIsolatedAttestation'>;
  private readonly getKeys: () => TrustedPublicKeyMap;
  constructor(policy: Pick<PolicyBrokerService, 'evaluateAccess' | 'assertAccessStillAllowed'>,
    gate: Pick<ForgeActivationGateService, 'requireIsolatedAttestation'>, getKeys: () => TrustedPublicKeyMap) {
    this.policy = policy;
    this.gate = gate;
    this.getKeys = getKeys;
  }

  private find(project: Project, id: unknown): Review {
    const review = [...this.receipts.values()].find(row => row.receiptId === id);
    if (!review || review.identity !== identity(project)) return invalid();
    return review;
  }

  forExecution(project: Project, id: unknown) {
    const review = this.find(project, id);
    if (review.target !== 'isolated-json' || !review.path) return invalid();
    return { packagePath: review.path, expectedPackageSha256: review.evidence.packageSha256 };
  }

  // Before asking for user data, require a review in this window and a valid local attestation.
  // The executor verifies it again against the actual package and rechecks it until completion.
  forLocalExecution(project: Project, id: unknown) {
    const selection = this.forExecution(project, id);
    const receipt = this.receipt(this.find(project, id));
    if (receipt.localAdapter !== 'csv') throw new Error('[forge:local-unsupported] Esta versión solo permite revisión.');
    if (receipt.trust !== 'verified') throw new Error('[forge:verification] Falta una firma vigente para el adaptador local.');
    return selection;
  }

  private receipt(review: Review, savedName?: string): ForgePreparationReceipt {
    const keys = this.getKeys();
    const keyIds = Object.keys(keys).sort();
    let trust: ForgePreparationReceipt['trust'] = keyIds.length ? 'unsigned' : 'no-key';
    if (keyIds.length) {
      try {
        this.gate.requireIsolatedAttestation(review.evidence, keys);
        trust = 'verified';
      } catch (error) {
        if (!(error instanceof ForgeVerifierError) ||
            !['invalid-signature', 'expired-attestation', 'scope-mismatch', 'hash-mismatch'].includes(error.code)) throw error;
      }
    }
    return {
      receiptId: review.receiptId, target: review.target, id: review.evidence.capabilityId,
      version: review.evidence.version, sha256: review.evidence.packageSha256, sources: structuredClone(review.sources),
      localAdapter: localAdapter(review.target, {
        packageId: review.evidence.capabilityId, version: review.evidence.version,
        packageSha256: review.evidence.packageSha256, sources: review.sources,
      }),
      keyIds, trust, ...(savedName ? { savedName } : {}),
    };
  }

  async prepare(project: Project, input: Record<string, unknown>, dialogs: ForgeReviewDialogs) {
    if (this.busy) fail('Termina la revisión abierta antes de iniciar otra.');
    this.busy = true;
    try {
      return await this.prepareOnce(project, input, dialogs);
    } finally {
      this.busy = false;
    }
  }

  private async prepareOnce(project: Project, input: Record<string, unknown>, dialogs: ForgeReviewDialogs) {
    const { action, projectId, receiptId, id, version } = input;
    const creating = action === 'adapter' || action === 'csv';
    const recall = action === 'refresh' || action === 'export';
    const fields = ['action', 'projectId', ...(creating ? ['id', 'version'] : recall ? ['receiptId'] : [])];
    if (projectId !== project.id || (!creating && !recall && action !== 'catalog' && action !== 'inspect') ||
        Object.keys(input).some(key => !fields.includes(key)) || !fields.every(key => Object.hasOwn(input, key))) return invalid();
    const initial = identity(project);
    const check = () => {
      dialogs.assertActive();
      if (initial !== identity(project)) invalid();
    };
    const grants: PolicyEvaluateInput[] = [];
    const authorize = async (raw: string, extension: string, write: boolean) => {
      check();
      if (!isAbsolute(raw)) return invalid();
      const options = { projectRoot: project.root, mustExist: !write, allowedExtensions: [extension] };
      const path = assertSafeForgePath(raw, options);
      const request: PolicyEvaluateInput = {
        projectId: project.id, agentId: 'forja', capability: write ? 'file-write' : 'file-read', targetPath: path,
      };
      const decision = await this.policy.evaluateAccess(request);
      check();
      if (!decision.allowed || !decision.grantId) {
        fail('Revisa el permiso de ' + (write ? 'escritura' : 'lectura') + ' de FORJA para este archivo en Configuración.');
      }
      grants.push(request);
      return assertSafeForgePath(path, options);
    };
    let recheckSource: (() => void) | undefined;
    const read = (path: string, extension: string) => {
      const stat = lstatSync(path, { bigint: true });
      const bytes = readSelectedFile(path, project.root, [extension], 256 * 1024);
      recheckSource = () => {
        const current = readSelectedFile(path, project.root, [extension], 256 * 1024);
        const after = lstatSync(path, { bigint: true });
        if (after.ino !== stat.ino || after.dev !== stat.dev || !current.equals(bytes)) {
          fail('El archivo cambió durante la selección. Revísalo de nuevo antes de guardar.');
        }
      };
      return bytes;
    };
    const save = async (name: string, purpose: 'package' | 'request', data: Buffer) => {
      const raw = await dialogs.save(name, purpose);
      if (!raw) return null;
      const path = await authorize(raw, '.json', true);
      check();
      try {
        this.policy.assertAccessStillAllowed(grants);
      } catch {
        fail('Cambió el permiso de lectura o escritura. Revísalo antes de guardar.');
      }
      recheckSource?.();
      assertSafeForgePath(path, { projectRoot: project.root, mustExist: false, allowedExtensions: ['.json'] });
      try {
        writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('Ya existe un archivo con ese nombre. Elige otro para conservar el original.');
        fail('No se pudo guardar el archivo. Comprueba la carpeta y el espacio disponible.');
      }
      return path;
    };
    if (recall) {
      const row = this.find(project, receiptId);
      if (row.path) {
        const selected = await authorize(row.path, '.json', false);
        if (sha256Buffer(read(selected, '.json')) !== row.evidence.packageSha256) {
          this.receipts.delete(row.target);
          fail('El paquete cambió. Revisa el archivo de nuevo antes de solicitar la firma.');
        }
      }
      if (action === 'refresh') return this.receipt(row);
      const document = { schemaVersion: 1, kind: 'forge-verification-request', target: row.target, evidence: row.evidence };
      const path = await save('solicitud-' + row.evidence.capabilityId + '.json', 'request',
        Buffer.from(JSON.stringify(document, null, 2) + '\n', 'utf8'));
      return path ? this.receipt(row, basename(path)) : null;
    }

    const target = action === 'catalog' ? 'catalog' : 'isolated-json';
    let bytes: Buffer;
    let path: string | undefined;
    if (action === 'catalog') {
      bytes = externalRelease.packageBytes;
    } else if (creating) {
      if (typeof id !== 'string' || typeof version !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(id) ||
          !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) {
        return fail('Revisa el identificador y usa una versión de tres números, por ejemplo 1.0.0.');
      }
      let source: Buffer | null = null;
      if (action === 'adapter') {
        const file = await dialogs.open('.ps1');
        if (!file) return null;
        const script = await authorize(file, '.ps1', false);
        source = read(script, '.ps1');
      }
      bytes = buildForgePackage(id, version, source);
      parseForgePackage(bytes);
      const out = await save(id + '-' + version + '.json', 'package', bytes);
      if (!out) return null;
      path = out;
    } else {
      const file = await dialogs.open('.json');
      if (!file) return null;
      path = await authorize(file, '.json', false);
      bytes = readSelectedFile(path, project.root, ['.json'], 256 * 1024);
    }
    check();
    const definition = parseForgePackage(bytes);
    const spec = {
      packageId: definition.id, version: definition.version, packageSha256: sha256Buffer(bytes), sources: definition.sources,
    };
    const evidence = localAdapter(target, spec) ? localPackageEvidence(target, spec) : isolatedPackageEvidence(target, spec);
    const row: Review = { projectId: project.id, identity: initial, receiptId: randomUUID(), target,
      path, evidence, sources: definition.sources };
    const result = this.receipt(row, creating && path ? basename(path) : undefined);
    this.receipts.set(target, row);
    return result;
  }
}
