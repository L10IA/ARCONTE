# Chat en vivo con varios agentes

**Estado** — Integrado en `app-v8` el 23 de diciembre de 2026, con las skills y el consumo. Construido en `zona/chat-vivo-1221` y `zona/chat-vivo-skills-1222`. No forma parte de la candidata 1.0.

## Qué es

Una conversación en la que varios agentes de clientes distintos trabajan a la vez sobre el mismo proyecto. Se escribe como en Codex o Claude Code. ARCONTE une el trabajo solo.

Decisiones de producto ya tomadas:

1. **La unión es automática.** Nadie pulsa «Unir».
2. **Los agentes editan LIENZO directamente**, sobre el mismo documento que la persona tiene abierto.
3. **LIENZO 1.1 es la versión pública.** Se abre por omisión. Los documentos de 1.0 siguen en su estudio, a un clic, y no se convierten.
4. La estructura actual de ARCONTE se conserva. El chat en vivo es un modo más del Chat, no otra aplicación.
5. **Los agentes usan las skills activas de la persona.** Reciben una línea de cada una y leen entera solo la que necesitan.
6. **Lo que consume cada agente está a la vista**, con las cifras de su cliente.

## Criterios de aceptación

1. Tres agentes de al menos dos proveedores trabajan a la vez y se ve lo que hace cada uno mientras lo hace.
2. Se puede escribir a uno o detenerlo sin que los demás se interrumpan.
3. Veinte ediciones cruzadas sobre el mismo archivo terminan sin perder ninguna.
4. Quitar el trabajo de un agente conserva el de los demás y el de la persona.
5. Todos los agentes conocen las skills activas sin cargarlas enteras, y la que se pide con `/` la lee quien hace el trabajo.
6. Cada agente muestra los tokens que consumió, también al volver a abrir ARCONTE.

## Copias

Cada agente trabaja en su copia de la carpeta del proyecto. La carpeta de la persona solo la escribe ARCONTE, al unir.

- ARCONTE guarda un **Git privado** por conversación en su carpeta de datos (`vivo/<conversación>/`), junto con las copias y la conversación cifrada. Del `.git` de la persona solo lee sus exclusiones (`.git/info/exclude`) y no escribe nada. Sirve también para carpetas sin Git. Un proyecto puede tener varias conversaciones.
- Todo eso vive hasta que se borra la conversación. Borrarla no cambia la carpeta de la persona, pero lo ya unido deja de poder deshacerse desde ARCONTE.
- Los archivos se guardan **byte a byte**: sin conversión de finales de línea, filtros, ganchos ni configuración ajena, aunque el proyecto los pida en `.gitattributes`.
- Quedan fuera: lo que ignora `.gitignore`, las dependencias y cachés conocidas, los archivos sensibles (`.env`, llaves, credenciales, configuración de agentes), los que arrancan programas al abrir la carpeta con un cliente, los enlaces, los repositorios anidados y los archivos de más de 64 MiB. La sesión dice qué quedó fuera.
- `node_modules` y los entornos de Python se dan a cada copia como **archivos propios**: lo que el agente instale, genere o corrija ahí no cambia los de la persona. Se preparan en segundo plano, de una copia en una, y aparecen de golpe al terminar. A quien empieza sin ellas se le dice, para que no las instale ni dé por fallida una prueba. Los programas de un entorno de Python se rehacen para que usen la copia.
- **Ningún enlace de la copia sale del proyecto.** Lo que se lee dentro de la copia no se pregunta, y por un enlace así se leería otra carpeta. Un paquete del almacén común de pnpm llega también con archivos propios. Uno enlazado desde su carpeta de trabajo (`npm link` o `file:../otro`) llega igual, pero sin su historial ni sus llaves. Cualquier otro enlace hacia fuera no llega, y se dice. También se dice si un enlace lleva a una carpeta del proyecto que la copia no tiene, como las que ignora `.gitignore`.
- Las propias dependencias pueden ser un enlace a otra carpeta, como las de otro árbol de trabajo. Si esa carpeta no se llama como ellas, puede contener algo más: llegan sin historial ni llaves fuera de los paquetes, y si no caben no se dan.
- Lo que guarda la ruta del proyecto original se corrige al copiarlo. Sin eso, un `pnpm test` en la copia reinstalaría todo antes de empezar.
- Cada copia ocupa lo que ocupen esas dependencias. Un minuto después de abrir ARCONTE se retiran las de las conversaciones que no se están usando, salvo donde un agente haya instalado o cambiado algo. La copia las recibe otra vez antes de trabajar o de comprobarse.
- Si las dependencias pasan de una vigésima parte del disco libre, no se copian. Cada paquete de `node_modules` es entonces un acceso al de la persona, y cambiarlo pregunta. Los entornos de Python, `vendor` y los paquetes con enlaces a otras carpetas no se dan, y se dice.
- Un proyecto puede traer servidores MCP para OpenCode o Antigravity. En el chat en vivo no arrancan: ejecutarían programas sin preguntar.
- Si un agente cambia las dependencias del proyecto, ARCONTE lo avisa y no instala nada: ni en la carpeta de la persona ni en las otras copias.
- La copia lleva un Git propio, desechable, para que el agente vea sus diferencias. ARCONTE **nunca ejecuta Git sobre él**: un agente podría cambiar su configuración para que ejecutara un programa con los permisos de ARCONTE.

