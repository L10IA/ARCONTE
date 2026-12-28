export const deliveryHelp={
  raster:{
    title:'Exportar una imagen',hint:'Elige una pantalla y comprueba sus dimensiones antes de descargarla.',
    instructions:['Abre Entregar, pulsa Imagen y elige la pantalla que quieres compartir.',
      'Usa PNG para conservar bordes, JPEG o WebP para comprimir, o SVG para ampliar formas.',
      'En una imagen de píxeles, elige la escala. Descarga el archivo y comprueba cómo se ven las letras.'],
    question:'¿Qué cambia al pasar de 1× a 2× en PNG?',
    options:['Se duplican el ancho y el alto de la imagen','Se crean dos pantallas'],correct:0,
    explanation:'Una pantalla de 390 × 780 px se exporta a 780 × 1560 px. El diseño original conserva sus medidas.',
    exercise:'Descarga Acceso en PNG a 2× y compara las dimensiones con la vista a 1×.'
  },
  pdf:{
    title:'Entregar varias pantallas en PDF',hint:'Reúne las pantallas en un solo documento para revisión visual.',
    instructions:['Comprueba en el editor el orden de las pantallas y oculta las capas privadas.',
      'Abre Entregar, pulsa PDF y revisa el número de páginas y los avisos.',
      'Pulsa Descargar PDF. Abre el archivo y comprueba la primera y la última página.'],
    question:'¿Dónde puedes probar la navegación entre las pantallas entregadas?',
    options:['En las páginas del PDF','En el HTML del paquete de revisión'],correct:1,
    explanation:'Cada página del PDF es una imagen fija. El HTML conserva los botones y permite recorrer el prototipo.',
    exercise:'Descarga un PDF de Bruma y comprueba si Acceso y Mis viajes aparecen en ese orden.'
  },
  video:{
    title:'Entregar un vídeo',hint:'Muestra el movimiento del diseño a quien no va a abrir el prototipo.',
    instructions:['Prepara las animaciones y las transiciones en Animar.',
      'Abre Entregar, elige Vídeo, el contenido, la pausa y la fluidez. Comprueba la duración.',
      'Descarga el WebM y reprodúcelo completo. Los navegadores actuales lo abren.'],
    question:'¿Qué aparece en el vídeo?',
    options:['Las animaciones de entrada de cada pantalla','Las pulsaciones de la persona que lo graba'],correct:0,
    explanation:'LIENZO dibuja cada instante a partir del diseño. No graba la ventana, el puntero ni los datos que escribes.',
    exercise:'Anima un botón al entrar, crea un vídeo de esa pantalla y comprueba que termina como el diseño.'
  },
  react:{
    title:'Entregar un proyecto React',hint:'Genera un proyecto que tu equipo puede compilar sin LIENZO.',
    instructions:['Abre Entregar, elige Proyecto React y comprueba los avisos del diseño.',
      'Descarga el ZIP y extráelo. Lee README.md y revisa package.json antes de instalar nada.',
      'Ejecuta npm install y npm run build. Abre index.html y prueba los formularios con datos ficticios.'],
    question:'¿Dónde se cambia el texto de una pieza en el proyecto?',
    options:['En datos.json','En app.js'],correct:0,
    explanation:'app.js se genera al compilar. Las pantallas y sus piezas están en datos.json y los estilos comunes en estilos.css.',
    exercise:'Cambia un texto en datos.json, compila de nuevo y comprueba la página.'
  },
  reviewPack:{
    title:'Preparar un paquete de revisión',hint:'Decide si quien revisa también debe poder modificar el diseño.',
    instructions:['Abre Entregar y elige Paquete de revisión. Comprueba las pantallas y sus avisos.',
      'Deja el editable desactivado para revisar. Actívalo solo si quieres compartir las capas ocultas y los trazos.',
      'Descarga el ZIP, extráelo y abre index.html. Para editar, abre Documento.lienzo.json en LIENZO si lo incluiste.'],
    question:'¿Cuándo se incluyen las capas ocultas en la entrega?',
    options:['Cuando incluyo el editable completo','Cada vez que descargo el ZIP'],correct:0,
    explanation:'El editable conserva también las capas ocultas. Las vistas de revisión muestran solo las visibles.',
    exercise:'Extrae un paquete sin editable. Prueba el HTML con datos ficticios y busca las imágenes en pantallas.'
  }
} as const;
