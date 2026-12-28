export const contentHelp={
  glossary:{
    title:'Sustituir un término',hint:'Compara las frases y elige en qué capas usar la nueva expresión.',
    instructions:['Abre Textos e idiomas y elige Sustituir término. En Bruma, busca «sesión».',
      'Escribe «cuenta» en Sustituir por. Comprueba las frases completas y desmarca las excepciones.',
      'Pulsa Revisar sustituciones. Aplica el cambio solo si cada frase conserva el sentido.'],
    question:'¿Cómo conservas una frase que ya está aprobada?',
    options:['Desmarco su capa antes de revisar','Cambio la frase y cierro el panel'],correct:0,
    explanation:'Se revisan las capas marcadas. Las capas bloqueadas y los textos ligados a datos se protegen.',
    exercise:'En Bruma, cambia «Iniciar sesión» por «Entrar» y comprueba que «Cerrar sesión» se conserva.'
  },
  language:{
    title:'Probar y guardar traducciones',hint:'Revisa una variante en contexto y comprueba si podría recortarse.',
    instructions:['En Textos e idiomas, elige Probar idiomas. Selecciona una capa y el idioma de prueba.',
      'Escribe tu traducción conservando las variables. Activa Texto al 200 % y cambia el número de reservas de ejemplo.',
      'Pulsa Guardar traducción para conservarla con el documento. Con Revisar todos los textos puedes llevar un idioma completo al diseño.'],
    question:'Si activas Duplicar longitud, ¿qué se aplica al diseño?',
    options:['Dos copias de la frase','Solo mi traducción manual'],correct:1,
    explanation:'La longitud, la dirección de lectura y los formatos regionales se simulan. Comprueba el resultado en Probar.',
    exercise:'Prueba árabe y compara una reserva con dos. Revisa la dirección de lectura y el formato de fecha.'
  },
  voice:{
    title:'Manual de voz y glosario',hint:'Guarda cómo habla tu producto y localiza los textos que se apartan.',
    instructions:['Abre Textos, elige Manual de voz y describe el público. Elige el trato y la longitud de las frases.',
      'Escribe un término recomendado y las palabras que sustituye. Pulsa Añadir al glosario y después Guardar manual.',
      'Lee las observaciones. Ve a cada capa o revisa juntas las sustituciones del glosario antes de aplicarlas.'],
    question:'¿Qué ocurre con los textos al guardar el manual?',
    options:['Se conservan hasta que apruebe un cambio','Se corrigen solos'],correct:0,
    explanation:'El manual se guarda con el documento. Las reglas señalan textos y solo el glosario propone sustituciones.',
    exercise:'Añade «cuenta» como término recomendado en lugar de «sesión» y revisa qué capas se verían afectadas.'
  }
} as const;
