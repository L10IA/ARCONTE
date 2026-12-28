import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ForgeSuggestionsError,
  forgeSuggestionMinRecurrences,
} from '../../packages/contracts/src/forge-suggestions.ts';
import { ForgeSuggestionsService } from '../../packages/core/src/forge-suggestions-service.ts';

function withTempWorkspace(fn: (ctx: { dataRoot: string; projectRoot: string }) => Promise<void> | void) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-forge-sug-'));
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  return Promise.resolve()
    .then(() => fn({ dataRoot, projectRoot }))
    .finally(() => {
      rmSync(base, { recursive: true, force: true });
    });
}

function fileSnapshot(dir: string): Array<{ file: string; sha256: string; mtimeMs: number }> {
  const target = join(dir, 'sample.txt');
  const raw = readFileSync(target);
  const st = statSync(target);
  return [{
    file: 'sample.txt',
    sha256: createHash('sha256').update(raw).digest('hex'),
    mtimeMs: st.mtimeMs,
  }];
}

test('E10-3/E10-7: §17 opt-in fail-closed y bloqueo de sesiones no autorizadas o importadas', async () => {
  await withTempWorkspace(({ dataRoot }) => {
    const svc = new ForgeSuggestionsService(dataRoot, { now: () => new Date('2026-12-02T12:00:00.000Z') });
    const inputs = {
      glueCodeObservations: [
        { id: 'g1', projectId: 'proj-a', sessionId: 's1', patternKey: 'csv-norm', title: 'CSV', summary: 'Parseo CSV' },
        { id: 'g2', projectId: 'proj-a', sessionId: 's1', patternKey: 'csv-norm', title: 'CSV', summary: 'Parseo CSV' },
        { id: 'g3', projectId: 'proj-a', sessionId: 's1', patternKey: 'csv-norm', title: 'CSV', summary: 'Parseo CSV' },
        { id: 'g4', projectId: 'proj-b', sessionId: 's9', patternKey: 'pdf-norm', title: 'PDF', summary: 'Parseo PDF' },
        { id: 'g5', projectId: 'proj-b', sessionId: 's9', patternKey: 'pdf-norm', title: 'PDF', summary: 'Parseo PDF' },
        { id: 'g6', projectId: 'proj-b', sessionId: 's9', patternKey: 'pdf-norm', title: 'PDF', summary: 'Parseo PDF' },
        { id: 'g7', projectId: 'proj-a', sessionId: 's1', imported: true, patternKey: 'imp-norm', title: 'Imported', summary: 'Importado' },
        { id: 'g8', projectId: 'proj-a', sessionId: 's1', imported: true, patternKey: 'imp-norm', title: 'Imported', summary: 'Importado' },
        { id: 'g9', projectId: 'proj-a', sessionId: 's1', imported: true, patternKey: 'imp-norm', title: 'Imported', summary: 'Importado' },
      ],
    };

    const emptyScope = svc.evaluate({ authorizedProjectIds: [] }, inputs);
    assert.equal(emptyScope.pendingCount, 0);
    assert.equal(emptyScope.totalCount, 0);

    const restricted = svc.evaluate({
      authorizedProjectIds: ['proj-a'],
      authorizedSessionIds: ['s2'],
    }, inputs);
    assert.equal(restricted.pendingCount, 0);

    const authorizedNoImport = svc.evaluate({
      authorizedProjectIds: ['proj-a'],
      authorizedSessionIds: ['s1'],
      allowImportedSessions: false,
    }, inputs);
    assert.equal(authorizedNoImport.pendingCount, 1);
    assert.equal(authorizedNoImport.suggestions[0]!.projectId, 'proj-a');
    assert.match(authorizedNoImport.suggestions[0]!.card.summary, /CSV/);

    const withImport = svc.evaluate({
      authorizedProjectIds: ['proj-a'],
      authorizedSessionIds: ['s1'],
      allowImportedSessions: true,
    }, inputs);
    assert.equal(withImport.pendingCount, 2);
  });
});

