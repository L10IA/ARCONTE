# 8. Ejecutar un flujo y revisar la entrega coordinada

Este recorrido explica cómo crear flujos a partir de plantillas, revisar mapas de impacto, trabajar con **LIENZO** / **Estudio visual** y comprobar coherencia en entregas coordinadas entre repositorios.

## Plantillas, flujo EGM y avance por etapas

Puedes trabajar los flujos en dos lugares según tu necesidad:

- En **FORJA → Plantillas de flujo y comparación**, para explorar plantillas reutilizables y comparar variantes entre proyectos.
- En **Proyectos → Producción y calidad → Flujos activos e impacto**, para operar los flujos ligados a un proyecto concreto.

### Confirmar la planificación antes de continuar

1. En **FORJA → Plantillas de flujo y comparación**, abre **Crear plantilla personalizada**. Elige los agentes, deja marcada **Exigir aprobación humana tras la planificación** y guarda la plantilla.
2. En **Proyectos → Producción y calidad → Flujos activos e impacto**, selecciona la plantilla y lee el aviso. La plantilla inicial permite pasar a implementación al completar la planificación. Si quieres confirmarla por separado, selecciona la que acabas de guardar. Pulsa **Crear flujo**.
3. En **Plan para revisión** escribe el alcance y cómo comprobar el resultado. El borrador es temporal. **Completar** registra el texto. Vuelve a leerlo antes de **Confirmar plan y habilitar el siguiente paso**. Si la versión cambió, la etapa sigue bloqueada. Pulsa **Actualizar**, revisa el plan y confirma solo si estás de acuerdo. Si hay dudas, deja el plan pendiente. Estos controles registran el avance manual y mantienen los permisos existentes.
4. El flujo EGM se gestiona desde su propia tarjeta de revisión, con proveedores y modelos por función. Comprueba el mapa de impacto y compara los cambios antes de aceptarlos.

### Revisar el reparto de un equipo

