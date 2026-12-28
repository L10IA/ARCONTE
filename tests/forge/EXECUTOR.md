# Referencia histórica del ejecutor de laboratorio

> Para FORJA 1.0 usa el [protocolo local](LOCAL.md). Desktop ya no inicia máquinas virtuales. Este procedimiento histórico pertenece al laboratorio y no sirve para aprobar la ejecución local.

FORJA prueba paquetes de PowerShell v1 en un clon descartable de Windows en VirtualBox. El paquete recibe una copia de la entrada aprobada y de las descargas declaradas en `payload.json`. La aplicación devuelve texto de salida de hasta 256 KiB tras apagar el clon y restaurar la instantánea.

## Preparar un clon dedicado

Crear un clon completo de una imagen Windows limpia con Guest Additions y una cuenta estándar local. Usar un solo VDI local y conservar toda su cadena en el directorio del clon. Deshabilitar todos los adaptadores de red, los medios ópticos y removibles, los puertos serie y paralelo, audio, USB, carpetas compartidas, acceso remoto, arrastre, portapapeles y transferencia de archivos. Guardar una instantánea fría de esta configuración. Revisar las actualizaciones de seguridad de Windows, VirtualBox y Guest Additions antes de admitir paquetes externos.

Crear `forge/virtualbox.json` dentro del directorio de estado de ARCONTE (`%LOCALAPPDATA%/ARCONTE/state` por defecto). Configurar `vmId` y `snapshotId` con los UUID del clon y su instantánea dedicada, `username` con la cuenta estándar y `passwordFile` con la ruta absoluta de un archivo de contraseña existente y protegido en el perfil anfitrión. El archivo de contraseña queda fuera del repositorio y del invitado. Mantener Windows en la configuración de aislamiento que comprueba el ejecutor. Cada arranque exige al menos 6 GiB libres durante 45 segundos.

## Verificar antes de abrir el laboratorio

Obtén autorización expresa para el clon y el recorrido. El laboratorio de FORJA requiere su propia máquina desechable. Mantén el clon del instalador aparte. La confianza en las herramientas externas se fija en [forge-trust.ts](../../apps/desktop/src/main/forge-trust.ts) al preparar la compilación revisada. La firma de Windows del instalador es un control independiente.

Usa el JSON público de hasta 256 KiB emitido por el verificador independiente para el paquete exacto. La clave privada permanece fuera de ARCONTE. El archivo de atestación no incorpora claves. Sin firmante de confianza, con una firma caducada o si difieren el origen, la versión, los bytes, los archivos, los permisos o los cambios, la ejecución queda bloqueada.

En Desktop, abre **FORJA → Adaptar una herramienta → Verificación independiente y aprobación**. Revisa **Archivo de atestación** y pulsa **Verificar e importar firma**. La importación registra la firma. Todavía se requieren los permisos del proyecto y la confirmación de la operación. El catálogo y los paquetes de archivo usan atestaciones diferentes.

## Probar desde Desktop

### Incorporar CRC-32 de SheetJS

En FORJA, selecciona el proyecto y abre **Capacidad externa**. El catálogo distribuye el código de SheetJS 1.2.0 como datos y verifica sus bytes y el aviso Apache-2.0. El panel muestra la revisión, el texto de licencia, la huella del código y la del paquete adaptado. El invitado ejecuta el código sin red. El permiso de procesos de FORJA habilita el clon. La acción recibe hasta 8192 bytes de texto UTF-8 y devuelve ocho dígitos hexadecimales.

1. Revisa la procedencia y la licencia. Importa la atestación de `catalog:sheetjs-crc32` para la versión 1.2.0. Comprueba el permiso de procesos de FORJA para este proyecto y autoriza **Probar en aislamiento**. El control funcional comprueba `123456789` contra `CBF43926` después de restaurar el clon.
2. Pulsa **Revisar y activar** y confirma la huella para el proyecto. Introduce `123456789`, selecciona **ARCONTE Desktop** y pulsa **Ejecutar capacidad**. Esta segunda ejecución debe dar `CBF43926`.
3. Pulsa **Revertir incorporación** y comprueba que ya no puedes ejecutar. Para reactivar se exigen una prueba y una aprobación nuevas. Cambiar la carpeta física, la instantánea o la concesión de permisos invalida la autorización.

La aplicación empaquetada solo admite la invocación desde Desktop. La opción de agentes en la interfaz está limitada a desarrollo con `ARCONTE_FORGE_AGENT_LAB=1`. El plazo del agente es de 20 minutos desde el permiso de operación. Véanse [el contrato](../../packages/contracts/src/forge.ts) y [la comprobación del plazo](../integration/forge-agent-mcp.test.ts).

### Ensayo de servicio de CRC-32

En el árbol correspondiente a la compilación, desde la raíz, usa `node tests/forge/forge-external-live.mjs <carpeta-laboratorio> <atestacion-catalogo.json>`. El guion confirma la firma y el alcance antes de leer la configuración del clon. Crea un perfil y un proyecto temporales y solicita el permiso de proceso y la activación por separado. Se prevén dos arranques para el QA y la invocación con identidad Desktop. Esta prueba ejercita el servicio con VirtualBox. La interfaz del ejecutable instalado se comprueba aparte.

