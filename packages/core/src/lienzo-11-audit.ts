import {computeWcagContrastRatio as contrast} from '../../contracts/src/visual-studio.ts';
import {layerBinding,type Work11} from './lienzo-11-document.ts';
import {parseFree,wordless11,type FreeDoc,type FreeLayer,type FreePage} from './lienzo-11-free.ts';

// Auditoría local por reglas declaradas. Estima riesgos a partir del diseño, sin datos de personas reales.
export const areas11={
  hierarchy:'Jerarquía',load:'Carga cognitiva',friction:'Fricción',action:'Llamadas a la acción',legibility:'Legibilidad',
  navigation:'Navegación',pressure:'Presión al elegir',reach:'Alcance táctil',access:'Accesibilidad',
} as const;
export type Area11=keyof typeof areas11;
export type Issue11={rule:string;area:Area11;level:1|2|3;page:string;pageId:string;id?:string;name:string;detail:string;advice:string;
  fix?:Partial<Pick<FreeLayer,'color'|'size'|'h'|'y'>>};
const field=(l:FreeLayer)=>l.kind==='email'||l.kind==='input';
const written=(l:FreeLayer)=>!wordless11(l.kind);
const shown=(p:FreePage)=>p.layers.filter(l=>!l.hidden);
const words=(s:string)=>s.trim().split(/\s+/).filter(Boolean).length;
const color=(c:string)=>c!=='transparent';
const inside=(a:FreeLayer,b:FreeLayer)=>a.x>=b.x&&a.y>=b.y&&a.x+a.w<=b.x+b.w&&a.y+a.h<=b.y+b.h;
/** Fondo plano sobre el que se lee la capa. Sobre una imagen no se puede afirmar el contraste. */
export function backing11(page:FreePage,layer:FreeLayer):string|undefined{
  if(color(layer.fill))return layer.fill;
  const below=page.layers.slice(0,page.layers.indexOf(layer)).filter(l=>!l.hidden&&!(l.x>=layer.x+layer.w||l.x+l.w<=layer.x||l.y>=layer.y+layer.h||l.y+l.h<=layer.y));
  for(const l of below.reverse()){
    if(l.kind==='image'||l.kind==='ellipse'||l.kind==='path'||l.fx?.gradient||l.fx?.blend||l.fx?.opacity)return undefined;
    if(!color(l.fill))continue;
    return inside(layer,l)?l.fill:undefined;
  }
  return page.bg;
}
const solid=(l:FreeLayer)=>(l.kind==='image'||color(l.fill)&&l.kind!=='ellipse'&&l.kind!=='path')&&!l.fx?.opacity&&!l.fx?.blend&&!l.fx?.rotate&&!l.fx?.mask;
/** Parte de la primera capa que ocupa la segunda, de 0 a 1. */
const covered=(a:FreeLayer,b:FreeLayer)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y))/(a.w*a.h);
/** Líneas que necesita un texto con letras estrechas. Se queda corto a propósito para no avisar de más. */
export function lines11(text:string,size:number,width:number):number{
  const fits=Math.max(1,Math.floor(width/(size*.43)));
  return text.split('\n').reduce((total,row)=>{
    let count=1,used=0;
    for(const word of row.split(/\s+/).filter(Boolean)){
      const size=[...word].length;
      if(used&&used+1+size>fits){count++;used=0;}
      if(size>fits){count+=Math.ceil(size/fits)-1;used=size%fits||fits;}else used+=size+(used?1:0);
    }
    return total+count;
  },0);
}
const generic=/^(?:ok|aceptar|sí|si|no|más|ver más|clic aquí|haz clic|click here|submit|enviar|continuar|continue|more|yes)$/iu;
const urgency=/(?<!\p{L})(?:solo quedan?|últim[oa]s? (?:plazas?|unidades?|horas?|oportunidad)|ahora o nunca|no te lo pierdas|date prisa|only \d+ left|last chance|hurry)(?!\p{L})/iu;
const shame=/^no,? (?:gracias,? )?(?:prefiero|no quiero|me da igual|quiero (?:pagar|perder))|^no thanks,? i/iu;

