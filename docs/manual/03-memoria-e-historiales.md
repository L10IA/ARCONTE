# 3. Importar historiales y retomar una conversación

Este recorrido muestra cómo reunir historiales locales de conversaciones en **Organización**, buscar decisiones o contexto previo con citas verificables y corregir asignaciones de proyecto sin alterar los archivos originales.

## Conversar con varios modelos

Abre **Nuevo chat**. Elige el agente y el modelo para el próximo mensaje. Puedes cambiar de modelo entre respuestas. ARCONTE mantiene la conversación en el equipo y muestra qué parte del intercambio reciente propone compartir. Revisa el destinatario y el contenido antes de autorizar.

1. En **Grupo**, añade de dos a seis modelos de Codex y Claude Code. Puedes añadir varios del mismo cliente. **Ver modelos** consulta el catálogo de Codex.
2. Escribe, por ejemplo, `@all Comparen estas dos opciones`. Cada participante recibirá la misma pregunta con el contexto autorizado para ese envío. Cada consulta consume cuota por separado. Revisa cada solicitud. Las preferencias elegidas para Codex solo se añaden a sus envíos.
3. Lee las respuestas en el mismo chat. Si un modelo falla, puedes seguir con los demás. Evita repetir el mensaje grupal para solicitar una única respuesta. Elige ese modelo y omite `@all`.

El contexto incluye hasta cuatro intercambios recientes o las respuestas del último grupo dentro de un límite de 12 KiB. Las respuestas de un modelo pueden formar parte del contexto que autorizas compartir con otro. Al pasar desde un hilo del cliente, **Preparar grupo** abre un borrador en el mismo proyecto y conserva el historial nativo por separado. Para repartir encargos distintos usa **Más → Repartir con @menciones**.

## Comandos y extensiones

Escribe `/` al principio del mensaje. Usa las flechas para elegir, **Enter** para abrir y **Esc** para cerrar el menú. **Ctrl + Enter** inserta un salto de línea.

| Comando | Qué puedes hacer |
| --- | --- |
| `/instrucciones` | Revisar lo que Codex incorpora a tus consultas. |
| `/skills`, `/plugins` | Crear una extensión de texto, configurar su alcance e instalarla en la biblioteca. |
| `/mcp` | Crear una herramienta local o conectar un servidor de terceros por HTTPS. |
| `/nombre` | Abrir una skill, un plugin o una herramienta MCP activos para este chat. |
| `/lienzo`, `/forja` | Abrir el estudio creativo o las capacidades locales. |
| `/proyecto`, `/historial`, `/memoria` | Crear un proyecto, reabrir un chat o revisar los permisos de memoria. |
| `/grupo`, `/delegar`, `/ayuda` | Preparar una pregunta conjunta, encargar una tarea o consultar ayuda local sin gastar tokens. |

Escribe `/` y empieza a teclear el nombre para filtrar la lista. Los comandos propios de ARCONTE conservan sus nombres. Cuando dos extensiones coinciden, verás sufijos como `-2`. Comprueba el nombre y el origen antes de elegir. Un comando desconocido queda en el editor.

Puedes escribir `/resumen extrae las tres decisiones` para abrir la skill o el plugin activo que aparezca como `/resumen`. Revisa el texto y pulsa **Insertar en el borrador**. El envío al modelo es una acción aparte. También puedes abrir el menú en las demás formas de trabajar. Revisa los destinatarios del reparto, especialmente si el texto contiene menciones. Los chats sin proyecto solo incluyen las extensiones de alcance global. Elige `/ayuda` para consultar la guía sin enviar el archivo que hayas adjuntado.

**Emparejar Codex** separa las instrucciones globales disponibles en fragmentos. Revisa la vista previa y marca todas las secciones permitidas, algunas o ninguna. Los fragmentos detectados como privados quedan excluidos. Guarda la selección y pulsa **Conectar Codex** para iniciar sesión con el cliente oficial. ARCONTE prepara su propia carpeta y conserva los archivos originales. Si cambian las instrucciones, revisa de nuevo la selección. Los equipos, las etapas EGM, LIENZO 1.1 y las imágenes también usan esta sesión, sin las secciones elegidas. Conectar la cuenta y aprobar el envío son pasos independientes.

