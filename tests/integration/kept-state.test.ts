import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftVaultLimits, type DraftChange, type DraftSnapshot } from '../../packages/contracts/src/draft-vault.ts';
import { createKeptState } from '../../apps/desktop/src/renderer/kept-state.ts';

const tick = () => new Promise(done => setTimeout(done, 0));
const text = { read: (value: unknown) => typeof value === 'string' ? value : undefined, keep: (value: string) => value || undefined };

function vault(entries: DraftSnapshot['entries'] = []) {
  const calls: DraftChange[][] = [];
  const state = { calls, fail: false, kept: true,
    api: {
      load: async () => ({ entries, kept: state.kept }),
      save: async (changes: DraftChange[]) => {
        if (state.fail) throw new Error('Main no responde');
        calls.push(changes);
        return { kept: state.kept };
      },
    } };
  return state;
}

test('Lo guardado aparece al abrir y lo que ya no se entiende se ignora', async () => {
  const main = vault([['chat:a', '"hola"'], ['chat:b', '7'], ['chat:c', '{roto'], ['otro:a', '"ajeno"']]);
  const kept = createKeptState(() => main.api);
  const chat = kept.record('chat', text);
  await kept.load();
  assert.deepEqual(chat.get(), { a: 'hola' });
  assert.equal(chat.get(), chat.get(), 'la misma instancia mientras no cambie');
});

test('Cada cambio sale enseguida, junto y solo con lo que cambió', async () => {
  const main = vault([['chat:a', '"uno"'], ['chat:b', '"dos"']]);
  const kept = createKeptState(() => main.api);
  const chat = kept.record('chat', text), other = kept.record('otro', text);
  await kept.load();
  let seen = 0;
  const stop = chat.subscribe(() => { seen++; });
  chat.set(old => ({ ...old, a: 'uno y medio' }));
  chat.set(old => ({ ...old, b: '' }));
  other.set({ x: 'nuevo' });
  assert.deepEqual(chat.get(), { a: 'uno y medio', b: '' }, 'la ventana conserva su propio valor');
  await tick();
  assert.deepEqual(main.calls, [[['chat:a', '"uno y medio"'], ['chat:b', null], ['otro:x', '"nuevo"']]]);
  assert.equal(seen, 2);
  stop();
  chat.set(old => old);
  chat.set(old => ({ ...old }));
  await tick();
  assert.equal(main.calls.length, 1, 'sin cambios no hay envío');
  assert.equal(seen, 2);
  chat.set({ a: 'uno y medio' });
  await tick();
  assert.equal(main.calls.length, 1, 'retirar algo que ya no estaba guardado no envía nada');
  chat.set({});
  await tick();
  assert.deepEqual(main.calls[1], [['chat:a', null]]);
});

test('Si Main falla lo escrito sigue en la ventana, se avisa y se reenvía con el siguiente cambio', async () => {
  const main = vault();
  const kept = createKeptState(() => main.api);
  const chat = kept.record('chat', text);
  await kept.load();
  assert.equal(kept.safe(), true);
  main.fail = true;
  chat.set({ a: 'importante' });
  await tick();
  assert.deepEqual(chat.get(), { a: 'importante' });
  assert.equal(kept.safe(), false);
  main.fail = false;
  chat.set(old => ({ ...old, b: 'otro' }));
  await tick();
  assert.deepEqual(new Map(main.calls[0]), new Map([['chat:a', '"importante"'], ['chat:b', '"otro"']]));
  assert.equal(kept.safe(), true);
});

test('Un reenvío nunca devuelve una versión anterior de lo escrito', async () => {
  const main = vault();
  const kept = createKeptState(() => main.api);
  const chat = kept.record('chat', text);
  main.fail = true;
  chat.set({ a: 'primera' });
  await Promise.resolve();
  chat.set({ a: 'segunda' });
  main.fail = false;
  await tick();
  chat.set(old => ({ ...old, b: 'x' }));
  await tick();
  const saved = new Map<string, string | null>();
  for (const [key, value] of main.calls.flat()) saved.set(key, value);
  assert.equal(saved.get('chat:a'), '"segunda"');
});

test('Un valor que no cabe no arrastra a los demás ni borra su última versión guardada', async () => {
  const main = vault([['chat:a', '"corto"']]);
  const kept = createKeptState(() => main.api);
  const chat = kept.record('chat', text);
  await kept.load();
  chat.set({ a: 'x'.repeat(draftVaultLimits.value), b: 'cabe', ['k'.repeat(draftVaultLimits.key)]: 'clave larga' });
  await tick();
  assert.deepEqual(main.calls, [[['chat:b', '"cabe"']]]);
  assert.equal(kept.safe(), false);
  assert.equal(chat.get().a?.length, draftVaultLimits.value);
  chat.set(old => ({ a: 'corto otra vez', b: old.b! }));
  await tick();
  assert.deepEqual(main.calls[1], [['chat:a', '"corto otra vez"']]);
  assert.equal(kept.safe(), true);
});

test('Sin el canal de Main todo funciona en memoria', async () => {
  const kept = createKeptState(() => undefined);
  const chat = kept.record('chat', text);
  await kept.load();
  chat.set({ a: 'hola' });
  await tick();
  assert.deepEqual(chat.get(), { a: 'hola' });
});

test('Si Main avisa de que no puede guardar, la ventana lo sabe', async () => {
  const main = vault();
  main.kept = false;
  const kept = createKeptState(() => main.api);
  let notices = 0;
  kept.subscribe(() => { notices++; });
  await kept.load();
  assert.equal(kept.safe(), false);
  assert.equal(notices, 1);
  main.kept = true;
  kept.record('chat', text).set({ a: 'x' });
  await tick();
  assert.equal(kept.safe(), true);
  assert.equal(notices, 2);
});
