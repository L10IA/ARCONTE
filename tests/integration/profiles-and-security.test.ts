import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  optimizationProfiles,
  ProfilesSecurityError,
} from '../../packages/contracts/src/profiles-and-security.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { ProfilesAndSecurityService } from '../../packages/core/src/profiles-and-security-service.ts';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

test('E10: perfiles configurables, demostraciones observadas fail-closed y persistencia en governance/profiles-security-v1.json', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e10-profiles-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });

    const service = new ProfilesAndSecurityService(dataRoot);
    assert.equal(service.statePath, join(dataRoot, 'governance', 'profiles-security-v1.json'));

    const initial = await service.getSnapshot();
    assert.deepEqual(
      initial.profiles.map(p => p.id),
      [...optimizationProfiles],
    );
    assert.equal(initial.assignments.length, 0);
    assert.equal(initial.demonstrations.length, 0);
    assert.equal(existsSync(service.statePath), false, 'getSnapshot sin estado previo no crea archivo en disco');

    // Asignar perfil 'science' a proyecto con reglas personalizadas
    const afterAssign = await service.assignProfile({
      projectId: 'proj-ciencia',
      profileId: 'science',
      customRules: ['Registrar semilla aleatoria en cada experimento'],
      updatedBy: 'usuario-local',
    });
    assert.equal(afterAssign.assignments.length, 1);
    assert.equal(afterAssign.assignments[0]!.profileId, 'science');
    assert.deepEqual(afterAssign.assignments[0]!.customRules, ['Registrar semilla aleatoria en cada experimento']);
    assert.equal(existsSync(service.statePath), true);

    // Validaciones de entrada
    await assert.rejects(
      () => service.assignProfile({ projectId: 'proj-ciencia', profileId: 'invalid-profile' as never }),
      (err: unknown) => err instanceof ProfilesSecurityError && err.code === 'invalid-input',
    );
    await assert.rejects(
      () =>
        service.recordDemonstration({
          projectId: 'proj-ciencia',
          title: 'Sin procedencia',
          provenance: '  ',
          steps: [{ kind: 'context-query', summary: 'Buscar resumen' }],
        }),
      (err: unknown) => err instanceof ProfilesSecurityError && err.code === 'invalid-input',
    );

    const inputHash = sha256('dataset-v1');
    const outputHash = sha256('report-v1');
    const demoRes = await service.recordDemonstration({
      projectId: 'proj-ciencia',
      title: 'Pipeline reproducible de analisis',
      provenance: 'session:antigravity-demo-01',
      reusableTemplate: true,
      steps: [
        {
          kind: 'context-query',
          summary: 'Consultar resumen historico de decisiones',
          targetRef: 'context-memory://proj-ciencia',
        },
        {
          kind: 'forge-capability',
          summary: 'Componer reporte PDF verificando hash',
          targetRef: 'docs/reporte.pdf',
          inputSha256: inputHash,
          outputSha256: outputHash,
        },
      ],
    });
    assert.equal(demoRes.demonstration.profileId, 'science');
    assert.equal(demoRes.demonstration.stepCount, 2);
    assert.equal(demoRes.demonstration.reusableTemplate, true);
    assert.equal(demoRes.demonstration.requiresExplicitReplayApproval, true);
    assert.equal(demoRes.demonstration.steps[1]!.inputSha256, inputHash);
    assert.equal(demoRes.demonstration.steps[1]!.outputSha256, outputHash);

    // Persistencia al reabrir desde disco
    const reopened = new ProfilesAndSecurityService(dataRoot);
    const snap = await reopened.getSnapshot();
    assert.equal(snap.assignments[0]!.profileId, 'science');
    assert.equal(snap.demonstrations.length, 1);
    assert.equal(snap.demonstrations[0]!.requiresExplicitReplayApproval, true);
    assert.equal(snap.demonstrations[0]!.payloadSha256, demoRes.demonstration.payloadSha256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E10: analyzeTokenEfficiency consume cuotas reales de PolicyBrokerService sin inventar contadores unreported/null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e10-efficiency-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });

    const policy = new PolicyBrokerService(dataRoot);
    await policy.recordQuotaObservation({
      provider: 'codex',
      state: 'unreported',
      provenance: 'codex-cli:no-token-counter',
    });
    await policy.recordQuotaObservation({
      provider: 'claude-code',
      state: 'active',
      provenance: 'claude-cli:session-usage',
      inputTokens: 1400,
      outputTokens: 350,
    });

    const service = new ProfilesAndSecurityService(dataRoot, { policyBroker: policy });
    await service.assignProfile({ projectId: 'proj-biz', profileId: 'business' });
    await service.recordDemonstration({
      projectId: 'proj-biz',
      title: 'Resumen ejecutivo semanal',
      provenance: 'demo:manual-01',
      reusableTemplate: true,
      steps: [{ kind: 'review-check', summary: 'Validar citas antes de entregar' }],
    });

    const repeatedPrompt = 'Analiza el archivo de arquitectura completo y resume los cambios pendientes de este modulo.';
    const oversizedPrompt = 'X'.repeat(13_500); // > 12_000 (umbral de perfil 'business')

    const report = await service.analyzeTokenEfficiency({
      projectId: 'proj-biz',
      runs: [
        { id: 'r1', projectId: 'proj-biz', provider: 'codex', promptText: repeatedPrompt, provenance: 'codex:run-1' },
        { id: 'r2', projectId: 'proj-biz', provider: 'codex', promptText: repeatedPrompt, provenance: 'codex:run-2' },
        {
          id: 'r3',
          projectId: 'proj-biz',
          provider: 'claude-code',
          promptText: oversizedPrompt,
          provenance: 'claude:run-3',
        },
      ],
    });

    assert.equal(report.profileId, 'business');
    assert.equal(report.totals.runsInspected, 3);
    assert.equal(report.totals.measuredPromptChars, repeatedPrompt.length * 2 + oversizedPrompt.length);
    assert.equal(report.totals.measurableRedundantChars, repeatedPrompt.length);
    assert.equal(report.totals.reportedInputTokens, 1400);
    assert.equal(report.totals.reportedOutputTokens, 350);

    const codexTel = report.telemetryByProvider.find(t => t.provider === 'codex')!;
    assert.equal(codexTel.telemetryStatus, 'unreported');
    assert.equal(codexTel.reportedInputTokens, null);
    assert.equal(codexTel.reportedOutputTokens, null);

    const claudeTel = report.telemetryByProvider.find(t => t.provider === 'claude-code')!;
    assert.equal(claudeTel.telemetryStatus, 'reported');
    assert.equal(claudeTel.reportedInputTokens, 1400);
    assert.equal(claudeTel.reportedOutputTokens, 350);

    const dupSuggestion = report.suggestions.find(s => s.kind === 'deduplicate-prompt');
    assert.ok(dupSuggestion);
    assert.equal(dupSuggestion.measuredCharsSaved, repeatedPrompt.length);
    assert.equal(dupSuggestion.measuredTokensSaved, null, 'No inventa tokens ahorrados cuando el run no reporto tokens');

    const trimSuggestion = report.suggestions.find(s => s.kind === 'trim-inline-context');
    assert.ok(trimSuggestion);
    assert.equal(trimSuggestion.measuredCharsSaved, 13_500 - 12_000);

    const missingSuggestion = report.suggestions.find(s => s.kind === 'missing-telemetry');
    assert.ok(missingSuggestion);
    assert.match(missingSuggestion.provenance, /codex-cli:no-token-counter/);

    assert.ok(report.suggestions.some(s => s.kind === 'reuse-demonstration'));

    // Caso 100% sin telemetria reportada: totals debe permanecer en null (nunca 0 inventado)
    const emptyPolicyRoot = join(root, 'data-unreported');
    mkdirSync(emptyPolicyRoot, { recursive: true });
    const unreportedPolicy = new PolicyBrokerService(emptyPolicyRoot);
    await unreportedPolicy.recordQuotaObservation({
      provider: 'codex',
      state: 'unreported',
      provenance: 'sin-telemetria',
    });
    const unreportedService = new ProfilesAndSecurityService(emptyPolicyRoot, { policyBroker: unreportedPolicy });
    const unreportedReport = await unreportedService.analyzeTokenEfficiency({
      runs: [{ id: 'r-only', projectId: 'p0', provider: 'codex', promptText: repeatedPrompt }],
    });
    assert.equal(unreportedReport.totals.reportedInputTokens, null);
    assert.equal(unreportedReport.totals.reportedOutputTokens, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E11: runSupplyChainAudit audita el checkout real de app-v8 en solo lectura y valida repos sinteticos limpios, sucios y symlinks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e11-audit-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new ProfilesAndSecurityService(dataRoot);

    // 1) Auditar el arbol real actual de app-v8
    let windowEventsServed = false;
    setImmediate(() => { windowEventsServed = true; });
    const realRepoAudit = await service.runSupplyChainAudit({ repoRoot: process.cwd() });
    assert.equal(windowEventsServed, true, 'Main debe atender eventos antes de terminar el recorrido del repositorio');
    assert.equal(realRepoAudit.readOnly, true);
    assert.equal(realRepoAudit.dependencies.packageJsonPresent, true);
    assert.equal(realRepoAudit.dependencies.lockfilePresent, true);
    assert.ok(realRepoAudit.dependencies.totalPackages > 0);
    assert.equal(realRepoAudit.dependencies.copyleftPackages.length, 0);
    assert.equal(realRepoAudit.dependencies.nonNpmRegistryUrls.length, 0);
    assert.equal(realRepoAudit.dependencies.missingIntegrityPackages.length, 0);
    assert.ok(realRepoAudit.dependencies.licenseCounts['MIT']! > 0);
    assert.ok(realRepoAudit.dependencies.declaredOverrides['minimatch@>=7.0.0 <11.0.25']);
    assert.ok(
      realRepoAudit.dependencies.overrideFindings.some(
        f => f.packageName === 'minimatch' && f.version === '11.0.25' && f.outsideOverrideRange === false,
      ),
    );
    assert.ok(
      realRepoAudit.dependencies.overrideFindings.some(
        f => f.packageName === 'minimatch' && f.version === '3.1.5' && f.outsideOverrideRange === true,
      ),
    );
    assert.equal(realRepoAudit.nsisReadiness.configPresent, true);
    assert.equal(realRepoAudit.nsisReadiness.signExecutable, false);
    assert.equal(realRepoAudit.nsisReadiness.allowElevation, false);
    assert.equal(realRepoAudit.nsisReadiness.publish, 'null');
    assert.equal(realRepoAudit.nsisReadiness.hasAfterPackHook, true);
    assert.equal(realRepoAudit.nsisReadiness.hasAfterSignHook, true);
    assert.equal(realRepoAudit.nsisReadiness.hasAfterAllArtifactBuildHook, true);
    assert.equal(realRepoAudit.secrets.clean, true);
    assert.deepEqual(realRepoAudit.secrets.hits, []);
    assert.equal(realRepoAudit.passed, true);
    assert.equal(realRepoAudit.nsisReadiness.readyForPublicRelease, false);

    // 2) Repo sintetico listo para release publico
    const cleanRepo = join(root, 'clean-release-repo');
    mkdirSync(join(cleanRepo, 'build'), { recursive: true });
    mkdirSync(join(cleanRepo, 'src'), { recursive: true });
    writeFileSync(
      join(cleanRepo, 'package.json'),
      JSON.stringify({ name: 'clean-app', version: '1.0.0', overrides: { foo: '1.2.3' } }, null, 2),
      'utf8',
    );
    writeFileSync(
      join(cleanRepo, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': { name: 'clean-app', version: '1.0.0' },
            'node_modules/foo': {
              version: '1.2.3',
              resolved: 'https://registry.npmjs.org/foo/-/foo-1.2.3.tgz',
              integrity: 'sha512-cleanhash==',
              license: 'MIT',
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    writeFileSync(
      join(cleanRepo, 'build', 'electron-builder.yml'),
      [
        'publish: null',
        'afterPack: build/after-pack.cjs',
        'afterSign: build/after-pack.cjs',
        'afterAllArtifactBuild: build/verify-installer-build.cjs',
        'win:',
        '  target: nsis',
        '  signExecutable: true',
        'nsis:',
        '  perMachine: false',
        '  allowElevation: false',
        '  packElevateHelper: false',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(cleanRepo, 'LICENSE'), 'MIT License\n', 'utf8');
    writeFileSync(join(cleanRepo, 'SECURITY.md'), '# Security\n', 'utf8');
    writeFileSync(join(cleanRepo, 'README.md'), '# Clean App\n', 'utf8');
    writeFileSync(join(cleanRepo, 'THIRD-PARTY-NOTICES.md'), '# Notices\n', 'utf8');
    writeFileSync(join(cleanRepo, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');

    const cleanAudit = await service.runSupplyChainAudit({ repoRoot: cleanRepo });
    assert.equal(cleanAudit.passed, true);
    assert.equal(cleanAudit.nsisReadiness.readyForPublicRelease, true);
    assert.deepEqual(cleanAudit.nsisReadiness.blockers, []);

    // 3) Repo sintetico con copyleft, URL externa, integridad faltante, secreto expuesto y allowElevation=true
    const dirtyRepo = join(root, 'dirty-repo');
    const outsideTarget = join(root, 'outside-symlink-target');
    mkdirSync(join(dirtyRepo, 'build'), { recursive: true });
    mkdirSync(join(dirtyRepo, 'src'), { recursive: true });
    mkdirSync(outsideTarget, { recursive: true });

    const fakeAwsSecret = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const fakePemHeader = '-----BEGIN ' + 'PRIVATE KEY-----';
    writeFileSync(join(outsideTarget, 'ignored.txt'), `${fakeAwsSecret}\n`, 'utf8');
    const dirtyJunction = join(dirtyRepo, 'linked-outside');
    symlinkSync(outsideTarget, dirtyJunction, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(dirtyJunction);

    writeFileSync(
      join(dirtyRepo, 'package.json'),
      JSON.stringify({ name: 'dirty-app', version: '0.1.0' }, null, 2),
      'utf8',
    );
    writeFileSync(
      join(dirtyRepo, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': { name: 'dirty-app', version: '0.1.0' },
            'node_modules/gpl-lib': {
              version: '2.0.0',
              resolved: 'http://mirror.inseguro.local/gpl-lib.tgz',
              license: 'GPL-3.0-only',
              hasInstallScript: true,
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    writeFileSync(
      join(dirtyRepo, 'build', 'electron-builder.yml'),
      ['publish: https://auto.example.com', 'win:', '  target: nsis', '  signExecutable: false', 'nsis:', '  allowElevation: true'].join('\n'),
      'utf8',
    );
    writeFileSync(join(dirtyRepo, 'src', 'leaked.ts'), `const k = "${fakeAwsSecret}";\nconst p = "${fakePemHeader}";\n`, 'utf8');

    const dirtyAudit = await service.runSupplyChainAudit({ repoRoot: dirtyRepo });
    assert.equal(dirtyAudit.passed, false);
    assert.equal(dirtyAudit.nsisReadiness.readyForPublicRelease, false);
    assert.equal(dirtyAudit.dependencies.copyleftPackages.length, 1);
    assert.equal(dirtyAudit.dependencies.nonNpmRegistryUrls.length, 1);
    assert.equal(dirtyAudit.dependencies.missingIntegrityPackages.length, 1);
    assert.equal(dirtyAudit.dependencies.installScriptPackages.length, 1);
    assert.equal(dirtyAudit.nsisReadiness.allowElevation, true);
    assert.equal(dirtyAudit.secrets.clean, false);
    assert.equal(dirtyAudit.secrets.hits.length, 2);
    assert.equal(
      dirtyAudit.secrets.hits.some(h => h.relativePath.includes('linked-outside')),
      false,
      'Los enlaces simbólicos/junctions no deben seguirse durante el escaneo',
    );

    // 4) Rechaza repoRoot relativo, inexistente o que sea un junction; persiste ultimo audit
    await assert.rejects(
      () => service.runSupplyChainAudit({ repoRoot: 'ruta/relativa' }),
      (err: unknown) => err instanceof ProfilesSecurityError && err.code === 'invalid-input',
    );
    await assert.rejects(
      () => service.runSupplyChainAudit({ repoRoot: join(root, 'no-existe') }),
      (err: unknown) => err instanceof ProfilesSecurityError && err.code === 'not-found',
    );
    const rootJunction = join(root, 'repo-junction');
    symlinkSync(cleanRepo, rootJunction, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(rootJunction);
    await assert.rejects(
      () => service.runSupplyChainAudit({ repoRoot: rootJunction }),
      (err: unknown) => err instanceof ProfilesSecurityError && err.code === 'unsafe-source',
    );

    const persistedSnap = await new ProfilesAndSecurityService(dataRoot).getSnapshot();
    assert.ok(persistedSnap.lastSupplyChainAudit);
    assert.equal(persistedSnap.lastSupplyChainAudit.repoRoot, dirtyRepo);
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore cleanup errors */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
