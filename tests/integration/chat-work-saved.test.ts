import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { ChatWorkService, type ActionReview, type ChatWorkTurn } from '../../packages/core/src/chat-work-service.ts';
import type { ChatWorkRequest, ChatWorkSnapshot } from '../../packages/contracts/src/chat-work.ts';
import { DraftVault } from '../../packages/core/src/draft-vault.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

const cipher = {
  isAvailable: () => true,
  encrypt: (text: string) => Buffer.from(Buffer.from(text).map(byte => byte ^ 90)),
  decrypt: (bytes: Buffer) => Buffer.from(bytes.map(byte => byte ^ 90)).toString(),
};
const individual: ChatWorkRequest = { projectId: 'p', mode: 'individual', agent: 'codex', prompt: 'Corrige el título.', files: ['nota.md'] };
const duo: ChatWorkRequest = { ...individual, mode: 'mentions', prompt: 'Revisa el texto. @Codex Escribe el título @Claude Revisa la puntuación' };
const edit = { kind: 'write', path: 'nota.md', content: 'Nueva versión' };
const response = (actions: unknown[] = []) => JSON.stringify({ summary: 'Informe del título', actions });

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'encargo-'));
  const root = join(temp, 'proyecto'), path = join(root, 'nota.md');
  mkdirSync(root);
  writeFileSync(path, 'Original');
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const calls: ChatWorkTurn[] = [], reviews: ActionReview[] = [];
  const hooks = { send: async (_turn: ChatWorkTurn) => response([edit]), encrypted: true };
  let vault: DraftVault;
  /** Un arranque de ARCONTE sobre el mismo perfil. */
  function open() {
    vault?.flush();
    const store = vault = new DraftVault(temp, { ...cipher, isAvailable: () => hooks.encrypted }, 1, { file: 'chat-work-v1.json' });
    const service = new ChatWorkService({
      queue: new WorkQueueService(mkdtempSync(join(temp, 'cola-'))),
      project: () => ({ id: 'p', name: 'Ejemplo', root }), admission: () => () => {},
      saved: { read: id => store.read(id), write: (id, value) => store.save([[id, value]]).kept },
      execute: async turn => { await turn.ready(turn.signal); turn.sending(); calls.push(turn); return hooks.send(turn); },
      review: async input => { reviews.push(input); return true; },
    });
    async function wait(done: (view: ChatWorkSnapshot) => boolean) {
      for (let i = 0; i < 200; i++) {
        const view = await service.snapshot('p');
        if (view && done(view)) return view;
        await delay(5);
      }
      assert.fail('Último estado: ' + (await service.snapshot('p'))?.status);
    }
    return {
      service, wait,
      settled: (status: ChatWorkSnapshot['status']) => wait(view => view.status === status &&
        !view.jobs.some(job => job.actions.some(action => ['reviewing', 'running'].includes(action.status)))),
      async launch(request: ChatWorkRequest) {
        const plan = await service.prepare(request);
        return service.launch('p', plan.id, plan.jobs);
      },
    };
  }
  return { open, hooks, calls, reviews, root, path };
}

test('El informe de un encargo sigue ahí al reabrir ARCONTE', async t => {
  const f = fixture(t);
  f.hooks.send = async () => response();
  const before = f.open();
  await before.launch(individual);
  const done = await before.settled('done');
  await before.service.suspend();
  const after = f.open();
  assert.deepEqual(await after.service.snapshot('p'), done);
  assert.equal(done.jobs[0]!.summary, 'Informe del título');
  assert.equal(after.service.hasActiveWork, false);
  assert.ok((await after.service.prepare(individual)).id !== done.id, 'un encargo terminado no impide preparar otro');
  assert.equal(f.calls.length, 1);
});

test('Un plan sin iniciar vuelve listo, sin enviar nada por su cuenta', async t => {
  const f = fixture(t);
  const before = f.open();
  const plan = await before.service.prepare(duo);
  await before.service.suspend();
  const after = f.open();
  assert.deepEqual(await after.service.snapshot('p'), plan);
  assert.equal(f.calls.length, 0);
  await after.service.launch('p', plan.id, [{ agent: 'claude-code', instruction: 'Solo la puntuación' }]);
  await after.settled('review');
  assert.deepEqual(f.calls.map(call => call.item.instruction), ['Solo la puntuación']);
  assert.match(f.calls[0]!.context, /Original/);
});

