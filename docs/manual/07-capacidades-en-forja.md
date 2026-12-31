# 7. Adaptar herramientas externas en FORJA

## Crear una herramienta para el chat

1. Abre **FORJA** y escribe en **¿Qué herramienta necesitas?** lo que quieres conseguir. Si ya tienes algo parecido, aparece debajo.
2. Elige el proyecto y pulsa **Crearla con un agente**. Revisa lo que se enviará, pide el borrador y aplica los cambios que te sirvan. Con **Escribirla yo** la redactas a mano, sin agente.
3. Corrige el nombre, para qué sirve y las instrucciones. Pulsa **Revisar e instalar**: un agente revisa el texto con tu permiso y tú confirmas la instalación.
4. Pulsa **Usar en el chat**. El comando queda escrito en el chat del proyecto y tú decides cuándo enviarlo.

También puedes escribir `/forja` en el chat. Todo lo que sigue en esta guía está en **Avanzado**, en la misma pantalla.

## Adaptar una herramienta externa

En **Avanzado**, elige **Adaptar una herramienta**. Puedes empezar con la idea de cualquier herramienta que quieras usar en local. La ruta depende de lo que ya tengas.

| ¿Qué tienes? | ¿Por dónde empiezas? | ¿Qué obtienes? |
| --- | --- | --- |
| Una herramienta, un repositorio o una idea | **Preparar adaptación** | Una ficha con el objetivo, el origen y una prueba reproducible. |
| Un adaptador PowerShell | **Elegir adaptador y crear paquete** | Un paquete v1 en tu proyecto, listo para revisar sin ejecutar el script. |
| Un paquete FORJA v1 en tu proyecto | **Probar paquete** | La revisión del archivo y, si corresponde al ejemplo compatible, una prueba local de CSV a JSON. |
| Una herramienta del catálogo | **Revisar catálogo** | La posibilidad de revisar, probar y activar la versión compatible para un proyecto. |

## Encontrar, incorporar y probar herramientas en el taller

En **¿Qué herramienta necesitas?**, describe una tarea o pega la dirección pública de un servidor MCP. En **Avanzado** tienes cuatro espacios.

| Espacio | Para qué sirve |
| --- | --- |
| **Para ti** | Atajos para **Incorporar una herramienta**, **Trabajar con PDF** y **Optimizar una imagen**. |
| **Captar** | Trae una herramienta de fuera. Elige un origen: **Importar skills**, **Importar plugins** o **Conectar servidor HTTPS**. |
| **Biblioteca** | Reúne las herramientas incluidas en FORJA, los MCP locales y remotos, los plugins y las skills. Busca por nombre o función, filtra por tipo y usa **Abrir herramienta**, **Administrar** o **Gestionar servidor**. |
| **Consolas** | Prueba una herramienta con **Abrir consola**. El resultado se queda en esa vista y no pasa al chat. |

El cuadro de arriba solo busca en tu biblioteca. Para conectar un servidor, pega una dirección MCP pública con HTTPS, sin claves ni parámetros, revisa el destino y elige **Preparar conexión MCP**. Antes de ese paso no se envía nada.

Un agente puede revisar el contenido de terceros con tu permiso. La revisión puede consumir cuota. En un catálogo remoto no comprueba el código del servidor. Solo tú confirmas la instalación en ARCONTE.

Las herramientas disponibles en el ámbito seleccionado muestran su comando. Escribe `/` en el chat para usarlas. Las consultas a un MCP remoto van al servidor indicado, y su ficha señala si ARCONTE pregunta en cada consulta o si elegiste permitir siempre en este perfil. Si cambiaste algo fuera de esta vista, usa **Actualizar**.

## Practicar sin alterar tu ficha

Pulsa **Empezar** y abre el ejemplo de CSV a JSON. Si ya hay un borrador, puedes retomarlo o elegir **Usar ejemplo de CSV a JSON** en **Preparar adaptación**. Comprueba que el ejemplo propone convertir tres filas en tres objetos. Deja vacíos los datos que desconozcas, revisa los pendientes y pulsa **Copiar ficha** si quieres conservarla.

**Volver a mi ficha** recupera tu trabajo de esta sesión. La práctica no descarga ni ejecuta herramientas. Tampoco activa capacidades ni comparte el ejemplo con un agente. En **Ayuda** encontrarás otras prácticas sobre el chat, las pruebas y la activación.

## Preparar una ficha de adaptación

