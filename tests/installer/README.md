# Pruebas del instalador de Windows

> Material histórico para revisión. LAB-EJEMPLO es un nombre ficticio. Los guiones de muestra bloquean la ejecución hasta que el responsable asigne un laboratorio. Las pruebas de la candidata actual se realizan en el PC.

El [arnés NSIS](nsis/README.md) comprueba funciones aisladas sin instalar el producto. Las pruebas siguientes ejecutan el instalador completo en una VM desechable.

## Entorno

- Windows limpio, nombre de equipo `LAB-EJEMPLO`, cuenta estándar `qa-demo` iniciada en el escritorio.
- Instantánea anterior a instalar ARCONTE. Runtime incluido en el instalador; no instalar Node, Python ni clientes de agentes dentro de la VM.
- Red, portapapeles, arrastrar y soltar y carpetas compartidas desconectados. Copiar artefactos por Guest Control y cotejar SHA-256.
- No ejecutar estos scripts en el equipo de trabajo: comprueban el nombre del laboratorio y los privilegios antes de actuar. Se necesita un escritorio interactivo porque las pruebas del asistente envían entrada real a ventanas de la VM.
- Conservar estos `.ps1` en UTF-8 con BOM para PowerShell 5.1.

## Asistente y persistencia

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File windows-wizard.ps1 `
  -Installer C:\Pruebas\ARCONTE-Setup-x64.exe `
  -EvidenceDirectory C:\Pruebas\Evidence-Wizard
```

Requiere que no haya instalación registrada ni accesos llamados ARCONTE.lnk. Prueba ruta predeterminada dos veces y tres instalaciones en rutas con espacios y acento; las cuatro combinaciones de accesos; Atrás; apertura desde el asistente o un acceso; tarea con título único y persistencia tras reabrir; desinstalación; conservación de SQLite y de archivos ajenos. Deja capturas y `results.json`, incluida la etapa de un eventual fallo. Los archivos sintéticos conservados se quedan en el directorio temporal del laboratorio como evidencia.

## Ciclo de instalación

Ejecutar después del asistente, con la base sintética de tareas conservada y sin instalación registrada:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File windows-lifecycle.ps1 `
  -Installer C:\Pruebas\ARCONTE-Setup-x64.exe `
  -BaselineInstaller C:\Pruebas\ARCONTE-Setup-baseline-x64.exe `
  -EvidenceDirectory C:\Pruebas\Evidence-Lifecycle
