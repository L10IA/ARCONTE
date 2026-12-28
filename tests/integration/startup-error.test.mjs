// node --test tests/startup-error.test.mjs
// The page of the "copy pending" notice, who is told what, and the plain messages, without Electron.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyPendingActions, copyPendingAddress, copyPendingAnswer, copyPendingPage, copyPendingScheme, copyPendingTitle, reportStartupError, startupErrorMessage } from '../../apps/desktop/src/main/startup-error.ts';
import { DatabaseCopyPendingError } from '../../packages/storage/src/open-database.ts';

const folder = 'C:\\TestProfiles\\fixture-user\\AppData\\Local\\Temp\\arconte-startup-00000000-0000-4000-8000-000000000000\\tmp\\arconte-db-check-A1b2C3';
const unescape = (html) => html.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
const pathIn = (html) => unescape(/<p id="ruta">([\s\S]*?)<\/p>/.exec(html)[1]);

test('the page gives the folder whole, exactly once, and says what the plain message says', () => {
  const page = copyPendingPage(folder, 'first');
  assert.equal(pathIn(page), folder);
  assert.equal(page.split(folder).length - 1, 1, 'the folder is in the page once, as text, in no link or attribute');
  for (const sentence of [
    'ARCONTE no se abrió',
    'Puede estar abierta en otro programa o faltar permiso para eliminarla.',
    'La base original no se modificó.',
    'La copia temporal sigue en esta carpeta:',
    'ARCONTE no la borrará después.',
    'Si otro programa la tiene abierta, ciérralo.',
    'Si no puedes borrarla, revisa los permisos de esa carpeta.',
  ]) assert.ok(page.includes(sentence), sentence);
  assert.ok(!page.includes('...') && !page.includes('…'), 'nothing in the page is shortened');
});

test('the folder is shown as it is: spaces kept, wrapped anywhere, never cut, selectable at once', () => {
  const page = copyPendingPage(folder, 'first');
  const style = /#ruta \{([\s\S]*?)\}/.exec(page)[1];
  assert.match(style, /white-space: pre-wrap/);
  assert.match(style, /overflow-wrap: anywhere/);
  assert.match(style, /user-select: all/);
  assert.doesNotMatch(page, /text-overflow|overflow:\s*hidden|nowrap/);
});

test('a folder with characters of HTML, several spaces, accents and quotes comes out the same', () => {
  for (const odd of [
    'C:\\Users\\Ana  María\\A&B <tmp> "x" \'y\'\\arconte-db-check-a1B2c3',
    'C:\\tmp\\</p><script>alert(1)</script>\\arconte-db-check-zzzzzz',
    'C:\\tmp\\100% #1 ?a=b&amp;\\arconte-db-check-qqqqqq',
    `C:\\${'carpeta-muy-larga-'.repeat(12)}\\arconte-db-check-999999`,
  ]) {
    for (const state of ['first', 'copied', 'notCopied']) {
      const page = copyPendingPage(odd, state);
      assert.equal(pathIn(page), odd);
      assert.equal((page.match(/<script/gi) ?? []).length, 0, 'no script can come from the folder');
      assert.equal((page.match(/<a /g) ?? []).length, 2);
    }
  }
});

