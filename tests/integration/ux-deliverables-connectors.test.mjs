import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import {
  editSelection, initialDraft, recoverDraft, rememberDraft,
} from '../../apps/desktop/src/renderer/studios/deliverables/editor-draft.ts';

test('Entregables: el cambio por líneas solo precarga la selección inclusiva y valida sus límites', () => {
  const text = 'una\r\ndos\r\ntres\r\n';
  const select = (start, end) => editSelection(text, { ...initialDraft, mode: 'patch-range', start, end });
  assert.equal(editSelection(text, initialDraft).text, text);
  assert.equal(select('1', '1').text, 'una');
  assert.equal(select('2', '3').text, 'dos\ntres');
  assert.equal(select('4', '4').text, '');
  for (const bounds of [['0', '1'], ['2', '1'], ['2', '5'], ['', '2'], ['1.5', '3']]) {
    assert.equal(select(...bounds).valid, false);
  }
  assert.equal(editSelection('', { ...initialDraft, mode: 'patch-range' }).valid, false);
});

test('Entregables: recuperar el borrador exige el mismo proyecto, archivo, versión y huella', () => {
  const file = { deliverable: { projectId: 'p', id: 'a', currentVersion: 1 }, currentDiskSha256: 'v1' };
  const draft = { ...initialDraft, mode: 'patch-range', start: '2', end: '3', text: 'cambio' };
  rememberDraft(file, draft);
  assert.deepEqual(recoverDraft(file), { draft, conflict: null });
  for (const changed of [{ projectId: 'q' }, { id: 'b' }]) {
    const other = { ...file, deliverable: { ...file.deliverable, ...changed } };
    assert.deepEqual(recoverDraft(other), { draft: initialDraft, conflict: null });
  }
  const newVersion = { ...file, deliverable: { ...file.deliverable, currentVersion: 2 } };
  for (const changed of [newVersion, { ...file, currentDiskSha256: 'new' }, { ...file, currentDiskSha256: null }]) {
    assert.deepEqual(recoverDraft(changed), { draft: initialDraft, conflict: draft });
  }
  rememberDraft(file, null);
  assert.deepEqual(recoverDraft(file), { draft: initialDraft, conflict: null });
});

// Ejecuta los manejadores reales con conectores locales simulados. No accede al
// almacén de credenciales, a proveedores, a la red ni a la ventana del usuario.
function drawer() {
  const url = new URL('../../apps/desktop/src/renderer/lienzo-connectors-drawer.tsx', import.meta.url);
  const source = transformSync(readFileSync(url, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
  const req = createRequire(url);
  const slots = [], calls = [], effects = [];
  let cursor;
  function effect(fn, deps) {
    const i = cursor++;
    if (slots[i] && deps.every((value, j) => slots[i][j] === value)) return;
    slots[i] = deps;
    effects.push(fn);
  }
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = value; }];
    },
    useRef: initial => hooks.useState({ current: initial })[0],
    useLayoutEffect: effect,
    useEffect: effect,
  };
  const api = {
    listConnectors: async () => ['elevenlabs', 'higgsfield', 'figma', 'canva'].map(provider => ({ provider, hasSecret: true })),
    synthesizeElevenLabsSpeech: async input => { calls.push(input); throw new Error('fallo de prueba'); },
    submitHiggsfieldVideoJob: async input => { calls.push(input); return { jobId: 'uno', status: 'queued' }; },
    deleteConnectorSecret: async provider => calls.push({ provider }),
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'window', source.code)(
    mod, mod.exports, name => name === 'react' ? hooks : req(name), { arconte: { lienzo: api } },
  );
  const doc = { id: 'doc', projectId: 'p', name: 'Borrador' };
  function render() {
    cursor = 0;
    const tree = mod.exports.LienzoConnectorsDrawer({ doc, onError: () => {}, busy: false });
    if (effects.length) {
      effects.splice(0).forEach(fn => fn());
      return render();
    }
    const fields = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      fields.push({ tag: node.type, ...node.props });
      visit(node.props.children);
    }
    visit(tree);
    return fields;
  }
  const get = key => render().find(el => [el.children, el.id, el.type, el.tag, el['aria-label']].includes(key));
  const click = key => get(key).onClick();
  const change = (key, value) => get(key).onChange({ target: { value, checked: value } });
  render();
  return { calls, doc, get, click, change, render };
}

test('LIENZO: cambio de voz, documento, proyecto o cuenta anula el consentimiento anterior', async () => {
  const { doc, click, get, change, render, calls } = drawer();
  await new Promise(resolve => setImmediate(resolve));
  function authorize() {
    click('Voz y sonido');
    change('lienzo-audio-prompt', 'Texto de prueba');
    change('checkbox', true);
    assert.equal(get('submit').disabled, false);
  }
  authorize();
  const voice = render().find(el => el.tag === 'input' && el.type === 'text');
  voice.onChange({ target: { value: 'otra-voz' } });
  assert.equal(get('checkbox').checked, false);
  change('checkbox', true);
  doc.id = 'otro';
  assert.equal(get('checkbox'), undefined);
  authorize();
  doc.projectId = 'otro-proyecto';
  assert.equal(get('checkbox'), undefined);
  authorize();
  click('Cambiar credencial de ElevenLabs');
  assert.equal(get('checkbox'), undefined);
  assert.ok(render().some(el => el.htmlFor === 'lienzo-secret-elevenlabs'));
  click('Quitar credencial de ElevenLabs');
  assert.equal(calls.length, 0);
  click('Confirmar y quitar');
  assert.deepEqual(calls, [{ provider: 'elevenlabs' }]);
});

test('LIENZO: cada envío consume un solo permiso, aun con doble clic o error del proveedor', async () => {
  const { calls, click, get, change } = drawer();
  await new Promise(resolve => setImmediate(resolve));
  for (const [label, field] of [['Voz y sonido', 'lienzo-audio-prompt'], ['Video con IA', 'lienzo-video-prompt']]) {
    click(label);
    change(field, 'Texto');
    change('checkbox', true);
    change(field, 'Texto actualizado');
    assert.equal(get('checkbox').checked, false);
    change('checkbox', true);
    const before = calls.length;
    const submit = get('form').onSubmit;
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, before + 1);
    assert.equal(get('checkbox').checked, false);
    assert.equal(get('submit').disabled, true);
  }
});
