import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

// Run the actual renderer controls and preload functions, with local state and IPC fixtures.
function load(relative, overrides, globals = {}) {
  const url = new URL(relative, import.meta.url);
  const require = createRequire(url);
  const code = transformSync(readFileSync(url, 'utf8'), {
    loader: relative.endsWith('tsx') ? 'tsx' : 'ts', jsx: 'automatic', format: 'cjs',
  }).code;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', 'window', 'document', code)(
    module, module.exports, name => overrides[name] ?? (
      name.startsWith('.') && name.endsWith('.tsx')
        ? load(new URL(name, url).href, overrides, globals)
        : require(name)
    ), globals.window, globals.document,
  );
  return module.exports;
}

function controls(tree, type) {
  const matches = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.type === type) matches.push(node.props);
    visit(node.props?.children);
  }
  visit(tree);
  return matches;
}

function renderer(view) {
  const state = [];
  let cursor = 0;
  const react = {
    createContext: () => ({}), useContext: () => view,
    useState(initial) {
      const index = cursor++;
      if (index >= state.length) state[index] = initial;
      return [state[index], value => { state[index] = value; }];
    },
  };
  const ui = load('../../apps/desktop/src/renderer/governance/quota-checkpoint.tsx', {
    react, '../ui/use-live-announce.ts': { useLiveAnnounce: () => true },
    './panel-feedback.ts': { errorText: String },
  });
  return (name, props = {}) => { cursor = 0; return ui[name](props); };
}

const idle = {
  phase: 'idle', coverage: { providers: [], complete: false }, backupId: null, remainingPercent: null, detail: '',
};

test('Continuidad exige confirmar de nuevo la cobertura si cambia una cuenta', async () => {
  const saved = [];
  const view = {
    snapshot: idle, error: '', busy: false,
    change: async op => { await op({ setCoverage: async input => saved.push(input) }); return true; },
  };
  const render = renderer(view);
  const form = () => render('QuotaCoveragePanel');
  const checkboxes = () => controls(form(), 'input');
  assert.match(renderToStaticMarkup(form()), /Cuota global desconocida/);
  assert.equal(checkboxes().every(item => !item.checked), true);
  assert.equal(checkboxes().at(-1).disabled, true);
  checkboxes()[0].onChange({ target: { checked: true } });
  checkboxes().at(-1).onChange({ target: { checked: true } });
  checkboxes()[3].onChange({ target: { checked: true } });
  assert.equal(checkboxes().at(-1).checked, false);
  checkboxes().at(-1).onChange({ target: { checked: true } });
  await controls(form(), 'form')[0].onSubmit({ preventDefault() {} });
  assert.deepEqual(saved, [{ providers: ['codex', 'other'], complete: true }]);
  view.snapshot = { ...idle, remainingPercent: 2.00001 };
  assert.match(renderToStaticMarkup(form()), /como máximo un 2\.01 %/);
});

test('Una cuenta cambiada se puede volver a vincular con saldo desconocido; la pausa bloquea el guardado', async () => {
  const coverage = { complete: true, providers: ['codex'] };
  const saved = [];
  const view = {
    snapshot: { ...idle, coverage }, error: '', busy: false,
    change: async op => { await op({ setCoverage: async input => saved.push(input) }); return true; },
  };
  const render = renderer(view);
  const panel = () => render('QuotaCoveragePanel');
  const submit = () => controls(panel(), 'form')[0].onSubmit({ preventDefault() {} });
  const button = () => controls(panel(), 'button')[0];
  const copy = renderToStaticMarkup(panel());
  assert.match(copy, /Ajustes.*Cuotas/);
  assert.match(copy, /Actualizar ahora/);
  assert.match(copy, /saldo adicional/);
  assert.match(copy, /El aviso está inactivo/);
  assert.equal(button().disabled, false);
  await submit();
  assert.deepEqual(saved, [coverage]);
  for (const phase of ['saving', 'paused', 'partial']) {
    view.snapshot = { ...view.snapshot, phase };
    assert.equal(button().disabled, true);
    await submit();
  }
  assert.equal(saved.length, 1);
  view.snapshot = { ...idle, coverage, remainingPercent: 25 };
  assert.equal(button().disabled, true);
  view.snapshot = { ...idle, coverage: { ...coverage, providers: ['antigravity'] } };
  assert.equal(button().disabled, true);
});

