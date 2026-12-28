import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';

// Ejecuta los handlers del panel y su IPC de entregables en memoria, con persistencia real.
function mountPanel(api, projects) {
  const panel = new URL('../../apps/desktop/src/renderer/deliverables-panel.tsx', import.meta.url);
  const state = [];
  let cursor, first = true, action;
  const react = {
    useState(initial) {
      const slot = cursor++;
      if (first) state[slot] = initial;
      return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
    },
    useRef(value) { return react.useState({ current: value })[0]; },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useEffect: fn => { if (first) queueMicrotask(fn); },
  };
  const feedback = { busy: false, error: null, setError: msg => assert.fail(msg), runAction: fn => { action = fn(); } };
  // El panel y sus secciones (renderer/studios/**) se compilan con los mismos hooks e IPC simulados.
  const compileModule = moduleUrl => {
    const { code: compiled } = transformSync(readFileSync(moduleUrl, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
    const mod = { exports: {} };
    const req = createRequire(moduleUrl);
    const localLoad = name => {
      if (name === 'react') return react;
      if (name.endsWith('/governance-panel.tsx')) return { usePanelFeedback: () => feedback };
      if (name.endsWith('/workflow-studio-panel.tsx')) return { StructuredDiffView: () => null };
      if (name.endsWith('/use-live-announce.ts')) {
        return { useLiveAnnounce: () => true, readLiveAnnouncePreference: () => true, READING_PREFS_CHANGED_EVENT: 'arconte:reading-prefs-changed' };
      }
      if (name.startsWith('.') && name.endsWith('.tsx')) return compileModule(new URL(name, moduleUrl));
      return req(name);
    };
    const evaluate = new Function('module', 'exports', 'require', 'window', compiled);
    evaluate(mod, mod.exports, localLoad, { arconte: { deliverables: api, arconteHub: { getSnapshot: async () => ({ knownProjects: projects }) } } });
    return mod.exports;
  };
  const panelExports = compileModule(panel);
  function render() {
    cursor = 0;
    const tree = panelExports.DeliverablesPanel({ active: true });
    const controls = new Map();
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      // Las secciones son componentes de función: se renderizan con el mismo estado simulado.
      if (typeof node.type === 'function') return visit(node.type(node.props));
      if (node.props['data-testid']) controls.set(node.props['data-testid'], node.props);
      visit(node.props.children);
    };
    visit(tree);
    first = false;
    return controls;
  }
  return { render, settled: () => action };
}

test('F4 reabre el editor, selecciona la métrica guardada y captura el resultado en el mismo ID', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-outcome-ui-'));
  t.after(() => { assert.equal(dirname(base), tmpdir()); rmSync(base, { recursive: true, force: true }); });
  const root = join(base, 'project'), data = join(base, 'data');
  mkdirSync(root); mkdirSync(data);
  const projects = [{ id: 'p1', root, name: 'Informe' }];
  const open = () => new DeliverablesService(data, { getProjects: () => projects });
  const service = open();
  const { deliverable } = await service.createDeliverable({ projectId: 'p1', title: 'Informe', relativePath: 'informe.md',
    content: 'Seguimiento local', provenance: { kind: 'user-authored', authority: 'local-authored', sourceNote: 'Inicial' } });
  const { outcome } = await service.recordOutcome({ deliverableId: deliverable.id, metricName: 'Espera', baselineValue: '45',
    targetValue: '30', checkDate: '2026-12-02', unit: 's' });
  const panel = mountPanel(open(), projects);
  panel.render();
  await new Promise(resolve => setImmediate(resolve));
  panel.render().get('deliverables-open-' + deliverable.id).onClick();
  await panel.settled();
  const change = (testId, value) => panel.render().get(testId).onChange({ target: { value } });
  change('deliv-outcome-select', '');
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  assert.equal(panel.render().get('deliv-outcome-date').value, today);
  change('deliv-outcome-select', outcome.id);
  assert.equal(panel.render().get('deliv-outcome-date').value, '2026-12-02');
  assert.equal(panel.render().get('deliv-outcome-baseline').value, '45');
  change('deliv-outcome-measured', '29');
  change('deliv-outcome-status', 'met');
  panel.render().get('deliv-outcome-save-btn').onClick();
  await panel.settled();
  const { outcomes } = (await open().getSnapshot('p1')).deliverables[0];
  assert.equal(outcomes.length, 1);
  assert.deepEqual([outcomes[0].id, outcomes[0].baselineValue, outcomes[0].targetValue, outcomes[0].measuredValue, outcomes[0].status],
    [outcome.id, '45', '30', '29', 'met']);
});