export function auditUX11(doc:FreeDoc):Issue11[]{
  const issues:Issue11[]=[],ids=new Set(doc.pages.map(p=>p.id)),phone=doc.w<=480;
  const labels=new Map<string,Set<string>>(),routes=new Map<string,Set<string>>();
  for(const page of doc.pages){
    const add=(rule:string,area:Area11,level:1|2|3,layer:FreeLayer|undefined,detail:string,advice:string,fix?:Issue11['fix'])=>
      issues.push({rule,area,level,page:page.name,pageId:page.id,...(layer?{id:layer.id}:{}),name:layer?.name??page.name,detail,advice,...(fix?{fix}:{})});
    const layers=shown(page),texts=layers.filter(l=>written(l)&&l.text.trim()),headings=layers.filter(l=>l.kind==='heading');
    const buttons=layers.filter(l=>l.kind==='button'),fields=layers.filter(field);
    if(!layers.length)continue;
    if(!headings.length)add('sin-titulo','hierarchy',2,undefined,'La pantalla no tiene un título.','Añade un título que diga qué se puede hacer aquí.');
    const top=Math.max(0,...headings.map(l=>l.size));
    if(headings.filter(l=>l.size===top).length>1)add('titulos-iguales','hierarchy',1,headings[1],'Varios títulos tienen el mismo tamaño.','Deja un título principal y reduce los demás.');
    for(const l of texts.filter(l=>l.kind==='text'&&top&&l.size>=top))add('texto-mayor','hierarchy',1,l,'El texto es igual o mayor que el título.','Reduce el texto para que el título se lea primero.');
    const strong=buttons.filter(l=>color(l.fill)&&contrast(page.bg,l.fill).ratio>=3);
    if(strong.length>1&&new Set(strong.map(l=>l.fill)).size===1)add('acciones-iguales','hierarchy',2,strong[1],strong.length+' botones compiten con el mismo peso.','Destaca la acción principal y aligera las demás.');
    const total=texts.reduce((n,l)=>n+words(l.text),0),controls=buttons.length+fields.length;
    if(controls>7)add('muchos-controles','load',2,undefined,'Hay '+controls+' controles en la misma pantalla.','Divide la tarea o agrupa las opciones secundarias.');
    if(total>(phone?90:160))add('mucho-texto','load',2,undefined,'La pantalla contiene '+total+' palabras.','Resume el contenido o repártelo en pasos.');
    const tints=new Set(layers.map(l=>l.fill).filter(color));
    if(tints.size>6)add('muchos-colores','load',1,undefined,'Hay '+tints.size+' colores de fondo distintos.','Reutiliza la paleta de la marca.');
    const required=fields.filter(l=>l.required).length;
    if(required>4)add('muchos-obligatorios','friction',3,undefined,'Se exigen '+required+' datos para avanzar.','Pide solo lo necesario en este paso.');
    if(buttons.length===1&&!fields.length&&total<8&&page.id!==doc.start&&buttons[0]!.target)
      add('paso-vacio','friction',2,buttons[0],'La pantalla solo lleva a otra.','Comprueba si puedes unirla con el paso siguiente.');
    if(fields.length&&!buttons.some(l=>l.skipValidation))add('sin-escape','friction',1,undefined,'No hay una salida sin completar el formulario.','Añade un botón de regreso que no valide los campos.');
    if(!buttons.some(l=>l.target&&ids.has(l.target)&&l.target!==page.id)&&doc.pages.length>1)
      add('sin-salida','navigation',3,undefined,'La pantalla no tiene salida.','Conecta un botón con otra pantalla.');
    for(const l of buttons){
      const label=l.text.trim();
      if(generic.test(label))add('accion-generica','action',2,l,'«'+label+'» no explica qué ocurrirá.','Usa un verbo y su objeto, por ejemplo «Guardar cambios».');
      else if(words(label)>5)add('accion-larga','action',1,l,'La acción tiene '+words(label)+' palabras.','Resúmela en cinco palabras o menos.');
      if(shame.test(label))add('rechazo-culpa','pressure',3,l,'El rechazo hace sentir culpa a la persona.','Ofrece una salida neutra, como «Ahora no».');
      if(label&&l.target&&ids.has(l.target)){
        const key=label.toLocaleLowerCase('es');
        (labels.get(key)??labels.set(key,new Set()).get(key)!).add(l.target);
        const route=page.id+' '+l.target;
        (routes.get(route)??routes.set(route,new Set()).get(route)!).add(key);
      }
      if(phone&&strong[0]===l&&l.y+l.h/2<doc.h*.28)add('alcance-alto','reach',1,l,'La acción principal queda lejos del pulgar.','Colócala en la mitad inferior si la pantalla se usa con una mano.');
    }
    for(const l of [...buttons,...fields])if(l.h<44||l.w<44){
      const room=l.y+44<=doc.h&&!layers.some(o=>o!==l&&o.x<l.x+l.w&&o.x+o.w>l.x&&o.y>=l.y+l.h&&o.y<l.y+44);
      add('objetivo-pequeno','reach',l.h<24||l.w<24?3:2,l,'La zona táctil mide '+l.w+' × '+l.h+' px.','Amplíala al menos a 44 × 44 px.',l.w>=44&&room?{h:44}:undefined);
    }
    for(const l of texts){
      if(urgency.test(l.text))add('urgencia','pressure',2,l,'El texto mete prisa.','Muéstralo solo si el dato es real y comprobable.');
      if(l.size<14)add('texto-pequeno','legibility',l.size<12?3:2,l,'El texto mide '+l.size+' px.','Usa al menos 14 px.',l.h>=20?{size:14}:undefined);
      const back=backing11(page,l);
      if(back===undefined)add('fondo-variable','legibility',1,l,'El texto está sobre una imagen o una forma.','Comprueba su lectura en toda el área.');
      else if(!contrast(back,l.color)[l.size>=24||l.size>=19&&(l.kind==='heading'||l.kind==='button')?'aaLarge':'aaNormal'])
        add('contraste','access',3,l,'El contraste es de '+String(contrast(back,l.color).ratio).replace('.',',')+' a 1.','Usa un color de texto con más contraste.',
          {color:contrast(back,'#000000').ratio>contrast(back,'#ffffff').ratio?'#000000':'#ffffff'});
      if(l.kind==='text'&&words(l.text)>40)add('parrafo-largo','access',2,l,'El párrafo tiene '+words(l.text)+' palabras seguidas.','Divídelo en ideas cortas.');
    }
    for(const l of texts){
      const rows=field(l)?1:lines11(l.text,l.size,l.w),need=Math.ceil(rows*l.size*1.2);
      if(need>l.h+2)add('texto-cortado','legibility',3,l,'El texto necesita unos '+need+' px de alto y su caja mide '+l.h+'.','Amplía la caja, reduce la letra o acorta el texto.');
    }
    const controlled=(l:FreeLayer)=>l.kind==='button'||field(l);
    layers.forEach((l,i)=>{
      for(const o of layers.slice(i+1)){
        const part=covered(l,o);
        if(part<=0)continue;
        if(controlled(l)&&controlled(o))add('controles-superpuestos','reach',3,l,'Se superpone con «'+o.name+'» y una pulsación puede activar el otro.','Separa los dos controles.');
        else if((controlled(l)||l.kind==='heading'||l.kind==='text')&&l.text.trim()&&part>=.1&&solid(o))
          add('pieza-tapada','legibility',3,l,'«'+o.name+'» tapa el '+Math.round(part*100)+' % de la pieza.','Cambia el orden de las capas o sepáralas.');
        else if(['heading','text'].includes(l.kind)&&['heading','text'].includes(o.kind)&&l.text.trim()&&o.text.trim()&&covered(l,o)>=.15)
          add('textos-superpuestos','legibility',2,l,'Su caja ocupa el mismo sitio que «'+o.name+'».','Separa los textos para que se lean completos.');
      }
    });
    // El teclado y el lector siguen el orden de las capas, no la posición.
    const order=layers.filter(controlled),late=order.find((l,i)=>order.slice(0,i).some(o=>l.y+l.h<=o.y));
    if(late)add('orden-lectura','access',2,late,'Está más arriba que un control anterior, así que el teclado llega después.','Cambia el orden de las capas para que siga la lectura.');
    for(const l of layers)if(l.kind==='image'&&!l.text.trim())add('sin-alternativa','access',2,l,'La imagen no tiene descripción.','Escribe su texto alternativo.');
    const accept=strong[0],decline=buttons.find(l=>l!==accept&&l.skipValidation);
    if(accept&&decline&&(decline.size<accept.size*.75||decline.h<accept.h*.6))
      add('rechazo-escondido','pressure',2,decline,'La salida es mucho menos visible que la acción principal.','Dale un tamaño parecido y un texto legible.');
  }
  const global=(rule:string,detail:string,advice:string)=>issues.push({rule,area:'navigation',level:2,page:'Documento',pageId:doc.start,name:doc.name,detail,advice});
  for(const [label,targets] of labels)if(targets.size>1&&!generic.test(label)&&!/^(?:volver|atrás|back)$/iu.test(label))
    global('mismo-texto','«'+label+'» lleva a '+targets.size+' pantallas distintas.','Diferencia los textos según su destino.');
  for(const [,names] of routes)if(names.size>1)
    global('dos-nombres','Dos botones de la misma pantalla llevan al mismo sitio · '+[...names].join(', ')+'.','Conserva una sola acción o explica la diferencia.');
  return issues.sort((a,b)=>b.level-a.level||a.page.localeCompare(b.page,'es'));
}

