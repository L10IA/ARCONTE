# 9. Vigilar el trabajo, recibir un aviso y armar o cancelar el apagado

Este recorrido cubre la vigilancia de fuentes, los respaldos portables, los atajos y el sistema de **Apagado automático con drenaje** tanto desde la ventana de **Configuración** como desde la bandeja del sistema de Windows.

## Vigilancia de fuentes, cuota y respaldos en Configuración

Abre **Configuración** en la barra lateral izquierda. Sus siete categorías agrupan las herramientas de control diario:

- **Apariencia y accesibilidad:** tema, escala y preferencias de lectura y movimiento reducido.
- **Modelos y suscripciones:** cliente inicial preferido, modelos predeterminados y comprobación de sesiones locales.
- **Privacidad y seguridad:** políticas de permisos (con simulador de concesión o revocación `F5` que no altera permisos reales), perfiles por proyecto y diagnóstico de seguridad.
- **Datos y respaldos:**
  - **Carpeta de datos locales:** abre la ubicación local de tus proyectos, respaldos y preferencias.
  - **Punto de control por cuota y continuidad:** configura el umbral de pausa preventiva si utilizas suscripciones declaradas, y crea o restaura respaldos locales verificados.
  - **Respaldos portables cifrados (`E8-2`):** exporta e importa continuidad depurada confirmando explícitamente antes de sobrescribir.
  - **Paquete de soporte revisable (`X-13`):** previsualiza los registros acotados con redacción de secretos antes de aprobar su exportación.
- **Barra ARCONTE y atajos:** abre o cierra la Barra ARCONTE, sincroniza su tema y consulta los atajos globales (`Ctrl + Shift + A` para traer ARCONTE al frente, `Ctrl + K` para buscar, `Enter` para enviar y `Ctrl + Enter` para insertar un salto de línea en Chat y Proyectos, `Escape` en Encuadre y `Ctrl + Alt + Espacio` / `Ctrl + Alt + V` en Barra ARCONTE).
- **Integraciones:** reúne la comprobación de clientes CLI y sesión local, conexiones de proveedores del usuario, intercambio opcional con Arconte Hub (`E8-4`), estado de puentes MCP, diagnóstico y reparación autorizada de integraciones (`E8-1`), notas sobre agenda local `.ics` (en Barra ARCONTE) y **Apagado automático con drenaje (E9-4)**.
- En **Equipo**, duplica una plantilla y asigna los puestos compatibles con tus clientes o conexiones por API. Para verificar, elige un cliente de solo lectura independiente de quienes investigan.
- **Vigilancia de fuentes (`F3`):** desde **Entregables** en cada proyecto puedes vigilar archivos fuente (como tablas o documentos clave) y generar una tarea vinculada al detectar cambios bajo demanda.

## Armar o cancelar el apagado con drenaje

En **Configuración → Integraciones → Apagado automático con drenaje (E9-4)**:

1. Revisa el inventario en vivo de tareas, cola y agentes activos.
2. Elige el **Modo de apagado**:
   - **Forzado** (predeterminado): al terminar, Windows cierra a la fuerza los demás programas, para que ninguno impida el apagado. Se pierde lo que no hayas guardado en ellos.
   - **Normal:** un programa con cambios sin guardar puede impedir el apagado.
3. Pulsa **Armar apagado** y confírmalo en la ventana que aparece. ARCONTE espera a que termine su propio trabajo, deja de admitir trabajo nuevo, inicia la cuenta regresiva (60 segundos si no la cambias) y apaga el equipo. **No ve ni espera el trabajo de otras aplicaciones.** Si necesitas detenerlo en cualquier momento durante el drenaje o la cuenta regresiva, pulsa **Cancelar apagado** en la ventana o usa el menú del icono de **ARCONTE** en la bandeja del sistema de Windows.
4. Si ARCONTE se cierra o reinicia mientras había un apagado armado, al volver conserva el estado desarmado seguro y registra el evento previo como historial.

## Notificaciones de escritorio

En **Configuración → Barra ARCONTE y atajos → Notificaciones de escritorio**, pulsa **Activar notificaciones**. Elige las categorías y confirma con **Permitir notificaciones**. Con **Ahora no** quedan desactivadas. Puedes probar un aviso, cambiar cada categoría o desactivar todas conservando tu selección en este perfil.

Los avisos aparecen mientras ARCONTE esté abierto, incluso con la ventana oculta y sin instalar la Barra. El resumen deja fuera el contenido de la conversación, las rutas y las cuentas. Al bloquear Windows se retiran los avisos y se cancelan las solicitudes pendientes del panel.