```

La línea base de esta matriz es 0.1.0. `-ExpectedVersion` indica la versión candidata (por defecto 0.1.2; usar 0.1.1 para reproducir C4). Se comprueban reinstalación sobre sí mismo, desinstalación con archivo bloqueado, preservación de archivos ajenos, rechazo de actualización insegura desde 0.1.0, actualización limpia, retirada posterior, rechazo de destinos ocupados o con junction y protección de accesos ajenos. Compara los hashes de archivos y de la base de datos.

NSIS normalmente copia su desinstalador a una carpeta temporal. Ese proceso inicial puede devolver 0 aunque el hijo falle. En el caso que debe fallar, el script usa `_?=` para observar el código del desinstalador efectivo; las retiradas correctas usan el mecanismo normal y comprueban archivos y registro. No basta con el código del proceso inicial.

## Disco insuficiente

En el anfitrión, `node create-low-space-disk.cjs <archivo-nuevo.img>` genera una imagen vacía de 32 MiB. Solo crea archivos nuevos con extensión `.img`; no abre discos del equipo. Convertirla a un VDI nuevo con `VBoxManage convertfromraw`, adjuntarla únicamente a la VM y verificar dentro de ella la etiqueta `ARCONTE_QA`, su capacidad y permiso de escritura.

Elegir una carpeta de ese volumen en el asistente. Debe mostrar espacio requerido y disponible, mantener Siguiente desactivado y no crear el destino. Conservar la captura y el hash del instalador probado. La imagen permite provocar falta de espacio sin llenar el disco del anfitrión ni el disco principal de Windows.

## Alcance

Estas pruebas califican un artefacto de desarrollo concreto. Las suites de reversión posteriores cubren el fallo e interrupción de la extracción y la recuperación del estado anterior. No acreditan firma de publicación, actualizador autenticado, pérdida de alimentación ni reversión de migraciones. La identidad aprobada se integra y vuelve a calificar por separado.

## Reversión de actualizaciones (aceptada en C5/R5, 0.1.2)

`windows-upgrade-state.ps1` captura una versión instalada en el laboratorio y verifica el resultado independiente de una actualización. Requiere un JSON privado `LabState` con `root` (una carpeta nueva `arconte-update-<GUID>` dentro de LocalAppData/Temp) y `destination` (instalación dentro de esa carpeta). En modo `Capture`, crea una tarea única y guarda hashes de archivos, valores y tipos de registro, accesos y SQLite en `before.json`. No sobrescribe una captura previa. `Restored` exige el estado original y reabre la tarea; `Upgraded` exige la versión esperada, un payload diferente y la tarea conservada. `-SnapshotFile` permite seleccionar un inventario adicional que incluya archivos sintéticos ajenos.

`windows-upgrade-faults.ps1` ejecuta una matriz de errores con un instalador que tiene `FAULTS` en su nombre. Tras cada error, exige código 2 y ejecuta el verificador de restauración en un proceso nuevo; conserva capturas y resultados por caso. Solo usar fixtures de QA compilados expresamente con inyección de fallos, separados del artefacto ordinario. No considera que una compilación exitosa demuestre recuperación.

`windows-upgrade-recovery.ps1` provoca la muerte del fixture durante extracción, retirada, colocación, registro, reversión y limpieza. Exige una transacción pendiente y un agente cuyo nombre, ruta y SHA-256 correspondan al mismo fixture; invoca ese agente y compara el estado restaurado completo. Estas interrupciones de proceso no simulan pérdida de alimentación ni acreditan recuperación de sectores dañados.

`windows-interrupt-update.ps1` observa una fase del registro y termina únicamente el proceso de instalador que lanzó. Su resultado `interrupted` acredita la interrupción, no una recuperación. Después hay que invocar la recuperación real y ejecutar `windows-upgrade-state.ps1 -Mode Restored`, o comprobar el nuevo estado si la interrupción ocurrió después de confirmar. Si no alcanza la fase o no termina a tiempo, deja el proceso para inspección y registra el fallo.

`windows-upgrade-normal.ps1` ejecuta dos casos sobre el instalador ordinario, sin inyección de fallos: DLL abierta sin permitir escritura y terminación externa durante la retirada. Exige el estado anterior completo, tarea y SQLite en ambos casos. Para la terminación, comprueba el diario y el SHA-256 del agente antes de recuperarlo. Recibe `Installer`, `LabState`, `SnapshotDirectory`, `EvidenceDirectory` y, opcionalmente, `SnapshotFile`.

`windows-upgrade-partial-extraction.ps1` comprueba la extracción interrumpida y la conservación de contenido desconocido fuera de la instalación. El caso `external` termina únicamente el instalador ordinario que lanzó cuando empieza a escribir `ARCONTE.exe`; exige que su hash difiera de `CompletePayloadSha256`. El tamaño no basta porque NSIS preasigna el archivo completo. Los casos `corrupt`, `foreign`, `collision`, `conserve-recorded`, `conserve-moved` y `locked-remainder` requieren un fixture `FAULTS`: verifican contenido alterado, archivos ajenos, colisiones, muerte antes y después del movimiento y un archivo abierto que impide mover la carpeta. Después exigen el estado anterior completo, todos los hashes conservados, el índice duradero, la retirada del diario y de RunOnce. Recibe `ExpectedInstallerSha256` obligatorio y los parámetros habituales de laboratorio. Los restos conservados se mantienen como evidencia; una corrección manual del laboratorio nunca cuenta como recuperación del producto.

`windows-upgrade-recovery-notice.ps1` abre el instalador ordinario después de esas conservaciones silenciosas. Comprueba que todas las rutas pendientes aparezcan en páginas legibles, conserva una captura por página y exige que reconocer el aviso mantenga el índice permanente. Cancela desde la bienvenida sin instalar.

`windows-upgrade-missing-agent.ps1` retira el agente de una extracción temprana a la carpeta de evidencia y bloquea un archivo extraído. Un instalador posterior debe detenerse con código 2, sin cambiar los archivos, registro, accesos ni SQLite. Tras liberar el archivo, debe conservar la extracción completa y terminar la actualización. Requiere ambos instaladores y sus hashes; cambia la versión instalada y por eso necesita su propia línea base.

`windows-upgrade-commit.ps1` recibe los parámetros de la suite de recuperación y `-Case flush-committed` o `-Case committed-interrupted`. Cada ejecución debe partir de su propia línea base anterior comprobada. El primer caso exige conservar ambas versiones cuando no se puede confirmar el estado en disco, repetir ese fallo sin alterar nada y terminar al poder confirmarlo. El segundo termina el fixture después de confirmar y exige completar únicamente la limpieza. Ambos verifican la versión nueva, la tarea y SQLite. `-ExpectedInstallerSha256` vincula el fixture al binario esperado.

`windows-upgrade-uninstall-recovery.ps1` interrumpe la actualización después de registrar la versión nueva y ejecuta una copia de su desinstalador. Debe recuperar la versión anterior y detenerse con código 2 al comprobar que su manifiesto pertenece a otra versión. Ejecuta después una copia del desinstalador restaurado y exige dejar exactamente los archivos ajenos y SQLite. Se niega a probar esa retirada con 0.1.0, cuyo desinstalador borra toda la carpeta. Usa los mismos parámetros de laboratorio y deja las copias de ambos desinstaladores fuera del destino como evidencia.

Los scripts solo se ejecutan con la cuenta estándar del laboratorio. La instantánea `c4-before-update-rollback` permite repetir desde 0.1.1 con tarea y archivos ajenos sintéticos, sin modificar el anfitrión. El estado de aceptación está en `docs/plans/e1-update-rollback.md`.

## Desinstalador registrado y copias de comprobación

`windows-uninstall-registered.ps1` verifica el comando real de desinstalación registrado, sin `_?=` ni copia preparada por el arnés. Comprueba el proceso hijo temporal por hash, las páginas inicial y final, la opción de datos desmarcada por defecto y la conservación de SQLite.

`windows-startup-copy-pending.ps1` requiere hashes del ejecutable instalado y de una base sintética cerrada. Usa carpetas propias y variables de entorno solo para el hijo. Prueba bloqueo persistente y breve de la copia, conservación del perfil real, selección de la ruta, copia y cierre reales. Cada lectura del portapapeles y escritura del centinela tiene un plazo acotado; antes de probar cada acción debe releer el centinela exacto. No basta que accesibilidad anuncie una ruta completa: revisar también las capturas. La prueba complementaria de disposición y teclado está documentada en `tests/electron/README.md`.

Antes de los recorridos del asistente, comprobar si queda un aviso de conservación de una ejecución anterior. Reconocerlo con `windows-upgrade-recovery-notice.ps1` y conservar su informe antes de empezar la nueva matriz. No borrar su índice ni las carpetas conservadas para limpiar la precondición. Si el asistente ya está abierto en ese aviso, el parámetro `ExistingProcessId` permite registrar y reconocer únicamente ese proceso verificado.

`windows-incomplete-installer.ps1` crea una copia del instalador exacto en su carpeta sintética, la trunca a la mitad y exige el rechazo visible de integridad de NSIS. Comprueba salida distinta de cero, ausencia de destino, registro y transacción, y conservación de la base y del instalador original. Simula un archivo recibido incompleto; no acredita un transporte de descarga ni procedencia autenticada. Conserva su copia dañada y evidencia para diagnóstico.
