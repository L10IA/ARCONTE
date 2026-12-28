// Run with the Electron runtime itself, not as the application:
//   <app>\node_modules\electron\dist\electron.exe tests\electron\startup-error-window.mjs <evidence folder>
// Opens the real window of startup-error-window.ts and checks, through the
// renderer's own layout (not through accessibility), that every character of
// the folder is laid out, line by line, inside the window, and that the two
// actions are in sight; then uses it with real input events (mouse, wheel,
// keyboard). The window is shown as the application would show it, with the
// focus, and closed when its case ends. The profile is a temporary folder of
// this run. The clipboard is not touched: what would be copied is handed to
// the test instead (the real clipboard is tried in the VM).
import { app, BrowserWindow } from 'electron';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { showCopyPendingWindow } from '../../apps/desktop/src/main/startup-error-window.ts';
import { copyPendingAddress, copyPendingTitle } from '../../apps/desktop/src/main/startup-error.ts';

const evidence = process.argv.at(-1);
mkdirSync(evidence, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'arconte-r10-electron-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.on('window-all-closed', () => { /* the test decides when to end */ });

const results = { runtime: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }, profile, cases: [], failures: [] };
const until = async (condition, what, ms = 8000) => {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) { const value = await condition(); if (value) return value; await wait(50); }
  throw new Error(`timed out: ${what}`);
};
function begin(name, more = {}) {
  const entry = { name, ...more, checks: [] };
  results.cases.push(entry);
  entry.check = (what, ok, detail = '') => { entry.checks.push({ ok: Boolean(ok), what, detail: String(detail) }); if (!ok) results.failures.push(`[${name}] ${what} ${detail}`); };
  return entry;
}
const rect = (quad) => ({ left: Math.min(quad[0], quad[6]), top: Math.min(quad[1], quad[3]), right: Math.max(quad[2], quad[4]), bottom: Math.max(quad[5], quad[7]) });
const inside = (inner, outer, slack = 0.5) => inner.left >= outer.left - slack && inner.top >= outer.top - slack && inner.right <= outer.right + slack && inner.bottom <= outer.bottom + slack;

// What the renderer laid out, asked of it directly: the folder line by line
// (the text of each line and where it is in the window now), and where the rest is.
async function layoutOf(contents) {
  const send = (method, parameters = {}) => contents.debugger.sendCommand(method, parameters);
  const snapshot = await send('DOMSnapshot.captureSnapshot', { computedStyles: [] });
  const strings = snapshot.strings;
  const { nodes, layout, textBoxes } = snapshot.documents[0];
  const byId = (id) => nodes.attributes.findIndex((pairs) => pairs.some((value, index) => index % 2 === 0 && strings[value] === 'id' && strings[pairs[index + 1]] === id));
  const textOf = (id) => { const element = byId(id); const node = nodes.parentIndex.findIndex((parent, index) => parent === element && strings[nodes.nodeName[index]] === '#text'); return node < 0 ? null : { node, text: strings[nodes.nodeValue[node]] }; };
  const path = textOf('ruta');
  const layoutIndex = layout.nodeIndex.indexOf(path.node);
  const laidOut = strings[layout.text[layoutIndex]];
  const lineTexts = textBoxes.layoutIndex.map((owner, index) => ({ owner, index })).filter((box) => box.owner === layoutIndex)
    .map((box) => laidOut.substr(textBoxes.start[box.index], textBoxes.length[box.index]));
  const { root } = await send('DOM.getDocument', { depth: 0 });
  const find = async (selector) => (await send('DOM.querySelector', { nodeId: root.nodeId, selector })).nodeId;
  const box = async (selector) => { const nodeId = await find(selector); return nodeId ? rect((await send('DOM.getBoxModel', { nodeId })).model.border) : null; };
  const { node } = await send('DOM.describeNode', { nodeId: await find('#ruta'), depth: 1 });
  const textNodeId = (await send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [node.children[0].backendNodeId] })).nodeIds[0];
  const quads = (await send('DOM.getContentQuads', { nodeId: textNodeId })).quads.map(rect);
  const metrics = await send('Page.getLayoutMetrics');
  return {
    text: path.text,
    lines: lineTexts.map((text, index) => ({ text, ...quads[index] })),
    places: quads.length,
    viewport: { left: 0, top: 0, right: metrics.cssLayoutViewport.clientWidth, bottom: metrics.cssLayoutViewport.clientHeight },
    main: await box('main'), lastParagraph: await box('main > p:last-child'),
    copy: await box('#copiar'), close: await box('#cerrar'), note: textOf('nota')?.text ?? null,
  };
}
const centre = (box) => ({ x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2) });
function click(contents, box) {
  const at = { ...centre(box), button: 'left', clickCount: 1 };
  contents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y });
  contents.sendInputEvent({ type: 'mouseDown', ...at });
  contents.sendInputEvent({ type: 'mouseUp', ...at });
}
const capture = async (contents, name) => writeFileSync(join(evidence, `${name}.png`), (await contents.capturePage()).toPNG());

