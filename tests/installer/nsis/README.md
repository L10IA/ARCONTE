# Arnés NSIS del instalador

Comprueba la lógica propia de `build/installer.nsh` y de `build/installer-update.nsh` sin instalar ARCONTE: los guards del directorio de destino, la retirada por etapas del desinstalador, el registro de esa retirada, el trato de los accesos directos y la transacción de actualización con su reversión.

No sustituye a las pruebas en Windows limpio (`tests/installer/windows-wizard.ps1` y `windows-lifecycle.ps1`). Aquí no se ejecuta el instalador real ni sus páginas.

## Cómo funciona

`run-harness.ps1` compila con `makensis` unos programas NSIS mínimos que incluyen el `installer.nsh` real y solo insertan sus macros. Cada caso prepara carpetas sintéticas, ejecuta uno de esos programas y compara el resultado en disco.

| Archivo | Qué ejercita |
| --- | --- |
| `guard.nsi` | Sección oculta de validación, `.onVerifyInstDir` y el escaneo de la versión anterior |
| `remove.nsi` | `customRemoveFiles`, desde un desinstalador NSIS real invocado con `_?=` |
| `shortcuts.nsi` | El gancho previo a los accesos directos, `customInstall` y `customUnInstall`, con las macros `addStartMenuLink` y `addDesktopLink` de la plantilla |
| `bootstrap.nsi` | El script completo de electron-builder (`installer.nsi`) con `installer.nsh`, para lo que ocurre antes de que corra ningún gancho propio: el inicio de `.onInit` y de `un.onInit` |
| `update-cases.ps1` | La transacción de actualización: instala y actualiza una aplicación sintética con el script completo de la plantilla, compilado con inyección de fallos |
| `bar-cases.ps1` | Prueba la instalación con y sin barra, la conservación de la elección previa, el cambio de selección, la recuperación tras fallos y la desinstalación con archivos y entradas de inicio ajenos. |
| `manifest.cjs` | Genera con `build/after-pack.cjs` los manifiestos, la copia parcheada de las plantillas y los mensajes; comprueba que rechaza nombres inseguros |
| `templates-guard.cjs` | Comprueba que `after-pack.cjs` solo sustituye una copia de plantillas que generó él mismo |

`installer.nsh` permite que el arnés sustituya estos elementos.

- `ARCONTE_GENERATED_MANIFEST`: ruta del manifiesto de archivos empaquetados.
- La macro `ArconteWritePendingPhase`: con `-DFAULT=staging` o `-DFAULT=discarding`, `remove.nsi` la define de forma que esa fase no se escriba, para simular una escritura que no persiste.
- `ARCONTE_BAR_RUN_KEY` dirige el inicio automático a una clave privada del arnés. Los casos de actualización usan `HKCU\Software\nsis-update-<id>-bar-run`. La barra sintética consta de tres archivos de texto que representan el ejecutable, la licencia y una zona horaria. Se comparan sus huellas SHA-256 con el paquete y el registro de instalación.

## La plantilla completa y los casos de control

electron-builder empieza `.onInit` y `un.onInit` con `SetOutPath $INSTDIR`, que crea la carpeta indicada en `/D=` o en `_?=` antes de cualquier comprobación. `build/after-pack.cjs` construye el instalador desde una copia de las plantillas sin esas dos instrucciones.

`bootstrap.nsi` compila el script completo dos veces: con las plantillas tal como vienen (`control`) y con la copia parcheada (`fixed`). Tiene nombre de producto e identidad de registro propios de la ejecución, no lleva aplicación dentro y se detiene en el gancho `customCheckAppRunning` de la plantilla, lo primero que hace la sección de instalación y lo primero que hace un desinstalador silencioso. No instala ni registra nada.

Los dos casos `control` afirman que la plantilla original sigue creando la carpeta. Si alguno falla tras actualizar electron-builder, el defecto se corrigió en origen y el parche de `after-pack.cjs` se puede retirar.

Como hace electron-builder, el script se pasa a `makensis` por la entrada estándar con la carpeta de plantillas como directorio de trabajo. Desde otro directorio, `multiUser.nsh` resolvería al `MultiUser.nsh` de NSIS, que no tiene relación.

