# These two synthetic payloads share the update harness's private identity.
# ArconteBar.exe is a text fixture. The only startup key is PRODUCT-bar-run.
if (-not $runId -or $up -ne "nsis-update-$runId") { throw 'Run these cases through run-harness.ps1' }
$barRoot = 'resources\arconte-bar'
$barExe = "$barRoot\ArconteBar.exe"
$barZone = "$barRoot\zoneinfo\Etc\UTC"
$barLicense = "$barRoot\licenses\NOTICE.txt"
$barFiles = @($barExe, $barZone, $barLicense)
$barRun = "HKCU:\Software\$up-bar-run"
$installKey = "Software\$up"
$payloads = @{}
foreach ($version in 1, 2) {
    $payloads[$version] = New-Payload "bar$version" @{
        "$up.exe" = "programa v$version"
        'resources\app.asar' = "asar v$version"
        $barExe = "barra v$version"
        $barZone = "zona v$version"
        $barLicense = 'aviso compartido'
    }
}
node (Join-Path $PSScriptRoot 'manifest.cjs') $afterPack $t '' "bar1=$($payloads[1])" "bar2=$($payloads[2])" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not generate the bar manifests' }
foreach ($version in 1, 2) {
    Build-Update "bar$version" "$version.0.0" $payloads[$version] "$t\bar$version-manifest.nsh"
}

function Get-BarRun {
    (Get-ItemProperty -LiteralPath $barRun -ErrorAction SilentlyContinue).ArconteBar
}
function Set-BarRun([string]$Command) {
    if (-not (Test-Path -LiteralPath $barRun)) { New-Item -Path $barRun | Out-Null }
    Set-ItemProperty -LiteralPath $barRun -Name ArconteBar -Value $Command
}
function Get-BarCommand([string]$Directory) { '"' + "$Directory\$barExe" + '"' }

# Compare both the installed and the registered SHA-256 with the source payload.
# Reading a missing DWORD as zero would let a failed registration pass unnoticed.
function Test-BarInstall($s, [int]$Version, [int]$Selected, [string]$Directory = $s.Dir) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($installKey)
    if (-not $key) { return $false }
    try {
        if ($key.GetValue('InstallLocation') -ne $Directory -or $null -eq $key.GetValue('BarInstalled') -or
            $key.GetValueKind('BarInstalled') -ne [Microsoft.Win32.RegistryValueKind]::DWord -or
            $key.GetValue('BarInstalled') -ne $Selected) { return $false }
        $files = $key.OpenSubKey('Files')
        if (-not $files) { return $false }
        try {
            $registered = @($files.GetValueNames() | Where-Object { $_ -like "$barRoot\*" })
            if ($registered.Count -ne $barFiles.Count * $Selected) { return $false }
            $expected = @("$up.exe", 'resources\app.asar')
            if ($Selected) { $expected += $barFiles }
            foreach ($file in $expected) {
                $hash = Get-Hash "$($payloads[$Version])\$file"
                if ($hash.Length -ne 64 -or $files.GetValue($file) -ne $hash -or
                    (Get-Hash "$Directory\$file") -ne $hash) { return $false }
            }
            if (-not $Selected) {
                foreach ($file in $barFiles) {
                    if (Test-Path -LiteralPath "$Directory\$file") { return $false }
                }
            }
        } finally { $files.Dispose() }
    } finally { $key.Dispose() }
    Test-Settled $s
}

function New-BarInstall([string]$Name, [int]$Selected) {
    $s = New-Scenario $Name
    $exitCode = Invoke-Setup 'bar1' $s "/ARCONTE_BAR=$Selected"
    if ($exitCode -ne 0 -or -not (Test-BarInstall $s 1 $Selected) -or $null -ne (Get-BarRun)) {
        throw "Could not prepare $Name with BarInstalled=$Selected (exit $exitCode)"
    }
    $s
}

foreach ($selected in 0, 1) {
    $s = New-Scenario "barra-nueva-$selected"
    $option = if ($selected) { '/ARCONTE_BAR=1' } else { '' }
    $e = Invoke-Setup 'bar1' $s $option
    Add-Update "barra nueva ($selected), archivos y huellas correctos, sin inicio automático" $e 0 (
        (Test-BarInstall $s 1 $selected) -and $null -eq (Get-BarRun))

    $e = Invoke-Setup 'bar2' $s '--updated'
    Add-Update "actualización silenciosa conserva la elección de barra ($selected)" $e 0 (
        (Test-BarInstall $s 2 $selected) -and $null -eq (Get-BarRun))

    $s = New-BarInstall "barra-legado-$selected" $selected
    Remove-ItemProperty -LiteralPath "HKCU:\$installKey" -Name BarInstalled
    $e = Invoke-Setup 'bar2' $s
    Add-Update "versión anterior sin BarInstalled conserva la barra según el ejecutable ($selected)" $e 0 (
        (Test-BarInstall $s 2 $selected) -and $null -eq (Get-BarRun))

    $s = New-BarInstall "barra-cambio-$selected" $selected
    if ($selected) { Set-BarRun (Get-BarCommand $s.Dir) }
    $next = 1 - $selected
    $e = Invoke-Setup 'bar2' $s "/ARCONTE_BAR=$next"
    Add-Update "cambiar la barra de $selected a $next deja solo los archivos elegidos y ningún inicio automático" $e 0 (
        (Test-BarInstall $s 2 $next) -and $null -eq (Get-BarRun))
}

