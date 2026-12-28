import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { functions11, guidance } from '../../apps/desktop/src/renderer/lienzo-11/guidance.ts';

test('cada función expuesta tiene ayuda, pasos, pregunta, retroalimentación y transferencia', () => {
  assert.deepEqual(Object.keys(guidance).sort(), [...functions11].sort());
  const prompts = new Set<string>();
  for (const key of functions11) {
    const { title, hint, instructions, question, options, correct, explanation, exercise } = guidance[key];
    for (const text of [title,hint,...instructions,question,...options,explanation,exercise]) {
      assert.ok(text.trim(), key);
    }
    assert.equal(instructions.length, 3);
    assert.equal(new Set(instructions).size, 3);
    assert.equal(new Set(options).size, 2);
    assert.ok(options[correct]);
    assert.ok(!instructions.includes(exercise));
    assert.ok(!prompts.has(question));
    prompts.add(question);
  }
});

test('las nuevas acciones del editor deben declarar su contexto de ayuda', () => {
  const src = ['editor.tsx','panels.tsx','professional.tsx','assignment.tsx','options.tsx','precision.tsx','variables.tsx','flujo.tsx'].map(f=>readFileSync(new URL('../../apps/desktop/src/renderer/lienzo-11/'+f, import.meta.url),'utf8')).join('\n');
  // La prueba de navegador recorre las vistas condicionales y comprueba el destino real de F1.
  for (const key of functions11) assert.ok(src.includes("'" + key + "'"), key);
  assert.doesNotMatch(src, /data-help="/);
});