## La transacción de actualización

`update-cases.ps1` usa `bootstrap.nsi` en modo `UPDATE_HARNESS`: el script completo de la plantilla parcheada, con una aplicación sintética de cinco archivos en dos versiones (`up1` y `up2`). El producto se llama `nsis-update-<guid>` y todo lo que registra cuelga de ese nombre:

- `HKCU\Software\nsis-update-<guid>` y los sufijos `-uninstall`, `-update` (diario), `-update-agents`, `-runonce` y `-qa-faults`.
- La carpeta `%LOCALAPPDATA%\nsis-update-<guid>-updater`, donde vive el agente de recuperación.
- Accesos directos en carpetas sintéticas que llegan por `/DESKTOP=` y `/MENU=`.

La clave `RunOnce` real no se toca: `ARCONTE_RUNONCE_KEY` apunta a la clave `-runonce` de la ejecución, y el arnés hace de inicio de sesión ejecutando la orden que encuentra ahí.

Los dos instaladores se compilan con `ARCONTE_INSTALLER_FAULTS=1`, que incluye `build/installer-faults.nsh`. Un caso pide el fallo con `--arconte-fault=<punto>`, `--arconte-fault-kind=fail|undo|kill|corrupt` y `--arconte-fault-hit=<n>` (un segundo fallo con `--arconte-fault2…`), y pasa un `--arconte-fault-token` único. El fixture anota `punto|tipo|vez` en `HKCU\Software\nsis-update-<guid>-qa-faults\<token>` antes de actuar; el caso exige esa anotación además del estado final, para que una actualización que se rindió antes por otro motivo no cuente como acierto.

Ningún programa del arnés escribe en `build/generated`: la huella del desinstalador, que el build real calcula ahí, se pasa con `-DARCONTE_UNINSTALLER_SHA256`.

El modo `registers` de `guard.nsi` llama a las funciones de registro de la transacción con valores conocidos en los veinte registros generales y una marca en la pila, y comprueba que todo vuelve como estaba. Un epílogo que restauraba `$0` y `$1` cruzados hizo fallar la copia del registro en una VM sin que ningún caso anterior lo viera.
## Requisitos

- Windows y PowerShell 7 (`pwsh`).
- `npm ci` hecho: usa las plantillas de `node_modules/app-builder-lib`.
- Complemento de progreso compilado con `npm run build:installer:win` para los casos de plantilla completa. Requiere MSVC x86/x64 y Windows SDK; ver `build/native-progress/README.md`.
- La caché de herramientas de electron-builder con NSIS y sus complementos. Se llena la primera vez que se ejecuta `npm run package:win`. El script la busca en `-Cache`, en `ELECTRON_BUILDER_CACHE` o en `%LOCALAPPDATA%\electron-builder\Cache`.
- La ruta de `%TEMP%` no puede contener «arconte»: la plantilla solo añade la subcarpeta de la aplicación cuando la ruta elegida no menciona el producto, y los casos de la página de directorio dependen de eso.

## Ejecución

```powershell
pwsh -NoProfile -File tests/installer/nsis/run-harness.ps1
```

Código de salida 0 si todos los casos coinciden. El resultado se escribe en `test-results/installer-nsis/results.json` (ignorado por Git), con el hash de `installer.nsh` y de `after-pack.cjs` que se probaron. `-ResultPath` cambia el destino.

`-IncludeHostRegistration` añade tres comprobaciones de solo lectura contra la instalación de ARCONTE registrada en el equipo, si existe y hay un `dist/win-unpacked` del que sacar el manifiesto real.

La cabecera de los errores terminales tiene una comprobación separada y sin instalación:

```powershell
pwsh -NoProfile -File tests/installer/nsis/run-visual-terminal.ps1 -EvidenceDirectory <carpeta-nueva>
```

`visual-terminal.nsi` escribe los cuatro resultados terminales en controles MUI reales y lee sus textos. Los prueba con el flag de error activo e inactivo, conservando los veinte registros generales y la pila; repite el contrato sin MUI, donde la presentación no actúa. El ejecutable se oculta y termina sin intervención. No cambia el contraste del anfitrión ni acredita el aspecto del instalador completo a distintas escalas.

