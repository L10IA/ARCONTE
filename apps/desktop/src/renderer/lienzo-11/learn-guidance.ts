export const learnHelp={
  learnData:{
    title:'Medir con permiso',hint:'Lee un registro de uso sin guardarlo ni enviarlo.',
    instructions:['Pide permiso a las personas y retira nombres, correos y direcciones antes de exportar el registro.',
      'Abre Aprender, confirma el permiso y elige el CSV. También puedes cargar los datos de ejemplo.',
      'Mira dónde terminan las sesiones, qué piezas se tocan y qué oportunidades aparecen. Borra los datos al acabar.'],
    question:'¿Qué ocurre con el registro al cerrar la ventana?',options:['Se borra de la memoria','Se guarda en el documento'],correct:0,
    explanation:'LIENZO lee el archivo en memoria y calcula recuentos. El documento solo conserva los experimentos que escribes.',
    exercise:'Carga los datos de ejemplo y localiza la pantalla donde terminan más sesiones.'
  },
  experiments:{
    title:'Preparar una prueba A/B',hint:'Escribe la hipótesis y los criterios antes de ver el resultado.',
    instructions:['Describe qué cambia y qué esperas que mejore. Puedes partir de una oportunidad.',
      'Indica la tasa actual, el objetivo y el punto de retirada. LIENZO calcula cuántas sesiones hacen falta.',
      'Al terminar, anota los recuentos de las dos versiones, lee el intervalo y registra la decisión.'],
    question:'El intervalo va de −2 a +5 puntos. ¿Qué se puede afirmar?',options:['Que la versión B es mejor','Que la diferencia no está demostrada'],correct:1,
    explanation:'El intervalo incluye el cero, así que el resultado también es compatible con no haber cambiado nada.',
    exercise:'Prepara una prueba con una tasa actual de 10 % y un objetivo de 2 puntos.'
  },
  lessons:{
    title:'Conservar lo aprendido',hint:'Lleva conclusiones a otro proyecto sin datos de personas ni nombres del proyecto.',
    instructions:['Cierra al menos un experimento con su resultado.',
      'En Aprendizajes revisa cada texto. Quita nombres de clientes antes de compartirlos.',
      'Descarga el archivo y ábrelo en otro proyecto. Se consulta sin mezclarse con sus experimentos.'],
    question:'¿Qué contiene el archivo de aprendizajes?',options:['Hipótesis, cambio, decisión y diferencia','Las sesiones de cada persona'],correct:0,
    explanation:'No incluye el nombre del proyecto, las pantallas, las piezas ni los recuentos. El texto que escribes sí se incluye.',
    exercise:'Descarga un aprendizaje y comprueba su contenido en un editor de texto.'
  },
};
