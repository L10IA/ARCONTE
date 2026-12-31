# 1. Instalar y abrir ARCONTE por primera vez

Este recorrido describe cómo instalar ARCONTE Desktop en Windows, completar los primeros pasos desde la interfaz gráfica y comprobar el estado real de tus clientes de agentes sin usar la terminal.

## Instalación por usuario y conservación de datos

1. Ejecuta el instalador de Windows (`ARCONTE-Setup-x64.exe`). La instalación se realiza en tu perfil de usuario sin exigir permisos de administrador.
2. En **Accesos directos y barra**, elige si quieres la barra superior para Windows. La primera vez está desmarcada. Desktop funciona por sí solo. Al instalar la barra puedes abrirla desde Desktop para recibir avisos y revisar permisos. El inicio con Windows se configura por separado.
3. Para agregarla o retirarla, sal de la barra y de ARCONTE, ejecuta el instalador de nuevo y cambia la casilla. Puedes usar la misma versión. Al actualizar, el instalador conserva la elección anterior. Si retiras la barra, también quita su propia entrada de inicio con Windows.
4. ARCONTE conserva por defecto las tareas, proyectos, conversaciones y configuración al actualizar o desinstalar. Revisa cualquier opción de eliminación de datos antes de confirmarla.
5. Abre **ARCONTE** desde el menú Inicio o el acceso directo del escritorio. Si ya hay una ventana abierta, el bloqueo de instancia única evita duplicar procesos sobre los mismos almacenes locales.

## Mantener ARCONTE actualizado

La primera vez, ARCONTE pregunta si quieres que busque versiones nuevas. Si aceptas, consulta GitHub una vez al día. GitHub ve tu dirección IP y no recibe nada de tus proyectos. Puedes cambiarlo en **Configuración → Actualizaciones**, donde también está **Buscar ahora**.

1. Cuando hay una versión nueva, aparece un aviso con **Actualizar**, **Ver novedades** y **Más tarde**. Nada se instala sin que lo pulses.
2. Al pulsar **Actualizar**, ARCONTE descarga el instalador, comprueba que sea el publicado, guarda una copia de seguridad de sus datos y se cierra. Las conversaciones en equipo no entran en esa copia. El instalador no las toca.
3. Si hay agentes trabajando, ARCONTE no se cierra. Espera a que terminen y pulsa **Instalar**.
4. El instalador se abre en pantalla. Si otros programas usan ARCONTE por MCP, te pedirá cerrarlos.
5. Al volver a abrir, ARCONTE dice si la actualización terminó. Si no, puedes reintentar o ir a la página de descarga.

Windows puede avisar del instalador o bloquearlo, porque todavía no lleva firma digital. Si lo bloquea, sigues con tu versión.

## Primer arranque en el chat

ARCONTE abre el **chat** con **Primeros pasos**: conecta un agente con su botón, elige una carpeta y escribe lo que necesitas. Con un agente basta. Al elegir la carpeta se abre su chat, donde el agente puede leer, escribir y ejecutar en su propia copia. Con **Sin proyecto** solo conversas. Para volver a una conversación, púlsala en la barra lateral o abre **Historial**.

Para añadir otra carpeta, abre el selector de proyecto y pulsa **Añadir un proyecto**. Con **Ordenar proyectos** puedes ocultar, renombrar o fijar los que ya tienes.

En una ventana estrecha, pulsa **Menú** para ver las secciones. En **Inicio** encontrarás **Tu espacio de trabajo** y la guía de bienvenida.