Los bitmaps de reserva de bienvenida/Final y de cabecera se derivan de sus SVG originales a 2× mediante `npm run assets:win -- --installer-only`. Esa opción conserva los ICO y PNG de ARCONTE/FORJA. MUI conserva sus controles y ajusta las imágenes a ellos (`FitControl`); la observación del instalador real a 100/200 % sigue siendo una prueba aparte.

## Qué toca

- Una carpeta `nsis-harness-<guid>` que crea en `%TEMP%`.
- Una clave `HKCU\Software\nsis-harness-<guid>`, que hace de clave de la instalación. En dos casos le quita permiso de escritura para provocar un fallo real del registro.
- Lanza una copia de `ping.exe` del sistema como ejecutable «en uso» y la termina.
- Las macros de la plantilla emiten una notificación de refresco del shell al crear accesos directos.
- Las claves `HKCU\Software\nsis-update-<guid>*` y la carpeta `%LOCALAPPDATA%\nsis-update-<guid>-updater` de los casos de actualización. En un caso quita permiso de escritura a la clave de la instalación sintética.

No toca la clave real de ARCONTE, ni la clave `RunOnce` real, ni el escritorio o el menú Inicio reales (las rutas de los accesos llegan por parámetro), ni ninguna instalación existente.

Los programas de prueba llevan información de versión. Sin ella, Microsoft Defender tomó uno por software no deseado (`PUADlManager:Win32/iBryteInstaller`) y lo bloqueó.

Al terminar borra la clave y la carpeta. Antes de borrar la carpeta de forma recursiva comprueba que es hija directa de `%TEMP%`, que lleva el nombre de esta ejecución, que no es un enlace y que contiene el marcador que escribió al crearla; quita primero los junctions de prueba y se niega a continuar si queda alguno.

## Grupos de casos

| Grupo | Qué cubre |
| --- | --- |
| `guard` | Destino inexistente, vacío, ocupado, archivo, bajo un enlace, bajo una carpeta sincronizada, modo todos los usuarios; destino efectivo de la página de directorio; escaneo de una versión anterior |
| `remove` | Retirada normal, archivos ajenos, archivo en uso, ejecutable en marcha, fallo a mitad con devolución, enlaces, instalación incompleta o inexistente |
| `collision` | Carpetas del usuario con nombre de retirada, con y sin forma de GUID |
| `provenance` | Registros de retirada que no señalan una carpeta propia: nada cambia |
| `recovery` | Retirada o descarte interrumpidos y registrados, descarte que falla y su reintento |
| `record` | La fase no persiste o la clave es de solo lectura: no se mueve ni se borra nada |
| `shortcuts` | Accesos ajenos, propios, ilegibles y de la versión anterior, al instalar, actualizar y desinstalar |
| `bootstrap` | Con la plantilla completa: `/D=` y `_?=` bajo un junction no crean nada; el destino tampoco se crea antes de instalar |
| `update` | Instalación nueva y actualización correctas; fallo detectado y muerte del proceso en cada punto, con vuelta a la versión anterior idéntica; fallos durante la reversión; lo que no se puede leer o borrar al deshacer queda pendiente; commit que no se puede asegurar; archivos y enlaces que aparecen durante una interrupción; identidad del agente y retirada del agente usado; recuperación desde el instalador y desde el desinstalador, que no retira una versión que no es la suya; limpieza pendiente; otro destino; versiones anteriores sin lista de archivos |
| `build` | La copia generada de las plantillas solo se sustituye si es propia, con registro de procedencia válido y sin enlaces; se rechaza un icono suelto del desinstalador que se escribiría fuera de la transacción |

La conservación de restos de actualización cubre extracción incompleta, archivos sustituidos o ajenos, nueve nombres ocupados, fallos al asegurar el diario y el índice, interrupciones antes y después del movimiento, reintentos, rutas externas o enlaces insertados y pérdida temprana del agente. El contenido desconocido sale a una carpeta hermana sin borrarse ni recibir archivos nuevos. Si no puede moverse o registrarse, la transacción permanece pendiente. Estas pruebas de procesos no acreditan resistencia a una pérdida física de alimentación.
