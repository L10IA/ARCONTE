import type {FreeDoc,FreeLayer} from './lienzo-11-free.ts';

// Movimiento como datos: fotogramas, curva, disparador y duración. La salida usa CSS, sin código del documento.
export const triggers11=['enter','hover','press','scroll'] as const;
export type Trigger11=typeof triggers11[number];
export type Frame11={at:number;x:number;y:number;scale:number;rotate:number;opacity:number};
export type Ease11={curve:[number,number,number,number]}|{spring:{stiffness:number;damping:number}};
export type Motion11={on:Trigger11;duration:number;delay:number;repeat:number;ease:Ease11;frames:Frame11[]};
export const entrances11=['fade','slide','rise','zoom'] as const;
export type Entrance11={kind:typeof entrances11[number];duration:number};
export type SavedMotion11={name:string;motion:Motion11};

const rest={x:0,y:0,scale:100,rotate:0,opacity:100};
const still=(at:number,change:Partial<Frame11>={}):Frame11=>({at,...rest,...change});
const whole=(n:unknown,lo:number,hi:number)=>typeof n==='number'&&Number.isInteger(n)&&n>=lo&&n<=hi;
const plain=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&
  Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));

export function motionProblem11(m:unknown):string{
  const bad='Hay un movimiento con valores incompatibles.';
  if(!plain(m,['on','duration','delay','repeat','ease','frames'])||!triggers11.some(t=>t===m.on)||
    !whole(m.duration,80,4000)||!whole(m.delay,0,3000)||!whole(m.repeat,1,10))return bad;
  if(plain(m.ease,['curve'])){
    const c=m.ease.curve;
    if(!Array.isArray(c)||c.length!==4||!c.every((n,i)=>typeof n==='number'&&Number.isFinite(n)&&(i%2?n>=-1&&n<=2:n>=0&&n<=1)))return bad;
  }else if(plain(m.ease,['spring'])){
    const s=m.ease.spring;
    if(!plain(s,['stiffness','damping'])||!whole(s.stiffness,20,600)||!whole(s.damping,4,60))return bad;
  }else return bad;
  const list=m.frames;
  if(!Array.isArray(list)||list.length<2||list.length>8)return 'Usa de dos a ocho fotogramas.';
  let previous=-1;
  for(const f of list){
    if(!plain(f,['at','x','y','scale','rotate','opacity'])||!whole(f.at,0,100)||!whole(f.x,-600,600)||!whole(f.y,-600,600)||
      !whole(f.scale,10,300)||!whole(f.rotate,-360,360)||!whole(f.opacity,0,100))return bad;
    if((f.at as number)<=previous)return 'Ordena los fotogramas por su posición en el tiempo.';
    previous=f.at as number;
  }
  if(list[0].at!==0||previous!==100)return 'El movimiento necesita un fotograma al principio y otro al final.';
  // Una pieza en reposo debe verse como se diseñó, también para quien reduce el movimiento.
  if((['x','y','scale','rotate','opacity'] as const).some(k=>list.at(-1)[k]!==rest[k]))return 'El último fotograma debe coincidir con el diseño.';
  if((m.delay as number)+(m.duration as number)*(m.repeat as number)>5000)return 'El movimiento completo debe durar 5 segundos o menos.';
  return '';
}
export function validateLibrary11(value:unknown):asserts value is SavedMotion11[]{
  const names=new Set<string>();
  if(!Array.isArray(value)||!value.length||value.length>30||!value.every(v=>plain(v,['name','motion'])&&typeof v.name==='string'&&
    !!v.name.trim()&&v.name.length<=60&&v.name.isWellFormed()&&!/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(v.name)&&!names.has(v.name)&&!!names.add(v.name)&&!motionProblem11(v.motion)))
    throw Error('La biblioteca de movimientos contiene datos incompatibles.');
}
export const entranceOK11=(v:unknown):v is Entrance11=>plain(v,['kind','duration'])&&entrances11.some(k=>k===v.kind)&&whole(v.duration,80,1200);

