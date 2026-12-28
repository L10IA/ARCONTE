'use strict'
// Local B2/C2 experiment. Only the built-in fixture is compiled, never the contents of a user project.
const {copy,changed,manual,broken,revision,refresh,index}=require('./code-copy.cjs')
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')
const {createHash}=require('node:crypto')
const {chromium}=require(path.join(process.env.LIENZO_NODE_MODULES,'playwright'))
const {buildSync}=require(path.join(process.env.LIENZO_NODE_MODULES,'esbuild'))
const out=path.resolve(process.argv[2])
const sizes=[390,768,1440]
const colorOnly=Object.freeze({...changed,css:copy.css})
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
function sample(input){
  assert([copy,changed,manual,colorOnly].includes(input))
  const render=`
    import React from 'react'
    import {createRoot} from 'react-dom/client'
    const page=createRoot(document.querySelector('main'))
    page.render(<Panel filas={['Este','Oeste']}/>)
  `
  return buildSync({
    stdin:{contents:input.tsx+'\n'+render,loader:'tsx',sourcefile:'sample.tsx',resolveDir:__dirname},
    bundle:true,write:false,nodePaths:[process.env.LIENZO_NODE_MODULES],platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"production"'},
  }).outputFiles[0].text
}
async function mount(page,input){
  const js=sample(input)
  await page.goto('about:blank')
  await page.setContent('<main></main>')
  await page.addStyleTag({content:'body{margin:0;font:16px Arial} section{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr))}'+input.css})
  await page.addScriptTag({content:js})
  await page.locator('article').nth(3).waitFor()
}
async function measure(page){
  const results=[]
  for(const width of sizes){
    await page.setViewportSize({width,height:700})
    const cards=await page.locator('article').evaluateAll(els=>els.map(el=>{
      const style=getComputedStyle(el)
      const {x,y,width,height}=el.getBoundingClientRect()
      return {title:el.innerText,ink:style.color,padding:getComputedStyle(el.parentElement).paddingTop,x,y,width,height}
    }))
    results.push({width,cards})
  }
  return results
}
function compare(original,proposal,before,after){
  const effects=[]
  for(const [i,frame] of before.entries()){
    for(const [j,previous] of frame.cards.entries()){
      const next=after[i].cards[j]
      assert.equal(previous.title,next.title)
      if(previous.title!=='Sur'&&hash(previous)!==hash(next))effects.push([frame.width,previous.title])
    }
  }
  return {before:revision(original),after:revision(proposal),effects,digest:hash([revision(original),revision(proposal),before,after])}
}
function permitted(review,current,proposal,approval){
  return !review.effects.length&&review.before===revision(current)&&review.after===revision(proposal)&&review.digest===approval
}
;(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM})
  try{
    const page=await browser.newPage({offline:true})
    const errors=[]
    page.setDefaultTimeout(4000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('red')})
    const snapshots=[]
    for(const state of [copy,changed,manual]){
      await mount(page,state)
      snapshots.push(await measure(page))
    }
    const [before,after,reverse]=snapshots
    assert.equal(before[0].cards[1].ink,'rgb(0, 128, 128)')
    assert.equal(after[0].cards[1].ink,'rgb(32, 75, 140)')
    assert.equal(reverse[0].cards[1].ink,'rgb(75, 0, 130)')
    assert.deepEqual(snapshots.map(s=>s[0].cards[1].padding),['8px','14px','7px'])
    const layout=compare(copy,changed,before,after)
    assert(layout.effects.some(([w,name])=>w===390&&name==='Este'))
    assert(!permitted(layout,copy,changed,layout.digest))
    const fallback=refresh({valid:index(manual)},broken)
    assert(fallback.stale&&fallback.draft===broken)
    assert.deepEqual(await measure(page),reverse)
    // Narrow the proposed change to the foreground alone and recompute all three views.
    await mount(page,colorOnly)
    const color=await measure(page)
    const single=compare(copy,colorOnly,before,color)
    assert(permitted(single,copy,colorOnly,single.digest))
    assert(!permitted(single,manual,colorOnly,single.digest))
    assert(!permitted(single,copy,changed,single.digest))
    assert(!permitted(single,copy,colorOnly,layout.digest))
    assert.deepEqual(errors,[])
    fs.writeFileSync(path.join(out,'code-preview.json'),JSON.stringify({browser:browser.version(),snapshots,layout,single,color,errors},null,2),{flag:'wx'})
    console.log('B2/C2. Cambio de espaciado rechazado por alcance. Solo color permitido en la prueba. Edición ajena invalida el permiso.')
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