$s = New-BarInstall 'barra-traslado' 1
Set-BarRun (Get-BarCommand $s.Dir)
$e = Invoke-Setup 'bar2' $s '' $s.Other
Add-Update 'trasladar una barra con inicio automático actualiza la ruta que le pertenece' $e 0 (
    (Test-BarInstall $s 2 1 $s.Other) -and (Get-BarRun) -eq (Get-BarCommand $s.Other) -and
    -not (Test-Path -LiteralPath "$($s.Dir)\$barExe"))

# A running bar must not lose its startup choice on a failed uninstall.
$s = New-BarInstall 'barra-en-uso' 1
$command = Get-BarCommand $s.Dir
Set-BarRun $command
$before = Get-UpState $s
$handle = [IO.File]::Open("$($s.Dir)\$barExe", 'Open', 'Read', 'None')
try { $e = Start-Harness 'bar1-uninstall.exe' "/S _?=$($s.Dir)" } finally { $handle.Dispose() }
Add-Update 'barra en uso bloquea la desinstalación sin perder su inicio automático' $e 2 (
    (Get-UpState $s) -eq $before -and (Get-BarRun) -eq $command)
$personal = "$($s.Dir)\$barRoot\personal.txt"
Set-Content -LiteralPath $personal -Value 'archivo ajeno' -NoNewline
$e = Start-Harness 'bar1-uninstall.exe' "/S _?=$($s.Dir)"
Add-Update 'desinstalar la barra quita su inicio automático y conserva el archivo ajeno' $e 0 (
    (Test-Path -LiteralPath $personal) -and (Get-Files $s.Dir) -eq "$barRoot\personal.txt" -and
    (Get-Content -LiteralPath $personal -Raw) -eq 'archivo ajeno' -and
    $null -eq (Get-BarRun) -and -not (Test-Path -LiteralPath "HKCU:\$installKey"))

# Even a name from the full package can belong to the user when they declined the bar.
$s = New-BarInstall 'barra-ajena' 0
$foreign = Get-BarCommand $s.Other
Set-BarRun $foreign
$personal = "$($s.Dir)\$barZone"
New-Item -ItemType Directory -Force (Split-Path -Parent $personal) | Out-Null
Set-Content -LiteralPath $personal -Value 'zona ajena' -NoNewline
$e = Invoke-Setup 'bar2' $s
Add-Update 'actualizar sin barra conserva un archivo ajeno con el mismo nombre que uno opcional' $e 0 (
    (Test-Settled $s) -and (Get-BarRun) -eq $foreign -and (Test-Path -LiteralPath $personal) -and
    (Get-Content -LiteralPath $personal -Raw) -eq 'zona ajena' -and
    -not (Test-Path -LiteralPath "$($s.Dir)\$barExe") -and (Get-ItemProperty -LiteralPath "HKCU:\$installKey").BarInstalled -eq 0)
$e = Start-Harness 'bar2-uninstall.exe' "/S _?=$($s.Dir)"
Add-Update 'desinstalar sin barra conserva la zona y el inicio automático ajenos' $e 0 (
    (Test-Path -LiteralPath $personal) -and (Get-Files $s.Dir) -eq $barZone -and
    (Get-Content -LiteralPath $personal -Raw) -eq 'zona ajena' -and
    (Get-BarRun) -eq $foreign -and -not (Test-Path -LiteralPath "HKCU:\$installKey"))

# A foreign executable would make the app believe that the bar was selected.
$s = New-BarInstall 'barra-ejecutable-ajeno' 0
New-Item -ItemType Directory -Force "$($s.Dir)\$barRoot" | Out-Null
Set-Content -LiteralPath "$($s.Dir)\$barExe" -Value 'ejecutable ajeno' -NoNewline
$before = Get-UpState $s
$e = Invoke-Setup 'bar2' $s
Add-Update 'un ejecutable ajeno bloquea la actualización sin adoptarlo ni borrarlo' $e 2 (
    (Test-Settled $s) -and (Get-UpState $s) -eq $before -and $null -eq (Get-BarRun))

