import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ForgeSuggestionsService } from '../../packages/core/src/forge-suggestions-service.ts';
import { createForgeSuggestionsHandler } from '../../apps/desktop/src/main/governance/forge-suggestions-handler.ts';
import type { ForgeSuggestionDecisionResult, ForgeSuggestionsSnapshot } from '../../packages/contracts/src/forge-suggestions.ts';

const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, renderer), 'utf8');

test('navegación FORJA anuncia el conteo, adapta badge móvil y respeta movimiento reducido sin anulación oscura', () => {
  const main = read('main.tsx');
  assert.match(main, /forgeSuggestions\?\.listPending\(\)/);
  assert.match(main, /is-hot/);
  assert.match(main, /data-testid="nav-forge-badge"/);
  assert.match(main, /data-pending-suggestions=\{forgePendingCount/);
  assert.match(main, /FORJA · 1 propuesta pendiente/);
  assert.match(main, /FORJA · \$\{forgePendingCount\} propuestas pendientes/);
  assert.match(main, /FORJA · Capacidades locales/);
  assert.match(main, /onPendingSuggestionsChange=\{onPendingSuggestionsChange\}/);

  const css = read('style.css');
  assert.match(css, /\.module-brand-button\.is-hot/);
  assert.doesNotMatch(css, /:root\[data-theme="dark"\]\s+\.module-brand-button\.is-hot/);
  assert.match(css, /\.forge-hot-badge/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*?\.module-brand-button\.is-hot\s*\{\s*animation: none/);
  assert.match(css, /max-width:\s*640px[\s\S]*?\.forge-hot-badge\s*\{\s*position:\s*static/);

  const forgeCss = read('forge-workspace.css');
  assert.match(forgeCss, /\.forge-suggestions-error\s*\{\s*color:\s*var\(--danger\)/);

  const ws = read('forge-workspace.tsx');
  assert.match(ws, /<ForgeSuggestionsSection/);
  // «Crear en FORJA» elige el proyecto y lleva la propuesta al cuadro de arriba.
  assert.match(ws, /onCreate=\{\(projectId, need\) => \{[\s\S]*?setIsolatedProjectId\(projectId\);\s*setAsk\(\{ seq: Date\.now\(\), text: need \}\);/);
});

test('servicio, handler, alcance multiproyecto y tarjetas SSR con reglas silenciadas y reintento', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forja-rojo-vivo-'));
  try {
    const service = new ForgeSuggestionsService(root);
    const observations = Array.from({ length: 3 }, (_, i) => ['csv', 'pdf', 'units'].map(patternKey => ({
      id: `${patternKey}-${i}`, projectId: 'project-a', patternKey, title: patternKey, summary: `Normalizar ${patternKey}`, fileRefs: [`src/${patternKey}.ts`], estimatedStepsSaved: 2,
    }))).flat();
    const handler = createForgeSuggestionsHandler(service, () => ['project-a', 'project-b'], async ids => ({
      glueCodeObservations: ids.includes('project-a') ? observations : [],
    }));
    const evalA = await handler('evaluateAuthorized', { authorizedProjectIds: ['project-a'] }) as ForgeSuggestionsSnapshot;
    assert.equal(evalA.pendingCount, 3);

    // Evaluar solo project-b no debe perder las propuestas previas de project-a en snapshot global.
    const evalB = await handler('evaluateAuthorized', { authorizedProjectIds: ['project-b'] }) as ForgeSuggestionsSnapshot;
    assert.equal(evalB.pendingCount, 0);
    const globalAfterB = await handler('getSnapshot') as ForgeSuggestionsSnapshot;
    assert.equal(globalAfterB.pendingCount, 3);

    const source = new URL('studios/forge/ForgeSuggestionsSection.tsx', renderer);
    const { code } = transformSync(readFileSync(source, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
    const mod = { exports: {} as Record<string, ComponentType<Record<string, unknown>>> };
    new Function('module', 'exports', 'require', code)(mod, mod.exports, createRequire(source));
    const noop = () => {};

    const retryHtml = renderToStaticMarkup(createElement(mod.exports.ForgeSuggestionsView!, {
      projects: [{ id: 'project-a', name: 'Proyecto Alfa' }], snapshot: null, authorized: [], setAuthorized: noop,
      allowQaFailures: false, setAllowQaFailures: noop, allowArtifactReuse: false, setAllowArtifactReuse: noop,
      allowImportedSessions: false, setAllowImportedSessions: noop, busy: true, canRetry: true,
      error: 'No se pudieron cargar las sugerencias.', reload: noop, evaluate: noop, decide: noop, unsilence: noop,
    }));
    assert.match(retryHtml, /Reintentar carga/);
    assert.match(retryHtml, /role="alert"/);

    const [a, b, c] = globalAfterB.suggestions;
    const created = await handler('decide', { suggestionId: a!.suggestionId, action: 'create-in-forge' }) as ForgeSuggestionDecisionResult;
    assert.equal(created.snapshot.pendingCount, 2);
    const postponed = await handler('decide', { suggestionId: b!.suggestionId, action: 'postpone', postponeHours: 24 }) as ForgeSuggestionDecisionResult;
    assert.equal(postponed.snapshot.pendingCount, 1);
    const dismissed = await handler('decide', { suggestionId: c!.suggestionId, action: 'dismiss-here', silenceScope: 'project' }) as ForgeSuggestionDecisionResult;
    assert.equal(dismissed.snapshot.pendingCount, 0);
    assert.equal(dismissed.silenceRule?.scope, 'project');

    const populatedSnap = await handler('getSnapshot') as ForgeSuggestionsSnapshot;
    const htmlWithSilence = renderToStaticMarkup(createElement(mod.exports.ForgeSuggestionsView!, {
      projects: [{ id: 'project-a', name: 'Proyecto Alfa' }],
      snapshot: { ...globalAfterB, silenceRules: populatedSnap.silenceRules },
      authorized: ['project-a'], setAuthorized: noop,
      allowQaFailures: false, setAllowQaFailures: noop, allowArtifactReuse: false, setAllowArtifactReuse: noop,
      allowImportedSessions: false, setAllowImportedSessions: noop, busy: false, canRetry: false,
      error: '', reload: noop, evaluate: noop, decide: noop, unsilence: noop,
    }));
    for (const label of [
      'Proyecto Alfa',
      'Evaluar proyectos autorizados',
      'Crear en FORJA',
      'Posponer',
      'No sugerir esto aquí',
      'Fallos de QA',
      'Reutilización de artefactos',
      'Sesiones importadas',
      'Reglas silenciadas (1)',
      'Reactivar sugerencia',
    ]) {
      assert.ok(htmlWithSilence.includes(label), label);
    }
    assert.match(htmlWithSilence, /type="checkbox"[^>]*checked/);
    assert.doesNotMatch(htmlWithSilence, /Proyecto Alfa \(project-a\)|<form\b/);
    assert.match(htmlWithSilence, /src\/csv\.ts/);
    assert.match(htmlWithSilence, /Elevación de privilegios: false/);
    assert.match(htmlWithSilence, /control de energía: false/);
    assert.match(htmlWithSilence, /renderer privilegiado: false/);

    const component = read('studios/forge/ForgeSuggestionsSection.tsx');
    assert.doesNotMatch(component, /\{p\.name\} \(\{p\.id\}\)|<form\b/);
    assert.match(component, /await api\.evaluateAuthorized\(/);
    assert.match(component, /return api\.getSnapshot\(\)/);

    const restored = await handler('unsilence', dismissed.silenceRule!.ruleId) as ForgeSuggestionsSnapshot;
    assert.equal(restored.pendingCount, 1);
    assert.equal((await handler('listPending') as unknown[]).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