Puedes preparar y comprobar la ficha aunque no hayas elegido un proyecto. El borrador es temporal. Copia el resultado antes de salir de FORJA.

1. Escribe el nombre de la herramienta y el objetivo. Por ejemplo, convertir tablas CSV a JSON en tu equipo sin cambiar los archivos originales.
2. Elige el origen. Para Git, indica el repositorio y el commit. Para un archivo empaquetado, anota su nombre y su huella. Para un proyecto local, usa un nombre de referencia y la revisión. Si el material viene de otra persona y no está verificado, conserva también la autoría. Para desarrollo propio puedes indicar una referencia interna de FORJA.
3. Confirma el identificador sugerido y la versión del adaptador. Pulsa **Definir pruebas y licencia**. Describe una entrada, el resultado esperado y cómo comprobarlo. Para una tabla de tres filas podrías comprobar que se generaron tres objetos con los mismos valores.
4. Cuando conozcas la licencia, indica su identificador SPDX y conserva el aviso original. Marca la compatibilidad solo si la verificaste y puedes justificarla.
5. Pulsa **Comprobar ficha en local**. Revisa los datos pendientes y usa **Atrás** para corregirlos. Puedes elegir **Copiar ficha** aunque aún falte información.

La ficha contiene descripciones. FORJA no clona repositorios, abre archivos, instala programas ni ejecuta código al prepararla. Evita incluir rutas privadas, credenciales, código y datos reales de clientes.

Para editar con ayuda del **Chat de FORJA**, elige primero un proyecto. Pide un ajuste concreto, por ejemplo «Cambia la prueba para incluir filas vacías». Revisa la propuesta antes de aplicarla. El chat puede cambiar el nombre, el objetivo y los campos de la prueba. Revisa tú el origen, los derechos y los permisos.

## De la ficha al paquete

Elige un proyecto y completa la ficha y la revisión de licencia. Pulsa **Elegir adaptador y crear paquete**. Selecciona un archivo PowerShell `.ps1` en UTF-8 y guarda el paquete en un archivo `.json` nuevo del mismo proyecto. Se necesita permiso de lectura sobre el adaptador y de escritura sobre el destino. FORJA conserva el original. El paquete incluye el código completo, el identificador y la versión de la ficha. Comprueba el contenido antes de compartirlo.

Puedes preparar una ficha y una solicitud de revisión para otras herramientas. Si un paquete figura como **Solo revisión**, FORJA no dispone de un adaptador integrado para esos bytes. Cambiar el identificador, copiar el número de versión o firmar el archivo no le da acceso al ejecutor.

Desde **Prueba local de paquete**, pulsa **Crear ejemplo CSV a JSON**. Guarda el paquete en el proyecto. Se necesita permiso de escritura. Si ya tienes un paquete, pulsa **Revisar paquete existente** y concede lectura sobre ese archivo. Ambas acciones preparan la revisión sin iniciar la prueba.

## Solicitar e importar la verificación

1. Revisa la versión, el SHA-256 y los permisos que se van a declarar. Si el paquete tiene fuentes externas, revisa las direcciones antes de compartirlas.
2. Pulsa **Guardar solicitud de verificación**. Elige un nombre nuevo dentro del proyecto. La solicitud contiene identificadores, huellas, diferencias y permisos. Excluye el código, las rutas locales y los datos de entrada. Para el catálogo utiliza el botón que aparece junto a la versión de SheetJS.
3. Entrega la solicitud a quien haga la verificación independiente junto con el paquete original y el informe de pruebas por un canal acordado. Para el catálogo, la persona verificadora debe cotejar la versión que tiene incorporada. La solicitud no acredita que las pruebas hayan pasado.
4. Usa **Importar atestación** para elegir el JSON público firmado. Comprueba las huellas del paquete y del adaptador local (`adapter.wasm`) y pulsa **Verificar e importar firma**. Si tienes una firma anterior sin el adaptador, genera una nueva solicitud para la versión local. Solo se aceptan firmas vigentes de una identidad de confianza de la compilación. Configurar permisos de ejecución no resuelve una firma ausente.
5. Si cambia el archivo, vuelve a revisarlo y solicita la verificación correspondiente. Cada ejecución requiere sus permisos y autorización. Una firma válida por sí sola no activa una herramienta.

## Qué puedes ejecutar