En **Producción y calidad → Colaboración y decisiones** selecciona la tarea y una [plantilla de equipo](04-encargos-permisos-y-tareas.md#repartir-un-objetivo-en-paralelo). Describe el objetivo y escribe los criterios. Pulsa **Preparar plan de equipo**. Compara los puestos de la plantilla con los agentes y modelos que recibirán las consultas. Si entra un respaldo, revisa el motivo.

Con un cliente local como coordinador, ARCONTE prepara el reparto. Si elegiste un modelo por API para coordinar, puedes autorizar una consulta aparte para que proponga cómo dividir el trabajo. Revisa qué recibirá cada participante, los archivos, los permisos y la entrega esperada. Puedes cancelar o elegir **Autorizar el reparto y lanzar equipo**. Al final, un cliente independiente verifica los resultados y tú decides si los aceptas.

## Trabajar en LIENZO 1.1

En **LIENZO**, elige el proyecto. Se abre LIENZO 1.1 con tu último diseño o con un ejemplo. Pulsa **Nuevo** para empezar en blanco. Para retomar los recorridos de Maqueta y Prototipo de este capítulo, pulsa **LIENZO 1.0**, arriba a la derecha. ARCONTE recuerda la elección para ese proyecto. Tus documentos de 1.0 se conservan por separado y no se convierten al formato nuevo.

### Diseñar junto a tus agentes

1. Pulsa **Trabajar con agentes**. La conversación se abre junto al diseño. Si ya tienes una del proyecto, continúa ahí. Si no, elige quién participa y describe la pantalla que quieres.
2. Sigue diseñando mientras trabajan. El nombre de cada agente aparece en las piezas que cambia. Si trabaja en otra pantalla, un aviso te lleva hasta ella.
3. Pide ajustes con tus palabras. **Pedir a un agente**, sobre el diseño, deja escrito de qué pantalla y qué pieza hablas. «Este botón, más grande» se entiende: el agente sabe qué pantalla miras y qué pieza tienes elegida.
4. Si coincides con un agente en un mismo dato, se conserva el tuyo y él se entera. Las piezas con candado solo las cambias tú.
5. **Deshacer**, en el estudio, recorre solo tus cambios. Para retirar los de un agente, usa **Deshacer** en su mensaje. Se conserva lo que alguien haya cambiado después, y también una pantalla suya si otros ya la usan.

Es la misma conversación que en el chat del proyecto: **Abrir en el chat** la lleva a toda la ventana. Desde el chat, escribe `/lienzo` y lo que quieres, o abre **Más → Diseñar en LIENZO**. Si pides un diseño sin salir del chat, LIENZO trabaja en segundo plano y **Ver** te lleva al resultado. Cada agente envía el diseño a su proveedor y usa la cuota de su cuenta. LIENZO trabaja con un proyecto a la vez: si miras otro, el agente te pedirá que cambies.

### Guardar y recuperar el diseño

1. Selecciona una capa desbloqueada, cambia su texto y comprueba el resultado. **Deshacer** revierte el cambio.
2. Abre **Proyecto** y pulsa **Agregar al proyecto**. En las siguientes ediciones usa **Guardar nueva versión**. Guarda antes de abrir otro documento, ya que abrirlo retira la copia de recuperación.
3. Si interrumpes el trabajo, espera a ver **Copia protegida**. El equipo conserva las dos últimas copias locales cifradas. Al volver, LIENZO abre la copia válida más reciente como diseño independiente. Guárdala en **Proyecto** para conservarla. Los mensajes, permisos, propuestas pendientes e historial quedan fuera de la copia.

Si aparece un aviso, abre **Recuperación** y pulsa **Reintentar copia** si está disponible. También puedes usar **Guardar editable** y comprobar la descarga antes de salir.

### Elegir entre una copia y los archivos del proyecto

- **Código → Editar HTML** abre una copia. Elige una página, edita un elemento y pulsa **Revisar cambio**, **Aplicar a la copia** y **Descargar copia**. El original queda intacto.
- **Código → Proyecto** permite modificar archivos reales de React o HTML. LIENZO lee el código sin ejecutar la aplicación, así que la vista puede diferir de la aplicación en marcha. Elige una pantalla y una pieza. Comprueba el archivo y la línea. Si el estilo se comparte con otras pantallas, revisa dónde se usa antes de marcar **Cambiar todas**. En **Bloqueos** puedes proteger textos o estilos.

Pulsa **Añadir a la propuesta** y **Revisar propuesta**. Desmarca lo que quieras dejar fuera. Comprueba la vista y las diferencias de cada archivo antes de confirmar la escritura. Para recuperar la versión anterior, abre **Cambios escritos** y elige **Restaurar**. Si alguien editó el archivo después, revisa el historial del proyecto para conservar su trabajo.

### Encargar un cambio con presupuesto y revisión

1. Selecciona una capa visible y desbloqueada. Pulsa **Más**, si aparece, y abre **Equipo**. En **Código → Proyecto** también puedes encargar una pieza con valores que se puedan editar por separado. Prueba con «Acorta el texto del botón y mejora el contraste».
2. Si guardaste reglas en **Preferencias**, marca solo las que quieras compartir en **Reglas para este encargo**. Comprueba el objetivo, los valores y las reglas antes de enviar. Cada participante recibe también las respuestas de los pasos anteriores.
3. Elige quién dirige, quién crea y quién revisa. La revisión independiente requiere un modelo distinto del que crea. En **Presupuesto del proyecto** comprueba que los límites total y por cliente y modelo alcancen para los tres turnos. Cada solicitud enviada cuenta aunque la detengas. El proveedor determina el costo.
4. Autoriza cada envío por separado. Puedes pausar entre turnos o detener el encargo. Si la revisión es favorable, examina la propuesta y confirma si quieres aplicarla a la capa. Para cambios de código, revisa las diferencias y elige qué escribir en los archivos.

## LIENZO, Estudio visual y entrega coordinada

Los siguientes recorridos de Maqueta y Prototipo corresponden a **LIENZO 1.0**.

- En **LIENZO**, elige un proyecto, escribe el nombre y pulsa **Crear documento**. Para empezar otro, selecciona **Nuevo documento…** en la lista de documentos.
- Para modificar la maqueta con un agente, elige un marco o una capa desbloqueada y abre **Chat de LIENZO**. Prueba con «Ensánchalo a 320 píxeles y usa un azul oscuro». Comprueba los datos en **Revisar lo que se enviará**, autoriza compartir la selección y envía el mensaje.
- Compara los valores actuales con los propuestos. Pulsa **Aplicar cambios** o **Descartar**. Si la versión o la selección cambió, pide otra propuesta. **Deshacer** revierte la edición. Cada consulta comparte la selección de ese momento. Las pistas de video y el código se editan desde sus propias herramientas.
- En **Maqueta**, elige un marco de destino. Usa **Marco** para añadir otro tamaño y las herramientas de la barra para insertar formas, botones, texto o imágenes. Pulsa **Esc** para cerrar un menú o cancelar un arrastre.
- Arrastra una capa o selecciónala en **Capas** y escribe su posición con **X** e **Y**. En el inspector puedes cambiar las dimensiones, los colores de las formas y el tamaño del texto. Confirma las cifras con **Intro** o al salir del campo. **Deshacer** revierte un movimiento completo.
- Usa **−** y **+** para cambiar el zoom. Pulsa el porcentaje para ver la maqueta al 100 % y **Ajustar** para volver a encuadrar el marco. El zoom es local y no crea revisiones del documento.
- Abre **Código y vista previa de maqueta** para revisar el resultado por marco y formato. En **Video**, elige una pista, escribe la etiqueta y la duración y pulsa **Añadir clip**. El clip se añade al final de la pista elegida.
- En **Imágenes y galería** puedes revisar versiones de una imagen y sus anotaciones. El Estudio visual permite verificar contraste y accesibilidad. Al usar conectores externos, comprueba qué vas a enviar y si el servicio tiene un costo.
- **Entrega coordinada (`F` / `E7-4` y `E7-6`):** en **Calidad y restauración** puedes definir filas de entregables esperados (ruta relativa, versión esperada y **SHA-256**) para comprobar la coherencia entre código, contenido, imágenes e instrucciones y generar conjuntos compatibles entre repositorios.

## Practicar en LIENZO

Con **Empezar** puedes preparar un documento de práctica y añadir un marco de acceso. Selecciona el título, cambia **Texto** en Propiedades y pulsa Tab para guardar. Abre Prototipo, comprueba el contraste del kit y crea el prototipo. Revisa **Leer los elementos y sus destinos** y elige **Guardar diseño local**. Para trabajar con un agente durante esta práctica debes pulsar **Consultar modelos para esta propuesta** y revisar el envío.

Elige **Probar en móvil**. Pulsa **Entrar** sin rellenar los campos y comprueba los avisos. Con **Reabrir prototipo** verifica que el título sigue en su sitio. Las demás prácticas aparecen en **Más prácticas de LIENZO**. En las anotaciones de imágenes puedes mover el marcador con las flechas y confirmar su posición con Intro o Espacio.

## Del primer marco a un prototipo navegable

1. En **Maqueta**, abre un documento y elige **Acceso** en **Insertar maqueta**. Se añade un marco nuevo. Puedes mover cada capa o cambiar su texto. Selecciona el marco que quieres convertir.
2. Pulsa **Abrir Prototipo** y elige **Kit de marca**. Elige el nombre, los colores, las tipografías, el redondeo y el estilo de los botones. Puedes importar un logotipo PNG, JPEG o WebP de hasta 8 MiB y 12 megapíxeles. **Guardar kit de marca** lo aplica a los prototipos del proyecto. Cada elemento puede tener colores propios.
3. Elige **Crear prototipo**. Comprueba qué pantalla se añadirá y ponle un nombre al prototipo. Para usar un agente, ajusta el mensaje, abre **Revisar lo que se enviará**, elige cliente y modelo y autoriza la selección. Pulsa **Crear con agente**. Compara la propuesta y elige **Aplicar cambios** o **Descartar**. Si prefieres trabajar sin enviar nada, **Guardar diseño local** utiliza la composición que se ve a la izquierda. Al guardar se verifican las imágenes.
4. Usa **Volver a la maqueta**. Crea otro documento en el mismo proyecto y añade **Panel**. Abre **Prototipo**, selecciona el prototipo anterior y comprueba la pantalla de origen. Pulsa **Integrar en prototipo existente**. La propuesta ofrece conectar el primer botón disponible de cada pantalla, conservando los enlaces anteriores. Comprueba las conexiones antes de confirmar. Si ese marco ya se integró, usa **Editar pantalla existente**.
5. En **Editar**, selecciona un botón y asigna su destino en **Ir a**. Pulsa **Guardar cambios**. Para cambiar la función de una capa, usa **Función**. Para pedir al agente un ajuste de texto o aspecto, selecciona un elemento, abre **Chat de LIENZO** y revisa la propuesta antes de aplicarla.
6. En **Vista previa** prueba el formulario con un correo ficticio y una clave de prueba de al menos ocho caracteres. Verifica los mensajes de error y el recorrido entre pantallas. El formulario sirve para simular la interacción y limpia los datos al navegar. La autenticación de una aplicación real requiere un servicio propio.
7. Alterna **Escritorio** y **Móvil**. **Abrir vista aislada** inicia el recorrido desde la pantalla inicial del prototipo. **Código del prototipo** contiene todas las pantallas y la navegación en un único HTML. **Código y vista previa de maqueta** corresponde al documento de origen.
8. En **Prototipo**, **Deshacer** y **Rehacer** recorren los cambios de todos los prototipos y de la marca del proyecto. El historial conserva hasta 50 cambios, con un máximo de 16 MiB. Guarda antes de cerrar la aplicación. Los borradores de esta sesión se conservan en memoria mientras cambias de vista. Si una imagen deja de coincidir con la versión guardada, vuelve a elegir el activo correcto.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Editor visual y despacho automático de flujos (`E7-2`, parcial):** actualmente las plantillas DAG se instancian y avanzan mediante **aprobación manual por etapa**; aún faltan el editor visual completo de flujos y el despacho automático por etapa.
- **Comparación paralela real (`E7-1`, parcial):** el ejecutor predeterminado en producción genera comparaciones deterministas sin aislar ramas reales ni ejecutar simultáneamente a los proveedores externos.
- **Ensayo previo en copia aislada con QA (`E7-3`, sin implementar):** falta la ejecución automática de una propuesta en una copia antes de aplicarla al proyecto.
- **Corridas vivas con cuentas reales (`EGM`, `E7-5` y `E7-4`, parciales / probados con dobles):** las pruebas actuales acreditan la persistencia, roles, generación de imagen y verificación SHA-256 con ejecutores simulados o en repositorios sintéticos; resta completar la calificación viva con múltiples cuentas reales y repositorios en flujo completo.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
