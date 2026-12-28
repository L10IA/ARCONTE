import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResearchExperimentError } from '../../packages/contracts/src/research-experiment.ts';
import { ResearchExperimentService } from '../../packages/core/src/research-experiment-service.ts';

function withTempEnv(fn: (ctx: { dataRoot: string; projectRoot: string }) => Promise<void> | void) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-exp-e106-'));
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'proj');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'datasets'), { recursive: true });
  return Promise.resolve()
    .then(() => fn({ dataRoot, projectRoot }))
    .finally(() => rmSync(base, { recursive: true, force: true }));
}

function shaHex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

test('E10-6: ciclo reproducible completo (hipótesis, dataset en disco, transformaciones encadenadas, resultados y reinicio)', async () => {
  await withTempEnv(async ({ dataRoot, projectRoot }) => {
    const rawCsv = 'sample,value\na,1.25\nb,2.50\n';
    writeFileSync(join(projectRoot, 'datasets', 'cohort-v1.csv'), rawCsv, 'utf8');
    const expectedCsvSha = shaHex(rawCsv);

    const svc = new ResearchExperimentService(dataRoot, {
      now: () => new Date('2026-12-02T22:40:00.000Z'),
      resolveProjectRoot: pid => (pid === 'sci-1' ? projectRoot : null),
    });

    const exp = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Validación de cohorte genómica',
      hypothesis: 'El filtrado por calidad reduce la varianza sin perder sensibilidad.',
      method: 'Normalización z-score y validación cruzada k=5',
      seed: 42,
      parameters: { kFolds: 5, threshold: 0.05, deterministic: true },
      environment: {
        runtime: 'node-22',
        os: 'win32-x64',
        dependencies: { scipy: '1.14.0', polars: '1.10.0' },
      },
    });
    assert.equal(exp.status, 'draft');
    assert.match(exp.reproducibilityDigest, /^[a-f0-9]{64}$/);
    const initialDigest = exp.reproducibilityDigest;

    const withDataset = await svc.registerDataset({
      experimentId: exp.experimentId,
      label: 'cohort',
      version: '1.0.0',
      relativePath: 'datasets/cohort-v1.csv',
    });
    assert.equal(withDataset.datasets.length, 1);
    assert.equal(withDataset.datasets[0]!.sha256, expectedCsvSha);
    assert.notEqual(withDataset.reproducibilityDigest, initialDigest);

    const normOutSha = shaHex('normalized-cohort-v1');
    const withStep1 = await svc.recordTransformation({
      experimentId: exp.experimentId,
      name: 'Z-Score Normalize',
      description: 'Estandariza columnas numéricas',
      inputSha256s: [expectedCsvSha],
      outputSha256: normOutSha,
      parameters: { winsorize: false },
      scriptRef: 'scripts/normalize.py',
    });
    assert.equal(withStep1.status, 'running');
    assert.equal(withStep1.transformations.length, 1);
    assert.match(withStep1.transformations[0]!.lineageSha256, /^[a-f0-9]{64}$/);

    const evalOutSha = shaHex('metrics-output');
    const withStep2 = await svc.recordTransformation({
      experimentId: exp.experimentId,
      name: 'Cross-Validate k=5',
      description: 'Evalúa modelo sobre cohort normalizado',
      inputSha256s: [normOutSha],
      outputSha256: evalOutSha,
      parameters: { folds: 5 },
    });
    assert.equal(withStep2.transformations.length, 2);

    const completed = await svc.recordResult({
      experimentId: exp.experimentId,
      verdict: 'supported',
      metrics: { f1: 0.912, auc: 0.964 },
      outputArtifactSha256s: [evalOutSha],
      notes: 'Convergencia estable entre semillas.',
      markCompleted: true,
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.results.length, 1);

    // Persistencia tras reinicio
    const reloaded = new ResearchExperimentService(dataRoot, {
      resolveProjectRoot: pid => (pid === 'sci-1' ? projectRoot : null),
    });
    const snap = await reloaded.getSnapshot('sci-1');
    assert.equal(snap.totalCount, 1);
    assert.equal(snap.experiments[0]!.reproducibilityDigest, completed.reproducibilityDigest);
  });
});