En **Skills y plugins**, elige **Crear skill** o **Crear plugin**. Escribe un nombre, una descripción y las instrucciones. En **Configurar alcance** elige dónde aplicar la extensión. Instalar guarda una copia local inactiva. Abre sus detalles para activarla, editar las instrucciones o revisar su alcance. Las extensiones de instrucciones usan texto o Markdown. Para ejecutar una secuencia de operaciones locales, elige **Código de texto v1** al crear un plugin. Evita incluir datos privados.

Para probar **MCP**, escribe un nombre como `resumen`, una descripción y la plantilla `Informe de {{texto}}.`. Instala el servidor e introduce `Norte` para obtener `Informe de Norte.`. Insertar el resultado en el borrador te permite revisarlo antes de enviarlo. Puedes desactivar, editar o quitar la herramienta. La exportación crea un archivo independiente para Node.js 22 o posterior con transporte stdio. La copia contiene la plantilla en claro y seguirá funcionando aunque retires la herramienta local. Este editor admite una herramienta de texto por servidor y carece de acceso a comandos, archivos y red.

### Revisión antes de instalar

1. Elige qué traer. ARCONTE admite hasta ocho elementos y 48 000 bytes por revisión, incluidos los metadatos. Reduce el lote si excede el límite. El contenido se revisa completo.
2. Elige **Codex** o **Claude Code**. La consulta puede consumir cuota de esa cuenta. La ventana de autorización muestra los datos que recibirá el agente. Cancela si contienen datos privados.
3. El agente evalúa las instrucciones, las plantillas o las definiciones de herramientas sin usar herramientas ni consultar el proyecto. Si falta un dictamen favorable para todo el lote, ARCONTE bloquea la instalación. Tras una evaluación de riesgo bajo, todavía debes confirmar los cambios.
4. Activa las skills y los plugins desde la biblioteca. Una edición, actualización o vuelta a otra versión exige repetir la revisión y deja la copia inactiva. Al cambiar de alcance o recuperar una versión anterior sin revisión vigente, ARCONTE vuelve a pedir la revisión necesaria para activarla.

Para crear un plugin que ejecute operaciones locales sobre texto, consulta [Plugins de texto](10-plugins-de-texto.md). Puedes revisar el programa antes de ejecutarlo.

### Conectar un MCP externo

En `/mcp`, elige **Conectar servidor HTTPS**. Usa la dirección pública de un proveedor de confianza. La consulta del catálogo requiere permiso y permite que el servidor vea tu dirección IP. Selecciona solo las herramientas que necesitas y pulsa **Revisar e instalar**. Comprueba el dominio y los campos de entrada. Las herramientas instaladas quedan disponibles en todos los chats. Puedes quitarlas desde el mismo panel.

Por ejemplo, si instalaste `/diccionario` y admite una sola entrada de texto, escribe `/diccionario fuente`. Para varios campos usa un objeto como `/buscar {"tema":"diseño","limite":3}`. Revisa la dirección, el nombre y los argumentos.

- **Permitir una vez** autoriza solo esta consulta.
- **Permitir siempre** recuerda tu decisión para esta herramienta y versión del servidor en todos los chats y proyectos del perfil. Elígelo solo si confías en el proveedor para las próximas consultas. Tú sigues iniciando cada envío. El proveedor podría conservar los datos.
- Para volver a preguntar, abre `/mcp`, elige **Conectar servidor HTTPS** y pulsa **Revocar permiso** junto a la herramienta. Si cambia la definición o la versión del servidor, vuelve a revisar la herramienta.

El resultado se muestra como texto. Puedes descartarlo o insertarlo en el borrador.

Esta versión admite servidores MCP públicos por HTTPS con Streamable HTTP, sin credenciales ni redirecciones, y herramientas declaradas de lectura con campos simples y respuesta de texto. No instales enlaces privados. El agente inspecciona la definición que publica el proveedor. Su evaluación no garantiza lo que hace el servidor con tus datos. ARCONTE no inicia ejecutables de terceros, scripts ni servicios locales proporcionados por plugins.

## Usar la memoria y revisar el consumo en Chat