/** Propuesta con los arreglos elegidos. Solo cambia color, tamaño de letra o alto de capas libres. */
export function fixUX11(work:Work11,chosen:Issue11[]):{doc:FreeDoc;details:string[]}{
  const changes=new Map<string,NonNullable<Issue11['fix']>>(),details:string[]=[];
  for(const issue of chosen){
    if(!issue.fix||!issue.id)throw Error('Esta observación necesita una decisión tuya en el diseño.');
    const layer=work.doc.pages.find(p=>p.id===issue.pageId)?.layers.find(l=>l.id===issue.id);
    if(!layer||layer.locked||layer.hidden||layerBinding(work.meta,layer.id))throw Error('La capa «'+issue.name+'» está protegida o cambió.');
    changes.set(issue.id,{...changes.get(issue.id),...issue.fix});
    details.push(issue.page+' · '+issue.name+' · '+issue.advice);
  }
  if(!changes.size)throw Error('Elige al menos una observación con arreglo.');
  const doc={...work.doc,pages:work.doc.pages.map(p=>({...p,layers:p.layers.map(l=>changes.has(l.id)?{...l,...changes.get(l.id)}:l)}))};
  parseFree(JSON.stringify(doc));
  return {doc,details};
}

// Perfiles de ensayo. Los límites son supuestos declarados y no describen a personas concretas.
export const profiles11={
  first:{name:'Primera vez',taps:6,words:120,fields:5,target:44,size:14},
  digital:{name:'Poca experiencia digital',taps:4,words:80,fields:3,target:48,size:16},
  vision:{name:'Baja visión',taps:6,words:90,fields:5,target:48,size:18},
  motor:{name:'Uso con una mano o temblor',taps:4,words:120,fields:3,target:56,size:14},
  focus:{name:'Atención dispersa o neurodivergencia',taps:4,words:60,fields:3,target:44,size:16},
  hurry:{name:'Con prisa',taps:3,words:50,fields:2,target:44,size:14},
} as const;
export type Profile11=keyof typeof profiles11;
export type Walk11={route:string[];taps:number;words:number;fields:number;barriers:string[];complete:boolean};
/** Recorre el camino más corto hasta la pantalla elegida y compara lo que exige con el perfil. */
export function walk11(doc:FreeDoc,goal:string,profile:Profile11):Walk11{
  const limits=profiles11[profile],from=new Map<string,{page:string;button:FreeLayer}|undefined>([[doc.start,undefined]]);
  for(const id of from.keys()){
    if(id===goal)break;
    for(const l of shown(doc.pages.find(p=>p.id===id)!))if(l.kind==='button'&&l.target&&!from.has(l.target)&&doc.pages.some(p=>p.id===l.target))
      from.set(l.target,{page:id,button:l});
  }
  if(!from.has(goal))return {route:[],taps:0,words:0,fields:0,barriers:['No hay un camino desde el inicio.'],complete:false};
  const steps:{page:FreePage;button?:FreeLayer}[]=[];
  for(let id=goal,button:FreeLayer|undefined;;){
    steps.unshift({page:doc.pages.find(p=>p.id===id)!,...(button?{button}:{})});
    const previous=from.get(id);
    if(!previous)break;
    id=previous.page;button=previous.button;
  }
  const barriers:string[]=[];
  let taps=0,read=0,fields=0;
  for(const {page,button} of steps){
    const layers=shown(page),count=layers.filter(written).reduce((n,l)=>n+words(l.text),0);
    read+=count;
    if(count>limits.words)barriers.push(page.name+' · '+count+' palabras para leer. El perfil admite '+limits.words+'.');
    const small=layers.filter(l=>written(l)&&l.text.trim()&&l.size<limits.size).length;
    if(small)barriers.push(page.name+' · Textos de menos de '+limits.size+' px · '+small);
    if(!button)continue;
    taps++;
    const asked=button.skipValidation?0:layers.filter(l=>field(l)&&l.required).length;
    fields+=asked;taps+=asked;
    if(asked>limits.fields)barriers.push(page.name+' · Se piden '+asked+' datos. El perfil admite '+limits.fields+'.');
    if(Math.min(button.w,button.h)<limits.target)barriers.push(page.name+' · «'+button.text+'» mide menos de '+limits.target+' px.');
  }
  if(taps>limits.taps)barriers.push('El recorrido necesita '+taps+' acciones. El perfil admite '+limits.taps+'.');
  return {route:steps.map(s=>s.page.name),taps,words:read,fields,barriers,complete:true};
}

