import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { rendererLoader } from './renderer-loader.ts';
import type { ApplyLienzoOperationsInput, LienzoDocumentRefInput } from '../../packages/contracts/src/lienzo.ts';
import type { VisualImageAsset, VisualStudioSnapshot } from '../../packages/contracts/src/visual-studio.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';

// Se ejecutan los componentes y sus callbacks en memoria. Solo se simula el
// ciclo de hooks; las lecturas y operaciones del documento usan LienzoService.
type Slot = { value?: any; setter?: (next: any) => void; deps?: readonly unknown[]; cleanup?: () => void };
type Element = { type: string | { name?: string }; props: Record<string, any> };
let rendering: HookView;
const sameDeps = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
  !!a && !!b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));

class HookView {
  slots: Slot[] = [];
  cursor = 0;
  effects: Array<() => void> = [];
  dirty = false;
  mounted = true;
  tree: unknown;
  readonly component: () => unknown;
  constructor(component: () => unknown) { this.component = component; }
  slot() { return this.slots[this.cursor++] ??= {}; }
  render() {
    this.cursor = 0;
    this.dirty = false;
    rendering = this;
    this.tree = this.component();
    for (const effect of this.effects.splice(0)) effect();
  }
  async settle() {
    for (let turn = 0; turn < 25; turn++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (!this.dirty || !this.mounted) return;
      this.render();
    }
    assert.fail('El componente no se estabilizó.');
  }
  unmount() {
    this.mounted = false;
    for (const slot of this.slots) { slot.cleanup?.(); slot.cleanup = undefined; }
  }
  find(predicate: (element: Element) => boolean): Element {
    function visit(value: unknown): Element | undefined {
      if (Array.isArray(value)) return value.map(visit).find(Boolean);
      if (!value || typeof value !== 'object' || !('props' in value)) return;
      const element = value as Element;
      return predicate(element) ? element : visit(element.props.children);
    }
    const found = visit(this.tree);
    assert.ok(found, 'No se encontró el elemento de LIENZO.');
    return found;
  }
  componentProps(name: string) { return this.find(e => typeof e.type !== 'string' && e.type.name === name).props; }
  button(text: string) { return this.find(e => e.type === 'button' && String(e.props.children).includes(text)).props; }
  notice() { return this.find(e => e.props.role === 'status').props.children as string; }
}