## Unión

Al terminar el turno de un agente:

1. Se guarda el estado de su copia. Si solo cambiaron los finales de línea de un archivo, se devuelve su estilo original. Un texto en UTF-8 que el agente dejó en otra codificación, como hace Windows PowerShell, vuelve a UTF-8. Lo que no parece texto, o está en la codificación de otro idioma, se queda como lo dejó.
2. Se guarda el estado de la carpeta de la persona. Lo que haya cambiado cuenta como trabajo suyo.
3. Fusión de tres vías entre el punto de partida del agente, la carpeta y su copia.
4. **Sin choque:** la copia del agente recibe el resultado y, si el proyecto tiene comprobación, se ejecuta ahí.
5. Se escriben en la carpeta solo los archivos que cambian, uno a uno y de forma atómica, comprobando antes que siguen como se leyeron. Si alguno cambió, se vuelve al paso 2, hasta ocho veces; después el agente se pausa y se dice. Si uno falla, se devuelven los anteriores.
6. Queda un punto de restauración con autor. Si ARCONTE se cierra a mitad del paso 5, al volver termina la unión y la cuenta. Si entretanto la persona cambió alguno de esos archivos, la deshace y se une otra vez contando con lo suyo.
7. Los agentes que están libres reciben el resultado al empezar su siguiente turno. Los que están trabajando, al unir lo suyo.

Una unión a la vez por conversación. Dos conversaciones del mismo proyecto comparten la carpeta: cada una ve lo que unió la otra como trabajo de la persona. Si la persona escribe a un agente que espera su turno o está en la comprobación, la unión se aplaza al final de su siguiente turno: hablar con él tiene prioridad.

Antes de cambiar una copia, ARCONTE apunta a qué estado devolverla. Si se cierra a mitad, la copia vuelve a ese punto antes de usarse otra vez: el trabajo del agente no se pierde y lo que recibía de otros no pasa por suyo.

Un programa que el agente dejó en marcha, como un servidor, puede retener archivos de su copia. ARCONTE deja lo demás como debe estar y apunta esos: mientras nadie los vuelva a escribir no cuentan como trabajo del agente, y se reponen en cuanto los suelten. El agente recibe igual lo que se le escriba. Unir solo espera si lo nuevo de otros tiene que ir en uno de ellos. Y se dice: a la persona, si algo de lo que descartó sigue ahí; al agente, qué archivos ya no cuentan como suyos y si le falta lo último de los demás.

Una carpeta de la copia que sus permisos no dejan leer, como las que crea otra cuenta de Windows, se queda como está y no detiene nada.

### Choques

Hay choque cuando dos trabajos tocan las mismas líneas. Git da por choque dos casos más que ARCONTE resuelve:

- **Cambios pegados.** Si uno cambió una línea y otro la siguiente, valen las dos.
- **Añadidos en el mismo punto.** Se ponen uno detrás de otro si no comparten ninguna línea y la comprobación pasaba antes. Si con los dos falla, los arregla el agente. Sin comprobación que lo respalde, cuentan como choque.

Lo que hace el agente con un choque:

