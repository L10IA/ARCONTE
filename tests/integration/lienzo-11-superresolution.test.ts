import test from 'node:test';
import assert from 'node:assert/strict';
import {enhance2x} from '../../packages/core/src/lienzo-11-superresolution.ts';

function gray(w:number,h:number,value:(x:number,y:number)=>number){
  const pixels=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const k=4*(y*w+x);
    pixels[k]=pixels[k+1]=pixels[k+2]=value(x,y);
    pixels[k+3]=255;
  }
  return pixels;
}

// Compare both reconstructions against a known synthetic original that
// the model never receives. This is distinct from its internal training split.
function compare(fn:(x:number,y:number)=>number){
  const n=128;
  const high=gray(2*n,2*n,fn);
  const at=(x:number,y:number)=>high[4*(2*n*y+x)]!;
  const low=gray(n,n,(x,y)=>(at(x*2,y*2)+at(x*2+1,y*2)+at(x*2,y*2+1)+at(x*2+1,y*2+1))/4);
  const clamp=(v:number)=>Math.min(Math.max(v,0),n-1);
  const sample=(x:number,y:number)=>low[4*(clamp(y)*n+clamp(x))]!;
  const bilinear=gray(n*2,n*2,(x,y)=>{
    const u=x*.5-.25,v=y*.5-.25,a=Math.floor(u),b=Math.floor(v),dx=u-a,dy=v-b;
    return (sample(a,b)*(1-dx)+sample(a+1,b)*dx)*(1-dy)+
      (sample(a,b+1)*(1-dx)+sample(a+1,b+1)*dx)*dy;
  });
  const output=enhance2x(n,n,low);
  const error=(arr:Uint8ClampedArray)=>Math.sqrt(arr.reduce((sum,v,i)=>sum+(i%4===0?(v-high[i]!)**2:0),0)/(4*n*n));
  return {output,low,bilinear,reference:error(bilinear),actual:error(output.pixels)};
}

test('Imagen 2× · contenido sintético conocido, regresión local validada y determinismo',()=>{
  for(const f of [
    (x:number,y:number)=>128+60*Math.cos(x/7)+60*Math.cos(y/5),
    (x:number,y:number)=>x+y>=244?200:12,
    (x:number,y:number)=>(Math.floor(x/16)+Math.floor(y/16))%2?192:63,
    (x:number,y:number)=>128+70*Math.sin((x*.71+y)/3)
  ]){
    const {low,output,bilinear,reference,actual}=compare(f);
    assert(output.active);
    assert(output.samples>=48&&output.validation>=24);
    assert(actual<reference*.9,'Error de reconstrucción '+actual+' frente a '+reference);
    assert.deepEqual(enhance2x(128,128,low),output);
    assert(output.pixels.every((v,i)=>Math.abs(v-bilinear[i]!)<=16));
  }
});
test('Imagen 2× · si no mejora la validación mantiene la interpolación y no adivina detalles',()=>{
  for(const f of [(x:number)=>x,()=>127,(x:number)=>x%2?255:0]){
    const {output,bilinear}=compare(f);
    assert.equal(output.active,false);
    assert.deepEqual(output.pixels,bilinear);
  }
});
test('Imagen 2× · interpola alfa sin contaminar el color con píxeles invisibles ni modificar la entrada',()=>{
  const input=new Uint8ClampedArray([255,0,0,0,0,0,255,255]);
  const before=input.slice();
  const result=enhance2x(2,1,input);
  assert.equal(result.active,false);
  assert.equal(result.width,4);assert.equal(result.height,2);
  const row=[0,0,0,0,0,0,255,64,0,0,255,191,0,0,255,255];
  assert.deepEqual([...result.pixels],[...row,...row]);
  assert.deepEqual(before,input);
  const odd=enhance2x(27,31,gray(27,31,()=>137));
  assert.equal(odd.pixels.length,54*62*4);
  assert(odd.pixels.every((v,i)=>v===(i%4===3?255:137)));
});
test('Imagen 2× · rechaza medidas inválidas, formatos incompatibles y más de un megapíxel',()=>{
  const input=new Uint8ClampedArray(4);
  for(const n of [0,-1,NaN,Infinity,1.5]){
    assert.throws(()=>enhance2x(n,1,input));
    assert.throws(()=>enhance2x(1,n,input));
  }
  assert.throws(()=>enhance2x(1,1,new Uint8Array(4) as unknown as Uint8ClampedArray));
  assert.throws(()=>enhance2x(2,2,input));
  assert.throws(()=>enhance2x(4097,1,new Uint8ClampedArray(4097*4)));
  assert.throws(()=>enhance2x(1001,1000,new Uint8ClampedArray(1001*1000*4)));
  const large=enhance2x(1000,1000,new Uint8ClampedArray(4_000_000));
  assert.equal(large.pixels.length,16_000_000);
});
