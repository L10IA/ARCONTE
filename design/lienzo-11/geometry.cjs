'use strict'

// G0. Ejemplo estático del DOM inicial de Norte y Sur en instancias.cjs.
// Solo mide la geometría. No importa el editor ni ejecuta proyectos o agentes.
// LIENZO_NODE_MODULES y LIENZO_CHROMIUM son rutas absolutas.
// node design/lienzo-11/geometry.cjs <directorio externo de evidencias>

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const widths = [390, 768, 1440]
const height = 820
const css = `
* {box-sizing:border-box}
body{margin:0;font:16px Arial}
main{max-width:960px;margin:auto;padding:12px;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr))}
article{display:grid;gap:12px;align-content:start;padding:14px;border:1px solid #aaa}
button{min-height:44px}
`
const card = id => `<article id="${id}" class="base"><b>${id}</b><span>Acciones 0</span><button>Sumar</button></article>`
const content = `<!doctype html><html lang="es"><head><style>${css}</style></head><body><div id="root"><main>${card('Norte')}${card('Sur')}</main></div></body></html>`
const change = '#Sur{padding:48px}'

async function measure(page, output, file) {
  const data = await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    function box(node) {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    function inspect(id) {
      const node = document.getElementById(id)
      return {
        box: box(node),
        children: Array.from(node.children, box),
        text: node.innerText,
        padding: getComputedStyle(node).padding,
      }
    }
    return {
      viewport: [innerWidth, innerHeight],
      scale: devicePixelRatio,
      font: getComputedStyle(document.body).font,
      overflow: document.documentElement.scrollWidth > innerWidth,
      Norte: inspect('Norte'),
      Sur: inspect('Sur'),
    }
  })
  const image = await page.screenshot({ animations: 'disabled', scale: 'css' })
  fs.writeFileSync(path.join(output, file), image, { flag: 'wx' })
  return { ...data, file, sha256: digest(image) }
}

function verify({ width, before, after, expected, delta }) {
  const x = width === 1440 ? 252 : 12
  const w = width === 1440 ? 462 : 366
  for (const state of [before, after]) {
    assert.deepEqual(state.viewport, [width, height])
    assert.equal(state.scale, 1)
    assert.equal(state.overflow, false)
    assert.equal(state.Norte.padding, '14px')
  }
  assert.equal(before.Sur.padding, '14px')
  assert.equal(after.Sur.padding, '48px')
  assert.equal(before.Sur.box.height, 134)
  assert.equal(after.Sur.box.height, 202)
  assert.deepEqual(before.Norte.box, { x, y: 12, width: w, height: 134 })
  assert.deepEqual(after.Norte.box, { x, y: 12, width: w, height: expected })
  assert.deepEqual(before.Norte.children, after.Norte.children)
  assert.equal(before.Norte.text, after.Norte.text)
  assert.equal(delta, width === 390 ? 0 : 68)
}

async function main() {
  const { LIENZO_NODE_MODULES: modules, LIENZO_CHROMIUM: executablePath } = process.env
  if (!process.argv[2] || !path.isAbsolute(modules || '') || !path.isAbsolute(executablePath || '')) {
    throw Error('Indica el directorio de salida y las rutas absolutas LIENZO_NODE_MODULES y LIENZO_CHROMIUM.')
  }
  const output = path.resolve(process.argv[2])
  fs.mkdirSync(output, { recursive: true })
  const { chromium } = require(path.join(modules, 'playwright'))
  const browser = await chromium.launch({ executablePath, headless: true })
  const report = {
    schema: 1,
    browser: browser.version(),
    platform: process.platform,
    offline: true,
    fixtureSha256: digest(content),
    change, requests: 0, errors: 0, cases: [],
  }
  try {
    const context = await browser.newContext({
      offline: true, locale: 'es-MX', deviceScaleFactor: 1, serviceWorkers: 'block',
    })
    context.on('request', () => { report.requests++ })
    const page = await context.newPage()
    page.on('pageerror', () => { report.errors++ })
    for (const width of widths) {
      await page.setViewportSize({ width, height })
      await page.setContent(content)
      const before = await measure(page, output, width + '-base.png')
      await page.addStyleTag({ content: change })
      const after = await measure(page, output, width + '-sur.png')
      const expected = width === 390 ? 134 : 202
      const delta = after.Norte.box.height - before.Norte.box.height
      report.cases.push({ width, before, after, expected, delta })
      console.log(width, 'px · Norte', before.Norte.box.height, '→', after.Norte.box.height)
    }
    assert.equal(context.pages().length, 1)
    assert.equal(report.requests, 0)
    assert.equal(report.errors, 0)
    report.cases.forEach(verify)
    report.passed = true
  } finally {
    await browser.close()
    fs.writeFileSync(path.join(output, 'geometry.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