1. En **Chat**, comprueba el proyecto que aparece en la cabecera. Abre **Más → Memoria y ahorro** sin salir de tu conversación. También puedes buscar **ahorro de tokens** en **Configuración** y elegir el proyecto por nombre y ruta.
2. Pulsa **Autorizar** solo en las opciones que quieras aplicar automáticamente en ese proyecto. **Evitar repeticiones** elimina copias exactas del contexto compatible. **Compactar el contexto** reduce los fragmentos redundantes hasta el límite que indiques. El límite predeterminado es del 25 % y el máximo del 90 %. Es un límite de recorte, no una previsión de ahorro.
3. Con **Recordar hechos del proyecto**, ARCONTE puede proponer hasta dos hechos relevantes que haya comprobado en la memoria de ese proyecto. Puede aumentar el consumo. Revisa la información y el destinatario antes de aprobar cada envío. Si un dato pertenece a otro proyecto, cancela el envío y revisa su origen en **Organización → Memoria de contexto**.
4. Para desactivar una opción, pulsa **Retirar**. Para cambiar el límite de recorte, retira ese permiso y vuelve a concederlo con el nuevo valor. Si falta la confirmación, usa **Actualizar** para comprobar qué quedó guardado.

Los permisos de memoria son independientes de los de envío y ejecución. Activarlos no cambia de agente ni importa historiales. Las opciones para reutilizar demostraciones y delegar trabajo auxiliar se gestionan por separado en **Otros permisos del proyecto**.

Si el agente recibió una versión compactada de un archivo y propone reemplazar el original, ARCONTE bloquea la sustitución para evitar que se pierda contenido. El archivo de destino queda intacto. Si necesitas reemplazarlo, retira los permisos de **Compactar el contexto** y **Evitar repeticiones**. Revisa la fuente completa antes de autorizar una nueva solicitud.

### Qué información se puede usar

- **Sin proyecto**, se usa solo el contexto de la propia conversación y se pueden reducir repeticiones. Si la respuesta anterior por sí sola supera los 12 KiB, se pueden proponer hasta tres líneas completas relacionadas con tu pregunta, identificadas como extractos. Revisa el contenido antes de enviarlo. Se excluyen las copias importadas y el contexto anterior a un cambio de proyecto.
- **Conversar sin tocar archivos** en un chat guardado en ARCONTE, **Preparar una tarea**, **Repartir con @menciones** y **Repartir en automático** pueden usar los hechos autorizados cuando hay proyecto y se muestra todo el contenido para tu aprobación.
- **Hilos del cliente con proyecto** conservan la continuidad del propio cliente. Solo admiten reducir repeticiones en adjuntos de texto compatibles. No incorporan recuerdos de otros chats ni muestran el desglose de consumo de ARCONTE.
- **Equipos y flujos EGM** pueden compactar documentos de texto compatibles en los pasos que preparan fuentes del proyecto para el agente. En Equipos también se pueden omitir instrucciones ya incluidas en el encargo del autor. La verificación independiente conserva las fuentes originales y las citas. Estos pasos no recuperan otros chats por su cuenta.

En documentos de texto compatibles, como Markdown, TXT, LOG, RST y MDX, **Evitar repeticiones** agrupa líneas largas idénticas consecutivas e indica cuántas veces aparecían. **Compactar el contexto** permite sustituir líneas repetidas por referencias a su posición original. Si autorizas ambas opciones, el límite de recorte se aplica al conjunto de esas sustituciones en cada documento.

### Cómo comprobar una referencia de memoria

Antes de aprobar el envío, lee la ruta del archivo, los fragmentos literales contrastados y el identificador de la revisión de Git que tocó esa ruta. La revisión acredita actividad en el archivo. Por sí sola no demuestra que ese cambio concreto se haya hecho allí. Puedes abrir el archivo del proyecto y buscar el texto citado para comprobar su vigencia.

La memoria aporta referencias, sin reenviar órdenes, resúmenes ni conversaciones importadas en bruto. Si no encuentra hechos pertinentes que pueda comprobar, omite esas referencias. Ninguna referencia concede permiso para ejecutar tareas ni para modificar archivos.

### Cómo interpretar las cifras

En una respuesta compatible, abre **Contexto y consumo**. En una tarea, despliega el informe de cada agente. En **Automático**, **Consumo del plan** corresponde solo al coordinador. La entrada ya incluye los tokens de caché. **Sin dato** significa que el cliente no informó esa cifra. El cambio en bytes describe el tamaño del contexto antes de pasarlo al cliente y no permite deducir cuántos tokens ahorraste.