test('El aviso global conserva las acciones de una pausa parcial y consultar el estado no reenvía tareas', async () => {
  const calls = [];
  const view = {
    snapshot: idle, error: '', busy: false, refresh: () => calls.push('consulta'),
    change: async op => { await op({ retry: () => calls.push('reintento'), resume: () => calls.push('habilitar') }); return true; },
  };
  const render = renderer(view);
  const notice = () => render('QuotaCheckpointNotice', { onResume: () => calls.push('consultar espacio local') });
  const buttons = () => controls(notice(), 'button');
  assert.equal(notice(), null);
  view.snapshot = { ...idle, phase: 'saving', detail: 'Guardando la cola' };
  assert.deepEqual(buttons().map(button => button.children), ['Actualizar estado']);
  view.snapshot = { ...idle, phase: 'partial', detail: 'Un ejecutor sigue pendiente', backupId: 'copia-1' };
  view.error = 'Error de lectura temporal';
  assert.match(renderToStaticMarkup(notice()), /copia-1/);
  assert.match(renderToStaticMarkup(notice()), /Error de lectura temporal/);
  buttons()[0].onClick();
  assert.deepEqual(calls, ['consulta']);
  assert.deepEqual(buttons().map(button => button.children), ['Actualizar estado', 'Reintentar guardado', 'Habilitar trabajo']);
  await buttons()[2].onClick();
  assert.deepEqual(calls, ['consulta', 'habilitar', 'consultar espacio local']);
  view.snapshot = { ...view.snapshot, phase: 'paused' };
  assert.deepEqual(buttons().map(button => button.children), ['Actualizar estado', 'Habilitar trabajo']);
});

test('Una lectura antigua o fallida conserva el último checkpoint confirmado en pantalla', async () => {
  const states = [], effects = [];
  let cursor = 0, first = true;
  const old = Promise.withResolvers();
  let read = () => old.promise;
  const api = { getSnapshot: () => read(), retry: async () => ({ ...idle, phase: 'paused', backupId: 'copia-7' }) };
  const react = {
    createContext: () => ({ Provider: 'div' }),
    useState(initial) {
      const index = cursor++;
      if (first) states[index] = initial;
      return [states[index], value => { states[index] = value; }];
    },
    useRef(initial) { return react.useState({ current: initial })[0]; },
    useEffect(callback) { if (first) effects.push(callback); },
    useCallback(callback) { return callback; },
  };
  const document = new EventTarget(); document.visibilityState = 'visible';
  const window = Object.assign(new EventTarget(), {
    arconte: { quotaCheckpoint: api }, setTimeout: () => 1, clearTimeout: () => {},
  });
  const ui = load('../../apps/desktop/src/renderer/governance/quota-checkpoint.tsx', {
    react, '../ui/use-live-announce.ts': {}, './panel-feedback.ts': { errorText: err => err.message },
  }, { window, document });
  const render = () => {
    cursor = 0;
    const view = ui.QuotaCheckpointProvider({ children: null }).props.value;
    first = false;
    return view;
  };
  render();
  const stop = effects[0](); // First read is still in flight when the verified retry finishes.
  try {
    await render().change(current => current.retry());
    old.resolve(idle);
    await old.promise;
    assert.equal(render().snapshot.backupId, 'copia-7');
    read = async () => { throw new Error('Lectura pendiente'); };
    await render().refresh();
    assert.equal(render().snapshot.phase, 'paused');
    assert.equal(render().error, 'Lectura pendiente');
  } finally { stop(); }
});

test('El preload transmite por un canal separado las cuatro operaciones de cuota', async () => {
  const invocations = [];
  const { projectRecordsApi } = load('../../apps/desktop/src/main/preload/project-records.ts', {
    electron: { ipcRenderer: { invoke: async (...args) => { invocations.push(args); return idle; } } },
  });
  const api = projectRecordsApi.quotaCheckpoint;
  assert.deepEqual(Object.keys(api).sort(), ['getSnapshot', 'resume', 'retry', 'setCoverage']);
  const coverage = { complete: true, providers: ['claude-code'] };
  await api.getSnapshot(); await api.setCoverage(coverage); await api.retry(); await api.resume();
  const channel = desktopChannels.quotaCheckpoint;
  assert.deepEqual(invocations, [[channel, 'getSnapshot'], [channel, 'setCoverage', coverage], [channel, 'retry'], [channel, 'resume']]);
});