const globals = globalThis as Record<string, unknown>;
globals.lienzoGenerationHooks = {
  useState(initial: unknown) {
    const view = rendering;
    const slot = view.slot();
    if (!('value' in slot)) slot.value = typeof initial === 'function' ? initial() : initial;
    const set = (next: any) => {
      if (!view.mounted) return;
      const value = typeof next === 'function' ? next(slot.value) : next;
      if (!Object.is(value, slot.value)) { slot.value = value; view.dirty = true; }
    };
    // React conserva la identidad del setter entre renders.
    slot.setter ??= set;
    return [slot.value, slot.setter];
  },
  useId() { return rendering.slot().value ??= 'prueba-' + rendering.cursor; },
  useRef(initial: unknown) { const slot = rendering.slot(); return slot.value ??= { current: initial }; },
  useMemo(factory: () => unknown, deps?: readonly unknown[]) {
    const slot = rendering.slot();
    if (!sameDeps(slot.deps, deps)) { slot.value = factory(); slot.deps = deps; }
    return slot.value;
  },
  useCallback(callback: unknown, deps?: readonly unknown[]) {
    const slot = rendering.slot();
    if (!sameDeps(slot.deps, deps)) { slot.value = callback; slot.deps = deps; }
    return slot.value;
  },
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
    const slot = rendering.slot();
    if (sameDeps(slot.deps, deps)) return;
    rendering.effects.push(() => { slot.cleanup?.(); slot.deps = deps; slot.cleanup = effect() || undefined; });
  },
};
const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react' && context.parentURL?.startsWith(renderer.href)) {
      const actual = next(specifier, context);
      return {
        url: 'data:text/javascript,' + encodeURIComponent(`export * from ${JSON.stringify(actual.url)}; export const {useId,useState,useRef,useMemo,useCallback,useEffect}=globalThis.lienzoGenerationHooks;`),
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
  load: rendererLoader(renderer),
});
test.after(() => { hooks.deregister(); delete globals.lienzoGenerationHooks; });
const { LienzoWorkspace } = await import('../../apps/desktop/src/renderer/lienzo-workspace.tsx');
const { VisualStudioPanel } = await import('../../apps/desktop/src/renderer/visual-studio-panel.tsx');

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-generation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = new LienzoService(root);
  const doc = await service.createDocument({ projectId: 'p', name: 'Maqueta' });
  const asset: VisualImageAsset = {
    id: 'asset', projectId: 'p', assetKey: 'imagen', relativePath: 'assets/imagen.png', currentVersion: 1,
    currentSha256: 'a'.repeat(64), format: 'png', width: 200, height: 100, sizeBytes: 100, hasAlpha: false,
    versions: [], createdAt: '2026-12-04T12:00:00Z', updatedAt: '2026-12-04T12:00:00Z',
  };
  const snapshot: VisualStudioSnapshot = {
    schemaVersion: 1, statePath: 'visual-studio-v1.json', updatedAt: null,
    delegatedImageGenerationStatus: { status: 'unavailable', reason: 'Prueba sin generación remota', usesBilledApi: false },
    assets: [], annotations: [], audits: [],
  };
  const project = { id: 'p', name: 'Proyecto', root };
  const calls: ApplyLienzoOperationsInput[] = [];
  const api = {
    listDocuments: (pid: string) => service.listDocuments(pid),
    getDocument: (ref: LienzoDocumentRefInput) => service.getDocument(ref.projectId, ref.documentId),
    applyOperations: (input: ApplyLienzoOperationsInput) => { calls.push(input); return service.applyOperations(input); },
    onChanged: () => () => {},
  };
  const previousWindow = globals.window;
  // La maqueta, la galería y su generador viven en LIENZO 1.0, que se elige por proyecto.
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => key === 'arconte.lienzo.version.p' ? '1.0' : null, setItem() {} } });
  t.after(() => { if (storage) Object.defineProperty(globalThis, 'localStorage', storage); else delete globals.localStorage; });
  globals.window = { arconte: {
    lienzo: api, acp: { snapshot: async () => ({ projects: [project] }) },
    arconteHub: { getSnapshot: async () => ({ knownProjects: [project, { ...project, id: 'q', name: 'Otro proyecto' }] }) },
    visualStudio: { getSnapshot: async () => snapshot },
  } };
  t.after(() => { if (previousWindow === undefined) delete globals.window; else globals.window = previousWindow; });
  let active = true;
  type ChatProps = Parameters<NonNullable<Parameters<typeof LienzoWorkspace>[0]['renderChat']>>[0];
  let chat: ChatProps | undefined;
  const view = new HookView(() => LienzoWorkspace({ active, renderChat: props => { chat = props; return null; } }));
  t.after(() => view.unmount());
  view.render();
  await view.settle();
  const start = async () => {
    view.componentProps('LienzoInsertBar').showGenerator();
    await view.settle();
    return view.componentProps('VisualStudioPanel').onGeneratedForLienzo as (asset: VisualImageAsset, viewIsCurrent: boolean) => void;
  };
  return { service, doc, asset, api, calls, snapshot, view, start, chat: () => chat!, deactivate: () => { active = false; view.render(); } };
}

test('LIENZO conserva la revisión aprobada en el chat y descarta la propuesta si cambió el documento abierto', async t => {
  const { chat, doc, calls, view } = await setup(t);
  const { apply } = chat();
  const operations = [{ type: 'update-frame' as const, frameId: doc.frames[0]!.id, patch: { name: 'Mi portada' } }];
  await apply(operations, doc.revision);
  await view.settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.actor, 'user');
  assert.equal(calls[0]?.expectedRevision, doc.revision);
  assert.equal(chat().doc.frames[0]?.name, 'Mi portada');
  await assert.rejects(apply(operations, doc.revision), /cambió/);
  assert.equal(calls.length, 1, 'no vuelve a escribir si la propuesta quedó obsoleta');
});

