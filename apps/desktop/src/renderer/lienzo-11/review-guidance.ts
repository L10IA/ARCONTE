export const reviewHelp={
  audit:{
    title:'Auditar la experiencia',hint:'Encuentra fricción, textos poco claros y zonas difíciles de usar.',
    instructions:['Abre Revisar y lee primero las observaciones de prioridad alta.',
      'Ve a la capa para comprobar el contexto. Marca Incluir arreglo en las que quieras resolver juntas.',
      'Pulsa Revisar arreglos, prueba la propuesta y aplícala. Descarga el informe si necesitas compartirlo.'],
    question:'¿Qué hace la auditoría con una pantalla sin salida?',
    options:['La señala para que decidas el destino','Crea un botón por su cuenta'],correct:0,
    explanation:'Los arreglos automáticos solo cambian color, letra o alto. La navegación y el contenido los decides tú.',
    exercise:'En Bruma, localiza una observación de alcance táctil y comprueba la medida en el inspector.'
  },
  walk:{
    title:'Simular recorridos',hint:'Compara lo que exige un camino con seis perfiles de ensayo.',
    instructions:['En Revisar, elige Recorridos y la pantalla de llegada.',
      'Lee las acciones, palabras y datos que pide el camino más corto. Revisa las barreras de cada perfil.',
      'Elige una pantalla en Atención estimada y compara el orden con lo que quieres destacar.'],
    question:'¿De dónde salen los límites de cada perfil?',
    options:['De mediciones a personas','De supuestos declarados para el ensayo'],correct:1,
    explanation:'La simulación ayuda a preparar preguntas. Una prueba con personas es la que confirma si el recorrido funciona.',
    exercise:'Reduce un botón a 40 px y observa qué perfiles lo señalan.'
  },
  specialists:{
    title:'Consultar especialidades',hint:'Diez miradas locales y una segunda opinión opcional con presupuesto.',
    instructions:['En Revisar, abre Especialistas y elige una especialidad. Lee sus observaciones locales.',
      'Para una segunda opinión, fija el presupuesto, prepara la consulta y lee el encargo completo.',
      'Envíalo solo si estás de acuerdo. Compara la respuesta con tu diseño antes de cambiar nada.'],
    question:'¿Qué ocurre al agotar las consultas de una especialidad?',
    options:['Se usa el presupuesto de otra','Se detienen los envíos hasta que amplíes el límite'],correct:1,
    explanation:'Cada especialidad tiene su propio límite en esta sesión. El cliente elegido puede sumar contexto que LIENZO no mide.',
    exercise:'Compara las observaciones de Accesibilidad y de Redacción sobre la misma pantalla.'
  },
  testPlan:{
    title:'Preparar pruebas y especificación',hint:'Convierte pantallas, campos y destinos en casos comprobables.',
    instructions:['En Revisar, abre Pruebas y recorre los casos de cada pantalla.',
      'Ejecuta cada caso en Probar con datos ficticios y marca los comprobados.',
      'Descarga la especificación para entregarla junto con el diseño.'],
    question:'¿Qué comprueba el caso Falta un campo?',
    options:['Que la pantalla no avance sin el dato','Que el campo desaparezca'],correct:0,
    explanation:'Los casos se generan a partir del documento. Si cambias un destino, se actualizan y conviene repetirlos.',
    exercise:'Marca un botón de regreso como salida sin validar y comprueba cómo cambia la lista.'
  },
  markup:{
    title:'Editar un HTML en copia',hint:'Cambia una pieza de una página existente y conserva todo lo demás.',
    instructions:['Abre Código y elige un archivo HTML de tu proyecto. Se lee en memoria.',
      'Busca la pieza, escribe el nuevo valor y pulsa Revisar cambio. Comprueba los avisos.',
      'Mira la propuesta en la ventana aislada, aplícala a la copia y descárgala.'],
    question:'¿Qué pasa con una pieza que depende de una plantilla?',
    options:['Queda en lectura para no romperla','Se sustituye por texto fijo'],correct:0,
    explanation:'También quedan en lectura los componentes propios y lo que controla un programa. Edítalos en su código de origen.',
    exercise:'Exporta un HTML de LIENZO, ábrelo aquí y cambia el texto de un solo botón.'
  },
  fidelity:{
    title:'Comparar diseño e implementación',hint:'Mide cuánto se aparta un HTML del diseño aprobado.',
    instructions:['En Código, abre Comparar con el diseño y elige un HTML que partiera de LIENZO.',
      'Pulsa Comparar ahora y lee el resultado por criterio. Cada criterio muestra su peso.',
      'Marca las desviaciones que quieras corregir. La copia se vuelve a comprobar antes de aceptarse.'],
    question:'¿Cómo se reconoce cada pieza en la implementación?',
    options:['Por su parecido visual','Por el identificador que conserva el HTML'],correct:1,
    explanation:'Si el equipo elimina los identificadores, la comparación se detiene. Los estilos externos no se miden.',
    exercise:'Cambia un color en un HTML exportado, compáralo y corrige solo esa desviación.'
  }
} as const;
