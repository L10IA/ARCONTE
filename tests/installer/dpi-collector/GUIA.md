# ARCONTE · QA DPI v7 r3 · Guía de ejecución del recolector

Para Codex principal, que es quien cambia la escala, instala, abre ventanas, toma capturas y opera la VM. El recolector no hace nada de eso.

## Qué es

`collector\Collect-DpiEvidence.ps1` registra, para **una ventana de un proceso que tú nombras**, quién es (PID, HWND, ejecutable, `app.asar`) y qué dice Windows de su DPI, su awareness, la escala del monitor y sus rectángulos. Solo lee. No envía entradas, no captura la pantalla, no lee el árbol de accesibilidad y no cambia el producto, Windows ni otros programas.

Lo único que cambia es el contexto DPI de **su propio hilo** mientras lee los rectángulos, y lo restaura; el informe dice si lo consiguió.

Su resultado es `collected` o `blocked`. **Nunca `passed`.** El veredicto del caso lo ponen personas (sección 6).

## 1. Preparación

- Windows PowerShell 5.1 (`powershell.exe`). Con otra versión se niega.
- Copia a la VM la carpeta `collector` entera (tres archivos: `Collect-DpiEvidence.ps1`, `DpiQa.Native.cs` y `harness-manifest.json`) y coteja sus SHA-256 con `harness-manifest.json` (y con el manifiesto integrado en ARCONTE; `FINAL.json` corresponde al archivo maestro histórico de la entrega r3). Si un fuente no coincide con `harness-manifest.json`, el recolector se niega a ejecutarse.
- Crea tú la carpeta raíz de evidencia. Debe existir, estar en un disco local y no pasar por enlaces. Una carpeta de OneDrive también se rechaza: no se distingue de un enlace con seguridad.
- Por debajo de la raíz, el recolector mira cada carpeta de la ruta (candidato, escala, tema, superficie, caso) **antes** de crear nada dentro de ella. Si alguna ya existe y es un enlace o un archivo, se niega sin haber escrito nada detrás. Las carpetas legítimas creadas hasta ese punto se quedan; no limpia.
- Hashes esperados: tómalos del **registro de identidad del candidato** (salida de compilación), no calculándolos sobre la instalación que vas a medir; si no, la comprobación sería circular.
  - Aplicación y aviso de arranque: `ARCONTE.exe` y `resources\app.asar`. El `.exe` de Electron puede no cambiar entre dos candidatos con renderer distinto; por eso el `app.asar` es obligatorio.
  - Instalador y desinstalador: el hash de la imagen del proceso que posee la ventana. No se pasa `-ExpectedAsarSha256`.
  - No he comprobado desde qué ruta se ejecuta el desinstalador NSIS (puede ser una copia temporal). El informe registra la ruta real de la imagen; si el hash no es el esperado, queda `blocked` y lo verás.

## 2. PID y HWND

Los das tú, explícitamente. El recolector no busca ventanas por nombre.

- Con tu arnés: `[WizardNative]::Window($proceso.Id)` devuelve el HWND.
- Sin él: `(Get-Process -Id <PID>).MainWindowHandle` (solo lectura).
- En Electron hay varios procesos `ARCONTE.exe`; la ventana pertenece al principal. Si das otro PID, el resultado es `blocked window-process-mismatch`.
- Un cuadro de mensaje es otra ventana con su propio HWND: mídelo aparte.

## 3. Ejecución

Un intento por momento medido (tras abrir, tras reducir al mínimo, etc.). La ventana debe estar visible y sin minimizar.

```powershell
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Pruebas\collector\Collect-DpiEvidence.ps1 `
  -EvidenceRoot C:\Pruebas\dpi-evidence `
  -CandidateId V7-C1 `
  -ProcessId 4321 -WindowHandle 0x1A0B2C `
  -ExpectedExecutableSha256 <64 hex> -ExpectedAsarSha256 <64 hex> `
  -Surface application -CaseId app-initial-size `
  -RequestedScalePercent 150 -DeclaredTheme dark `
  -Producer codex-principal
