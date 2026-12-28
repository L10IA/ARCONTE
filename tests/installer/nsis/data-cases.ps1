# Express removal of the user's tasks when uninstalling.
# Dot-sourced by run-harness.ps1 after update-cases.ps1, whose installers and
# helpers it uses. The data folder is the synthetic product's own,
# %LOCALAPPDATA%\nsis-update-<run>-data\state: bootstrap.nsi compiles that name
# in, and no harness program names ARCONTE's.

$dataParent = Join-Path $env:LOCALAPPDATA "$up-data"
$dataRoot = "$dataParent\state"
$roamingDecoy = Join-Path $env:APPDATA $up
$dataPhrase = '--arconte-delete-data=eliminar-mis-datos-de-arconte'

function Remove-Synthetic([string]$Path, [string]$Leaf, [string]$Parent) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if ((Split-Path -Leaf $Path) -ne $Leaf -or (Split-Path -Parent $Path) -ne $Parent.TrimEnd('\') -or $Leaf -notmatch "^nsis-update-$([regex]::Escape($runId))(-data)?$") { throw "Refusing to delete $Path" }
    if ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($Path); return }
    Get-ChildItem -LiteralPath $Path -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue | ForEach-Object { [IO.Directory]::Delete($_.FullName) }
    Remove-Item -LiteralPath $Path -Recurse -Force
}
function Remove-Data { Remove-Synthetic $dataParent "$up-data" $env:LOCALAPPDATA; Remove-Synthetic $roamingDecoy $up $env:APPDATA }
function New-Database([string]$Path, [string]$Kind, [switch]$Wal) {
    node (Join-Path $PSScriptRoot 'make-db.mjs') $Path $Kind $(if ($Wal) { 'wal' }) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not make the synthetic database' }
}
# A data folder as the application leaves it: the database, the marker the
# proposed version adds, what Chromium keeps next to them, and files of the
# user's that ARCONTE knows nothing about, one of them inside Chromium's cache.
function New-Data([string]$Kind = 'claimed', [switch]$NoMarker, [switch]$Wal, [switch]$Bare, [string]$Root = $dataRoot) {
    if ($Root -eq $dataRoot) { Remove-Data }
    New-Item -ItemType Directory -Force $Root | Out-Null
    if (-not $NoMarker) { [IO.File]::WriteAllText("$Root\.arconte-data-root", "ARCONTE data root 1`r`n") }
    if ($Kind -ne 'none') { New-Database "$Root\arconte.sqlite" $Kind -Wal:$Wal }
    if (-not $Bare) {
        New-Item -ItemType Directory -Force "$Root\Cache\Cache_Data", "$Root\Local Storage\leveldb", "$Root\Cache\mi-proyecto" | Out-Null
        Set-Content -LiteralPath "$Root\Cache\Cache_Data\f_000001" 'caché' -NoNewline; Set-Content -LiteralPath "$Root\Local Storage\leveldb\000003.log" 'estado' -NoNewline
        Set-Content -LiteralPath "$Root\Preferences" '{}' -NoNewline; Set-Content -LiteralPath "$Root\Local State" '{}' -NoNewline
        Set-Content -LiteralPath "$Root\mi-archivo.txt" 'archivo del usuario' -NoNewline; Set-Content -LiteralPath "$Root\Cache\mi-proyecto\fuente.txt" 'proyecto del usuario dentro de la caché' -NoNewline
    }
}
function Get-Data([string]$Root = $dataParent) { Get-Snapshot $Root }
function Get-DataFiles([string]$Root = $dataRoot) { if (Test-Path -LiteralPath $Root) { Get-Files $Root } else { '(no existe)' } }
function New-DataScenario([string]$Name) {
    $s = New-Scenario $Name
    if ((Invoke-Setup 'up2' $s) -ne 0) { throw "Could not install for $Name" }
    $s.Before = Get-UpState $s
    $s
}
function Invoke-Uninstall($s, [string]$Flags = '') { Start-Harness 'up2-uninstall.exe' "/S $Flags _?=$($s.Dir)" }
function Test-Uninstalled($s) { -not (Test-Path -LiteralPath $s.Dir) -and -not (Test-Path "HKCU:\Software\$up") -and -not (Test-Path "HKCU:\Software\$up-uninstall") }
function Add-Data([string]$Case, $Exit, $Expected, $Condition, [string]$Note = '') { Add-Result 'data' $Case $Exit $Expected $Condition $Note }
$number = 0
$trio = 'arconte.sqlite,arconte.sqlite-shm,arconte.sqlite-wal'
$keptFiles = '.arconte-data-root,Cache\Cache_Data\f_000001,Cache\mi-proyecto\fuente.txt,Local State,Local Storage\leveldb\000003.log,mi-archivo.txt,Preferences'
function Join-Files([string[]]$Lists) { (($Lists | ForEach-Object { $_ -split ',' }) | Sort-Object) -join ',' }
$journalMagic = [byte[]](0xD9, 0xD5, 0x05, 0xF9, 0x20, 0xA1, 0x63, 0xD7, 0, 0, 0, 0)
# New-Legacy, from update-cases.ps1, makes a shortcut with this object, which that file has released by now.
$shellForUpdate = New-Object -ComObject WScript.Shell

