// El chat local entiende también instrucciones en inglés. Cada frase reconocida se convierte en su
// equivalente en español y pasa por el mismo intérprete, con los mismos límites y comprobaciones.
const colors:Record<string,string>={
  white:'#ffffff',black:'#000000',blue:'#2457b2','navy blue':'#142d52',navy:'#142d52',green:'#235245',red:'#b42318',
  yellow:'#fac44a',orange:'#e2874d',purple:'#7948a5',violet:'#7844bc',gray:'#667085',grey:'#667085',pink:'#d96096',
  'dark green':'#123a32',turquoise:'#067b83',beige:'#f6edde',cream:'#fbf7ed',
};
const dims:Record<string,string>={size:'tamano',radius:'radio',width:'ancho',height:'alto',x:'x',y:'y'};
const sides:Record<string,string>={left:'izquierda',right:'derecha',up:'arriba',down:'abajo',center:'centro',centre:'centro',middle:'centro'};
const color=(value:string)=>{
  const name=value.trim().toLowerCase().replace(/\s+/g,' ');
  return /^#[a-f0-9]{6}$/.test(name)?name:Object.hasOwn(colors,name)?colors[name]:undefined;
};
const sep='\\s*(?:[:=]\\s*|\\s+(?:(?:to|of|by)\\s+)?)';
const ink=new RegExp('^(?:(?:text|font|label)\\s+)?colou?r'+sep+'(.+)$','i');
const fill=new RegExp('^(?:background(?:\\s+colou?r)?|fill(?:\\s+colou?r)?)'+sep+'(.+)$','i');
const dim=new RegExp('^(?:(?:text|font|corner)\\s+)?(size|radius|width|height|x|y)'+sep+'(\\d{1,4})\\s*(?:px|pixels?)?$','i');
const text=new RegExp('^(?:text|label|title|heading)'+sep+'(.+)$','is');
const link=new RegExp('^(?:link|connect|go|destination)\\s*(?:[:=]\\s*|\\s+(?:(?:to|with)\\s+)?)(?:the\\s+)?(?:screen\\s+)?(.+?)(?:\\s+screen)?$','iu');
const verbs=/^(?:set|change|make|put|use|adjust)\s+/i;

/** Una «and» solo separa instrucciones si lo que sigue es otra instrucción. Así se conservan los textos. */
export const joinsEnglish=(rest:string)=>
  /^(?:set|change|make|put|use|adjust|move|shift|align|center|centre|link|connect|the|(?:text|font|label) colou?r|text|label|title|background|fill|colou?r|size|radius|width|height|[xy] \d+)\b/i.test(rest);

export function fromEnglish(chunk:string):string|undefined{
  const phrase=chunk.replace(/[.]$/,'').trim().replace(verbs,'').replace(/^(?:the|it)\s+/i,'');
  let m:RegExpExecArray|null;
  if((m=ink.exec(phrase))){const value=color(m[1]!);return value&&'color '+value;}
  if((m=fill.exec(phrase))){
    const value=/^(?:transparent|none)$/i.test(m[1]!.trim())?'transparente':color(m[1]!);
    return value&&'fondo '+value;
  }
  if((m=dim.exec(phrase)))return dims[m[1]!.toLowerCase()]+' '+m[2];
  if((m=/^(?:move|shift)(?:\s+it)?\s+(?:by\s+)?(\d{1,4})\s*(?:px|pixels?)?\s*(?:to\s+the\s+)?(left|right|up|down)$/i.exec(phrase)))
    return 'mueve '+m[1]+' px '+sides[m[2]!.toLowerCase()];
  if((m=/^(?:move|shift)(?:\s+it)?\s+(?:to\s+the\s+)?(left|right|up|down)\s+(?:by\s+)?(\d{1,4})\s*(?:px|pixels?)?$/i.exec(phrase)))
    return 'mueve '+m[2]+' px '+sides[m[1]!.toLowerCase()];
  if((m=/^align(?:\s+(?:the\s+)?text)?\s+(?:to\s+the\s+)?(left|right|center|centre|middle)$/i.exec(phrase)))
    return 'alinea '+sides[m[1]!.toLowerCase()];
  if(/^cent(?:er|re)\s+(?:the\s+)?text$/i.test(phrase))return 'centra el texto';
  if((m=/^cent(?:er|re)(?:\s+it)?\s+(horizontally|vertically)$/i.exec(phrase)))
    return m[1]!.toLowerCase()==='horizontally'?'centra horizontalmente':'centra verticalmente';
  if((m=text.exec(phrase))){
    const raw=m[1]!.trim(),value=color(raw);
    return value?'color '+value:'texto: '+raw;
  }
  if((m=link.exec(phrase)))return 'enlaza: '+m[1]!.trim();
  return undefined;
}
