<#
Exercises the directory guards, the staged removal and the shortcut handling of
build/installer.nsh without installing ARCONTE. See README.md in this folder.

Small NSIS programs compiled from the real installer.nsh act only on synthetic
folders inside a work directory that this script creates under the user's
temporary folder, and on a registry key of its own under HKCU\Software. Both are
removed at the end. Exit code 0 means every case matched.
#>
param(
    # electron-builder's tool cache; it holds makensis and the NSIS plugins.
    [string]$Cache = $(if ($env:ELECTRON_BUILDER_CACHE) { $env:ELECTRON_BUILDER_CACHE } else { Join-Path $env:LOCALAPPDATA 'electron-builder\Cache' }),
    [string]$ResultPath,
    # Adds read-only checks against the ARCONTE registration of this machine.
    [switch]$IncludeHostRegistration
)
$ErrorActionPreference = 'Stop'
$app = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
$nsh = Join-Path $app 'build\installer.nsh'
# A harness built against the old, hard-coded startup key would change the real
# user's Run entry. Stop before even the shortcuts-only uninstaller is built.
$installerSources = Get-ChildItem -LiteralPath (Join-Path $app 'build') -Filter 'installer*.nsh' -File |
    ForEach-Object { Get-Content -LiteralPath $_.FullName }
if (-not ($installerSources -match '\$\{ARCONTE_BAR_RUN_KEY\}') -or
    ($installerSources -match '^\s*\w+\s+HKCU\s+"Software\\Microsoft\\Windows\\CurrentVersion\\Run"')) {
    throw 'The installer must isolate the ArconteBar Run key before running the NSIS harness.'
}
$afterPack = Join-Path $app 'build\after-pack.cjs'
$templates = Join-Path $app 'node_modules\app-builder-lib\templates\nsis'
$unpacked = Join-Path $app 'dist\win-unpacked'
if (-not $ResultPath) { $ResultPath = Join-Path $app 'test-results\installer-nsis\results.json' }
$productGuid = '6ab8e295-cdd8-5a3b-972c-f708a253222d'

$makensis = Get-ChildItem -LiteralPath $Cache -Filter makensis.exe -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Directory.Name -eq 'Bin' } | Select-Object -First 1
$plugins = Get-ChildItem -LiteralPath $Cache -Filter WinShell.dll -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Directory.Name -eq 'x86-unicode' } | Select-Object -First 1
if (-not $makensis -or -not $plugins) { throw "makensis or the NSIS plugins were not found under $Cache. Run 'npm run package:win' once, or pass -Cache." }
$env:NSISDIR = $makensis.Directory.Parent.FullName
$pluginDirectory = $plugins.Directory.FullName

# ---------- Work directory and registry key owned by this run ----------
$runId = [guid]::NewGuid().ToString()
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$work = Join-Path $temp "nsis-harness-$runId"
# electron-builder appends the application folder only when the chosen path does
# not already mention the product, so the work path must not mention it either.
if ($work -match 'arconte') { throw "The temporary folder path contains the product name; the directory cases cannot run from $temp." }
New-Item -ItemType Directory -Path $work | Out-Null   # fails if it already exists
Set-Content -LiteralPath (Join-Path $work '.nsis-harness-work') -Value $runId
$regName = "nsis-harness-$runId"
$regPath = "HKCU:\Software\$regName"

function Remove-Links([string]$Root) {
    # Deletes junctions themselves, never what they point at.
    Get-ChildItem -LiteralPath $Root -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue |
        ForEach-Object { [IO.Directory]::Delete($_.FullName) }
}
function Remove-Work {
    # Recursive deletion is allowed only for the directory this run created.
    $full = [IO.Path]::GetFullPath($work).TrimEnd('\')
    if (-not (Test-Path -LiteralPath $full)) { return }
    $marker = Join-Path $full '.nsis-harness-work'
    $item = Get-Item -LiteralPath $full -Force
    if ((Split-Path -Parent $full) -ne $temp -or
        (Split-Path -Leaf $full) -ne "nsis-harness-$runId" -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not (Test-Path -LiteralPath $marker -PathType Leaf) -or
        (Get-Content -LiteralPath $marker -Raw).Trim() -ne $runId) {
        throw "Refusing to delete ${full}: it is not the work directory of this run."
    }
    Remove-Links $full
    if (Get-ChildItem -LiteralPath $full -Recurse -Force -Attributes ReparsePoint) { throw "Refusing to delete ${full}: it still contains links." }
    Remove-Item -LiteralPath $full -Recurse -Force
}
function Unlock-Record {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\$regName", [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
        [Security.AccessControl.RegistryRights]'ReadKey, ChangePermissions')
    if (-not $key) { return }
    try {
        $acl = $key.GetAccessControl()
        foreach ($rule in @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | Where-Object AccessControlType -eq 'Deny')) { [void]$acl.RemoveAccessRule($rule) }
        $key.SetAccessControl($acl)
    } finally { $key.Dispose() }
}
function Lock-Record {
    # Makes the harness key read-only for this user, so that NSIS cannot write to it.
    # New-Item -Force would recreate an existing key and drop its values.
    if (-not (Test-Path -LiteralPath $regPath)) { New-Item -Path $regPath | Out-Null }
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\$regName", [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
        [Security.AccessControl.RegistryRights]'ReadKey, ChangePermissions')
    try {
        $acl = $key.GetAccessControl()
        $acl.AddAccessRule([Security.AccessControl.RegistryAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,
            [Security.AccessControl.RegistryRights]'SetValue, CreateSubKey, Delete', 'Deny'))
        $key.SetAccessControl($acl)
    } finally { $key.Dispose() }
}
function Clear-Record {
    # Only ever touches the key named after this run.
    if ($regName -ne "nsis-harness-$runId") { throw 'Unexpected registry key name.' }
    Unlock-Record
    Remove-Item -LiteralPath $regPath -Recurse -Force -ErrorAction SilentlyContinue
}
function Set-Record([string]$Path, [string]$Phase) {
    Clear-Record; New-Item -Path $regPath -Force | Out-Null
    Set-ItemProperty -LiteralPath $regPath -Name PendingRemoval -Value $Path
    Set-ItemProperty -LiteralPath $regPath -Name PendingRemovalPhase -Value $Phase
}
function Get-Record { (Get-ItemProperty -LiteralPath $regPath -ErrorAction SilentlyContinue).PendingRemoval }

