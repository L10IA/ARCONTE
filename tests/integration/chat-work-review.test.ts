import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import type { BrowserWindow } from 'electron';

class Control extends EventEmitter {
  textContent = '';
  hidden = true;
  disabled = true;
  focused = false;
  classList = { add() {} };
  children: Control[] = [];
  addEventListener = this.on;
  append(...items: Control[]) { this.children.push(...items); }
  focus() { this.focused = true; }
  click(isTrusted = true) { this.emit('click', { isTrusted }); }
}

class FakeWindow extends EventEmitter {
  static opened: FakeWindow[] = [];
  address = '';
  destroyed = false;
  focused = false;
  shown = false;
  fields = new Map<string, Control>();
  field = (id: string) => {
    if (!this.fields.has(id)) this.fields.set(id, new Control());
    return this.fields.get(id)!;
  };
  document = {
    getElementById: this.field, createElement: () => new Control(), body: { dataset: { kind: '' },classList:{add(){}} },
    documentElement:{dataset:{theme:'dark'},style:{}},
    hasFocus: () => this.focused, hidden: false, addEventListener() {},
  };
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {},
    isDestroyed: () => this.destroyed,
    getURL: () => this.address,
    executeJavaScript: (js: string) => runInNewContext(js, { document: this.document, TextEncoder }),
  });
  constructor() { super(); FakeWindow.opened.push(this); }
  getBounds() { return {}; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.shown; }
  isFocused() { return this.focused; }
  setMenu() {}
  setContentProtection() {}
  async loadURL(url: string) { this.address = url; }
  focus() { this.focused = true; }
  show() { this.shown = true; }
  destroy() { this.destroyed = true; this.emit('closed'); }
}

