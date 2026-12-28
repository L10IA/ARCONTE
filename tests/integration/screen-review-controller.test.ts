import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScreenReviewController, type ScreenReviewDriver } from '../../packages/core/src/screen-review-controller.ts';
import { reviewDocumentHtml, reviewOverlayHtml, reviewToolbarHtml } from '../../apps/desktop/src/main/screen-review-html.ts';
import { THEME_PALETTES } from '../../packages/contracts/src/theme-palette.ts';
import { fitReviewBounds } from '../../packages/core/src/screen-review-bounds.ts';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const advanced = { before: 0, after: 100, maximum: 2000 };
function setup(step: ScreenReviewDriver['step'], options: { cadenceMs?: number; ackTimeoutMs?: number; maxSteps?: number } = {}) {
  let closed = 0, alive = true, calls = 0;
  const controller = new ScreenReviewController(() => {}, { cadenceMs: 10000, ...options });
  controller.open({ isAlive: () => alive, close: () => { closed++; alive = false; }, step: () => { calls++; return step(); } });
  return { controller, calls: () => calls, closed: () => closed, disappear: () => { alive = false; } };
}

test('opening grants no scroll authority; a start gesture performs a real acknowledged step', async () => {
  const x = setup(async () => advanced);
  try {
    await turn(); assert.equal(x.calls(), 0); assert.equal(x.controller.snapshot().owner, 'human');
    x.controller.start(); await turn();
    assert.equal(x.calls(), 1); assert.equal(x.controller.snapshot().steps, 1); assert.equal(x.controller.snapshot().owner, 'local');
  } finally { x.controller.close(); }
});

test('pause blocks new actions immediately but is confirmed only after the outstanding operation ACK', async () => {
  const ack = deferred<typeof advanced>(); const x = setup(() => ack.promise, { cadenceMs: 1 });
  try {
    x.controller.start(); await turn();
    let resolved = false; const pausing = x.controller.pause().then(() => { resolved = true; });
    await turn(); assert.equal(resolved, false); assert.equal(x.controller.snapshot().phase, 'pausing'); assert.equal(x.controller.snapshot().owner, 'local');
    ack.resolve(advanced); await pausing; await turn();
    assert.equal(x.controller.snapshot().phase, 'paused'); assert.equal(x.controller.snapshot().owner, 'none'); assert.equal(x.calls(), 1);
  } finally { x.controller.close(); }
});

test('takeover waits for ACK, hides local ownership and requires explicit resume for another operation', async () => {
  const ack = deferred<typeof advanced>(); const x = setup(() => x.calls() === 1 ? ack.promise : Promise.resolve(advanced));
  try {
    x.controller.start(); await turn(); const taking = x.controller.takeControl();
    await turn(); assert.equal(x.controller.snapshot().owner, 'local');
    ack.resolve(advanced); await taking; await turn();
    assert.equal(x.controller.snapshot().phase, 'human'); assert.equal(x.calls(), 1);
    x.controller.start(); await turn(); assert.equal(x.calls(), 2); assert.equal(x.controller.snapshot().owner, 'local');
  } finally { x.controller.close(); }
});

test('pause before native invocation suppresses that operation rather than fabricating an ACK', async () => {
  const x = setup(async () => advanced);
  try { x.controller.start(); await x.controller.pause(); assert.equal(x.calls(), 0); assert.equal(x.controller.snapshot().steps, 0); assert.equal(x.controller.snapshot().phase, 'paused'); }
  finally { x.controller.close(); }
});

test('missing ACK fails closed and never reports a confirmed pause', async () => {
  const x = setup(() => new Promise(() => {}), { ackTimeoutMs: 20 });
  x.controller.start(); await turn(); await assert.rejects(x.controller.pause(), /no confirmó/);
  assert.equal(x.closed(), 1); assert.equal(x.controller.snapshot().phase, 'failed'); assert.equal(x.controller.snapshot().owner, 'none');
  assert.throws(() => x.controller.start());
});

test('cancel destroys the owned surface and late ACK cannot resume or change its final state', async () => {
  const ack = deferred<typeof advanced>(); const x = setup(() => ack.promise, { cadenceMs: 1 });
  x.controller.start(); await turn(); const taking = x.controller.takeControl(); x.controller.cancel(); ack.resolve(advanced);
  await taking; await turn(); assert.equal(x.closed(), 1); assert.equal(x.controller.snapshot().phase, 'cancelled'); assert.equal(x.calls(), 1); assert.equal(x.controller.snapshot().steps, 0);
});

test('cancel releases a waiting takeover even when the destroyed surface never answers', async () => {
  const x = setup(() => new Promise(() => {})); x.controller.start(); await turn();
  const taking = x.controller.takeControl(); x.controller.cancel(); await taking;
  assert.equal(x.controller.snapshot().phase, 'cancelled'); assert.equal(x.closed(), 1);
});

