// Only the synthetic project is written, in a fresh output folder. The 1.0 reader gets no save capability.
const path = require('node:path')
const fs = require('node:fs')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const {bruma} = require('../../apps/desktop/src/main/lienzo-11/bruma.ts')
const {LienzoPrototypeStore} = require('../../packages/core/src/lienzo-prototype-store.ts')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

module.exports = function loadExample(out) {
  fs.mkdirSync(out,{recursive:true})
  const root = fs.mkdtempSync(path.join(out,'referencia-'))
  const folder = path.join(root,'lienzo','prototypes-v1')
  fs.mkdirSync(folder,{recursive:true})
  const {brand,prototypes,projectId,revision} = bruma
  const content = {brand,prototypes}
  const other = label => {
    const state = structuredClone(content)
    state.prototypes[0].screens[1].elements[1].text = label
    return state
  }
  const history = {
    schemaVersion:1, projectId, revision, cursor:1,
    versions:[other('Texto anterior'),content,other('Cambio deshecho')],
  }
  const source = path.join(folder,sha(projectId)+'.json')
  fs.writeFileSync(source,JSON.stringify(history),{flag:'wx'})
  const hash = sha(fs.readFileSync(source))
  const studio = new LienzoPrototypeStore(root).get(projectId)
  assert.deepEqual(studio,{...bruma,canUndo:true,canRedo:true})
  assert.equal(sha(fs.readFileSync(source)),hash)
  assert.deepEqual(fs.readdirSync(folder),[path.basename(source)])
  console.log('Historial 1.0 | cursor 1 de 0..2 | SHA-256 intacto',hash)
  return studio
}
