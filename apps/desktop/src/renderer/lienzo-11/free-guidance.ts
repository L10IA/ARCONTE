export const freeHelp = {
  start: {
    title: 'Empezar un prototipo',
    hint: 'Elige el tamaño de tu pantalla en blanco o explora un ejemplo editable.',
    instructions: [
      'Guarda tu trabajo si quieres retomarlo después.',
      'Pulsa Nuevo y elige Móvil, Tableta o Escritorio. Si ya tienes trabajo, confirma el cambio.',
      'Para partir de un diseño preparado, elige Abrir ejemplo.'
    ],
    question: '¿Cómo empiezas con una pantalla de teléfono en blanco?',
    options: ['Elijo Nuevo y Móvil', 'Elijo Abrir ejemplo'],
    correct: 0,
    explanation: 'Móvil crea una pantalla vacía. El ejemplo ya trae piezas que puedes modificar.',
    exercise: 'Crea un diseño para móvil y añade un título de bienvenida.'
  },
  insert: {
    title: 'Añadir piezas',
    hint: 'Cada pieza que insertas se convierte en una capa que puedes editar por separado.',
    instructions: [
      'Elige la pantalla donde quieres trabajar y abre Insertar.',
      'Pulsa una pieza para añadirla. Puedes combinar títulos, texto, botones, tarjetas y campos.',
      'Usa Rectángulo o Elipse para las formas e Imagen para una foto.'
    ],
    question: '¿Qué pieza te permite llevar a la persona a otra pantalla?',
    options: ['Rectángulo', 'Botón'],
    correct: 1,
    explanation: 'Un botón admite un destino. Un rectángulo sirve para dibujar una forma.',
    exercise: 'Crea una tarjeta de producto con un título, un precio y un botón.'
  },
  pages: {
    title: 'Organizar pantallas',
    hint: 'Duplica una pantalla para crear una variante sin rehacer el diseño.',
    instructions: [
      'Pulsa Añadir pantalla y dale un nombre que describa su función.',
      'Duplica la pantalla si quieres reutilizar sus capas. Renombra la copia.',
      'Antes de eliminar una pantalla, cambia el destino de los botones que llevan a ella.'
    ],
    question: 'Un botón lleva a una pantalla que quieres eliminar. ¿Qué haces primero?',
    options: ['Cambio el destino del botón', 'Renombro la pantalla'],
    correct: 0,
    explanation: 'El enlace sigue activo aunque cambie el nombre de la pantalla.',
    exercise: 'Duplica una pantalla de bienvenida, llama Detalle a la copia y cambia su título.'
  },
  move: {
    title: 'Mover y cambiar el tamaño',
    hint: 'Arrastra una capa para colocarla o escribe medidas exactas en píxeles.',
    instructions: [
      'Selecciona la pieza y arrástrala. Activa la cuadrícula si quieres ajustarla a pasos de 8 px.',
      'Usa las flechas para moverla 1 px o Mayús y una flecha para moverla 10 px. X e Y indican su posición.',
      'Arrastra la esquina inferior derecha o escribe los valores de Ancho y Alto.'
    ],
    question: 'Sin ajuste a la cuadrícula, ¿cómo mueves una capa 10 px a la derecha de una vez?',
    options: ['Pulso la flecha derecha', 'Pulso Mayús y la flecha derecha'],
    correct: 1,
    explanation: 'Mayús amplía el paso de 1 a 10 píxeles. La capa conserva su tamaño.',
    exercise: 'Coloca dos botones a la misma altura y dales el mismo ancho.'
  },
  style: {
    title: 'Editar texto y estilo',
    hint: 'El radio redondea las esquinas. El color y el fondo ayudan a que el texto se lea.',
    instructions: [
      'Selecciona un botón y cambia el texto para indicar qué ocurrirá al pulsarlo.',
      'Elige el tamaño y la alineación del texto. Comprueba que cabe en la pieza.',
      'Ajusta el color, el fondo y el radio. Revisa el contraste en Probar.'
    ],
    question: '¿Qué propiedad redondea las esquinas de un botón?',
    options: ['Radio', 'Alineación'],
    correct: 0,
    explanation: 'El radio modifica las esquinas. La alineación coloca el texto dentro del botón.',
    exercise: 'Diseña un botón principal y otro secundario con el mismo tamaño y fondos distintos.'
  },
  layers: {
    title: 'Ordenar y proteger capas',
    hint: 'El orden decide qué pieza queda delante. El bloqueo evita cambios accidentales.',
    instructions: [
      'Selecciona una capa y cambia su orden para llevarla delante o detrás de otra.',
      'Ocúltala para ver el diseño sin ella. Vuelve a mostrarla si debe aparecer en HTML o SVG.',
      'Bloquea la capa para protegerla y desbloquéala cuando quieras editarla.'
    ],
    question: '¿Cómo proteges un fondo que debe seguir visible al exportar?',
    options: ['Lo oculto', 'Lo bloqueo y lo dejo visible'],
    correct: 1,
    explanation: 'El bloqueo protege la capa. Las capas ocultas se omiten en HTML y SVG.',
    exercise: 'Pon un rectángulo detrás de un título y bloquéalo. Mueve solo el título.'
  },
  repeat: {
    title: 'Duplicar y recuperar cambios',
    hint: 'Duplica una pieza para ensayar una variante. Deshacer y Rehacer te permiten comparar.',
    instructions: [
      'Selecciona una pieza, duplícala y mueve la copia para ver ambas.',
      'Cambia la copia o elimínala si ya no la necesitas.',
      'Usa Deshacer con Ctrl + Z y Rehacer con Ctrl + Y.'
    ],
    question: 'Acabas de eliminar la copia por error. ¿Qué acción la recupera?',
    options: ['Rehacer', 'Deshacer'],
    correct: 1,
    explanation: 'Deshacer revierte la última acción. Rehacer vuelve a aplicarla.',
    exercise: 'Duplica una tarjeta, elimina la copia y recupérala con el teclado.'
  },
  link: {
    title: 'Conectar pantallas',
    hint: 'Define dónde empieza el recorrido y cómo se avanza y se vuelve.',
    instructions: [
      'Selecciona la primera pantalla del recorrido y pulsa Marcar inicio.',
      'Elige un botón y selecciona su Destino. Desactiva Validar campos para volver sin completar un formulario.',
      'Añade un botón de regreso en la segunda pantalla y comprueba ambos enlaces en Probar.'
    ],
    question: 'Puedes ir a Detalle, pero te quedas allí. ¿Qué falta?',
    options: ['Un botón con destino a la pantalla anterior', 'Cambiar el nombre de Detalle'],
    correct: 0,
    explanation: 'Cada botón define un sentido del recorrido. La vuelta necesita su propio enlace.',
    exercise: 'Conecta Inicio, Catálogo y Detalle. Vuelve a Inicio sin reiniciar la prueba.'
  },
  fields: {
    title: 'Probar un formulario',
    hint: 'Usa datos ficticios. El prototipo simula la entrada de datos sin guardarlos.',
    instructions: [
      'Inserta Correo para una dirección electrónica o Campo para texto libre.',
      'Activa Obligatorio si necesitas que la persona complete el dato antes de avanzar.',
      'En Probar o en el HTML, pulsa el botón con el campo vacío y repite con un dato válido.'
    ],
    question: '¿Qué pieza comprueba el formato de una dirección electrónica?',
    options: ['Correo', 'Campo'],
    correct: 0,
    explanation: 'Correo comprueba el formato. Obligatorio indica si se permite dejar el campo vacío.',
    exercise: 'Prueba un correo obligatorio con el campo vacío, luego con hola y al final con hola@example.com.'
  },
  media: {
    title: 'Incluir una imagen',
    hint: 'Elige una imagen local que tengas permiso de usar y describe su contenido relevante.',
    instructions: [
      'Inserta Imagen y selecciona un archivo PNG, JPG o WebP de hasta 1 MiB.',
      'Escribe un texto alternativo que comunique lo importante de la imagen.',
      'Ajusta el ancho y el alto de la capa. Revisa qué parte de la imagen queda visible tras el recorte.'
    ],
    question: '¿Qué texto alternativo ayuda a elegir una habitación?',
    options: ['foto_27.jpg', 'Habitación doble con balcón al jardín'],
    correct: 1,
    explanation: 'La descripción comunica una característica útil de la habitación. El nombre del archivo solo identifica la foto.',
    exercise: 'Coloca una foto en una tarjeta y cambia sus proporciones sin perder de vista el motivo principal.'
  },
  test: {
    title: 'Recorrer el prototipo',
    hint: 'Probar abre la pantalla de inicio para que recorras el diseño como lo haría otra persona.',
    instructions: [
      'Revisa los avisos y comprueba que cada botón tenga un destino.',
      'Pulsa Probar. Recorre las pantallas e intenta volver al inicio con los botones del diseño.',
      'Reinicia la prueba para repetirla o vuelve al editor para hacer cambios.'
    ],
    question: '¿Qué comprueba que una persona puede regresar por sí misma?',
    options: ['Reiniciar la prueba', 'Usar los botones del prototipo hasta volver al inicio'],
    correct: 1,
    explanation: 'Reiniciar te lleva al principio aunque falte un enlace de regreso en el diseño.',
    exercise: 'Recorre el prototipo dos veces. En la segunda vuelta prueba una ruta diferente.'
  },
  save: {
    title: 'Guardar y volver a editar',
    hint: 'El archivo editable conserva todas las pantallas y capas, incluso las ocultas.',
    instructions: [
      'Guarda una copia editable en formato JSON antes de cerrar el estudio.',
      'Para retomarla, pulsa Abrir archivo y selecciona el archivo .json que guardaste.',
      'Comprueba las pantallas y capas recuperadas. El historial de Deshacer y Rehacer dura una sesión.'
    ],
    question: '¿Qué archivo conserva una capa oculta para editarla otro día?',
    options: ['El JSON editable', 'El HTML interactivo'],
    correct: 0,
    explanation: 'La copia editable guarda las capas ocultas. Revísalas antes de compartir el JSON.',
    exercise: 'Oculta un título, guarda una copia editable, ábrela y vuelve a mostrar el título.'
  },
  export: {
    title: 'Entregar el diseño',
    hint: 'El HTML permite probar el recorrido. El SVG muestra una sola pantalla estática.',
    instructions: [
      'Revisa las capas visibles y elige la pantalla que quieres mostrar si vas a crear un SVG.',
      'Abre Exportar y elige HTML para navegar o SVG para obtener una imagen de la pantalla actual.',
      'Abre el archivo descargado y comprueba el resultado antes de compartirlo.'
    ],
    question: '¿Qué formato permite a otra persona pulsar botones y cambiar de pantalla?',
    options: ['SVG', 'HTML'],
    correct: 1,
    explanation: 'El HTML conserva la interacción. El SVG sirve para revisar el aspecto de la pantalla elegida.',
    exercise: 'Exporta el mismo diseño en ambos formatos y compara qué ocurre al pulsar el botón principal.'
  },
  effects: {
    title: 'Aplicar efectos',
    hint: 'Añade sombra, degradado, filtros, fusión o máscara sin perder la pieza original.',
    instructions: [
      'Selecciona una pieza y abre Efectos en Propiedades.',
      'Ajusta un efecto cada vez y comprueba que el texto se siga leyendo.',
      'Usa Quitar efectos para volver al aspecto inicial.'
    ],
    question: '¿Qué pasa con la pieza original al quitar sus efectos?',
    options: ['Vuelve a verse como antes', 'Se elimina del documento'],
    correct: 0,
    explanation: 'Los efectos se guardan como ajustes aparte. La imagen, el texto y los colores no se reescriben.',
    exercise: 'Da a una foto una máscara de arco y una sombra suave. Después quítalas.'
  },
  path: {
    title: 'Editar un trazo',
    hint: 'Un trazo es una línea o una forma con puntos que puedes mover.',
    instructions: [
      'Inserta un Trazo y arrastra sus puntos en el lienzo.',
      'Añade o quita puntos, cambia el grosor y elige si quieres una línea suave.',
      'Activa Cerrar forma para poder darle un fondo.'
    ],
    question: '¿Cómo mueves un punto sin usar el ratón?',
    options: ['Lo elijo en Punto y escribo X e Y', 'Cambio el nombre de la capa'],
    correct: 0,
    explanation: 'Punto X y Punto Y van de 0 a 1000 dentro de la caja de la pieza.',
    exercise: 'Convierte la onda inicial en una montaña con tres puntos y un fondo.'
  },
  several: {
    title: 'Trabajar con varias piezas',
    hint: 'Elige varias piezas para moverlas, alinearlas, repartirlas o darles el mismo estilo.',
    instructions: [
      'Dibuja un recuadro desde una zona vacía del lienzo o pulsa Mayús y haz clic en cada pieza. En la lista de capas funciona igual.',
      'Arrastra una de ellas para mover el conjunto. Las guías se ajustan a bordes y centros cercanos y muestran la distancia en píxeles. Mantén Alt para moverlo sin ajuste.',
      'Usa Alinear, Repartir y Estilo común en Propiedades. Las piezas con candado se conservan y aparecen en un aviso.'
    ],
    question: 'Eliges tres piezas y una tiene candado. ¿Qué ocurre al alinearlas a la izquierda?',
    options: ['Se mueven las tres', 'Se mueven las dos sin candado'],
    correct: 1,
    explanation: 'El candado protege la pieza también en los cambios conjuntos. Un solo Deshacer recupera las demás.',
    exercise: 'Coloca tres botones a distintas alturas, repártelos en vertical y cópialos a otra pantalla.'
  },
  overview: {
    title: 'Ver todas las pantallas',
    hint: 'Revisa el recorrido completo o una pantalla en móvil, tableta y escritorio sin cambiar el diseño.',
    instructions: [
      'Pulsa Panorama y elige una pantalla para abrirla en el lienzo.',
      'Pulsa Tres tamaños para comparar la misma pantalla en móvil, tableta y escritorio.',
      'Si un ajuste te sirve, aplícalo desde Adaptar y revisa la propuesta.'
    ],
    question: '¿Comparar los tres tamaños cambia tu documento?',
    options: ['Sí, crea tres versiones', 'No, solo muestra cómo quedaría'],
    correct: 1,
    explanation: 'La vista calcula los ajustes sin guardarlos. Para usar uno tienes que aplicarlo en Adaptar.',
    exercise: 'Compara una pantalla con formulario y busca el tamaño en el que sus campos quedan más juntos.'
  },
  shortcuts: {
    title: 'Trabajar con el teclado',
    hint: 'Selecciona una capa y sal de los campos de escritura antes de usar los atajos de edición.',
    instructions: [
      'Duplica la capa con Ctrl + D o elimínala con Supr (Delete). Con Ctrl + A eliges todas las piezas visibles.',
      'Pulsa Ctrl + Z para deshacer y Ctrl + Y para rehacer.',
      'Lleva el foco a un control y pulsa F1 para consultar su ayuda.'
    ],
    question: '¿Qué atajo crea otra capa a partir de la selección?',
    options: ['Ctrl + D', 'Ctrl + Y'],
    correct: 0,
    explanation: 'Ctrl + D duplica la capa seleccionada. Ctrl + Y recupera una acción que deshiciste.',
    exercise: 'Duplica una pieza, muévela con las flechas y deshaz el desplazamiento sin usar el ratón.'
  }
} as const;

export type FreeTopic = keyof typeof freeHelp;
