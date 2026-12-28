'use strict'
// Test only. Read an upright, pristine QR, versions 1–6, ECC M, single byte
// segment. Independent of the encoder. No perspective or error correction.
const assert=require('node:assert/strict')
const blocksM=[[1,16,10],[1,28,16],[1,44,26],[2,32,18],[2,43,24],[4,27,16]]
const masks=[
  (y,x)=>(y+x)%2, y=>y%2, (_,x)=>x%3, (y,x)=>(y+x)%3,
  (y,x)=>((y>>1)+Math.floor(x/3))%2, (y,x)=>x*y%2+x*y%3,
  (y,x)=>(x*y%2+x*y%3)%2, (y,x)=>((x+y)%2+x*y%3)%2
]
function format(mask){
  let remainder=mask<<10
  for(let i=14;i>=10;i--)if(remainder&(1<<i))remainder^=0x537<<(i-10)
  return ((mask<<10)|remainder)^0x5412
}
function multiply(x,y){
  let z=0
  while(y){
    if(y&1)z^=x
    y>>=1
    x=(x<<1)^((x&128)?0x11d:0)
  }
  return z
}
function decodeQR(input){
  assert(Array.isArray(input)&&input.length>=21&&input.length<=49)
  const m=input.map(row=>{
    assert(row.length===input.length&&row.every(v=>v===0||v===1||typeof v==='boolean'))
    return Array.from(row,Number)
  })
  const q=m[0][0]?0:4,n=m.length-2*q
  const [count,size,parity]=blocksM[(n-21)/4]||[]
  assert(count,'Versión QR fuera del ensayo')
  if(q)for(let i=0;i<m.length;i++)for(let j=0;j<m.length;j++)
    if(Math.min(i,j,m.length-1-i,m.length-1-j)<q)assert.equal(m[i][j],0,'Margen QR')
  const used=Array.from({length:n},()=>[])
  const take=(y,x,expected)=>{
    assert(!used[y][x],'Módulo duplicado')
    used[y][x]=true
    const value=m[y+q][x+q]
    if(expected!==undefined)assert.equal(value,+expected,'Patrón fijo QR')
    return value
  }
  for(const [cy,cx] of [[3,3],[3,n-4],[n-4,3]])
    for(let y=Math.max(0,cy-4);y<=Math.min(n-1,cy+4);y++)
      for(let x=Math.max(0,cx-4);x<=Math.min(n-1,cx+4);x++){
        const radius=Math.max(Math.abs(y-cy),Math.abs(x-cx))
        take(y,x,radius===3||radius<=1)
      }
  for(let i=8;i<n-8;i++){take(i,6,i%2===0);take(6,i,i%2===0)}
  if(n>21)for(let y=-2;y<=2;y++)for(let x=-2;x<=2;x++)
    take(n-7+y,n-7+x,Math.max(Math.abs(x),Math.abs(y))!==1)
  take(n-8,8,1)
  let vertical=0,horizontal=0
  for(let i=0;i<15;i++){
    vertical|=take(i<6?i:i<8?i+1:n-15+i,8)<<i
    horizontal|=take(8,i<8?n-1-i:i===8?7:14-i)<<i
  }
  assert.equal(vertical,horizontal,'Dos copias de formato distintas')
  const mask=masks.find((_,id)=>format(id)===vertical)
  assert(mask,'Formato QR o nivel M inválido')
  const bits=[]
  let up=true
  for(let x=n-1;x>=1;x-=2){
    if(x===6)x--
    for(let j=0;j<n;j++){
      const y=up?n-1-j:j
      for(const col of [x,x-1])if(!used[y][col])
        bits.push(take(y,col)^Number(mask(y,col)===0))
    }
    up=!up
  }
  const words=Array.from({length:count},()=>[])
  let cursor=0
  for(let i=0;i<size+parity;i++)for(const block of words){
    let value=0
    for(let j=0;j<8;j++)value=value*2+bits[cursor++]
    block.push(value)
  }
  assert.equal(bits.length-cursor,n===21?0:7)
  assert(bits.slice(cursor).every(v=>v===0))
  for(const block of words){
    let root=1
    for(let i=0;i<parity;i++){
      const syndrome=block.reduce((v,b)=>multiply(v,root)^b,0)
      assert.equal(syndrome,0,'Paridad QR alterada')
      root=multiply(root,2)
    }
  }
  const data=words.flatMap(w=>w.slice(0,size))
  assert.equal(data[0]>>4,4,'Se esperaba un segmento de bytes')
  const length=((data[0]&15)<<4)|(data[1]>>4)
  assert(length>0&&length+2<=data.length)
  let result=''
  for(let i=0;i<length;i++){
    const b=((data[i+1]&15)<<4)|(data[i+2]>>4)
    assert(b>=32&&b<=126,'ASCII imprimible')
    result+=String.fromCharCode(b)
  }
  assert.equal(data[length+1]&15,0,'Fin del segmento')
  for(let i=length+2;i<data.length;i++)assert.equal(data[i],(i-length)%2?17:236,'Relleno')
  return result
}
async function readQR(locator){
  const matrix=await locator.evaluate(async node=>{
    let img=node
    if(node.tagName.toLowerCase()==='svg'){
      img=new Image()
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(node))
    }
    if(img instanceof HTMLImageElement)await img.decode()
    const width=1470,canvas=document.createElement('canvas')
    canvas.width=canvas.height=width
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff';ctx.fillRect(0,0,width,width)
    ctx.imageSmoothingEnabled=false;ctx.drawImage(img,0,0,width,width)
    const pixels=ctx.getImageData(0,0,width,width).data
    const dark=(y,x)=>pixels[(Math.floor(y)*width+Math.floor(x))*4]<128
    let edge=0
    while(edge<width&&!dark(edge,edge))edge++
    const modules=29+4*Math.round((4*width/edge-29)/4)
    if(!(modules>=29&&modules<=49))throw Error('No se detectó un margen de cuatro módulos')
    const pitch=width/modules
    return Array.from({length:modules},(_,y)=>Array.from({length:modules},(_,x)=>dark((y+.5)*pitch,(x+.5)*pitch)))
  })
  return decodeQR(matrix)
}
module.exports={decodeQR,readQR}
