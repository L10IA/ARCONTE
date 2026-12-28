import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readWorkSignal, startWorkSignal } from '../../apps/desktop/src/main/work-signal.ts';
import type { QuotaProvider } from '../../packages/contracts/src/quota-checkpoint.ts';
import type { WorkSignal } from '../../packages/contracts/src/work-signal.ts';

const sources = (working: boolean, needs: boolean, agents: QuotaProvider[] = []) =>
  ({ working: () => working, needs: () => needs, agents: () => agents });

test('la señal pide a la persona antes que decir que se trabaja', () => {
  assert.deepEqual(readWorkSignal(sources(false, false, ['codex'])), { state: 'idle', agents: [] });
  assert.deepEqual(readWorkSignal(sources(true, false, ['codex', 'antigravity', 'codex'])), { state: 'working', agents: ['antigravity', 'codex'] });
  assert.equal(readWorkSignal(sources(true, true)).state, 'needs');
  assert.equal(readWorkSignal(sources(false, true)).state, 'needs');
});

test('solo avisa de los cambios, repite el que no llegó y se detiene al cerrar', async () => {
  let working = false, reachable = false;
  const sent: WorkSignal[] = [];
  const stop = startWorkSignal({ working: () => working, needs: () => false, agents: () => ['codex'] },
    signal => { if (reachable) sent.push(signal); return reachable; }, 5);
  const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
  await wait(40);
  assert.equal(sent.length, 0);
  working = true;
  await wait(40);
  reachable = true;
  await wait(60);
  assert.deepEqual(sent, [{ state: 'working', agents: ['codex'] }]);
  working = false;
  await wait(60);
  assert.deepEqual(sent.at(-1), { state: 'idle', agents: [] });
  assert.equal(sent.length, 2);
  stop();
  working = true;
  await wait(40);
  assert.equal(sent.length, 2);
});

test('el cuadro respeta el movimiento reducido y el contraste alto', () => {
  const css = readFileSync(new URL('../../apps/desktop/src/renderer/ui/signal.css', import.meta.url), 'utf8');
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*animation: none !important/);
  assert.match(css, /forced-colors: active[\s\S]*forced-color-adjust: none/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
});