1. El agente recibe en su copia ambas versiones y el encargo de integrarlas, sin borrar lo de los demás. Dos intentos.
2. Si no lo logra, se detiene y decide la persona viendo las dos versiones. También puede escribirle cómo resolverlo.

Dos casos no preguntan. En un archivo binario se guardan las dos versiones y la del agente recibe otro nombre, como «foto (Claude).png». Si uno borró un archivo que otro cambió, se conserva el cambio.

Si uno movió un archivo a un sitio que otro ya había ocupado, y ese otro cambió el archivo, este se queda también donde estaba, con el cambio, y se dice.

Una base de datos de SQLite o DuckDB son varios archivos, y va entera o no va: lo que deja al lado (`-wal`, `-shm`, `-journal`, `.wal`) nunca llega a la carpeta sin ella, porque junto a la de la persona la cambiaría. Si la cambiaron dos, quedan las dos: la de la carpeta con su nombre y la otra al lado, como «app (Claude).db». Abrirla y cerrarla sin escribir no cuenta para eso. Si uno la movió, lo que otro hizo con ella va al sitio nuevo; si escribieron los dos, quedan ahí las dos. Si el agente movió solo el archivo principal, lo de al lado va con él; si ya había escrito sin eso, o la apartó con un nombre cualquiera o encima de otra, la de antes también se queda. Si se movieron varias iguales y por el nombre no se sabe cuál es cuál, la que alguien cambió se queda donde estaba, y se avisa. Si uno la quitó y el otro la movió, sigue donde está ahora, y también se avisa. Lo que el proyecto ignora junto a la de la persona no sale de su carpeta: si la del agente se mezclara con ello, va al lado.

Dos nombres que para Windows son el mismo, como «Leeme.md» y «LEEME.md», no pueden convivir: no se une nada y se pide a la persona que cambie el suyo. Dos carpetas así sí se juntan, y toman el nombre nuevo.

Mientras tanto la carpeta no cambia y los demás siguen uniendo. El texto de la persona nunca se sobrescribe sin pasar por la fusión.

### Comprobación

- ARCONTE propone una orden según el proyecto (por ejemplo, `npm test`). La persona la aprueba **al empezar la conversación**, y otra vez si la cambia, porque ejecuta código del proyecto y lo que escriban los agentes. Aprobada, ya no pregunta.
- Si ya fallaba antes de la unión, se une y se dice. No se culpa al agente. Si un programa abierto no deja ver cómo estaba antes, el agente lo sabe y puede cerrarlo; si sigue así, decide la persona.
- Si la persona guarda una y otra vez los mismos archivos mientras se comprueba, la unión se prepara y se comprueba de nuevo con lo suyo hasta tres veces. A la siguiente entra sin repetirla, y la tarjeta no dice que se comprobó.
- Si la unión la rompe, el agente recibe el error y lo corrige. Dos intentos. Después queda en espera y se explica.
- Si falla porque a ese agente le falta la parte de otro, y lo ha dicho, no tiene nada que corregir: su trabajo espera en su copia y la pantalla dice a quién. Cuando esa parte llega se une solo, sin gastar cuota, y después el agente completa lo que dejó pendiente, ya con todo en su copia. Si la parte que falta es otra que él mismo tiene en cola, la hace y une las dos. Si quien falta está en pausa, o dos se esperan entre sí, la persona lo ve y puede esperar, unirlo de todos modos o descartarlo. Si lo que hizo antes ya se había unido, un fallo posterior sí es suyo y lo corrige.

### Quitar el trabajo de un agente

Cada unión se puede quitar por separado, o todas las de un agente. Se hace con fusiones inversas, de la última a la primera, así que se conserva lo que otros hicieron después, también en las líneas de al lado. Si alguien trabajó sobre las mismas líneas, o después movió o quitó la misma base de datos, ARCONTE pregunta antes de quitar también lo posterior. Quitar también se puede deshacer.

### Límites que se dicen

- La unión automática es tan segura como la comprobación del proyecto. Sin comprobación, dos cambios compatibles línea a línea pueden no funcionar juntos.
- La comprobación y las órdenes que la persona permite corren con su usuario de Windows: pueden salir de la copia.
- El número de agentes lo limita la memoria del equipo.
- Hace falta tener Git instalado (2.40 o posterior).
- Cada agente ocupa en disco otra copia del proyecto con sus dependencias.
- Las copias no llevan el historial del repositorio de la persona, porque puede contener secretos antiguos.

