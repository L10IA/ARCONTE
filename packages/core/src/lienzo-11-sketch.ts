import {lienzoLimits,type LienzoDocument,type LienzoNode,type LienzoOperation} from '../../contracts/src/lienzo.ts';

type Stroke={id:string;label:string;xy:[number,number][]};
export type RoughSketch={name:string;intent:string;width:number;height:number;
  frames:{id:string;strokes:Stroke[]}[];arrows:string[]};
const names={heading:'Título',email:'Campo de correo',card:'Tarjeta',button:'Botón',text:'Texto'};
function check(ok:unknown):asserts ok {
  if(!ok)throw Error('Revisa el boceto, sus trazos y las flechas antes de crear el prototipo.');
}
const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const short=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=120&&s.isWellFormed()&&
  !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(s);
const identifier=(s:unknown)=>short(s)&&/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(s);

// The host owns project, source document, revision and actor. Only the sketch supplies
// geometry and allowed destinations. A provider can suggest roles and labels, never operations.
export function sketchPlan(sketch:RoughSketch,response:string,doc:LienzoDocument){
  check(doc.frames.length===1&&!doc.nodes.length&&sketch.frames.length===2&&sketch.arrows.length===2);
  const {width,height}=sketch;
  check([width,height].every(n=>Number.isInteger(n)&&n>=120&&n<=4096));
  check(response.length<=32768);
  const value:unknown=JSON.parse(response);
  check(isRecord(value)&&Object.keys(value).length===1&&Array.isArray(value.screens)&&value.screens.length===2);
  check(new Set(sketch.frames.map(f=>f.id)).size===2);
  const operations:LienzoOperation[]=[];
  const frames:string[]=[];
  const seen=new Set<string>();
  const origin=doc.frames[0]!;
  for(const [index,frame] of sketch.frames.entries()){
    const candidate:unknown=value.screens[index];
    check(identifier(frame.id)&&isRecord(candidate)&&Object.keys(candidate).length===3&&
      candidate.id===frame.id&&short(candidate.name)&&Array.isArray(candidate.elements)&&
      candidate.elements.length===frame.strokes.length&&frame.strokes.length<=30);
    const frameId=index?crypto.randomUUID():origin.id;
    frames.push(frameId);
    const rect={x:origin.x+index*(width+64),y:origin.y,width,height,name:candidate.name,background:'#ffffff'};
    operations.push(index?{type:'add-frame',frame:{...rect,id:frameId}}:{type:'update-frame',frameId,patch:rect});
    let buttons=0;
    for(const [i,stroke] of frame.strokes.entries()){
      const item:unknown=candidate.elements[i];
      check(identifier(stroke.id)&&!seen.has(stroke.id)&&isRecord(item)&&item.stroke===stroke.id&&
        typeof item.kind==='string'&&Object.hasOwn(names,item.kind)&&short(item.text));
      const role=item.kind as keyof typeof names;
      check(Object.keys(item).length===(role==='button'?4:3));
      if(role==='button'){
        check(item.target===sketch.frames[1-index]!.id&&sketch.arrows.includes(stroke.id+' → '+item.target));
        buttons++;
      }
      seen.add(stroke.id);
      check(stroke.xy.length>=2&&stroke.xy.length<=2048&&stroke.xy.every(p=>p.length===2&&p.every(Number.isFinite)&&
        p[0]>=0&&p[0]<=width&&p[1]>=0&&p[1]<=height));
      const xs=stroke.xy.map(p=>p[0]),ys=stroke.xy.map(p=>p[1]);
      const x=Math.min(...xs),y=Math.min(...ys);
      const w=Math.max(...xs)-x,h=Math.min(height-y,Math.max(role==='heading'?44:36,Math.max(...ys)-y));
      check(w>=16&&h>=24);
      const node:LienzoNode={id:stroke.id,frameId,name:names[role]+' '+stroke.id,kind:role==='button'?'button':'text',
        x:rect.x+x,y:rect.y+y,width:w,height:h,text:item.text,style:{fontSize:role==='heading'?26:16}};
      operations.push({type:'add-node',node});
    }
    check(buttons===1);
  }
  check(operations.length<=lienzoLimits.maxOpsPerBatch);
  return {frames,operations,expectedRevision:doc.revision,documentId:doc.id,projectId:doc.projectId};
}
