export const tasteHelp={
  taste:{
    title:'Recordar preferencias',hint:'Guarda en cada proyecto tus reglas, lo que aceptas y lo que rechazas.',
    instructions:['Abre Preferencias y escribe una regla de marca, tono, estilo o contenido.',
      'Al revisar una propuesta, anota el motivo. Aplícala o pulsa Rechazar y recordar.',
      'Vuelve a Preferencias para corregir una regla, borrar una decisión u olvidar una sugerencia.'],
    question:'Una sugerencia contradice una regla que escribiste. ¿Cuál se usa?',
    options:['La regla que escribí','La sugerencia más reciente'],correct:0,
    explanation:'Las sugerencias se deducen de tus decisiones y muestran cuáles las respaldan. Nunca sustituyen a una regla.',
    exercise:'Aplica dos alternativas con esquinas parecidas y comprueba qué sugerencia aparece y en qué decisiones se apoya.'
  },
  project:{
    title:'Editar tu aplicación',hint:'Elige una pieza de tu proyecto React o HTML y cambia su código con tu aprobación.',
    instructions:['Abre Código y Proyecto. Elige la pantalla y, si la hay, uno de sus estados.',
      'Pulsa una pieza en la imagen. Comprueba su archivo, su línea y cuántas piezas cambian.',
      'Añade tus cambios, revisa la propuesta y escribe solo los que aceptes. Puedes restaurarlos.'],
    question:'Cambias el color de una regla que usan tres botones. ¿Qué ocurre?',
    options:['Te pide confirmar que cambian los tres','Cambia solo el que elegiste'],correct:0,
    explanation:'Para cambiar uno solo, elige Solo esta etiqueta en Dónde escribir. Lo que se calcula en el código queda en lectura.',
    exercise:'Cambia el texto de una tarjeta de una lista, escríbelo y luego restaura la versión anterior.'
  }
} as const;
