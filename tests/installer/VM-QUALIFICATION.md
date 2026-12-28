# Calificación en VM Windows 11 (`vm-qualify-release.ps1`)

> Material histórico para revisión. LAB-EJEMPLO es un nombre ficticio. Los guiones de muestra bloquean la ejecución hasta que el responsable asigne un laboratorio. Las pruebas de la candidata actual se realizan en el PC.

Este documento describe el arnés de pre-vuelo y calificación para artefactos `ARCONTE-Setup-x64.exe` sobre el laboratorio VirtualBox Windows 11 (`LAB-EJEMPLO`), integrando el recolector DPI r3 (`tests/installer/dpi-collector/`).

## Regla de seguridad y modo por defecto

- **Nunca arranca ni modifica VMs por defecto.** Sin `-ExecuteLive` (o pasando explícitamente `-DryRun`), el script opera únicamente en modo lectura y planificación.
- En `-ExecuteLive` solo evalúa las compuertas previas y exige estado `poweroff` de la VM más `>= 6.0 GiB` libres sostenidos durante `>= 45 s`; la ejecución de fases dentro del clon desechable requiere aprobación explícita.
- Compatible con **Windows PowerShell 5.1** y **PowerShell 7+**.

## Criterios de calificación

1. **Integridad y versión del candidato (`-CandidateSetupPath`, `-CandidateVersion`)**:
   - Debe ser un archivo regular (sin symlinks ni junctions surrogates `IO_REPARSE_TAG_SURROGATE`).
   - Se calcula tamaño en bytes, `FileVersionInfo.ProductVersion` (comparado contra `-CandidateVersion` cuando se especifica) y SHA-256 (comparado contra `-ExpectedSetupSha256` si se proporciona).
2. **Integridad del recolector DPI r3**:
   - Verifica en modo estricto `tests/installer/dpi-collector/collector/harness-manifest.json` (`schema = arconte-dpi-qa/harness-manifest/2`, presencia obligatoria de `Collect-DpiEvidence.ps1` y `DpiQa.Native.cs`, nombres válidos sin traversal ni duplicados).
3. **Compuerta de RAM del anfitrión (`5 × >= 6.0 GiB / 48 s >= 45 s`)**:
   - Mide `Win32_OperatingSystem.FreePhysicalMemory`.
   - En `-DryRun` registra una lectura instantánea y si cumple el umbral (`>= 6.0 GiB`).
   - En `-ExecuteLive` exige `-MinFreeRamGiB >= 6.0`, `-RamSamples >= 5` y una ventana real medida por cronómetro `>= 45 s` (por defecto `5` muestras cada `12 s` = `48 s`) con la VM en estado `poweroff`.
4. **Estado de VirtualBox (solo lectura)**:
   - Busca `VBoxManage.exe` (`CommandType Application` o ruta por defecto) y consulta `showvminfo <VmName> --machinereadable` sin arrancar, clonar ni escribir.
5. **Validación de `-EvidenceRoot` (opcional)**:
   - Aplica la regla de `dpi-collector/GUIA.md`: disco local fijo (`DriveType = Fixed`), sin rutas UNC (`\\` o `//`), sin comodines (`*?`), sin apuntar a un archivo existente, sin carpetas de OneDrive y sin ningún `ReparsePoint` en toda la cadena de directorios.
6. **Seguridad de `-ReportPath` (opcional)**:
   - No sobrescribe archivos existentes (`CreateNew`), rechaza colisiones con los binarios evaluados o `tests/installer/dpi-collector/`, y no atraviesa symlinks/junctions surrogates.
7. **Plan estructurado de 5 fases**:
   1. `cold-clone-and-ram-gate`: Prefijo clon en frío + compuerta `5 × >= 6.0 GiB / >= 45 s` sobre `LAB-EJEMPLO` (`poweroff`).
   2. `clean-install-and-manifest`: Instalación limpia validando `ARCONTE.exe`, `resources/app.asar`, `resources/mcp-bridges/src/bridge-policy.mjs`, `resources/arconte-bar/ArconteBar.exe`, `resources/egm/LICENSE`, `resources/egm/NOTICE` y manifiesto NSIS `>= 687` archivos.
   3. `upgrade-from-baseline`: Actualización desde línea base `0.1.11` o `0.1.13` preservando datos de usuario.
   4. `dpi-r3-collection`: Recolección DPI r3 con `Collect-DpiEvidence.ps1` a escalas `100`, `125`, `150` y `200` %.
   5. `clean-uninstall`: Desinstalación limpia comprobando retiro de binarios y accesos.

## Uso en `-DryRun`

Escribe el reporte JSON fuera del repositorio (por ejemplo en `$env:TEMP`) en una ruta que no exista aún:

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass `
  -File tests\installer\vm-qualify-release.ps1 `
  -CandidateSetupPath dist\ARCONTE-Setup-x64.exe `
  -CandidateVersion 0.1.17 `
  -ReportPath "$env:TEMP\vm-qualify-0117.json" `
  -DryRun
```