foreach ($damage in 'missing', 'invalid') {
    $s = New-BarInstall "barra-marcador-$damage" 0
    Remove-ItemProperty -LiteralPath "HKCU:\$installKey" -Name BarInstalled
    if ($damage -eq 'invalid') {
        New-ItemProperty -LiteralPath "HKCU:\$installKey" -Name BarInstalled -PropertyType String -Value 'incorrecto' | Out-Null
    }
    New-Item -ItemType Directory -Force "$($s.Dir)\$barRoot" | Out-Null
    $unknown = "$($s.Dir)\$barExe"
    Set-Content -LiteralPath $unknown -Value 'ejecutable ajeno' -NoNewline
    $before = Get-UpState $s
    $e = Invoke-Setup 'bar2' $s
    Add-Update "marcador $damage no permite adoptar ejecutables ausentes del inventario" $e 2 (
        (Test-Settled $s) -and (Get-UpState $s) -eq $before)
    $e = Start-Harness 'bar1-uninstall.exe' "/S _?=$($s.Dir)"
    Add-Update "marcador $damage conserva el ejecutable ajeno al desinstalar" $e 0 (
        (Get-Content -LiteralPath $unknown -Raw) -eq 'ejecutable ajeno' -and -not (Test-Path -LiteralPath "HKCU:\$installKey"))
}

$s = New-BarInstall 'barra-exe-perdido' 1
Set-BarRun (Get-BarCommand $s.Dir)
Remove-Item -LiteralPath "$($s.Dir)\$barExe"
$empty = "$($s.Dir)\$barRoot\personal"
New-Item -ItemType Directory -Path $empty | Out-Null
$e = Invoke-Setup 'bar2' $s '/ARCONTE_BAR=0'
Add-Update 'quitar una barra dañada retira su inicio y conserva carpetas ajenas vacías' $e 0 (
    (Test-BarInstall $s 2 0) -and $null -eq (Get-BarRun) -and (Test-Path -LiteralPath $empty -PathType Container))

$s = New-BarInstall 'barra-inicio-ajeno' 1
$foreign = Get-BarCommand $s.Other
Set-BarRun $foreign
$e = Start-Harness 'bar1-uninstall.exe' "/S _?=$($s.Dir)"
Add-Update 'desinstalar una barra elegida respeta el inicio automático de otra instalación' $e 0 (
    (Get-BarRun) -eq $foreign -and -not (Test-Path -LiteralPath "$($s.Dir)\$barExe") -and
    -not (Test-Path -LiteralPath "HKCU:\$installKey"))

# Exercise both the installer and its separate recovery agent. The latter has
# no /ARCONTE_BAR flag, so recovery must use the durable transaction state.
foreach ($kind in 'fail', 'kill') {
    $s = New-BarInstall "barra-reversion-$kind" 1
    $command = Get-BarCommand $s.Dir
    Set-BarRun $command
    $before = Get-UpState $s
    $e = Invoke-Setup 'bar2' $s "--arconte-fault=before-commit --arconte-fault-kind=$kind /ARCONTE_BAR=0"
    $fired = Test-Fault $s "before-commit|$kind|1"
    $expected = 2
    $agent = 0
    if ($kind -eq 'kill') { $expected = 77; $agent = Invoke-Agent }
    Add-Update "retirar la barra y fallar antes de confirmar ($kind) restaura instalación, registro e inicio automático" $e $expected (
        $fired -and $agent -eq 0 -and (Get-UpState $s) -eq $before -and
        (Get-BarRun) -eq $command -and (Test-BarInstall $s 1 1)) "fallo=$fired agente=$agent"
}

$s = New-BarInstall 'barra-alta-interrumpida' 0
$e = Invoke-Setup 'bar2' $s '--arconte-fault=placed --arconte-fault-kind=kill /ARCONTE_BAR=1'
$fired = Test-Fault $s 'placed|kill|1'
$placed = (Test-Path -LiteralPath "$($s.Dir)\$barExe" -PathType Leaf)
$agent = Invoke-Agent
Add-Update 'interrupción al añadir la barra revierte los archivos recién colocados' $e 77 (
    $fired -and $placed -and $agent -eq 0 -and (Test-BarInstall $s 1 0) -and
    $null -eq (Get-BarRun)) "fallo=$fired instalada=$placed agente=$agent"

$s = New-BarInstall 'barra-confirmada' 1
Set-BarRun (Get-BarCommand $s.Dir)
$e = Invoke-Setup 'bar2' $s '--arconte-fault=committed --arconte-fault-kind=kill /ARCONTE_BAR=0'
$fired = Test-Fault $s 'committed|kill|1'
$agent = Invoke-Agent
Add-Update 'interrupción tras confirmar la retirada de la barra completa la limpieza al recuperar' $e 77 (
    $fired -and $agent -eq 0 -and (Test-BarInstall $s 2 0) -and $null -eq (Get-BarRun)) "fallo=$fired agente=$agent"
