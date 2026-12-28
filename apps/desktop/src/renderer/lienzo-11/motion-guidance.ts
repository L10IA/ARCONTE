export const motionHelp={
  motion:{
    title:'Animar una pieza',hint:'Da movimiento a una pieza sin cambiar su diseño en reposo.',
    instructions:['Abre Animar y elige la pieza. Parte de un movimiento incluido o descríbelo con una frase.',
      'Ajusta cuándo ocurre, su duración y sus fotogramas. Pulsa Reproducir a velocidad normal y lenta.',
      'Lee los avisos de rendimiento y pulsa Aplicar a la pieza. Puedes deshacerlo.'],
    question:'¿Qué ve una persona que reduce el movimiento en su equipo?',options:['La pieza quieta, como en el diseño','La pieza desaparece'],correct:0,
    explanation:'La entrega desactiva las animaciones para esa persona y conserva todo el contenido.',
    exercise:'Haz que un título suba al entrar y comprueba el resultado con movimiento reducido.'
  },
  motionText:{
    title:'Describir un movimiento',hint:'Escribe qué debe pasar, cuándo y cuánto debe durar.',
    instructions:['Usa un verbo como aparecer, subir, girar, rebotar o latir.','Añade el momento, por ejemplo al pulsar, y la duración en milisegundos o segundos.',
      'Pulsa Preparar movimiento y corrige los valores antes de aplicarlo.'],
    question:'¿Qué frase describe mejor una entrada breve?',options:['Que aparezca desde abajo en 400 ms','Que quede más bonito'],correct:0,
    explanation:'La frase indica movimiento, dirección y duración. El intérprete funciona en tu equipo y no adivina gustos.',
    exercise:'Describe un latido lento al pasar el puntero y compara sus fotogramas.'
  },
  timeline:{
    title:'Usar la línea de tiempo',hint:'Cada fotograma guarda la postura de la pieza en un momento.',
    instructions:['Mueve Momento hasta donde quieras cambiar la postura y pulsa Añadir fotograma.','Elige un número de la línea y ajusta posición, escala, giro u opacidad.',
      'Deja el último fotograma como está. Representa el diseño.'],
    question:'¿Por qué no se puede editar el último fotograma?',options:['Porque es el diseño en reposo','Porque falta memoria'],correct:0,
    explanation:'Así la pieza termina siempre donde la colocaste, también sin animación.',
    exercise:'Añade un fotograma a mitad de un movimiento y haz que la pieza crezca un poco.'
  },
  easing:{
    title:'Ajustar la aceleración',hint:'La curva decide cómo se reparte el movimiento en el tiempo.',
    instructions:['Elige Suave, Acelerar, Frenar o Muelle.','Compara la curva. Una línea más inclinada indica mayor velocidad.',
      'En Muelle, sube la amortiguación para que rebote menos.'],
    question:'Un muelle oscila demasiado. ¿Qué valor aumentas?',options:['Amortiguación','Repeticiones'],correct:0,
    explanation:'La amortiguación frena la oscilación. Repetir vuelve a empezar el movimiento.',
    exercise:'Compara la misma entrada con Lineal y con Frenar a velocidad lenta.'
  },
  motionLibrary:{
    title:'Reutilizar movimientos',hint:'Guarda un movimiento con nombre para usarlo en otras piezas del documento.',
    instructions:['Prepara un movimiento y abre Biblioteca del documento.','Escribe un nombre y guárdalo. Viaja con el editable.',
      'En otra pieza, elígelo en Partir de y pulsa Aplicar a la pieza.'],
    question:'Cambias un movimiento guardado. ¿Qué ocurre en las piezas que ya lo usan?',options:['Conservan su copia hasta que lo apliques otra vez','Cambian todas al instante'],correct:0,
    explanation:'Cada pieza guarda su propio movimiento. Así una prueba no altera otras pantallas.',
    exercise:'Guarda una entrada y aplícala a dos botones.'
  },
  transition:{
    title:'Transición entre pantallas',hint:'Elige cómo aparece una pantalla al llegar a ella.',
    instructions:['Abre Animar y elige Pantalla.','Selecciona la pantalla, la transición y una duración breve.',
      'Prueba el recorrido en Probar. La transición se entrega en HTML y React.'],
    question:'¿Dónde compruebas una transición completa?',options:['En Probar, siguiendo un botón','En la imagen PNG'],correct:0,
    explanation:'Una imagen es un instante fijo. Probar recorre las pantallas con sus botones.',
    exercise:'Usa Deslizar en una pantalla de detalle y recórrela de ida y vuelta.'
  },
  parts:{
    title:'Componentes del documento',hint:'Reúne piezas iguales y actualiza su aspecto a la vez.',
    instructions:['Abre Componentes y revisa las repeticiones encontradas.','Ponle un nombre y pulsa Crear componente.',
      'Cambia una copia en el lienzo, elígela como referencia y revisa la actualización.'],
    question:'Actualizas las copias de una tarjeta. ¿Qué pasa con sus textos?',options:['Cada copia conserva el suyo','Todos pasan a ser iguales'],correct:0,
    explanation:'Se copian el aspecto y las medidas. El contenido, el destino y los candados son de cada copia.',
    exercise:'Duplica una tarjeta con un botón, crea el componente y cambia su fondo en las dos copias.'
  },
  marks:{
    title:'Editar con marcas',hint:'Dibuja sobre la pantalla lo que quieres cambiar y confirma cada lectura.',
    instructions:['Abre Marcar y elige Editar con marcas.','Tacha, rodea o traza una línea desde una pieza.',
      'Comprueba la acción de cada trazo y pulsa Revisar marcas.'],
    question:'Un trazo se interpretó mal. ¿Qué haces?',options:['Elijo otra acción o lo quito','Aplico y lo corrijo después'],correct:0,
    explanation:'La lectura es una propuesta. Nada cambia hasta que aplicas la revisión.',
    exercise:'Mueve un botón con una línea y oculta una forma con un tachado.'
  },
  vector:{
    title:'Dibujar un trazo vectorial',hint:'Convierte un dibujo en una capa con puntos, grosor y color editables.',
    instructions:['Abre Marcar y elige Trazo vectorial, o inserta un Trazo.','Dibuja y añade la capa al documento.',
      'Selecciónala para mover sus puntos, suavizarla o cerrarla.'],
    question:'¿Qué necesita un trazo para mostrar un fondo?',options:['Que la forma esté cerrada','Que tenga texto'],correct:0,
    explanation:'El relleno ocupa el interior de una forma cerrada. Una línea abierta solo tiene contorno.',
    exercise:'Dibuja un contorno, ciérralo y cambia su fondo.'
  },
};