test('E10-6: integridad en disco (verifyDatasetsIntegrity), comparación entre experimentos y Markdown sin fugas', async () => {
  await withTempEnv(async ({ dataRoot, projectRoot }) => {
    writeFileSync(join(projectRoot, 'datasets', 'a.csv'), 'id\n1\n', 'utf8');
    const svc = new ResearchExperimentService(dataRoot, {
      now: () => new Date('2026-12-02T22:42:00.000Z'),
      resolveProjectRoot: pid => (pid === 'sci-1' ? projectRoot : null),
    });

    const expA = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Baseline A',
      hypothesis: 'H0 baseline',
      method: 'Pipeline estándar',
      seed: 100,
      parameters: { lr: 0.01, epochs: 10 },
      environment: { runtime: 'python-3.12', dependencies: { numpy: '2.1.0' } },
    });
    const aDataset = (await svc.registerDataset({
      experimentId: expA.experimentId,
      label: 'train',
      version: 'v1',
      relativePath: 'datasets/a.csv',
    })).datasets[0]!;
    await svc.recordResult({
      experimentId: expA.experimentId,
      verdict: 'inconclusive',
      metrics: { loss: 0.45, accuracy: 0.82 },
    });

    const checkIntact = await svc.verifyDatasetsIntegrity(expA.experimentId);
    assert.equal(checkIntact.allIntact, true);
    assert.equal(checkIntact.items[0]!.status, 'intact');

    // Modificar dataset en disco y verificar detección sin sobrescribir registro
    writeFileSync(join(projectRoot, 'datasets', 'a.csv'), 'id\n1\n2\n', 'utf8');
    const checkModified = await svc.verifyDatasetsIntegrity(expA.experimentId);
    assert.equal(checkModified.allIntact, false);
    assert.equal(checkModified.items[0]!.status, 'modified');
    assert.notEqual(checkModified.items[0]!.actualSha256, aDataset.sha256);

    // Experimento B para comparar delta de métricas, seed y dataset
    const expB = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Variante B',
      hypothesis: 'H1 mejorado',
      method: 'Pipeline estándar',
      seed: 202,
      parameters: { lr: 0.005, epochs: 10 },
      environment: { runtime: 'python-3.12', dependencies: { numpy: '2.2.0' } },
    });
    await svc.registerDataset({
      experimentId: expB.experimentId,
      label: 'train',
      version: 'v2',
      relativePath: 'datasets/a.csv',
    });
    await svc.recordResult({
      experimentId: expB.experimentId,
      verdict: 'supported',
      metrics: { loss: 0.25, accuracy: 0.91 },
    });

    const cmp = await svc.compareExperiments(expA.experimentId, expB.experimentId);
    assert.equal(cmp.seedEqual, false);
    assert.equal(cmp.identicalReproducibilityDigest, false);
    assert.ok(cmp.environmentDiffs.some(d => d.includes('numpy')));
    assert.equal(cmp.parameterDiffs.length, 1);
    assert.equal(cmp.parameterDiffs[0]!.key, 'lr');
    assert.equal(cmp.datasetDiffs.length, 2);
    assert.ok(cmp.datasetDiffs.some(d => d.label === 'train' && d.versionA === 'v1' && d.versionB === null));
    assert.ok(cmp.datasetDiffs.some(d => d.label === 'train' && d.versionA === null && d.versionB === 'v2'));
    const lossDelta = cmp.metricDeltas.find(m => m.metric === 'loss')!;
    assert.equal(lossDelta.delta, -0.2);

    // Eliminar archivo físico -> status 'missing'
    rmSync(join(projectRoot, 'datasets', 'a.csv'));
    const checkMissing = await svc.verifyDatasetsIntegrity(expA.experimentId);
    assert.equal(checkMissing.items[0]!.status, 'missing');

    // Markdown export no filtra ruta real del host
    const md = await svc.exportNotebookMarkdown(expA.experimentId);
    assert.match(md, /Baseline A/);
    assert.match(md, /Cohort|train/);
    assert.equal(md.includes(projectRoot), false);
    assert.equal(md.includes(dataRoot), false);
  });
});