const soft:Ease11={curve:[.2,.7,.2,1]};
const make=(frames:Frame11[],change:Partial<Motion11>={}):Motion11=>({on:'enter',duration:420,delay:0,repeat:1,ease:soft,frames,...change});
export const presets11:Record<string,{name:string;motion:Motion11}>={
  fade:{name:'Aparecer',motion:make([still(0,{opacity:0}),still(100)])},
  rise:{name:'Subir',motion:make([still(0,{y:32,opacity:0}),still(100)])},
  drop:{name:'Bajar',motion:make([still(0,{y:-32,opacity:0}),still(100)])},
  left:{name:'Entrar desde la izquierda',motion:make([still(0,{x:-48,opacity:0}),still(100)])},
  right:{name:'Entrar desde la derecha',motion:make([still(0,{x:48,opacity:0}),still(100)])},
  grow:{name:'Crecer',motion:make([still(0,{scale:80,opacity:0}),still(100)])},
  bounce:{name:'Rebotar',motion:make([still(0,{y:-40,opacity:0}),still(100)],{duration:900,ease:{spring:{stiffness:180,damping:10}}})},
  beat:{name:'Latir',motion:make([still(0),still(50,{scale:108}),still(100)],{on:'hover',duration:360})},
  press:{name:'Hundir al pulsar',motion:make([still(0),still(40,{scale:94}),still(100)],{on:'press',duration:200})},
  shake:{name:'Sacudir',motion:make([still(0),still(25,{x:-8}),still(50,{x:8}),still(75,{x:-4}),still(100)],{on:'press',duration:320,ease:{curve:[0,0,1,1]}})},
  turn:{name:'Girar',motion:make([still(0,{rotate:-90,opacity:0}),still(100)])},
};

const bezier=(a:number,b:number,t:number)=>3*a*t*(1-t)**2+3*b*t*t*(1-t)+t**3;
/** Avance de 0 a 1 en un momento normalizado. El muelle puede pasarse del final y volver. */
export function ease11(e:Ease11,t:number):number{
  if(t<=0)return 0;
  if(t>=1)return 1;
  if('curve' in e){
    const [x1,y1,x2,y2]=e.curve;
    let lo=0,hi=1;
    for(let i=0;i<30;i++){const mid=(lo+hi)/2;if(bezier(x1,x2,mid)<t)lo=mid;else hi=mid;}
    return bezier(y1,y2,(lo+hi)/2);
  }
  // Masa 1. El tiempo se normaliza a cuando la oscilación baja del 0,1 %.
  const w=Math.sqrt(e.spring.stiffness),z=Math.min(.999,e.spring.damping/(2*w));
  const time=t*Math.log(1000)/(z*w),d=w*Math.sqrt(1-z*z);
  return 1-Math.exp(-z*w*time)*(Math.cos(d*time)+z*w/d*Math.sin(d*time));
}
export function easeCSS11(e:Ease11):string{
  if('curve' in e)return 'cubic-bezier('+e.curve.map(n=>+n.toFixed(3)).join(',')+')';
  return 'linear('+Array.from({length:41},(_,i)=>+ease11(e,i/40).toFixed(4)).join(',')+')';
}

/** Postura de la capa tras `ms`. La curva se aplica entre cada par de fotogramas, como en CSS. */
export function pose11(m:Motion11,ms:number):Omit<Frame11,'at'>{
  const total=m.duration*m.repeat,time=ms-m.delay;
  const last=m.frames.at(-1)!;
  if(time>=total)return {...last};
  const progress=time<=0?0:time%m.duration/m.duration*100;
  const i=Math.max(0,m.frames.findLastIndex(f=>f.at<=progress)),a=m.frames[i]!,b=m.frames[i+1]??a;
  const k=a===b?0:ease11(m.ease,(progress-a.at)/(b.at-a.at));
  const mix=(key:'x'|'y'|'scale'|'rotate'|'opacity')=>a[key]+(b[key]-a[key])*k;
  return {x:mix('x'),y:mix('y'),scale:mix('scale'),rotate:mix('rotate'),opacity:Math.max(0,Math.min(100,mix('opacity')))};
}
type Unit=(px:number)=>string;
const pose=(f:Omit<Frame11,'at'>,unit:Unit,base:number)=>'translate:'+unit(f.x)+' '+unit(f.y)+';scale:'+f.scale/100+';rotate:'+f.rotate+'deg;opacity:'+ +(f.opacity/100*base).toFixed(4);

