# 4. Encargar trabajo, revisar permisos y retomar una tarea

Puedes [empezar por el chat](#hablar-directamente-con-un-modelo), [reunir a varios agentes](#trabajar-con-varios-agentes-en-un-mismo-chat), delegar una tarea o repartir el trabajo con menciones. Usa **Proyectos** para revisar la actividad de una carpeta y **Organización** para agrupar varios proyectos.

## Conectar un proyecto y enviar un encargo

1. En la barra lateral izquierda, pulsa **Proyectos**.
2. Selecciona un proyecto existente o registra una carpeta real de tu equipo con un nombre claro.
3. Elige el cliente con el que quieres trabajar (`Antigravity`, `Codex`, `Claude Code` o los clientes de turno único configurados) y comprueba el estado de conexión y modelo confirmado.
4. Escribe tu instrucción en el cuadro de encargo y envíala con el botón correspondiente o con la tecla `Enter`.
5. Si el agente necesita aclaraciones antes de continuar, mostrará un **formulario interactivo** estructurado dentro de la conversación para que respondas sin ambigüedad.

En **Actividad de los agentes** puedes ver el último trabajo de Antigravity, Codex y Claude Code en el proyecto elegido. Comprueba el estado de cada uno antes de cambiar de agente. Si otro encargo directo ocupa la carpeta, revisa su progreso y espera a que termine.

## Trabajar con varios agentes en un mismo chat

En el **chat**, elige un proyecto y escribe lo que necesitas. Empieza un agente y puedes añadir más, hasta ocho entre Claude Code, Codex, Antigravity y OpenCode, incluso varios del mismo cliente con modelos distintos.

1. Describe lo que quieres. Debajo, elige el agente y su modelo, o pulsa **Añadir agente**. Si uno no está conectado, verás ahí el botón para iniciar sesión. Con varios, el primero de la lista reparte el trabajo entre todos.
2. Abre **Comprobar los cambios antes de unirlos** si quieres revisar la orden que comprueba cada unión. Si el proyecto tiene pruebas, ARCONTE propone la suya. Déjala vacía para unir sin comprobar.
3. Pulsa **Empezar** y revisa quién participa y qué podrá hacer sin volver a preguntarte. Los archivos con claves, como `.env`, y los que arrancan programas al abrir la carpeta no se copian. **Cambios** muestra cuáles quedaron fuera.
4. Sigue el trabajo de cada agente en su columna, o elige **Hilo** para leerlo todo seguido. Para hablar con uno, escribe en su tarjeta o usa `@` con su nombre. Claude Code y Codex leen tu mensaje en su siguiente paso. Antigravity y OpenCode, al terminar lo que hacen.
5. Decide los permisos que te pidan. **Permitir en esta conversación** vale para todo el equipo. **Siempre en este proyecto** también evita la pregunta en las próximas conversaciones de esa carpeta. Puedes retirarlo en **Más → Memoria y ahorro**. Si el botón nombra la orden, como `npm test`, la cubre con cualquier opción que no salga de la copia. Si no, solo cubre esa petición exacta.

**Tus skills.** Los agentes conocen las que tengas activas para ese proyecto en **Configuración → Skills y plugins** y leen la que encaje con su parte. Para pedir una en concreto, escribe `/` y elígela. Si escribes su nombre a mitad de una frase, elígela con las flechas, **Tab** o el ratón: sin elegir ninguna, **Enter** envía el mensaje. Una skill no da permisos: lo que indique ejecutar te lo preguntan igual. Solo llegan sus textos, sin los programas ni las plantillas que la acompañen. Claude Code, Codex y OpenCode no usan aquí las que tengas instaladas en ellos. Antigravity puede usar las suyas.

**Cuánto consume cada uno.** Junto al tiempo de cada respuesta verás los tokens que gastó, si su cliente los indica. El menú de cada agente suma los de toda la conversación. Lo que figura en caché ya se había enviado antes y también cuenta en la entrada.

**Cómo se une el trabajo.** Cada agente edita su propia copia del proyecto y sigue las reglas de `AGENTS.md` y `CLAUDE.md`, si los tienes en la carpeta principal. Al terminar, ARCONTE junta sus cambios con lo que haya en tu carpeta, los comprueba en la copia y los une. Si dos agentes cambiaron las mismas líneas, el último en llegar integra ambas versiones. Si no lo consigue, el agente se detiene y tú eliges con cuál quedarte. Si detienes a un agente, lo que haya cambiado se queda en su copia hasta que lo continúe o pulses **Unir ahora**.

**Cómo volver atrás.** Pulsa **Deshacer** en cualquier unión para retirarla sin perder lo que hicieron los demás. Si alguien trabajó después sobre esas mismas líneas, ARCONTE te pregunta antes de retirar también lo posterior. En **Cambios** puedes ver cada archivo. **Quitar de mi carpeta todo lo suyo**, en el menú de un agente, retira todo su trabajo.

**Qué queda fuera de la copia.** Las órdenes que permites y la comprobación usan tu cuenta de Windows, así que pueden tocar otras carpetas. Codex ejecuta órdenes en su espacio protegido sin preguntarte: no escribe fuera de su copia ni usa la red, pero puede leer otros archivos de tu equipo. Si hay algo que no deba ver, trabaja con otro cliente.

**Si uno necesita la parte de otro.** Hace lo demás y espera. Verás a quién espera junto a su nombre. Cuando esa parte llega, completa la suya y ARCONTE la une.

**Si un agente se queda sin cuota.** Los demás siguen trabajando. Si aún no había empezado su parte, la hace otro del equipo. Si ya la tenía a medias, el aviso dice cuándo vuelve su cuota, si su cliente lo indica, y **Reintentar** retoma lo que hacía, aunque entretanto hayas cerrado ARCONTE. Si no quieres esperar, escribe a otro agente para que la haga.

**Si te alejas del equipo.** Puedes minimizar ARCONTE o bloquear Windows mientras trabajan. ARCONTE evita que el equipo se suspenda por inactividad mientras algún agente avanza, pero no mientras espera tu permiso. Si cierras la tapa o lo suspendes tú, los agentes se detienen. Al volver, pulsa **Reintentar** en los que hayan quedado en pausa. Si cierras ARCONTE, al abrirlo de nuevo se une lo que ya estaba terminado y lo demás espera en las copias. Nadie gasta cuota hasta que escribas en la conversación o pulses **Reintentar**.

Ten en cuenta que cada agente abre su propio programa y consume la cuota de su cuenta. Su copia ocupa disco hasta que borras la conversación. Una comprobación solo encuentra los fallos que tus pruebas cubren. Si un agente añade una dependencia, ARCONTE lo avisa y tú la instalas. Esta conversación todavía no admite archivos adjuntos y no entra en los respaldos de **Datos y respaldos**. Lo que ya se unió está en tu carpeta.

## Repartir un objetivo en paralelo

Puedes empezar con un agente. Si una tarea se presta a varias lecturas independientes, abre **Equipo** en la configuración y duplica **Equipo base**. Edita la copia para elegir quién coordina, quién investiga cada parte y quién la revisa. Los 2 a 8 frentes de una plantilla son partes del trabajo. Puedes asignar varias al mismo cliente. Reserva la verificación para un cliente distinto de todos los autores, aunque uses modelos diferentes.

1. En el proyecto, abre **Producción y calidad → Colaboración y decisiones → Ejecución coordinada en equipo**.
2. Elige la tarea, el objetivo, los archivos y los criterios que deberá comprobar el verificador. Pulsa **Preparar plan de equipo**. Puedes cancelarlo antes de autorizar las consultas.
3. Revisa los destinatarios, los modelos y los permisos efectivos. Por ejemplo, en **Equipo base** dos sesiones de Codex analizan en paralelo la estructura y los riesgos. Claude Code coordina y verifica ambos informes. Cada consulta puede consumir cuota. Si falta un puesto compatible, ajusta la plantilla antes de continuar.
4. Si un cliente dejó de estar disponible, revisa la conexión y pulsa **Volver a comprobar los agentes**. Una segunda opinión opcional que falle durante la revisión queda identificada en el informe.

**Qué puede hacer cada agente.** Investigar fuentes, revisar un informe y verificar los resultados son funciones distintas. ARCONTE comprueba si el cliente admite la función asignada al preparar el plan y antes de ejecutarla. También lo hace al reintentar. Si el cliente pierde esa capacidad, revisa el aviso y prepara otro reparto. Un plan guardado no autoriza cambiar de destinatario en segundo plano.

Antigravity sigue disponible bajo tu supervisión en **Proyectos** y en el **chat**. Puede leer archivos accesibles al proceso, incluso fuera del proyecto. En **Equipos** y en la revisión EGM recibe solo el texto que apruebas, en un perfil temporal sin la carpeta del proyecto. ARCONTE detiene el turno si Antigravity intenta usar una herramienta. Ese límite depende de la configuración del cliente oficial y no equivale a un aislamiento de Windows. **Equipo base** no usa Antigravity. Para darle un puesto, duplica la plantilla y elígelo en la copia. Usa tu sesión de Antigravity y puede consumir su cuota.

Si tu sesión ofrece un modelo Gemini con la etiqueta **Orchestrator**, puedes pedirle que organice el trabajo dentro de la conversación. Para repartir encargos entre agentes, configura el equipo. Otros modelos compatibles también pueden coordinar. Consulta [cómo se propone y autoriza el reparto](08-flujos-y-entregas-coordinadas.md#revisar-el-reparto-de-un-equipo).

## Revisar permisos explícitos y diferencias

En **Proyectos**, cuando Claude Code puede solicitar imágenes, el diálogo lo indica y la autorización solo cubre ese turno. La generación conserva sus propios permisos y puede consumir cuota. Para limitar el encargo a texto, elige Claude Code en **Más → Conversar sin tocar archivos**. Un permiso anterior para conversar por texto no autoriza el uso de la herramienta de imágenes.

ARCONTE no aprueba en silencio las operaciones sensibles que requieren autorización:

1. Cuando una sesión solicita permiso (lectura, edición, ejecución o acceso), el encargo pasa al estado **Espera tu permiso**.
2. Revisa la operación solicitada, las rutas afectadas y, cuando el cliente proporciona contenido previo y nuevo, la vista de diferencias **Antes / Después**.
3. Elige explícitamente una respuesta: **Permitir esta vez**, **Permitir de forma persistente**, **Rechazar esta vez** o **Rechazar de forma persistente**.
4. Si deniegas o interrumpes el turno, tu borrador de texto se conserva para que puedas ajustar la instrucción.

## Hablar directamente con un modelo

ARCONTE abre el **chat**. Pulsa **Nuevo chat** para empezar otra conversación en el mismo proyecto. Si solo quieres preguntar, sin que nadie cambie archivos, usa **Sin proyecto** o, dentro de un proyecto, **Más → Conversar sin tocar archivos**.

### Empezar sin carpeta

Deja **Sin proyecto**, elige Codex o Claude Code y escribe una pregunta. Revisa el agente, el modelo y el texto antes de autorizar el envío. Para dar continuidad a la conversación, ARCONTE puede incluir hasta cuatro intercambios recientes del mismo contexto. Si cambias de agente, revisa también qué mensajes anteriores vas a compartir.

### Trabajar con una carpeta

1. Selecciona un proyecto, abre **Más → Conversar sin tocar archivos** y escribe tu pregunta. Para añadir una carpeta nueva, pulsa **Añadir un proyecto** en el selector. Elige o crea una carpeta en el selector de Windows y confirma el nombre. También puedes abrir el chat desde **Proyectos**. Si preguntas «¿De qué trata el proyecto?», puedes elegir un documento como README.md o preguntar sin archivos.
2. Elige un cliente configurado y un modelo debajo del mensaje. Cuando aparezca el botón **+**, puedes adjuntar un archivo de texto del proyecto. Comprueba el nombre antes de enviar. El cliente puede recibir las instrucciones y extensiones autorizadas del proyecto.
3. Pulsa **Enviar** o **Enter**. Para escribir otra línea sin enviar usa **Ctrl + Enter** o **Mayús + Enter**. Si necesitas detener la respuesta, usa **Cancelar**. Revisa el mensaje conservado antes de reintentarlo.
4. En un chat local, ARCONTE te permite revisar los mensajes recientes antes de compartirlos. Cuando uses el cliente del proyecto y aparezca **Guardar hilo en Codex**, márcalo al empezar si quieres conservar ese hilo en Codex. Claude Code puede continuar una sesión identificada. Las consultas de DeepSeek a través de OpenCode son independientes. Comprueba el aviso sobre el campo de escritura.
5. Para pedir cambios, pulsa **Volver al chat del proyecto** y escribe tu objetivo. En un chat sin proyecto, **Trabajar en una carpeta** lleva tu texto al chat de la carpeta que elijas, sin enviarlo.

### Elegir el esfuerzo

Abre **Esfuerzo** junto al modelo. En **Preparar una tarea**, **Repartir con @menciones** y **Repartir en automático**, despliega **Modelos** y elige el nivel para cada agente. **Según el cliente** deja la decisión a la herramienta, que puede conservar el nivel anterior al reanudar una sesión. Un nivel alto puede consumir más tiempo y cuota.

ARCONTE recuerda tu preferencia para cada proyecto, cliente y modelo. **Sin proyecto** tiene preferencias propias. Codex comprueba el nivel con su catálogo antes del envío. Claude Code puede aplicar los límites de tu cuenta. En Antigravity y Gemini, el selector aparece si la sesión ofrece opciones de razonamiento y confirma el modelo. El ajuste se comparte con Proyectos.

### Evitar la pregunta en los envíos de texto

En el diálogo de envío, revisa el destino y elige **Permitir siempre** si no quieres que vuelva a preguntarte. Vale para ese agente, con esa cuenta y en ese proyecto (o en los chats sin proyecto), con cualquier modelo y con los archivos y recuerdos que añadas tú.

Para volver a recibir la pregunta abre **Chat → Más → Memoria y ahorro → Envíos sin confirmación** y pulsa **Retirar permiso de envío**. También puedes revisar los permisos en **Política**. Si prefieres decidir cada vez, elige **Enviar una vez**.

El permiso de envío no autoriza a cambiar archivos ni a ejecutar órdenes: eso se aprueba aparte. Si cambia la cuenta, el destino o la carpeta, o el cliente no identifica la cuenta, ARCONTE volverá a preguntar o detendrá el envío.

En el campo del mensaje, **Enter** ejecuta la acción del botón principal. Al delegar, prepara el reparto o abre la revisión de la solicitud. Los permisos siguen vigentes. Si una mención admite varias interpretaciones, elige antes si quieres delegar o conservar el texto.

### Encontrar o mover un chat

En **Historial**, busca una frase, filtra los **Favoritos** o agrupa las conversaciones **Por proyecto**. Los chats locales se guardan cifrados en el perfil de este equipo. Lo que escribes sin enviar también se guarda cifrado: vuelve al abrir ARCONTE y te acompaña si cambias de cliente o de modelo. En **Conversaciones de los agentes** elige el proyecto para consultar registros anteriores que conserve ARCONTE. Abrirlos no envía mensajes.

Para cambiar de carpeta, pulsa **Mover chat** o escribe «Mueve este chat al proyecto Atlas». Confirma el destino. El historial local sigue visible y el próximo envío empieza sin el contexto anterior. Los archivos, adjuntos y permisos se quedan en su proyecto de origen. Al importar una conversación de Codex o Claude Code se copian hasta veinte intercambios completos visibles y el original se conserva en el historial del agente.

Si se interrumpe un envío, pulsa **Consultar estado**. Cuando el envío siga sin aparecer, comprueba el historial del cliente. **Recuperar texto sin enviar** te permite editar el borrador y volver a elegir un archivo. Revisa si ya se ejecutó la consulta antes de enviarla de nuevo.

### Usar Gemini desde Antigravity

1. Elige **Gemini · Antigravity** para ver las variantes de Gemini o **Antigravity** para ver el catálogo completo. Ambas opciones usan la sesión de Antigravity. La detección de Gemini CLI es independiente.
2. Si se muestra **Conectar Antigravity**, verifica primero la carpeta. Antigravity puede leer archivos con los permisos del proceso. La conexión y el envío pasan por los controles del proyecto. Conectar no envía tu borrador.
3. Elige una variante que ofrezca la sesión y espera la confirmación. El modelo se comparte con **Proyectos**. Si no aparece ninguna variante de Gemini, revisa el catálogo completo o tu acceso en Antigravity.
4. Escribe el mensaje y pulsa **Enviar**. El primer envío crea una tarea, y los siguientes continúan ese hilo. Si vuelves más tarde, usa **Recuperar sesión** antes de continuar cuando la aplicación lo indique. El historial local por sí mismo no garantiza que el proveedor pueda reanudar una sesión.

### Llevar una nota a otra conversación

Elige **Resumen para otro chat**, escribe las conclusiones que quieres trasladar y pulsa **Copiar resumen**. El texto queda en el portapapeles del sistema. Cerrar el cuadro borra ese borrador. En el otro chat comprueba el proyecto y el cliente, pega la nota, revísala y decide si la envías. Los adjuntos, el historial y los permisos se quedan en el chat de origen.

## Interrumpir, reanudar y usar el Chat lateral

- **Reanudación tras cierre o caída:** las sesiones y envíos durables conservan su identidad en disco; al reabrir ARCONTE verás el aviso de recuperación cuando una tarea tenga sesión previa lista para retomar, y podrás revisar los archivos generados en el panel de resultados o abrirlos en **Encuadre**.
- **Chat lateral (solo lectura):** abre el panel derecho **Entorno** (botón en la barra superior) y cambia a la pestaña **Chat lateral**. Ahí puedes fijar un rango de líneas de un archivo del proyecto con huella **SHA-256** para consultar dudas sin modificar el código ni el plan. Si una consulta deriva en un pendiente real, solo crea una tarea local cuando tú lo confirmas explícitamente.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Contrato común entre proveedores (`E3-1`, parcial):** el flujo de permisos interactivos y sesiones persistentes opera con ACP; Codex y Claude Code conservan diferencias según su adaptador de cliente.
- **Delegación real entre agentes y despacho completo (`E3-3`, `E3-4`, `E3-9`, parciales):** la infraestructura de broker, despacho durable e identidad por contexto está implementada, pero falta acreditar recorridos completos en vivo con cuentas reales en un entorno que imponga el alcance concedido.
- **Contención de archivos, procesos hijos y red a nivel sistema (`E3-5`, sin implementar):** las decisiones del broker sobre rutas aún no imponen un aislamiento del sistema operativo sobre procesos hijos ni destinos de red (pendiente de `E0-5`).
- **Conciliación exacta de tokens/cuota (`E3-7`, parcial) y paridad con clientes nativos (`E3-8`, sin implementar):** pendientes de medición y cotejo con cuentas reales.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