test('E10-6: validaciones fail-closed (linaje huérfano, métricas no finitas, rutas sensibles/traversal, corrupción e invariante solo lectura)', async () => {
  await withTempEnv(async ({ dataRoot, projectRoot }) => {
    const contractsSrc = readFileSync(join(process.cwd(), 'packages/contracts/src/research-experiment.ts'), 'utf8');
    const coreSrc = readFileSync(join(process.cwd(), 'packages/core/src/research-experiment-service.ts'), 'utf8');
    const forbidden = [
      ['child', 'process'].join('_'),
      ['forge', 'extension', 'registry'].join('-'),
      ['forge', 'extensions'].join('-'),
      'http:',
      'https:',
      ['fet', 'ch('].join(''),
    ];
    for (const token of forbidden) {
      assert.equal(contractsSrc.includes(token), false, `contracts no debe incluir ${token}`);
      assert.equal(coreSrc.includes(token), false, `service no debe incluir ${token}`);
    }

    writeFileSync(join(projectRoot, '.env'), 'SECRET=123\n', 'utf8');
    const svc = new ResearchExperimentService(dataRoot, {
      resolveProjectRoot: pid => (pid === 'sci-1' ? projectRoot : null),
    });
    const exp = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Prueba seguridad',
      hypothesis: 'H',
      method: 'M',
      environment: { runtime: 'node-22', dependencies: {} },
    });

    // Traversal o archivo sensible .env rechazado
    await assert.rejects(
      () => svc.registerDataset({ experimentId: exp.experimentId, label: 's1', version: '1', relativePath: '../escape.csv' }),
      err => err instanceof ResearchExperimentError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () => svc.registerDataset({ experimentId: exp.experimentId, label: 's2', version: '1', relativePath: ' .env ' }),
      err => err instanceof ResearchExperimentError && err.code === 'unsafe-path',
    );

    // Linaje huérfano rechazado
    await assert.rejects(
      () => svc.recordTransformation({
        experimentId: exp.experimentId,
        name: 'Paso huérfano',
        description: 'Usa sha inexistente',
        inputSha256s: ['f'.repeat(64)],
        outputSha256: 'e'.repeat(64),
      }),
      err => err instanceof ResearchExperimentError && err.code === 'lineage-error',
    );

    // Métrica NaN rechazada
    await assert.rejects(
      () => svc.recordResult({
        experimentId: exp.experimentId,
        verdict: 'pending',
        metrics: { score: Number.NaN },
      }),
      err => err instanceof ResearchExperimentError && err.code === 'invalid-input',
    );

    // Corrupción de store rechazada fail-closed
    writeFileSync(join(dataRoot, 'research-experiments-v1.json'), '{bad json', 'utf8');
    assert.throws(
      () => new ResearchExperimentService(dataRoot),
      err => err instanceof ResearchExperimentError && err.code === 'incompatible-store',
    );
  });
});

