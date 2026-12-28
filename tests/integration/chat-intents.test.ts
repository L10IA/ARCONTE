import assert from 'node:assert/strict';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { suggestChatContext } from '../../apps/desktop/src/main/governance/chat-context.ts';
import { chatIntent } from '../../apps/desktop/src/renderer/chat-intents.ts';

test('Chat · crear y mover con comandos o peticiones completas, preservando el nombre', () => {
  for (const input of ['crea un nuevo proyecto', '/proyecto', 'Por favor crea un proyecto desde cero.']) {
    assert.deepEqual(chatIntent(input), { kind: 'create', name: '' });
  }
  for (const input of ['/proyecto Mi nombre', 'crea un proyecto llamado «Mi nombre»',
    '¿Puedes crear un proyecto con el nombre Mi nombre?', 'CRÉAME un proyecto que se llame "Mi nombre".']) {
    assert.deepEqual(chatIntent(input), { kind: 'create', name: 'Mi nombre' });
  }
  for (const input of ['/mover Atlas', 'mueve este chat al proyecto Atlas', 'Pasa esta conversación a Atlas',
    'guarda este chat en el proyecto Atlas, por favor.', 'Traslada el chat a un proyecto llamado Atlas']) {
    assert.deepEqual(chatIntent(input), { kind: 'move', name: 'Atlas' });
  }
  assert.deepEqual(chatIntent('mueve este chat a otro proyecto'), { kind: 'move', name: '' });
  assert.deepEqual(chatIntent('/mover Café 2.0'), { kind: 'move', name: 'Café 2.0' });
});

test('Chat · reconoce las dos preguntas de contexto y expresiones equivalentes', () => {
  for (const input of ['Dime de qué trata el proyecto?', 'De qué es el proyecto?', '¿De que va este proyecto?',
    '¿Qué hace mi proyecto?', 'Describe el proyecto.', 'En qué consiste  este proyecto', 'Dame un resumen del proyecto']) {
    assert.deepEqual(chatIntent(input), { kind: 'overview', name: '' });
  }
});

test('Chat · no convierte instrucciones ajenas, ejemplos, menciones o rutas en acciones', () => {
  for (const input of [
    '', '> crea un proyecto llamado Atlas', 'Me dijo: crea un proyecto llamado Atlas', '«mueve este chat al proyecto Atlas»',
    'No muevas este chat al proyecto Atlas', '¿Cómo se crea un proyecto?', '    /proyecto ejemplo', '/proyectos',
    '\x60/proyecto Atlas\x60', 'Texto\n/mover Atlas', '/proyecto Atlas\nluego', 'Crea un proyecto para enseñar Javascript',
    '@Codex crea un proyecto', '/mover Atlas @Claude', '/proyecto @ClaudeCode', 'Crea un proyecto llamado Atlas y borra X',
    '/proyecto ../carpeta', '/proyecto D:\\prueba', '/mover .clave', '/mover A\u202eB', '/mover ' + 'a'.repeat(101),
    'Dime de qué trata el proyecto antes de hacer cambios', '¿De qué trata el proyecto? @Codex comenta',
  ]) assert.equal(chatIntent(input), null, input);
});

function temporary(t: TestContext) {
  const parent = realpathSync.native(tmpdir());
  const dir = mkdtempSync(join(parent, 'atlas-context-'));
  const identity = lstatSync(dir, { bigint: true });
  const root = join(dir, 'project');
  mkdirSync(root);
  t.after(() => {
    const current = lstatSync(dir, { bigint: true });
    assert.ok(current.isDirectory() && current.ino === identity.ino && current.dev === identity.dev);
    assert.equal(dirname(realpathSync.native(dir)), parent);
    rmSync(dir, { recursive: true, maxRetries: 3 });
  });
  return { dir, root, docs: join(root, 'docs') };
}

test('Chat · propone documentos relativos en orden estable y omite rutas no previstas', t => {
  const { root, docs } = temporary(t);
  mkdirSync(docs);
  assert.deepEqual(suggestChatContext(root), []);
  for (const name of ['package.json', 'AGENTS.md', 'docs/index.md', 'otros.md', '.env', 'README.md']) {
    writeFileSync(join(root, name), 'contenido ficticio');
  }
  const expected = ['README.md', 'docs/index.md', 'package.json'];
  assert.deepEqual(suggestChatContext(root), expected);
  writeFileSync(join(root, 'README.md'), '');
  assert.deepEqual(suggestChatContext(root), expected.slice(1));
  assert.deepEqual(suggestChatContext('..'), []);
});

test('Chat · omite enlaces, duplicados físicos, bytes inválidos, datos privados y archivos grandes', t => {
  const { dir, root, docs } = temporary(t);
  for (const [name, data] of [
    ['README.txt', '   '], ['README.md', 'á'.repeat(24 * 1024 + 1)], ['LEEME.md', Buffer.from([0xff])],
    ['package.json', 'pass' + 'word = valor-ficticio'], ['pyproject.toml', 'oculto\0'], ['Cargo.toml', '[package]'],
  ] as const) writeFileSync(join(root, name), data);
  const other = join(dir, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'README.md'), 'no pertenece al proyecto');
  writeFileSync(join(other, 'original.md'), 'otra fuente externa');
  linkSync(join(other, 'original.md'), join(root, 'README.es.md'));
  symlinkSync(other, docs, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    assert.deepEqual(suggestChatContext(root), ['Cargo.toml']);
    assert.deepEqual(suggestChatContext(docs), []);
  } finally { unlinkSync(docs); }
});
