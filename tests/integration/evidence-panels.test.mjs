import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Usa los controles y handlers reales del renderer; solo sustituye los hooks e IPC.
async function mount(file, component, api, props = {}, shallow = false) {
  const source = new URL('../../apps/desktop/src/renderer/' + file, import.meta.url);
  const state = [];
  let cursor = 0, first = true;
  const react = {
    createElement,
    useState(initial) {
      const index = cursor++;
      if (first) state[index] = initial;
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
    useRef(value) { return react.useState({ current: value })[0]; },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useEffect: fn => { if (first) queueMicrotask(fn); },
  };
  const feedback = {
    busy: false, setError: msg => { feedback.error = msg; }, setNotice: msg => { feedback.notice = msg; },
    async runAction(work, message) { await work(); if (message) feedback.setNotice(message); },
  };
  const arconte = { arconteHub: { getSnapshot: async () => ({ knownProjects: [{ id: 'p', name: 'Proyecto' }] }) }, ...api };
  // El panel y sus secciones (renderer/studios/**) se compilan con los mismos hooks e IPC simulados.
  const compileModule = moduleUrl => {
    const { code: compiled } = transformSync(readFileSync(moduleUrl, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
    const mod = { exports: {} };
    const req = createRequire(moduleUrl);
    const localLoad = name => {
      if (name === 'react') return react;
      // El renderer importa estos estilos por efecto lateral. Cargarlos como CSS
      // conserva el error si falta el archivo sin pasarlo al intérprete de JS.
      if ((name.startsWith('./') || name.startsWith('../')) && name.endsWith('.css')) {
        transformSync(readFileSync(new URL(name, moduleUrl), 'utf8'), { loader: 'css', sourcefile: name });
        return {};
      }
      if (name.endsWith('/governance-panel.tsx')) return { usePanelFeedback: () => feedback, errorText: err => err.message };
      if (name.endsWith('/use-live-announce.ts')) {
        return {
          useLiveAnnounce: () => true,
          readLiveAnnouncePreference: () => true,
          READING_PREFS_CHANGED_EVENT: 'arconte:reading-prefs-changed',
        };
      }
      if (name.startsWith('.') && name.endsWith('.tsx')) return compileModule(new URL(name, moduleUrl));
      return req(name);
    };
    new Function('module', 'exports', 'require', 'window', compiled)(mod, mod.exports, localLoad, { arconte });
    return mod.exports;
  };
  const exportsObj = compileModule(source);
  function render() {
    cursor = 0;
    const tree = exportsObj[component]({ active: true, ...props });
    if (shallow) { first = false; return tree.props; }
    const controls = new Map();
    function visit(node, form) {
      if (Array.isArray(node)) return node.forEach(child => visit(child, form));
      if (!node?.props) return;
      // Las secciones son componentes de función: se renderizan con el mismo estado simulado.
      if (typeof node.type === 'function') return visit(node.type(node.props), form);
      if (node.type === 'form') form = node.props;
      const props = node.props;
      for (const key of [props.id, props['data-testid']]) {
        if (key) controls.set(key, { props, form, element: node });
      }
      if (node.type === 'button' && typeof props.children === 'string') controls.set(props.children, { props, form });
      visit(props.children, form);
    }
    visit(tree);
    first = false;
    return controls;
  }
  render();
  await setImmediate();
  return { render, feedback, components: exportsObj };
}

async function exerciseForm(panel, button, fields, calls) {
  const get = key => panel.render().get(key);
  const change = (key, value) => get(key).props.onChange({ target: { value } });
  const submit = () => get(button).form.onSubmit({ preventDefault() {} });
  for (const key of Object.keys(fields)) assert.equal(get(key).props.value, '', key);
  for (const [key, value] of Object.entries(fields)) change(key, value);
  for (const [key, value] of Object.entries(fields)) {
    change(key, get(key).element.type === 'select' ? '' : '   ');
    assert.equal(get(button).props.disabled, true, key);
    submit();
    await setImmediate();
    assert.equal(calls.length, 0, key);
    change(key, value);
  }
  assert.equal(get(button).props.disabled, false);
  submit();
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(get(button).props.disabled, true);
  return calls[0];
}

test('la guía de calidad respeta el proyecto, enlaza los seis apartados y explica la evidencia pendiente', async () => {
  const qa = {
    plans: ['p', 'otro'].map(projectId => ({ id: projectId, projectId, criteria: [{ id: 'criterio' }] })),
    evidence: [{ planId: 'otro', runId: 'prueba-otra' }], coherenceReports: [], disagreements: [],
  };
  const api = {
    qaFactory: { getSnapshot: async () => qa },
    workQueue: { getSnapshot: async () => ({ items: [], restorePoints: [] }) },
  };
  const scoped = await mount('qa-queue-panel.tsx', 'QaQueuePanel', api, { fixedProjectId: 'p' });
  const global = await mount('qa-queue-panel.tsx', 'QaQueuePanel', api, { globalMode: true });
  const controls = scoped.render();
  const guide = controls.get('qa-guide').element;
  const html = renderToStaticMarkup(guide);
  assert.match(html, /Planes · 1/);
  assert.match(html, /Registros · 0/);
  const all = renderToStaticMarkup(global.render().get('qa-guide').element);
  assert.match(all, /Planes · 2/);
  assert.match(all, /Registros · 1/);
  const targets = [...html.matchAll(/aria-controls="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(targets).size, 6);
  for (const id of targets) assert.equal(controls.get(id).props.tabIndex, -1);
  assert.match(controls.get('qa-evidence-hint').props.children, /nombre único/);
  controls.get('qa-ev-run-id').props.onChange({ target: { value: 'prueba-01' } });
  assert.match(scoped.render().get('qa-evidence-hint').props.children, /versión o revisión/);
});

test('Conexiones descarta pruebas y modelos, incluso si responde tarde la prueba de la llave anterior', async () => {
  const pending = Promise.withResolvers();
  const snapshot = { connections: [{ id: 'uno', enabledModels: ['elegido'] }] };
  const ok = { ok: true, latencyMs: 10 };
  let delayed = false;
  const api = {
    getSnapshot: async () => snapshot, setKey: async () => snapshot, forgetKey: async () => snapshot,
    test: async () => delayed ? pending.promise : ok, discoverModels: async () => ({ ok: true, models: ['anterior'] }),
  };
  const { render } = await mount('teams/api-connections-panel.tsx', 'ApiConnectionsPanel', {}, { api }, true);
  await render().onTest('uno');
  await render().onDiscover('uno');
  assert.equal(render().testResults.uno.ok, true);
  assert.deepEqual(render().discovered.uno, ['anterior']);
  await render().onSetKey({ id: 'uno', sessionOnly: true });
  assert.equal(render().testResults.uno, undefined);
  assert.equal(render().discovered.uno, undefined);
  assert.deepEqual(render().snapshot.connections[0].enabledModels, ['elegido']);
  delayed = true;
  const waiting = render().onTest('uno');
  await render().onForgetKey('uno');
  pending.resolve(ok);
  await waiting;
  assert.equal(render().testResults.uno, undefined);
  assert.equal(render().notice, 'Llave olvidada.');
});

test('Cola global identifica el proyecto de cada informe y descarta una comprobación tardía', async () => {
  const pending = Promise.withResolvers();
  const projects = [{ id: 'p', name: 'Atlas' }, { id: 'q', name: 'Río' }];
  const qa = { plans: [], evidence: [], disagreements: [], coherenceReports: [
    { id: 'r', projectId: 'p', coherent: true, checkedFiles: 2, issues: [] },
  ] };
  const panel = await mount('qa-queue-panel.tsx', 'QaQueuePanel', {
    arconteHub: { getSnapshot: async () => ({ knownProjects: projects }) },
    qaFactory: { getSnapshot: async () => qa, checkDeliverableCoherence: () => pending.promise },
    workQueue: { getSnapshot: async () => ({ items: [], restorePoints: [] }) },
  }, { globalMode: true });
  const get = id => panel.render().get(id);
  const reports = () => renderToStaticMarkup(get('qa-coherence-list').element);
  assert.match(reports(), /Atlas · Coherente/);
  get('qa-check-coherence-btn').form.onSubmit({ preventDefault() {} });
  get('qa-project-select').props.onChange({ target: { value: 'q' } });
  pending.resolve({ report: qa.coherenceReports[0], snapshot: qa });
  await setImmediate();
  assert.doesNotMatch(reports(), /Atlas|Coherente/);
  assert.equal(panel.feedback.notice, '');
});

test('Calidad usa el registro exacto y solo permite resolver en el proyecto elegido', async () => {
  const calls = [];
  const projects = ['p', 'otro'].map(id => ({ id, name: 'Atlas' }));
  const qa = {
    plans: projects.map(({ id }) => ({ id, projectId: id, criteria: [{ id: 'criterio' }] })),
    evidence: ['p', 'otro', 'p', 'ausente'].map((planId, index) => ({
      id: 'ev-' + index, planId, criterionId: 'criterio', runId: 'prueba-01', snapshot: 'v1', outcome: 'passed',
    })),
    disagreements: projects.map(({ id }) => ({ id, projectId: id, status: 'open', claimA: {}, claimB: {} })),
    coherenceReports: [],
  };
  const panel = await mount('qa-queue-panel.tsx', 'QaQueuePanel', {
    arconteHub: { getSnapshot: async () => ({ knownProjects: projects }) },
    qaFactory: {
      getSnapshot: async () => qa,
      resolveDisagreementWithEvidence: async input => { calls.push(input); return { snapshot: qa }; },
    },
    workQueue: { getSnapshot: async () => ({ items: [], restorePoints: [] }) },
  }, { globalMode: true });
  const get = id => panel.render().get(id);
  const edit = (id, value) => get(id).props.onChange({ target: { value } });
  const options = () => renderToStaticMarkup(get('qa-resolve-run-id').element);
  assert.match(renderToStaticMarkup(get('qa-project-select').element), /Atlas · p.*Atlas · otro/);
  assert.match(options(), /Atlas · p · prueba-01.*ev-0.*ev-2/);
  assert.doesNotMatch(options(), /ev-1|ev-3/);
  assert.equal(get('qa-resolve-disagreement-p').props.disabled, true);
  edit('qa-resolve-run-id', 'ev-2');
  edit('qa-resolve-winner', 'B');
  edit('qa-resolve-summary', 'Registro correcto');
  assert.equal(get('qa-resolve-disagreement-p').props.disabled, false);
  assert.equal(get('qa-resolve-disagreement-otro').props.disabled, true);
  get('qa-resolve-disagreement-otro').props.onClick();
  assert.equal(calls.length, 0);
  get('qa-resolve-disagreement-p').props.onClick();
  await setImmediate();
  assert.deepEqual(calls, [{ disagreementId: 'p', evidenceId: 'ev-2', evidenceRunId: 'prueba-01',
    verifiedWinner: 'B', summary: 'Registro correcto' }]);
  edit('qa-resolve-run-id', 'ev-0');
  edit('qa-resolve-summary', 'Borrador');
  edit('qa-project-select', 'otro');
  assert.match(options(), /Atlas · otro · prueba-01.*ev-1/);
  assert.doesNotMatch(options(), /ev-0|ev-2|ev-3/);
  assert.equal(get('qa-resolve-run-id').props.value, '');
  assert.equal(get('qa-resolve-summary').props.value, '');
  assert.equal(get('qa-resolve-disagreement-otro').props.disabled, true);
});

test('QA exige los cinco datos del registro antes de enviar evidencia', async () => {
  const calls = [];
  const qa = { plans: [{ id: 'plan', criteria: [{ id: 'criterio' }] }], evidence: [], coherenceReports: [], disagreements: [] };
  const panel = await mount('qa-queue-panel.tsx', 'QaQueuePanel', {
    qaFactory: {
      getSnapshot: async () => qa,
      recordQaEvidence: async input => { calls.push(input); return { evidence: input, snapshot: qa }; },
    },
    workQueue: { getSnapshot: async () => ({ items: [], restorePoints: [] }) },
  });
  const record = await exerciseForm(panel, 'qa-record-evidence-btn', {
    'qa-ev-run-id': 'qa-observada', 'qa-ev-snapshot': 'a2fe928', 'qa-ev-command': 'node prueba.mjs',
    'qa-ev-excerpt': 'Faltó el archivo de entrada', 'qa-ev-outcome': 'failed',
  }, calls);
  assert.deepEqual(record, { planId: 'plan', criterionId: 'criterio', runId: 'qa-observada', snapshot: 'a2fe928',
    command: 'node prueba.mjs', outputExcerpt: 'Faltó el archivo de entrada', outcome: 'failed' });
});

test('el simulador distingue el historial global de cada proyecto y limita las revocaciones', async () => {
  const calls = [];
  const grants = ['global', 'p', 'otro', 'p', 'p'].map((projectId, i) => ({
    id: 'regla-' + i, projectId, agentId: 'codex', capability: 'file-read',
    status: i === 3 ? 'revoked' : 'active', pathScope: '/ruta-' + i,
    ...(i === 4 && { delegation: { accountKey: 'cuenta', projectRoot: '/p' } }),
  }));
  const panel = await mount('governance/policy.tsx', 'PolicyBrokerPanel', {
    policy: {
      getSnapshot: async () => ({ grants, workflows: [], quotas: [], auditLog: [] }),
      simulatePolicyChange: async input => {
        calls.push(input);
        return { ruleApplied: false, summary: 'Prueba', newlyAllowed: [], newlyDenied: [] };
      },
    },
  });
  const get = id => panel.render().get(id);
  const edit = (id, value) => get(id).props.onChange({ target: { value } });
  const options = () => renderToStaticMarkup(get('policy-sim-grant').element);
  edit('policy-sim-op', 'revoke');
  assert.match(renderToStaticMarkup(get('policy-sim-history').element), /identificador global/);
  assert.match(options(), /regla-0/);
  assert.doesNotMatch(options(), /regla-[1-4]/);
  edit('policy-project', ' p ');
  assert.match(options(), /regla-0.*regla-1.*ruta-1/);
  assert.doesNotMatch(options(), /regla-[2-4]/);
  edit('policy-sim-grant', 'regla-1');
  assert.equal(get('policy-simulate-btn').props.disabled, false);
  edit('policy-project', 'otro');
  assert.equal(get('policy-sim-grant').props.value, '');
  assert.equal(get('policy-simulate-btn').props.disabled, true);
  edit('policy-sim-grant', 'regla-1');
  get('policy-simulate-btn').props.onClick();
  assert.equal(calls.length, 0);
  edit('policy-sim-grant', 'regla-0');
  get('policy-simulate-btn').props.onClick();
  await setImmediate();
  assert.deepEqual(calls, [{ projectId: 'otro', operation: 'revoke', grantId: 'regla-0' }]);
});

test('permisos muestra el alcance efectivo y retira resultados al editar o conceder', async () => {
  const calls = [];
  const snapshot = { grants: [], workflows: [], quotas: [], auditLog: [] };
  const panel = await mount('governance/policy.tsx', 'PolicyBrokerPanel', {
    policy: {
      getSnapshot: async () => snapshot,
      evaluateAccess: async input => { calls.push(input); return { allowed: false, reason: 'Falta permiso' }; },
      simulatePolicyChange: async () => ({ ruleApplied: false, summary: 'Prueba', newlyAllowed: [], newlyDenied: [] }),
      grantPermission: async input => { calls.push(input); return snapshot; },
    },
  });
  const get = id => panel.render().get(id);
  const edit = (id, value) => get(id).props.onChange({ target: { value } });
  const click = async id => { get(id).props.onClick(); await setImmediate(); };
  const summary = () => renderToStaticMarkup(get('policy-scope-summary').element);
  assert.match(summary(), /Todos los proyectos/);
  edit('policy-project', '   ');
  assert.match(summary(), /Todos los proyectos/);
  await click('policy-eval-btn');
  assert.equal(calls[0].projectId, 'global');
  assert.ok(get('policy-eval-result'));
  edit('policy-agent', 'codex');
  assert.equal(get('policy-eval-result'), undefined);
  await click('policy-eval-btn');
  await click('policy-simulate-btn');
  assert.ok(get('policy-simulate-result'));
  edit('policy-sim-cap', 'network');
  assert.equal(get('policy-simulate-result'), undefined);
  assert.ok(get('policy-eval-result'));
  await click('policy-simulate-btn');
  edit('policy-project', ' p ');
  assert.match(summary(), /Solo este proyecto/);
  assert.equal(get('policy-eval-result'), undefined);
  assert.equal(get('policy-simulate-result'), undefined);
  await click('policy-eval-btn');
  await click('policy-simulate-btn');
  get('policy-grant-btn').form.onSubmit({ preventDefault() {} });
  await setImmediate();
  assert.deepEqual(calls.at(-1), { projectId: 'p', agentId: 'codex', capability: 'file-read' });
  assert.equal(get('policy-eval-result'), undefined);
  assert.equal(get('policy-simulate-result'), undefined);
});

test('cuotas exige proveedor, estado y procedencia introducidos por el usuario', async () => {
  const calls = [];
  const snapshot = { grants: [], workflows: [], quotas: [], auditLog: [] };
  const panel = await mount('governance/policy.tsx', 'PolicyBrokerPanel', {
    policy: {
      getSnapshot: async () => snapshot,
      recordQuotaObservation: async input => { calls.push(input); return snapshot; },
    },
  });
  const record = await exerciseForm(panel, 'quota-record-btn', {
    'quota-provider': 'codex', 'quota-state': 'exhausted', 'quota-prov': '  Recibo 47  ',
  }, calls);
  assert.deepEqual(record, { provider: 'codex', state: 'exhausted', provenance: 'Recibo 47' });
});

test('una demostración requiere título, procedencia, tipo y resumen observados', async () => {
  const calls = [];
  const snapshot = { assignments: [], demonstrations: [], profiles: [] };
  const panel = await mount('profiles-security-panel.tsx', 'ProfilesAndSecurityPanel', {
    profilesSecurity: {
      getSnapshot: async () => snapshot,
      recordDemonstration: async input => { calls.push(input); return { snapshot }; },
    },
  });
  const record = await exerciseForm(panel, 'profiles-record-demo-btn', {
    'demo-title': 'Revisión 47', 'demo-provenance': 'Sesión 12',
    'demo-step-kind': 'review-check', 'demo-step-summary': 'Inspeccionó el resultado',
  }, calls);
  assert.equal(record.title, 'Revisión 47');
  assert.equal(record.provenance, 'Sesión 12');
  assert.deepEqual(record.steps, [{ kind: 'review-check', summary: 'Inspeccionó el resultado' }]);
});

function workflowSnapshot(comparisons = []) {
  const stage = { id: 'review', agentId: 'codex', model: 'configurado', enabled: true };
  return { templates: [], runs: [], comparisons, egmRuns: [],
    egmPack: { standards: [], personas: [], defaultConfig: { standardId: 'feature-spec', personas: [], stages: [stage] } } };
}

// La revisión de diseño vive en «Producción y calidad» (proyecto fijado); la comparación, en FORJA.
const PRODUCTION = { mode: 'production', fixedProjectId: 'p', fixedProjectName: 'Proyecto' };
async function mountStudio(snapshot, listModels, runParallelComparison, props = PRODUCTION) {
  return mount('workflow-studio-panel.tsx', 'WorkflowStudioPanel', {
    codex: { listModels }, workflowStudio: { getSnapshot: async () => snapshot, runParallelComparison },
  }, props);
}

test('el catálogo solo ofrece modelos confirmados y comunica los fallos', async () => {
  const models = [{ id: 'confirmado', model: 'confirmado', displayName: 'Modelo confirmado' }];
  for (const listModels of [
    async () => { throw new Error('Catálogo inalcanzable'); },
    async () => ({ catalogError: 'Catálogo inalcanzable', models }),
    async () => ({ models: [] }),
  ]) {
    const panel = await mountStudio(workflowSnapshot(), listModels);
    const controls = panel.render();
    assert.ok(controls.has('egm-codex-catalog-error'), 'El fallo debe tener un aviso visible');
    const error = renderToStaticMarkup(controls.get('egm-codex-catalog-error').element);
    assert.match(error, /inalcanzable|sin modelos/i);
    const options = renderToStaticMarkup(controls.get('egm-stage-model-review').element);
    assert.doesNotMatch(options, /gpt-6\.2|value="confirmado"/);
    assert.match(options, /configurado.*sin verificar/i);
  }
  const panel = await mountStudio(workflowSnapshot(), async () => ({ models }));
  const controls = panel.render();
  assert.equal(controls.has('egm-codex-catalog-error'), false);
  assert.match(renderToStaticMarkup(controls.get('egm-stage-model-review').element), /Modelo confirmado/);
});

test('actualizar el catálogo descarta resultados antiguos y recupera solo las opciones confirmadas', async () => {
  const models = [{ id: 'vivo', model: 'vivo', displayName: 'Modelo actual' }];
  const delayed = Promise.withResolvers();
  const responses = [
    Promise.resolve({ models }), delayed.promise,
    Promise.resolve({ models: [], catalogError: 'Conexión perdida' }), Promise.resolve({ models }),
  ];
  const panel = await mountStudio(workflowSnapshot(), () => responses.shift());
  const refresh = () => panel.render().get('Actualizar').props.onClick();
  refresh();
  refresh();
  await setImmediate();
  delayed.resolve({ models });
  await setImmediate();
  const failed = panel.render();
  assert.equal(failed.get('egm-stage-model-review').props.disabled, true);
  assert.doesNotMatch(renderToStaticMarkup(failed.get('egm-stage-model-review').element), /Modelo actual/);
  assert.match(renderToStaticMarkup(failed.get('egm-codex-catalog-error').element), /Conexión perdida/);
  refresh();
  await setImmediate();
  const restored = panel.render();
  assert.equal(restored.has('egm-codex-catalog-error'), false);
  assert.match(renderToStaticMarkup(restored.get('egm-stage-model-review').element), /Modelo actual/);
});

const diff = { addedLines: 2, removedLines: 1, similarityRatio: 0, identical: false,
  onlyWhitespaceDiff: false, truncated: false, hunks: [] };

test('el resumen de diferencias anuncia el truncamiento solo cuando ocurre', async () => {
  const panel = await mountStudio(workflowSnapshot(), async () => ({ models: [] }), undefined, { mode: 'forge' });
  const renderDiff = truncated => renderToStaticMarkup(panel.components.StructuredDiffView({ diff: { ...diff, truncated } }));
  assert.match(renderDiff(true), /truncado/i);
  assert.doesNotMatch(renderDiff(false), /truncado/i);
});

test('la comparación muestra la procedencia y nunca anuncia completados de ejemplo o antiguos', async () => {
  const branch = { agentId: 'codex', outputSha256: '12345', status: 'completed' };
  for (const [executorKind, label] of [
    ['deterministic', /ejecutor determinista/i], [undefined, /sin ejecutor acreditado/i], ['external', /ejecutor externo/i],
  ]) {
    const comparison = {
      executorKind, id: 'c1', left: { ...branch, slot: 'A' }, right: { ...branch, slot: 'B' }, responseDiff: diff,
    };
    const snapshot = workflowSnapshot([comparison]);
    const panel = await mountStudio(snapshot, async () => ({ models: [] }), async () => ({ snapshot, comparison }), { mode: 'forge' });
    const controls = panel.render();
    const list = renderToStaticMarkup(controls.get('wfstudio-comparisons-list').element);
    assert.match(list, label);
    controls.get('wfstudio-compare-btn').form.onSubmit({ preventDefault() {} });
    await setImmediate();
    assert.match(panel.feedback.notice, label);
    if (executorKind !== 'external') assert.doesNotMatch(list + panel.feedback.notice, /completad|completed/i);
  }
});