test('E10-3/E10-7: umbral >= 3 en los 4 niveles, flags de alcance QA/reuse y ficha técnica de 4 campos', async () => {
  await withTempWorkspace(({ dataRoot }) => {
    const svc = new ForgeSuggestionsService(dataRoot, { now: () => new Date('2026-12-02T14:00:00.000Z') });
    const shaA = 'a'.repeat(64);
    const snapBelow = svc.evaluate(
      { authorizedProjectIds: ['proj-sci'] },
      {
        glueCodeObservations: [
          { id: '1', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI' },
          { id: '2', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI' },
        ],
        frictionSequences: [
          { id: 'f1', projectId: 'proj-sci', workflowKey: 'fasta-clean', title: 'FASTA', summary: 'Limpia cabeceras' },
          { id: 'f2', projectId: 'proj-sci', workflowKey: 'fasta-clean', title: 'FASTA', summary: 'Limpia cabeceras' },
        ],
        qaFailureObservations: [
          { id: 'q1', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla silenciosa NaN' },
          { id: 'q2', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla silenciosa NaN' },
        ],
        artifactLineageObservations: [
          { id: 'l1', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF Parser', summary: 'Ya existe parser validado', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
          { id: 'l2', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF Parser', summary: 'Ya existe parser validado', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
        ],
      },
    );
    assert.equal(forgeSuggestionMinRecurrences, 3);
    assert.equal(snapBelow.pendingCount, 0);

    const gatedOff = svc.evaluate(
      { authorizedProjectIds: ['proj-sci'], allowQaFailures: false, allowArtifactReuse: false },
      {
        glueCodeObservations: [
          { id: '1', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI', fileRefs: ['src/units.ts'], estimatedStepsSaved: 2, estimatedTokensSaved: 1200 },
          { id: '2', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI', fileRefs: ['src/units.ts'], estimatedStepsSaved: 2, estimatedTokensSaved: 1200 },
          { id: '3', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI', fileRefs: ['src/units.ts'], estimatedStepsSaved: 2, estimatedTokensSaved: 1200 },
        ],
        qaFailureObservations: [
          { id: 'q1', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla NaN', blocking: true },
          { id: 'q2', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla NaN', blocking: true },
          { id: 'q3', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla NaN', blocking: true },
        ],
        artifactLineageObservations: [
          { id: 'l1', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF', summary: 'Reusar', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
          { id: 'l2', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF', summary: 'Reusar', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
          { id: 'l3', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF', summary: 'Reusar', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
        ],
      },
    );
    assert.equal(gatedOff.pendingCount, 1);
    assert.equal(gatedOff.suggestions[0]!.level, 'glue-code');

    const allFour = svc.evaluate(
      { authorizedProjectIds: ['proj-sci'] },
      {
        glueCodeObservations: [
          { id: '1', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI', fileRefs: ['src/units.ts'], estimatedStepsSaved: 2, estimatedTokensSaved: 900 },
          { id: '2', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI', fileRefs: ['src/units.ts'], estimatedStepsSaved: 2, estimatedTokensSaved: 900 },
          { id: '3', projectId: 'proj-sci', patternKey: 'units', title: 'Units', summary: 'Normaliza SI', fileRefs: ['src/units.ts'], estimatedStepsSaved: 2, estimatedTokensSaved: 900 },
        ],
        frictionSequences: [
          { id: 'f1', projectId: 'proj-sci', workflowKey: 'fasta-clean', title: 'FASTA', summary: 'Limpia cabeceras', suggestedStrategy: 'adopt-oss', proposedOrigin: 'seqkit', proposedLicense: 'MIT', estimatedStepsSaved: 4 },
          { id: 'f2', projectId: 'proj-sci', workflowKey: 'fasta-clean', title: 'FASTA', summary: 'Limpia cabeceras', suggestedStrategy: 'adopt-oss', proposedOrigin: 'seqkit', proposedLicense: 'MIT', estimatedStepsSaved: 4 },
          { id: 'f3', projectId: 'proj-sci', workflowKey: 'fasta-clean', title: 'FASTA', summary: 'Limpia cabeceras', suggestedStrategy: 'adopt-oss', proposedOrigin: 'seqkit', proposedLicense: 'MIT', estimatedStepsSaved: 4 },
        ],
        qaFailureObservations: [
          { id: 'q1', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla NaN', runId: 'r1', blocking: true },
          { id: 'q2', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla NaN', runId: 'r2', blocking: true },
          { id: 'q3', projectId: 'proj-sci', failureKey: 'nan-leak', title: 'NaN Guard', summary: 'Falla NaN', runId: 'r3', blocking: true },
        ],
        artifactLineageObservations: [
          { id: 'l1', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF Parser', summary: 'Reusar', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
          { id: 'l2', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF Parser', summary: 'Reusar', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
          { id: 'l3', projectId: 'proj-sci', capabilityKey: 'vcf-parser', title: 'VCF Parser', summary: 'Reusar', artifactSha256: shaA, existingCapabilityId: 'cap-vcf' },
        ],
      },
    );
    assert.equal(allFour.pendingCount, 4);
    const levels = new Set(allFour.suggestions.map(s => s.level));
    assert.deepEqual(levels, new Set(['glue-code', 'repetitive-friction', 'qa-gap', 'lineage-reuse']));

    for (const item of allFour.suggestions) {
      assert.equal(item.requiresHumanForgeApproval, true);
      assert.equal(item.requiresIndependentAttestationBeforeActivation, true);
      assert.equal(item.readOnlyOrigin, true);
      assert.ok(item.card.summary.length > 0);
      assert.ok(item.card.evidenceRefs.length > 0);
      assert.equal(item.card.proposedCapability.minimalPermissions.allowPrivilegeEscalation, false);
      assert.equal(item.card.proposedCapability.minimalPermissions.allowPowerControl, false);
      assert.equal(item.card.proposedCapability.minimalPermissions.injectsIntoPrivilegedRenderer, false);
    }
    const lineage = allFour.suggestions.find(s => s.level === 'lineage-reuse')!;
    assert.equal(lineage.card.proposedCapability.strategy, 'reuse-existing');
    assert.equal(lineage.card.proposedCapability.suggestedId, 'cap-vcf');
  });
});

test('E10-3/E10-7: invariante 100 % solo lectura estática/en disco y sanitización anti-inyección', async () => {
  await withTempWorkspace(({ dataRoot, projectRoot }) => {
    writeFileSync(join(projectRoot, 'sample.txt'), 'original content\n', 'utf8');
    const before = fileSnapshot(projectRoot);

    const contractsSrc = readFileSync(join(process.cwd(), 'packages/contracts/src/forge-suggestions.ts'), 'utf8');
    const coreSrc = readFileSync(join(process.cwd(), 'packages/core/src/forge-suggestions-service.ts'), 'utf8');
    const forbiddenTokens = [
      ['child', 'process'].join('_'),
      ['forge', 'extension', 'registry'].join('-'),
      ['forge', 'extensions'].join('-'),
      'http:',
      'https:',
      ['fet', 'ch('].join(''),
    ];
    for (const forbidden of forbiddenTokens) {
      assert.equal(contractsSrc.includes(forbidden), false, `contracts no debe importar/usar ${forbidden}`);
      assert.equal(coreSrc.includes(forbidden), false, `service no debe importar/usar ${forbidden}`);
    }

    const svc = new ForgeSuggestionsService(dataRoot, { now: () => new Date('2026-12-02T15:00:00.000Z') });
    const snap = svc.evaluate(
      { authorizedProjectIds: ['proj-x'] },
      {
        glueCodeObservations: [
          { id: '1', projectId: 'proj-x', patternKey: 'inj\x00key', title: '<script>alert(1)</script>', summary: '`rm -rf /`\x07 limpio', fileRefs: ['<bad>.ts'] },
          { id: '2', projectId: 'proj-x', patternKey: 'inj\x00key', title: '<script>alert(1)</script>', summary: '`rm -rf /`\x07 limpio', fileRefs: ['<bad>.ts'] },
          { id: '3', projectId: 'proj-x', patternKey: 'inj\x00key', title: '<script>alert(1)</script>', summary: '`rm -rf /`\x07 limpio', fileRefs: ['<bad>.ts'] },
        ],
      },
    );
    assert.equal(snap.pendingCount, 1);
    const card = snap.suggestions[0]!.card;
    const serialized = JSON.stringify(card);
    assert.equal(/[<>\x00-\x1f\x7f`]/.test(serialized), false);
    assert.deepEqual(fileSnapshot(projectRoot), before);
  });
});

test('E10-3/E10-7: decisiones persistentes (Crear en FORJA, Posponer con expiración, No sugerir y unsilence)', async () => {
  await withTempWorkspace(({ dataRoot }) => {
    const t0 = '2026-12-02T16:00:00.000Z';
    const svc = new ForgeSuggestionsService(dataRoot);
    const inputs = {
      glueCodeObservations: [
        { id: 'a1', projectId: 'p1', patternKey: 'k-create', title: 'Parser A', summary: 'Parseo repetido A' },
        { id: 'a2', projectId: 'p1', patternKey: 'k-create', title: 'Parser A', summary: 'Parseo repetido A' },
        { id: 'a3', projectId: 'p1', patternKey: 'k-create', title: 'Parser A', summary: 'Parseo repetido A' },
        { id: 'b1', projectId: 'p1', patternKey: 'k-postpone', title: 'Parser B', summary: 'Parseo repetido B' },
        { id: 'b2', projectId: 'p1', patternKey: 'k-postpone', title: 'Parser B', summary: 'Parseo repetido B' },
        { id: 'b3', projectId: 'p1', patternKey: 'k-postpone', title: 'Parser B', summary: 'Parseo repetido B' },
        { id: 'c1', projectId: 'p1', patternKey: 'k-dismiss', title: 'Parser C', summary: 'Parseo repetido C' },
        { id: 'c2', projectId: 'p1', patternKey: 'k-dismiss', title: 'Parser C', summary: 'Parseo repetido C' },
        { id: 'c3', projectId: 'p1', patternKey: 'k-dismiss', title: 'Parser C', summary: 'Parseo repetido C' },
      ],
    };

    const s0 = svc.evaluate({ authorizedProjectIds: ['p1'] }, inputs, t0);
    assert.equal(s0.pendingCount, 3);
    const idCreate = s0.suggestions.find(s => s.card.proposedCapability.name === 'Parser A')!.suggestionId;
    const idPostpone = s0.suggestions.find(s => s.card.proposedCapability.name === 'Parser B')!.suggestionId;
    const idDismiss = s0.suggestions.find(s => s.card.proposedCapability.name === 'Parser C')!.suggestionId;

    const rCreate = svc.decide({ suggestionId: idCreate, action: 'create-in-forge', note: 'Enviar a FORJA' }, t0);
    assert.equal(rCreate.suggestion.status, 'queued-for-forge');
    assert.ok(rCreate.suggestion.card.proposedCapability.acquisitionDraft?.capabilityId);

    const rPostpone = svc.decide({ suggestionId: idPostpone, action: 'postpone', postponeHours: 12 }, t0);
    assert.equal(rPostpone.suggestion.status, 'postponed');
    assert.equal(rPostpone.suggestion.postponedUntil, '2026-12-03T04:00:00.000Z');

    const rDismiss = svc.decide({ suggestionId: idDismiss, action: 'dismiss-here', silenceScope: 'project', note: 'No aquí' }, t0);
    assert.equal(rDismiss.suggestion.status, 'dismissed');
    assert.ok(rDismiss.silenceRule);
    assert.equal(rDismiss.snapshot.pendingCount, 0);

    // Reinicio y reevaluación antes de expirar el pospuesto
    const restarted = new ForgeSuggestionsService(dataRoot);
    assert.equal(restarted.listPending('p1', '2026-12-02T20:00:00.000Z').length, 0);
    const reEval = restarted.evaluate({ authorizedProjectIds: ['p1'] }, inputs, '2026-12-02T21:00:00.000Z');
    assert.equal(reEval.pendingCount, 0);
    assert.equal(reEval.silenceRules.length, 1);

    // Tras vencer postpone (12h -> +13h), vuelve a pendiente; dismiss sigue silenciado
    const afterExpiry = restarted.listPending('p1', '2026-12-03T05:00:00.000Z');
    assert.equal(afterExpiry.length, 1);
    assert.equal(afterExpiry[0]!.suggestionId, idPostpone);

    // Unsilence reactiva la descartada
    const unsilenced = restarted.unsilence(rDismiss.silenceRule!.ruleId, '2026-12-03T06:00:00.000Z');
    assert.equal(unsilenced.silenceRules.length, 0);
    assert.equal(unsilenced.pendingCount, 2);
  });
});

test('E10-3/E10-7: rechazo fail-closed ante estado corrupto o esquema incompatible', async () => {
  await withTempWorkspace(({ dataRoot }) => {
    const statePath = join(dataRoot, 'forge-suggestions-v1.json');
    writeFileSync(statePath, '{corrupt json', 'utf8');
    assert.throws(
      () => new ForgeSuggestionsService(dataRoot),
      err => err instanceof ForgeSuggestionsError && err.code === 'incompatible-store',
    );

    writeFileSync(statePath, JSON.stringify({ format: 'otro', version: 99 }), 'utf8');
    assert.throws(
      () => new ForgeSuggestionsService(dataRoot),
      err => err instanceof ForgeSuggestionsError && err.code === 'incompatible-store',
    );

    // Estado con permisos inválidos o beneficio incompleto debe fallar en carga
    writeFileSync(statePath, JSON.stringify({
      format: 'arconte-forge-suggestions',
      version: 1,
      updatedAt: '2026-12-02T16:00:00.000Z',
      silenceRules: [],
      suggestions: [{
        suggestionId: 'fsug-1',
        patternFingerprint: 'a'.repeat(64),
        projectId: 'p1',
        level: 'glue-code',
        status: 'pending',
        occurrences: 3,
        blockingIssue: false,
        createdAt: '2026-12-02T16:00:00.000Z',
        updatedAt: '2026-12-02T16:00:00.000Z',
        postponedUntil: null,
        decisionNote: null,
        requiresHumanForgeApproval: true,
        requiresIndependentAttestationBeforeActivation: true,
        readOnlyOrigin: true,
        card: {
          summary: 'x',
          evidenceRefs: ['obs:1'],
          estimatedBenefit: { summary: 's', determinismGain: true, reproducibilityGain: true, stepsSaved: 1, tokensSaved: 10, blockingResolved: false },
          proposedCapability: {
            suggestedId: 'cap-1',
            name: 'Cap 1',
            strategy: 'build-new',
            origin: 'local',
            expectedLicense: 'MIT',
            minimalPermissions: { files: [], processes: [], network: [], accounts: [], allowPrivilegeEscalation: true, allowPowerControl: false, injectsIntoPrivilegedRenderer: false },
          },
        },
      }],
    }), 'utf8');
    assert.throws(
      () => new ForgeSuggestionsService(dataRoot),
      err => err instanceof ForgeSuggestionsError && err.code === 'incompatible-store',
    );

    // Estado con acquisitionDraft inválido (version numérico / overwriteDraft no booleano)
    writeFileSync(statePath, JSON.stringify({
      format: 'arconte-forge-suggestions',
      version: 1,
      updatedAt: '2026-12-02T16:00:00.000Z',
      silenceRules: [],
      suggestions: [{
        suggestionId: 'fsug-2',
        patternFingerprint: 'b'.repeat(64),
        projectId: 'p1',
        level: 'glue-code',
        status: 'pending',
        occurrences: 3,
        blockingIssue: false,
        createdAt: '2026-12-02T16:00:00.000Z',
        updatedAt: '2026-12-02T16:00:00.000Z',
        postponedUntil: null,
        decisionNote: null,
        requiresHumanForgeApproval: true,
        requiresIndependentAttestationBeforeActivation: true,
        readOnlyOrigin: true,
        card: {
          summary: 'x',
          evidenceRefs: ['obs:1'],
          estimatedBenefit: { summary: 's', determinismGain: true, reproducibilityGain: true, stepsSaved: 1, tokensSaved: 10, blockingResolved: false },
          proposedCapability: {
            suggestedId: 'cap-2',
            name: 'Cap 2',
            strategy: 'build-new',
            origin: 'local',
            expectedLicense: 'MIT',
            minimalPermissions: { files: [], processes: [], network: [], accounts: [], allowPrivilegeEscalation: false, allowPowerControl: false, injectsIntoPrivilegedRenderer: false },
            acquisitionDraft: { version: 42, overwriteDraft: 'yes' },
          },
        },
      }],
    }), 'utf8');
    assert.throws(
      () => new ForgeSuggestionsService(dataRoot),
      err => err instanceof ForgeSuggestionsError && err.code === 'incompatible-store',
    );
  });
});

test('E10-3/E10-7: endurecimientos P1/P2 (alcance acotado, duplicados por id, conservación tras decidir, unsilence múltiple)', async () => {
  await withTempWorkspace(({ dataRoot }) => {
    const t0 = '2026-12-02T18:00:00.000Z';
    const svc = new ForgeSuggestionsService(dataRoot);

    // 1. Tres copias de la misma observación id NO alcanzan umbral de 3
    const dupOnly = svc.evaluate(
      { authorizedProjectIds: ['p1'] },
      {
        glueCodeObservations: [
          { id: 'same-id', projectId: 'p1', patternKey: 'dup-k', title: 'Dup', summary: 'Dup summary' },
          { id: 'same-id', projectId: 'p1', patternKey: 'dup-k', title: 'Dup', summary: 'Dup summary' },
          { id: 'same-id', projectId: 'p1', patternKey: 'dup-k', title: 'Dup', summary: 'Dup summary' },
        ],
      },
      t0,
    );
    assert.equal(dupOnly.pendingCount, 0);

    // 2. Evaluación con proyecto p1 no se filtra al evaluar otro alcance vacío o ['p2']
    const s1 = svc.evaluate(
      { authorizedProjectIds: ['p1'] },
      {
        glueCodeObservations: [
          { id: 'u1', projectId: 'p1', patternKey: 'keep-k', title: 'Original Card', summary: 'Original detail' },
          { id: 'u2', projectId: 'p1', patternKey: 'keep-k', title: 'Original Card', summary: 'Original detail' },
          { id: 'u3', projectId: 'p1', patternKey: 'keep-k', title: 'Original Card', summary: 'Original detail' },
        ],
      },
      t0,
    );
    assert.equal(s1.pendingCount, 1);

    const emptyAfterExisting = svc.evaluate({ authorizedProjectIds: [] }, {}, t0);
    assert.equal(emptyAfterExisting.pendingCount, 0);
    assert.equal(emptyAfterExisting.totalCount, 0);

    const otherProjectScope = svc.evaluate({ authorizedProjectIds: ['p2'] }, {}, t0);
    assert.equal(otherProjectScope.pendingCount, 0);

    // 3. Reevaluar tras queued-for-forge conserva la ficha decidida intacta
    const sid = s1.suggestions[0]!.suggestionId;
    const queued = svc.decide({ suggestionId: sid, action: 'create-in-forge' }, t0);
    const originalCard = structuredClone(queued.suggestion.card);
    const afterReEval = svc.evaluate(
      { authorizedProjectIds: ['p1'] },
      {
        glueCodeObservations: [
          { id: 'u1', projectId: 'p1', patternKey: 'keep-k', title: 'Changed Title', summary: 'Changed detail' },
          { id: 'u2', projectId: 'p1', patternKey: 'keep-k', title: 'Changed Title', summary: 'Changed detail' },
          { id: 'u3', projectId: 'p1', patternKey: 'keep-k', title: 'Changed Title', summary: 'Changed detail' },
          { id: 'u4', projectId: 'p1', patternKey: 'keep-k', title: 'Changed Title', summary: 'Changed detail' },
        ],
      },
      '2026-12-02T19:00:00.000Z',
    );
    assert.deepEqual(afterReEval.suggestions[0]!.card, originalCard);
    assert.equal(afterReEval.suggestions[0]!.status, 'queued-for-forge');

    // 4. Unsilence con dos reglas (proyecto + global) NO reactiva hasta quitar ambas
    const s2 = svc.evaluate(
      { authorizedProjectIds: ['p1'] },
      {
        glueCodeObservations: [
          { id: 'm1', projectId: 'p1', patternKey: 'multi-sil', title: 'Multi', summary: 'Multi summary' },
          { id: 'm2', projectId: 'p1', patternKey: 'multi-sil', title: 'Multi', summary: 'Multi summary' },
          { id: 'm3', projectId: 'p1', patternKey: 'multi-sil', title: 'Multi', summary: 'Multi summary' },
        ],
      },
      t0,
    );
    const multiId = s2.suggestions.find(s => s.card.proposedCapability.name === 'Multi')!.suggestionId;
    const ruleProj = svc.decide({ suggestionId: multiId, action: 'dismiss-here', silenceScope: 'project' }, t0).silenceRule!;
    const ruleGlobal = svc.decide({ suggestionId: multiId, action: 'dismiss-here', silenceScope: 'global' }, t0).silenceRule!;

    const afterOneRemoved = svc.unsilence(ruleProj.ruleId, '2026-12-02T20:00:00.000Z');
    assert.equal(afterOneRemoved.suggestions.find(s => s.suggestionId === multiId)!.status, 'dismissed');
    const afterBothRemoved = svc.unsilence(ruleGlobal.ruleId, '2026-12-02T20:05:00.000Z');
    assert.equal(afterBothRemoved.suggestions.find(s => s.suggestionId === multiId)!.status, 'pending');

    // 5. Regla global de p1 no fuga a evaluate({ authorizedProjectIds: [] }) ni a proyecto p2 ajeno
    const gRule = svc.decide({ suggestionId: multiId, action: 'dismiss-here', silenceScope: 'global', note: 'secreto p1' }, t0);
    assert.ok(gRule.silenceRule);
    const snapEmpty = svc.evaluate({ authorizedProjectIds: [] }, {}, '2026-12-02T20:10:00.000Z');
    assert.equal(snapEmpty.silenceRules.length, 0);
    const snapOther = svc.evaluate({ authorizedProjectIds: ['p2'] }, {}, '2026-12-02T20:10:00.000Z');
    assert.equal(snapOther.silenceRules.length, 0);

    // 6. projectId sucio ('p<1>') y IDs de observación vacíos no alcanzan umbral ni evaden identidad
    const dirtyAndEmpty = svc.evaluate(
      { authorizedProjectIds: ['p1'] },
      {
        glueCodeObservations: [
          { id: 'd1', projectId: 'p<1>', patternKey: 'dirty-pid', title: 'X', summary: 'Y' },
          { id: 'd2', projectId: 'p<1>', patternKey: 'dirty-pid', title: 'X', summary: 'Y' },
          { id: 'd3', projectId: 'p<1>', patternKey: 'dirty-pid', title: 'X', summary: 'Y' },
          { id: '', projectId: 'p1', patternKey: 'empty-id', title: 'E', summary: 'S' },
          { id: '  ', projectId: 'p1', patternKey: 'empty-id', title: 'E', summary: 'S' },
          { id: '\x00', projectId: 'p1', patternKey: 'empty-id', title: 'E', summary: 'S' },
        ],
      },
      '2026-12-02T20:15:00.000Z',
    );
    assert.equal(dirtyAndEmpty.suggestions.some(s => s.projectId.includes('<')), false);
    assert.equal(dirtyAndEmpty.suggestions.some(s => s.card.proposedCapability.name === 'E'), false);
  });
});
