import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { QaEvaluationError } from '../../packages/contracts/src/qa-evaluation.ts';
import { QaEvaluationService } from '../../packages/core/src/qa-evaluation-service.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

function sha(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

test('E5-5 evaluación IA: conjuntos versionados dev/eval, rúbricas explícitas, detección de contaminación y cambios de evaluador/rúbrica', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e55-eval-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    let tick = 0;
    const service = new QaEvaluationService(dataRoot, {
      now: () => new Date(Date.UTC(2026, 11, 2, 13, 40, tick++)),
    });

    const rubricV1 = await service.registerRubric({
      id: 'rubric-core',
      version: '1.0.0',
      criteria: [
        { id: 'accuracy', description: 'Exactitud factual', weight: 0.7, mandatory: true, passThreshold: 0.8 },
        { id: 'style', description: 'Concisión', weight: 0.3, mandatory: false, passThreshold: 0.5 },
      ],
    });
    assert.match(rubricV1.rubricSha256, /^[a-f0-9]{64}$/);

    const rubricV2 = await service.registerRubric({
      id: 'rubric-core',
      version: '2.0.0',
      criteria: [
        { id: 'accuracy', description: 'Exactitud factual estricta', weight: 0.8, mandatory: true, passThreshold: 0.85 },
        { id: 'style', description: 'Concisión', weight: 0.2, mandatory: false, passThreshold: 0.5 },
      ],
    });

    assert.notEqual(rubricV2.rubricSha256, rubricV1.rubricSha256);

    // Versiones duplicadas rechazadas
    await assert.rejects(
      () => service.registerRubric({ id: 'rubric-core', version: '1.0.0', criteria: rubricV1.criteria }),
      err => err instanceof QaEvaluationError && err.code === 'duplicate-version',
    );

    const devReg = await service.registerDataset({
      id: 'suite-prompts',
      version: '1.0.0',
      split: 'dev',
      cases: [
        { id: 'case-1', inputHash: sha('prompt-alpha'), label: 'Alpha', tags: ['core'] },
        { id: 'case-2', inputHash: sha('prompt-beta'), label: 'Beta', tags: ['core'] },
      ],
    });
    assert.equal(devReg.contaminationEvents.length, 0);

    // Eval limpio sin solapamiento
    const cleanEval = await service.registerDataset({
      id: 'suite-eval-clean',
      version: '1.0.0',
      split: 'eval',
      cases: [
        { id: 'eval-1', inputHash: sha('prompt-gamma'), label: 'Gamma', tags: ['eval'] },
      ],
    });
    assert.equal(cleanEval.contaminationEvents.length, 0);

    // Eval contaminado por ID duplicado con dev y por inputHash compartido
    const dirtyEval = await service.registerDataset({
      id: 'suite-eval-dirty',
      version: '1.0.0',
      split: 'eval',
      cases: [
        { id: 'case-1', inputHash: sha('prompt-unique'), label: 'Overlap ID', tags: ['eval'] },
        { id: 'eval-2', inputHash: sha('prompt-beta'), label: 'Overlap Hash', tags: ['eval'] },
      ],
    });
    assert.equal(dirtyEval.contaminationEvents.some(e => e.kind === 'cross-split-id-overlap'), true);
    assert.equal(dirtyEval.contaminationEvents.some(e => e.kind === 'cross-split-input-overlap'), true);

    // Corrida válida sobre eval limpio
    const cleanRun = await service.recordEvalRun({
      datasetId: 'suite-eval-clean',
      datasetVersion: '1.0.0',
      rubricId: 'rubric-core',
      rubricVersion: '1.0.0',
      evaluatorId: 'judge-v1',
      evaluatorVersion: '1.0',
      modelId: 'gpt-6.2',
      caseResults: [{ caseId: 'eval-1', criterionScores: { accuracy: 0.9, style: 0.8 } }],
    });
    assert.equal(cleanRun.passed, true);
    assert.equal(cleanRun.contaminated, false);

    // Falla criterio obligatorio aunque score ponderado sea alto -> passed = false
    const failedMandatory = await service.recordEvalRun({
      datasetId: 'suite-eval-clean',
      datasetVersion: '1.0.0',
      rubricId: 'rubric-core',
      rubricVersion: '1.0.0',
      evaluatorId: 'judge-v1',
      evaluatorVersion: '1.0',
      modelId: 'gpt-6.2',
      caseResults: [{ caseId: 'eval-1', criterionScores: { accuracy: 0.7, style: 1.0 } }],
    });
    assert.equal(failedMandatory.passed, false);
    assert.equal(failedMandatory.contaminated, false);

    // Cambio de evaluador y rúbrica respecto a corridas previas de la misma versión -> contaminación registrada
    const changedEvalAndRubric = await service.recordEvalRun({
      datasetId: 'suite-eval-clean',
      datasetVersion: '1.0.0',
      rubricId: 'rubric-core',
      rubricVersion: '2.0.0',
      evaluatorId: 'judge-v2',
      evaluatorVersion: '2.0',
      modelId: 'gpt-6.2',
      caseResults: [{ caseId: 'eval-1', criterionScores: { accuracy: 0.95, style: 0.8 } }],
    });
    assert.equal(changedEvalAndRubric.contaminated, true);
    assert.equal(changedEvalAndRubric.contaminationEvents.some(e => e.kind === 'evaluator-changed'), true);
    assert.equal(changedEvalAndRubric.contaminationEvents.some(e => e.kind === 'rubric-changed'), true);

    // Corrida sobre dataset con solapamiento dev/eval hereda contaminated = true
    const dirtyRun = await service.recordEvalRun({
      datasetId: 'suite-eval-dirty',
      datasetVersion: '1.0.0',
      rubricId: 'rubric-core',
      rubricVersion: '1.0.0',
      evaluatorId: 'judge-v1',
      evaluatorVersion: '1.0',
      modelId: 'gpt-6.2',
      caseResults: [
        { caseId: 'case-1', criterionScores: { accuracy: 0.9, style: 0.9 } },
        { caseId: 'eval-2', criterionScores: { accuracy: 0.9, style: 0.9 } },
      ],
    });
    assert.equal(dirtyRun.contaminated, true);

    // Errores not-found / invalid-input en recordEvalRun y persistencia al recargar nueva instancia
    await assert.rejects(
      () =>
        service.recordEvalRun({
          datasetId: 'inexistente',
          datasetVersion: '1.0.0',
          rubricId: 'rubric-core',
          rubricVersion: '1.0.0',
          evaluatorId: 'judge-v1',
          evaluatorVersion: '1.0',
          modelId: 'gpt-6.2',
          caseResults: [{ caseId: 'eval-1', criterionScores: { accuracy: 0.9, style: 0.8 } }],
        }),
      err => err instanceof QaEvaluationError && err.code === 'not-found',
    );
    await assert.rejects(
      () =>
        service.recordEvalRun({
          datasetId: 'suite-eval-clean',
          datasetVersion: '1.0.0',
          rubricId: 'rubric-core',
          rubricVersion: '1.0.0',
          evaluatorId: 'judge-v1',
          evaluatorVersion: '1.0',
          modelId: 'gpt-6.2',
          caseResults: [{ caseId: 'eval-1', criterionScores: { accuracy: 1.5, style: 0.8 } }],
        }),
      err => err instanceof QaEvaluationError && err.code === 'invalid-input',
    );

    const reopened = new QaEvaluationService(dataRoot);
    const snap = await reopened.getSnapshot();
    assert.equal(snap.rubrics.length, 2);
    assert.equal(snap.datasets.length, 3);
    assert.equal(snap.runs.length, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E5-6 comparador consumo-calidad: compara tareas equivalentes y bloquea regresiones funcionales o conjuntos no equivalentes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e56-compare-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new QaEvaluationService(dataRoot);

    const base = {
      variantId: 'baseline',
      label: 'Flujo original',
      taskKey: 'refactor-module',
      modelId: 'claude-opus-5-5',
      tools: ['read_file', 'edit_file'],
      inputTokens: 12000,
      outputTokens: 2000,
      totalTokens: 14000,
      durationMs: 4200,
      confirmationsCount: 2,
      functionalTestPassed: true,
      functionalPassCount: 10,
      functionalTotalCount: 10,
      evidenceRunId: 'run-base-1',
    };

    // 1. Ahorro real de tokens con paridad funcional y mismas herramientas (orden distinto) -> improved
    const improved = await service.compareVariants({
      baseline: base,
      candidate: {
        ...base,
        variantId: 'opt-1',
        label: 'Cache + lectura acotada',
        tools: ['edit_file', 'read_file', 'read_file'],
        inputTokens: 6000,
        outputTokens: 1000,
        totalTokens: 7000,
        durationMs: 3900,
        confirmationsCount: 1,
        evidenceRunId: 'run-opt-1',
      },
    });
    assert.equal(improved.comparable, true);
    assert.equal(improved.qualityParityMet, true);
    assert.equal(improved.verdict, 'improved');
    assert.equal(improved.tokenDelta, -7000);
    assert.equal(improved.tokenSavingsPct, 50);

    // 2. Ahorra tokens pero falla una prueba funcional -> regressed-quality
    const regressedQuality = await service.compareVariants({
      baseline: base,
      candidate: {
        ...base,
        variantId: 'opt-broken',
        totalTokens: 3000,
        functionalTestPassed: false,
        functionalPassCount: 9,
        evidenceRunId: 'run-broken',
      },
    });
    assert.equal(regressedQuality.comparable, true);
    assert.equal(regressedQuality.qualityParityMet, false);
    assert.equal(regressedQuality.verdict, 'regressed-quality');

    // 3. Misma calidad funcional pero mayor consumo -> regressed-efficiency
    const regressedEfficiency = await service.compareVariants({
      baseline: base,
      candidate: {
        ...base,
        variantId: 'opt-heavy',
        totalTokens: 18000,
        evidenceRunId: 'run-heavy',
      },
    });
    assert.equal(regressedEfficiency.verdict, 'regressed-efficiency');

    // 4. Modelo o herramientas distintos -> not-comparable
    const notComparable = await service.compareVariants({
      baseline: base,
      candidate: {
        ...base,
        variantId: 'other-model',
        modelId: 'gpt-6.2',
        tools: ['read_file', 'edit_file', 'run_command'],
        evidenceRunId: 'run-other',
      },
    });
    assert.equal(notComparable.comparable, false);
    assert.equal(notComparable.verdict, 'not-comparable');
    assert.equal(notComparable.incomparabilityReasons.length, 2);

    // 5. neutral, desempate con tokenDelta === 0, trade-off confirmaciones, taskKey distinto y totalTokens === 0
    const neutral = await service.compareVariants({ baseline: base, candidate: { ...base, variantId: 'same' } });
    assert.equal(neutral.verdict, 'neutral');
    assert.equal(neutral.tokenDelta, 0);

    const fasterSameTokens = await service.compareVariants({
      baseline: base,
      candidate: { ...base, variantId: 'faster', durationMs: 3000, confirmationsCount: 2 },
    });
    assert.equal(fasterSameTokens.verdict, 'improved');

    const moreConfirmationsSameTokens = await service.compareVariants({
      baseline: base,
      candidate: { ...base, variantId: 'more-conf', confirmationsCount: 3 },
    });
    assert.equal(moreConfirmationsSameTokens.verdict, 'regressed-efficiency');

    const fewerTokensMoreConfirmations = await service.compareVariants({
      baseline: base,
      candidate: { ...base, variantId: 'noisy-save', totalTokens: 8000, confirmationsCount: 4 },
    });
    assert.equal(fewerTokensMoreConfirmations.verdict, 'regressed-efficiency');

    const differentTask = await service.compareVariants({
      baseline: base,
      candidate: { ...base, variantId: 'diff-task', taskKey: 'other-task' },
    });
    assert.equal(differentTask.verdict, 'not-comparable');
    assert.equal(differentTask.incomparabilityReasons.includes('taskKey differs'), true);

    const zeroBaseline = await service.compareVariants({
      baseline: { ...base, variantId: 'zero-base', inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      candidate: { ...base, variantId: 'zero-cand', inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    });
    assert.equal(zeroBaseline.tokenSavingsPct, null);
    assert.equal(zeroBaseline.verdict, 'neutral');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E5-5 y E5-6 seguridad y recarga fail-closed: bloquea traversal, hardlinks, junctions y estado alterado', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e55-sec-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const outsideDir = join(root, 'outside');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    assert.throws(
      () => new QaEvaluationService(`${dataRoot}\\..\\escape`),
      err => err instanceof QaEvaluationError && err.code === 'unsafe-path',
    );
    assert.throws(
      () => new QaEvaluationService('\\\\server\\share\\data'),
      err => err instanceof QaEvaluationError && err.code === 'unsafe-path',
    );

    const service = new QaEvaluationService(dataRoot);
    await service.registerRubric({
      id: 'r1',
      version: '1.0.0',
      criteria: [{ id: 'c1', description: 'Obligatorio', weight: 1, mandatory: true, passThreshold: 0.7 }],
    });
    await service.registerDataset({
      id: 'd1',
      version: '1.0.0',
      split: 'dev',
      cases: [{ id: 'case-a', inputHash: sha('a'), label: 'Case A', tags: ['t'] }],
    });

    // Claves prohibidas (__proto__ / constructor) rechazadas en entrada y en evaluation-v1.json
    const badInput = JSON.parse('{"__proto__":{"polluted":true},"id":"r2","version":"1.0.0","criteria":[{"id":"c1","description":"X","weight":1,"mandatory":true,"passThreshold":0.5}]}');
    await assert.rejects(
      () => service.registerRubric(badInput),
      err => err instanceof QaEvaluationError && err.code === 'invalid-input',
    );

    // Hardlink en evaluation-v1.json -> unsafe-path
    const alias = join(outsideDir, 'eval-alias.json');
    linkSync(service.statePath, alias);
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof QaEvaluationError && err.code === 'unsafe-path',
    );
    unlinkSync(alias);

    // Hash alterado de rúbrica y de datasetSha256 -> incompatible-store
    const saved = JSON.parse(readFileSync(service.statePath, 'utf8'));
    const badRubric = structuredClone(saved);
    badRubric.rubrics[0].criteria[0].passThreshold = 0.1;
    writeFileSync(service.statePath, JSON.stringify(badRubric), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof QaEvaluationError && err.code === 'incompatible-store',
    );

    const badDataset = structuredClone(saved);
    badDataset.datasets[0].cases[0].label = 'Manipulado';
    writeFileSync(service.statePath, JSON.stringify(badDataset), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof QaEvaluationError && err.code === 'incompatible-store',
    );

    const badKeyStore = JSON.parse(readFileSync(service.statePath, 'utf8'));
    writeFileSync(service.statePath, JSON.stringify(saved).replace('"rubrics":', '"constructor":"bad","rubrics":'), 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof QaEvaluationError && err.code === 'incompatible-store',
    );
    void badKeyStore;

    // JSON inválido -> incompatible-store
    writeFileSync(service.statePath, '{bad-json', 'utf8');
    await assert.rejects(
      () => service.getSnapshot(),
      err => err instanceof QaEvaluationError && err.code === 'incompatible-store',
    );

    // Junction reemplazando qaDir -> unsafe-path
    const fakeQa = join(outsideDir, 'fake-qa');
    mkdirSync(fakeQa, { recursive: true });
    writeFileSync(
      join(fakeQa, 'evaluation-v1.json'),
      JSON.stringify({ schemaVersion: 1, updatedAt: null, rubrics: [], datasets: [], runs: [], contaminationEvents: [], comparisons: [] }),
      'utf8',
    );
    rmSync(join(dataRoot, 'qa'), { recursive: true, force: true });
    if (createTestSymlink(t, fakeQa, join(dataRoot, 'qa'), process.platform === 'win32' ? 'junction' : 'dir')) {
      junctions.push(join(dataRoot, 'qa'));
      await assert.rejects(
        () => service.getSnapshot(),
        err => err instanceof QaEvaluationError && err.code === 'unsafe-path',
      );
    }
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        // ignore cleanup
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
