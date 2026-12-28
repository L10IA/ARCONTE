// Contenedor WebM mínimo para una pista de vídeo sin audio. Tiempos en milisegundos exactos.
export type Chunk11={data:Uint8Array;time:number;key:boolean};
const text=new TextEncoder();
const join=(list:readonly Uint8Array[])=>{
  const out=new Uint8Array(list.reduce((n,b)=>n+b.length,0));
  let at=0;
  for(const b of list){out.set(b,at);at+=b.length;}
  return out;
};
function bytes(value:number):Uint8Array{
  const out:number[]=[];
  do{out.unshift(value%256);value=Math.floor(value/256);}while(value>0);
  return Uint8Array.from(out);
}
/** Tamaño con ocho bytes: evita recalcular la longitud de la propia cabecera. */
function size(n:number){
  const out=new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0,BigInt(n)|(1n<<56n));
  return out;
}
const element=(id:number,...body:Uint8Array[])=>{const data=join(body);return join([bytes(id),size(data.length),data]);};
const number=(id:number,n:number)=>element(id,bytes(n));
const label=(id:number,s:string)=>element(id,text.encode(s));
const real=(id:number,n:number)=>{const b=new Uint8Array(8);new DataView(b.buffer).setFloat64(0,n);return element(id,b);};

const fixed=(id:number,n:number)=>{const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,BigInt(n));return element(id,b);};

export function webm11(chunks:readonly Chunk11[],w:number,h:number,duration:number,codec:'V_VP8'|'V_VP9'='V_VP8'):Uint8Array{
  if(!chunks.length||!chunks[0]!.key||chunks[0]!.time!==0)throw Error('El vídeo debe empezar con un fotograma completo.');
  let previous=-1;
  for(const c of chunks){
    if(!c.data.length||!Number.isInteger(c.time)||c.time<=previous||c.time>=duration)throw Error('Los fotogramas no siguen el orden del tiempo.');
    previous=c.time;
  }
  const clusters:{time:number;blocks:Uint8Array[]}[]=[];
  for(const c of chunks){
    let last=clusters.at(-1);
    if(!last||c.key||c.time-last.time>30000)clusters.push(last={time:c.time,blocks:[]});
    const head=new Uint8Array(4);
    head[0]=0x81;new DataView(head.buffer).setInt16(1,c.time-last.time);head[3]=c.key?0x80:0;
    last.blocks.push(element(0xa3,head,c.data));
  }
  const info=element(0x1549a966,number(0x2ad7b1,1000000),real(0x4489,duration),label(0x4d80,'LIENZO'),label(0x5741,'LIENZO'));
  const tracks=element(0x1654ae6b,element(0xae,number(0xd7,1),number(0x73c5,1),number(0x83,1),label(0x86,codec),element(0xe0,number(0xb0,w),number(0xba,h))));
  const body=clusters.map(c=>element(0x1f43b675,number(0xe7,c.time),...c.blocks));
  // Índice para avanzar. Sus números ocupan siempre lo mismo, así que su longitud no depende de las posiciones.
  const index=(at:readonly number[])=>element(0x1c53bb6b,...clusters.map((c,i)=>
    element(0xbb,fixed(0xb3,c.time),element(0xb7,number(0xf7,1),fixed(0xf1,at[i]!)))));
  let next=info.length+tracks.length+index(clusters.map(()=>0)).length;
  const places=body.map(b=>{const at=next;next+=b.length;return at;});
  return join([
    element(0x1a45dfa3,number(0x4286,1),number(0x42f7,1),number(0x42f2,4),number(0x42f3,8),label(0x4282,'webm'),number(0x4287,2),number(0x4285,2)),
    element(0x18538067,info,tracks,index(places),...body),
  ]);
}