/** Reglas CSS del documento. `slow` alarga los tiempos para revisar el detalle. */
export function motionCSS11(doc:FreeDoc,unit:Unit,slow=1):string{
  const rules:string[]=[];
  let n=0;
  for(const page of doc.pages){
    if(page.enter){
      const from={fade:'opacity:0',slide:'opacity:0;translate:12% 0',rise:'opacity:0;translate:0 4%',zoom:'opacity:0;scale:.94'}[page.enter.kind];
      rules.push('@keyframes p'+n+'{from{'+from+'}}','[data-free-page="'+page.id+'"]{animation:p'+n+' '+page.enter.duration*slow+'ms cubic-bezier(.2,.7,.2,1)}');
      n++;
    }
    for(const l of page.layers){
      const m=l.motion;
      if(!m||l.hidden)continue;
      const at='[data-free-layer="'+l.id+'"]',name='m'+n++;
      const base=(l.fx?.opacity??100)/100;
      rules.push('@keyframes '+name+'{'+m.frames.map(f=>f.at+'%{'+pose(f,unit,base)+'}').join('')+'}');
      const time=m.duration*slow+'ms '+easeCSS11(m.ease)+' '+m.delay*slow+'ms '+m.repeat;
      if(m.on==='scroll')rules.push('@supports (animation-timeline:view()){'+at+'{animation:'+name+' auto '+easeCSS11(m.ease)+' both;animation-timeline:view();animation-range:entry 0% cover 45%}}');
      else if(m.on==='enter')rules.push(at+'{animation:'+name+' '+time+' backwards}');
      else if(m.on==='hover')rules.push('@media (hover:hover){'+at+':hover{animation:'+name+' '+time+'}}'+at+':focus-visible{animation:'+name+' '+time+'}');
      else rules.push(at+':active{animation:'+name+' '+time+'}');
    }
  }
  if(rules.length)rules.push('@media (prefers-reduced-motion:reduce){[data-free-layer],[data-free-page]{animation:none!important}}');
  return rules.join('\n');
}

export type Cost11={moving:number;worst:string;together:number;area:number;warnings:string[]};
/** Estimación local: cuántas piezas se mueven a la vez, cuánta superficie ocupan y qué resulta caro de dibujar. */
export function cost11(doc:FreeDoc):Cost11{
  const warnings:string[]=[];
  let moving=0,together=0,area=0,worst='';
  for(const page of doc.pages){
    const active=page.layers.filter((l):l is FreeLayer&{motion:Motion11}=>!l.hidden&&!!l.motion);
    const enter=active.filter(l=>l.motion.on==='enter'||l.motion.on==='scroll');
    const part=enter.reduce((sum,l)=>sum+l.w*l.h,0)/(doc.w*doc.h);
    moving+=active.length;
    if(enter.length>together||enter.length===together&&part>area){together=enter.length;area=part;worst=page.name;}
    if(enter.length>12)warnings.push(page.name+' · '+enter.length+' piezas empiezan a la vez. Reparte los retrasos o reduce su número.');
    if(part>2)warnings.push(page.name+' · La superficie en movimiento equivale a '+part.toFixed(1)+' pantallas.');
    for(const l of active){
      if(l.fx?.blur||l.fx?.blend||l.fx?.shadow&&l.fx.shadow.blur>30)warnings.push(page.name+' · '+l.name+' combina movimiento con un efecto costoso de dibujar.');
      // Más de tres destellos por segundo puede provocar crisis en personas fotosensibles.
      let turns=0;
      const f=l.motion.frames;
      for(let i=1;i<f.length;i++)if(Math.abs(f[i]!.opacity-f[i-1]!.opacity)>=20)turns++;
      if(turns/2*1000/l.motion.duration>3&&turns*l.motion.repeat>2)warnings.push(page.name+' · '+l.name+' parpadea más de tres veces por segundo. Alarga la duración.');
    }
  }
  return {moving,worst,together,area,warnings};
}

