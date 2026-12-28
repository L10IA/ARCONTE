// Codificador QR mínimo para el enlace temporal de LIENZO 1.1: modo byte, corrección M,
// versiones 1 a 6 (hasta 106 bytes). Escrito desde la norma ISO/IEC 18004, sin dependencias.
// Las versiones 7 en adelante necesitan información de versión y quedan fuera a propósito.
type Grid=number[][];
// Por versión: bloques, bytes de datos por bloque y bytes de corrección por bloque.
const layouts=[[1,16,10],[1,28,16],[1,44,26],[2,32,18],[2,43,24],[4,27,16]] as const;
const masks:((y:number,x:number)=>number)[]=[
  (y,x)=>(y+x)%2,y=>y%2,(_y,x)=>x%3,(y,x)=>(y+x)%3,
  (y,x)=>((y>>1)+Math.floor(x/3))%2,(y,x)=>x*y%2+x*y%3,
  (y,x)=>(x*y%2+x*y%3)%2,(y,x)=>((x+y)%2+x*y%3)%2
];
const powers:number[]=[],logs:number[]=[];
for(let i=0,v=1;i<255;i++){powers[i]=v;logs[v]=i;v=v<<1^(v&128?0x11d:0);}
const times=(a:number,b:number)=>a&&b?powers[(logs[a]!+logs[b]!)%255]!:0;

function correction(data:number[],size:number){
  let generator=[1];
  for(let i=0;i<size;i++){
    const next=[...generator,0];
    generator.forEach((v,k)=>{next[k+1]!^=times(v,powers[i]!);});
    generator=next;
  }
  const rest=[...data,...Array<number>(size).fill(0)];
  for(let i=0;i<data.length;i++){
    const lead=rest[i]!;
    if(lead)generator.forEach((v,k)=>{rest[i+k]!^=times(v,lead);});
  }
  return rest.slice(data.length);
}
function codewords(bytes:Uint8Array,[blocks,size,ecc]:readonly [number,number,number]){
  const total=blocks*size;
  let bits='0100'+bytes.length.toString(2).padStart(8,'0');
  for(const b of bytes)bits+=b.toString(2).padStart(8,'0');
  bits+='0'.repeat(Math.min(4,total*8-bits.length));
  bits=bits.padEnd(Math.ceil(bits.length/8)*8,'0');
  const data=bits.match(/.{8}/g)!.map(b=>parseInt(b,2));
  for(let pad=0xec;data.length<total;pad^=0xec^0x11)data.push(pad);
  const parts=Array.from({length:blocks},(_,i)=>data.slice(i*size,(i+1)*size));
  const codes=parts.map(p=>correction(p,ecc));
  const out:number[]=[];
  for(let i=0;i<size;i++)for(const p of parts)out.push(p[i]!);
  for(let i=0;i<ecc;i++)for(const p of codes)out.push(p[i]!);
  return out;
}
function penalty(m:Grid){
  const n=m.length;
  let score=0,dark=0;
  for(const read of [(a:number,b:number)=>m[a]![b]!,(a:number,b:number)=>m[b]![a]!])for(let a=0;a<n;a++){
    let line='';
    for(let b=0;b<n;b++)line+=read(a,b);
    for(const [run] of line.matchAll(/0{5,}|1{5,}/g))score+=run.length-2;
    for(let b=0;b+11<=n;b++)if(line.startsWith('10111010000',b)||line.startsWith('00001011101',b))score+=40;
  }
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=m[y]![x]!;
    dark+=v;
    if(y+1<n&&x+1<n&&v===m[y]![x+1]&&v===m[y+1]![x]&&v===m[y+1]![x+1])score+=3;
  }
  return score+Math.floor(Math.abs(dark*20-n*n*10)/(n*n))*10;
}

/** Matriz del código (1 = módulo oscuro), sin la zona blanca de alrededor. */
export function qrModules(value:string):Grid{
  const bytes=new TextEncoder().encode(value);
  const version=layouts.findIndex(([blocks,size])=>bytes.length+2<=blocks*size)+1;
  if(!bytes.length||!version)throw Error('El enlace no cabe en el código QR.');
  const n=17+4*version;
  const base:(number|undefined)[][]=Array.from({length:n},()=>Array(n).fill(undefined));
  const put=(y:number,x:number,v:number)=>{if(y>=0&&x>=0&&y<n&&x<n)base[y]![x]=v;};
  for(const [cy,cx] of [[3,3],[3,n-4],[n-4,3]] as const)for(let y=-4;y<=4;y++)for(let x=-4;x<=4;x++){
    const ring=Math.max(Math.abs(y),Math.abs(x));
    put(cy+y,cx+x,ring===2||ring===4?0:1);
  }
  if(version>1)for(let y=-2;y<=2;y++)for(let x=-2;x<=2;x++)
    put(n-7+y,n-7+x,Math.max(Math.abs(y),Math.abs(x))===1?0:1);
  for(let i=8;i<n-8;i++){put(6,i,1-i%2);put(i,6,1-i%2);}
  // Reserva de los 15 bits de formato (dos copias) y el módulo oscuro fijo.
  const spots=(i:number):[number,number][]=>[
    i<6?[i,8]:i<8?[i+1,8]:i===8?[8,7]:[8,14-i],
    i<8?[8,n-1-i]:[n-15+i,8]
  ];
  for(let i=0;i<15;i++)for(const [y,x] of spots(i))put(y,x,0);
  put(n-8,8,1);
  const stream=codewords(bytes,layouts[version-1]!);
  const cells:[number,number,number][]=[];
  let bit=0,up=true;
  for(let right=n-1;right>0;right-=2){
    if(right===6)right--;
    for(let step=0;step<n;step++){
      const y=up?n-1-step:step;
      for(const x of [right,right-1]){
        if(base[y]![x]!==undefined)continue;
        cells.push([y,x,(stream[bit>>3]??0)>>(7-bit%8)&1]);
        bit++;
      }
    }
    up=!up;
  }
  let best:Grid|undefined,low=Infinity;
  for(const [id,mask] of masks.entries()){
    const m=base.map(row=>row.map(v=>v??0));
    for(const [y,x,v] of cells)m[y]![x]=v^(mask(y,x)?0:1);
    let rest=id<<10; // Nivel M = 00.
    for(let i=14;i>=10;i--)if(rest&(1<<i))rest^=0x537<<(i-10);
    const format=((id<<10)|rest)^0x5412;
    for(let i=0;i<15;i++)for(const [y,x] of spots(i))m[y]![x]=format>>i&1;
    const score=penalty(m);
    if(score<low){low=score;best=m;}
  }
  return best!;
}

export function qrImage11(value:string){
  const modules=qrModules(value),width=modules.length+8;
  let path='';
  modules.forEach((row,y)=>row.forEach((dark,x)=>{if(dark)path+='M'+(x+4)+' '+(y+4)+'h1v1h-1z';}));
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width*10+'" height="'+width*10+
    '" viewBox="0 0 '+width+' '+width+'" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="'+path+'"/></svg>';
  return 'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64');
}