test('Chat · revisa cada operación en su propia ventana y descarta autorizaciones tardías', async t => {
  const parent = new FakeWindow();
  const globals = globalThis as typeof globalThis & { reviewDialogTest?: unknown };
  globals.reviewDialogTest = {
    BrowserWindow: FakeWindow, screen: {
      getDisplayMatching: () => ({ workArea: { width: 800, height: 700 } }),
      getDisplayNearestPoint:()=>({workArea:{x:0,y:34,width:740,height:570}}),getCursorScreenPoint:()=>({x:12,y:10})
    },
    session: { fromPartition: () => ({
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
      on() {}, webRequest: { onBeforeRequest() {} },
    }) },
  };
  const owner = new URL('../../apps/desktop/src/main/governance/chat-work-review.ts', import.meta.url);
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL !== owner.href || specifier !== 'electron') return next(specifier, context);
    const code = 'export const {BrowserWindow, screen, session} = globalThis.reviewDialogTest;';
    return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
  } });
  t.after(() => {
    parent.destroy();
    hook.deregister();
    delete globals.reviewDialogTest;
  });
  const { reviewChatWork } = await import('../../apps/desktop/src/main/governance/chat-work-review.ts');
  const input = { project: 'Ejemplo', root: '/temp/demo', agent: 'Codex', model: 'prueba', account: 'cuenta local',
    kind: 'send' as const, content: 'Texto </pre><script>throw 1</script>");throw 1;//' };
  const open = (args: Parameters<typeof reviewChatWork>[1], controller = new AbortController()) =>
    reviewChatWork(parent as unknown as BrowserWindow, args, controller.signal);
  const current = async () => {
    await tick();
    const win = FakeWindow.opened.at(-1)!;
    assert.ok(win.shown && !win.destroyed);
    assert.equal(win.field('deny').focused, true);
    assert.equal(win.field('confirm').disabled, false);
    return win;
  };

  await t.test('contenido literal, datos fuera de la URL y solo un clic de confianza con la ventana activa', async () => {
    const review = open(input);
    const win = await current();
    const page = Buffer.from(win.address.split(',')[1]!, 'base64').toString();
    assert.ok(page.includes("default-src 'none'") && !page.includes(input.content));
    assert.equal(win.field('content').textContent, input.content);
    assert.ok(win.field('summary').children.some(item => item.textContent === input.account));
    win.field('confirm').click(false);
    win.focused = false;
    win.field('confirm').click();
    win.focus();
    win.document.hidden = true;
    win.field('confirm').click();
    await tick();
    assert.equal(win.destroyed, false);
    win.document.hidden = false;
    win.field('confirm').click();
    assert.equal(await review, true);
    assert.ok(win.destroyed);
  });

  await t.test('el reemplazo muestra las dos versiones, la creación no oculta un reemplazo y cada prueba explica el riesgo', async () => {
    const write = { ...input, kind: 'write' as const, path: 'a.js', content: 'cambio\u202e' };
    assert.equal(await open(write), false);
    assert.equal(await open({ ...write, path: 'a\u202e.js', before: null }), false);
    const review = open({ ...write, before: 'inicial' });
    const win = await current();
    assert.equal(win.field('before').textContent, 'inicial');
    assert.equal(win.field('content').textContent, 'cambio⟦U+202E⟧');
    assert.equal(win.field('warning').hidden, false);
    assert.match(win.field('confirm').textContent, /Reemplazar/);
    win.field('deny').click();
    assert.equal(await review, false);
    for (const kind of ['write', 'json', 'test', 'check'] as const) {
      const result = open({ ...write, kind, before: kind === 'write' ? null : undefined });
      const page = await current();
      assert.equal(page.document.body.dataset.kind, kind);
      if (kind === 'write') assert.match(page.field('confirm').textContent, /Crear/);
      if (kind === 'test') assert.match(page.field('note').textContent, /no aíslan código malicioso/);
      page.destroy();
      assert.equal(await result, false);
    }
  });

  await t.test('la cancelación en espera no muestra la solicitud ni adelanta la siguiente', async () => {
    const count = FakeWindow.opened.length;
    const first = open(input);
    const abort = new AbortController();
    const queued = open({ ...input, content: 'cancelado' }, abort);
    const last = open({ ...input, content: 'último' });
    const win = await current();
    abort.abort();
    assert.equal(await queued, false);
    assert.equal(FakeWindow.opened.length, count + 1);
    win.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' });
    assert.equal(await first, false);
    const next = await current();
    assert.equal(next.field('content').textContent, 'último');
    next.field('confirm').click();
    assert.equal(await last, true);
    assert.equal(FakeWindow.opened.length, count + 2);
  });

  await t.test('Permitir siempre exige un clic de confianza en el envío habilitado y no está disponible para acciones', async () => {
    let chosen = 0;
    const remember = { explanation: 'Hasta retirar en Chat', chosen: () => { chosen++; } };
    const review = open({ ...input, remember });
    const win = await current();
    assert.equal(win.field('duration').textContent, remember.explanation);
    assert.equal(win.field('always').hidden, false);
    win.field('always').click(false);
    win.focused = false;
    win.field('always').click();
    win.focus();
    await tick();
    assert.equal(chosen, 0);
    assert.ok(!win.destroyed);
    win.field('always').click();
    assert.equal(await review, true);
    assert.equal(chosen, 1);
    for (const scope of [input, {...input, kind: 'test' as const, path:'x.js', remember}]) {
      const result = open(scope);
      const page = await current();
      assert.ok(page.field('always').hidden && page.field('always').disabled);
      page.field('always').click();
      page.field('deny').click();
      assert.equal(await result, false);
    }
    const signal = new AbortController();
    const cancelled = open({...input,remember}, signal);
    (await current()).field('always').click();
    signal.abort();
    assert.equal(await cancelled, false);
    assert.equal(chosen, 1);
  });

  await t.test('Barra · anclar la revisión respeta las decisiones reutilizables y la vigencia de la ventana',async()=>{
    const {surfaces}=await import('../../apps/desktop/src/main/bar-surface.ts');
    const {reviewBarDelegation}=await import('../../apps/desktop/src/main/governance/chat-work-review.ts');
    const owner=parent as unknown as BrowserWindow;
    const view={question:'¿Confirmas?',detail:'Solo esta prueba',client:'Codex',action:'Revisar'};
    const controller=new AbortController();
    const request=(reusable:boolean)=>reviewBarDelegation(owner,'codex',view,reusable,controller.signal);
    assert.equal(await request(true),'deny');
    let ended=0;
    surfaces.set(owner,{permission:()=>({beforeShow:async()=>true,shown(){},end(){ended++;}})});
    try {
      for (const [id,result] of [['session','allow-session'],['always','allow-always'],['confirm','allow-once'],['deny','deny']]) {
        const decision=request(true);
        const win=await current();
        assert.equal(win.field('content').textContent,view.detail);
        if(id!=='deny') {
          win.field(id!).click(false);
          await tick();
          assert.ok(!win.destroyed);
        }
        win.field(id!).click();
        assert.equal(await decision,result);
      }
      const single=request(false);
      const empty=await current();
      for(const id of ['always','session']){
        assert.equal(empty.field(id).hidden,true);
        empty.field(id).click();
      }
      empty.field('deny').click();
      assert.equal(await single,'deny');
      const late=request(true);
      const end=await current();
      controller.abort();
      end.field('always').click();
      assert.equal(await late,'deny');
      await tick();
      assert.equal(ended,6);
    }finally{surfaces.delete(owner);}
  });
  await t.test('ni un clic ya recibido resuelve después de cancelar, navegar o perder la ventana original', async () => {
    for (const change of ['abort', 'navigate', 'blur', 'close']) {
      const controller = new AbortController();
      const result = open(input, controller);
      const win = await current();
      win.field('confirm').click();
      if (change === 'abort') controller.abort();
      if (change === 'navigate') parent.webContents.emit('did-start-navigation');
      if (change === 'blur') win.focused = false;
      if (change === 'close') parent.destroy();
      assert.equal(await result, false);
      assert.ok(win.destroyed);
      assert.equal(parent.webContents.listenerCount('did-start-navigation'), 0);
    }
    assert.equal(await open(input), false);
  });
});
