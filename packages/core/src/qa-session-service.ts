import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  QaSessionError,
  type CreateQaSessionInput,
  type QaDeterminismStatus,
  type QaReproductionAttempt,
  type QaReproductionCommandResult,
  type QaReproductionExecutor,
  type QaReproductionOutcome,
  type QaSessionRecord,
  type QaSpecialistDiagnosis,
  type RunQaReproductionInput,
  type SubmitQaDiagnosisInput,
  type SubmitQaReviewerSignOffInput,
} from '../../contracts/src/qa-session.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  buildCleanChildEnv,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isPathWithinRoot,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const execFileAsync = promisify(execFile);
const MAX_STORE_BYTES = 2 * 1024 * 1024;
const MAX_EXCERPT_CHARS = 8192;
const SHELL_META_PATTERN = /[|&;<>`$\r\n]/;

interface QaSessionStoreState {
  schemaVersion: 1;
  sessions: QaSessionRecord[];
}

const SAFE_CHILD_ENV_KEYS = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec', 'TEMP', 'TMP'];

function defaultExecutor(input: { command: string; args: string[]; cwd: string }): Promise<QaReproductionCommandResult> {
  const started = Date.now();
  return execFileAsync(input.command, input.args, {
    cwd: input.cwd,
    env: buildCleanChildEnv({ allowedKeys: SAFE_CHILD_ENV_KEYS, baseEnv: process.env }),
    shell: false,
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 512 * 1024,
  })
    .then(res => ({
      exitCode: 0,
      stdout: String(res.stdout ?? ''),
      stderr: String(res.stderr ?? ''),
      durationMs: Date.now() - started,
    }))
    .catch((err: NodeJS.ErrnoException & { code?: number | string; stdout?: string; stderr?: string }) => ({
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? err.message ?? ''),
      durationMs: Date.now() - started,
    }));
}

function computeDeterminism(attempts: readonly QaReproductionAttempt[]): QaDeterminismStatus {
  if (attempts.length === 0) return 'unverified';
  const hasReproduced = attempts.some(a => a.outcome === 'reproduced');
  const hasClean = attempts.some(a => a.outcome === 'not-reproduced');
  if (hasReproduced && hasClean) return 'flaky';
  if (hasReproduced) return 'consistent-failure';
  if (hasClean) return 'clean';
  return 'unverified';
}

export class QaSessionService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly executor: QaReproductionExecutor;
  private readonly now: () => Date;

  constructor(
    dataRoot: string,
    options: { executor?: QaReproductionExecutor; now?: () => Date } = {},
  ) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new QaSessionError('invalid-input', 'QaSessionService requiere una ruta dataRoot absoluta y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'qa-sessions');
    this.statePath = join(this.baseDir, 'qa-sessions-v1.json');
    this.executor = options.executor ?? defaultExecutor;
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): QaSessionStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, sessions: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as QaSessionStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.sessions)) {
      throw new QaSessionError('invalid-input', 'Almacén de sesiones QA corrupto.');
    }
    return parsed;
  }

  private saveState(state: QaSessionStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  getSession(sessionId: string): QaSessionRecord {
    const found = this.loadState().sessions.find(s => s.sessionId === sessionId);
    if (!found) throw new QaSessionError('not-found', `Sesión QA no encontrada: ${sessionId}`);
    return structuredClone(found);
  }

  createSession(input: CreateQaSessionInput): QaSessionRecord {
    if (!isLocalAbsolutePath(input.projectRoot)) {
      throw new QaSessionError('invalid-input', 'projectRoot debe ser absoluto y local.');
    }
    const projectRoot = resolve(input.projectRoot);
    assertCanonicalProjectPath(projectRoot, projectRoot);
    const targetRevision = input.targetRevision?.trim();
    const title = input.title?.trim();
    if (!targetRevision || !title) {
      throw new QaSessionError('invalid-input', 'targetRevision y title son obligatorios.');
    }
    if (!Array.isArray(input.participants) || input.participants.length < 2) {
      throw new QaSessionError('role-violation', 'Se requieren al menos un especialista y un revisor.');
    }

    const actorRoles = new Map<string, string>();
    let hasSpecialist = false;
    let hasReviewer = false;
    for (const p of input.participants) {
      const id = p.actorId?.trim();
      if (!id || !p.specialty?.trim()) {
        throw new QaSessionError('invalid-input', 'Cada participante requiere actorId y specialty.');
      }
      if (actorRoles.has(id)) {
        throw new QaSessionError('role-violation', `El participante "${id}" no puede tener múltiples roles en la misma sesión.`);
      }
      actorRoles.set(id, p.role);
      if (p.role === 'specialist') hasSpecialist = true;
      if (p.role === 'reviewer') hasReviewer = true;
    }
    if (!hasSpecialist || !hasReviewer) {
      throw new QaSessionError('role-violation', 'La sesión QA debe contar con especialista y revisor distintos.');
    }

    const now = this.now().toISOString();
    const session: QaSessionRecord = {
      sessionId: randomUUID(),
      projectRoot,
      targetRevision,
      title,
      participants: input.participants.map(p => ({
        actorId: p.actorId.trim(),
        role: p.role,
        specialty: p.specialty.trim(),
      })),
      attempts: [],
      diagnoses: [],
      signOff: null,
      createdAt: now,
      updatedAt: now,
    };

    const state = this.loadState();
    state.sessions.push(session);
    this.saveState(state);
    return structuredClone(session);
  }

  async runReproduction(input: RunQaReproductionInput): Promise<QaReproductionAttempt> {
    const state = this.loadState();
    const session = state.sessions.find(s => s.sessionId === input.sessionId);
    if (!session) throw new QaSessionError('not-found', `Sesión QA no encontrada: ${input.sessionId}`);
    if (!session.participants.some(p => p.actorId === input.actorId.trim())) {
      throw new QaSessionError('role-violation', `El actor "${input.actorId}" no pertenece a la sesión QA.`);
    }

    const command = input.command?.trim();
    if (!command || SHELL_META_PATTERN.test(command)) {
      throw new QaSessionError('unsafe-command', 'Comando de reproducción inválido.');
    }
    if (!Array.isArray(input.args) || input.args.some(arg => typeof arg !== 'string' || SHELL_META_PATTERN.test(arg))) {
      throw new QaSessionError('unsafe-command', 'Los argumentos del comando no admiten metacaracteres de shell.');
    }
    const cwd = input.cwd ? resolve(session.projectRoot, input.cwd) : session.projectRoot;
    if (!isPathWithinRoot(session.projectRoot, cwd, { allowRoot: true })) {
      throw new QaSessionError('unsafe-command', 'El directorio de reproducción escapa de projectRoot.');
    }
    assertCanonicalProjectPath(session.projectRoot, cwd);

    const execOutcome = await this.executor({ command, args: [...input.args], cwd });
    const rawOutput = [execOutcome.stdout, execOutcome.stderr].filter(Boolean).join('\n').slice(0, MAX_EXCERPT_CHARS);
    const outputExcerpt = redactSensitiveText(rawOutput);
    const expectFailure = input.expectFailure !== false;

    let outcome: QaReproductionOutcome;
    if (expectFailure) {
      const failed = execOutcome.exitCode !== 0;
      const patternMatched = input.expectedErrorPattern
        ? new RegExp(input.expectedErrorPattern).test(rawOutput)
        : true;
      outcome = failed && patternMatched ? 'reproduced' : execOutcome.exitCode === 0 ? 'not-reproduced' : 'inconclusive';
    } else {
      outcome = execOutcome.exitCode === 0 ? 'not-reproduced' : 'reproduced';
    }

    const attempt: QaReproductionAttempt = {
      attemptId: randomUUID(),
      reproCaseId: input.reproCaseId.trim(),
      actorId: input.actorId.trim(),
      revision: input.revision.trim(),
      command,
      args: [...input.args],
      cwd,
      exitCode: execOutcome.exitCode,
      durationMs: execOutcome.durationMs ?? 0,
      outcome,
      determinism: 'unverified',
      outputExcerpt,
      evidenceSha256: createHash('sha256')
        .update(JSON.stringify({ reproCaseId: input.reproCaseId, revision: input.revision, exitCode: execOutcome.exitCode, outputExcerpt }))
        .digest('hex'),
      executedAt: this.now().toISOString(),
    };

    session.attempts.push(attempt);
    const caseAttempts = session.attempts.filter(a => a.reproCaseId === attempt.reproCaseId);
    const determinism = computeDeterminism(caseAttempts);
    for (const item of caseAttempts) item.determinism = determinism;
    session.updatedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(attempt);
  }

  submitDiagnosis(input: SubmitQaDiagnosisInput): QaSpecialistDiagnosis {
    const state = this.loadState();
    const session = state.sessions.find(s => s.sessionId === input.sessionId);
    if (!session) throw new QaSessionError('not-found', `Sesión QA no encontrada: ${input.sessionId}`);
    const specialist = session.participants.find(p => p.actorId === input.authorId.trim() && p.role === 'specialist');
    if (!specialist) {
      throw new QaSessionError('role-violation', 'Solo un especialista registrado en la sesión puede emitir diagnóstico.');
    }
    if (!input.rootCause?.trim() || !input.proposedFix?.trim() || !Array.isArray(input.attemptIds) || input.attemptIds.length === 0) {
      throw new QaSessionError('invalid-input', 'El diagnóstico requiere causa raíz, corrección propuesta e intentos enlazados.');
    }
    const validIds = new Set(session.attempts.map(a => a.attemptId));
    if (input.attemptIds.some(id => !validIds.has(id))) {
      throw new QaSessionError('not-found', 'Algún intento enlazado no existe en la sesión.');
    }

    const diagnosis: QaSpecialistDiagnosis = {
      diagnosisId: randomUUID(),
      reproCaseId: input.reproCaseId.trim(),
      authorId: specialist.actorId,
      attemptIds: [...input.attemptIds],
      rootCause: redactSensitiveText(input.rootCause.trim()),
      proposedFix: redactSensitiveText(input.proposedFix.trim()),
      createdAt: this.now().toISOString(),
    };
    session.diagnoses.push(diagnosis);
    session.updatedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(diagnosis);
  }

  submitReviewerSignOff(input: SubmitQaReviewerSignOffInput): QaSessionRecord {
    const state = this.loadState();
    const session = state.sessions.find(s => s.sessionId === input.sessionId);
    if (!session) throw new QaSessionError('not-found', `Sesión QA no encontrada: ${input.sessionId}`);
    const reviewer = session.participants.find(p => p.actorId === input.reviewerId.trim() && p.role === 'reviewer');
    if (!reviewer) {
      throw new QaSessionError('role-violation', 'Solo un revisor independiente registrado puede dictaminar.');
    }
    if (session.diagnoses.some(d => d.authorId === reviewer.actorId)) {
      throw new QaSessionError('role-violation', 'El autor de un diagnóstico no puede aprobar la misma sesión.');
    }
    const verifiedRevision = input.verifiedRevision?.trim();
    if (!verifiedRevision) throw new QaSessionError('invalid-input', 'verifiedRevision es obligatorio.');

    if (input.verdict === 'approved') {
      if (verifiedRevision !== session.targetRevision) {
        throw new QaSessionError('gate-blocked', 'No se puede aprobar una revisión distinta a targetRevision.');
      }
      if (session.attempts.length === 0) {
        throw new QaSessionError('gate-blocked', 'No se puede aprobar sin intentos de reproducción/verificación.');
      }
      const cases = new Set(session.attempts.map(a => a.reproCaseId));
      for (const caseId of cases) {
        const attemptsForCase = session.attempts.filter(a => a.reproCaseId === caseId);
        const latestAtTarget = [...attemptsForCase].reverse().find(a => a.revision === session.targetRevision);
        if (!latestAtTarget || latestAtTarget.outcome !== 'not-reproduced') {
          throw new QaSessionError('gate-blocked', `El caso "${caseId}" sigue sin verificación limpia en la revisión objetivo.`);
        }
      }
    }

    session.signOff = {
      reviewerId: reviewer.actorId,
      verdict: input.verdict,
      verifiedRevision,
      notes: redactSensitiveText(input.notes?.trim() || ''),
      decidedAt: this.now().toISOString(),
    };
    session.updatedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(session);
  }
}
