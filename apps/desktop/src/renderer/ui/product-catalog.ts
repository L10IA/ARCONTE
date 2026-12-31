/** Prácticas de LIENZO 1.0, que las muestra en su propia guía. */
export const practiceTopics = [
  ['Conectar dos pantallas', 'Inserta Panel en otra maqueta. Abre Prototipo, elige el acceso guardado e integra el panel. Revisa ambos destinos y guarda. En Vista previa, prueba Entrar con datos ficticios y Cerrar sesión para volver.'],
  ['Editar con un agente', 'En Prototipo, selecciona un elemento y abre Chat de LIENZO. Si tienes un cliente disponible, revisa lo que se enviará y a quién antes de autorizar. Compara los cambios y descártalos o aplícalos. Comprueba los enlaces al deshacer.'],
  ['Kit de marca', 'En Prototipo, abre Kit de marca. Prueba un color, revisa el contraste y cierra el kit sin guardar si solo estás explorando. Al guardar se actualizan todos los prototipos del proyecto.'],
  ['Componentes', 'En Maqueta, inserta un botón. Abre Capas y modifica su etiqueta en Propiedades. En el prototipo, selecciona el botón y define el destino en Ir a.'],
  ['Imágenes', 'En Maqueta, abre Imagen y elige un archivo local o uno de la galería del proyecto. Puedes revisar sus versiones en Imágenes y galería.'],
  ['Video', 'Abre Video, elige una pista, escribe la etiqueta y la duración y añade un clip. Revisa el resultado con el control de tiempo. Puedes practicar sin exportar.'],
  ['Código', 'Código y vista previa de maqueta muestra el marco original. En Prototipo, Código del prototipo incluye el diseño y la navegación guardados en un HTML autónomo.'],
] as const;

// Built-in products only. The catalog describes presentation, never grants access.
export const products = [
  { id:'lienzo', label:'LIENZO', subtitle:'Estudio creativo', mark:'module-lienzo', guideVersion:1,
    lessons:[
      {title:'Diseñar junto a tus agentes', body:'Pulsa «Trabajar con agentes» y elige quién participa. Pide un cambio y sigue moviendo piezas: todos trabajan en el mismo diseño y verás el nombre de cada agente donde toca. Si coinciden contigo en un dato, se conserva el tuyo.'},
      {title:'Quitar lo que hizo un agente', body:'En la conversación, busca «Hecho en LIENZO» y pulsa «Deshacer». Se retira solo ese trabajo y puedes volver a ponerlo. El botón Deshacer del estudio recorre únicamente tus cambios.'},
      {title:'Conectar dos pantallas', body:'Añade una pantalla. Selecciona un botón y elige su destino en Interacción. Pulsa «Probar» para recorrer la ida y la vuelta.'},
      {title:'Convertir un boceto en pantalla', body:'Abre «Boceto» y dibuja la estructura con formas sencillas. Revisa las capas que propone y aplícalas al documento.'},
      {title:'Guardar versiones', body:'Abre «Proyecto» y agrega el diseño. Cada guardado crea una versión que puedes volver a abrir. Entre un guardado y otro, la copia protegida conserva tus cambios en este equipo.'},
      {title:'Revisar y entregar', body:'En «Más» están el resto de las herramientas. «Revisar» busca fallos de contraste, tamaño y recorrido. «Entregar» prepara imágenes, video, PDF, React o un paquete de revisión.'},
      {title:'Abrir tu trabajo de LIENZO 1.0', body:'Pulsa «LIENZO 1.0», arriba a la derecha. Tus maquetas, prototipos, imágenes y videos siguen ahí. Los diseños de una versión no se convierten a la otra.'},
    ],
    invitation:'Diseña una pantalla de acceso y pruébala en móvil.', outcome:'Ya puedes integrar un panel y probar los enlaces de ida y vuelta.' },
  { id:'forge', label:'FORJA', subtitle:'Capacidades locales', mark:'module-forge', guideVersion:1,
    lessons:[
      {title:'Mejorar una ficha con el agente', body:'Elige tu proyecto y abre tu ficha de trabajo. En Chat de FORJA solicita un ajuste concreto. Revisa el contenido del envío y compara la propuesta con la ficha actual. El ejemplo de práctica queda aparte.'},
      {title:'Distinguir la ficha de la prueba', body:'Copia la ficha para conservarla. «Probar paquete» permite revisar un paquete o crear el ejemplo CSV a JSON. El adaptador local solo funciona con la versión exacta, una firma válida y los permisos del proyecto.'},
      {title:'Revisar una activación', body:'Elige el proyecto de destino. Compara la versión, la licencia y el resultado de la prueba con lo esperado. Autoriza la activación solo si coinciden. Si cambias el origen, vuelve a comprobar los datos.'},
    ],
    invitation:'Prepara una ficha para convertir CSV a JSON en local.', outcome:'Revisa los datos pendientes y copia tu ficha antes de salir. La prueba y la activación son pasos independientes.' },
] as const;

export type Product = typeof products[number]['id'];
export function isProduct(value:string):value is Product {
  return products.some(p => p.id === value);
}
export function productInfo(id:Product) {
  return products.find(p => p.id === id)!;
}

// Recientes gives up space first. Extra entries never displace the original pair.
export function productSlots<T extends {id:string}>(entries:readonly T[]) {
  const fixed = ['lienzo', 'forge'].map(id=>entries.find(entry=>entry.id===id)).filter((entry): entry is T=>!!entry);
  return { fixed, extra:entries.filter(entry=>!fixed.some(item=>item.id===entry.id)) };
}

export const openGuideEvent = 'arconte:open-product-guide';
// Ayuda puede llegar antes de que termine la carga diferida del producto.
let pendingGuide: Product | undefined;
export function requestGuide(product: Product) {
  pendingGuide = product;
  window.dispatchEvent(new Event(openGuideEvent));
}
export function takeGuideRequest(product: Product) {
  if (pendingGuide !== product) return false;
  pendingGuide = undefined;
  return true;
}
export const guideKey = (product:Product) => 'arconte.guide.' + product + '.v' + productInfo(product).guideVersion;
export type GuideRecord = { state:'new'|'paused'|'skipped'|'done'; step:string };
export function readGuide(value:string|null):GuideRecord {
  const fresh = {state:'new',step:''} as const;
  try {
    const row = JSON.parse(value ?? 'null');
    if (!['paused','skipped','done'].includes(row?.state) || typeof row.step !== 'string') return fresh;
    return {state:row.state, step:row.step};
  } catch { return fresh; }
}

export interface GuideStep {
  id:string; title:string; body:string; done:boolean;
  action?:{label:string;run:()=>void};
  manual?:boolean;
}
export function resumeIndex(steps:readonly GuideStep[], step:string):number {
  const target = Math.max(0,steps.findIndex(item=>item.id===step));
  const missing = steps.findIndex((item,index)=>index<target && !item.done && !item.manual);
  return missing < 0 ? target : missing;
}
