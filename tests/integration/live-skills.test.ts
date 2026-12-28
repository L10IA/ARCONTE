import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeSkills, askedSkills, readSkill, skillList, type SkillEdition } from '../../packages/core/src/live-skills.ts';

const edition = (name: string, instructions = `## SKILL.md\n# ${name}\nPasos de ${name}.`, description = `Sirve para ${name}.`): SkillEdition =>
  ({ descriptor: { id: name, kind: 'skill', name, description }, instructions });
const many = (count: number, about: string) => activeSkills(Array.from({ length: count }, (_, i) => edition('skill-' + i, undefined, about)));

test('cada skill activa tiene una orden corta y propia, aunque dos se llamen igual', () => {
  const skills = activeSkills([edition('Revisión de textos'), edition('revision-de-textos'), edition('Memoria'), edition('Álbum', 'Texto suelto.', '  Fotos\n  en orden.  ')]);
  assert.deepEqual(skills.map(({ command, name }) => [command, name]),
    [['album', 'Álbum'], ['memoria-2', 'Memoria'], ['revision-de-textos', 'Revisión de textos'], ['revision-de-textos-2', 'revision-de-textos']]);
  assert.equal(skills[0]!.about, 'Fotos en orden.');
});

test('la lista de skills nunca crece sin límite: se acortan las descripciones y, si no basta, quedan los nombres', () => {
  assert.equal(skillList([]), '');
  assert.equal(skillList(many(2, 'Sirve para esto.')), '- skill-0: Sirve para esto.\n- skill-1: Sirve para esto.');
  assert.equal(skillList(activeSkills([edition('sola', undefined, '')])), '- sola');
  const about = 'palabra '.repeat(100);
  for (const [count, shape] of [[20, /^- skill-0: .{200,240}…\n/], [60, /^- skill-0: .{100,120}…\n/], [100, /^- skill-0: .{40,60}…\n/], [379, /^skill-0, skill-1, [^\n]+skill-99$/], [3000, /^skill-0, [^\n]+ y \d{4} más$/]] as const) {
    const list = skillList(many(count, about));
    assert.match(list, shape, String(count));
    assert.ok(list.length <= 8_020, `${count}: ${list.length}`);
  }
});

test('una skill se lee entera, con sus demás documentos a mano y por partes si es larga', () => {
  const long = Array.from({ length: 3000 }, (_, i) => `Paso ${i + 1} de una guía muy larga.`).join('\n');
  const skills = activeSkills([
    edition('Textos', `## references/tono.md\nTutea.\n\n## SKILL.md\n# Textos\n\n## notas.md\nEsto sigue siendo la guía.\n\n## references/largo.md\n${long}`),
    edition('suelta', 'Escribe corto.'),
  ]);
  const main = readSkill(skills, { name: '/textos' });
  assert.equal(main.read, 'Textos');
  assert.match(main.text, /^Skill «Textos», documento SKILL\.md\.\nOtros documentos suyos: references\/tono\.md, references\/largo\.md\./);
  assert.ok(main.text.endsWith('\n\n# Textos\n\n## notas.md\nEsto sigue siendo la guía.'), main.text);
  assert.match(readSkill(skills, { name: 'Textos', document: 'references/tono.md' }).text, /\n\nTutea\.$/);
  assert.match(readSkill(skills, { name: 'suelta' }).text, /documento SKILL\.md\.\n(?!Otros)[\s\S]*\n\nEscribe corto\.$/);

  // Por partes no se pierde ni se repite nada.
  let read = '';
  for (let part = 1, more = true; more; part++) {
    const { text } = readSkill(skills, { name: 'Textos', document: 'references/largo.md', part });
    assert.ok(text.length < 31_000);
    const [, at, of] = /, parte (\d+) de (\d+)\./.exec(text)!;
    assert.equal(Number(at), part);
    read += text.slice(text.indexOf('\n\n') + 2);
    more = part < Number(of);
  }
  assert.equal(read, long);

  const missing = readSkill(skills, { name: 'Textos', document: 'otro.md' });
  assert.deepEqual([missing.isError, missing.read], [true, undefined]);
  assert.match(missing.text, /Tiene: references\/tono\.md, SKILL\.md, references\/largo\.md\.$/);
  assert.match(readSkill(skills, { name: 'suelta', part: 9 }).text, /no tiene parte 9/);
});

test('quien no sabe el nombre pregunta por el tema, y solo se le habla de las activas', () => {
  const skills = activeSkills([edition('pdf', undefined, 'Lee y crea documentos.'), edition('hojas', undefined, 'Tablas de cálculo y gráficos.'), edition('correo', undefined, 'Escribe mensajes.')]);
  const found = readSkill(skills, { name: 'tablas de calculo' });
  assert.deepEqual([found.read, found.isError], [undefined, undefined]);
  assert.match(found.text, /«tablas de calculo»[\s\S]*\n- hojas: Tablas de cálculo y gráficos\.$/);
  assert.doesNotMatch(readSkill(skills, { name: 'astronomía' }).text, /hojas|pdf|correo/);
  for (const name of [undefined, 7, '', { a: 1 }]) assert.equal(readSkill(skills, { name }).read, undefined);
  assert.match(readSkill([], { name: 'pdf' }).text, /no tiene ninguna skill activa/);
});

test('una skill se pide con su orden, sin confundirla con una ruta o una dirección', () => {
  const skills = activeSkills([edition('pdf'), edition('Revisión de textos')]);
  for (const [text, asked] of [
    ['/pdf haz el informe', ['pdf']], ['Usa /Revision-de-textos.', ['revision-de-textos']], ['(/pdf), y después «/revision-de-textos»', ['pdf', 'revision-de-textos']],
    ['Mira /pdf/uno.txt', []], ['Cambia /pdf.js', []], ['src/pdf y C:/pdf', []], ['https://ejemplo.test/pdf', []], ['/pdfs y /otra', []], ['', []],
  ] as const) assert.deepEqual(askedSkills(text, skills), asked, text);
});
