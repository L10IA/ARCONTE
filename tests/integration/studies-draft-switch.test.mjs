import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { transformSync } from 'esbuild';

const settled = () => new Promise(resolve => setImmediate(resolve));

// Perfila las respuestas tardías del IPC sin abrir una ventana ni un proyecto real.
function mount(path, name, props, arconte) {
  const url = new URL('../../apps/desktop/src/renderer/studios/' + path, import.meta.url);
  const { code } = transformSync(readFileSync(url, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
  const require = createRequire(url);
  const slots = [];
  let index = 0;
  let first = true;
  const react = {
    useState(initial) {
      const i = index++;
      if (first) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], change => { slots[i] = typeof change === 'function' ? change(slots[i]) : change; }];
    },
    useRef: current => react.useState({ current })[0],
    useCallback: fn => fn,
    useEffect: fn => { if (first) queueMicrotask(fn); },
  };
  const mod = { exports: {} };
  const dependency = key => key === 'react' ? react : key.endsWith('.css') ? {} : require(key);
  new Function('module', 'exports', 'require', 'window', code)(mod, mod.exports, dependency, { arconte });
  return () => {
    index = 0;
    const fields = {};
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      const p = node.props;
      const key = p['data-testid'] ?? p.id;
      if (key) fields[key] = p;
      if (node.type === 'button' && typeof p.children === 'string') fields[p.children] = p;
      visit(p.children);
    };
    visit(mod.exports[name]({ ...props, active: true }));
    first = false;
    return fields;
  };
}

test('Editor protege el contenido y el resumen mientras guarda y al sustituir el archivo abierto', async () => {
  const saving = Promise.withResolvers();
  const opening = Promise.withResolvers();
  const version = { relativePath: 'a.md', format: 'markdown', content: 'primero', validation: { valid: true, issues: [] } };
  const render = mount('project-editor/ProjectEditorPanel.tsx', 'ProjectEditorPanel',
    { projectId: 'demo', projectName: 'Ejemplo' }, {
      projectEditor: {
        openDocument: async ({ relativePath }) => relativePath === 'a.md' ? version : opening.promise,
        listHistory: async () => [],
        saveDocument: async () => saving.promise,
      },
    });
  const submit = file => {
    render()['project-editor-path'].onChange({ target: { value: file } });
    render()['project-editor-open-form'].onSubmit({ preventDefault() {} });
  };
  submit('a.md');
  await settled();
  render()['project-editor-textarea'].onChange({ target: { value: 'editado' } });
  render()['project-editor-save'].onClick();
  assert.equal(render()['project-editor-textarea'].readOnly, true);
  assert.equal(render()['project-editor-summary'].readOnly, true);
  saving.resolve({ document: { ...version, content: 'editado' } });
  await settled();
  assert.equal(render()['project-editor-textarea'].readOnly, false);
  submit('b.md');
  assert.equal(render()['project-editor-textarea'].readOnly, true);
  assert.equal(render()['project-editor-summary'].readOnly, true);
  opening.resolve({ ...version, relativePath: 'b.md', content: 'segundo' });
  await settled();
  assert.equal(render()['project-editor-textarea'].value, 'segundo');
  assert.equal(render()['project-editor-textarea'].readOnly, false);
});

test('Cuaderno separa los borradores de pruebas homónimas y descarta comparaciones al registrar datos', async () => {
  const projects = [{ id: 'p1', name: 'Uno' }, { id: 'p2', name: 'Dos' }];
  const experiments = projects.map(p => ({ title: 'Mismo título', projectId: p.id, experimentId: 'test-' + p.id,
    transformations: [], datasets: [], results: [] }));
  const comparing = Promise.withResolvers();
  let saved;
  const render = mount('research/ResearchExperimentSection.tsx', 'ResearchExperimentSection', { projects }, {
    researchExperiment: {
      getSnapshot: async () => ({ experiments }),
      compareExperiments: () => comparing.promise,
      recordResult: async value => { saved = value; },
    },
  });
  const change = (key, value) => render()['research-' + key].onChange({ target: { value } });
  render();
  await settled();
  change('active', 'test-p1');
  change('dataset-path', 'data/a.csv');
  change('step-inputs', 'a'.repeat(64));
  change('notes', 'Nota de A');
  change('verdict', 'supported');
  change('metrics', '{"f1":0.8}');
  change('active', 'test-p2');
  assert.equal(render()['research-active-target'].children[0].props.children, 'Dos · Mismo título');
  assert.equal(render()['research-dataset-path'].value, '');
  assert.equal(render()['research-step-inputs'].value, '');
  assert.equal(render()['research-notes'].value, '');
  assert.equal(render()['research-verdict'].value, 'pending');
  assert.equal(render()['Registrar resultado'].disabled, true);
  change('active', 'test-p1');
  assert.equal(render()['research-notes'].value, 'Nota de A');
  change('compare-a', 'test-p1');
  change('compare-b', 'test-p2');
  render()['research-exp-compare-btn'].onClick();
  assert.equal(render()['research-active'].disabled, true);
  assert.equal(render()['research-compare-a'].disabled, true);
  assert.equal(render()['research-compare-b'].disabled, true);
  comparing.resolve({});
  await settled();
  assert.ok(render()['research-comparison-result']);
  render()['Registrar resultado'].onClick();
  await settled();
  assert.equal(saved.experimentId, 'test-p1');
  assert.deepEqual(saved.metrics, { f1: 0.8 });
  assert.equal(render()['research-comparison-result'], undefined);
});
