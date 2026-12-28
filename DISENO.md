# Identidad visual de ARCONTE

Rama: `design/identidad-arconte`.

La revisión previa de integración distingue las pruebas del cliente de la calificación pendiente del nuevo instalador.

Esta carpeta es el espacio de revisión visual supervisado por el usuario. Quedaron aprobadas la dirección **Futurismo industrial con el símbolo de Vector** para ARCONTE y la **«F» de cobre con martillo rojo** para FORJA. La validación funcional E1 continúa por separado.

El usuario eligió **explorar alternativas desde cero** y después orientó la identidad del cliente hacia el futurismo. Umbral, Vector y Nexo se conservan en [las primeras propuestas](design/direcciones.html).

## Futurismo industrial

El [prototipo del cliente](design/escritorio.html) abre con esta propuesta. El fondo carbón y el texto hueso forman la superficie de trabajo. El ocre señala la propuesta de cambio y la acción principal. El óxido aparece en la ilustración y distingue el segundo segmento de consumo. El escritorio y el instalador usan el símbolo original de Vector, con los corchetes en hueso y el centro en ocre. Bahnschrift define la marca y los títulos en Windows, con Segoe UI como respaldo y fuente de lectura.

FORJA usa un [monograma angular en cobre](design/forja.svg). Su brazo corto es un martillo en rojo bermellón, con el mango horizontal y una empuñadura roja más oscura que encaja en el asta de la «F». La cabeza es compacta y deja una separación visible bajo el brazo superior. Mantiene el [rótulo de trazos propios](design/forja-wordmark.svg). El símbolo aparece junto a la prueba en entorno aislado dentro de la actividad del encargo de ejemplo. En «Ver marcas y tamaños» se puede comparar con ARCONTE y revisar el monograma a 16, 24 y 32 píxeles.

La dirección parte de tres referencias aportadas por el usuario. Toma el ritmo de maquinaria de la primera, la perspectiva profunda de la segunda y la superposición de planos impresos de la tercera. [La ilustración original](design/futurismo-industrial.webp) se generó con ImageGen integrado y se convirtió a WebP para la maqueta local. Ocupa un plano más amplio en la propuesta de cambio y en el lateral del instalador. En ventanas estrechas pasa a una franja horizontal debajo de la acción principal del escritorio.

La composición toma de *Data terminal* la línea de selección y las cifras tabulares. El encargo y su propuesta pendiente se leen antes que la secuencia de agentes y el consumo. El contraste más bajo entre los pares principales de texto, fondo y acción que se probaron fue 7.93:1. Se comprobó el cambio entre las cuatro direcciones, la revisión simulada y el asistente a 320, 390, 768 y 1440 píxeles en Chrome. El inspector clasifica el texto hueso como «fondo crema», aunque esa muestra corresponde al texto sobre carbón.

<details>
<summary>Instrucción usada para generar la ilustración</summary>

> Generate an original stylized-concept illustration, not an interface, for a desktop software brand direction informed by historical industrial futurism. Attached images are style references only: image 1 = bold ink-block composition and machine rhythm; image 2 = deep architectural diagonals, shadows and structure; image 3 = overlapping colored planes and rough print texture. Invent new composition. Landscape 3:2 edge-to-edge art. A large offset ochre solar disc framed by two staggered charcoal towers and solid ascending viaducts, with rhythmic brick-red structural ribs moving up-right and deep ink-petrol steel shapes below. Industrial future glimpsed through 1920s screenprinted architecture, a precise geometric poster with dramatic axial perspective, intricate yet bold, grain embedded lightly in the pigments like gouache on stock. Keep dominant ground warm near-black #201e1c. Accents muted saffron #e7ad58, rich vermilion #b24d38, dusty bone #d5c5a8, with little dark petroleum #304b49. Strong graphic shapes and concentrated accent colors; screen must look premium and graphic. Focal circle in upper right-center, main architectural mass across center. It will be cropped to a landscape masthead and a tall narrow inset. No lettering, type, numbers, labels, logos, decorative frames, actual objects outside the artwork, neon or shine.

</details>

## Identidades en uso

El estudio permite alternar entre Futurismo industrial, Umbral, Vector y Nexo en el escritorio y el asistente de instalación. Todas comparten la misma tarea, los mismos datos de consumo y la misma propuesta de cambio. El diálogo permite abrir el código y las pruebas, posponer o simular la aprobación. El asistente muestra la bienvenida y conserva las casillas al volver atrás.

El escritorio responde a «¿Qué necesita mi autorización y qué trabajo lo respalda?». La actividad de Codex, Claude Code, FORJA y ARCONTE muestra la secuencia que produjo la propuesta. Los tokens, las cuotas y sus horas de reinicio son datos sintéticos del archivo `design/escritorio.js`. La versión y el diff del diálogo son ejemplos.

Umbral usa papel mineral y una señal terracota. Nexo usa un marco verde tenue y una señal dorada. Ambos siguen la composición *Framed sheet* de la habilidad de diseño. Vector aplica *Data terminal*, con grafito y una línea lima para la selección. Se conservaron las paletas y las marcas de la exploración original. Las dos hojas de estilo se generaron con semilla 441.

La revisión en navegador cubre 390, 768 y 1440 píxeles en las tres identidades. Se comprobaron el contraste de texto y controles principales, el total de tokens, la revisión de código, la aprobación simulada y la conservación de las casillas del asistente. El marco y las vistas se cargan desde archivos locales.

## Recursos aplicados al cliente y al instalador

El cliente de escritorio usa la paleta industrial, la ilustración en Inicio y las marcas aprobadas. FORJA se presenta como capacidad en desarrollo. El asistente NSIS muestra ambas marcas en la bienvenida y usa una cabecera industrial en los pasos siguientes.

Los íconos de Windows de [ARCONTE](build/assets/arconte.ico) y [FORJA](build/assets/forja.ico) contienen tamaños de 16, 24, 32, 48, 64, 128 y 256 píxeles. El ejecutable del cliente, el instalador, el desinstalador y los accesos directos usan el de ARCONTE. El monograma de FORJA se carga en el cliente y en el arte del asistente.

El generador local `npm run assets:win` reproduce los íconos, el panel lateral y la cabecera a partir de las fuentes SVG y la ilustración del repositorio. `npm run package:win` produce la compilación x64 de revisión, pendiente de firma, en `dist/ARCONTE-Setup-x64.exe`.

La comprobación de esta rama abrió el cliente empaquetado con un perfil temporal y verificó la persistencia de una tarea. En el asistente se recorrieron la bienvenida, el destino temporal y las opciones de acceso directo, y se cerró antes de instalar.

## Mesa de trabajo del cliente

La interfaz del cliente sitúa el historial y «Nueva tarea» en la barra izquierda, el editor y la actividad de la tarea en el centro, y el entorno de agentes en un panel plegable. Inicio permite guardar una tarea y abrir las recientes. Tareas reúne la lista completa y una búsqueda por título. Al abrir una tarea, la actividad muestra la fecha real de su guardado local.

La línea ocre de selección, la tipografía y los planos de la ilustración mantienen la identidad industrial. En ventanas estrechas el panel de entorno se apila debajo del contenido. La interfaz utiliza las operaciones existentes para guardar tareas y detectar ejecutables. FORJA aparece como capacidad en desarrollo.