async function open(copyPath, size, copy) {
  const copied = [];
  const state = { closed: false, rejected: null };
  showCopyPendingWindow(copyPath, { copy: copy ?? ((text) => copied.push(text)) }).then(() => { state.closed = true; }, (error) => { state.rejected = error; });
  const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  const contents = window.webContents;
  await until(() => window.isVisible() && !contents.isLoading(), 'window shown');
  if (size) { window.setMinimumSize(1, 1); window.setContentSize(size.width, size.height); }
  window.focus();
  await wait(300);
  contents.debugger.attach('1.3');
  return { window, contents, copied, state };
}

async function useIt(name, copyPath, size) {
  const entry = begin(name, { copyPath, length: copyPath.length });
  const { window, contents, copied, state } = await open(copyPath, size);
  entry.window = { title: window.getTitle(), content: window.getContentSize(), javascript: contents.getLastWebPreferences().javascript, url: contents.getURL() };
  entry.check('the window is the notice: its title, its own address, no script', window.getTitle() === copyPendingTitle && contents.getURL() === copyPendingAddress.first && contents.getLastWebPreferences().javascript === false);

  const first = await layoutOf(contents);
  entry.lines = first.lines;
  entry.check('the text of the folder in the page is the folder, exactly', first.text === copyPath, JSON.stringify(first.text));
  entry.check('every character of the folder is laid out, in order, nothing added or left out', first.lines.map((line) => line.text).join('') === copyPath && first.places === first.lines.length, `${first.lines.length} lines, ${first.places} places`);
  entry.check('no line of the folder goes beyond the sides of the window', first.lines.every((line) => line.left >= 0 && line.right <= first.viewport.right + 0.5));
  entry.check('Copiar ruta and Cerrar are in sight without scrolling', inside(first.copy, first.viewport) && inside(first.close, first.viewport), JSON.stringify({ copy: first.copy, close: first.close, viewport: first.viewport }));
  const visibleMain = { left: first.main.left, top: first.main.top, right: first.main.right, bottom: Math.min(first.main.bottom, first.viewport.bottom) };
  entry.allLinesInSightAtOnce = first.lines.every((line) => inside(line, visibleMain));
  entry.wholeTextInSight = inside(first.lastParagraph, visibleMain);
  if (!size) {
    entry.check('at its ordinary size every line of the folder is in sight without scrolling', entry.allLinesInSightAtOnce);
    entry.check('at its ordinary size the whole notice is in sight without scrolling', entry.wholeTextInSight, JSON.stringify({ lastParagraph: first.lastParagraph, main: visibleMain }));
  }
  await capture(contents, `${name}-1-shown`);
  if (!entry.allLinesInSightAtOnce) {
    // A small window: the text scrolls. With the wheel, every line of the folder comes into sight.
    const seen = new Set();
    const at = centre(visibleMain);
    for (let turn = 0; turn < 40 && seen.size < first.lines.length; turn += 1) {
      (await layoutOf(contents)).lines.forEach((line, index) => { if (inside(line, visibleMain)) seen.add(index); });
      contents.sendInputEvent({ type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -40, canScroll: true });
      await wait(120);
    }
    entry.linesSeenByScrolling = seen.size;
    entry.check('scrolling with the wheel brings every line of the folder into sight', seen.size === first.lines.length, `${seen.size} of ${first.lines.length}`);
    const after = await layoutOf(contents);
    entry.check('and the two actions stay in sight while scrolling', inside(after.copy, after.viewport) && inside(after.close, after.viewport));
    await capture(contents, `${name}-1b-scrolled`);
  }

  // "Copiar ruta" with the mouse: what is copied is the folder, and the page says so.
  click(contents, first.copy);
  await until(async () => copied.length === 1 && !contents.isLoading() && (await layoutOf(contents)).note, 'copied by mouse');
  entry.check('Copiar ruta, by mouse, copies the folder exactly', copied[0] === copyPath, JSON.stringify(copied));
  const second = await layoutOf(contents);
  entry.check('after copying, the page says so and still lays out the whole folder', second.note === 'Ruta copiada al portapapeles.' && second.lines.map((line) => line.text).join('') === copyPath, second.note);
  entry.check('and the two actions are still in sight', inside(second.copy, second.viewport) && inside(second.close, second.viewport));
  await capture(contents, `${name}-2-copied`);
  click(contents, second.copy);
  await until(() => copied.length === 2 && !contents.isLoading(), 'copied a second time');
  entry.check('Copiar ruta works again after the page was replaced', copied[1] === copyPath);
  // With the keyboard: Tab until the link is reached, Enter follows it. When the
  // text scrolls (a small window) the text itself takes the first Tab, so that
  // it can be scrolled with the arrow keys; the link is the next one.
  await wait(200);
  contents.focus();
  const press = async (keyCode) => { contents.sendInputEvent({ type: 'keyDown', keyCode }); contents.sendInputEvent({ type: 'keyUp', keyCode }); await wait(120); };
  for (entry.tabsToCopy = 1; entry.tabsToCopy <= 3; entry.tabsToCopy += 1) {
    await press('Tab');
    await press('Enter');
    await wait(300);
    if (copied.length === 3) break;
  }
  await until(() => !contents.isLoading(), 'page ready');
  entry.check('Copiar ruta, by keyboard (Tab, Enter), copies the folder exactly', copied.length === 3 && copied[2] === copyPath, `Tab pressed ${entry.tabsToCopy} times`);

  // "Cerrar" with the mouse closes the window, and only then does the caller go on.
  const last = await layoutOf(contents);
  entry.check('the window stays open until Cerrar', !state.closed && !state.rejected && !window.isDestroyed());
  click(contents, last.close);
  await until(() => state.closed || state.rejected, 'closed by Cerrar');
  entry.check('Cerrar closes the window and lets the caller go on', state.closed && !state.rejected && window.isDestroyed());
}

