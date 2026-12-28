'use strict';
// Node 26. Pasar una carpeta de salida nueva y, opcionalmente, la raíz de la zona.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, copyFileSync, writeFileSync, constants } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { LIENZO_NODE_MODULES, LIENZO_CHROMIUM } = process.env;
assert(process.argv[2] && LIENZO_NODE_MODULES && LIENZO_CHROMIUM, 'Faltan la salida o las rutas locales de Playwright.');
const out = resolve(process.argv[2]);
const zone = resolve(process.argv[3] || join(__dirname, '../..'));
const root = join(zone, 'apps/desktop/src/main/lienzo-11');
const { bruma } = require(join(root, 'bruma.ts'));
const { deliverLienzo11 } = require(join(zone, 'packages/core/src/lienzo-11-delivery.ts'));
const { prototypeCode } = require(join(zone, 'apps/desktop/src/renderer/prototype-code.ts'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
mkdirSync(out);
process.env.TEMP = process.env.TMP = process.env.TMPDIR = out;
const { chromium } = require(join(LIENZO_NODE_MODULES, 'playwright'));

async function check() {
  const { projectId, revision } = bruma;
  const original = structuredClone(bruma);
  const source = join(out, 'Bruma.html');
  const gallery = ['recursos/marca.webp', 'recursos/lago.webp'].map(relativePath => ({
    projectId, relativePath, currentSha256: sha(readFileSync(join(root, relativePath))),
  }));
  const browser = await chromium.launch({ headless: true, executablePath: LIENZO_CHROMIUM });
  try {
    const ctx = await browser.newContext({ locale: 'es-MX', offline: true, serviceWorkers: 'block' });
    const issues = [];
    const folder = join(out, 'Reapertura sin conexión');
    mkdirSync(folder);
    const second = join(folder, 'Copia de diseño.html');
    const url = pathToFileURL(second).href;
    await ctx.route('**/*', route => {
      if (route.request().url() === url && route.request().isNavigationRequest()) return route.continue();
      issues.push('Solicitud inesperada de ' + route.request().resourceType());
      return route.abort();
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(4500);
    p.on('pageerror', e => issues.push(e.message));
    p.on('console', m => { if (m.type() === 'error') issues.push(m.text()); });
    const delivery = await deliverLienzo11({
      projectId, expectedRevision: revision, prototypeId: bruma.prototypes[0].id, mode: 'originals',
    }, {
      root: () => root, gallery: async () => gallery, readStudio: async () => bruma, prototypeCode,
      isCurrent: req => req.projectId === projectId && req.expectedRevision === bruma.revision,
      chooseDestination: async () => source,
      decode: (bytes, info) => p.evaluate(async ({ uri, width, height }) => {
        const img = new Image();
        img.src = uri;
        await img.decode();
        return img.naturalWidth === width && img.naturalHeight === height;
      }, { uri: 'data:image/webp;base64,' + bytes.toString('base64'), width: info.width, height: info.height }),
    });
    assert.equal(delivery.status, 'saved', JSON.stringify(delivery));
    assert.deepEqual(bruma, original);
    assert.deepEqual(delivery.report.resources.map(r => [r.state, r.uses]), [['included', 2], ['included', 1]]);
    copyFileSync(source, second, constants.COPYFILE_EXCL);
    assert.equal(sha(readFileSync(second)), delivery.file.sha256);
    const expected = [gallery[0].currentSha256, gallery[0].currentSha256, gallery[1].currentSha256].sort();
    const sizes = [[1120, 720], [768, 960], [390, 844]];
    for (const [width, height] of sizes) {
      await p.setViewportSize({ width, height });
      await p.goto(url);
      const sources = await p.locator('img').evaluateAll(imgs => Promise.all(imgs.map(async img => {
        await img.decode();
        return img.currentSrc;
      })));
      assert.deepEqual(sources.map(uri => {
        assert.match(uri, /^data:image\/webp;base64,/);
        return sha(Buffer.from(uri.split(',')[1], 'base64'));
      }).sort(), expected);
      const login = p.locator('[data-proto-screen="acceso"]');
      const trips = p.locator('[data-proto-screen="viajes"]');
      const mail = login.locator('input[type=email]');
      const key = login.locator('input[type=password]');
      await login.waitFor();
      await p.screenshot({ path: join(out, 'acceso-' + width + '.png'), fullPage: true });
      await login.getByRole('button', { name: 'Iniciar sesión' }).click();
      assert.equal(await mail.getAttribute('aria-invalid'), 'true');
      assert(await mail.evaluate(el => el === document.activeElement));
      await mail.fill('prueba@example.invalid');
      await key.fill('ejemplo-local');
      await key.press('Enter');
      await trips.waitFor();
      assert(await trips.evaluate(el => el === document.activeElement));
      assert((await trips.innerText()).includes('Cabaña del lago · Llegada a las 15:00'));
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await p.screenshot({ path: join(out, 'viajes-' + width + '.png'), fullPage: true });
      await trips.getByRole('button', { name: 'Cerrar sesión' }).click();
      await login.waitFor();
      assert.equal(await mail.inputValue(), '');
      assert.equal(await key.inputValue(), '');
    }
    assert.deepEqual(issues, []);
    const result = { delivery, chromium: browser.version(), offline: true, sizes, issues };
    writeFileSync(join(out, 'resultado.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(result));
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