1. **Recorrido de seis pasos (`Cómo funciona ARCONTE`).** La guía se muestra la primera vez que entras en Inicio. Puedes abrir un módulo y volver al mismo paso. En una ventana estrecha, el selector **Elegir paso del recorrido** permite saltar a cualquier paso. Usa **Cerrar guía** para salir antes o **Finalizar recorrido** al terminar. Puedes abrirla de nuevo desde Inicio con **Ver recorrido de bienvenida**.
   - **Bienvenida** ofrece tres caminos. **Preguntar a un modelo** y **Delegar a un agente** abren el chat. **Anotar una tarea** guarda un pendiente en tu equipo. Al volver a Inicio puedes retomar el mismo paso.
   - **Primer encargo** muestra el estado de cada agente y te deja conectar su cuenta ahí mismo. Desde ahí puedes abrir el chat, Conexiones o Equipo.
   - En **Trae tu trabajo**, pulsa **Migrar conversaciones y proyectos** y confirma con **Importar historiales**. ARCONTE crea un índice local de las conversaciones de Codex, Claude Code, Antigravity, OpenCode y Gemini CLI que reconoce. Si encuentra carpetas, revisa las sugerencias y marca las que quieras registrar. Pulsa **Guardar selección** o **Solo conservar historiales**. Si moviste archivos, usa **Elegir ubicación manual**. Puedes revisar los vínculos en **Organización → Memoria de contexto**.
   - En **Trae tu trabajo**, **Migrar skills** y **Migrar plugins** abren la revisión de extensiones. Puedes elegir qué importar y dónde usarlo, cerrar con **Listo** e importar la otra categoría antes de continuar. [Uso de la biblioteca](03-memoria-e-historiales.md#skills-y-plugins)
   - **LIENZO y FORJA** te lleva al estudio creativo o al taller de capacidades. Revisa qué datos reciben los conectores y si generan cargos antes de usarlos.
   - **Permisos** explica cómo revisar una solicitud, autorizar una sola vez o rechazarla. Puedes anotar una duda en el Chat lateral sin enviarla al agente.
   - **Continuidad** muestra dónde encontrar acuerdos y entregas. Desde ahí puedes abrir Organización, consultar respaldos y configurar el Puente local de la Barra ARCONTE.

## Aprender dentro de cada producto

Debajo de Recientes encontrarás **LIENZO** en azul y **FORJA** en rojo. En ventanas estrechas están en la cabecera. En cada producto puedes elegir **Empezar** o **Ahora no**. La decisión es independiente para cada guía.

- En [LIENZO](08-flujos-y-entregas-coordinadas.md) diseñarás una pantalla, la conectarás con otra y probarás el recorrido.
- En [FORJA](07-capacidades-en-forja.md) practicarás con una ficha de conversión de CSV a JSON y comprobarás qué falta para probar la herramienta.

Pulsa **Pausar** o **Esc** con el foco en la guía. Usa **Retomar** para continuar. Si la ocultaste, abre **Ayuda → Guía de este producto**. Tras completarla, **Repetir guía** te permite volver al principio. El avance recuerda el paso y el estado. Al regresar, comprueba el proyecto seleccionado y guarda el trabajo por separado. Si no hay almacenamiento local disponible, un aviso explica que el avance se conservará solo durante la sesión.

## Aspecto, Barra ARCONTE y tareas locales

- **Aspecto:** en la barra superior derecha, elige `Según Windows`, `Claro` u `Oscuro`. En modo `Según Windows`, la interfaz sigue el tema claro/oscuro y los colores de alto contraste de Windows.
- **Barra ARCONTE** conecta el escritorio con la franja superior de Windows. Si la Barra ya está abierta por su cuenta, elige **Conectar con ARCONTE**. Abre **Actividad** para responder en el mismo chat o decidir un permiso. La campana y **Ctrl+Alt+N** muestran los avisos. Consulta [Avisos y permisos de la Barra](09-vigilar-avisos-y-apagado.md).
- **Nueva tarea local:** escribe un título en el formulario **Nueva tarea local** y pulsa **Guardar tarea**. Las tareas quedan guardadas localmente en SQLite y puedes abrirlas, marcarlas como completadas, renombrarlas, buscarlas o eliminarlas desde **Tareas locales**.
- Abre **Ayuda** en la barra superior para ver los pasos y atajos de la sección actual. Despliega **Consultar las 9 guías rápidas** para leer sus resúmenes y pulsa **Escape** para cerrar la ayuda.

## Si Codex está conectado y el encargo no empieza

Un perfil de Codex puede incluir instrucciones globales en un archivo `AGENTS.md` fuera de la carpeta que elegiste. Si el cliente informa que usará esas instrucciones externas, ARCONTE detiene el encargo sin enviarlo. El inicio de sesión puede seguir activo.

Abre el chat y pulsa **Emparejar Codex** en la cabecera. Elige qué instrucciones quieres compartir, guarda la selección y conecta tu cuenta. ARCONTE usará esa sesión de Codex en el chat, los equipos, las etapas EGM, LIENZO 1.1 y las imágenes. Tu perfil habitual queda intacto. Las instrucciones que elijas solo acompañan a los mensajes del chat.

Si después cambias tu archivo de instrucciones, ARCONTE detiene los encargos de Codex hasta que revises la selección. Consulta [Comandos y extensiones](03-memoria-e-historiales.md#comandos-y-extensiones). Evita copiar credenciales entre perfiles o ampliar los permisos del proyecto para resolver el aviso.

## Si Windows muestra un aviso al instalar

ARCONTE 1.0 no lleva firma digital y SmartScreen puede indicar «Windows protegió su PC». Antes de continuar, [compara la huella de la descarga](../CODE_SIGNING_POLICY.md#comprobar-una-descarga) con la publicada. Si coincide, pulsa **Más información** y **Ejecutar de todas formas**. Si no coincide, borra el archivo. No desactives ninguna protección de Windows.

## Alcance actual y funciones parciales o pendientes

ARCONTE no inicia sesión por ti en Claude Code, Codex ni otros clientes. Hazlo en cada uno con tu cuenta. Los [límites conocidos](../releases/1.0.0.md#límites-conocidos) están en las notas de la versión.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