test('the page has no script and loads nothing; its only links are the two actions', () => {
  const page = copyPendingPage(folder, 'copied');
  assert.doesNotMatch(page, /<script|javascript:|<img|<link|<iframe|<form|<object|<embed|url\(|@import|https?:|file:|data:/i);
  assert.match(page, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/);
  assert.deepEqual([...page.matchAll(/href="([^"]*)"/g)].map((match) => match[1]), [copyPendingActions.copy, copyPendingActions.close]);
  assert.deepEqual([...page.matchAll(/<a id="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((match) => `${match[1]}=${match[2]}`), ['copiar=Copiar ruta', 'cerrar=Cerrar']);
  assert.ok(page.includes(`<title>${copyPendingTitle}</title>`));
});

test('the two actions are outside the part that scrolls, so that they stay in sight in a small window', () => {
  const page = copyPendingPage(folder, 'copied');
  const main = /<main>([\s\S]*?)<\/main>/.exec(page)[1];
  const footer = /<footer>([\s\S]*?)<\/footer>/.exec(page)[1];
  assert.ok(main.includes('id="ruta"') && !main.includes('<a '));
  assert.deepEqual([...footer.matchAll(/<a id="([^"]*)"/g)].map((match) => match[1]), ['copiar', 'cerrar']);
  assert.match(page, /main \{[^}]*overflow: auto/);
  assert.match(page, /footer \{[^}]*flex: none/);
});

test('what is said next to Copiar ruta: nothing at first, that it was copied, or that it could not be', () => {
  assert.doesNotMatch(copyPendingPage(folder, 'first'), /id="nota"/);
  assert.match(copyPendingPage(folder, 'copied'), /<span id="nota" role="status">Ruta copiada al portapapeles\.<\/span>/);
  assert.match(copyPendingPage(folder, 'notCopied'), /<span id="nota" role="status">No se pudo copiar\. Selecciona la ruta y cópiala con Ctrl\+C\.<\/span>/);
  assert.ok(!copyPendingPage(folder, 'notCopied').includes('Ruta copiada'));
});

test('the window is answered only at its own addresses, and with the page of each', () => {
  assert.equal(copyPendingAnswer(copyPendingAddress.first, folder), copyPendingPage(folder, 'first'));
  assert.equal(copyPendingAnswer(copyPendingAddress.copied, folder), copyPendingPage(folder, 'copied'));
  assert.equal(copyPendingAnswer(copyPendingAddress.notCopied, folder), copyPendingPage(folder, 'notCopied'));
  for (const address of Object.values(copyPendingAddress)) assert.ok(address.startsWith(`${copyPendingScheme}://aviso/`));
  for (const other of ['arconte-error://aviso/otra', 'arconte-error://otro/', 'arconte-error://aviso/?copiada&x', 'https://aviso/', 'file:///C:/x', '']) {
    assert.equal(copyPendingAnswer(other, folder), null, other);
  }
});

// ---------- Who is told what, and how (reportStartupError) ----------
const pending = () => new DatabaseCopyPendingError(folder, 'C:\\datos\\arconte.sqlite', new Error('EPERM'), undefined);
const recorder = (window) => {
  const seen = { windows: [], boxes: [], logs: [] };
  return { seen, show: { window: async (copyPath) => { seen.windows.push(copyPath); await window?.(); }, box: (message) => seen.boxes.push(message), log: (message) => seen.logs.push(message) } };
};

test('a copy left behind is shown in the window, with its exact folder, and in nothing else', async () => {
  const { seen, show } = recorder();
  await reportStartupError(pending(), show);
  assert.deepEqual(seen.windows, [folder]);
  assert.deepEqual(seen.boxes, []);
  assert.deepEqual(seen.logs, ['database-copy-pending Error']);
});

test('startup logs retain the phase and a known error code without raw messages, paths or arbitrary identifiers', async () => {
  const { seen, show } = recorder();
  await reportStartupError(Object.assign(new Error(folder), { code: 'EACCES', path: folder }), show);
  await reportStartupError(Object.assign(new TypeError(folder), { name: folder, code: folder }), show);
  await reportStartupError({ code: folder, stack: folder }, show);
  assert.deepEqual(seen.logs, ['startup Error EACCES', 'startup TypeError', 'startup Unknown']);
});

test('it waits for the window to be closed before going on', async () => {
  let close;
  const { seen, show } = recorder(() => new Promise((resolve) => { close = resolve; }));
  let finished = false;
  const reported = reportStartupError(pending(), show).then(() => { finished = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  close();
  await reported;
  assert.equal(finished, true);
  assert.deepEqual(seen.boxes, []);
});

test('if the window cannot be shown, the plain message with the folder is shown instead, once', async () => {
  for (const failure of [() => Promise.reject(new Error('ERR_ABORTED (-3) loading arconte-error://aviso/')), () => { throw new Error('no window'); }]) {
    const { seen, show } = recorder(failure);
    await reportStartupError(pending(), show);
    assert.equal(seen.boxes.length, 1);
    assert.ok(seen.boxes[0].includes(folder));
    assert.equal(seen.logs.length, 2, 'both what happened and why the window failed are logged');
  }
});

test('any other failure keeps the plain general message and opens no window', async () => {
  for (const other of [new Error('this is not an ARCONTE database'), 'no es un error', undefined]) {
    const { seen, show } = recorder();
    await reportStartupError(other, show);
    assert.deepEqual(seen.windows, []);
    assert.deepEqual(seen.boxes, ['No se pudo abrir el espacio de trabajo local.']);
  }
});

test('the plain messages: the general one stays as it was, and the fallback still gives the folder', () => {
  assert.equal(startupErrorMessage(new Error('otra cosa')), 'No se pudo abrir el espacio de trabajo local.');
  assert.equal(startupErrorMessage('no es un error'), 'No se pudo abrir el espacio de trabajo local.');
  const message = startupErrorMessage(pending());
  assert.ok(message.includes(folder));
  assert.match(message, /La base original no se modificó/);
});
