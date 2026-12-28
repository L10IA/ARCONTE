'use strict'
// B1.1. Only the built-in fixture. There is deliberately no project path or external code input.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {file, source, result, marker} = require('./origin-check.cjs')
const modules = process.env.LIENZO_NODE_MODULES
const {buildSync} = require(path.join(modules,'esbuild'))
const {chromium} = require(path.join(modules,'playwright'))

// Scope limited to this example. Place the site on the descendant host article,
// even when the function component doesn't forward props. No React private fields.
function bundle(input) {
  const harness = `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    const Origin = React.createContext(null)
    function h(type, props, ...children) {
      const site = props?.['data-lienzo-origen']
      if (type === Tarjeta && site) {
        const {['data-lienzo-origen']:_, key, ...rest} = props
        return React.createElement(Origin.Provider, {key, value:site}, React.createElement(type,rest,...children))
      }
      if (type === 'article') {
        return React.createElement(Origin.Consumer, null, value =>
          React.createElement(type,{...props,'data-lienzo-origen':value},...children))
      }
      return React.createElement(type,props,...children)
    }
    createRoot(document.querySelector('main')).render(<Panel filas={['Este','Oeste']}/>)
    document.addEventListener('click',e=>{
      document.querySelector('output').textContent=e.target.closest('article')?.getAttribute('data-lienzo-origen')??''
    })
  `
  return buildSync({
    stdin:{contents:input+'\n'+harness, loader:'tsx', sourcefile:file, resolveDir:__dirname},
    nodePaths:[modules],bundle:true,write:false,platform:'browser',jsx:'transform',jsxFactory:'h',
    define:{'process.env.NODE_ENV':'"production"'},
  }).outputFiles[0].text
}
;(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM})
  try{
    const rows=[]
    for(const input of [source,result.instrumented]){
      const p=await browser.newPage({offline:true})
      const errors=[]
      p.on('request',()=>errors.push('red'))
      p.on('pageerror',e=>errors.push(e.message))
      p.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
      p.setDefaultTimeout(4000)
      await p.setContent('<main></main><output hidden></output>')
      await p.addScriptTag({content:bundle(input)})
      await p.locator('article').nth(3).waitFor()
      const geometry=await p.locator('article').evaluateAll(els=>els.map(el=>{
        const {x,y,width,height}=el.getBoundingClientRect()
        return [el.innerText,getComputedStyle(el).color,x,y,width,height]
      }))
      const choices=[]
      for (const title of ['Norte','Sur','Este','Oeste']) {
        await p.getByText(title,{exact:true}).click()
        const token=await p.locator('output').textContent()
        const item=result.resolve(token,file,source)
        if(input===source)assert.equal(item.status,'desconocido')
        else {
          const i=['Norte','Sur'].indexOf(title)
          assert.equal(token,result.tags[i<0?2:i])
          assert.equal(item.status,i<0?'ambiguo':'localizado')
          if(i>=0)assert.equal(source.slice(...item.literal),JSON.stringify(i?'teal':'navy'))
          assert.equal(result.resolve(token,file,source+' ').status,'obsoleto')
        }
        choices.push({title,status:item.status,literal:item.literal})
      }
      assert.deepEqual(errors,[])
      rows.push({geometry,choices})
      await p.close()
    }
    assert.deepEqual(rows[0].geometry,rows[1].geometry)
    fs.writeFileSync(path.resolve(process.argv[2],'origen.json'),JSON.stringify({browser:browser.version(),marker,rows},null,2))
    console.log('React local. Cuatro clics con y sin marcas, dos localizaciones, dos ambigüedades y geometría idéntica.')
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