```

Valores admitidos: `-Surface` `application`, `startup-notice`, `installer`, `uninstaller`; `-RequestedScalePercent` 100, 125, 150, 200; `-DeclaredTheme` `light`, `dark`, `system`, `forced-colors`, `not-applicable`. Opcionales: `-AttemptId` (por defecto, la hora UTC) y `-Note`.

Salida en disco, siempre en un directorio nuevo:

`<raíz>\<candidato>\scale-<N>\theme-<tema>\<superficie>\<caso>\<intento>\` con `attempt-started.json`, `report.json` y `report.sha256`.

Un intento existente no se sobrescribe. Un directorio con `attempt-started.json` y sin `report.json` es un intento interrumpido: se conserva y no es un resultado.

| Código | Significado |
| --- | --- |
| 0 | `collected`: informe escrito |
| 2 | `blocked`: informe escrito, con los motivos |
| 3 | Rechazado antes de medir (argumentos, harness o ruta de salida); sin informe |
| otro | Falló el propio script: no es una recolección |

## 4. Cuándo bloquea

`blocked` significa que algo faltó, cambió o no se pudo saber. Motivos (`blockers[].code`):

- Identidad: `process-absent`, `process-exited`, `process-unknown`, `process-changed`, `executable-identity-mismatch`, `executable-unreadable`, `executable-changed-during-measure`, y los equivalentes `asar-…`.
- Ventana: `window-absent`, `window-process-mismatch`, `window-not-visible`, `window-minimized`, `window-not-responding`, `window-changed-during-measure`, `measurement-unknown`.
- Escala: `scale-unknown` (la API no devolvió `S_OK`), `scale-mismatch` (el monitor no informa la escala pedida), `scale-ambiguous` (una ventana per-monitor informa un DPI que contradice la escala).
- Geometría: `geometry-unverified` (no se acredita que los rectángulos sean píxeles físicos).
- Harness: `harness-changed`, `collector-error`.

Todo se lee dos veces. El proceso se mantiene abierto entre ambas lecturas para que su PID no pueda reasignarse, y se comparan hora de creación, ruta de imagen, hashes, propietario del HWND, clase, DPI, monitor y rectángulos. Cualquier diferencia bloquea.

Cada lectura debe ser válida por sí misma: ventana existente, del proceso indicado, visible, sin minimizar y respondiendo; ningún dato desconocido; hilo del recolector en per-monitor durante la lectura y restaurado después; rectángulo del monitor igual al modo de pantalla. Un fallo en cualquiera de las dos bloquea, y el detalle del bloqueo empieza por `first reading` o `second reading` para decir cuál. `geometry.physicalVerified` solo es `true` si lo acreditan ambas.

## 5. Cómo obtener y contrastar DPI real y awareness

Son cuatro datos distintos. No los mezcles.

1. **Escala solicitada**: la que fijas en Configuración → Pantalla dentro de la VM. Va en `-RequestedScalePercent`.
2. **Escala observada** (`scale.observedPercent`): `GetScaleFactorForMonitor` con `S_OK`. Es la única autoridad de escala del recolector. `GetDpiForMonitor` no se usa: Microsoft lo documenta como no apto para un hilo per-monitor y dependiente del awareness de quien llama.
3. **Awareness y DPI de la ventana** (`window.first.windowDpiAwareness`, `windowDpi`): son propiedades de la ventana. Según la documentación de `GetDpiForWindow`:

   | Awareness de la ventana | `windowDpi` |
   | --- | --- |
   | unaware | 96, sea cual sea la escala |
   | system | DPI de sistema del proceso (`process.first.systemDpi`) |
   | per-monitor | DPI del monitor: 96 × escala / 100 (96, 120, 144, 192) |

   Una ventana unaware que informa 96 al 150 % **no es un error de medición**: indica que Windows la escala como mapa de bits. Eso es un hallazgo de fidelidad para el propietario de esa superficie, que decide el supervisor. El recolector lo registra y no lo rechaza.
4. **Lo que dice la aplicación**: `scaleFactor` y `workArea` del display de Electron **que corresponde a la ventana medida** (Electron documenta `bounds` y `workArea` en DIP). Con una sola pantalla basta `screen.getPrimaryDisplay()`. Con más de una, el primario puede ser otro monitor: usa `screen.getDisplayMatching(ventana.getBounds())` y comprueba que es el mismo monitor que el informe (`window.first.monitorDevice`, `monitorRectPx`, `monitorPrimary`). Obténlo tú desde la aplicación y compáralo con `scale.observedPercent / 100` y con `derived.workAreaDip`. No he medido cómo redondea Electron; espera diferencias de una unidad.

El awareness real de Electron y de NSIS **no está determinado todavía**. La ausencia de una declaración en un manifiesto no demuestra el mecanismo ni el valor efectivo; lo dirá la primera medición.

Rectángulos, todos en píxeles físicos cuando `geometry.physicalVerified` es `true`:

- `windowRectPx` (`GetWindowRect`): puede incluir bordes de redimensionado invisibles.
- `dwmFrameBoundsPx`: el marco visible.
- `clientRectPx`, `monitorRectPx`, `workAreaPx`, `displayMode`.

`windowRectPx` y `dwmFrameBoundsPx` no tienen por qué coincidir. Para juzgar si una ventana cabe en el área útil compara `dwmFrameBoundsPx` con `workAreaPx`; el recolector no emite ese juicio.

`derived` es aritmética (píxeles × 100 / escala), no una medición del producto.

## 6. Veredicto del caso

El informe lleva `caseVerdict: not-run` y `certifiesVisualFidelity: false`, siempre. El veredicto (`not-run`, `blocked`, `failed`, `passed`) se escribe en un archivo **nuevo** junto al informe, sin editar `report.json`:

`review-<autor>-<UTC>.json` con: `reportSha256`, `verdict`, `reviewer`, `actions` (lo que se hizo), `artifacts` (capturas con ruta y SHA-256) y `reason`.

Reglas:

- Sin informe: `not-run`.
- Informe `blocked` o intento interrumpido: `blocked`. No se convierte en otra cosa.
- `passed` exige un informe `collected` del mismo candidato y escala, capturas y acciones con sus hashes, y un revisor distinto de quien ejecutó.
- Una captura o un viewport emulado (Playwright, DPR, `emulateMedia`) se rotula «emulado» y no cuenta como DPI nativo.

No hay herramienta que valide estos archivos; es un contrato de formato.

## 7. Límites

- Mide metadatos. No ve lo que la ventana muestra: recortes de texto, nitidez, foco, contraste y Narrador son revisión tuya y del supervisor.
- Zoom del contenido, apariencia guardada y `scaleFactor` de Electron no se pueden leer desde fuera; figuran en `notMeasured`.
- `runtime.os.ProductName` viene del registro y puede decir «Windows 10» en Windows 11; guíate por `CurrentBuild`.
- `theme.windowsAppsUseLightTheme` y `highContrastOn` son el estado de Windows, no el tema que muestra la aplicación.
- El recolector r3 fue validado originalmente solo en un equipo al 150 %, con una pantalla y una ventana sintética (referencia histórica en `delivery.md` del paquete origen r3). No sustituye mediciones en VM ni sobre ARCONTE.
- En el arnés integrado en ARCONTE (`tests\Run-SyntheticTests.ps1`), la carpeta `<OutputDirectory>\results-final\evidence\SYNTHETIC-INJECTED\` se genera con copias temporales alteradas del recolector durante T21–T23; llevan `window.SYNTHETIC_INJECTION` y representan bloqueos sintéticos inyectados, no fallos reales de Windows ni del candidato.

## 8. Fuentes primarias leídas (13 de noviembre de 2026)

- [GetDpiForMonitor](https://learn.microsoft.com/en-us/windows/win32/api/shellscalingapi/nf-shellscalingapi-getdpiformonitor)
- [GetScaleFactorForMonitor](https://learn.microsoft.com/en-us/windows/win32/api/shellscalingapi/nf-shellscalingapi-getscalefactorformonitor)
- [GetDpiForWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getdpiforwindow)
- [GetWindowDpiAwarenessContext](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowdpiawarenesscontext)
- [GetWindowRect](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowrect)
- [DWMWINDOWATTRIBUTE](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwmwindowattribute)
- [IsWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-iswindow)
- [Display de Electron](https://www.electronjs.org/docs/latest/api/structures/display/)

La página de `GetScaleFactorForMonitor` no dice si su valor depende del awareness de quien llama. En la prueba sintética devolvió 150 con `S_OK` desde un hilo unaware en un monitor al 150 %; es una observación en un equipo, no una garantía. Por eso pide contraste con Windows y con Electron.