test('L1b: una generación vigente se inserta en su marco con el documento releído', async t => {
  const { service, doc, asset, calls, view, start } = await setup(t);
  const generated = await start();
  await service.applyOperations({ projectId: 'p', documentId: doc.id, operations: [
    { type: 'update-frame', frameId: doc.frames[0]!.id, patch: { x: 500 } },
  ] });
  generated(asset, true);
  await view.settle();
  const current = await service.getDocument('p', doc.id);
  assert.equal(calls.length, 1);
  assert.equal(current.nodes[0]?.frameId, doc.frames[0]!.id);
  assert.ok(current.nodes[0]!.x >= 500, 'usa la posición actual del marco');
});

for (const exit of ['mesa', 'código', 'inactivo', 'desmontado'] as const) {
  test(`L1b: el resultado tardío tras salir (${exit}) queda en galería sin insertar`, async t => {
    const { service, doc, asset, calls, view, start, deactivate } = await setup(t);
    const generated = await start();
    if (exit === 'mesa') view.button('Maqueta').onClick();
    if (exit === 'código') view.button('Código y vista previa').onClick();
    if (exit === 'inactivo') deactivate();
    if (exit === 'desmontado') view.unmount();
    await view.settle();
    generated(asset, true);
    await view.settle();
    assert.equal(calls.length, 0);
    assert.equal((await service.getDocument('p', doc.id)).nodes.length, 0);
    if (exit !== 'desmontado') assert.match(view.notice(), /galería.*No se insertó/);
  });
}

test('L1b: salir y abrir otra intención no reactiva el resultado anterior', async t => {
  const { asset, calls, view, start } = await setup(t);
  const stale = await start();
  view.button('Maqueta').onClick();
  await view.settle();
  const current = await start();
  stale(asset, true);
  await view.settle();
  assert.equal(calls.length, 0);
  current(asset, true);
  await view.settle();
  assert.equal(calls.length, 1, 'el resultado anterior no borra la intención nueva');
});

test('L1b: borrar el marco durante la generación conserva el resultado en galería', async t => {
  const { service, doc, asset, calls, view, start } = await setup(t);
  const generated = await start();
  await service.applyOperations({ projectId: 'p', documentId: doc.id, operations: [{ type: 'delete-frame', frameId: doc.frames[0]!.id }] });
  generated(asset, true);
  await view.settle();
  assert.equal(calls.length, 0);
  assert.match(view.notice(), /galería.*No se insertó/);
});

test('L1b: salir mientras se relee el documento también revoca la inserción', async t => {
  const { service, doc, asset, api, calls, view, start } = await setup(t);
  const generated = await start();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.getDocument>>>();
  api.getDocument = () => pending.promise;
  generated(asset, true);
  view.button('Maqueta').onClick();
  await view.settle();
  pending.resolve(await service.getDocument('p', doc.id));
  await view.settle();
  assert.equal(calls.length, 0);
  assert.match(view.notice(), /galería.*No se insertó/);
});

for (const generator of ['CodexImageGeneratorSection', 'ApiImageGeneratorSection']) {
  for (const exit of ['desmontado', 'otro-proyecto']) {
  test(`L1b: el puente de ${generator} conserva el aviso tras ${exit} sin insertar`, async t => {
    const { asset, calls, snapshot, view, start } = await setup(t);
    const generated = await start();
    const panel = new HookView(() => VisualStudioPanel({ active: true, initialProjectId: 'p', onGeneratedForLienzo: generated }));
    t.after(() => panel.unmount());
    panel.render();
    await panel.settle();
    const retained = panel.componentProps(generator).onGenerated;
    if (exit === 'desmontado') {
      panel.unmount();
      view.button('Maqueta').onClick();
    } else {
      panel.find(e => e.props['data-testid'] === 'vs-project-select').props.onChange({ target: { value: 'q' } });
      await panel.settle();
    }
    await view.settle();
    retained({ snapshot: { ...snapshot, assets: [asset] }, asset, relativePath: asset.relativePath, version: { sha256: asset.currentSha256 } });
    await view.settle();
    assert.equal(calls.length, 0);
    assert.match(view.notice(), /galería.*No se insertó/);
  });
  }
}
