import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { QaSessionError } from '../../packages/contracts/src/qa-session.ts';
import { QaSessionService } from '../../packages/core/src/qa-session-service.ts';

const SYNTH_TOKEN = ['Qa', 'Synth', 'Tok', '9911'].join('_');

function makeSandbox(t: test.TestContext): { dataRoot: string; projectRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'arconte-qa-session-e52-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  writeFileSync(
    join(projectRoot, 'repro-fail.mjs'),
    `console.error("BOOM api_key=${SYNTH_TOKEN}"); process.exit(2);\n`,
    'utf8',
  );
  writeFileSync(
    join(projectRoot, 'repro-pass.mjs'),
    'console.log("VERIFICADO"); process.exit(0);\n',
    'utf8',
  );
  return { dataRoot, projectRoot };
}

test('E5-2: exige separación entre especialista y revisor y reproduce fallos reales con shell: false y redacción', async t => {
  const { dataRoot, projectRoot } = makeSandbox(t);
  const service = new QaSessionService(dataRoot, { now: () => new Date('2026-12-09T12:10:00.000Z') });

  assert.throws(
    () =>
      service.createSession({
        projectRoot,
        targetRevision: 'rev-fix-2',
        title: 'Sesión sin separación',
        participants: [
          { actorId: 'agente-1', role: 'specialist', specialty: 'runtime' },
          { actorId: 'agente-1', role: 'reviewer', specialty: 'qa' },
        ],
      }),
    (err: unknown) => err instanceof QaSessionError && err.code === 'role-violation',
  );

  const session = service.createSession({
    projectRoot,
    targetRevision: 'rev-fix-2',
    title: 'Reproducción de fallo real',
    participants: [
      { actorId: 'esp-codex', role: 'specialist', specialty: 'core-node' },
      { actorId: 'rev-antigravity', role: 'reviewer', specialty: 'independiente' },
    ],
  });

  // Reproducción real mediante ejecutable Node sin shell, con secreto sintético que debe redactarse.
  const repro = await service.runReproduction({
    sessionId: session.sessionId,
    reproCaseId: 'BUG-42',
    actorId: 'esp-codex',
    revision: 'rev-bug-1',
    command: process.execPath,
    args: ['repro-fail.mjs'],
    expectedErrorPattern: 'BOOM',
  });

  assert.equal(repro.outcome, 'reproduced');
  assert.equal(repro.determinism, 'consistent-failure');
  assert.equal(repro.exitCode, 2);
  assert.match(repro.outputExcerpt, /BOOM/);
  assert.equal(repro.outputExcerpt.includes(SYNTH_TOKEN), false);
  assert.match(repro.evidenceSha256, /^[a-f0-9]{64}$/);

  const diag = service.submitDiagnosis({
    sessionId: session.sessionId,
    reproCaseId: 'BUG-42',
    authorId: 'esp-codex',
    attemptIds: [repro.attemptId],
    rootCause: 'Falta validar entrada antes de operar',
    proposedFix: 'Agregar guarda en revisión rev-fix-2',
  });
  assert.equal(diag.authorId, 'esp-codex');

  // Rechaza comando con metacaracteres de shell.
  await assert.rejects(
    service.runReproduction({
      sessionId: session.sessionId,
      reproCaseId: 'BUG-42',
      actorId: 'esp-codex',
      revision: 'rev-fix-2',
      command: process.execPath,
      args: ['repro-pass.mjs && calc'],
    }),
    (err: unknown) => err instanceof QaSessionError && err.code === 'unsafe-command',
  );

  // El revisor no puede aprobar antes de verificar limpio sobre targetRevision.
  assert.throws(
    () =>
      service.submitReviewerSignOff({
        sessionId: session.sessionId,
        reviewerId: 'rev-antigravity',
        verdict: 'approved',
        verifiedRevision: 'rev-fix-2',
        notes: 'Prematuro',
      }),
    (err: unknown) => err instanceof QaSessionError && err.code === 'gate-blocked',
  );

  // Verificación limpia en targetRevision convierte el caso en intermitente/corregido según historial y habilita firma en rev-fix-2.
  const verifyClean = await service.runReproduction({
    sessionId: session.sessionId,
    reproCaseId: 'BUG-42',
    actorId: 'rev-antigravity',
    revision: 'rev-fix-2',
    command: process.execPath,
    args: ['repro-pass.mjs'],
  });
  assert.equal(verifyClean.outcome, 'not-reproduced');
  assert.equal(verifyClean.determinism, 'flaky');

  const signed = service.submitReviewerSignOff({
    sessionId: session.sessionId,
    reviewerId: 'rev-antigravity',
    verdict: 'approved',
    verifiedRevision: 'rev-fix-2',
    notes: 'Fallo reproducido en rev-bug-1 y verificado limpio en rev-fix-2.',
  });
  assert.equal(signed.signOff?.verdict, 'approved');
  assert.equal(service.getSession(session.sessionId).signOff?.verifiedRevision, 'rev-fix-2');
});