Si Claude informa de lectura y creación de caché, ambas cifras aparecen por separado y ya están incluidas en la entrada. Una respuesta marcada **Ayuda local** usa cero tokens del proveedor. Las consultas aritméticas sencillas e independientes pueden omitir el historial. Para pedirlo expresamente, empieza con «Sin historial,» antes de tu pregunta. Los adjuntos requieren su propia revisión.

**Ahorro comprobado** cuenta solo las comparaciones registradas que conservaron el resultado al aplicar la técnica. Compara la suma de entrada y salida de las dos ejecuciones. Si la optimizada consumió más, verás cuántos tokens adicionales usó. Un resultado sin equivalencia queda fuera del cálculo. Abrir este apartado no ejecuta pruebas ni consume cuota.

## Importación incremental y solo lectura

1. Abre **Inicio → Trae tu trabajo → Migrar conversaciones y proyectos**. Si cerraste la guía, pulsa **Ver recorrido de bienvenida**. Confirma **Importar historiales** para indexar conversaciones y revisar sus vínculos con proyectos existentes.
2. ARCONTE busca en las ubicaciones habituales de Codex, Claude Code, Antigravity, OpenCode y Gemini CLI. Si moviste un historial, usa **Elegir ubicación manual**, indica su cliente y selecciona los archivos. La búsqueda automática omite carpetas temporales, de Windows, copias de trabajo de Git y [proyectos que quitaste](02-organizar-proyectos.md#quitar-un-proyecto). Puedes añadirlos a mano.
   - Las sugerencias proceden de las carpetas de trabajo de conversaciones sin asignar en el índice local. Una sesión puede tener varias rutas y algunas pueden haber cambiado. También pueden aparecer rutas de importaciones anteriores.
   - Busca por cliente o carpeta. Marca solo las que quieras convertir en proyectos. Pulsa **Ver selección** para comprobar las rutas marcadas en todas las páginas y después **Guardar selección**. Si pulsas **Solo conservar historiales**, el índice se conserva sin crear proyectos.
3. Para actualizar el historial sin registrar proyectos, abre **Organización → Memoria de contexto → Importar historiales locales**.
4. ARCONTE lee los historiales en **modo de solo lectura**:
   - No modifica ni sobrescribe los archivos originales de las sesiones externas.
   - Conserva cursores incrementales para no duplicar mensajes al volver a importar.
   - Ninguna instrucción encontrada dentro de un historial importado adquiere autoridad automática sobre el proyecto ni ejecuta acciones por sí sola.

Cuando eliges un archivo manualmente, ARCONTE actualiza las conversaciones de ese archivo y conserva los vínculos de los demás historiales. Al guardar las carpetas elegidas, revisa los vínculos del índice completo y respeta tus asignaciones manuales.

## De dónde vienen los proyectos al exportar

En **Configuración → Datos y respaldos**, la exportación reúne los registros de **Proyectos** y **Organización**. Las migraciones anteriores podían crear proyectos a partir de carpetas de los historiales. El registro actual puede indicarte dónde está el proyecto, pero no siempre conserva si lo creaste tú o una migración.

Busca por nombre, ruta o identificador en las listas largas. Dos proyectos con la misma carpeta conservan identificadores distintos. Elige uno y revisa su destino. El paquete puede contener conversaciones, tareas y resultados asociados a ese identificador. La carpeta completa queda fuera del paquete. Si escribes una frase de paso, usa **Exportar paquete cifrado**. Revisa el contenido antes de compartirlo.

Antes de importar un paquete, verifica su integridad y revisa la vista previa y la carpeta de destino. Si cambias el paquete, la frase de paso o el destino, tendrás que confirmar de nuevo la importación.

## Actualizar solo los archivos que elijas

La actualización periódica empieza desactivada. Para usarla, abre **Organización → Memoria de contexto → Actualización periódica**, elige el cliente y pulsa **Elegir archivos y activar**. Confirma los archivos de historial en el selector de Windows. Una base de OpenCode puede incluir conversaciones de varios proyectos.

ARCONTE revisa los archivos al seleccionarlos y cada minuto mientras la aplicación siga abierta, incluso minimizada. **Añadir archivos** permite incluir más fuentes. Puedes seguir leyendo una cita mientras se actualiza el índice. Pulsa **Ver historial actualizado** para consultar las novedades cuando te convenga.

**Detener actualización** retira el permiso de todos los archivos. También caduca al salir de ARCONTE. El índice local mantiene los mensajes ya importados. Si solo necesitas actualizar un archivo de la lista, detén la actualización y vuelve a elegirlo. La importación manual y la migración de proyectos siguen disponibles por separado.

## Skills y plugins

1. En la bienvenida, abre **Trae tu trabajo → Migrar skills** o **Migrar plugins**. También puedes usar **Importar skills** e **Importar plugins** desde **Organización → Memoria de contexto**. Ambas entradas abren la misma revisión.
2. Busca un elemento por nombre u origen y revisa sus instrucciones. **Añadir carpeta** permite incorporar una ubicación adicional durante la sesión. Las copias idénticas del mismo contexto aparecen una vez. Una nueva versión de origen se marca como actualización.
3. Elige **En todo ARCONTE**, una combinación de organizaciones y proyectos o **Por asignar**. Una organización incluye sus proyectos actuales y futuros. Confirma la selección para guardar una copia en la biblioteca.
4. En **Configuración → Skills y plugins** activa los elementos que quieras usar. Desde allí también puedes buscar, cambiar el alcance por lote, editar la copia de una skill, volver a una versión anterior o quitarla de la biblioteca. El archivo original permanece en su ubicación. Un proyecto que sale de una organización pierde el acceso heredado en los encargos siguientes.

ARCONTE reconoce skills de Codex, Claude Code, Antigravity y OpenCode, así como carpetas compartidas de Agent Skills. En plugins compatibles se pueden usar las instrucciones Markdown incluidas. La ficha indica qué componentes necesitan el cliente de origen. Un plugin compuesto exclusivamente por un servidor MCP, hooks o código nativo aparece como **Solo catálogo**. Las cuentas y las credenciales se gestionan en su aplicación de origen. [Estructura de plugins de Codex](https://developers.openai.com/plugins/build/plugins) · [Personalizaciones de Antigravity](https://antigravity.google/docs/customization-discovery/) · [Plugins de Claude Code](https://code.claude.com/docs/en/plugins/manifest-reference) · [Plugins de OpenCode](https://opencode.ai/docs/plugins)

Solo las extensiones de instrucciones activas acompañan a los encargos de los agentes de escritorio compatibles y a los equipos que los utilizan. Puedes mencionar una skill por nombre para priorizarla cuando haya muchas disponibles. En el chat de un proyecto, cada agente recibe la lista de las activas y lee entera solo la que necesita. Los obreros por API siguen recibiendo las fuentes que aprobaste para el encargo.

## Buscar por intención, consultar decisiones y reasignar

- **Búsqueda con citas:** escribe una consulta por intención o tema en el buscador de memoria. Los resultados devuelven fragmentos acompañados de su cita identificable (fuente, conversación, mensaje y ubicación) para que puedas comprobar de dónde proviene cada dato.
- **Resumen y filtro de decisiones:** puedes consultar resúmenes por proyecto y filtrar entradas marcadas como decisiones para retomar el hilo antes de iniciar un nuevo encargo.
- **Corrección manual de asociación:** si una conversación importada quedó asociada al proyecto equivocado, reasígnala manualmente al proyecto correcto desde la interfaz. La corrección persiste aunque vuelvas a ejecutar importaciones incrementales posteriores.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Corrección en lenguaje natural (`E2-1`, parcial):** hoy la reasignación es manual desde la interfaz; falta traducir y confirmar peticiones expresadas en lenguaje natural.
- **Enlace por segmentos dentro de una conversación (`E2-2`, sin implementar):** la reasignación opera hoy sobre la conversación completa, no sobre fragmentos aislados hacia distintos proyectos.
- **Contrastar propuestas y hechos con archivos y commits (`E2-3`, parcial en la base):** la clasificación actual distingue propuestas y hechos por patrones de texto; la verificación automática contra archivos y commits reales del repositorio está en desarrollo.
- **Historial dedicado de decisiones (`E2-6`), señales ampliadas (`E2-5`), paquete de contexto por tarea (`E2-4`), perfiles separados Windows/WSL (`E2-7`), sincronización periódica en segundo plano (`E8-3`) y muestra real autorizada (`E2-8`):** permanecen en estado parcial o pendientes de calificación con historiales reales fuera del repositorio.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
