import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseAutoPlan, parseMentions, parseWorkReply, planInstructions, workInstructions,
} from '../../packages/contracts/src/chat-mentions.ts';

test('Chat · identifica los alias sin distinguir mayúsculas y conserva el orden', () => {
  assert.deepEqual(parseMentions('@codex: Uno @CLAUDE Dos @ClaudeCode Tres @Claude Code, Cuatro @claude-code Cinco'), [
    { agent: 'codex', instruction: 'Uno' },
    { agent: 'claude-code', instruction: 'Dos' },
    { agent: 'claude-code', instruction: 'Tres' },
    { agent: 'claude-code', instruction: 'Cuatro' },
    { agent: 'claude-code', instruction: 'Cinco' },
  ]);
  assert.deepEqual(parseMentions('@Codex: Uno;@Claude: Dos'), [
    { agent: 'codex', instruction: 'Uno;' }, { agent: 'claude-code', instruction: 'Dos' },
  ]);
});

test('Chat · comparte el preámbulo sin mezclar cuerpos multilínea o viñetas', () => {
  assert.deepEqual(parseMentions('Proyecto de prueba\n- @Codex: Comprueba\n  src/uno.js\n- @Claude Code — Revisa 🧩'), [
    { agent: 'codex', instruction: 'Proyecto de prueba\n\nComprueba\n  src/uno.js' },
    { agent: 'claude-code', instruction: 'Proyecto de prueba\n\nRevisa 🧩' },
  ]);
  assert.deepEqual(parseMentions('1. @Claude Uno\r\n2. @Codex Dos').map(item => item.instruction), ['Uno', 'Dos']);
});

test('Chat · un correo, un paquete, una mención escapada o el texto de código no delegan', () => {
  for (const text of [
    '', '  \n ', 'Conversa con Claude y Codex', 'prueba+tag@codex.invalid y equipo@claude',
    'src/@code', '\\@Codex: literal', '`@Claude` y ``@Codex``', '~~~\n@Claude acción\n~~~',
    '```txt\n@Claude revisa el `paquete`\n@Codex haz cambios\n```', '``` @Codex prueba ```',
  ]) assert.deepEqual(parseMentions(text), []);
  const body = 'Revisa `@Claude` y \\@Codex. Escribe el correo ejemplo@codex.invalid';
  assert.deepEqual(parseMentions('@Codex ' + body), [{ agent: 'codex', instruction: body }]);
});

test('Chat · falla el reparto entero ante destinatarios incompatibles, ambiguos o sin encargo', () => {
  for (const text of [
    '@ClaudeCodePlus hola', '@Codexx hola', '@claude-code-2 hola', '@Codex mira @OTRO cambia',
    '@Codex hola @Claude', '@Claude @Codex comprueba', '@Claude y @Codex hagan algo', '@Claude: …',
    '@codex \u200b', '@codex hola\u202e', '@codex a\ud800', '@codex hola @constructor prueba',
  ]) assert.throws(() => parseMentions(text));
  for (const alias of ['@Gemini', '@antigravity', '@agy']) {
    assert.throws(() => parseMentions('@codex hola\n' + alias + ' coordina'), /supervisión.*Chat directo/);
  }
});

test('Chat · respeta el cierre de bloques y frena menciones atrapadas en código sin cerrar', () => {
  const code = '```js\nconst s = "``` @Codex";\n````';
  assert.deepEqual(parseMentions('@Claude explica\n' + code + '\n@Codex comprueba'), [
    { agent: 'claude-code', instruction: 'explica\n' + code }, { agent: 'codex', instruction: 'comprueba' },
  ]);
  assert.throws(() => parseMentions('@Codex explica\n```js\n@Claude comprueba'), /Cierra/);
  assert.throws(() => parseMentions('@Codex explica `esto @Claude comprueba'), /Cierra/);
});

test('Chat · limita el mensaje original a 8000 caracteres y permite hasta ocho menciones', () => {
  const prompt = '@codex ' + 'x'.repeat(7993);
  assert.equal(parseMentions(prompt)[0]?.instruction.length, 7993);
  assert.throws(() => parseMentions(prompt + 'x'));
  assert.equal(parseMentions('@codex revisa\n'.repeat(8)).length, 8);
  assert.throws(() => parseMentions('@codex revisa\n'.repeat(9)));
});

const job = { agent: 'claude-code', instruction: 'Revisa el informe.' };
const plan = JSON.stringify({ jobs: [job] });
const reply = { summary: 'Propongo un cambio.', actions: [
  { kind: 'write', path: 'src/uno.js', content: 'export const x = "{\\\"a\\\":1}";\r\n' },
  { kind: 'check', path: 'src/uno.js' }, { kind: 'test', path: 'uno.test.js' },
  { kind: 'json', path: 'datos.json' },
] };