/** Intérprete local de frases breves en español o inglés. Solo produce datos validados. */
export function motionFromText11(text:string):Motion11{
  const s=text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  if(!s.trim()||s.length>300)throw Error('Describe un movimiento en una frase breve.');
  const has=(r:RegExp)=>r.test(s);
  const key=has(/\b(sacud|tiembl|shak)/)?'shake':has(/\b(lat[ei]|pulso|beat|pulse)/)?'beat':has(/\b(hund|press(es)? in|sink)/)?'press':
    has(/\b(izquierda|left)\b/)?'left':has(/\b(derecha|right)\b/)?'right':has(/\b(abajo|sub[ea]|rise|below|bottom)\b/)?'rise':
    has(/\b(arriba|baja|cae|above|top|drop|fall)/)?'drop':has(/\b(gir|rota|turn|spin)/)?'turn':has(/\b(crec|agrand|grow|zoom|scale)/)?'grow':
    has(/\b(rebot|bounc|muelle|spring)/)?'bounce':has(/\b(aparec|desvanec|fade|appear)/)?'fade':'';
  if(!key)throw Error('Prueba con aparecer, subir, bajar, girar, crecer, rebotar, latir o sacudir.');
  const m=structuredClone(presets11[key]!.motion);
  if(has(/\b(rebot|bounc|muelle|spring)/)){m.ease={spring:{stiffness:180,damping:10}};m.duration=900;}
  // «Pulse» es una orden en español y un latido en inglés: el puntero se comprueba antes.
  if(has(/\b(pasar|raton|cursor|hover|mouse)\b/))m.on='hover';
  else if(has(/\b(pulsar|al pulse|tocar|clic|press|tap|click)\b/))m.on='press';
  else if(has(/\b(desplaz|scroll)/))m.on='scroll';
  else if(has(/\b(entrar|abrir|aparec|enter|open|appear)/))m.on='enter';
  if(has(/\b(lent|despacio|slow)/))m.duration=Math.min(4000,m.duration*2);
  if(has(/\b(rapid|fast|quick)/))m.duration=Math.max(80,Math.round(m.duration/2));
  const amount=(match:RegExpExecArray|null)=>match?Math.round(Number(match[1]!.replace(',','.'))*(match[2]!.startsWith('m')?1:1000)):undefined;
  const number='(\\d+(?:[.,]\\d+)?)\\s*(ms|milisegundos?|milliseconds?|s|segundos?|seconds?)\\b';
  const delay=amount(new RegExp('(?:retras[oa]|espera|tras|despues de|delay|after|wait)(?: de| of)?\\s+'+number).exec(s));
  const rest=delay===undefined?s:s.replace(new RegExp('(?:retras[oa]|espera|tras|despues de|delay|after|wait)(?: de| of)?\\s+'+number),'');
  const duration=amount(new RegExp(number).exec(rest));
  if(delay!==undefined)m.delay=delay;
  if(duration!==undefined)m.duration=duration;
  const times=/(\d+)\s*(?:veces|times)/.exec(s);
  if(times)m.repeat=Number(times[1]);
  const far=/(\d+)\s*(?:px|pixel)/.exec(s);
  if(far)for(const f of m.frames)for(const axis of ['x','y'] as const)if(f[axis])f[axis]=Math.sign(f[axis])*Number(far[1]);
  const problem=motionProblem11(m);
  if(problem)throw Error(problem);
  return m;
}