test('Si cambian las fuentes con ARCONTE cerrado, el plan no se puede iniciar', async t => {
  const f = fixture(t);
  const before = f.open();
  const plan = await before.service.prepare(individual);
  await before.service.suspend();
  writeFileSync(f.path, 'Otra redacción');
  const after = f.open();
  const view = await after.service.snapshot('p');
  assert.equal(view!.status, 'cancelled');
  assert.match(view!.error!, /cambi/);
  await assert.rejects(after.service.launch('p', plan.id, plan.jobs));
  assert.equal(f.calls.length, 0);
});

test('Una propuesta sin decidir se revisa tras reabrir con el mismo contenido', async t => {
  const f = fixture(t);
  const before = f.open();
  await before.launch(individual);
  const pending = await before.settled('review');
  await before.service.suspend();
  const after = f.open();
  assert.deepEqual(await after.service.snapshot('p'), pending);
  assert.equal(readFileSync(f.path, 'utf8'), 'Original', 'abrir no aplica nada');
  await after.service.decide('p', pending.id, pending.jobs[0]!.actions[0]!.id, true);
  await after.settled('done');
  assert.equal(f.reviews.length, 1);
  assert.deepEqual([f.reviews[0]!.before, f.reviews[0]!.content], ['Original', 'Nueva versión']);
  assert.equal(readFileSync(f.path, 'utf8'), 'Nueva versión');
  assert.equal(f.calls.length, 1);
});

test('Una propuesta no pisa un archivo que cambió con ARCONTE cerrado', async t => {
  const f = fixture(t);
  const before = f.open();
  await before.launch(individual);
  const pending = await before.settled('review');
  await before.service.suspend();
  writeFileSync(f.path, 'Edición a mano');
  const after = f.open();
  const view = (await after.service.snapshot('p'))!;
  assert.equal(view.status, 'failed');
  assert.equal(view.jobs[0]!.summary, 'Informe del título');
  assert.match(view.jobs[0]!.actions[0]!.result!, /cambi/);
  await assert.rejects(after.service.decide('p', pending.id, pending.jobs[0]!.actions[0]!.id, true));
  assert.equal(readFileSync(f.path, 'utf8'), 'Edición a mano');
});

test('Un corte a mitad conserva los informes recibidos y no repite ningún envío', async t => {
  const f = fixture(t);
  f.hooks.send = turn => turn.item.agent === 'codex' ? Promise.resolve(response()) : new Promise(() => {});
  const before = f.open();
  await before.launch(duo);
  await before.wait(view => view.jobs[0]!.status === 'done');
  // Sin cierre ordenado: el proceso anterior deja de existir con el segundo agente en marcha.
  const after = f.open();
  const view = (await after.service.snapshot('p'))!;
  assert.equal(view.status, 'cancelled');
  assert.match(view.error!, /se cerró/);
  assert.deepEqual(view.jobs.map(job => job.status), ['done', 'cancelled']);
  assert.equal(view.jobs[0]!.summary, 'Informe del título');
  await delay(20);
  assert.equal(f.calls.length, 2);
});

test('Al recargar la ventana se detiene lo que está en curso y espera lo que falta decidir', async t => {
  const f = fixture(t);
  const app = f.open();
  await app.launch(individual);
  const pending = await app.settled('review');
  await app.service.suspend();
  assert.deepEqual(await app.service.snapshot('p'), pending);
  await app.service.cancel('p', pending.id);
  f.hooks.send = () => new Promise(() => {});
  await app.launch(individual);
  await app.wait(view => view.jobs[0]!.status === 'running');
  void app.service.suspend();
  assert.equal((await app.service.snapshot('p'))!.status, 'cancelling');
  assert.equal(f.calls.at(-1)!.signal.aborted, true);
});

test('Cerrar avisa solo de lo que se detendría o no se pudo guardar', async t => {
  const f = fixture(t);
  const app = f.open();
  await app.launch(individual);
  const pending = await app.settled('review');
  assert.equal(app.service.stopsOnClose, false, 'la propuesta espera guardada');
  await app.service.cancel('p', pending.id);
  f.hooks.send = () => new Promise(() => {});
  await app.launch(individual);
  await app.wait(view => view.jobs[0]!.status === 'running');
  assert.equal(app.service.stopsOnClose, true, 'hay un agente trabajando');
  f.hooks.encrypted = false;
  const unprotected = f.open();
  await unprotected.service.prepare(individual);
  assert.equal(unprotected.service.stopsOnClose, true, 'sin cifrado el plan se perdería');
});

test('Otra carpeta con el mismo proyecto no hereda el encargo', async t => {
  const f = fixture(t);
  const before = f.open();
  await before.service.prepare(individual);
  await before.service.suspend();
  renameSync(f.root, f.root + '-anterior');
  mkdirSync(f.root);
  writeFileSync(f.path, 'Original');
  assert.equal(await f.open().service.snapshot('p'), null);
});
