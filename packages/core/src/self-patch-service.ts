import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  SelfPatchError,
  type ApplySelfPatchInput,
  type ApproveSelfPatchInput,
  type ProposeSelfPatchInput,
  type RollbackSelfPatchInput,
  type SelfPatchApplyResult,
  type SelfPatchFileChange,
  type SelfPatchFileRecord,
  type SelfPatchProposal,
  type SelfPatchRollbackResult,
  type SelfPatchVerificationResult,
} from '../../contracts/src/self-patch.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
  isLocalAbsolutePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';
import { assertSafeProjectRelativePath, normalizeLookupKey } from './visual-studio-paths.ts';

const MAX_STORE_BYTES = 2 * 1024 * 1024;
const MAX_PATCH_FILE_BYTES = 1024 * 1024;
const MAX_CHANGES_PER_PROPOSAL = 32;
const DIFF_PREVIEW_LINES = 60;

interface SelfPatchStoreState {
  schemaVersion: 1;
  proposals: SelfPatchProposal[];
}

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

function normalizeRelative(rel: string): string {
  const trimmed = rel.trim().replaceAll('\\', '/');
  if (!trimmed || isAbsolute(rel) || trimmed.startsWith('/')) {
    throw new SelfPatchError('unsafe-path', `Ruta de cambio inválida: "${rel}".`);
  }
  return trimmed;
}

function buildUnifiedDiff(relPath: string, beforeText: string | null, afterText: string | null): string {
  const beforeLines = beforeText === null ? [] : beforeText.split(/\r?\n/);
  const afterLines = afterText === null ? [] : afterText.split(/\r?\n/);
  const header = [`--- ${beforeText === null ? '/dev/null' : `a/${relPath}`}`, `+++ ${afterText === null ? '/dev/null' : `b/${relPath}`}`];
  const body = [
    ...beforeLines.slice(0, DIFF_PREVIEW_LINES).map(line => `-${line}`),
    ...afterLines.slice(0, DIFF_PREVIEW_LINES).map(line => `+${line}`),
  ];
  return [...header, ...body].join('\n');
}

