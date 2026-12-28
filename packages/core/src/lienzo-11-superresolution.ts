// Single-image, self-supervised 2x reconstruction. The four output phases
// learn luminance residuals from the input and its own area-reduced copy.
// No model, samples, image data or coefficients leave this call.
type Model=Float64Array[];
type Fit={model?:Model;samples:number;validation:number};
export type Enhanced11={
  width:number;height:number;pixels:Uint8ClampedArray;samples:number;validation:number;active:boolean;
};

function areaHalf(source:Float32Array,w:number,h:number){
  const width=Math.floor(w/2),height=Math.floor(h/2);
  const low=new Float32Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const k=2*(y*w+x);
    low[y*width+x]=(source[k]!+source[k+1]!+source[k+w]!+source[k+w+1]!)*.25;
  }
  return low;
}

// Eight differences cancel any constant color. A nonopaque pixel anywhere
// in the footprint invalidates the patch (NaN) for training and inference.
function patch(src:Float32Array,w:number,k:number,f:Float64Array){
  const c=src[k]!;
  f[0]=src[k-1]!-c;f[1]=src[k+1]!-c;
  f[2]=src[k-w]!-c;f[3]=src[k+w]!-c;
  f[4]=src[k-w-1]!-c;f[5]=src[k-w+1]!-c;
  f[6]=src[k+w-1]!-c;f[7]=src[k+w+1]!-c;
  let energy=0;
  for(let i=0;i<8;i++)energy+=f[i]!*f[i]!;
  return energy>1;
}

function baseline(f:Float64Array,phase:number){
  return (3*(f[phase&1]!+f[2+(phase>>1)]!)+f[4+phase]!)/16;
}
function correction(f:Float64Array,p:number,weights:Float64Array){
  let value=0;
  for(let i=0;i<8;i++)value+=weights[i]!*f[i]!;
  // Bound the correction to 16 luminance units and to the local range
  // of the four bilinear neighbors. This prevents overshoot at hard edges.
  const a=f[p&1]!,b=f[2+(p>>1)]!,c=f[4+p]!,base=baseline(f,p);
  // Dampen transfer between scales. Fine textures may change their statistics.
  return Math.max(-16,Math.min(0,a,b,c)-base,Math.min(16,Math.max(0,a,b,c)-base,value*.7));
}

// Positive ridge makes the 8 × 8 normal matrix nonsingular on flat or
// repetitive patterns. All four regressions use the same factorization.
function solve(rows:Float64Array[],samples:number):Model|undefined{
  const trace=rows.reduce((sum,r,i)=>sum+r[i]!,0);
  const ridge=Math.max(samples*2,trace*.002);
  for(let i=0;i<8;i++)rows[i]![i]=rows[i]![i]!+ridge;
  for(let i=0;i<8;i++){
    const pivot=rows[i]!,divisor=pivot[i]!;
    if(!(divisor>0)||!Number.isFinite(divisor))return;
    for(let k=i;k<12;k++)pivot[k]=pivot[k]!/divisor;
    for(let j=0;j<8;j++){
      if(i===j)continue;
      const row=rows[j]!,factor=row[i]!;
      for(let k=i;k<12;k++)row[k]=row[k]!-factor*pivot[k]!;
    }
  }
  return Array.from({length:4},(_,p)=>Float64Array.from(rows,r=>r[8+p]!));
}
function train(src:Float32Array,width:number,height:number):Fit{
  const fit:Fit={samples:0,validation:0};
  if(width<24||height<24)return fit;
  const low=areaHalf(src,width,height),w=Math.floor(width/2),h=Math.floor(height/2);
  const rows=Array.from({length:8},()=>new Float64Array(12));
  const f=new Float64Array(8),errors=new Float64Array(4);
  let model:Model|undefined;
  const threshold=Math.min(1,32000/(w*h))*4294967296;
  for(const validate of [false,true]){
    let original=0,adjusted=0;
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      // Reserve every fifth band of eight rows. Discard border patches so
      // validation and training do not share source pixels.
      const band=Math.floor(y/8);
      if((band%5===1)!==validate||y%8===0||y%8===7)continue;
      const k=y*w+x;
      if((Math.imul(k,0x9e3779b1)>>>0)>=threshold||!patch(low,w,k,f))continue;
      const high=2*(y*width+x);
      for(let p=0;p<4;p++){
        const error=src[high+(p&1)+(p>>1)*width]!-low[k]!-baseline(f,p);
        errors[p]=error;
        if(model){
          original+=error*error;
          const residual=error-correction(f,p,model[p]!);
          adjusted+=residual*residual;
        }
      }
      if(validate){fit.validation++;continue;}
      for(let i=0;i<8;i++){
        const r=rows[i]!,a=f[i]!;
        for(let j=0;j<8;j++)r[j]=r[j]!+a*f[j]!;
        for(let p=0;p<4;p++)r[8+p]=r[8+p]!+a*errors[p]!;
      }
      fit.samples++;
    }
    if(validate){
      // Held-out results describe the internal reduced scale only.
      if(fit.validation>=24&&original>fit.validation*2&&adjusted<original*.98)fit.model=model;
    }else{
      if(fit.samples<48)return fit;
      model=solve(rows,fit.samples);
      if(!model)return fit;
    }
  }
  return fit;
}

export function enhance2x(width:number,height:number,input:Uint8ClampedArray):Enhanced11{
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
    width>4096||height>4096||width*height>1_000_000||!(input instanceof Uint8ClampedArray)||
    input.length!==4*width*height)throw Error('Usa una imagen RGBA de hasta un megapíxel y 4096 px por lado.');
  const src=new Float32Array(width*height);
  for(let i=0;i<src.length;i++){
    const j=4*i;
    src[i]=input[j+3]===255 ? .2126*input[j]!+.7152*input[j+1]!+.0722*input[j+2]! : NaN;
  }
  const {model,samples,validation}=train(src,width,height);
  const pixels=new Uint8ClampedArray(input.length*4),features=new Float64Array(8);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const k=y*width+x,c=k*4;
    const use=model&&x>0&&x<width-1&&y>0&&y<height-1&&patch(src,width,k,features);
    for(let p=0;p<4;p++){
      const dx=p&1,dy=p>>1;
      const right=c+4*(dx?Number(x+1<width):-Number(x>0));
      const below=c+4*width*(dy?Number(y+1<height):-Number(y>0));
      const corner=right+below-c;
      const pos=4*((2*y+dy)*2*width+2*x+dx);
      // Pixel-centered, premultiplied-alpha interpolation. Transparent
      // neighbors contribute no RGB and never influence the learned model.
      const a=9*input[c+3]!,b=3*input[right+3]!,d=3*input[below+3]!,e=input[corner+3]!;
      const opacity=a+b+d+e;
      pixels[pos+3]=opacity/16;
      if(!pixels[pos+3])continue;
      const delta=use?correction(features,p,model![p]!):0;
      for(let j=0;j<3;j++){
        pixels[pos+j]=(a*input[c+j]!+b*input[right+j]!+d*input[below+j]!+e*input[corner+j]!)/opacity+delta;
      }
    }
  }
  return {pixels,width:width*2,height:height*2,samples,validation,active:!!model};
}