async function others() {
  const folder = 'C:\\tmp\\arconte-db-check-abcdef';
  // The clipboard refuses: nothing is thrown, the page says so, and the window goes on working.
  let entry = begin('clipboard-refuses');
  let opened = await open(folder, null, () => { throw new Error('the clipboard is in use'); });
  click(opened.contents, (await layoutOf(opened.contents)).copy);
  const told = await until(async () => !opened.contents.isLoading() && (await layoutOf(opened.contents)).note, 'told that it was not copied');
  entry.check('when copying fails the page says that it could not be copied', told === 'No se pudo copiar. Selecciona la ruta y cópiala con Ctrl+C.', told);
  entry.check('and the window is still open and its notice still whole', !opened.state.closed && !opened.state.rejected && (await layoutOf(opened.contents)).text === folder);
  await capture(opened.contents, 'clipboard-refuses');
  click(opened.contents, (await layoutOf(opened.contents)).close);
  await until(() => opened.state.closed || opened.state.rejected, 'closed');
  entry.check('and Cerrar still closes it', opened.state.closed && !opened.state.rejected);

  // The page does not load: the caller must learn of it, although the window is gone.
  // Two ways of not loading. In both the caller must be told (a rejection), not left to
  // think that the person closed the window, and no window may stay.
  const failures = {
    // Certain, and before anything is asked for: loading, for this one window of the test, is a refusal.
    'page-does-not-load': (window) => { window.webContents.loadURL = () => Promise.reject(new Error('refused by the test before loading')); },
    // A real load, cut short from outside as soon as it has started.
    'load-cut-short': (window) => { const contents = window.webContents; contents.once('did-start-navigation', () => setImmediate(() => { if (!contents.isDestroyed()) contents.stop(); })); },
  };
  for (const [name, spoil] of Object.entries(failures)) {
    entry = begin(name);
    app.once('browser-window-created', (_event, window) => spoil(window));
    const outcome = await Promise.race([
      showCopyPendingWindow(folder, { copy: () => {} }).then(() => 'resolved', (error) => `rejected: ${error?.code ?? ''} ${error?.message ?? error}`),
      wait(10000).then(() => 'neither resolved nor rejected in 10 s'),
    ]);
    entry.outcome = outcome;
    entry.check('a page that does not load rejects, and is not taken for a window the person closed', outcome.startsWith('rejected'), outcome);
    await wait(300);
    entry.check('and leaves no window behind', BrowserWindow.getAllWindows().every((window) => window.isDestroyed()));
  }

  // Closed from its title bar.
  entry = begin('closed-from-the-title-bar');
  opened = await open(folder);
  opened.window.close();
  await until(() => opened.state.closed || opened.state.rejected, 'closed');
  entry.check('closing the window resolves', opened.state.closed && !opened.state.rejected);

  // Closed while the page is being replaced after copying: still a window the person closed.
  entry = begin('closed-while-the-page-is-replaced');
  opened = await open(folder);
  click(opened.contents, (await layoutOf(opened.contents)).copy);
  await until(() => opened.copied.length === 1, 'copied');
  opened.window.close();
  await until(() => opened.state.closed || opened.state.rejected, 'closed');
  entry.check('closing during the reload resolves and does not reject', opened.state.closed && !opened.state.rejected, String(opened.state.rejected));
}

