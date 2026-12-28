export const connectedHelp={
  chooseAgent:{
    title:'Elegir un agente',hint:'Tú decides quién recibe la petición de edición.',
    instructions:['Abre Agente y revisa qué opciones admiten el envío directo.',
      'Elige el agente y comprueba el modelo y la conexión que se indican.',
      'Si tu cliente no está disponible, puedes seguir diseñando a mano o usar Chat local.'],
    question:'¿Qué ocurre al elegir un agente?',
    options:['Se envía el documento','Queda elegido para el próximo encargo'],correct:1,
    explanation:'Cada envío requiere tu autorización. Iniciar sesión y conectar por API son acciones distintas.',
    exercise:'Elige un agente y localiza su estado antes de preparar un encargo.'
  },
  directChat:{
    title:'Editar una capa con el agente',hint:'Pide un cambio de texto o de estilo y compara el resultado.',
    instructions:['Selecciona un botón visible y desbloqueado. Abre Chat y elige Con agente.',
      'Escribe «Acorta esta etiqueta». Pulsa Preparar encargo, revisa el texto y autoriza el envío.',
      'Pulsa Enviar al agente. Cuando aparezcan las diferencias, elige Revisar en el documento.'],
    question:'Si la respuesta JSON es válida, ¿cuándo cambia la capa?',
    options:['Cuando aplico la propuesta','En cuanto llega la respuesta'],correct:0,
    explanation:'LIENZO comprueba la respuesta y te muestra los cambios. Tú decides si los aplicas.',
    exercise:'Prepara un cambio para el botón de Acceso y comprueba qué datos se enviarían.'
  },
  directDrawing:{
    title:'Dar vida a un boceto',hint:'El agente puede proponer qué representa cada trazo y cómo conectar las hojas.',
    instructions:['Abre Boceto, carga Ejemplo de visita y elige Interpretar con un agente.',
      'Describe el recorrido y prepara el encargo. Revisa las etiquetas y los enlaces antes de autorizar el envío.',
      'Envía la petición, corrige las piezas y pulsa Revisar capas. Aplica los cambios y prueba los botones en Probar.'],
    question:'¿Qué debes revisar antes de compartir un boceto?',
    options:['El objetivo, las etiquetas y las conexiones','Solo el color del fondo'],correct:0,
    explanation:'La descripción de los trazos puede incluir texto privado. Sustitúyelo antes de enviarla.',
    exercise:'Abre la confirmación desde la invitación y prueba el botón de regreso.'
  },
  continuity:{
    title:'Continuar una conversación',hint:'Comprueba si el cliente puede retomar el hilo antes de pedir otro cambio.',
    instructions:['Revisa el agente y el estado de la conversación.',
      'Si se confirma la continuidad, puedes referirte a la propuesta anterior.',
      'Si es una consulta nueva, incluye el contexto necesario y revisa el encargo antes de enviarlo.'],
    question:'¿Cómo sabes que estás en la misma conversación?',
    options:['Coincide el nombre del modelo','El cliente confirma que retomó el hilo'],correct:1,
    explanation:'La continuidad depende de la sesión del cliente. Un mismo modelo puede atender conversaciones distintas.',
    exercise:'Reescribe «Hazlo más corto» para que se entienda en una consulta nueva.'
  },
  project:{
    title:'Elegir el proyecto de destino',hint:'Cada proyecto de ARCONTE conserva sus propias versiones de LIENZO 1.1.',
    instructions:['Elige el proyecto en la parte superior de LIENZO. Para practicar, crea antes uno de ejemplo en Proyectos.',
      'Al cambiar de proyecto se protegen los cambios pendientes y se abre el trabajo del otro proyecto.',
      'Antes de agregar el documento, confirma que elegiste el proyecto correcto.'],
    question:'Si el proyecto que buscas no aparece, ¿qué conviene hacer?',
    options:['Revisar la lista en Proyectos','Usar otro de nombre parecido'],correct:0,
    explanation:'Un ejemplo y un proyecto real pueden tener nombres parecidos. Comprueba el nombre antes de guardar.',
    exercise:'Localiza un proyecto de ejemplo y comprueba su nombre sin guardar nada.'
  },
  attach:{
    title:'Agregar el diseño al proyecto',hint:'Guarda un editable vinculado a tu proyecto y retómalo en LIENZO 1.1.',
    instructions:['Aplica los cambios que quieras conservar. Comprueba el recorrido en Probar.',
      'Abre Proyecto y elige el destino. Revisa el nombre del documento.',
      'Pulsa Agregar al proyecto y comprueba que aparece la versión guardada.'],
    question:'¿Qué debes hacer si quieres guardar una propuesta que aún estás revisando?',
    options:['Dejarla abierta','Aplicarla antes de agregar el documento'],correct:1,
    explanation:'La versión recoge el diseño aplicado. Los borradores pendientes se quedan fuera.',
    exercise:'Agrega una copia de Bruma a un proyecto de ejemplo y localiza la versión guardada.'
  },
  versions:{
    title:'Retomar una versión',hint:'Puedes consultar un diseño anterior y decidir cómo continuar.',
    instructions:['Conserva los cambios del lienzo actual antes de abrir otra versión.',
      'En Proyecto, elige el documento, comprueba el número y pulsa Abrir versión.',
      'Para continuar desde la última versión, edita una pieza y guarda una nueva versión.'],
    question:'¿Cómo conservas dos etapas del mismo diseño dentro del proyecto?',
    options:['Guardo una nueva versión','Cambio el nombre de una capa'],correct:0,
    explanation:'Las versiones permiten recuperar el documento en distintos momentos. Deshacer actúa en la sesión actual.',
    exercise:'Guarda una segunda versión con otro título y abre la primera para comparar.'
  },
  conflict:{
    title:'Resolver un cambio simultáneo',hint:'Si hay una versión más reciente, conserva tus cambios antes de comparar.',
    instructions:['Si aparece un conflicto, revisa qué versión abriste y cuál es la más reciente.',
      'Guarda tu trabajo en una copia separada antes de abrir la versión del proyecto.',
      'Compara los diseños. Retoma la última versión y añade los cambios que decidas conservar.'],
    question:'¿Cómo evitas perder tus cambios al revisar la versión más reciente?',
    options:['Vuelvo a guardar sin comparar','Conservo primero una copia separada'],correct:1,
    explanation:'La copia permite comparar las dos propuestas sin sustituir el trabajo de otra persona.',
    exercise:'Cambia una etiqueta y guarda una copia editable antes de abrir otra versión.'
  }
} as const;
export type ConnectedTopic=keyof typeof connectedHelp;