test('Chat · admite una propuesta completa en JSON o en un único bloque de código', () => {
  assert.deepEqual(parseAutoPlan(plan), [job]);
  assert.deepEqual(parseAutoPlan(' ```json\r\n' + plan + '\r\n```\n'), [job]);
  assert.deepEqual(parseWorkReply('```\n' + JSON.stringify(reply) + '\n```'), reply);
  assert.deepEqual(parseWorkReply('{"summary":"Texto","actions":[]}'), { summary: 'Texto', actions: [] });
  assert.equal(parseAutoPlan(JSON.stringify({ jobs: Array(8).fill(job) })).length, 8);
  assert.equal(parseWorkReply(JSON.stringify({ ...reply, actions: Array(8).fill(reply.actions[0]) })).actions.length, 8);
});

test('Chat · rechaza prosa, múltiples bloques y claves repetidas, incluso las escapadas', () => {
  for (const raw of [
    'Plan:\n' + plan, plan + ' verificado', plan + '\n' + plan, '```yaml\n' + plan + '\n```',
    '```json\n' + plan + '\n```\n```json\n' + plan + '\n```',
    '{"jobs":[],"jobs":[{"agent":"codex","instruction":"a"}]}',
    '{"jobs":[{"agent":"codex","\\u0061gent":"claude-code","instruction":"a"}]}',
    '{"jobs":[{"agent":"codex","instruction":"a","instruction":"b"}]}',
    '{"jobs": [null]}', '{"jobs": false}', '{"jobs":[]', '[]', 'null',
  ]) assert.throws(() => parseAutoPlan(raw));
  for (const raw of [
    '{"summary":"a","actions":[{"kind":"test","path":"a","path":"b"}]}',
    '{"summary":"a","actions":[{"kind":"test","kind":"check","path":"a"}]}',
    '{"summary":"a","actions":[{"kind":"write","path":"a","content":"b","con\\u0074ent":"c"}]}',
    '{"summary":"a","actions":[{"kind":"write","path":"a","content":{}}]}',
    '{"summary":"a","actions":[],"__proto__":{"approval":true}}',
  ]) assert.throws(() => parseWorkReply(raw));
});

test('Chat · un plan no puede inventar un cliente, permisos ni trabajos vacíos', () => {
  for (const jobs of [
    [], Array(9).fill(job), [{ ...job, approved: true }], [{ ...job, agent: 'Claude' }],
    [{ ...job, agent: 'antigravity' }], [{ ...job, instruction: '  ' }], [{ ...job, instruction: 'x'.repeat(8001) }],
    [{ ...job, instruction: null }], [job, { instructions: 'x', agent: 'codex' }],
  ]) assert.throws(() => parseAutoPlan(JSON.stringify({ jobs })));
  assert.throws(() => parseAutoPlan(JSON.stringify({ jobs: [job], execute: true })));
});

test('Chat · ningún efecto implícito, campo extra o comando libre pasa como propuesta', () => {
  const check = { kind: 'check', path: 'src/a.js' };
  for (const actions of [
    Array(9).fill(check), [null], [{ ...check, kind: 'write' }], [{ ...check, kind: 'shell' }],
    [{ ...check, content: '' }], [check, { ...check, argv: ['--eval'] }], [{ ...check, kind: 'write', content: 4 }],
    ...['', 'a/../x', 'c:\\tmp\\x', '/tmp/x', 'x\n.js', 'x\u202e.js', ' x', 'b'.repeat(513)].map(path => [{ ...check, path }]),
  ]) assert.throws(() => parseWorkReply(JSON.stringify({ ...reply, actions })));
  for (const body of [
    { ...reply, approved: true }, { ...reply, summary: ' ' }, { ...reply, summary: 's'.repeat(16001) },
    { summary: 'a' }, { actions: [] }, { ...reply, actions: {} },
  ]) assert.throws(() => parseWorkReply(JSON.stringify(body)));
});

test('Chat · mide el contenido exacto de escritura en bytes UTF-8, incluido el salto final', () => {
  const prepare = (content: string) => parseWorkReply(JSON.stringify({
    ...reply, actions: [{ kind: 'write', path: 'texto.txt', content }],
  })).actions[0]?.content;
  const exact = 'ñ'.repeat(24 * 1024 - 1) + '\r\n';
  assert.equal(prepare(exact), exact);
  assert.equal(prepare(''), '');
  assert.throws(() => prepare(exact + 'a'));
  assert.throws(() => prepare('x\ud800'));
  assert.throws(() => prepare('x\0y'));
});

test('Chat · la pauta de los agentes distingue planificación, propuestas y ejecución', () => {
  for (const text of [planInstructions, workInstructions]) {
    assert.match(text, /^Estás en ARCONTE, .*@menciones/);
    assert.equal(text.split('Estás en ARCONTE').length, 2);
  }
  assert.deepEqual(parseAutoPlan(planInstructions.match(/\{"jobs".+\}/)![0]!), [{ agent: 'codex', instruction: 'Encargo concreto' }]);
  assert.deepEqual(parseWorkReply(workInstructions.match(/\{"summary".+\}/)![0]!).actions, []);
  for (const kind of ['write', 'check', 'test', 'json']) assert.ok(workInstructions.includes('"kind":"' + kind + '"'));
});