test('E10-6: endurecimientos P1/P2 (linaje/scriptRef en hashes, comparación multi-versión/hardware, espacios/junctions, Markdown y digest manipulado)', async () => {
  await withTempEnv(async ({ dataRoot, projectRoot }) => {
    const spacedRel = 'datasets/my cohort.csv';
    const spacedContent = 'id,val\n1,10\n';
    writeFileSync(join(projectRoot, 'datasets', 'my cohort.csv'), spacedContent, 'utf8');
    const spacedSha = shaHex(spacedContent);

    const svc = new ResearchExperimentService(dataRoot, {
      now: () => new Date('2026-12-02T22:50:00.000Z'),
      resolveProjectRoot: pid => (pid === 'sci-1' ? projectRoot : null),
    });

    const expA = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Exp `A` [link](https://bad)',
      hypothesis: 'H A',
      method: 'M',
      seed: 1,
      parameters: { dataDirPath: projectRoot, alpha: 0.5 },
      environment: { runtime: 'node-22', os: 'win32', hardwareNotes: '32GB RAM', dependencies: { a: '1.0' } },
    });
    // relativePath + sha256 coincidente OK; discrepante falla
    await svc.registerDataset({ experimentId: expA.experimentId, label: 'train', version: 'v1', relativePath: spacedRel, sha256: spacedSha });
    await svc.registerDataset({ experimentId: expA.experimentId, label: 'train', version: 'v2', relativePath: spacedRel });
    await assert.rejects(
      () => svc.registerDataset({ experimentId: expA.experimentId, label: 'bad', version: 'v1', relativePath: spacedRel, sha256: '0'.repeat(64) }),
      err => err instanceof ResearchExperimentError && err.code === 'invalid-input',
    );

    const outA = shaHex('out-a');
    const sA = await svc.recordTransformation({
      experimentId: expA.experimentId,
      name: 'Step 1',
      description: 'Run script A',
      inputSha256s: [spacedSha],
      outputSha256: outA,
      scriptRef: 'scripts/run_a.py',
    });

    const expB = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Exp B',
      hypothesis: 'H A',
      method: 'M',
      seed: 1,
      parameters: { dataDirPath: projectRoot, alpha: 0.5 },
      environment: { runtime: 'node-22', os: 'win32', hardwareNotes: '64GB RAM', dependencies: { a: '1.0' } },
    });
    await svc.registerDataset({ experimentId: expB.experimentId, label: 'train', version: 'v2', relativePath: spacedRel });
    const sB = await svc.recordTransformation({
      experimentId: expB.experimentId,
      name: 'Step 1',
      description: 'Run script B',
      inputSha256s: [spacedSha],
      outputSha256: outA,
      scriptRef: 'scripts/run_b.py',
    });

    // scriptRef distinto produce distinto lineageSha256 y distinto reproducibilityDigest
    assert.notEqual(sA.transformations[0]!.lineageSha256, sB.transformations[0]!.lineageSha256);
    assert.notEqual(sA.reproducibilityDigest, sB.reproducibilityDigest);

    // compareExperiments detecta v1 faltante aunque ambas tengan v2, y detecta hardwareNotes
    const cmp = await svc.compareExperiments(expA.experimentId, expB.experimentId);
    assert.ok(cmp.datasetDiffs.some(d => d.label === 'train' && d.versionA === 'v1' && d.versionB === null));
    assert.ok(cmp.environmentDiffs.some(d => d.includes('hardwareNotes')));

    // Markdown sanitiza rutas en parameters y elimina sintaxis de enlace/backtick
    const md = await svc.exportNotebookMarkdown(expA.experimentId);
    assert.equal(md.includes(projectRoot), false);
    assert.equal(md.includes(']('), false);
    assert.equal(md.includes('`'), false);

    // Dataset unlinked -> allIntact === false
    const expUnlinked = await svc.createExperiment({
      projectId: 'sci-1',
      title: 'Unlinked',
      hypothesis: 'H',
      method: 'M',
      environment: { runtime: 'node-22', dependencies: {} },
    });
    await svc.registerDataset({ experimentId: expUnlinked.experimentId, label: 'ext', version: '1', sha256: 'c'.repeat(64) });
    const checkUnlinked = await svc.verifyDatasetsIntegrity(expUnlinked.experimentId);
    assert.equal(checkUnlinked.allIntact, false);
    assert.equal(checkUnlinked.items[0]!.status, 'unlinked');

    // Junction de carpeta dentro de datasets rechazada como unsafe-path
    const linkedSubdir = join(projectRoot, 'datasets', 'linked-dir');
    const outsideDir = mkdtempSync(join(tmpdir(), 'arconte-outside-'));
    try {
      writeFileSync(join(outsideDir, 'ext.csv'), 'x\n', 'utf8');
      symlinkSync(outsideDir, linkedSubdir, 'junction');
      await assert.rejects(
        () => svc.registerDataset({ experimentId: expA.experimentId, label: 'junc', version: '1', relativePath: 'datasets/linked-dir/ext.csv' }),
        err => err instanceof ResearchExperimentError && err.code === 'unsafe-path',
      );
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }

    // Duplicar (label, version) en registerDataset debe rechazarse explícitamente
    await assert.rejects(
      () => svc.registerDataset({ experimentId: expA.experimentId, label: 'train', version: 'v1', relativePath: spacedRel }),
      err => err instanceof ResearchExperimentError && err.code === 'invalid-input',
    );

    // Manipular digest persistido o campo opcional inválido o dataset duplicado falla al recargar
    const originalRaw = readFileSync(join(dataRoot, 'research-experiments-v1.json'), 'utf8');
    const rawState = JSON.parse(originalRaw);
    rawState.experiments[0].reproducibilityDigest = '0'.repeat(64);
    writeFileSync(join(dataRoot, 'research-experiments-v1.json'), JSON.stringify(rawState), 'utf8');
    assert.throws(
      () => new ResearchExperimentService(dataRoot),
      err => err instanceof ResearchExperimentError && err.code === 'incompatible-store',
    );

    // Estado manipulado con (label, version) duplicado (con digest válido original) también falla fail-closed
    const dupState = JSON.parse(originalRaw);
    dupState.experiments[0].datasets.push(structuredClone(dupState.experiments[0].datasets[0]));
    writeFileSync(join(dataRoot, 'research-experiments-v1.json'), JSON.stringify(dupState), 'utf8');
    assert.throws(
      () => new ResearchExperimentService(dataRoot),
      err => err instanceof ResearchExperimentError && err.code === 'incompatible-store',
    );
  });
});