const watchdog = setTimeout(() => { results.failures.push('the test did not finish in 120 s'); finish(); }, 120000);
function finish() {
  clearTimeout(watchdog);
  for (const entry of results.cases) delete entry.check;
  writeFileSync(join(evidence, 'results.json'), JSON.stringify(results, null, 2));
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.destroy();
  app.exit(results.failures.length ? 1 : 0);
}
// Not awaited at the top of the module: Electron does not announce that it is ready until this module has finished loading.
app.whenReady().then(async () => {
  try {
    await useIt('vm-path', 'C:\\TestProfiles\\fixture-user\\AppData\\Local\\Temp\\arconte-startup-00000000-0000-4000-8000-000000000000\\tmp\\arconte-db-check-A1b2C3');
    await useIt('long-path-smallest-window', `C:\\TestProfiles\\fixture-user\\AppData\\Local\\Temp\\${'carpeta-sin-espacios-'.repeat(9)}\\tmp\\arconte-db-check-A1b2C3`, { width: 420, height: 320 });
    await useIt('odd-characters', 'C:\\Users\\Ana  María\\A&B <tmp> "x" \'y\' 100% #1\\tmp\\arconte-db-check-ñandú');
    await others();
  } catch (error) {
    results.failures.push(`error: ${error.stack ?? error}`);
  }
  finish();
});
