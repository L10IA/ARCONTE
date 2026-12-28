import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createSideChatHandler } from '../../apps/desktop/src/main/governance/side-chat-handler.ts';
import { registerSideChat } from '../../apps/desktop/src/main/governance/side-chat.ts';
import { createQaEvaluationHandler } from '../../apps/desktop/src/main/governance/qa-evaluation-handler.ts';
import { createCoordinatedReleaseHandler } from '../../apps/desktop/src/main/governance/coordinated-release-handler.ts';
import { rejectUnsafeIpcInput } from '../../apps/desktop/src/main/governance/ipc-input.ts';
import { SideChatError } from '../../packages/contracts/src/side-chat.ts';

const path = join('host', 'private', 'state.json');
const service: any = new Proxy({}, {
  get: (_target, key) => key === 'getSnapshot'
    ? async () => ({ statePath: path, data: 1 })
    : async (value: unknown) => value,
});
const handlers = [
  { name: 'sideChat', call: createSideChatHandler(service), methods: ['inspectSelection', 'querySelection', 'checkSelectionFreshness', 'promoteToTask'], extra: ['workspaceDir'] },
  { name: 'qaEvaluation', call: createQaEvaluationHandler(service), methods: ['registerRubric', 'registerDataset', 'recordEvalRun', 'compareVariants'], extra: ['filePath'] },
  { name: 'coordinatedRelease', call: createCoordinatedReleaseHandler(service, () => 'resolved'), methods: ['createCoordinatedDeliverySet', 'verifyCoordinatedCompatibility', 'evaluateExtendedCoherence'], extra: ['filePath', 'repoPath'] },
];
const forbidden = ['constructor', 'prototype', '__proto__', 'statePath', 'baseDir', 'projectRoot', 'rootDir'];

test('registerSideChat valida el remitente antes de acceder al servicio', async () => {
  let listener: ((event: any, method: unknown, input: unknown) => Promise<unknown>) | undefined;
  let calls = 0;
  const ipc: any = { handle: (_channel: string, callback: typeof listener) => { listener = callback; } };
  const guardedService: any = new Proxy({}, { get: () => { calls++; throw new Error('servicio accedido'); } });
  const event: any = { sender: 'foreign' };
  registerSideChat(received => { assert.equal(received, event); throw new Error('remitente rechazado'); }, guardedService, ipc);
  assert.ok(listener);
  await assert.rejects(() => listener!(event, 'getSnapshot', undefined), /remitente rechazado/);
  assert.equal(calls, 0);
});

for (const handler of handlers) {
  test(`${handler.name}: métodos, parámetros y ruta de snapshot`, async () => {
    await assert.rejects(() => handler.call('unknown', undefined), /desconocida/i);
    for (const input of [null, {}, false, 0, '']) {
      await assert.rejects(() => handler.call('getSnapshot', input), { message: 'Parametros invalidos.' });
    }
    const snap = await handler.call('getSnapshot', undefined) as { statePath: string };
    assert.equal(snap.statePath, 'state.json');
    assert.doesNotMatch(snap.statePath, /[\\/]/);
  });

  test(`${handler.name}: rechaza claves prohibidas en todos los métodos`, async () => {
    for (const method of handler.methods) {
      for (const key of [...forbidden, ...handler.extra]) {
        for (const variant of ['enumerable', 'hidden', 'nested']) {
          const item: Record<string, unknown> = {};
          Object.defineProperty(item, key, { value: 'x', enumerable: variant !== 'hidden' });
          const input = variant === 'nested' ? { repos: [{ nested: item }] } : item;
          await assert.rejects(() => handler.call(method, input), { message: `Campo IPC prohibido: ${key}` }, `${method}: ${key} ${variant}`);
        }
      }
    }
  });

  test(`${handler.name}: prototipos, accesores y ciclos`, async () => {
    for (const method of handler.methods) {
      for (const value of [new Date(), Object.create({ inherited: 1 }), { nested: new Date() }]) {
        await assert.rejects(() => handler.call(method, value), { message: 'Campo IPC prohibido.' });
      }
      let touched = false;
      const accessor = Object.defineProperty({}, 'hidden', { get() { touched = true; return 1; } });
      await assert.rejects(() => handler.call(method, accessor), { message: 'Campo IPC prohibido: hidden' });
      assert.equal(touched, false);
      const cycle: any = { threadId: 'thread', releaseId: 'release', projectId: 'project', repos: [] };
      cycle.self = cycle;
      await handler.call(method, cycle);
    }
  });
}

test('el validador admite ciclos, arreglos y prototipo nulo; revisa propiedades ocultas tras ciclos', () => {
  const input: any = Object.create(null);
  input.items = [input];
  assert.doesNotThrow(() => rejectUnsafeIpcInput(input));
  Object.defineProperty(input.items, 'baseDir', { value: 'hidden' });
  assert.throws(() => rejectUnsafeIpcInput(input), { message: 'Campo IPC prohibido: baseDir' });
});

test('compatibilidad coordinada acepta los dos formatos del identificador', async () => {
  const handler = handlers[2]!.call;
  assert.equal(await handler('verifyCoordinatedCompatibility', ' release '), 'release');
  assert.equal(await handler('verifyCoordinatedCompatibility', { releaseId: ' release ' }), 'release');
});

test('sideChat conserva el error del servicio', async () => {
  const failure = new SideChatError('rechazado', 'security-violation');
  const handler = createSideChatHandler({ promoteToTask: async () => { throw failure; } } as any);
  await assert.rejects(() => handler('promoteToTask', {}), error => error === failure);
});