export type Focus11={id:string;name:string;share:number;x:number;y:number;w:number;h:number};
/** Estimación por tamaño, contraste, tipo y posición. No procede de medir la mirada de nadie. */
export function attention11(doc:FreeDoc,pageId:string):Focus11[]{
  const page=doc.pages.find(p=>p.id===pageId);
  if(!page)return [];
  const kinds:Partial<Record<FreeLayer['kind'],number>>={heading:1.6,button:1.5,image:1.4,email:.9,input:.9,card:.8,text:.6};
  const rows=shown(page).map(l=>{
    const ink=l.kind==='image'?4:color(l.fill)&&l.fill!==page.bg?contrast(page.bg,l.fill).ratio:contrast(backing11(page,l)??page.bg,l.color).ratio;
    const weight=Math.sqrt(l.w*l.h/(doc.w*doc.h))*(kinds[l.kind]??.35)*Math.log2(1+ink)*(1.25-.5*(l.y+l.h/2)/doc.h);
    return {id:l.id,name:l.name,share:weight,x:l.x,y:l.y,w:l.w,h:l.h};
  });
  const total=rows.reduce((n,r)=>n+r.share,0)||1;
  return rows.map(r=>({...r,share:Math.round(100*r.share/total)})).sort((a,b)=>b.share-a.share);
}

export function report11(doc:FreeDoc,issues:Issue11[]):string{
  const cell=(s:string)=>s.replaceAll('|','\\|').replace(/\s+/g,' ');
  return ['# '+cell(doc.name)+' · Oportunidades de mejora','','Revisión local por reglas. No sustituye una prueba con personas.','',
    '| Prioridad | Área | Pantalla | Pieza | Observación | Propuesta |','|---|---|---|---|---|---|',
    ...issues.map(i=>'| '+['','Baja','Media','Alta'][i.level]+' | '+areas11[i.area]+' | '+cell(i.page)+' | '+cell(i.name)+' | '+cell(i.detail)+' | '+cell(i.advice)+' |'),''].join('\n');
}