Por defecto no se consulta a proveedores. Solo con autorización para esos envíos, añade las opciones de cada cliente solicitado, con rutas absolutas, por ejemplo `--codex <ruta-a-codex.exe>`, `--claude-code <ruta-a-claude.exe>` o `--antigravity <ruta-a-agy.exe>`. Cada envío requiere una cuenta acreditada y confirmación interactiva del texto y el destinatario. Una respuesta válida debe coincidir con la ejecución MCP de esa sesión. Si el cliente no acredita la cuenta, el envío se bloquea y el resultado queda pendiente. El protocolo actual de Antigravity tiene esa limitación.

En `crc32-*/evidence.json` revisa las huellas del paquete y la atestación, muestras de RAM, etapas del clon, operaciones y proveedores solicitados. Solo se acredita la reversión de una activación ejecutada con éxito cuando su mismo identificador deja de servir. La limpieza de una prueba interrumpida queda separada. Revisa también la revocación del permiso temporal. Una comprobación solicitada que falle o quede pendiente produce una salida distinta de cero.

### Probar un paquete de archivo

1. Seleccionar un proyecto e importar la atestación correspondiente a `isolated-json:<id>`. En Política, conceder al agente `forja` lectura acotada a los archivos del proyecto y permiso de proceso. Conceder red solo si el paquete declara una descarga necesaria.
2. En **FORJA → Prueba de paquete en VirtualBox**, seleccionar el JSON del paquete. Si se necesita una entrada, activar la opción antes de seleccionar el paquete. Revisar en el diálogo nativo la huella del paquete, la huella de la entrada y la URL y el SHA-256 de cada recurso antes de aprobar.
3. Usar **Cancelar prueba** o revocar uno de los permisos usados en Política para interrumpir la ejecución. FORJA espera a apagar y restaurar el clon antes de entregar el resultado. Si el cierre falla, el bloqueo del clon se conserva y requiere inspección antes de volver a usarlo.

El JSON v1 contiene `schemaVersion` igual a `1`, `id`, `version` con tres componentes numéricos y `script` con el código. El campo opcional `sources` admite hasta tres objetos con una `url` HTTPS exacta y su `sha256` de 64 dígitos hexadecimales. El anfitrión descarga los recursos mediante GET y comprueba sus bytes contra las huellas aprobadas antes del arranque. El script lee `payload.json` en el directorio de trabajo. Ese archivo contiene `inputBase64` y `resources`, una lista de `url` y `base64`. Las consultas, redirecciones, credenciales, destinos no públicos y peticiones salientes del invitado están bloqueados. Para contenido de salida usar texto en stdout, que ARCONTE presenta como texto.

## Recorrido E3-4 de Desktop actual

El [recorrido E3-4](../e2e/forja-e34-integrado.spec.ts) ahora sigue el [protocolo local](LOCAL.md). Prescinde de la configuración del clon. Con el ejecutable de producción se requiere una atestación del adaptador CSV y hay que verificar CRC-32 por separado. En el recorrido de fuente se prueban ambas operaciones con una clave temporal en una copia independiente.

La automatización de Playwright mediante `_electron.launch` requiere un ejecutable de pruebas compatible con el depurador de Node. La distribución de Windows lo desactiva mediante `enableNodeCliInspectArguments: false`. Conserva esa protección. Para comprobar la aplicación instalada usa su interfaz normal o UI Automation de Windows en un perfil temporal. Registra por separado los resultados de esa instalación y los de la copia de desarrollo.

Antes de importar firmas, comprueba el estado del catálogo con tres perfiles de prueba. Sin permiso y con un permiso de ejecución restringido a una carpeta debe faltar la autorización. Una concesión global explícita en el perfil de prueba debe aparecer como concedida. En los tres casos deben seguir bloqueadas la prueba del catálogo y la activación mientras falte la atestación. Después de importar cada firma vigente, verifica el archivo y el resultado exacto de CSV, y por separado la prueba, activación, consulta y reversión de CRC-32. Confirma la denegación tras revertir.

## Controles sintéticos y prueba de mantenimiento

`node --test tests/integration/forge-live-acceptance.test.mjs` usa firmas efímeras, un backend de prueba y clientes simulados. No arranca VirtualBox. La siguiente sonda sí utiliza un invitado real con paquetes sintéticos y firma efímera de laboratorio. Sus resultados cubren el aislamiento por separado de la aceptación del catálogo y la compilación.

Preparar un directorio de estado de laboratorio independiente con su propio `forge/virtualbox.json`. Definir `ARCONTE_FORGE_LAB_ROOT` con esa ruta y ejecutar `node --test tests/forge/forge-virtualbox-live.test.mjs` desde el repositorio. La suite usa un recurso sintético de contenido fijo y un receptor TCP en el loopback del anfitrión. Durante tres arranques sujetos a la compuerta de RAM comprueba la conexión desde el invitado, las unidades montadas y la desaparición de un archivo de su perfil al restaurar. Conserva los recibos en `live-*` dentro del directorio de laboratorio. El transporte HTTPS del anfitrión se comprueba por separado con TLS local en integración. Los arranques requieren autorización explícita del operador.