- **Fin de una tarea** distingue un resultado listo, un fallo y una cancelación. Abre la actividad para comprobar lo ocurrido.
- **Solicitudes de permiso** indica quién lo pide y para qué. Pulsa **Revisar y decidir** para ver el detalle en el mismo aviso. Comprueba el destino y el contenido. Puedes permitir una vez o denegar. **Permitir siempre** aparece solo para permisos reutilizables y se limita al alcance indicado. Cada escritura o ejecución se decide por separado. Activar avisos nunca concede permisos de trabajo.
- **Preguntas del agente** abre la pregunta original. Si hay respuesta rápida, escribe en el panel. En los demás casos abre la tarea o el chat de origen.
- **Actualización disponible** requiere un aviso local de una versión estable más reciente con firma válida. Si el canal sigue sin configurar, tu selección queda guardada. ARCONTE no descarga ni instala nada al recibir el aviso.

## Barra superior de Windows

La Barra es opcional. Para añadirla después, cierra ARCONTE y la Barra. Ejecuta otra vez el instalador y selecciona **Instalar la barra superior de ARCONTE para Windows** en **Accesos directos y barra**. Puedes usar ARCONTE sin este componente.

1. En Desktop pulsa **Barra ARCONTE**. La franja superior reserva su propio espacio en Windows. El símbolo de ARCONTE vuelve a Inicio. Desde ahí abre **Chat directo**, **LIENZO** o **FORJA**. En pantallas compactas, posa el puntero sobre los iconos para leer sus nombres.
2. Si aparece **Sin conectar**, pulsa **Conectar con ARCONTE** en la Barra instalada. Se volverá a abrir vinculada a Desktop. También puedes cerrarla desde **Ajustes** y abrirla desde Desktop. El historial del portapapeles y el Puente local se activan por separado.
3. La campana y **Ctrl + Alt + N** reúnen seis avisos recientes. Con la Barra vinculada, **Configurar avisos** abre las preferencias de notificaciones en Desktop. **Limpiar** quita los avisos de la campana y conserva las conversaciones. El panel **Actividad** muestra los últimos encargos, preguntas y resultados de la sesión.
4. Abre una pregunta y revisa el agente y el proyecto. Si aparece **Tu respuesta**, escribe y pulsa **Enter**. Usa **Ctrl + Enter** para cambiar de línea. En una consulta de grupo recibe tu texto solo el autor elegido. Para comandos, adjuntos o una sesión que no admita respuesta rápida, abre ARCONTE. Si el envío queda sin confirmar, comprueba el historial antes de repetirlo.
5. Al recibir un permiso, abre **Revisar permiso**. Comprueba el destino, la cuenta y el contenido en el panel protegido. **Permitir** autoriza esa solicitud. **Permitir siempre** solo aparece para alcances reutilizables. Puedes retirar el permiso de texto en **Chat → Memoria y ahorro** y el de delegación en **Política**. **Denegar** o **Esc** rechazan la solicitud. Cada escritura y cada ejecución necesitan una decisión propia. Un permiso caducado no autoriza nada.

## Enviar a ARCONTE desde la Barra (Arconte Hub, `E8-4`)

1. En ARCONTE, abre **Configuración → Integraciones → Puente local** y pulsa **Habilitar Puente local**. Mientras esté habilitado, ARCONTE escucha solo en este equipo (`127.0.0.1`) con una llave nueva en cada activación.
2. En la Barra ARCONTE, abre **Portapapeles**, elige un elemento y pulsa **Enviar a ARCONTE…**.
3. El menú muestra qué vas a enviar (inicio del texto y tamaño, o el nombre de la captura) y la lista de proyectos. Elige el destino o **Cancelar**; cancelar no escribe nada.
4. ARCONTE guarda el elemento como **borrador de referencia externa** en el proyecto elegido. No inicia ningún agente ni lo envía a ningún proveedor. Lo ves en **Elementos recibidos en Puente local**, en el mismo panel. Si ya lo tenías abierto, pulsa **Actualizar estado** para comprobar la recepción.

- Reintentar el mismo elemento al mismo proyecto no lo duplica.
- La barra solo puede entregar imágenes de su propia carpeta de datos (capturas y portapapeles). Para otros archivos usa **Elegir archivo** en el panel de ARCONTE.
- Si ARCONTE está cerrado o el Puente local deshabilitado, la barra lo dice y no envía nada. Al deshabilitar se cierra la conexión y se borra la llave.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Inventario de servicios y sesiones externas (`E9-1`, parcial):** el panel recoge las tareas internas y los trabajos declarados, pero falta consultar automáticamente servicios y sesiones externas al sistema antes de autorizar el cierre.
- **Prueba física del apagado (`E9-5`, parcial):** el apagado real (`E9-3`) solo funciona en la aplicación instalada y siempre con tu confirmación. Está cubierto con un sustituto que no apaga nada; resta la prueba física en una VM autorizada.
- **Cola persistente de avisos por cursor (`E9-6`, sin implementar) y envío real a WhatsApp (`E9-7`, sin implementar):** actualmente solo existen avisos y recibos locales simulados; faltan el endpoint de consulta por cursor, el conector externo, la cuenta vinculada y la confirmación de recepción en el teléfono.


---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