try {
    # ---------- The templates ----------
    $patched = Get-Content -LiteralPath (Join-Path $prepared.patchedTemplates 'uninstaller.nsh') -Raw
    Add-Result 'build' 'la copia parcheada de la plantilla ya no borra %APPDATA% con --delete-app-data' 0 0 ($patched -match 'StrCpy \$isDeleteAppData "0"\r?\n  \$\{endIf\}' -and $patched -notmatch '\$\{else\}\r?\n    StrCpy \$isDeleteAppData "1"')
    $patched = Get-Content -LiteralPath (Join-Path $prepared.patchedTemplates 'include\installer.nsh') -Raw
    $original = Get-Content -LiteralPath (Join-Path $prepared.originalTemplates 'include\installer.nsh') -Raw
    Add-Result 'build' 'la copia parcheada de la plantilla ya no copia el instalador al perfil del usuario, y la original sí' 0 0 ($patched -notmatch '(?m)^\s*!insertmacro copyFile "\$EXEPATH"' -and $patched -match 'ARCONTE: the installer is not copied' -and
        $original -match '(?m)^\s*!insertmacro copyFile "\$EXEPATH" "\$LOCALAPPDATA\\\$\{APP_INSTALLER_STORE_FILE\}"')

    # ---------- A file called uninstallerIcon.ico is the user's ----------
    $iconText = 'archivo del usuario llamado como el icono suelto'
    $s = New-DataScenario 'd-icono'; Set-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" $iconText -NoNewline; $e = Invoke-Uninstall $s
    Add-Data 'desinstalar con un archivo ajeno llamado uninstallerIcon.ico: queda en su carpeta, él solo e intacto' $e 0 ((Get-Files $s.Dir) -eq 'uninstallerIcon.ico' -and (Get-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" -Raw) -eq $iconText -and -not (Test-Path "HKCU:\Software\$up")) (Get-Files $s.Dir)

    $s = New-DataScenario 'd-icono-enlace'; $target = "$($s.Root)\objetivo"; New-Item -ItemType Directory $target | Out-Null; Set-Content -LiteralPath "$target\dato.txt" 'dato ajeno' -NoNewline
    New-Item -ItemType Junction -Path "$($s.Dir)\uninstallerIcon.ico" -Target $target | Out-Null; $e = Invoke-Uninstall $s
    $link = Get-Item -LiteralPath "$($s.Dir)\uninstallerIcon.ico" -Force -ErrorAction SilentlyContinue
    Add-Data 'desinstalar con un junction llamado uninstallerIcon.ico: no se borra ni se sigue' $e 0 ($link -and ($link.Attributes -band [IO.FileAttributes]::ReparsePoint) -and (Get-Content -LiteralPath "$target\dato.txt" -Raw) -eq 'dato ajeno' -and @(Get-ChildItem -LiteralPath $target -Force).Count -eq 1 -and -not (Test-Path -LiteralPath "$($s.Dir)\$up.exe"))
    [IO.Directory]::Delete("$($s.Dir)\uninstallerIcon.ico")

    $s = New-Installed 'd-icono-actualiza'; Set-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" $iconText -NoNewline; $e = Invoke-Setup 'up2' $s
    Add-Data 'actualizar con un archivo ajeno llamado uninstallerIcon.ico: sigue en su sitio, intacto' $e 0 ((Test-Updated $s) -and (Test-Settled $s) -and (Get-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" -Raw) -eq $iconText)

    $s = New-Installed 'd-icono-falla'; Set-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" $iconText -NoNewline; $s.Before = Get-UpState $s; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed'
    Add-Data 'actualización que falla con ese archivo ajeno: todo vuelve idéntico, él incluido' $e 2 ((Get-UpState $s) -eq $s.Before -and (Test-Settled $s) -and (Get-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" -Raw) -eq $iconText)

    $s = New-Legacy 'd-icono-0.1.1' -Marker; Set-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" $iconText -NoNewline; $e = Invoke-Setup 'up2' $s
    Add-Data 'actualizar una anterior tipo 0.1.1 que tiene ese archivo: se actualiza y el archivo sigue intacto' $e 0 ((Test-Updated $s) -and (Test-Settled $s) -and (Get-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" -Raw) -eq $iconText) (Get-Files $s.Dir)

    $s = New-Legacy 'd-icono-0.1.0'; Set-Content -LiteralPath "$($s.Dir)\uninstallerIcon.ico" $iconText -NoNewline; $s.Before = Get-UpState $s; $e = Invoke-Setup 'up2' $s
    Add-Data 'actualizar una anterior tipo 0.1.0 que tiene ese archivo: cuenta como ajeno, la actualización se rechaza y nada cambia' $e 2 ((Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) (Get-Files $s.Dir)

    # ---------- Kept unless asked ----------
    $s = New-DataScenario 'd-defecto'; New-Data -Wal; $before = Get-Data; $e = Invoke-Uninstall $s
    Add-Data 'desinstalación silenciosa sin pedir nada: se conserva todo, idéntico' $e 0 ((Test-Uninstalled $s) -and (Get-Data) -eq $before) (Get-DataFiles)

    $s = New-DataScenario 'd-actualizar'; New-Data -Wal; $before = Get-Data; $e = Invoke-Setup 'up2' $s $dataPhrase
    Add-Data 'instalar o actualizar con el indicador de borrado: el instalador no borra nada' $e 0 ((Get-Data) -eq $before)

    # ---------- Asked for ----------
    $s = New-DataScenario 'd-datos'; New-Data -Wal; $e = Invoke-Uninstall $s $dataPhrase
    Add-Data 'pedir los datos: se van la base y sus compañeros; lo que guarda Chromium, el marcador y los archivos del usuario se quedan, también el proyecto dentro de la caché' $e 0 ((Test-Uninstalled $s) -and (Get-DataFiles) -eq (Join-Files $keptFiles) -and
        (Get-Content -LiteralPath "$dataRoot\Cache\mi-proyecto\fuente.txt" -Raw) -eq 'proyecto del usuario dentro de la caché' -and (Get-Content -LiteralPath "$dataRoot\Cache\Cache_Data\f_000001" -Raw) -eq 'caché') (Get-DataFiles)

    $s = New-DataScenario 'd-solo-base'; New-Data -Wal -Bare; $e = Invoke-Uninstall $s $dataPhrase
    Add-Data 'pedir los datos cuando en la carpeta solo están la base y el marcador: no queda la carpeta' $e 0 ((Test-Uninstalled $s) -and -not (Test-Path -LiteralPath $dataParent)) (Get-DataFiles)

    foreach ($companion in @(@('-wal con la magia exacta 0x377f0682', '-wal', [byte[]](0x37, 0x7F, 0x06, 0x82, 0, 0, 0, 0)), @('-wal con la magia exacta 0x377f0683', '-wal', [byte[]](0x37, 0x7F, 0x06, 0x83, 0, 0, 0, 0)), @('-wal vacío', '-wal', [byte[]]@()),
            @('-journal con su magia', '-journal', $journalMagic), @('-journal con la cabecera a ceros', '-journal', [byte[]](0, 0, 0, 0, 0, 0, 0, 0, 1, 2)), @('-journal vacío', '-journal', [byte[]]@()),
            @('-shm con su número de formato', '-shm', [byte[]](0x18, 0xE2, 0x2D, 0x00, 0, 0, 0, 0)), @('-shm vacío', '-shm', [byte[]]@()))) {
        $number++; $s = New-DataScenario "d-comp-$number"; New-Data 'claimed' -Bare; [IO.File]::WriteAllBytes("$dataRoot\arconte.sqlite$($companion[1])", $companion[2]); $e = Invoke-Uninstall $s $dataPhrase
        Add-Data "compañero $($companion[0]): se va con la base" $e 0 ((Test-Uninstalled $s) -and -not (Test-Path -LiteralPath $dataParent)) (Get-DataFiles)
    }

    # ---------- Consent that is not consent ----------
    foreach ($bad in @(@('frase equivocada', '--arconte-delete-data=si'), @('indicador sin valor', '--arconte-delete-data'), @('mayúsculas distintas', '--arconte-delete-data=ELIMINAR-MIS-DATOS-DE-ARCONTE'),
            @('frase con algo añadido', '--arconte-delete-data=eliminar-mis-datos-de-arconte-ya'), @('indicador de electron-builder', '--delete-app-data'))) {
        $number++; $s = New-DataScenario "d-no-pedido-$number"; New-Data -Wal; $before = Get-Data
        New-Item -ItemType Directory -Force $roamingDecoy | Out-Null; Set-Content -LiteralPath "$roamingDecoy\ajeno.txt" 'no tocar' -NoNewline
        $e = Invoke-Uninstall $s $bad[1]
        Add-Data "$($bad[0]) ($($bad[1])): no desinstala ni borra nada" $e 2 ((Get-UpState $s) -eq $s.Before -and (Get-Data) -eq $before -and (Get-Content -LiteralPath "$roamingDecoy\ajeno.txt" -Raw) -eq 'no tocar')
    }

    # ---------- What is not recognised is kept, all of it ----------
    foreach ($unknown in @(@('sin marcador de la aplicación', { New-Data -NoMarker -Wal }), @('base sin marca de ARCONTE, como la deja la versión actual', { New-Data 'unclaimed' }), @('base con la marca de otra aplicación', { New-Data 'other' }),
            @('archivo de texto llamado arconte.sqlite', { New-Data 'none'; Set-Content -LiteralPath "$dataRoot\arconte.sqlite" ('x' * 300) -NoNewline }),
            @('carpeta llamada arconte.sqlite', { New-Data 'none'; New-Item -ItemType Directory "$dataRoot\arconte.sqlite" | Out-Null; Set-Content -LiteralPath "$dataRoot\arconte.sqlite\dato.txt" 'x' }),
            @('marcador que empieza igual y sigue con otra cosa', { New-Data -Wal; [IO.File]::WriteAllText("$dataRoot\.arconte-data-root", "ARCONTE data root 1`r`ny algo distinto") }),
            @('marcador con otras mayúsculas', { New-Data -Wal; [IO.File]::WriteAllText("$dataRoot\.arconte-data-root", "arconte data root 1`r`n") }),
            @('marcador sin el final de línea', { New-Data -Wal; [IO.File]::WriteAllText("$dataRoot\.arconte-data-root", 'ARCONTE data root 1') }),
            @('el marcador es una carpeta', { New-Data -NoMarker -Wal; New-Item -ItemType Directory "$dataRoot\.arconte-data-root" | Out-Null }),
            @('el marcador es un junction a una carpeta', { New-Data -NoMarker -Wal; New-Item -ItemType Directory "$($s.Root)\otra" | Out-Null; New-Item -ItemType Junction -Path "$dataRoot\.arconte-data-root" -Target "$($s.Root)\otra" | Out-Null }),
            @('compañero -wal que es un texto ajeno', { New-Data 'claimed'; Set-Content -LiteralPath "$dataRoot\arconte.sqlite-wal" 'no soy un wal' -NoNewline }),
            @('compañero -wal con tres bytes de la magia y el cuarto distinto', { New-Data 'claimed'; [IO.File]::WriteAllBytes("$dataRoot\arconte.sqlite-wal", [byte[]](0x37, 0x7F, 0x06, 0x99, 1, 2, 3, 4)) }),
            @('compañero -shm que es un texto ajeno', { New-Data 'claimed' -Wal; Set-Content -LiteralPath "$dataRoot\arconte.sqlite-shm" 'notas mías, no un índice' -NoNewline }),
            @('compañero -journal que es un texto ajeno', { New-Data 'claimed' -Wal; Set-Content -LiteralPath "$dataRoot\arconte.sqlite-journal" 'diario personal' -NoNewline }),
            @('compañero -journal con la magia incompleta', { New-Data 'claimed'; [IO.File]::WriteAllBytes("$dataRoot\arconte.sqlite-journal", [byte[]](0xD9, 0xD5, 0x05, 0xF9, 0x20, 0xA1, 0x63, 0x00)) }),
            @('compañero -shm que es una carpeta', { New-Data 'claimed'; New-Item -ItemType Directory "$dataRoot\arconte.sqlite-shm" | Out-Null }))) {
        $number++; $s = New-DataScenario "d-no-reconoc-$number"; & $unknown[1]; $before = Get-Data; $e = Invoke-Uninstall $s $dataPhrase
        Add-Data "$($unknown[0]): la aplicación se desinstala y los datos se conservan idénticos" $e 3 ((Test-Uninstalled $s) -and (Get-Data) -eq $before) (Get-DataFiles)
    }

    # ---------- Never through a link, never another folder ----------
    $s = New-DataScenario 'd-raiz-enlace'; Remove-Data; $target = "$($s.Root)\datos-de-otro"; New-Data -Wal -Root $target; $before = Get-Snapshot $target
    New-Item -ItemType Directory $dataParent | Out-Null; New-Item -ItemType Junction -Path $dataRoot -Target $target | Out-Null; $e = Invoke-Uninstall $s $dataPhrase
    Add-Data 'la carpeta de datos es un junction a otra con marcador y base válidos: no se toca nada' $e 3 ((Test-Uninstalled $s) -and (Get-Snapshot $target) -eq $before -and (Test-Path -LiteralPath $dataRoot))

    $s = New-DataScenario 'd-padre-enlace'; Remove-Data; $target = "$($s.Root)\datos-padre"; New-Data -Wal -Root "$target\state"; $before = Get-Snapshot $target
    New-Item -ItemType Junction -Path $dataParent -Target $target | Out-Null; $e = Invoke-Uninstall $s $dataPhrase
    Add-Data 'la carpeta que contiene la de datos es un junction: no se toca nada de donde lleva' $e 3 ((Test-Uninstalled $s) -and (Get-Snapshot $target) -eq $before -and (Test-Path -LiteralPath $dataParent))

    $s = New-DataScenario 'd-otra-raiz'; New-Data -Wal -Bare; $other = "$($s.Root)\datos-elegidos"; New-Data -Wal -Root $other; $before = Get-Snapshot $other
    $env:ARCONTE_DATA_DIR = $other; try { $e = Invoke-Uninstall $s $dataPhrase } finally { $env:ARCONTE_DATA_DIR = $null }
    Add-Data 'ARCONTE_DATA_DIR apunta a otra carpeta de datos: esa no se toca; la predeterminada sí' $e 0 ((Test-Uninstalled $s) -and (Get-Snapshot $other) -eq $before -and -not (Test-Path -LiteralPath $dataParent))

    # ---------- In use: no false success ----------
    foreach ($held in @(@('la base', ''), @('el -wal', '-wal'), @('el -shm', '-shm'))) {
        $number++; $s = New-DataScenario "d-abierto-$number"; New-Data -Wal; $before = Get-Data; $handle = [IO.File]::Open("$dataRoot\arconte.sqlite$($held[1])", 'Open', 'Read', 'ReadWrite')
        try { $e = Invoke-Uninstall $s $dataPhrase } finally { $handle.Dispose() }
        # Compared once the case's own handle is closed.
        $nothing = (Get-UpState $s) -eq $s.Before -and (Get-Data) -eq $before; $r = Invoke-Uninstall $s $dataPhrase
        Add-Data "otro programa tiene abierto $($held[0]): no se desinstala ni se borra nada; al cerrarlo, todo termina" $e 2 ($nothing -and $r -eq 0 -and (Test-Uninstalled $s) -and (Get-DataFiles) -eq (Join-Files $keptFiles)) "nada-cambió=$nothing después=$r"
    }

    # The lock appears after the application is gone. /HOLD= is a seam of the
    # harness's uninstaller only: it waits there until the signal file is removed.
    $s = New-DataScenario 'd-tarde'; New-Data -Wal; $signal = "$($s.Root)\en-espera"
    $process = Start-Process -FilePath (Join-Path $work 'up2-uninstall.exe') -ArgumentList "/S $dataPhrase /HOLD=`"$signal`" _?=$($s.Dir)" -PassThru -WindowStyle Hidden
    for ($wait = 0; $wait -lt 100 -and -not (Test-Path -LiteralPath $signal); $wait++) { Start-Sleep -Milliseconds 100 }
    $reached = (Test-Path -LiteralPath $signal) -and -not (Test-Path -LiteralPath "$($s.Dir)\$up.exe")
    $handle = [IO.File]::Open("$dataRoot\arconte.sqlite", 'Open', 'Read', 'ReadWrite')
    try { Remove-Item -LiteralPath $signal -ErrorAction SilentlyContinue; $process.WaitForExit(60000) | Out-Null; $e = $process.ExitCode } finally { $handle.Dispose() }
    $pending = (Test-Path -LiteralPath "$($s.Dir)\Uninstall $up.exe") -and (Test-Path "HKCU:\Software\$up-uninstall") -and (Get-DataFiles) -eq (Join-Files $keptFiles, $trio)
    $r = Invoke-Uninstall $s $dataPhrase
    Add-Data 'la base queda en uso después de retirar la aplicación: devuelve 2, el desinstalador sigue instalado y la base intacta; al repetir, termina' $e 2 ($reached -and $pending -and $r -eq 0 -and (Test-Uninstalled $s) -and (Get-DataFiles) -eq (Join-Files $keptFiles)) "alcanzado=$reached pendiente=$pending después=$r"

    # ---------- The application was not removed: nothing is purged ----------
    $s = New-DataScenario 'd-app-uso'; New-Data -Wal; $before = Get-Data; $handle = [IO.File]::Open("$($s.Dir)\shared.dll", 'Open', 'Read', 'None')
    try { $e = Invoke-Uninstall $s $dataPhrase } finally { $handle.Dispose() }
    Add-Data 'un archivo de la aplicación está en uso y la desinstalación no se hace: los datos pedidos no se tocan' $e 2 ((Get-UpState $s) -eq $s.Before -and (Get-Data) -eq $before)

    $s = New-Installed 'd-act-pend'; New-Data -Wal; $before = Get-Data; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'; Remove-Item -LiteralPath (Get-Journal AgentPath) -Force
    $state = Get-UpState $s; $r = Invoke-Uninstall $s $dataPhrase
    Add-Data 'hay una actualización sin resolver: el desinstalador se detiene y los datos pedidos no se tocan' $r 2 ($e -eq 77 -and (Get-UpState $s) -eq $state -and (Get-Data) -eq $before)
}
finally { Remove-Data; [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shellForUpdate) }
Add-Result 'data' 'los casos de datos no dejan su carpeta sintética' 0 0 (-not (Test-Path -LiteralPath $dataParent) -and -not (Test-Path -LiteralPath $roamingDecoy))