test('a native close failure is visible and never becomes a successful cancellation', () => {
  const controller = new ScreenReviewController(() => {});
  controller.open({ isAlive: () => true, step: async () => advanced, close: () => { throw new Error('destroy refused'); } });
  controller.cancel(); assert.equal(controller.snapshot().phase, 'failed'); assert.match(controller.snapshot().error!, /destroy refused/);
});

test('window disappearance and native failure close the surface without claiming completion', async () => {
  const gone = setup(async () => advanced); gone.disappear(); gone.controller.start();
  assert.equal(gone.controller.snapshot().phase, 'failed'); assert.equal(gone.calls(), 0); assert.equal(gone.closed(), 1);
  const rejected = setup(async () => { throw new Error('native process gone'); }); rejected.controller.start(); await turn();
  assert.equal(rejected.controller.snapshot().phase, 'failed'); assert.match(rejected.controller.snapshot().error!, /native process gone/); assert.equal(rejected.closed(), 1);
});

test('the finite reading cycle stops at its limit and at actual document end', async () => {
  const x = setup(async () => advanced, { maxSteps: 2, cadenceMs: 1 });
  x.controller.start();
  for (let index = 0; index < 30 && x.controller.snapshot().phase === 'acting'; index++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(x.calls(), 2); assert.equal(x.controller.snapshot().phase, 'completed'); x.controller.close();
  const end = setup(async () => ({ before: 100, after: 150, maximum: 150 })); end.controller.start(); await turn();
  assert.equal(end.controller.snapshot().phase, 'completed'); assert.equal(end.calls(), 1); end.controller.close();
});

test('project text remains inert and Encuadre has the exact selected geometry and project label', () => {
  const html = reviewDocumentHtml('<img src=x onerror=alert(1)>', '</main><script>fetch("https://example.test")</script>');
  assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>')); assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('color-scheme:dark')); assert.ok(html.includes(THEME_PALETTES.dark.canvas));
  const lightHtml = reviewDocumentHtml('Documento', 'Contenido', 'light');
  assert.ok(lightHtml.includes('color-scheme:light')); assert.ok(lightHtml.includes(THEME_PALETTES.light.canvas)); assert.ok(lightHtml.includes(THEME_PALETTES.light.text));
  const overlay = reviewOverlayHtml('Informe <privado>');
  assert.ok(overlay.includes('ARCONTE | Informe &lt;privado&gt;'));
  assert.ok(overlay.includes('M15 7H11a4 4 0 0 0-4 4v4 M25 7h4a4 4 0 0 1 4 4v4 M33 25v4a4 4 0 0 1-4 4h-4 M15 33h-4a4 4 0 0 1-4-4v-4'));
  assert.ok(overlay.includes('pointer-events:none')); assert.ok(!overlay.includes('Gemini'));
  assert.ok(overlay.includes('color-scheme:dark')); assert.ok(overlay.includes(THEME_PALETTES.dark.surface));
  const lightOverlay = reviewOverlayHtml('Informe', 'light');
  assert.ok(lightOverlay.includes('color-scheme:light')); assert.ok(lightOverlay.includes(THEME_PALETTES.light.surface)); assert.ok(lightOverlay.includes(THEME_PALETTES.light.text));
  const brandedOverlay = reviewOverlayHtml('Informe', 'dark', 'data:image/png;base64,AA==');
  assert.ok(brandedOverlay.includes('gap:6px'));
  assert.ok(brandedOverlay.includes('<img class="model-logo" src="data:image/png;base64,AA==" width="16" height="16" alt="">'));
  assert.ok(!brandedOverlay.includes('OpenAI') && !brandedOverlay.includes('Claude') && !brandedOverlay.includes('Gemini'));
  const darkToolbar = reviewToolbarHtml('data:image/svg+xml;base64,AA==');
  assert.ok(darkToolbar.includes('color-scheme:dark')); assert.ok(darkToolbar.includes(THEME_PALETTES.dark.surface));
  assert.equal((darkToolbar.match(/<button type="button"/g) ?? []).length, 7);
  const lightToolbar = reviewToolbarHtml('data:image/svg+xml;base64,AA==', 'light');
  assert.ok(lightToolbar.includes('color-scheme:light')); assert.ok(lightToolbar.includes(THEME_PALETTES.light.surface)); assert.ok(lightToolbar.includes(THEME_PALETTES.light.danger));
});

test('bar and viewer bounds remain within DIP work areas with negative origins and small screens', () => {
  assert.deepEqual(fitReviewBounds({ x: -1500, y: -100, width: 540, height: 210 }, { x: -1280, y: 40, width: 1280, height: 680 }),
    { x: -1280, y: 40, width: 540, height: 210 });
  assert.deepEqual(fitReviewBounds({ x: 900, y: 500, width: 920, height: 740 }, { x: 0, y: 0, width: 540, height: 350 }),
    { x: 0, y: 0, width: 540, height: 350 });
});
