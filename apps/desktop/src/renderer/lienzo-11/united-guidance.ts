export const unitedHelp={
  document:{
    title:'Un solo documento',hint:'Puedes combinar las piezas que dibujes con las que hagas a mano y con las de Bruma.',
    instructions:['En Capas elige el botón de Acceso. Puedes modificarlo en Propiedades o en Chat.',
      'Usa Boceto para añadir pantallas al mismo diseño. Conecta las nuevas pantallas desde el destino de un botón.',
      'Pulsa Probar para recorrerlo. Guarda el editable para seguir otro día.'],
    question:'¿Cómo recuperas el aspecto anterior después de aplicar un cambio por chat?',
    options:['Abro otra plantilla','Pulso Deshacer'],correct:1,explanation:'Las herramientas comparten el historial durante esta sesión.',
    exercise:'Cambia un botón por chat, muévelo a mano y deshaz solo el movimiento.'
  },
  bruma:{
    title:'Combinar Bruma y diseño libre',hint:'Bruma aporta un acceso, una lista de viajes y reglas que puedes ajustar.',
    instructions:['Para añadir el ejemplo a un proyecto en curso, abre Bruma y elige Incorporar Bruma.',
      'Revisa el tamaño común y confirma. Conservas tus pantallas y las piezas existentes.',
      'En Flujos y estados puedes cambiar los datos de ejemplo. En el lienzo puedes mover las capas y editar su estilo.'],
    question:'¿Dónde cambias el texto que depende de una reserva?',
    options:['En Flujos y estados','En la posición de la capa'],correct:0,explanation:'Las reglas de Bruma controlan el contenido vinculado.',
    exercise:'Añade Bruma a un proyecto con una portada y conecta tu botón a Acceso.'
  },
  sketch:{
    title:'Dibujar una pantalla',hint:'Traza una forma por cada elemento. También puedes colocar piezas sin usar el puntero.',
    instructions:['Abre Boceto y dibuja un rectángulo con un solo trazo o usa Añadir trazo.',
      'Elige dónde colocarlo. En una pantalla nueva tendrás espacio para experimentar.',
      'Usa Ver propuesta. Si seleccionas después una capa dibujada, puedes reutilizar el trazo en otro boceto.'],
    question:'¿Qué ocurre con las capas que ya estaban en el diseño?',
    options:['Se convierten en trazos','Se conservan'],correct:1,explanation:'El boceto únicamente añade piezas y pantallas.',
    exercise:'Crea un botón con el puntero y otro con el teclado. Compara sus tamaños.'
  },
  interpret:{
    title:'Del trazo al prototipo',hint:'LIENZO interpreta la forma y la posición con reglas locales. Tú decides la función final.',
    instructions:['Carga Ejemplo de visita y pulsa Ver propuesta para ver qué detectó LIENZO.',
      'Comprueba los tipos y las etiquetas. Corrige los campos y los botones antes de revisar.',
      'Pulsa Revisar capas y prueba los destinos. Aplica el conjunto y ajusta las piezas en el lienzo.'],
    question:'¿Qué haces si aparece una tarjeta donde querías un botón?',
    options:['Corrijo el tipo antes de aplicar','Vuelvo a empezar el documento'],correct:0,explanation:'La interpretación es editable antes de confirmar.',
    exercise:'Prueba el recorrido de visita y cambia la etiqueta de un botón.'
  },
  chat:{
    title:'Editar la selección por chat',hint:'Chat local entiende instrucciones breves sobre la capa elegida.',
    instructions:['Elige un botón visible y desbloqueado. Pulsa Chat.',
      'Escribe Texto "Ver viajes", fondo #235245 o prueba uno de los ejemplos. Pulsa Preparar cambios.',
      'Compara los valores y elige Revisar en el documento. Confirma cuando te convenza.'],
    question:'¿Qué puede modificar una petición de chat local?',
    options:['Todas las capas similares','Solo la seleccionada'],correct:1,explanation:'El editor comprueba la selección y respeta bloqueos y datos vinculados.',
    exercise:'Mueve un botón con «Mueve 8 px a la derecha» y prueba si sigue funcionando.'
  },
  agent:{
    title:'Pedir una propuesta a un agente',hint:'Puedes trabajar con un cliente compatible que devuelva los cambios como JSON.',
    instructions:['Elige Con agente. Escribe la intención y prepara el encargo. Comprueba el texto y omite cualquier dato privado.',
      'Copia el encargo en el cliente que elijas. Si un anfitrión ofrece envío directo, requiere tu autorización.',
      'Pega la respuesta JSON, valídala y comprueba las diferencias antes de aplicar.'],
    question:'¿Preparar el encargo lo envía por sí solo?',
    options:['No, puedo revisarlo primero','Sí, en cuanto lo preparo'],correct:0,explanation:'La copia local funciona sin conexión. Tú decides qué compartes y con quién.',
    exercise:'Prueba una respuesta con {"changes":{"Texto 1":"Ver mi viaje"}} y descártala.'
  },
  review:{
    title:'Revisar antes de aplicar',hint:'Prueba la propuesta en una vista aislada y decide qué conservar.',
    instructions:['Lee la lista de cambios y comprueba la pantalla seleccionada.',
      'Prueba los controles con datos ficticios. Volver conserva tu borrador para corregirlo.',
      'Aplica la propuesta una vez. Deshacer revierte el conjunto completo.'],
    question:'¿Qué cambia en tu diseño mientras pruebas una propuesta?',
    options:['Solo los colores','Nada hasta que la apliques'],correct:1,explanation:'La vista de prueba usa una copia temporal.',
    exercise:'Prepara un cambio de texto, vuelve para corregirlo y aplica la segunda versión.'
  },
  drawingAgent:{
    title:'Interpretar con tu agente',hint:'Prueba otra lectura de tus trazos sin perder su posición.',
    instructions:['Dibuja las hojas, enlaza sus botones y abre Interpretar con un agente.',
      'Describe el objetivo y prepara el encargo. Comprueba las etiquetas antes de copiarlas a tu cliente.',
      'Pega solo la respuesta JSON y pulsa Ver interpretación del agente. Corrige las piezas o usa Deshacer trazo.'],
    question:'¿Qué información recibe el agente si copias el encargo?',
    options:['Todo el proyecto','El objetivo y la descripción de los trazos'],correct:1,explanation:'El encargo incluye posición, tipo sugerido, texto y enlaces entre hojas. Revisa los datos antes de compartirlos.',
    exercise:'Usa Ejemplo de visita y compara la interpretación local con la de tu agente.'
  },
  navigation:{
    title:'Volver sin completar un formulario',hint:'Cada botón puede exigir los datos del formulario o permitir salir sin rellenarlos.',
    instructions:['En la pantalla del formulario selecciona el botón de avance y elige Destino.',
      'Mantén Validar campos para avanzar. Desactívalo en los botones de salida o regreso.',
      'En Probar deja vacíos los campos obligatorios y comprueba cada ruta por separado.'],
    question:'¿Qué ajuste permite cancelar sin rellenar el correo obligatorio?',
    options:['Desactivar Validar campos solo en Cancelar','Eliminar el correo de la pantalla'],correct:0,
    explanation:'Los enlaces de salida del boceto ya vienen con la validación desactivada. El botón principal sigue revisando los campos.',
    exercise:'Abre el boceto desde Acceso, vuelve sin introducir el correo y comprueba que el botón principal aún lo pide.'
  },
  archive:{
    title:'Guardar y retomar',hint:'El archivo .lienzo.json conserva pantallas, estilos, vínculos y trazos aplicados.',
    instructions:['Descarga el editable y comprueba que está en tu carpeta de descargas.',
      'Usa Abrir para recuperar el documento, un editable de Estudio libre o un ZIP compatible de Bruma.',
      'Comprueba el resumen antes de reemplazar la sesión. Exporta HTML para probar el resultado o SVG para una pantalla.'],
    question:'¿Qué archivo conserva las capas para seguir editando?',
    options:['El editable .lienzo.json','La página HTML'],correct:0,explanation:'El historial, las instrucciones al agente y los borradores sin aplicar quedan fuera del archivo.',
    exercise:'Guarda un proyecto con un boceto aplicado, ábrelo y reutiliza un trazo.'
  }
} as const;
export type UnitedTopic=keyof typeof unitedHelp;
