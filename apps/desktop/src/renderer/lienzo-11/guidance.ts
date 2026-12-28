export const functions11 = ['open','select','direct','style','lock','review','undo','test','size','export','assets','theme','practice','help','groups','arrange','duplicate','impact','multi','rotate','reference','checkpoint','package','reopen','subset','restore','brand','palette','fonts','override','map','route','detail','audit','react','variables','trace','assignment','budget','verification','importDesign','aliases','resources','conflicts','flow','condition','binding','states','compareStates','simulation','alternatives','iterate','tryOption','direction','sample','preferences','precision','lasso','measure','batch'] as const;
export type Function11 = typeof functions11[number];
export interface Guidance {
  title: string;
  hint: string;
  instructions: readonly [string,string,string];
  question: string;
  options: readonly [string,string];
  correct: 0|1;
  explanation: string;
  exercise: string;
}

// Every command family must provide all three parts before it can be exposed.
export const guidance: Record<Function11,Guidance> = {
  open:{
    title:'Trabajar en una copia', hint:'El original queda intacto. Para seguir editando más tarde, guarda el ZIP desde Archivo.',
    instructions:['Busca el nombre arriba y la versión del original al pie del editor.','Selecciona una pantalla para ver sus capas.','Elige Archivo y guarda el ZIP para editar después o exporta el HTML para presentar.'],
    question:'Después de aplicar un cambio en esta sesión, ¿dónde está la nueva versión?',
    options:['En el proyecto de origen','En la copia de trabajo'], correct:1,
    explanation:'El editor conserva el original y trabaja sobre otra versión en memoria.',
    exercise:'Cambia un botón y explica qué ocurrirá si cierras sin guardar.'
  },
  select:{
    title:'Encontrar una pieza', hint:'Elige una capa en la lista o pulsa la pieza en el diseño.',
    instructions:['Elige Acceso o Mis viajes.','Selecciona una capa con el ratón o con Tab y Enter.','Comprueba el nombre de la pantalla y el identificador en Origen.'],
    question:'Hay un título en cada pantalla. ¿Qué identifica el que estás editando?',
    options:['La pantalla y la capa seleccionadas','El texto visible por sí solo'], correct:0,
    explanation:'Dos títulos pueden compartir texto e identificador de capa en pantallas diferentes.',
    exercise:'Localiza los dos títulos y explica cómo distinguirías sus orígenes.'
  },
  direct:{
    title:'Editar en el lienzo',hint:'Haz doble clic sobre un texto o pulsa F2. Enter abre la revisión y Esc cancela.',
    instructions:['Selecciona Iniciar sesión.','Pulsa F2, escribe una etiqueta breve y pulsa Enter para revisar o Esc para cancelar.','Si escribes en Contenido, Enter añade una línea. Pulsa Revisar cambio cuando termines.'],
    question:'Estás escribiendo y quieres salir sin proponer el cambio. ¿Qué pulsas?',
    options:['Enter','Esc'],correct:1, explanation:'Esc descarta la edición directa. Enter prepara la comparación.',
    exercise:'Cambia la etiqueta del botón de vuelta y cancela antes de aplicarla.'
  },
  style:{
    title:'Ajustar la apariencia',hint:'Cambia el tamaño o el color y revisa el efecto sobre las demás capas.',
    instructions:['Elige un título o un botón.','Ajusta el tamaño o el color disponible en Apariencia.','Pulsa Revisar cambio. Si desplaza a otra pieza, reduce el tamaño o acorta el texto.'],
    question:'¿Qué haces si al aumentar el tamaño también se mueve una capa vecina?',
    options:['Ajusto la propuesta hasta aislarla','Cambio de pantalla para aprobarla'],correct:0,
    explanation:'La aprobación se detiene si el cambio modifica la geometría de otra pieza.',
    exercise:'Prueba un título muy largo, interpreta el aviso y prepara una opción más corta.'
  },
  lock:{
    title:'Proteger una capa',hint:'El candado impide modificar la capa en esta sesión, incluso durante la revisión.',
    instructions:['Selecciona la capa que quieres conservar.','Activa Bloquear capa y comprueba que ya no permite editar.','Vuelve a desbloquear para preparar una nueva propuesta.'],
    question:'Bloqueas una capa con una propuesta abierta. ¿Puedes aplicar la propuesta anterior al desbloquear?',
    options:['Sí, el texto no ha cambiado','Debo revisarla de nuevo'],correct:1,
    explanation:'Cambiar la protección invalida la aprobación previa.',
    exercise:'Prepara una edición, bloquea la capa, vuelve a abrirla y explica qué revisión queda vigente.'
  },
  review:{
    title:'Revisar antes de aplicar',hint:'Compara el antes y el después. Solo Aplicar en copia confirma el cambio.',
    instructions:['Modifica una propiedad y elige Revisar cambio.','Comprueba la pantalla y la pieza. Alterna entre Ver original y Ver propuesta para comparar los valores.','Aplica en la copia o descarta. Si algo cambió, prepara otra revisión.'],
    question:'¿Qué ocurre al pulsar Revisar cambio?',
    options:['Se compara sin aplicar','Se actualiza el archivo original'],correct:0,
    explanation:'La comparación está ligada a la selección, la versión y el permiso exactos.',
    exercise:'Rechaza un cambio y comprueba que el texto de la copia se conserva.'
  },
  undo:{
    title:'Recuperar un cambio',hint:'Deshacer y Rehacer recorren cambios de la copia, sin modificar el archivo de origen.',
    instructions:['Aplica una edición a la copia.','Pulsa Deshacer o Ctrl Z fuera de un campo.','Para recuperarla pulsa Rehacer o Ctrl Y antes de hacer otro cambio.'],
    question:'¿Qué ocurre si aplicas otra edición después de deshacer?',
    options:['Rehacer conserva las dos alternativas','Se sustituye la rama de cambios deshechos'],correct:1,
    explanation:'El historial local continúa a partir del punto en que aplicaste la última modificación.',
    exercise:'Deshaz un cambio y comprueba si aún puedes rehacerlo después de aplicar otro.'
  },
  test:{
    title:'Probar la navegación',hint:'En Probar, usa solo datos ficticios. El formulario comprueba los campos sin enviar información.',
    instructions:['Pulsa Probar y deja vacíos los dos campos. Activa el botón para ver los avisos.','Usa ana@example.com y bosque26. Comprueba la ida a Mis viajes y la vuelta con Cerrar sesión.','Pulsa Volver a editar o Esc para recuperar la selección.'],
    question:'¿Llegar a Mis viajes demuestra que una cuenta real inició sesión?',
    options:['No, solo se prueba el recorrido local','Sí, se validó en un servidor'],correct:0,
    explanation:'El ejemplo valida el formato de los campos y su navegación en el dispositivo.',
    exercise:'Reproduce el error, corrígelo y vuelve a la capa con la que empezaste.'
  },
  size:{
    title:'Comparar tamaños',hint:'Escritorio, tableta y móvil cambian el ancho simulado del mismo prototipo.',
    instructions:['Selecciona uno de los tres tamaños.','Comprueba los saltos de línea, los avisos y el botón de acceso.','Vuelve a escritorio y revisa cualquier diferencia antes de entregar.'],
    question:'¿Qué acredita una prueba en el marco móvil?',
    options:['Que funciona en cualquier teléfono','Cómo se adapta al ancho simulado'],correct:1,
    explanation:'Cada marco prueba un ancho de navegador. La comprobación física es independiente.',
    exercise:'Busca un texto que cambie de línea al reducir el ancho sin cambiar de pantalla.'
  },
  export:{
    title:'Entregar un HTML',hint:'Exporta la última revisión aplicada. El archivo puede abrirse sin conexión.',
    instructions:['Aplica o descarta tus cambios pendientes.','Elige Exportar y revisa los recursos y la pantalla inicial.','Descarga el HTML y ábrelo desde otra carpeta. Comprueba el acceso y el regreso.'],
    question:'¿Qué archivo compartes para que otra persona pruebe el diseño?',
    options:['El HTML descargado','La dirección temporal de la pestaña'],correct:0,
    explanation:'El HTML lleva el recorrido. El enlace de la pestaña solo existe durante la sesión.',
    exercise:'Abre la entrega desde otra carpeta y explica qué versión se guardó.'
  },
  assets:{
    title:'Resolver recursos ausentes',hint:'Revisa las imágenes y la marca antes de descargar. Una vista ligera puede omitir recursos.',
    instructions:['Abre Exportar y revisa el estado de cada recurso.','Comprueba si falta el original o cambió su huella.','Pulsa Buscar imagen original y selecciona el archivo correcto. También puedes elegir Descargar sin imágenes.'],
    question:'Hay un archivo nuevo con el nombre de la imagen original. ¿Es suficiente?',
    options:['Sí, basta el nombre','También debe coincidir su contenido'],correct:1,
    explanation:'La huella comprueba que el archivo corresponde a la versión esperada.',
    exercise:'Explica qué perderías al entregar la copia ligera si falta el logotipo.'
  },
  theme:{
    title:'Cambiar el tema del editor',hint:'Alterna entre el tema claro y el oscuro. Los colores de tu diseño se mantienen.',
    instructions:['Localiza Cambiar tema junto al botón de ayuda.','Pulsa una vez y observa los paneles.','Compara los colores del diseño y vuelve a pulsar para recuperar el tema anterior.'],
    question:'¿Qué colores tendrá el botón exportado si cambias al tema claro?',
    options:['Los del tema claro del editor','Los de tu diseño'],correct:1,
    explanation:'El tema solo cambia los paneles de trabajo.',
    exercise:'Cambia el tema y localiza la propiedad que modifica el fondo de una pieza.'
  },
  practice:{
    title:'Hacer el primer recorrido',hint:'Practica con Bruma. Puedes pausar la guía y seguir trabajando en esta copia.',
    instructions:['En Acceso cambia el botón Iniciar sesión y aplica el cambio en la copia.','Prueba ese botón con ana@example.com y bosque26. Vuelve al editor.','Descarga el HTML y ábrelo por separado. Si vuelves a cambiar el botón, pruébalo otra vez.'],
    question:'Tras probar el botón cambias su texto otra vez. ¿Qué falta antes de terminar la práctica?',
    options:['Probar la última versión y pedir su HTML','Basta con la prueba anterior'],correct:0,
    explanation:'El recorrido registra la etiqueta que has probado durante esta sesión. Recargar abre una copia nueva.',
    exercise:'Sin ayuda, cambia el botón, comprueba el recorrido y abre el archivo que descargaste.'
  },
  groups:{
    title:'Agrupar y desagrupar',hint:'Organiza dos capas consecutivas sin cambiar sus textos.',
    instructions:['Selecciona Hola de nuevo. En móvil vuelve a abrir Mostrar capas.','Elige Agrupar con la siguiente y revisa las integrantes.','Aplica. Para separar el grupo, elige una de sus capas y pulsa Desagrupar.'],
    question:'¿Qué ocurre al desagrupar?',options:['Las capas vuelven a quedar sueltas','Se elimina la segunda capa'],correct:0,
    explanation:'Se conserva el orden y el contenido. Solo cambia la relación entre las capas.',
    exercise:'Agrupa dos textos de Mis viajes y vuelve a separarlos sin perder la hora de llegada.'
  },
  arrange:{
    title:'Mover capas',hint:'Subir y Bajar cambian el orden de lectura. Si eliges una capa agrupada, moverás el grupo.',
    instructions:['Selecciona una capa. Si se cierra la lista, pulsa Mostrar capas.','Pulsa Subir o Bajar y comprueba las piezas afectadas.','Aplica o descarta. Si una pieza bloqueada cambia de lugar, revisa la selección.'],
    question:'¿Qué se mueve si bajas la segunda pieza de un grupo?',options:['Solo la segunda pieza','Todo el grupo'],correct:1,
    explanation:'El grupo conserva su orden interno al cambiar de posición.',
    exercise:'Cambia el orden de dos textos de Mis viajes y vuelve a la distribución anterior.'
  },
  duplicate:{
    title:'Duplicar en la copia',hint:'Duplicar crea capas independientes con sus vínculos. Los campos de un formulario no se pueden duplicar.',
    instructions:['Elige un título o botón. En móvil vuelve a pulsar Mostrar capas.','Pulsa Duplicar. Si pertenece a un grupo, revisa todas sus piezas.','Aplica y localiza la copia seleccionada. Edítala con F2.'],
    question:'¿Qué debes comprobar después de duplicar un botón?',options:['La copia conserva el destino y se edita aparte','La copia siempre queda sin destino'],correct:0,
    explanation:'El duplicado conserva su destino y recibe una identidad propia.',
    exercise:'Duplica el botón de vuelta y comprueba su destino en Probar.'
  },
  impact:{
    title:'Revisar la distribución',hint:'Una acción puede mover varias piezas. Revisa la lista antes de aplicar.',
    instructions:['Elige una acción de Organizar.','En móvil pulsa Ver diseño ×. Alterna Ver original y Ver propuesta. Vuelve con Mostrar propiedades.','Aplica solo si aceptas todo el cambio. Descartar cambio conserva la distribución anterior.'],
    question:'Una capa cambia de posición aunque no la editaste. ¿Cómo decides?',options:['Compruebo solo la etiqueta','Reviso todas las piezas afectadas'],correct:1,
    explanation:'Cambiar el orden puede desplazar a otras capas. Un candado sobre una de ellas detiene la acción.',
    exercise:'Prueba un cambio de orden que afecte a una capa con candado e interpreta el aviso.'
  },
  multi:{
    title:'Comparar tres tamaños',hint:'Comparar muestra el mismo diseño a tres anchos. Las vistas se ajustan al espacio disponible.',
    instructions:['Pulsa Comparar junto a los tamaños.','Alterna Acceso y Mis viajes. Comprueba la revisión y el ancho de cada vista.','Cierra la ventana. Usa Probar para navegar e introducir datos ficticios.'],
    question:'¿Qué pasa al seleccionar Mis viajes en Comparar?',options:['Las tres vistas cambian de pantalla','Se realiza un acceso real'],correct:0,
    explanation:'Las tres vistas muestran el mismo diseño. Para usar los campos, cierra Comparar y pulsa Probar.',
    exercise:'Localiza un salto de línea diferente en móvil y escritorio.'
  },
  rotate:{
    title:'Rotar y simular un pliegue',hint:'Rotar intercambia el ancho y el alto. La franja de la tableta ayuda a detectar contenido oculto.',
    instructions:['En Comparar, elige la pantalla que quieres analizar.','Pulsa Rotar y activa Simular pliegue.','Revisa qué cruza la franja y desactiva ambas opciones para regresar.'],
    question:'¿Qué demuestra la franja de la tableta?',options:['Que el diseño funciona en todos los plegables','Dónde podría taparse contenido'],correct:1,
    explanation:'La franja es una referencia visual. Falta probar el diseño en un equipo físico.',
    exercise:'Busca una palabra que atraviese la bisagra y compárala al rotar.'
  },
  reference:{
    title:'Fijar una referencia',hint:'Puedes conservar una versión de esta sesión para comparar tus próximos cambios.',
    instructions:['En Comparar elige Fijar referencia y confirma el número de copia.','Cierra la ventana, aplica una edición y vuelve a Comparar.','Alterna Ver referencia y Ver copia actual. Actualiza la referencia solo si quieres sustituirla.'],
    question:'¿Qué cambia al pulsar Ver referencia?',options:['Solo el diseño mostrado en Comparar','También se revierte el proyecto'],correct:0,
    explanation:'La referencia es temporal y necesita confirmación. Verla no modifica tu copia.',
    exercise:'Fija una referencia, cambia una etiqueta y comprueba que ambas versiones siguen disponibles.'
  },
  checkpoint:{
    title:'Guardar un punto local',hint:'Archivo permite recuperar la copia en este navegador. Usa solo datos ficticios.',
    instructions:['Elige Archivo y Guardar punto. Espera la confirmación.','Después de editar, elige Recuperar punto y revisa las diferencias.','Guarda antes tu trabajo actual en ZIP. Confirma la apertura o cancela. Borrar puntos requiere confirmación.'],
    question:'¿Cómo llevas una copia a otro equipo?',options:['Con el punto guardado en este navegador','Con el ZIP editable'],correct:1,
    explanation:'Los puntos son locales y el navegador puede borrarlos. El ZIP se puede trasladar.',
    exercise:'Guarda un punto, cambia el botón y recupera la versión anterior.'
  },
  package:{
    title:'Guardar el proyecto editable',hint:'Conserva en un ZIP el diseño, sus capas y recursos, junto con una página para probarlo.',
    instructions:['Aplica o descarta los cambios pendientes y abre Archivo.','Pulsa Guardar ZIP editable. Comprueba la descarga.','Para probar la entrega fuera de LIENZO, descomprime el ZIP y abre index.html.'],
    question:'¿Qué archivo permite retomar la edición con los grupos?',options:['El ZIP de LIENZO','Solo el HTML de presentación'],correct:0,
    explanation:'El ZIP incorpora el documento editable y un manifiesto para comprobar sus archivos. El historial es de sesión.',
    exercise:'Guarda un grupo y comprueba que aparece al abrir el ZIP.'
  },
  reopen:{
    title:'Abrir un ZIP o una carpeta',hint:'Solo se admiten paquetes Bruma de esta edición. Verifica la copia antes de cambiar de proyecto.',
    instructions:['Abre Archivo. Elige Abrir ZIP o Abrir carpeta para una copia descomprimida.','Revisa la cantidad de capas y las diferencias. Guarda primero el trabajo que quieras conservar.','Pulsa Abrir en el editor o Cancelar apertura. Si falla la verificación, busca la copia original.'],
    question:'¿Qué ocurre si cambia una imagen del paquete?',options:['Se usa sin avisar','La apertura se detiene'],correct:1,
    explanation:'La verificación comprueba contenido y estructura. No certifica quién creó el archivo.',
    exercise:'Abre una carpeta de Bruma y cancela antes de reemplazar tu trabajo.'
  },
  subset:{
    title:"Aplicar solo algunos cambios",
    hint:"Marca las propiedades que quieras conservar. La vista se vuelve a calcular.",
    instructions:["Cambia Contenido y Fondo de un botón.","Pulsa Revisar cambio y desmarca Fondo.","Comprueba el resultado y pulsa Aplicar en copia."],
    question:"¿Qué ocurre con el fondo que desmarcaste al aplicar?",
    options:["Se descarta el cambio de fondo","Queda pendiente para después"],
    correct:0,
    explanation:"La copia conserva el fondo anterior. Solo se aplican los cambios marcados.",
    exercise:"Propón dos cambios en otro botón y aplica solo el color."
  },
  restore:{
    title:"Recuperar un valor anterior",
    hint:"Recupera el contenido, el fondo o el tamaño de texto sin deshacer otros cambios.",
    instructions:["Selecciona una capa que ya hayas editado.","En el panel derecho, abre Recuperar propiedad.","Elige el valor anterior, revisa la propuesta y aplícala."],
    question:"¿Cómo recuperas la etiqueta anterior sin perder el fondo nuevo?",
    options:["Deshago toda la edición","Recupero solo Contenido"],
    correct:1,
    explanation:"Se busca el último valor distinto en los 50 cambios más recientes de esta sesión.",
    exercise:"Cambia el texto y el fondo de un botón. Recupera el texto y verifica el fondo."
  },
  brand:{
    title:"Cambiar la marca del proyecto",
    hint:"La marca se comparte entre pantallas. Los botones con fondo propio conservan su color.",
    instructions:["Elige Marca junto a Accesibilidad.","Ajusta la muestra y consulta cuántos botones heredan el color principal.","Pulsa Revisar marca y comprueba los cambios antes de aplicar."],
    question:"¿Qué botones cambian al ajustar el color principal?",
    options:["Los que heredan ese color","Todos los botones sin excepción"],
    correct:0,
    explanation:"El fondo local tiene prioridad sobre el color de marca.",
    exercise:"Cambia Principal y comprueba el efecto en Acceso y Mis viajes."
  },
  palette:{
    title:"Ajustar los colores de cada tema",
    hint:"Claro y Oscuro tienen paletas independientes. Revisa el contraste en ambas.",
    instructions:["En Marca del proyecto elige Claro u Oscuro.","Ajusta Principal, Acento, Texto o Fondo y observa la muestra.","Verifica el contraste en ambos temas y pulsa Revisar marca."],
    question:"¿Qué haces si el texto del tema oscuro apenas se distingue?",
    options:["Cambio la fuente del título","Ajusto Texto y Fondo en Oscuro"],
    correct:1,
    explanation:"El contraste entre texto y fondo debe alcanzar 4.5 a 1 en los dos temas.",
    exercise:"Cambia el acento de Oscuro y verifica que Claro conserve el suyo."
  },
  fonts:{
    title:"Elegir fuentes y redondear esquinas",
    hint:"Títulos y Cuerpo pueden usar fuentes distintas. El radio se mide en píxeles.",
    instructions:["En Marca del proyecto busca Tipografía y forma.","Elige una fuente para Títulos y otra para Cuerpo.","Ajusta Radio en px de 0 a 32 y pulsa Revisar marca."],
    question:"¿Por qué puede verse distinta la letra en otro equipo?",
    options:["La fuente depende del dispositivo","El radio cambia la fuente"],
    correct:0,
    explanation:"Cada dispositivo usa las fuentes disponibles. Conviene comprobar la entrega en el equipo de destino.",
    exercise:"Compara la muestra con un radio de 0 y otro de 16 px."
  },
  override:{
    title:"Usar un fondo propio o heredado",
    hint:"Elige un fondo local para un botón o vuelve a vincularlo al color principal.",
    instructions:["Selecciona un botón y cambia Fondo.","Revisa y aplica el cambio para crear una excepción.","Para quitarla, pulsa Usar fondo heredado y revisa el resultado."],
    question:"¿Cómo haces que el botón siga los próximos cambios de marca?",
    options:["Copio el color actual a mano","Elijo Usar fondo heredado"],
    correct:1,
    explanation:"Dos colores pueden verse iguales. Solo el heredado sigue a la marca.",
    exercise:"Asigna un fondo local a un botón y compáralo con otro al cambiar Principal."
  },
  map:{
    title:"Leer el mapa de pantallas",
    hint:"Cada flecha muestra un botón y su destino. Inicio identifica la primera pantalla.",
    instructions:["Abre Mapa junto a Pantallas y localiza Inicio.","Elige una flecha y revisa a dónde llega.","Pulsa Ir al botón para localizarlo en el diseño."],
    question:"¿Qué indica el número de conexiones entrantes?",
    options:["Cuántos botones llegan a esa pantalla","Cuántos botones salen de ella"],
    correct:0,
    explanation:"Cada conexión entrante termina en la pantalla que estás revisando.",
    exercise:"Encuentra el camino de Mis viajes a Acceso y localiza su botón."
  },
  route:{
    title:"Cambiar el destino de un botón",
    hint:"El recorrido debe permitir llegar a todas las pantallas y volver al inicio.",
    instructions:["Con tres pantallas, elige una flecha en Mapa de pantallas.","Cambia Destino y comprueba que el nombre del botón siga teniendo sentido.","Pulsa Revisar conexión, aplica y recorre la ruta en Probar."],
    question:"¿Qué haces si una pantalla queda sin camino de regreso?",
    options:["Cambio el nombre de la pantalla","Elijo un destino que permita volver"],
    correct:1,
    explanation:"El mapa detiene los cambios que dejan una pantalla aislada o sin regreso al inicio.",
    exercise:"Haz que el botón de Acceso abra Mi reserva y encuentra cómo volver."
  },
  detail:{
    title:"Añadir el detalle de una reserva",
    hint:"Bruma puede pasar de dos pantallas a tres con una ruta de ida y vuelta.",
    instructions:["Abre Mapa de pantallas en Bruma con dos pantallas.","Pulsa Añadir detalle de reserva y revisa las dos conexiones.","Aplica y prueba Ver reserva desde Mis viajes."],
    question:"¿Qué se agrega junto con Mi reserva?",
    options:["Solo el botón de entrada","Los botones de ida y vuelta"],
    correct:1,
    explanation:"La pantalla nueva y sus dos conexiones se aplican juntas.",
    exercise:"Entra a Mi reserva y vuelve a Mis viajes sin usar el mapa."
  },
  audit:{
    title:"Revisar el foco y las áreas táctiles",
    hint:"Accesibilidad muestra el orden de foco y señala controles pequeños.",
    instructions:["Abre Accesibilidad y revisa los anchos de 390, 768 y 1440 px.","Sigue el orden de foco y elige un resultado para ir a su capa.","En Probar, recorre los controles con Tab y comprueba dónde queda el foco."],
    question:"¿Qué significa la referencia de 44 px?",
    options:["Es una orientación para revisar el área táctil","Garantiza que la pantalla es accesible"],
    correct:0,
    explanation:"La medida orienta la revisión. También hay que probar con teclado y lector de pantalla.",
    exercise:"Compara el orden previsto con el recorrido de Tab en Acceso."
  },
  react:{
    title:"Compilar el proyecto React",
    hint:"El ZIP contiene código fuente. Compílalo para probar la aplicación.",
    instructions:["En Exportar, pulsa Descargar React y descomprime el ZIP.","Lee README.md y revisa package.json. Con Node.js y npm, ejecuta npm install en esa carpeta.","Ejecuta npm run build y abre index.html junto a app.js, estilos.css y recursos."],
    question:"¿Qué genera app.js a partir del código fuente?",
    options:["Descomprimir el ZIP","Ejecutar npm run build"],
    correct:1,
    explanation:"La compilación revisa los tipos y genera el archivo que ejecuta el navegador.",
    exercise:"Prueba la aplicación compilada con datos ficticios y vuelve a Acceso."
  },
  variables:{
    title:"Exportar las variables de marca",
    hint:"El JSON reúne las dos paletas, las fuentes, el radio y el límite de la vista compacta.",
    instructions:["Revisa y aplica los ajustes de marca.","En Exportar elige Variables de marca.","Abre el JSON y busca compactMax para comprobar el límite de 570 px."],
    question:"¿Qué archivo necesitas para retomar el proyecto en LIENZO?",
    options:["El ZIP editable","El JSON de variables"],
    correct:0,
    explanation:"Las variables sirven para compartir estilos. El JSON se exporta y carece de pantallas y conexiones.",
    exercise:"Identifica el color principal de cada tema en el JSON."
  },
  trace:{
    title:'Reproducir una prueba',hint:'Consulta qué botón usaste, a qué ancho y dónde se detuvo el recorrido.',
    instructions:['En Probar, intenta entrar con los campos vacíos y después con datos ficticios.','Vuelve a editar. Abre Accesibilidad y despliega Última prueba.','Busca el campo que falló. Repite el paso o borra el recorrido.'],
    question:'¿Qué puedes consultar después de probar el formulario?',
    options:['El valor escrito en cada campo','El número del campo que falló'],correct:1,
    explanation:'Se conservan hasta 20 pasos en memoria, sin los valores del formulario. Una prueba nueva reemplaza los anteriores.',
    exercise:'Repite el mismo fallo a dos anchos y localiza sus pasos.'
  },
  assignment:{
    title:'Simular un encargo',hint:'Prueba cómo se reparte una tarea con agentes ficticios. El ensayo no envía datos ni gasta cuota.',
    instructions:['Abre Simular encargo debajo de las capas.','Elige consultar, planificar o proponer un cambio.','Elige quién se encarga y revisa si el ejemplo usa sesión o API.'],
    question:'Al permitir una consulta, ¿qué puede cambiar el agente en el diseño?',
    options:['Nada, el permiso solo contempla la consulta','Cualquier propiedad sin candado'],correct:0,
    explanation:'Cada permiso se limita a una tarea. El simulador no abre cuentas ni aplica cambios.',
    exercise:'Elige otro responsable y explica qué diferencia hay entre la ubicación y el tipo de conexión.'
  },
  budget:{
    title:'Reservar y devolver unidades',hint:'Ensaya el límite compartido y retira una reserva antes de confirmarla.',
    instructions:['En Simular encargo, indica cuántas unidades quieres reservar.','Pulsa Reservar y comprueba el saldo disponible.','Retira el permiso o confirma la simulación para ver cuánto se usó.'],
    question:'¿Qué pasa con las unidades reservadas que sobran al terminar?',
    options:['Se cuentan como gastadas','Vuelven al saldo disponible'],correct:1,
    explanation:'La reserva aparta un máximo de unidades. Solo se descuenta el consumo final del ensayo.',
    exercise:'Intenta reservar nueve unidades. Comprueba qué límite se alcanza y ajusta el importe.'
  },
  verification:{
    title:'Elegir quién verifica',hint:'Usa otro agente y otra conexión para verificar una propuesta.',
    instructions:['Elige Proponer un cambio y confirma la simulación.','En Quien verifica, elige un agente diferente del responsable.','Pulsa Simular verificación y revisa el consumo.'],
    question:'¿Basta con cambiar el nombre del rol para verificar el propio trabajo?',
    options:['No, se comprueban el agente y la conexión','Sí, basta con elegir el rol de revisión'],correct:0,
    explanation:'La separación se comprueba incluso si cambia el rol. El ejercicio comprueba permisos, sin evaluar un diseño real.',
    exercise:'Elige al mismo agente en los dos puestos. Identifica el aviso y corrige la asignación.'
  },
  importDesign:{
    title:"Importar estilos de marca",
    hint:"Revisa las dos paletas y los avisos antes de aplicar un JSON a la copia.",
    instructions:["Abre Importar estilos y pulsa Elegir JSON o Usar ejemplo.","Compara Claro y Oscuro. Revisa las fuentes y el radio en px.","Pulsa Revisar importación y luego Aplicar en copia si estás de acuerdo."],
    question:"¿Qué ocurre si el archivo usa otra unidad para el radio?",
    options:["Se convierte automáticamente a px","Se conserva el radio de la copia"],
    correct:1,
    explanation:"La importación avisa cuando no puede usar la unidad indicada.",
    exercise:"Descarga el ejemplo y vuelve a abrirlo con Elegir JSON. Identifica el tema activo."
  },
  aliases:{
    title:"Seguir un alias de color",
    hint:"Un alias toma el valor de otro color. Puedes ver a cuál apunta en cada tema.",
    instructions:["En Importar estilos pulsa Usar ejemplo.","Busca Acento en la vista previa de Claro.","Lee Alias de y comprueba si coincide con Principal."],
    question:"¿Qué pasa si dos colores se refieren uno al otro sin valor directo?",
    options:["Se detiene la importación","Se usa el color más oscuro"],
    correct:0,
    explanation:"Para obtener un color, la cadena de referencias debe terminar en un valor hexadecimal.",
    exercise:"Localiza el alias de Oscuro y señala de dónde obtiene su color."
  },
  resources:{
    title:"Revisar imágenes e iconos",
    hint:"El inventario se guarda aparte. Descárgalo antes de cerrar o cambiar de carpeta.",
    instructions:["En Importar estilos, abre Recursos y pulsa Inventariar carpeta.","Escribe un texto alternativo. Marca Decorativo solo si la imagen no aporta información.","Pulsa Descargar inventario. El JSON incluye nombres y descripciones, sin adjuntar imágenes."],
    question:"¿Qué necesita un icono que comunica una acción?",
    options:["Marcarlo como decorativo","Un texto que explique su función"],
    correct:1,
    explanation:"La alternativa debe comunicar lo que hace el icono. El nombre del archivo puede no explicarlo.",
    exercise:"Describe una imagen y verifica su texto en el inventario descargado."
  },
  conflicts:{
    title:"Resolver cambios en conflicto",
    hint:"Si editaste el mismo color que cambió en el archivo, elige qué versión conservar.",
    instructions:["Aplica el ejemplo y cambia Principal en el tema Claro de la marca.","Vuelve a Importar estilos y pulsa Probar segunda versión.","Compara ambos valores. Elige Conservar mis cambios o Usar cambios del archivo y revisa la importación."],
    question:"¿Qué ocurre con una fuente que solo cambiaste en tu copia?",
    options:["Se conserva tu edición","Se reemplaza al resolver el color"],
    correct:0,
    explanation:"La decisión afecta a los valores en conflicto. Las ediciones independientes se conservan.",
    exercise:"Elige el color local y verifica que el radio nuevo del archivo siga en la propuesta."
  },
  flow:{
    title:"Flujos y estados",
    hint:"Ensaya la navegación de un botón con datos ficticios. Los cambios pasan por revisión antes de llegar a la copia.",
    instructions:["Abre Flujos y estados y elige un Botón del mapa.","Despliega Dependencias del botón y busca el destino habitual.","Prueba un caso, pulsa Revisar escenario y comprueba los cambios antes de aceptarlos."],
    question:"¿Cuándo queda guardado el escenario en la copia de trabajo?",
    options:["En cuanto elijo el botón","Después de revisar y aceptar el cambio"],
    correct:1,
    explanation:"Puedes cancelar antes de aceptar. Después puedes deshacer o usar Quitar escenario para recuperar los textos y destinos del diseño.",
    exercise:"Elige el botón de Acceso. Explica qué cambia en Probar si apruebas el escenario y qué recuperas al deshacer."
  },
  condition:{
    title:"Cambiar la ruta con una condición",
    hint:"Si se cumple la condición, el botón usa su destino alterno. En otro caso conserva la ruta del mapa.",
    instructions:["En Mapa de pantallas, usa Añadir detalle de reserva y acepta la revisión si todavía hay dos pantallas.","En Flujos y estados, elige el botón de Acceso. En Si se cumple, elige La reserva está confirmada.","Comprueba el Destino alterno y compara Con reservas con Sin reservas. Elige Sin condición para quitar la regla."],
    question:"Si una reserva sigue pendiente de confirmación, ¿adónde lleva el botón con la condición La reserva está confirmada?",
    options:["Al destino habitual","Al destino alterno"],
    correct:0,
    explanation:"La reserva pendiente no cumple la condición. Se comprueba también que cada caso permita volver al inicio y alcanzar todas las pantallas.",
    exercise:"Crea una regla para Sin conexión. Identifica qué pantalla se abre al volver a tener reservas."
  },
  binding:{
    title:"Vincular datos de una reserva",
    hint:"Una reserva de ejemplo alimenta la lista de viajes y, cuando existe, la pantalla Mi reserva.",
    instructions:["En Flujos y estados, elige Con reservas en Caso para revisar.","En Reserva de ejemplo, cambia Cabaña del lago por Refugio del bosque.","Comprueba la hora, la confirmación y el primer viaje. Revisa el escenario para llevarlo a la copia."],
    question:"¿Qué parámetro cambia qué viaje aparece primero?",
    options:["La densidad","La reserva de ejemplo"],
    correct:1,
    explanation:"La reserva elegida aporta el nombre, la hora y la confirmación. En casos sin datos, un mensaje ocupa su lugar.",
    exercise:"Busca una reserva confirmada distinta de Cabaña del lago. Predice cómo cambiará Mi reserva."
  },
  states:{
    title:"Simular el servicio de viajes",
    hint:"Elige una respuesta ficticia que también se usará en Probar, HTML y React al aprobar el escenario.",
    instructions:["Abre Flujos y estados y busca Servicio de viajes.","Cambia Caso para revisar a Acceso denegado y lee el mensaje de la muestra.","Elige otra respuesta o pulsa Revisar escenario para comprobar qué se va a guardar."],
    question:"¿Qué ocurre al elegir Sin conexión en el simulador?",
    options:["Se presenta una respuesta ficticia sin cambiar la red del equipo","Se desconecta la red del equipo"],
    correct:0,
    explanation:"Cada respuesta se genera localmente. La entrega conserva una instantánea del caso elegido y nunca consulta un servicio real.",
    exercise:"Distingue el mensaje de una lista vacía del que aparece cuando el servicio falla."
  },
  compareStates:{
    title:"Comparar dos casos",
    hint:"Comprueba dos respuestas con la misma reserva y el mismo botón. Solo el caso para revisar se puede aprobar.",
    instructions:["En Flujos y estados, elige Lista extensa como Caso para revisar.","En Comparar con, elige Sin conexión. En móvil baja hasta la segunda muestra.","Compara el destino del botón, el mensaje y la longitud de la lista."],
    question:"Si solo modificas Comparar con, ¿qué cambia en el proyecto?",
    options:["La ruta de todos los botones","Nada, solo cambia la segunda muestra"],
    correct:1,
    explanation:"Ambas muestras resumen la ruta y los datos. Usa Probar para comprobar el diseño completo del caso aprobado.",
    exercise:"Compara Acceso denegado y Error del servicio y explica qué acción sugiere cada mensaje."
  },
  simulation:{
    title:"Explorar visión, densidad y teclado",
    hint:"Ensaya la legibilidad y el espacio disponible en las dos muestras sin alterar el diseño.",
    instructions:["En Flujos y estados, baja hasta Vista simulada.","Elige Escala de grises en Visión y Texto grande en Densidad.","Activa Teclado simulado y comprueba qué contenido queda cubierto. Vuelve a pulsarlo para ocultarlo."],
    question:"¿Qué falta comprobar después de ver la simulación del teclado?",
    options:["El foco y el teclado en un dispositivo real","Nada, la vista reproduce cualquier teléfono"],
    correct:0,
    explanation:"La simulación aproxima el espacio del teclado y la legibilidad. Los filtros y la densidad solo se aplican a las muestras.",
    exercise:"Localiza una parte de la lista que se vuelva más difícil de leer con contraste reducido."
  },
  alternatives:{
    title:"Comparar cinco alternativas",
    hint:"Las cinco propuestas parten de la misma copia. Elegir una solo cambia la vista previa.",
    instructions:["Abre Alternativas y elige una pantalla en Vista.","Selecciona una propuesta y revisa sus ventajas, riesgos y cambios.","Pulsa Revisar junto al nombre de la propuesta y confirma solo si quieres aplicarla."],
    question:"¿Cuándo cambia la copia de trabajo?",
    options:["Al seleccionar una alternativa","Al pulsar Aplicar en copia"],
    correct:1,
    explanation:"Cada alternativa tiene sus propios ajustes. Solo la aprobación actualiza el proyecto.",
    exercise:"Compara Fiordo y Noche sin alterar la copia. Explica cuál elegirías para un lugar con poca luz."
  },
  iterate:{
    title:"Ajustar una sola propuesta",
    hint:"El color y el radio solo afectan a la alternativa elegida. Puedes recuperar las que descartes.",
    instructions:["Elige Arcilla y ajusta Principal o Radio.","Cambia de propuesta y regresa a Arcilla para comprobar el ajuste.","Recupera una opción descartada desde su casilla o usa Descartar ronda para borrar las cinco."],
    question:"¿Qué ocurre al cambiar el color en Arcilla?",
    options:["Las otras cuatro mantienen su color","Todas adoptan el mismo color"],
    correct:0,
    explanation:"Cada opción conserva sus ajustes hasta que cambias la copia o las preferencias de dirección.",
    exercise:"Ajusta dos opciones por separado, descarta una y recupérala. Comprueba los dos valores."
  },
  tryOption:{
    title:"Probar antes de elegir",
    hint:"El teléfono permite navegar con la alternativa seleccionada y volver a la versión base.",
    instructions:["En Alternativas busca el teléfono y entra con los datos ficticios indicados.","Pulsa Reiniciar prueba para volver al inicio.","Elige Probar la base y compara el recorrido con la propuesta."],
    question:"¿Qué versión muestra Probar la base?",
    options:["La última propuesta descartada","La copia de la que partieron las alternativas"],
    correct:1,
    explanation:"La prueba usa la misma navegación y los datos del escenario. El estilo cambia de manera independiente.",
    exercise:"Prueba dos diseños hasta Mis viajes y explica una diferencia que afecte la lectura."
  },
  direction:{
    title:"Elegir una dirección visual",
    hint:"El tono sugiere una tipografía y unas esquinas para las próximas alternativas.",
    instructions:["En Dirección visual elige un tono.","Lee la regla que explica la sugerencia.","Guarda las preferencias y abre Alternativas para comparar los resultados."],
    question:"¿Qué cambia inmediatamente al guardar el tono?",
    options:["La siguiente ronda de propuestas","Los textos de todas las pantallas"],
    correct:0,
    explanation:"La regla orienta la presentación de las propuestas. Las palabras originales se conservan.",
    exercise:"Compara los títulos con el tono Editorial y el tono Directa en dos rondas."
  },
  sample:{
    title:"Extraer un color de referencia",
    hint:"Puedes tomar un color de una imagen autorizada y corregirlo antes de usarlo.",
    instructions:["Confirma que tienes permiso para usar la imagen en esta copia.","Elige la foto de Bruma o una imagen local.","Revisa el color sugerido, corrígelo o quítalo antes de guardar."],
    question:"¿Qué autoriza la casilla de la referencia?",
    options:["El envío de la imagen a un proveedor","El análisis del color en este dispositivo"],
    correct:1,
    explanation:"Se agrupan tonos de una muestra reducida. Solo el color elegido se usa para las propuestas.",
    exercise:"Extrae el color de la foto de Bruma, cámbialo y explica cómo sabes que ahora es una elección manual."
  },
  preferences:{
    title:"Corregir y olvidar preferencias",
    hint:"Las preferencias solo duran en la sesión de la copia actual. Puedes borrarlas cuando quieras.",
    instructions:["En Dirección visual elige las esquinas que prefieras.","Guarda y revisa el radio de dos alternativas.","Vuelve a Dirección visual y pulsa Borrar preferencias para reiniciar las propuestas."],
    question:"¿Qué recuperas al abrir el ZIP editable en otra sesión?",
    options:["El diseño aplicado, sin preferencias privadas","La foto de referencia y las opciones descartadas"],
    correct:0,
    explanation:"El archivo editable conserva las decisiones aplicadas al diseño. La memoria privada permanece fuera del ZIP.",
    exercise:"Guarda una regla, prueba otra versión y bórrala. Verifica que la copia mantenga su aspecto anterior."
  },
  precision:{
    title:"Seleccionar varias capas",
    hint:"Combina capas en la pantalla actual. El zoom cambia la vista y conserva las medidas del diseño.",
    instructions:["Abre Precisión y elige Seleccionar. Pulsa cada capa que quieras incluir.","Para usar el teclado, llega a la lista con Tab y marca o desmarca con Espacio.","Elige 25%, 100% o 400%. Usa Desplazar para arrastrar la vista o mueve las barras con las flechas sobre el lienzo."],
    question:"¿Qué cambia al elegir 400%?",
    options:["El tamaño de texto guardado","La ampliación de la vista"],
    correct:1,
    explanation:"El zoom te acerca al detalle. La entrega conserva sus medidas originales.",
    exercise:"Marca el título y el botón con el teclado, amplía la vista y localiza ambos."
  },
  lasso:{
    title:"Seleccionar con un trazo",
    hint:"Dibuja sobre las capas para añadirlas. Al cerrar el trazo también se incluyen las capas cuyo centro queda dentro.",
    instructions:["Pulsa Limpiar si quieres empezar sin capas marcadas.","Activa Trazo y arrastra sobre las piezas que te interesan o dibuja un círculo alrededor.","Suelta y revisa la lista. Pulsa una fila para quitar o añadir una capa sin repetir el gesto."],
    question:"¿Qué ocurre al dibujar un segundo trazo?",
    options:["Se suman las capas alcanzadas","Se borra la selección anterior"],
    correct:0,
    explanation:"Los trazos acumulan capas sin repetirlas. Limpiar vacía la selección.",
    exercise:"En Acceso, cruza dos campos con un trazo y añade el botón con otro."
  },
  measure:{
    title:"Medir entre capas",
    hint:"Selecciona dos capas para ver la distancia mínima entre sus bordes en píxeles del diseño.",
    instructions:["Selecciona una sola capa para consultar su ancho y su alto.","Marca otra capa y localiza la guía de distancia. Si se tocan o se superponen, la distancia es cero.","Cambia el ancho de pantalla para comparar la distribución. El zoom mantiene la unidad de medida."],
    question:"¿Qué representa la distancia al ampliar la vista?",
    options:["La separación entre los centros","La separación mínima entre los bordes"],
    correct:1,
    explanation:"Se miden los bordes de las dos capas en la pantalla mostrada, antes de ampliar la vista.",
    exercise:"Compara el espacio entre el título y el texto de Acceso a 390 y 768 px."
  },
  batch:{
    title:"Cambiar varias capas a la vez",
    hint:"Prueba tamaño de texto y fondo en las capas seleccionadas. Todo el lote se revisa en un solo cambio.",
    instructions:["Marca las capas y activa Texto en px, Fondo o ambos.","Comprueba la propuesta. Las imágenes y las capas con candado quedan fuera. Ver original te deja comparar.","Pulsa Revisar lote. Si la distribución lo permite, aplica en la copia. Deshacer revierte el lote completo."],
    question:"¿Qué sucede si el lote desplaza una capa con candado?",
    options:["La revisión detiene el cambio","Se omite el candado y se continúa"],
    correct:0,
    explanation:"Aunque no edites esa capa directamente, la revisión comprueba también los desplazamientos en los otros anchos.",
    exercise:"Elige dos capas sin candado, cambia solo el fondo y comprueba que puedes deshacerlo en un paso."
  },
  help:{
    title:'Aprender mientras trabajas',hint:'Abre la guía del control actual y comprueba si puedes resolver un caso nuevo.',
    instructions:['Pulsa F1 o Guías de uso.','Elige el tema que quieras consultar.','Responde la pregunta y practica la tarea sin seguir los pasos. Puedes repetirla sin afectar al proyecto.'],
    question:'¿Qué se modifica al contestar una pregunta?',
    options:['Solo la explicación que aparece','El diseño abierto'],correct:0,
    explanation:'Las preguntas son opcionales. Las respuestas no se guardan ni se envían.',
    exercise:'Encuentra la guía de protección usando solo el teclado y vuelve al editor.'
  }
};