## Conversación

- **Rondas.** Cada mensaje de la persona abre una ronda y cada paso queda con el mensaje al que responde, aunque llegue después de otro.
- **Un mensaje para todos** se reparte solo. Un agente libre mira el proyecto y propone la división; cada uno recibe su parte con el mensaje original. Si es una sola cosa pequeña, la hace uno, y si es una pregunta contesta cada uno. Lo normal es repartir: la pantalla dice quién reparte y, si uno se queda con todo, también. Si quien reparte no puede seguir o la persona lo quita, reparte otro: el primero que quede libre o, con todos en pausa, el primero que vuelva. Si alguien deja de estar disponible mientras se reparte, su parte la hace quien reparte. Cada parte se une por separado: quien tiene otra en cola une antes la que terminó.
- **Lo que espera a otro.** Si a un agente le falta la parte de un compañero, hace lo demás y deja anotado qué falta. ARCONTE se lo devuelve, una sola vez, cuando los demás acaban. Si alguno está en pausa no se le espera, porque una cuota puede tardar días: se lo devuelve con lo que haya, y otra vez cuando ese agente siga o la persona lo quite. Lo pendiente de un encargo no se olvida al escribir otro mensaje ni al cerrar ARCONTE, y sigue esperando a los compañeros de ese encargo.
- **Detener a uno** no cambia la carpeta. Lo que haya hecho sigue en su copia, sin unir, y se dice. Llega a la carpeta cuando ese agente lo continúa, cuando dice que no le falta nada suyo o cuando la persona lo pide. Que conteste una pregunta sin cambiar nada no lo une. Hasta entonces nadie le pasa la parte de otro. Lo mismo vale para un turno que se cortó, salvo que ese agente sí puede recibirla.
- **Un mensaje para uno** llega solo a ese. Claude Code y Codex lo reciben a mitad del turno. OpenCode y Antigravity no lo admiten: queda en cola y se dice.
- Cada turno empieza con el estado del equipo: quién está en qué y qué archivos cambiaron desde su último turno.
- **Reglas del proyecto.** ARCONTE dice a cada agente si la raíz tiene `AGENTS.md` o `CLAUDE.md`, para que las siga sin gastar un paso, ni un permiso, en buscarlas.
- **Permisos:** al empezar, un aviso de ARCONTE nombra la carpeta, los clientes, las cuentas y los modelos. Leer y editar la copia no pregunta. Los comandos preguntan, salvo tres casos: los que solo leen dentro de la copia, la comprobación aprobada y los que Codex ejecuta dentro de su propio entorno aislado de Windows, que no puede escribir fuera de la copia ni usar la red pero sí leer otros archivos del equipo. El aviso inicial lo dice. Cambiar `.git` también pregunta, porque decide qué se ejecuta después. OpenCode consulta cada edición y ARCONTE acepta las de la copia: mira el archivo al que llevan y no cómo está escrito su nombre. Lo que un agente escribe para justificar una petición se muestra como explicación suya. Se puede permitir una vez, en toda la conversación o negar. En la conversación vale para todo el equipo: en herramientas conocidas, como `npm test`, con cualquier opción que no salga de la copia; en lo demás, solo para esa petición exacta. Al negar, el agente sigue con su encargo sin hacerlo.
- **Qué se pregunta.** La petición se enseña entera: la orden, los archivos de fuera de la copia o la herramienta con sus datos. Las herramientas de LIENZO ya vienen aprobadas. Las de otros servidores que la persona tenga en OpenCode o Antigravity preguntan: esos dos clientes los arrancan al abrirse, y el aviso inicial lo dice. Claude Code y Codex se abren sin ellos. OpenCode las llama desde un programa corto que corre aislado, sin archivos ni otros programas: si con él pide salir a la red o usar un servidor ajeno, se enseña el programa completo.
- **Rutas.** Lo que un agente escribe sobre los archivos de su copia se lee con la ruta del proyecto, y los enlaces, con su línea. Vale para la persona y para los demás agentes, que así no buscan en una copia ajena.
- **Un programa que falla al abrirse** se abre una segunda vez sin preguntar.
- **Lo que traiga el proyecto no arranca programas.** Claude Code, Codex y OpenCode se abren sin la configuración de la carpeta, así que ni `.mcp.json` ni `opencode.json` tienen efecto, los traiga el proyecto o los escriba un agente. En Antigravity no hay forma documentada de apagarla: los archivos con los que arranca programas no llegan a las copias (`packages/core/src/live-paths.ts`) y crearlos se pregunta. Codex daría por fiable cualquier copia en la que se le deja escribir, la apuntaría en la configuración de la persona y cargaría la que hubiera dentro. Por eso ARCONTE la declara no fiable en cada arranque.
- **Aislamiento de Codex.** Usa el que la persona tenga configurado. Si no hay ninguno, como en la sesión de **Emparejar Codex**, o necesita actualizarse, ARCONTE pide el que trae Windows 11, que no necesita permisos de administrador ni deja nada escrito en esa sesión. Existe desde las compilaciones 26100.9278 (24H2) y 26200.9278 (25H2), según la [documentación de Codex](https://learn.chatgpt.com/docs/windows/windows-sandbox), consultada el 23 de diciembre de 2026. Si tampoco está y Codex solo puede leer, el agente se detiene y dice qué falta. Dentro de ese aislamiento algunos programas no funcionan: `whoami`, por ejemplo, termina con error.
- **Cuota agotada o cliente caído:** ese agente se pausa con el motivo y la hora de reinicio si el cliente la da. Los demás siguen y saben quién está en pausa. La pausa continúa al volver a abrir ARCONTE, con lo que ese agente tenía entre manos y lo que se le escribió después: **Reintentar** lo retoma. Si aún no había empezado su parte de un reparto, la hace otro agente de la conversación en cuanto haya uno que pueda, y se dice, salvo que la persona le hubiera escrito a él o que ese turno juntara varios encargos. Si ya había empezado, su parte lo espera, porque lo hecho está en su copia. Nunca se cambia de modelo ni se compra uso.
- **Al volver a abrir ARCONTE** se une lo que ya estaba terminado y se dice qué quedó a medias o esperando a otro. Nadie gasta cuota hasta que la persona retoma la conversación: escribe, reintenta o decide sobre un trabajo. Una unión que necesite arreglo o una decisión vuelve a mostrarla y espera. A quien se cortó a mitad de su parte se le sigue esperando.
- **Reposo.** El programa de un agente se cierra tras quince minutos sin trabajo y vuelve a abrirse, con su conversación, al escribirle.
- **Sin la persona delante.** Los agentes siguen con la ventana minimizada o la sesión de Windows bloqueada, también en LIENZO. Mientras alguno avanza, ARCONTE pide a Windows que no suspenda el equipo por inactividad. Quien solo espera un permiso no cuenta. Si el equipo se suspende por otra causa, se detienen hasta que vuelva.

### Conexión con cada cliente

| | Claude Code | Codex | Antigravity | OpenCode |
|---|---|---|---|---|
| Canal | `-p` con JSON en ambos sentidos | `app-server` | ACP | ACP |
| Mensaje a mitad del turno | Sí | Sí (`turn/steer`) | En cola | En cola |
| Permisos de comandos | Pregunta | Entorno aislado y pregunta | Pregunta | Pregunta, con configuración de ARCONTE |
| Skills instaladas en el cliente | No se cargan | No se cargan | Las ofrece él: no hay forma documentada de apagarlas | No se cargan |
| Cifras de consumo | Por turno | Por petición al modelo | Por turno | Por turno |
| Un proceso por agente | Sí | Sí | Sí | Sí |

Un proceso por agente es lo que hace que detener a uno no afecte a otro.

### Skills

Valen las que la persona activó en **Configuración → Skills y plugins** para ese proyecto, con la misma revisión y el mismo alcance que en el resto de ARCONTE.

- **Una línea por skill.** Cada agente recibe la lista con su primer mensaje, y otra vez solo si cambia o si su cliente perdió la conversación. Ocupa como mucho unos 8000 caracteres: con muchas skills se acortan las descripciones y, si no basta, quedan solo los nombres.
- **Se leen cuando hacen falta**, con `skill_read`, por el mismo puente que las herramientas de LIENZO y sin preguntar. Un documento largo llega en partes de 30 000 caracteres. Si el nombre no existe, la respuesta dice cuáles se parecen.
- **Vale lo que esté activo al leer.** Desactivar una skill la retira al momento, aunque el agente la tenga en su lista.
- **`/nombre`** la pide de forma expresa. El mensaje llega con la indicación de leerla antes de empezar, también a mitad de un turno, y nunca como una orden del propio cliente. Quien reparte un encargo del equipo la nombra en la parte que corresponda, y la lee él mismo si al final contesta o hace el trabajo.
- **Quien reparte las conoce**, para nombrar en cada parte la que encaje sin dictar lo que ella decide. Si la skill y el reparto no coinciden, manda la skill. Si no coincide con lo que pidió la persona, manda la persona.
- **No da permisos.** Lo que una skill pida ejecutar se pregunta como cualquier otra cosa.
- **Solo llegan sus textos.** ARCONTE no guarda los programas ni las plantillas que la acompañen, y al leerla se dice.
- **Las instaladas en cada cliente no se cargan**, para que valga lo que la persona aprobó aquí y para no pagarlas en cada petición. En un equipo con unas 400 instaladas, el 22 de diciembre de 2026, contestar un mensaje trivial pasó en OpenCode de 84 648 tokens a 28 825, y en Codex de 24 688 a 13 148. En Codex el ajuste está en su arranque común (`argsFor`, en `packages/agents/src/codex-app-server.ts`), así que vale también fuera de este chat: en el chat directo, donde el mismo mensaje pasó de 22 127 tokens a 10 587, y en los equipos, EGM, LIENZO, FORJA y la creación de imágenes, que no depende de esa lista.

### Consumo

- Cada tarjeta dice los tokens que gastó ese agente con ese mensaje. Su menú suma los de la conversación: entrada, qué parte salió de la caché, salida y total. Se guarda con ella.
- Las cifras son las del cliente y cuentan todas sus peticiones al modelo, también las de repartir y corregir. Un agente que da muchos pasos vuelve a enviar su contexto en cada uno: por eso la entrada crece deprisa y casi toda sale de la caché.
- Si un cliente no da cifras, se dice. ARCONTE no las estima, ni las convierte en dinero o en porcentaje de cuota.

## LIENZO

El documento que manda es el que la persona tiene abierto en LIENZO 1.1. El proceso principal solo lleva y trae: nunca decide sobre el diseño. ARCONTE da a los agentes cuatro herramientas por el puente MCP que ya usa FORJA.

| Herramienta | Para qué |
|---|---|
| `lienzo_read` | Leer pantallas y capas, qué mira la persona, qué tiene elegido y los avisos de la revisión |
| `lienzo_look` | Recibir la imagen de una pantalla |
| `lienzo_edit` | Añadir, cambiar, quitar, ordenar, copiar y alinear capas; añadir, cambiar, copiar y quitar pantallas; poner título |
| `lienzo_new` | Empezar un diseño en blanco, solo si lo abierto es el ejemplo sin tocar o está vacío |

- Cada cambio de un agente tiene autor y se aplica al momento, sin ventana de aceptar.
- **La unidad es el dato, no la capa.** Si la persona mueve un botón mientras un agente cambia su color, valen las dos cosas. Si coinciden en el mismo dato, gana la persona y el agente recibe el motivo. El nombre, el tamaño y la pantalla inicial del diseño siguen la misma regla.
- Un agente solo pisa lo que ya leyó. Si otro lo cambió después, se conserva y se le dice.
- Las capas con candado y los datos vinculados siguen protegidos.
- **Ctrl+Z de la persona recorre solo sus cambios.** Los de los agentes se entretejen en cada paso de su historial y no se pierden al deshacer.
- Los de cada agente se retiran desde su mensaje, y se pueden volver a poner. Se conserva lo que alguien cambió después. De una pantalla que hizo él y que otros ya usan salen sus piezas, y ella se queda.
- El nombre del agente aparece en las piezas que toca mientras trabaja. Si trabaja en otra pantalla, un aviso lleva hasta ella.
- Los agentes no mueven a la persona de su pantalla. Solo si mira una vacía que no eligió, y no está usando el estudio, se le enseña lo primero que dibujen.
- Quien empieza un diseño le pone nombre a su primera pantalla. Los agentes que llegan mientras sigue en él añaden la suya, y no lo reemplazan aunque todavía esté vacío.
- El equipo se abre junto al diseño con **Trabajar en equipo**. Lo que se escribe ahí avisa al agente de que se habla del diseño.
- Si la persona no está en LIENZO, el estudio se abre en segundo plano para que el agente trabaje. **Ver** lleva al resultado.

Límites: LIENZO tiene un proyecto abierto a la vez. Si la persona mira otro, el agente recibe la explicación y sigue con lo demás. Tras reiniciar ARCONTE se pueden deshacer desde el chat los cambios de diseño más recientes, hasta unos 4 MiB por conversación.

## Pantalla

El modo **En equipo** del Chat. Una columna por agente o un solo **Hilo**. Cada tarjeta muestra qué hace, sus pasos, lo que unió, los tokens que gastó y un campo para escribirle. Lleva el logo del modelo con que se respondió a ese mensaje, el último si fueron varios, aunque después el agente use otro; si no consta, el de su cliente. En el cuadro de escribir, `@` elige a un agente y `/` una skill. Si `/` va en mitad de una frase, Enter envía el mensaje, salvo que la persona haya marcado antes una opción con las flechas. Lo que espera respuesta se reúne encima del cuadro de escribir. **Cambios** muestra qué hay en la carpeta, qué sigue en las copias y qué archivos no ven los agentes. El diseño se comprobó entre 720 y 1920 px de ancho, en claro y en oscuro. Junto a LIENZO, en una ventana estrecha se ve el diseño o el equipo; un botón cambia de uno a otro y un punto avisa si alguien espera respuesta.

Los atajos del estudio solo actúan cuando la persona trabaja en él: Supr o Ctrl+Z en el chat no tocan el diseño.

## Piezas

| Pieza | Archivo |
|---|---|
| Contrato con la pantalla | `packages/contracts/src/live-chat.ts` |
| Copias, unión y restauración | `packages/core/src/live-copies.ts` |
| Dependencias de las copias | `packages/core/src/live-dependencies.ts` |
| Sesión: reparto, turnos, choques, comprobación | `packages/core/src/live-session.ts` |
| Lo que se dice a los agentes | `packages/core/src/live-prompts.ts` |
| Skills: lista, búsqueda y lectura | `packages/core/src/live-skills.ts` |
| Qué órdenes preguntan | `packages/core/src/live-permissions.ts` |
| Qué archivos no llegan a los agentes | `packages/core/src/live-paths.ts` |
| Conversaciones de todos los proyectos | `packages/core/src/live-chat-service.ts` |
| Conectores | `packages/agents/src/live-{claude,codex,acp}.ts` |
| Herramientas de ARCONTE para los agentes | `packages/agents/src/live-tools.ts` |
| Diseño: cambios por dato, fusión e inversas | `packages/core/src/lienzo-11-live.ts` |
| Diseño: herramientas de los agentes | `packages/core/src/lienzo-11-agent.ts` |
| Diseño: historial de la persona con cambios ajenos | `packages/core/src/lienzo-11-desk.ts` |
| Proceso principal | `apps/desktop/src/main/governance/live-chat.ts` y `apps/desktop/src/main/lienzo-11/live.ts` |
| Pantalla | `apps/desktop/src/renderer/live-chat/` y `apps/desktop/src/renderer/lienzo-11/live-hands.tsx` |

## Fuera de este tramo

- Adjuntar archivos o imágenes en la conversación.
- Dar a los agentes los programas y las plantillas que acompañan a una skill.
- **Evitar repeticiones** y **Compactar el contexto**: actúan sobre los documentos y la memoria que ARCONTE adjunta, y en este chat no adjunta ninguno.
- Incluir las conversaciones en los respaldos de ARCONTE: dependen de copias del proyecto que pueden pesar gigas.
- Avisos de Windows o de la Barra cuando un agente pide permiso con la ventana oculta.
- Instalar dependencias por la persona.
- Impedir que Codex lea fuera de su copia. Sus perfiles de permisos lo permiten, pero están en beta y no se aplican si la configuración de la persona fija `sandbox_mode` ([documentación de Codex](https://learn.chatgpt.com/docs/permissions), consultada el 22 de diciembre de 2026).
- Convertir proyectos de LIENZO 1.0 a 1.1.

La decisión sobre las copias está en el [ADR 0015](../adr/0015-union-automatica-de-agentes.md).
