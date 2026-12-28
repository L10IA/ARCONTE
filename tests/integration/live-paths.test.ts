import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectText } from '../../packages/core/src/live-paths.ts';

const root = 'C:\\Users\\ana\\AppData\\Roaming\\ARCONTE\\vivo\\0a1b2c3d4e\\copias\\antigravity\\Mi proyecto';
const slash = root.replaceAll('\\', '/'), url = 'file:///' + encodeURI(slash);

test('Un mensaje nombra los archivos del proyecto, no los de la copia de quien lo escribe', () => {
  for (const [written, shown] of [
    [`Cambié [numeros.mjs](${url}/src/numeros.mjs#L5-L13) y [\`a b.ts\`](${url}/a%20b.ts).`, 'Cambié `src/numeros.mjs:5-13` y `a b.ts`.'],
    [`[sumar](${url}/src/n%C3%BAmeros.mjs#L5) suma.`, 'sumar (`src/números.mjs:5`) suma.'], [`En [la carpeta](${url}/).`, 'En la carpeta (`Mi proyecto`).'],
    [`Está en ${root}\\src\\a.ts y en ${slash}/b.ts, dentro de ${root}.`, 'Está en src\\a.ts y en b.ts, dentro de Mi proyecto.'],
    [`\`cd "${root}\\"\` y \`${root}\\a b.ts\``, '`cd "Mi proyecto"` y `a b.ts`'], ['/c' + slash.slice(2) + '/x.ts', 'x.ts'],
    ['[a.ts:4](a.ts:4) y [Makefile:9](Makefile:9) y [guía](<docs/la guía.md>)', '`a.ts:4` y `Makefile:9` y guía (`docs/la guía.md`)'],
  ] as const) {
    assert.equal(projectText(written, root), shown);
    assert.equal(projectText(shown, root), shown, 'Repetirlo no cambia nada.');
  }
});

test('Lo que no es de su copia se queda como está', () => {
  for (const text of [`${root}-2\\x.ts y ${root}.bak`, '[web](https://a.com/b) ![foto](src/a.png) [sección](#uno) [otra](C:/otra/x.ts) [fuera](file:///C:/otra/x.ts)',
    '```md\n[Guía](docs/guia.md)\n```\n`[a](b)`', '```\n[Guía](docs/guia.md)', 'Llama a lista[0](x), a f(a)[1](b) y a m[i][j](c)', 'Una lista [x] (no es un enlace) y C:\\Users\\ana\\otra.txt']) assert.equal(projectText(text, root), text);
});

test('Mientras se escribe, una ruta a medias espera y el final es el mismo', () => {
  const whole = `Cambié [numeros.mjs](${url}/src/numeros.mjs#L5-L13) en ${root}\\src\\a.ts y \`${slash}/b.ts\`. Fin.`;
  for (let size = 1; size < 90; size++) {
    let seen = '';
    for (let at = 0; at < whole.length; at += size) seen = projectText(seen + whole.slice(at, at + size), root, true);
    assert.equal(seen, 'Cambié `src/numeros.mjs:5-13` en src\\a.ts y `b.ts`. Fin.', `trozos de ${size}`);
  }
});

test('Un texto enorme o con signos sueltos no detiene la conversación', () => {
  for (const odd of ['\\', '[', '`', '```', '[a](', '[a](<', 'C:\\Users\\ana\\', '[a](b.ts) \\ `x` [[ ( ']) {
    const text = odd.repeat(40_000), start = performance.now();
    projectText(text, root);
    assert.ok(performance.now() - start < 1500, `${JSON.stringify(odd)}: ${Math.round(performance.now() - start)} ms`);
  }
});
