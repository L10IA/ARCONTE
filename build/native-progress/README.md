# Complemento nativo del instalador

`ArconteProgress.c` dibuja los extremos redondeados del control de progreso de NSIS a partir de su rango y posición reales. Conserva el control y su información de accesibilidad. No calcula tiempos, porcentajes ni etapas adicionales.

Para empaquetar Windows hacen falta Visual Studio Build Tools con **Desktop development with C++**, MSVC x86/x64 y Windows SDK. Se usa el compilador instalado, sin descargar herramientas. `npm run package:win` llama a `npm run build:installer:win` antes de electron-builder. Para reconstruir solo el complemento:

```powershell
npm run build:installer:win
```

La DLL x86 Unicode, el registro y su manifiesto quedan en `build/generated/native-progress`, fuera de Git. El script genera la cabecera de versión a partir de `package.json`, compila `ArconteProgress.rc` con el Windows SDK y enlaza el recurso con el objeto C. Antes de guardar el manifiesto, consulta los metadatos de la DLL con Windows. El producto debe ser ARCONTE y la versión de producto y archivo debe coincidir con la aplicación, tanto en el texto `x.y.z` como en los cuatro componentes numéricos `x.y.z.0`.

`after-pack.cjs` coteja la versión, el nombre de producto y las huellas de la fuente C, el recurso, el script de compilación y la DLL. El empaquetado vuelve a comprobar esos datos al terminar NSIS. Una invocación directa de electron-builder también rechaza un complemento ausente o desactualizado. El recurso de versión y la firma Authenticode son controles distintos.

## Comprobación de procesos

`build/installer-processes.nsh` sustituye la búsqueda de procesos de electron-builder por `ArconteProgress::CheckApplications`. Windows proporciona una instantánea de los procesos. El complemento solo solicita permiso de consulta limitada para los nombres que distribuye el paquete. Compara la ruta completa de Desktop, Barra, MCP y `resources\elevate.exe` con el destino y, en una actualización, también con la ubicación anterior. Un proceso que termina entre la instantánea y la consulta no cuenta como abierto. Antes de responder «en uso» o «no se sabe», el complemento vuelve a mirar durante un máximo de tres segundos, porque una actualización abre el instalador mientras ARCONTE todavía cierra sus procesos. Al cambiar los ejecutables distribuidos hay que revisar la lista `Images` y su prueba.

Si hay una coincidencia o falla la comprobación, se puede reintentar o cancelar. En modo silencioso se cancela con código 2. No se lanza PowerShell ni se cierra ningún proceso. Las comprobaciones de archivos en uso y de enlaces siguen siendo necesarias antes de mover archivos, incluso si se ha abierto un programa después de la instantánea o mediante otra ruta.

`tests/installer/native-progress/process-test.c` usa un inventario sintético y consulta su propio proceso. `tests/installer/nsis/process-guard.nsi` permite probar el complemento compilado con un ejecutable de prueba real, sin instalar el producto. Las opciones y los códigos esperados están al inicio del archivo.

## Presentación

`Attach` solo admite el hilo propietario de la ventana. Instalador y desinstalador lo llaman desde SHOW, antes del worker de NSIS. Registra el callback de NSIS para conservar la DLL mientras existe el control. Ante un fallo de dibujo o un estado nativo especial, cede el dibujo a Windows.

Si la barra ya empieza con contraste, error, pausa o marquesina, `Attach` devuelve `left to Windows` después de restablecer colores, tema y región nativos, sin instalar un procedimiento. Conserva rango, posición, estado y paso. `native restore incomplete` indica un fallo al restablecer tema o región; no afirma restauración completa. Los rechazos de argumentos, hilo, registro, clase, memoria o incorporación mantienen el control intacto.

`AttachPalette` aplica los colores de sistema a los mensajes `WM_CTLCOLOR*` de la raíz y de sus diálogos mientras Windows tiene contraste activado. Consulta el ajuste al pintar; al desactivarlo vuelve a delegar en NSIS. Cada SHOW incorpora las páginas nuevas. Usa pinceles prestados de Windows y conserva cualquier capa de ventana añadida después al destruir el diálogo. Devuelve `partial` si algún diálogo no se pudo incorporar; los ya incorporados conservan el ajuste. No cambia textos, foco ni opciones. La pintura de los controles temáticos y la destrucción real de NSIS requieren validación en la VM.

Las pruebas del complemento usan controles sintéticos, sin instalar ARCONTE ni cambiar ajustes de Windows:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/installer/native-progress/run-tests.ps1 -EvidenceDirectory C:\ruta\nueva\evidencia
```

Cubren fallos GDI, retorno al dibujo nativo, ausencia de fugas por caso y rechazo de llamadas desde otro hilo. La prueba de paleta añade colores y fondos emparejados, texto deshabilitado, incorporación de páginas posteriores, invalidación y convivencia con otra capa durante la destrucción. Simula la consulta de contraste sin cambiar el tema del anfitrión; sus mensajes sintéticos no certifican la pintura temática. Conservan fuentes, programas y resultados de cada intento. No sustituyen los recorridos de NSIS, DPI, teclado y lector de pantalla en Windows limpio.