export class SelfPatchService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  readonly backupsDir: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new SelfPatchError('invalid-input', 'SelfPatchService requiere una ruta dataRoot absoluta y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'self-patch');
    this.statePath = join(this.baseDir, 'self-patch-v1.json');
    this.backupsDir = join(this.baseDir, 'backups');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): SelfPatchStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, proposals: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as SelfPatchStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.proposals)) {
      throw new SelfPatchError('invalid-state', 'Almacén de autoparches corrupto.');
    }
    return parsed;
  }

  private saveState(state: SelfPatchStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  private validateTargetPath(projectRoot: string, rawRel: string, createOnly = false): { relPath: string; absPath: string } {
    const relPath = normalizeRelative(rawRel);
    const absPath = resolve(projectRoot, relPath);
    try {
      assertSafeProjectRelativePath(projectRoot, relPath, absPath, { createOnly });
    } catch (error) {
      throw new SelfPatchError('unsafe-path', error instanceof Error ? error.message : 'Ruta de cambio rechazada.');
    }
    return { relPath, absPath };
  }

  private assertRoot(projectRoot: string): string {
    if (!isLocalAbsolutePath(projectRoot)) {
      throw new SelfPatchError('unsafe-path', 'projectRoot debe ser una ruta absoluta y local.');
    }
    const resolved = resolve(projectRoot);
    try {
      assertCanonicalProjectPath(resolved, resolved);
    } catch (error) {
      throw new SelfPatchError('unsafe-path', error instanceof Error ? error.message : 'projectRoot inválido.');
    }
    return resolved;
  }

  getProposal(proposalId: string): SelfPatchProposal {
    const found = this.loadState().proposals.find(p => p.proposalId === proposalId);
    if (!found) throw new SelfPatchError('not-found', `Propuesta no encontrada: ${proposalId}`);
    return structuredClone(found);
  }

  listProposals(): SelfPatchProposal[] {
    return structuredClone(this.loadState().proposals);
  }

  proposePatch(input: ProposeSelfPatchInput): SelfPatchProposal {
    const projectRoot = this.assertRoot(input.projectRoot);
    const title = input.title?.trim();
    const rationale = input.rationale?.trim();
    if (!title || !rationale) {
      throw new SelfPatchError('invalid-input', 'title y rationale son obligatorios.');
    }
    if (!Array.isArray(input.changes) || input.changes.length === 0 || input.changes.length > MAX_CHANGES_PER_PROPOSAL) {
      throw new SelfPatchError('invalid-input', `changes debe incluir entre 1 y ${MAX_CHANGES_PER_PROPOSAL} archivos.`);
    }

    const seen = new Set<string>();
    const records: SelfPatchFileRecord[] = [];
    const stagedContents = new Map<string, string>();

    for (const change of input.changes) {
      this.collectProposedChange(projectRoot, change, seen, records, stagedContents);
    }

    const now = this.now().toISOString();
    const proposalSha256 = sha256Hex(
      JSON.stringify({ projectRoot, title, rationale, changes: records.map(r => ({ ...r })) }),
    );
    const proposal: SelfPatchProposal = {
      proposalId: randomUUID(),
      projectRoot,
      title,
      rationale,
      status: 'proposed',
      changes: records,
      proposalSha256,
      approvedBy: null,
      approvedAt: null,
      appliedAt: null,
      verification: null,
      rollback: null,
      createdAt: now,
      updatedAt: now,
    };

    const backupDir = join(this.backupsDir, proposal.proposalId);
    ensurePlainDirectory(backupDir);
    for (const [relKey, text] of stagedContents.entries()) {
      writeBytesAtomic(join(backupDir, `staged-${sha256Hex(relKey)}.txt`), text);
    }

    const state = this.loadState();
    state.proposals.push(proposal);
    this.saveState(state);
    return structuredClone(proposal);
  }

  private collectProposedChange(
    projectRoot: string,
    change: SelfPatchFileChange,
    seen: Set<string>,
    records: SelfPatchFileRecord[],
    stagedContents: Map<string, string>,
  ): void {
    const { relPath, absPath } = this.validateTargetPath(projectRoot, change.relativePath, change.action === 'create');
    const lookupKey = normalizeLookupKey(relPath);
    if (seen.has(lookupKey)) {
      throw new SelfPatchError('invalid-input', `Archivo duplicado en la propuesta: ${relPath}`);
    }
    seen.add(lookupKey);

    let beforeText: string | null = null;
    let beforeSha256: string | null = null;
    const exists = existsSync(absPath);

    if (change.action === 'create') {
      if (exists) throw new SelfPatchError('invalid-state', `El archivo ya existe: ${relPath}`);
    } else {
      if (!exists) throw new SelfPatchError('not-found', `El archivo no existe: ${relPath}`);
      const read = hashAndReadBoundedFileByFd(absPath, MAX_PATCH_FILE_BYTES);
      beforeText = read.content.toString('utf8');
      beforeSha256 = read.sha256;
    }

    let afterText: string | null = null;
    let afterSha256: string | null = null;
    if (change.action !== 'delete') {
      if (typeof change.content !== 'string') {
        throw new SelfPatchError('invalid-input', `content es obligatorio para ${change.action} en ${relPath}.`);
      }
      if (Buffer.byteLength(change.content, 'utf8') > MAX_PATCH_FILE_BYTES) {
        throw new SelfPatchError('invalid-input', `Contenido excede el máximo de ${MAX_PATCH_FILE_BYTES} bytes.`);
      }
      afterText = change.content;
      afterSha256 = sha256Hex(afterText);
      stagedContents.set(relPath, afterText);
    }

    records.push({
      relativePath: relPath,
      action: change.action,
      beforeSha256,
      afterSha256,
      backupRelativePath: beforeSha256 ? `bak-${sha256Hex(relPath)}` : null,
      diffPreview: buildUnifiedDiff(relPath, beforeText, afterText),
    });
  }

  approvePatch(input: ApproveSelfPatchInput): SelfPatchProposal {
    if (input.explicitUserApproval !== true || !input.approvedBy?.trim()) {
      throw new SelfPatchError('invalid-state', 'Se requiere aprobación explícita del usuario y actor identificado.');
    }
    const state = this.loadState();
    const proposal = state.proposals.find(p => p.proposalId === input.proposalId);
    if (!proposal) throw new SelfPatchError('not-found', `Propuesta no encontrada: ${input.proposalId}`);
    if (proposal.status !== 'proposed') {
      throw new SelfPatchError('invalid-state', `La propuesta en estado "${proposal.status}" no puede aprobarse.`);
    }
    if (proposal.proposalSha256 !== input.expectedProposalSha256) {
      throw new SelfPatchError('hash-mismatch', 'La huella de la propuesta no coincide con la aprobada.');
    }
    const now = this.now().toISOString();
    proposal.status = 'approved';
    proposal.approvedBy = input.approvedBy.trim();
    proposal.approvedAt = now;
    proposal.updatedAt = now;
    this.saveState(state);
    return structuredClone(proposal);
  }

  async applyPatch(input: ApplySelfPatchInput): Promise<SelfPatchApplyResult> {
    const state = this.loadState();
    const proposal = state.proposals.find(p => p.proposalId === input.proposalId);
    if (!proposal) throw new SelfPatchError('not-found', `Propuesta no encontrada: ${input.proposalId}`);
    if (proposal.status !== 'approved') {
      throw new SelfPatchError('invalid-state', `Solo se aplican propuestas aprobadas (estado actual: ${proposal.status}).`);
    }
    if (proposal.proposalSha256 !== input.expectedProposalSha256) {
      throw new SelfPatchError('hash-mismatch', 'La huella esperada de la propuesta no coincide.');
    }

    const projectRoot = this.assertRoot(proposal.projectRoot);
    const backupDir = join(this.backupsDir, proposal.proposalId);
    ensurePlainDirectory(backupDir);

    // 1. Verificar antes de tocar disco que ningún archivo cambió desde la propuesta.
    for (const item of proposal.changes) {
      const { absPath } = this.validateTargetPath(projectRoot, item.relativePath, item.action === 'create');
      if (item.action === 'create') {
        if (existsSync(absPath)) {
          throw new SelfPatchError('drift-detected', `Deriva: ya existe ${item.relativePath}.`);
        }
      } else {
        if (!existsSync(absPath)) {
          throw new SelfPatchError('drift-detected', `Deriva: falta ${item.relativePath}.`);
        }
        const current = hashBoundedFileByFd(absPath, MAX_PATCH_FILE_BYTES);
        if (current.sha256 !== item.beforeSha256) {
          throw new SelfPatchError('drift-detected', `Deriva de huella en ${item.relativePath}; no se aplicó el parche.`);
        }
      }
    }

    // 2. Respaldar archivos originales antes de escribir.
    for (const item of proposal.changes) {
      if (item.backupRelativePath) {
        const { absPath } = this.validateTargetPath(projectRoot, item.relativePath);
        const bytes = readBoundedFileByFd(absPath, MAX_PATCH_FILE_BYTES);
        writeBytesAtomic(join(backupDir, item.backupRelativePath), bytes);
      }
    }

    // 3. Aplicar cada cambio atómicamente.
    for (const item of proposal.changes) {
      const { absPath } = this.validateTargetPath(projectRoot, item.relativePath);
      if (item.action === 'delete') {
        unlinkSync(absPath);
      } else {
        const stagedPath = join(backupDir, `staged-${sha256Hex(item.relativePath)}.txt`);
        const content = readBoundedFileByFd(stagedPath, MAX_PATCH_FILE_BYTES);
        if (sha256Hex(content) !== item.afterSha256) {
          throw new SelfPatchError('hash-mismatch', `El contenido preparado para ${item.relativePath} fue alterado.`);
        }
        mkdirSync(dirname(absPath), { recursive: true });
        writeBytesAtomic(absPath, content);
      }
    }

    let verification: SelfPatchVerificationResult;
    try {
      verification = await input.verify(structuredClone(proposal));
    } catch (error) {
      verification = {
        ok: false,
        detail: error instanceof Error ? error.message : 'Excepción durante verificación post-parche.',
      };
    }

    if (verification.ok && this.verifyFilesMatchExpected(projectRoot, proposal.changes, 'after')) {
      const now = this.now().toISOString();
      proposal.status = 'applied';
      proposal.appliedAt = now;
      proposal.verification = verification;
      proposal.updatedAt = now;
      this.saveState(state);
      return { proposal: structuredClone(proposal), applied: true, rolledBack: false };
    }

    const restoredMatch = this.restoreBackupsFromRecord(projectRoot, proposal, backupDir);
    const now = this.now().toISOString();
    proposal.status = 'rolled-back';
    proposal.verification = verification;
    proposal.rollback = {
      triggeredBy: 'automatic-verification-failure',
      reason: verification.detail || 'Verificación fallida o huella posterior inconsistente.',
      restoredAllMatchingBeforeSha256: restoredMatch,
      restoredAt: now,
    };
    proposal.updatedAt = now;
    this.saveState(state);
    return { proposal: structuredClone(proposal), applied: false, rolledBack: true };
  }

  rollbackPatch(input: RollbackSelfPatchInput): SelfPatchRollbackResult {
    if (!input.reason?.trim()) {
      throw new SelfPatchError('invalid-input', 'Se requiere motivo de reversión.');
    }
    const state = this.loadState();
    const proposal = state.proposals.find(p => p.proposalId === input.proposalId);
    if (!proposal) throw new SelfPatchError('not-found', `Propuesta no encontrada: ${input.proposalId}`);
    if (proposal.status !== 'applied') {
      throw new SelfPatchError('invalid-state', `Solo se pueden revertir propuestas aplicadas (estado: ${proposal.status}).`);
    }
    if (proposal.proposalSha256 !== input.expectedProposalSha256) {
      throw new SelfPatchError('hash-mismatch', 'La huella de la propuesta no coincide.');
    }
    const projectRoot = this.assertRoot(proposal.projectRoot);
    if (!this.verifyFilesMatchExpected(projectRoot, proposal.changes, 'after')) {
      throw new SelfPatchError('drift-detected', 'Los archivos actuales ya no coinciden con la huella aplicada; reversión bloqueada.');
    }
    const backupDir = join(this.backupsDir, proposal.proposalId);
    const restoredMatch = this.restoreBackupsFromRecord(projectRoot, proposal, backupDir);
    if (!restoredMatch) {
      throw new SelfPatchError('hash-mismatch', 'No se pudo comprobar la huella original tras restaurar.');
    }
    const now = this.now().toISOString();
    proposal.status = 'rolled-back';
    proposal.rollback = {
      triggeredBy: 'manual',
      reason: input.reason.trim(),
      restoredAllMatchingBeforeSha256: restoredMatch,
      restoredAt: now,
    };
    proposal.updatedAt = now;
    this.saveState(state);
    return { proposal: structuredClone(proposal), restoredFiles: proposal.changes.length };
  }

  private verifyFilesMatchExpected(
    projectRoot: string,
    changes: SelfPatchFileRecord[],
    target: 'before' | 'after',
  ): boolean {
    for (const item of changes) {
      const expected = target === 'before' ? item.beforeSha256 : item.afterSha256;
      const { absPath } = this.validateTargetPath(projectRoot, item.relativePath, expected === null);
      if (expected === null) {
        if (existsSync(absPath)) return false;
      } else {
        if (!existsSync(absPath)) return false;
        const stat = lstatSync(absPath, { throwIfNoEntry: false });
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) return false;
        if (hashBoundedFileByFd(absPath, MAX_PATCH_FILE_BYTES).sha256 !== expected) return false;
      }
    }
    return true;
  }

  private restoreBackupsFromRecord(projectRoot: string, proposal: SelfPatchProposal, backupDir: string): boolean {
    for (const item of proposal.changes) {
      const { absPath } = this.validateTargetPath(projectRoot, item.relativePath, item.action === 'create');
      if (item.beforeSha256 === null) {
        if (existsSync(absPath)) unlinkSync(absPath);
      } else if (item.backupRelativePath) {
        const bakBytes = readBoundedFileByFd(join(backupDir, item.backupRelativePath), MAX_PATCH_FILE_BYTES);
        mkdirSync(dirname(absPath), { recursive: true });
        writeBytesAtomic(absPath, bakBytes);
      }
    }
    return this.verifyFilesMatchExpected(projectRoot, proposal.changes, 'before');
  }
}