FORJA usa adaptadores WebAssembly integrados para la conversión **CSV a JSON 1.0.0** y el cálculo **CRC-32 1.2.0** del catálogo. Comprueba la huella exacta del paquete y exige una firma vigente y los permisos del proyecto. El adaptador recibe únicamente los datos elegidos. Trabaja en memoria sin acceso a otros archivos, cuentas, comandos ni red. FORJA no ejecuta el script incluido en el paquete ni descarga sus dependencias.

La persona que verifica el paquete custodia su clave privada fuera de ARCONTE. Desktop comprueba la firma con la clave pública de confianza incluida en su compilación. Si no hay una clave pública confirmada, la firma ha caducado o el contenido difiere del revisado, se bloquea la ejecución. No pegues claves privadas en FORJA ni en el chat.

## Probar un paquete que ya tienes

Selecciona **Proyecto de FORJA**. Si la lista está vacía, registra la carpeta en **Proyectos**. Pulsa **Probar paquete** y revisa **Qué necesitas para probar CSV a JSON**.

1. Revisa un paquete FORJA v1 (`.json`, hasta 256 KiB) dentro del proyecto o crea el ejemplo. Comprueba que se muestre **Compatible con la ejecución local**. Si falta la firma, sigue los pasos de verificación.
2. En **Permisos en Configuración**, elige el proyecto y el agente `forja`. Autoriza la lectura de los archivos elegidos. El permiso de ejecución de procesos sigue siendo necesario para que ARCONTE autorice la operación. El adaptador carece de acceso al sistema de comandos.
3. Prepara una tabla CSV en UTF-8 con cabeceras únicas, valores separados por comas y al menos una fila de datos. Tanto el archivo de entrada como el JSON de salida admiten hasta 64 KiB cada uno.
4. Marca **Usar un archivo de entrada**. Pulsa **Probar paquete revisado**, elige el CSV del proyecto y confirma solo si el proyecto y las huellas coinciden. Para elegir una versión distinta, vuelve a **Revisar paquete existente**.

Antes de la prueba puedes escribir una **Salida exacta esperada** para comparar el texto, incluidos espacios y saltos de línea. Si usas una tabla con estas dos líneas, deberías obtener `[{"fruta":"pera","cantidad":"2"}]`.

```csv
fruta,cantidad
pera,2
```

Puedes usar **Cancelar prueba** mientras se ejecuta. La conversión muestra la salida y deja intacto el CSV. El resultado no activa el paquete.

## Revisar y activar una capacidad compatible

Pulsa **Revisar catálogo**. El catálogo externo ofrece **SheetJS CRC-32** para calcular una suma de comprobación. Revisa su origen, licencia, huellas y prueba funcional. Si falta el permiso de ejecución, consulta **Autorizar en Configuración** y revisa a qué proyecto lo concederías.

Elige **Probar en aislamiento**. El adaptador local debe producir `CBF43926` para el texto `123456789`. Cuando la versión supere la prueba podrás pulsar **Revisar y activar**. La aprobación se limita al proyecto elegido. En **Texto de entrada**, escribe hasta 8192 bytes UTF-8 y pulsa **Ejecutar capacidad**. Para retirar la activación de ese proyecto usa **Revertir incorporación**.

## Usar las herramientas incluidas y revisar sugerencias

**Compositor PDF** y **Optimizador de imágenes** tienen sus propios controles. En la pestaña correspondiente, usa **Ejecutar pruebas locales** y revisa el resultado antes de **Aprobar y activar**. El chat puede proponer ajustes de páginas, formato o dimensiones. Elige los archivos y el destino en los controles de la herramienta. Puedes combinar PDF, extraer o reordenar páginas y previsualizar una imagen antes de convertirla.

En **Plantillas de flujo y comparación** y **Estudio visual y cola global** encontrarás otros espacios de trabajo. Al final de la vista también puedes revisar sugerencias de los proyectos autorizados, posponerlas o silenciarlas.

## Alcance actual y funciones parciales o pendientes

La comprobación local analiza los datos declarados de procedencia y licencia. Falta evaluar el código, sus dependencias y su funcionamiento real antes de distribuir una adaptación.

**Evaluación con ejecutores configurados** permite enviar la solicitud si tu instalación cuenta con ejecutores de prototipos y pruebas. La instalación estándar no los incluye. Esta solicitud usa una plantilla de lectura para Node.js 24 o posterior en Windows x64. No garantiza compatibilidad con cualquier programa.

**Verificación independiente y aprobación** corresponde a propuestas con una verificación firmada. Se requiere una clave pública de confianza configurada y la confirmación del plan de reversión. La activación de estas propuestas permanece bloqueada por defecto.

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