$results = [Collections.Generic.List[object]]::new()
function Add-Result([string]$Group, [string]$Case, $Exit, $Expected, $Condition, [string]$Note = '') {
    $results.Add([pscustomobject]@{ group = $Group; case = $Case; exit = $Exit; expected = $Expected; ok = ($Exit -eq $Expected -and [bool]$Condition); note = $Note })
}
function Build([string]$Script, [string[]]$Defines) {
    $output = & $makensis.FullName -V2 -INPUTCHARSET UTF8 @Defines (Join-Path $PSScriptRoot $Script) 2>&1
    if ($LASTEXITCODE -ne 0) { $output | Select-Object -Last 30 | Out-Host; throw "makensis failed for $Script" }
}
function Start-Harness([string]$Executable, [string]$Arguments) {
    (Start-Process -FilePath (Join-Path $work $Executable) -ArgumentList $Arguments -Wait -PassThru -WindowStyle Hidden).ExitCode
}
function Get-Snapshot([string]$Directory) {
    if (-not (Test-Path -LiteralPath $Directory)) { return '(eliminada)' }
    (Get-ChildItem -LiteralPath $Directory -Recurse -Force | Sort-Object FullName | ForEach-Object {
        $relative = $_.FullName.Substring($Directory.Length + 1)
        if ($_.PSIsContainer) { "$relative\" } else { "$relative=" + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.Substring(0, 8) }
    }) -join '|'
}
function Get-Files([string]$Directory) {
    (Get-ChildItem -LiteralPath $Directory -Recurse -Force -File | ForEach-Object { $_.FullName.Substring($Directory.Length + 1) } | Sort-Object) -join ','
}

try {
    $prepared = node (Join-Path $PSScriptRoot 'manifest.cjs') $afterPack $work $(if (Test-Path -LiteralPath $unpacked) { $unpacked })
    if ($LASTEXITCODE -ne 0) { throw 'Manifest generation failed' }
    $prepared = $prepared | ConvertFrom-Json

    # ================= Build: replacing the generated template copy =================
    New-Item -ItemType Directory -Path "$work\build-guard" | Out-Null
    $guardCases = node (Join-Path $PSScriptRoot 'templates-guard.cjs') $afterPack "$work\build-guard"
    if ($LASTEXITCODE -ne 0) { throw 'The template copy checks could not run' }
    foreach ($case in ($guardCases | ConvertFrom-Json)) { Add-Result 'build' $case.case 0 0 $case.ok $case.note }
    $synthetic = Join-Path $work 'synthetic-manifest.nsh'
    $manifest = 'ARCONTE.exe', 'locales\en-US.pak', 'locales\es.pak', 'resources.pak', 'resources\app.asar', 'zz-last.dat'
    $unregistered = "Software\$regName\unregistered"

    # An explicit/discovered loose icon would be written by electron-builder
    # outside the update transaction. Refuse that configuration at compile time;
    # the uninstaller still embeds the installer's icon through MUI_UNICON.
    $iconOutput = & $makensis.FullName -V2 -INPUTCHARSET UTF8 "-DNSH=$nsh" "-DTEMPLATES=$templates" "-DPLUGINS=$pluginDirectory" "-DMANIFEST=$synthetic" `
        "-DREGKEY=$unregistered" "-DUNREGKEY=$unregistered\Uninstall" "-DOUT=$work\loose-icon.exe" "-DUNINSTALLER_ICON=$app\build\assets\arconte.ico" (Join-Path $PSScriptRoot 'guard.nsi') 2>&1
    $iconExit = $LASTEXITCODE
    Add-Result 'build' 'icono suelto fuera de la transacción: se rechaza al compilar' $iconExit 1 `
        (($iconOutput -join "`n") -match 'ARCONTE requires an embedded uninstaller icon' -and -not (Test-Path -LiteralPath "$work\loose-icon.exe"))

    Build 'guard.nsi' @("-DNSH=$nsh", "-DTEMPLATES=$templates", "-DPLUGINS=$pluginDirectory", "-DMANIFEST=$synthetic", "-DREGKEY=$unregistered", "-DUNREGKEY=$unregistered\Uninstall", "-DOUT=$work\guard.exe")
    foreach ($variant in @(@('remove', $null), @('remove-staging-not-recorded', 'staging'), @('remove-discarding-not-recorded', 'discarding'))) {
        $defines = @("-DNSH=$nsh", "-DMANIFEST=$synthetic", "-DREGKEY=Software\$regName", "-DOUT=$work\$($variant[0])-writer.exe", "-DUNOUT=$work\$($variant[0]).exe")
        if ($variant[1]) { $defines += "-DFAULT=$($variant[1])" }
        Build 'remove.nsi' $defines
        Start-Process (Join-Path $work "$($variant[0])-writer.exe") -Wait -WindowStyle Hidden
    }
    $shortcutDefines = @("-DNSH=$nsh", "-DTEMPLATES=$templates", "-DPLUGINS=$pluginDirectory", "-DMANIFEST=$synthetic", "-DREGKEY=Software\$regName")
    Build 'shortcuts.nsi' ($shortcutDefines + "-DOUT=$work\shortcuts-install.exe")
    Build 'shortcuts.nsi' ($shortcutDefines + @('-DBUILD_UNINSTALLER', "-DOUT=$work\shortcuts-writer.exe", "-DUNOUT=$work\shortcuts-uninstall.exe"))
    Start-Process (Join-Path $work 'shortcuts-writer.exe') -Wait -WindowStyle Hidden

    # ================= Directory guards =================
    $t = (New-Item -ItemType Directory -Path "$work\guard").FullName
    New-Item -ItemType Directory -Force "$t\vacia", "$t\ocupada", "$t\padre", "$t\padre2\ARCONTE", "$t\destino-real", "$t\Instalación-á\vacía" | Out-Null
    Set-Content "$t\ocupada\proyecto.txt" 'sintético'; Set-Content "$t\padre\otro.txt" 'sintético'; Set-Content "$t\padre2\ARCONTE\mi-repo.txt" 'sintético'
    New-Item -ItemType Junction -Path "$t\enlace" -Target "$t\destino-real" | Out-Null
    function New-Previous([string]$Name) {
        $d = "$t\$Name"; New-Item -ItemType Directory -Force "$d\locales", "$d\resources" | Out-Null
        # elevate.exe: installed by 0.1.0 and 0.1.1, no longer packaged, still ARCONTE's.
        foreach ($file in $manifest + 'Uninstall ARCONTE.exe' + 'resources\elevate.exe') { Set-Content -LiteralPath "$d\$file" 'x' }
        $d
    }
    $clean = New-Previous 'anterior-limpia'
    $rootFile = New-Previous 'anterior-raiz'; Set-Content "$rootFile\mi-proyecto.txt" 'x'
    $subFile = New-Previous 'anterior-subdir'; Set-Content "$subFile\resources\mi-documento.txt" 'x'
    $folder = New-Previous 'anterior-carpeta'; New-Item -ItemType Directory "$folder\proyectos" | Out-Null
    $linked = New-Previous 'anterior-enlace'; Remove-Item "$linked\locales" -Recurse; New-Item -ItemType Junction -Path "$linked\locales" -Target "$t\destino-real" | Out-Null
    $nested = New-Previous 'anterior-á-vacía'; New-Item -ItemType Directory "$nested\locales\extra" | Out-Null
    $looseIcon = New-Previous 'anterior-icono'; Set-Content "$looseIcon\uninstallerIcon.ico" 'archivo del usuario con ese nombre'
    function Test-Guard([string]$Executable, [string]$Case, [string]$Mode, [string]$Directory, [int]$Expected) {
        $out = "$t\out-$($results.Count).txt"
        $exit = Start-Harness $Executable "/MODE=$Mode /OUT=`"$out`" /DIR=`"$Directory`""
        $detail = if (Test-Path $out) { (Get-Content $out -Encoding Unicode -Raw) -replace [regex]::Escape($t), '<t>' } else { '' }
        Add-Result 'guard' $Case $exit $Expected $true "$detail"
    }
    # Hidden section, also reached by /S: 0 accepted, 2 rejected
    Test-Guard guard.exe 'destino inexistente anidado' section "$t\no-existe\sub\ARCONTE" 0
    Test-Guard guard.exe 'carpeta vacía' section "$t\vacia" 0
    Test-Guard guard.exe 'ruta nueva no ASCII' section "$t\Instalación-á\vacía\ARCONTE" 0
    Test-Guard guard.exe 'carpeta ocupada' section "$t\ocupada" 2
    Test-Guard guard.exe 'archivo existente como destino' section "$t\ocupada\proyecto.txt" 2
    Test-Guard guard.exe 'destino nuevo bajo un enlace' section "$t\enlace\ARCONTE" 2
    Test-Guard guard.exe 'el destino es un enlace' section "$t\enlace" 2
    # A folder kept by a sync client carries the reparse attribute without being a link.
    $synced = Get-Item -LiteralPath ([Environment]::GetFolderPath('MyDocuments')) -Force
    if (($synced.Attributes -band [IO.FileAttributes]::ReparsePoint) -and -not $synced.LinkType) {
        Test-Guard guard.exe 'destino nuevo bajo carpeta sincronizada en la nube (solo lectura)' section (Join-Path $synced.FullName "zz-nsis-harness-$runId\app") 0
    }
    Test-Guard guard.exe 'barra final' section "$t\vacia\" 0
    Test-Guard guard.exe 'ruta con ..' section "$t\ocupada\..\vacia" 0
    Test-Guard guard.exe 'modo todos los usuarios' allusers "$t\vacia" 2
    # Directory page callback: 10 means Siguiente enabled
    Test-Guard guard.exe 'página: padre ocupado, subcarpeta ARCONTE nueva' verify "$t\padre" 10
    Test-Guard guard.exe 'página: padre cuya subcarpeta ARCONTE está ocupada' verify "$t\padre2" 2
    Test-Guard guard.exe 'página: ruta nueva que menciona ARCONTE' verify "$t\padre\ARCONTE nuevo" 10
    Test-Guard guard.exe 'página: ruta ocupada que menciona ARCONTE' verify "$t\padre2\ARCONTE" 2
    Test-Guard guard.exe 'página: bajo un enlace' verify "$t\enlace" 2
    # Scan of a previous installation: 20 only packaged files, 21 something else
    Test-Guard guard.exe 'anterior: solo archivos de ARCONTE' scan $clean 20
    Test-Guard guard.exe 'anterior: archivo ajeno en la raíz' scan $rootFile 21
    Test-Guard guard.exe 'anterior: archivo ajeno en subcarpeta empaquetada' scan $subFile 21
    Test-Guard guard.exe 'anterior: carpeta ajena' scan $folder 21
    Test-Guard guard.exe 'anterior: subcarpeta empaquetada es un enlace' scan $linked 21
    Test-Guard guard.exe 'anterior: carpeta ajena dentro de subcarpeta' scan $nested 21
    Test-Guard guard.exe 'anterior: carpeta inexistente' scan "$t\no-hay" 20
    Test-Guard guard.exe 'anterior: un archivo llamado uninstallerIcon.ico es ajeno como cualquier otro' scan $looseIcon 21
    if ($IncludeHostRegistration -and (Test-Path "$work\packaged-manifest.nsh")) {
        $registered = (Get-ItemProperty "HKCU:\Software\$productGuid" -ErrorAction SilentlyContinue).InstallLocation
        if ($registered) {
            Build 'guard.nsi' @("-DNSH=$nsh", "-DTEMPLATES=$templates", "-DPLUGINS=$pluginDirectory", "-DMANIFEST=$work\packaged-manifest.nsh", "-DREGKEY=Software\$productGuid",
                "-DUNREGKEY=Software\Microsoft\Windows\CurrentVersion\Uninstall\$productGuid", "-DOUT=$work\guard-host.exe")
            Test-Guard guard-host.exe 'anfitrión: instalación registrada exacta (solo lectura)' section $registered 0
            Test-Guard guard-host.exe 'anfitrión: destino nuevo con versión anterior registrada (solo lectura)' section "$t\no-existe\ARCONTE" 0
            Test-Guard guard-host.exe 'anfitrión: escaneo de la instalación registrada (solo lectura)' scan $registered 20
        }
    }
    # The seam that holds the uninstaller before it deletes data is the harness's alone.
    $seam = @("-DNSH=$nsh", "-DMANIFEST=$synthetic", "-DREGKEY=Software\$regName", "-DOUT=$work\seam-writer.exe", "-DUNOUT=$work\seam.exe", '-DDEFINE_PURGE_SEAM')
    $output = (& $makensis.FullName -V2 -INPUTCHARSET UTF8 @seam (Join-Path $PSScriptRoot 'remove.nsi') 2>&1) -join "`n"
    Add-Result 'build' 'un programa que define la costura sin declararse arnés no compila' $LASTEXITCODE 1 ($output -match 'ArconteDataBeforePurge is a seam of the test harness' -and -not (Test-Path "$work\seam-writer.exe"))
    $output = (& $makensis.FullName -V2 -INPUTCHARSET UTF8 @seam '-DARCONTE_TEST_HARNESS' (Join-Path $PSScriptRoot 'remove.nsi') 2>&1) -join "`n"
    Add-Result 'build' 'el mismo programa, declarado arnés, compila' $LASTEXITCODE 0 (Test-Path "$work\seam-writer.exe")

    # The functions that delete the user's data give registers and stack back as they were,
    # when they find nothing and when they do their work on a synthetic data folder.
    $registersParent = Join-Path $env:LOCALAPPDATA "nsis-harness-$runId-data"
    Build 'data-registers.nsi' @("-DNSH=$nsh", "-DMANIFEST=$synthetic", "-DREGKEY=Software\$regName", "-DDATADIR=nsis-harness-$runId-data\state", "-DOUT=$work\data-registers-writer.exe", "-DUNOUT=$work\data-registers.exe")
    Start-Process (Join-Path $work 'data-registers-writer.exe') -Wait -WindowStyle Hidden
    try {
        $out = "$t\registros-datos-1.txt"
        $exit = Start-Harness 'data-registers.exe' "/S /OUT=`"$out`" /ROOT=`"$t\no-hay-datos`" _?=$t"
        Add-Result 'guard' 'las funciones de datos conservan registros y pila cuando no encuentran nada' $exit 30 $true "$(if (Test-Path $out) { Get-Content $out -Encoding Unicode -Raw })"
        New-Item -ItemType Directory -Force "$registersParent\state" | Out-Null
        [IO.File]::WriteAllText("$registersParent\state\.arconte-data-root", "ARCONTE data root 1`r`n")
        node (Join-Path $PSScriptRoot 'make-db.mjs') "$registersParent\state\arconte.sqlite" claimed wal | Out-Null
        [IO.File]::WriteAllBytes("$registersParent\state\arconte.sqlite-journal", [byte[]](0xD9, 0xD5, 0x05, 0xF9, 0x20, 0xA1, 0x63, 0xD7, 0, 0, 0, 0))
        $out = "$t\registros-datos-2.txt"
        $exit = Start-Harness 'data-registers.exe' "/S /OUT=`"$out`" /ROOT=`"$t\no-hay-datos`" /DELETE _?=$t"
        Add-Result 'guard' 'las funciones de datos conservan registros y pila al reconocer y eliminar una base sintética' $exit 30 (-not (Test-Path -LiteralPath $registersParent)) "$(if (Test-Path $out) { Get-Content $out -Encoding Unicode -Raw })"
    } finally {
        if ((Test-Path -LiteralPath $registersParent) -and (Split-Path -Leaf $registersParent) -eq "nsis-harness-$runId-data" -and -not (Get-ChildItem -LiteralPath $registersParent -Recurse -Force -Attributes ReparsePoint)) { Remove-Item -LiteralPath $registersParent -Recurse -Force }
    }

    # Every function called with arguments gives the registers and the stack back as they were.
    Test-Guard guard.exe 'las funciones conservan registros y pila' registers "$t\registros" 30
    $untouched = ((Get-Content "$t\ocupada\proyecto.txt") -eq 'sintético') -and (Test-Path "$t\padre2\ARCONTE\mi-repo.txt") -and -not (Test-Path "$t\no-existe")
    Add-Result 'guard' 'los guards no crean ni modifican nada' 0 0 $untouched

    # ================= Staged removal =================
    $t = (New-Item -ItemType Directory -Path "$work\remove").FullName
    function New-Install([string]$Name, [switch]$Foreign, [switch]$Withdrawn) {
        $d = "$t\$Name"; New-Item -ItemType Directory -Force "$d\locales", "$d\resources" | Out-Null
        if (-not $Withdrawn) { foreach ($file in $manifest) { Set-Content -LiteralPath "$d\$file" "contenido de $file" } }
        Set-Content -LiteralPath "$d\Uninstall ARCONTE.exe" 'desinstalador sintético'
        if ($Foreign) { Set-Content -LiteralPath "$d\mi-proyecto.txt" 'archivo del usuario'; Set-Content -LiteralPath "$d\resources\mi-documento.txt" 'archivo del usuario' }
        $d
    }
    function New-Stage([string]$Parent, [string]$Name, [string[]]$Files) {
        $stage = "$Parent\$Name"
        foreach ($file in $Files) { New-Item -ItemType Directory -Force (Split-Path "$stage\$file") | Out-Null; Set-Content -LiteralPath "$stage\$file" "retirado $file" }
        New-Item -ItemType Directory -Force $stage | Out-Null; $stage
    }
    function Get-StageCount([string]$Directory) { @(Get-ChildItem -LiteralPath $Directory -Directory -Force -Filter '.arconte-uninstall-*').Count }
    function Uninstall([string]$Directory, [string]$Executable = 'remove.exe') { Start-Harness $Executable "/S _?=$Directory" }
    $kept = 'mi-proyecto.txt,resources\mi-documento.txt'
    $complete = ($manifest + 'Uninstall ARCONTE.exe' + 'mi-proyecto.txt' + 'resources\mi-documento.txt' | Sort-Object) -join ','
    $id = '0f8fad5b-d9cb-469f-a165-70867728950e'

    Clear-Record; $d = New-Install 'Instalación á con ajenos' -Foreign; $e = Uninstall $d
    Add-Result 'remove' 'retirada normal conserva archivos ajenos' $e 0 ((Get-Files $d) -eq $kept -and -not (Test-Path -LiteralPath "$d\locales") -and (Get-StageCount $d) -eq 0 -and -not (Get-Record)) (Get-Files $d)
    Clear-Record; $d = New-Install 'limpia'; $e = Uninstall $d
    Add-Result 'remove' 'sin archivos ajenos se elimina la carpeta' $e 0 (-not (Test-Path -LiteralPath $d)) (Get-Snapshot $d)
    Clear-Record; $d = New-Install 'en-uso' -Foreign; $before = Get-Snapshot $d; $handle = [IO.File]::Open("$d\resources\app.asar", 'Open', 'Read', 'None')
    try { $e = Uninstall $d } finally { $handle.Dispose() }
    Add-Result 'remove' 'archivo abierto en exclusiva: nada cambia' $e 2 ((Get-Snapshot $d) -eq $before -and -not (Get-Record))
    Clear-Record; $d = New-Install 'falla-a-mitad' -Foreign; $before = Get-Snapshot $d; $handle = [IO.File]::Open("$d\zz-last.dat", 'Open', 'Read', 'ReadWrite')
    try { $e = Uninstall $d } finally { $handle.Dispose() }
    Add-Result 'remove' 'fallo al mover el último archivo: se devuelven los ya movidos' $e 2 ((Get-Snapshot $d) -eq $before -and -not (Get-Record))
    $e = Uninstall $d
    Add-Result 'remove' 'reintento tras liberar el archivo' $e 0 ((Get-Files $d) -eq $kept -and (Get-StageCount $d) -eq 0 -and -not (Get-Record)) (Get-Files $d)
    Clear-Record; $d = New-Install 'en-marcha'; Copy-Item "$env:SystemRoot\System32\PING.EXE" "$d\ARCONTE.exe" -Force; $before = Get-Snapshot $d
    $process = Start-Process -FilePath "$d\ARCONTE.exe" -ArgumentList '-n 30 127.0.0.1' -PassThru -WindowStyle Hidden; Start-Sleep -Milliseconds 800
    try { $running = -not $process.HasExited; $e = Uninstall $d; $after = Get-Snapshot $d } finally { if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() } }
    Add-Result 'remove' 'ejecutable en marcha: nada cambia' $e 2 ($running -and $after -eq $before) "proceso de prueba vivo: $running"
    Clear-Record; $d = New-Install 'enlace-interno'; New-Item -ItemType Directory "$t\objetivo" | Out-Null; Set-Content "$t\objetivo\es.pak" 'dato ajeno'
    Remove-Item "$d\locales" -Recurse; New-Item -ItemType Junction -Path "$d\locales" -Target "$t\objetivo" | Out-Null; $before = Get-Snapshot $d; $e = Uninstall $d
    Add-Result 'remove' 'carpeta empaquetada sustituida por un enlace' $e 2 ((Get-Snapshot $d) -eq $before -and (Get-Content "$t\objetivo\es.pak") -eq 'dato ajeno')
    Clear-Record; New-Item -ItemType Directory "$t\real" | Out-Null; $target = New-Install 'real\app'; New-Item -ItemType Junction -Path "$t\via" -Target "$t\real" | Out-Null; $before = Get-Snapshot $target
    $e = Uninstall "$t\via\app"
    Add-Result 'remove' 'instalación alcanzada a través de un enlace' $e 2 ((Get-Snapshot $target) -eq $before)
    Clear-Record; $d = New-Install 'incompleta' -Foreign; Remove-Item "$d\resources.pak", "$d\locales\en-US.pak"; $e = Uninstall $d
    Add-Result 'remove' 'instalación a la que faltan archivos' $e 0 ((Get-Files $d) -eq $kept) (Get-Files $d)
    Clear-Record; $e = Uninstall "$t\no-existe"
    Add-Result 'remove' 'la carpeta de instalación ya no existe' $e 0 (-not (Test-Path -LiteralPath "$t\no-existe") -and -not (Get-Record))

    # Folders the user already had, named like a staging directory, are not ours.
    Clear-Record; $d = New-Install 'colision'
    $own1 = New-Stage $d '.arconte-uninstall' @('resources\app.asar'); $own2 = New-Stage $d '.arconte-uninstall-mio' @('ARCONTE.exe', 'notas.txt'); $before = (Get-Snapshot $own1) + '#' + (Get-Snapshot $own2)
    $e = Uninstall $d
    Add-Result 'collision' 'carpetas del usuario con nombre de retirada' $e 0 (((Get-Snapshot $own1) + '#' + (Get-Snapshot $own2)) -eq $before -and (Get-Files $d) -eq '.arconte-uninstall-mio\ARCONTE.exe,.arconte-uninstall-mio\notas.txt,.arconte-uninstall\resources\app.asar' -and -not (Get-Record)) (Get-Files $d)
    Clear-Record; $d = New-Install 'sin-registro' -Foreign; $orphan = New-Stage $d ".arconte-uninstall-$id" @(); Move-Item -LiteralPath "$d\ARCONTE.exe" "$orphan\ARCONTE.exe"; $before = Get-Snapshot $orphan
    $e = Uninstall $d
    Add-Result 'collision' 'carpeta con forma de retirada pero sin registro: se conserva' $e 0 ((Get-Snapshot $orphan) -eq $before -and (Get-Files $d) -eq ".arconte-uninstall-$id\ARCONTE.exe,$kept") (Get-Files $d)

    # Records whose provenance does not hold: everything is kept.
    $d = New-Install 'conflicto' -Foreign; $stage = New-Stage $d ".arconte-uninstall-$id" @('resources\app.asar'); Set-Record $stage 'staging'; $before = Get-Snapshot $d; $e = Uninstall $d
    Add-Result 'provenance' 'archivo en la instalación y en la retirada: nada cambia' $e 2 ((Get-Snapshot $d) -eq $before -and (Get-Record) -eq $stage)
    New-Item -ItemType Directory "$t\otro" | Out-Null; $outside = New-Stage "$t\otro" ".arconte-uninstall-$id" @('ARCONTE.exe'); $d = New-Install 'registro-externo' -Foreign
    Set-Record $outside 'discarding'; $before = (Get-Snapshot $d) + '#' + (Get-Snapshot $outside); $e = Uninstall $d
    Add-Result 'provenance' 'registro que apunta fuera de la instalación: nada cambia' $e 2 (((Get-Snapshot $d) + '#' + (Get-Snapshot $outside)) -eq $before -and (Get-Record) -eq $outside)
    $d = New-Install 'registro-otro-nombre' -Foreign; $mine = New-Stage $d 'mis-cosas' @('resources\app.asar'); Set-Record $mine 'discarding'; $before = Get-Snapshot $d; $e = Uninstall $d
    Add-Result 'provenance' 'registro que apunta a una carpeta cualquiera: nada cambia' $e 2 ((Get-Snapshot $d) -eq $before)
    $d = New-Install 'fase-desconocida' -Foreign; $stage = New-Stage $d ".arconte-uninstall-$id" @('zz-last.dat'); Remove-Item "$d\zz-last.dat"; Set-Record $stage 'otra'; $before = Get-Snapshot $d; $e = Uninstall $d
    Add-Result 'provenance' 'registro con fase desconocida: nada cambia' $e 2 ((Get-Snapshot $d) -eq $before)
    $d = New-Install 'registro-enlace' -Foreign; New-Item -ItemType Directory "$t\objetivo2" | Out-Null; Set-Content "$t\objetivo2\ARCONTE.exe" 'dato ajeno'
    New-Item -ItemType Junction -Path "$d\.arconte-uninstall-$id" -Target "$t\objetivo2" | Out-Null; Set-Record "$d\.arconte-uninstall-$id" 'discarding'; $before = Get-Snapshot $d; $e = Uninstall $d
    Add-Result 'provenance' 'la carpeta registrada es un enlace: nada cambia' $e 2 ((Get-Snapshot $d) -eq $before -and (Get-Content "$t\objetivo2\ARCONTE.exe") -eq 'dato ajeno')

    # Removals recorded for this installation.
    $d = New-Install 'interrumpida' -Foreign; $stage = New-Stage $d ".arconte-uninstall-$id" @(); New-Item -ItemType Directory "$stage\locales" | Out-Null
    Move-Item -LiteralPath "$d\locales\es.pak" "$stage\locales\es.pak"; Move-Item -LiteralPath "$d\ARCONTE.exe" "$stage\ARCONTE.exe"; Set-Record $stage 'staging'; $e = Uninstall $d
    Add-Result 'recovery' 'retirada interrumpida registrada: se recupera y se completa' $e 0 ((Get-Files $d) -eq $kept -and (Get-StageCount $d) -eq 0 -and -not (Get-Record)) (Get-Files $d)
    $d = New-Install 'descarte-pendiente' -Foreign -Withdrawn; $stage = New-Stage $d ".arconte-uninstall-$id" @('ARCONTE.exe', 'locales\es.pak', 'resources\app.asar'); Set-Record $stage 'discarding'; $e = Uninstall $d
    Add-Result 'recovery' 'descarte pendiente registrado: se termina' $e 0 ((Get-Files $d) -eq $kept -and (Get-StageCount $d) -eq 0 -and -not (Get-Record)) (Get-Files $d)
    $d = New-Install 'descarte-con-ajeno' -Withdrawn; $stage = New-Stage $d ".arconte-uninstall-$id" @('ARCONTE.exe', 'apuntes.txt'); Set-Record $stage 'discarding'; $e = Uninstall $d
    Add-Result 'recovery' 'descarte pendiente con archivo del usuario dentro: se conserva' $e 0 ((Get-Files $d) -eq ".arconte-uninstall-$id\apuntes.txt" -and -not (Get-Record)) (Get-Files $d)
    $d = New-Install 'descarte-fallido' -Foreign -Withdrawn; $stage = New-Stage $d ".arconte-uninstall-$id" @('resources\app.asar'); Copy-Item "$env:SystemRoot\System32\PING.EXE" "$stage\ARCONTE.exe"; Set-Record $stage 'discarding'
    $process = Start-Process -FilePath "$stage\ARCONTE.exe" -ArgumentList '-n 30 127.0.0.1' -PassThru -WindowStyle Hidden; Start-Sleep -Milliseconds 800
    try {
        $running = -not $process.HasExited; $e = Uninstall $d
        $state = (Test-Path -LiteralPath "$stage\ARCONTE.exe") -and (Get-Record) -eq $stage -and (Test-Path -LiteralPath "$d\Uninstall ARCONTE.exe")
    } finally { if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() } }
    Add-Result 'recovery' 'no se puede eliminar un archivo retirado: error y registro conservado' $e 2 ($running -and $state) "proceso de prueba vivo: $running"
    $e = Uninstall $d
    Add-Result 'recovery' 'reintento del descarte tras cerrar el programa' $e 0 ((Get-Files $d) -eq $kept -and (Get-StageCount $d) -eq 0 -and -not (Get-Record)) (Get-Files $d)
    $d = New-Install 'registro-huerfano' -Foreign; Set-Record "$d\.arconte-uninstall-$id" 'staging'; $e = Uninstall $d
    Add-Result 'recovery' 'registro de una carpeta que ya no existe' $e 0 ((Get-Files $d) -eq $kept -and -not (Get-Record)) (Get-Files $d)

    # The removal record cannot be written: nothing is moved or deleted.
    Clear-Record; $d = New-Install 'fase-staging-no-persiste' -Foreign; $before = Get-Snapshot $d; $e = Uninstall $d 'remove-staging-not-recorded.exe'
    Add-Result 'record' 'la fase staging no persiste: no se mueve nada' $e 2 ((Get-Snapshot $d) -eq $before -and (Get-StageCount $d) -eq 0 -and -not (Get-Record))
    Clear-Record; $d = New-Install 'fase-discarding-no-persiste' -Foreign; $before = Get-Snapshot $d; $e = Uninstall $d 'remove-discarding-not-recorded.exe'
    Add-Result 'record' 'la fase discarding no persiste: no se borra nada y todo vuelve a su lugar' $e 2 ((Get-Snapshot $d) -eq $before -and (Get-StageCount $d) -eq 0 -and -not (Get-Record))
    $e = Uninstall $d
    Add-Result 'record' 'la misma instalación se desinstala después con normalidad' $e 0 ((Get-Files $d) -eq $kept -and -not (Get-Record)) (Get-Files $d)
    Clear-Record; $d = New-Install 'registro-solo-lectura' -Foreign; $before = Get-Snapshot $d; Lock-Record
    try { $e = Uninstall $d } finally { Unlock-Record }
    Add-Result 'record' 'clave de registro de solo lectura: no se mueve nada' $e 2 ((Get-Snapshot $d) -eq $before -and (Get-StageCount $d) -eq 0 -and -not (Get-Record))
    $d = New-Install 'solo-lectura-con-retirada-pendiente' -Foreign; $stage = New-Stage $d ".arconte-uninstall-$id" @(); Move-Item -LiteralPath "$d\ARCONTE.exe" "$stage\ARCONTE.exe"
    Set-Record $stage 'staging'; Lock-Record
    try { $e = Uninstall $d } finally { Unlock-Record }
    Add-Result 'record' 'solo lectura con retirada pendiente: se recupera y no se retira nada más' $e 2 ((Get-Files $d) -eq $complete -and (Get-StageCount $d) -eq 0) (Get-Files $d)
    Clear-Record

    # ================= Shortcuts =================
    $t = (New-Item -ItemType Directory -Path "$work\shortcuts").FullName
    $shell = New-Object -ComObject WScript.Shell
    New-Item -ItemType Directory "$t\carpeta-del-usuario" | Out-Null
    function New-Shortcut([string]$Path, [string]$Target) { $link = $shell.CreateShortcut($Path); $link.TargetPath = $Target; $link.Save() }
    function Get-Target([string]$Path) { if (Test-Path -LiteralPath $Path) { $shell.CreateShortcut($Path).TargetPath } else { '(no existe)' } }
    function Get-Hash([string]$Path) { if (Test-Path -LiteralPath $Path) { (Get-FileHash -LiteralPath $Path).Hash } else { '(no existe)' } }
    function New-Places([string]$Name) {
        $root = "$t\$Name"; New-Item -ItemType Directory -Force "$root\Escritorio á", "$root\Menú Inicio" | Out-Null
        [pscustomobject]@{ App = "$root\app"; Exe = "$root\app\ARCONTE.exe"; Desktop = "$root\Escritorio á\ARCONTE.lnk"; Menu = "$root\Menú Inicio\ARCONTE.lnk"; Out = "$root\launch.txt" }
    }
    function Install-Shortcuts($Places, [string]$Keep = 'false', [int]$DesktopBox = 1, [int]$MenuBox = 1) {
        Start-Harness 'shortcuts-install.exe' "/KEEP=$Keep /DESKTOPBOX=$DesktopBox /MENUBOX=$MenuBox /OUT=`"$($Places.Out)`" /DESKTOP=`"$($Places.Desktop)`" /MENU=`"$($Places.Menu)`" /DIR=`"$($Places.App)`""
    }
    function Get-Launch($Places) { if (Test-Path -LiteralPath $Places.Out) { (Get-Content -LiteralPath $Places.Out -Encoding Unicode -Raw).Trim() } else { '(sin resultado)' } }
    # An installation that is already there must be the registered one for the directory guard to accept it.
    function Register-Install($Places) {
        New-Item -ItemType Directory -Force $Places.App | Out-Null; Set-Content -LiteralPath $Places.Exe 'x'; Set-Content -LiteralPath "$($Places.App)\Uninstall ARCONTE.exe" 'x'
        Clear-Record; New-Item -Path $regPath | Out-Null; Set-ItemProperty -LiteralPath $regPath -Name InstallLocation -Value $Places.App
    }
    function Uninstall-Shortcuts($Places) { Start-Harness 'shortcuts-uninstall.exe' "/S /DESKTOP=`"$($Places.Desktop)`" /MENU=`"$($Places.Menu)`" _?=$($Places.App)" }
    $notepad = "$env:SystemRoot\System32\notepad.exe"

    Clear-Record; $p = New-Places 'sin-accesos'; $e = Install-Shortcuts $p
    Add-Result 'shortcuts' 'instalar sin accesos previos: se crean los dos' $e 0 ((Get-Target $p.Desktop) -eq $p.Exe -and (Get-Target $p.Menu) -eq $p.Exe -and (Get-Launch $p) -eq $p.Menu) "$(Get-Target $p.Desktop) | $(Get-Target $p.Menu)"
    Clear-Record; $p = New-Places 'ajenos'; New-Shortcut $p.Desktop "$t\carpeta-del-usuario"; New-Shortcut $p.Menu $notepad; $before = (Get-Hash $p.Desktop) + (Get-Hash $p.Menu); $e = Install-Shortcuts $p
    Add-Result 'shortcuts' 'instalar con accesos ajenos en escritorio e Inicio: no se tocan' $e 0 (((Get-Hash $p.Desktop) + (Get-Hash $p.Menu)) -eq $before -and (Get-Launch $p) -eq $p.Exe) "abre: $(Get-Launch $p)"
    Clear-Record; $p = New-Places 'ajenos-desmarcados'; New-Shortcut $p.Desktop "$t\carpeta-del-usuario"; New-Shortcut $p.Menu $notepad; $before = (Get-Hash $p.Desktop) + (Get-Hash $p.Menu); $e = Install-Shortcuts $p -DesktopBox 0 -MenuBox 0
    Add-Result 'shortcuts' 'instalar con accesos ajenos y casillas desmarcadas: no se borran' $e 0 (((Get-Hash $p.Desktop) + (Get-Hash $p.Menu)) -eq $before)
    Clear-Record; $p = New-Places 'ajeno-solo-escritorio'; New-Shortcut $p.Desktop $notepad; $before = Get-Hash $p.Desktop; $e = Install-Shortcuts $p
    Add-Result 'shortcuts' 'instalar con acceso ajeno solo en el escritorio: el de Inicio se crea' $e 0 ((Get-Hash $p.Desktop) -eq $before -and (Get-Target $p.Menu) -eq $p.Exe -and (Get-Launch $p) -eq $p.Menu)
    Clear-Record; $p = New-Places 'ilegible'; Set-Content -LiteralPath $p.Desktop 'esto no es un acceso directo'; Set-Content -LiteralPath $p.Menu 'tampoco'; $before = (Get-Hash $p.Desktop) + (Get-Hash $p.Menu); $e = Install-Shortcuts $p
    Add-Result 'shortcuts' 'instalar con archivos .lnk ilegibles: no se tocan' $e 0 (((Get-Hash $p.Desktop) + (Get-Hash $p.Menu)) -eq $before)
    Clear-Record; $p = New-Places 'propios'; Register-Install $p; New-Shortcut $p.Desktop $p.Exe; New-Shortcut $p.Menu $p.Exe; $e = Install-Shortcuts $p -DesktopBox 0 -MenuBox 0
    Add-Result 'shortcuts' 'instalar con accesos propios y casillas desmarcadas: se retiran' $e 0 (-not (Test-Path -LiteralPath $p.Desktop) -and -not (Test-Path -LiteralPath $p.Menu) -and (Get-Launch $p) -eq $p.Exe)
    Clear-Record; $p = New-Places 'actualizacion'; Register-Install $p; New-Shortcut $p.Desktop $notepad; New-Shortcut $p.Menu $p.Exe
    $before = (Get-Hash $p.Desktop) + (Get-Hash $p.Menu); $e = Install-Shortcuts $p -Keep 'true'
    Add-Result 'shortcuts' 'actualizar conservando accesos: el ajeno y el propio quedan igual' $e 0 (((Get-Hash $p.Desktop) + (Get-Hash $p.Menu)) -eq $before)
    Clear-Record; $p = New-Places 'version-anterior'; $previous = "$t\version-anterior\anterior"; New-Item -ItemType Directory $previous | Out-Null; Set-Content "$previous\ARCONTE.exe" 'x'; Set-Content "$previous\Uninstall ARCONTE.exe" 'x'
    New-Shortcut $p.Desktop "$previous\ARCONTE.exe"; New-Item -Path $regPath -Force | Out-Null; Set-ItemProperty -LiteralPath $regPath -Name InstallLocation -Value $previous; $e = Install-Shortcuts $p
    Add-Result 'shortcuts' 'acceso de la versión registrada anterior: es propio y se actualiza' $e 0 ((Get-Target $p.Desktop) -eq $p.Exe) (Get-Target $p.Desktop)

    Clear-Record; $p = New-Places 'des-propios'; New-Item -ItemType Directory $p.App | Out-Null; Set-Content $p.Exe 'x'; New-Shortcut $p.Desktop $p.Exe; New-Shortcut $p.Menu $p.Exe; $e = Uninstall-Shortcuts $p
    Add-Result 'shortcuts' 'desinstalar con accesos propios: se eliminan' $e 0 (-not (Test-Path -LiteralPath $p.Desktop) -and -not (Test-Path -LiteralPath $p.Menu))
    $p = New-Places 'des-ajenos'; New-Item -ItemType Directory $p.App | Out-Null; Set-Content $p.Exe 'x'; New-Shortcut $p.Desktop "$t\carpeta-del-usuario"; New-Shortcut $p.Menu $notepad; $before = (Get-Hash $p.Desktop) + (Get-Hash $p.Menu); $e = Uninstall-Shortcuts $p
    Add-Result 'shortcuts' 'desinstalar con accesos ajenos en escritorio e Inicio: no se tocan' $e 0 (((Get-Hash $p.Desktop) + (Get-Hash $p.Menu)) -eq $before)
    $p = New-Places 'des-mixto'; New-Item -ItemType Directory $p.App | Out-Null; Set-Content $p.Exe 'x'; New-Shortcut $p.Desktop $p.Exe; New-Shortcut $p.Menu $notepad; $before = Get-Hash $p.Menu; $e = Uninstall-Shortcuts $p
    Add-Result 'shortcuts' 'desinstalar con uno propio y uno ajeno: solo se elimina el propio' $e 0 (-not (Test-Path -LiteralPath $p.Desktop) -and (Get-Hash $p.Menu) -eq $before)
    $p = New-Places 'des-ilegible'; New-Item -ItemType Directory $p.App | Out-Null; Set-Content $p.Exe 'x'; Set-Content -LiteralPath $p.Desktop 'esto no es un acceso directo'; $before = Get-Hash $p.Desktop; $e = Uninstall-Shortcuts $p
    Add-Result 'shortcuts' 'desinstalar con un .lnk ilegible y otro ausente: no se toca' $e 0 ((Get-Hash $p.Desktop) -eq $before -and -not (Test-Path -LiteralPath $p.Menu))
    $p = New-Places 'des-otra-instalacion'; New-Item -ItemType Directory $p.App | Out-Null; Set-Content $p.Exe 'x'; New-Item -ItemType Directory "$t\des-otra-instalacion\otra" | Out-Null; Set-Content "$t\des-otra-instalacion\otra\ARCONTE.exe" 'x'
    New-Shortcut $p.Desktop "$t\des-otra-instalacion\otra\ARCONTE.exe"; $before = Get-Hash $p.Desktop; $e = Uninstall-Shortcuts $p
    Add-Result 'shortcuts' 'desinstalar con acceso a otro ARCONTE.exe: no se toca' $e 0 ((Get-Hash $p.Desktop) -eq $before)
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)

    # ================= Start of the complete template =================
    # electron-builder's whole installer script with installer.nsh, compiled the way
    # electron-builder does it: script on standard input, templates as working directory.
    # 'control' uses the templates as shipped; 'fixed' the patched copy the build uses.
    $t = (New-Item -ItemType Directory -Path "$work\bootstrap").FullName
    $product = "nsis-bootstrap-$runId"
    New-Item -ItemType Directory "$t\payload" | Out-Null; Set-Content "$t\payload\placeholder.txt" 'x'
    $bootstrapScript = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'bootstrap.nsi') -Raw
    function Build-Complete([string]$Templates, [string]$Name) {
        foreach ($phase in @(@('-DBUILD_UNINSTALLER', "-DOUT=$work\$Name-writer.exe"), @("-DOUT=$work\$Name-install.exe"))) {
            # Given here, installer.nsh does not compute it into build/generated, which belongs to the real build.
            if ($phase[0] -ne '-DBUILD_UNINSTALLER') { $phase += "-DARCONTE_UNINSTALLER_SHA256=$((Get-FileHash -LiteralPath "$work\$Name-uninstall.exe").Hash)" }
            Push-Location -LiteralPath $Templates
            try {
                $output = $bootstrapScript | & $makensis.FullName -V2 -INPUTCHARSET UTF8 "-DTEMPLATES=$Templates" "-DBUILD=$app\build" "-DMANIFEST=$synthetic" "-DMESSAGES=$work\messages.nsh" `
                    "-DPLUGINS=$pluginDirectory" "-DPRODUCT=$product" "-DPAYLOAD=$t\payload" "-DUNINSTALLER_OUT_FILE=$work\$Name-uninstall.exe" @phase - 2>&1
                $code = $LASTEXITCODE
            } finally { Pop-Location }
            if ($code -ne 0) { $output | Select-Object -Last 30 | Out-Host; throw "makensis failed for the complete template ($Name)" }
            # The first program only writes the uninstaller, as in electron-builder's first compilation.
            if ($phase[0] -eq '-DBUILD_UNINSTALLER') { Start-Process (Join-Path $work "$Name-writer.exe") -Wait -WindowStyle Hidden }
        }
    }
    # The same with a whole synthetic application, fault injection compiled in.
    function Build-Update([string]$Name, [string]$Version, [string]$Payload, [string]$Manifest) {
        $common = @("-DTEMPLATES=$($prepared.patchedTemplates)", "-DBUILD=$app\build", "-DMANIFEST=$Manifest", "-DMESSAGES=$work\messages.nsh", "-DPLUGINS=$pluginDirectory",
            "-DPRODUCT=$updateProduct", "-DPAYLOAD=$Payload", "-DVERSION=$Version", '-DUPDATE_HARNESS', "-DUNINSTALLER_OUT_FILE=$work\$Name-uninstall.exe")
        $env:ARCONTE_INSTALLER_FAULTS = '1'
        try {
            foreach ($phase in 'writer', 'install') {
                $defines = if ($phase -eq 'writer') { @('-DBUILD_UNINSTALLER', "-DOUT=$work\$Name-writer.exe") }
                    else { @("-DOUT=$work\$Name-install.exe", "-DARCONTE_UNINSTALLER_SHA256=$((Get-FileHash -LiteralPath "$work\$Name-uninstall.exe").Hash)") }
                Push-Location -LiteralPath $prepared.patchedTemplates
                try { $output = $bootstrapScript | & $makensis.FullName -V2 -INPUTCHARSET UTF8 @common @defines - 2>&1; $code = $LASTEXITCODE } finally { Pop-Location }
                if ($code -ne 0) { $output | Select-Object -Last 30 | Out-Host; throw "makensis failed for the update harness ($Name, $phase)" }
                if ($phase -eq 'writer') { Start-Process (Join-Path $work "$Name-writer.exe") -Wait -WindowStyle Hidden }
            }
        } finally { $env:ARCONTE_INSTALLER_FAULTS = $null }
    }
    Build-Complete $prepared.originalTemplates 'control'
    Build-Complete $prepared.patchedTemplates 'fixed'
    function Get-Reported([string]$Out) { if (Test-Path -LiteralPath $Out) { (Get-Content -LiteralPath $Out -Encoding Unicode -Raw).Trim() } else { '(sin resultado)' } }
    function New-Linked([string]$Name) { New-Item -ItemType Directory "$t\objetivo-$Name" | Out-Null; New-Item -ItemType Junction -Path "$t\enlace-$Name" -Target "$t\objetivo-$Name" | Out-Null; "$t\enlace-$Name" }
    function Test-Empty([string]$Directory) { @(Get-ChildItem -LiteralPath $Directory -Force).Count -eq 0 }
    $defaultDirectory = Join-Path $env:LOCALAPPDATA "Programs\$product"

    $link = New-Linked 'control-instalar'; $e = Start-Harness 'control-install.exe' "/S --currentuser /D=$link\ARCONTE"
    Add-Result 'bootstrap' 'control, plantilla sin parche: /D= bajo un junction se rechaza pero crea la carpeta' $e 2 (Test-Path -LiteralPath "$t\objetivo-control-instalar\ARCONTE") 'si este caso falla, electron-builder ya no crea la carpeta y el parche sobra'
    $link = New-Linked 'instalar'; $e = Start-Harness 'fixed-install.exe' "/S --currentuser /D=$link\ARCONTE"
    Add-Result 'bootstrap' '/D= bajo un junction: se rechaza y no se crea nada en el objetivo' $e 2 (Test-Empty "$t\objetivo-instalar")
    New-Item -ItemType Directory "$t\ocupada" | Out-Null; Set-Content "$t\ocupada\proyecto.txt" 'sintético'; $before = Get-Snapshot "$t\ocupada"; $e = Start-Harness 'fixed-install.exe' "/S --currentuser /D=$t\ocupada"
    Add-Result 'bootstrap' '/D= carpeta ocupada: se rechaza y nada cambia' $e 2 ((Get-Snapshot "$t\ocupada") -eq $before)
    $new = "$t\Destino nuevo á\app"; $out = "$t\out-nuevo.txt"; $e = Start-Harness 'fixed-install.exe' "/S --currentuser /OUT=`"$out`" /D=$new"
    Add-Result 'bootstrap' '/D= destino nuevo: se acepta, la ruta llega intacta y no se crea antes de instalar' $e 0 ((Get-Reported $out) -eq $new -and -not (Test-Path -LiteralPath "$t\Destino nuevo á")) (Get-Reported $out)
    $out = "$t\out-defecto.txt"; $existed = Test-Path -LiteralPath $defaultDirectory; $e = Start-Harness 'fixed-install.exe' "/S --currentuser /OUT=`"$out`""
    Add-Result 'bootstrap' 'sin /D=: se usa la ruta por defecto y no se crea antes de instalar' $e 0 (-not $existed -and (Get-Reported $out) -eq $defaultDirectory -and -not (Test-Path -LiteralPath $defaultDirectory)) (Get-Reported $out)

    $link = New-Linked 'control-desinstalar'; $e = Start-Harness 'control-uninstall.exe' "/S _?=$link\ARCONTE"
    Add-Result 'bootstrap' 'control, plantilla sin parche: el desinstalador crea la carpeta de _?= bajo un junction' $e 0 (Test-Path -LiteralPath "$t\objetivo-control-desinstalar\ARCONTE") 'si este caso falla, electron-builder ya no crea la carpeta y el parche sobra'
    $link = New-Linked 'desinstalar'; $out = "$t\out-desinstalar.txt"; $e = Start-Harness 'fixed-uninstall.exe' "/S /OUT=`"$out`" _?=$link\ARCONTE"
    Add-Result 'bootstrap' 'desinstalador con _?= bajo un junction: no crea nada en el objetivo' $e 0 ((Test-Empty "$t\objetivo-desinstalar") -and (Get-Reported $out) -eq "$link\ARCONTE") (Get-Reported $out)
    $e = Start-Harness 'fixed-uninstall.exe' "/S _?=$t\no-existe"
    Add-Result 'bootstrap' 'desinstalador con _?= inexistente: no crea la carpeta' $e 0 (-not (Test-Path -LiteralPath "$t\no-existe"))
    Add-Result 'bootstrap' 'la plantilla completa no deja registro ni carpeta por defecto' 0 0 (-not (Test-Path "HKCU:\Software\$product") -and -not (Test-Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product") -and -not (Test-Path -LiteralPath $defaultDirectory))

    # ================= Update transaction =================
    try { . (Join-Path $PSScriptRoot 'update-cases.ps1'); . (Join-Path $PSScriptRoot 'data-cases.ps1') }
    catch { Add-Result 'update' 'los casos de actualización se interrumpieron' 1 0 $false "$($_.Exception.Message) (línea $($_.InvocationInfo.ScriptLineNumber))" }
    finally {
        # Whatever happened, nothing of the synthetic application stays behind.
        if (Get-Command Reset-Identity -ErrorAction SilentlyContinue) {
            Reset-Identity
            if ((Test-Path -LiteralPath $agentDirectory) -and (Split-Path -Leaf $agentDirectory) -eq "nsis-update-$runId-updater" -and -not @(Get-ChildItem -LiteralPath $agentDirectory -Force).Count) { Remove-Item -LiteralPath $agentDirectory }
        }
    }
}
finally {
    Clear-Record
    Remove-Work
}

$failed = @($results | Where-Object { -not $_.ok })
New-Item -ItemType Directory -Force (Split-Path -Parent $ResultPath) | Out-Null
[ordered]@{
    status = $(if ($failed.Count) { 'failed' } else { 'passed' }); total = $results.Count; failed = $failed.Count
    installerNshSha256 = (Get-FileHash -LiteralPath $nsh).Hash; afterPackSha256 = (Get-FileHash -LiteralPath $afterPack).Hash
    hostRegistrationIncluded = [bool]$IncludeHostRegistration; cases = $results
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ResultPath -Encoding UTF8
$results | Format-Table group, case, exit, expected, ok -AutoSize | Out-String -Width 200 | Out-Host
$failed | Format-List case, exit, expected, note | Out-Host
"TOTAL $($results.Count)  FALLAN $($failed.Count)  ->  $ResultPath"
if ($failed.Count) { exit 1 }
