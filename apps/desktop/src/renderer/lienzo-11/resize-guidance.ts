export const resizeHelp={
  resize:{
    title:'Adaptar la composición',hint:'Prueba otro formato en todas las pantallas del documento.',
    instructions:['Abre Adaptar y selecciona móvil, tableta o escritorio.',
      'Pulsa Revisar ajuste local. Revisa el tamaño de textos, los botones y la navegación.',
      'Aplica si te convence. Deshacer restaura el formato anterior de todo el diseño.'],
    question:'¿Qué cambia al aplicar el ajuste?',
    options:['El formato de todas las pantallas','Solo el tamaño de la vista previa'],correct:0,
    explanation:'La adaptación cambia dimensiones y posiciones. Los candados se respetan y el cambio completo se puede deshacer.',
    exercise:'Prueba Bruma en escritorio, recorre sus dos pantallas y deshaz el cambio.'
  },
  resizeAgent:{
    title:'Pedir el ajuste al modelo',hint:'El modelo propone una distribución entre las opciones calculadas para cada pantalla.',
    instructions:['En Adaptar, elige el tamaño y abre Consultar al agente.',
      'Revisa las medidas y opciones del encargo. Elige el agente y autoriza ese envío o pega una respuesta JSON.',
      'Revisa el resultado antes de aplicarlo. Si no hay un cliente disponible, usa el ajuste local.'],
    question:'¿Qué recibe el modelo en este encargo?',
    options:['El editable y las fotos','Medidas, recuentos y ajustes disponibles'],correct:1,
    explanation:'El encargo omite textos e imágenes. Un cliente que retoma el hilo puede conservar las consultas anteriores.',
    exercise:'Compara el encargo de móvil con el de escritorio sin enviarlos.'
  },
  enhance:{
    title:'Ampliar una imagen al doble',hint:'Compara una foto con la ampliación calculada en este equipo.',
    instructions:['En Adaptar, pulsa Imagen 2× y elige una imagen visible y desbloqueada.',
      'Pulsa Calcular ampliación. Compara la textura y los bordes con el original.',
      'Descarga la imagen o revisa el reemplazo de la capa si el archivo cabe en el editable.'],
    question:'¿Qué aumenta al ampliar la foto al doble?',
    options:['El número de píxeles de la imagen','El tamaño de toda la pantalla'],correct:0,
    explanation:'La ampliación conserva el marco de la capa. No puede recuperar detalles reales ausentes del original.',
    exercise:'Compara el antes y el después en la foto del lago y comprueba las dimensiones.'
  },
  enhanceReview:{
    title:'Comprobar el resultado de imagen',hint:'El estudio evalúa una mejora estimada antes de usar el modelo local.',
    instructions:['Lee el método que se usó. Si faltan muestras o no hay mejora se utiliza interpolación.',
      'Inspecciona los bordes y la textura al tamaño real de los píxeles.',
      'Si aparecen artefactos, conserva el original. Deshacer revierte un cambio ya aplicado.'],
    question:'¿Una mejora estimada garantiza fidelidad al detalle real?',
    options:['Sí, siempre','No, conviene comparar el resultado'],correct:1,
    explanation:'Se ensaya con fragmentos de la misma foto a menor resolución. La comparación visual sigue siendo importante.',
    exercise:'Prueba una imagen lisa y otra con textura. Identifica el método utilizado.'
  }
} as const;
export type ResizeTopic=keyof typeof resizeHelp;
