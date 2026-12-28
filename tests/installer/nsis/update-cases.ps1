# Update transaction cases. Dot-sourced by run-harness.ps1, inside its work
# directory and with its helpers in scope.
#
# A synthetic application is installed and updated by electron-builder's
# complete installer script (patched copy) with build/installer.nsh, compiled
# with fault injection. Its identity is unique to the run: registry keys
# HKCU\Software\nsis-update-<run>*, an agent folder under %LOCALAPPDATA% and
# shortcuts in synthetic folders. None of it is ARCONTE's.

$t = (New-Item -ItemType Directory -Path "$work\update").FullName
$updateProduct = "nsis-update-$runId"
$up = $updateProduct
$upKeys = "Software\$up", "Software\$up-uninstall", "Software\$up-update", "Software\$up-update-agents", "Software\$up-update-recovered", "Software\$up-runonce", "Software\$up-qa-faults"
$upKeys += "Software\$up-bar-run"
$agentDirectory = Join-Path $env:LOCALAPPDATA "$up-updater"

function New-Payload([string]$Name, [hashtable]$Files) {
    $d = "$t\payload-$Name"
    foreach ($file in $Files.Keys) { New-Item -ItemType Directory -Force (Split-Path "$d\$file") | Out-Null; Set-Content -LiteralPath "$d\$file" -Value $Files[$file] -NoNewline }
    $d
}
# shared.dll is identical in both versions: a restored file can have the same
# content as its replacement. only-v1.dat exists only in the previous version.
$payload1 = New-Payload 'v1' @{ "$up.exe" = 'programa v1'; 'shared.dll' = 'biblioteca común'; 'only-v1.dat' = 'solo v1'; 'locales\es.pak' = 'es v1'; 'resources\app.asar' = 'asar v1' }
$payload2 = New-Payload 'v2' @{ "$up.exe" = 'programa v2'; 'shared.dll' = 'biblioteca común'; 'only-v2.dat' = 'solo v2'; 'locales\es.pak' = 'es v2'; 'resources\app.asar' = 'asar v2' }
node (Join-Path $PSScriptRoot 'manifest.cjs') $afterPack $t '' "v1=$payload1" "v2=$payload2" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Payload manifests failed' }
Build-Update 'up1' '1.0.0' $payload1 "$t\v1-manifest.nsh"
Build-Update 'up2' '2.0.0' $payload2 "$t\v2-manifest.nsh"

# Removes the deny rules a case put on a key, and on whatever was copied from it.
function Unlock-Tree([string]$Key) {
    $handle = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Key, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [Security.AccessControl.RegistryRights]'ReadKey, ChangePermissions')
    if (-not $handle) { return }
    try {
        $acl = $handle.GetAccessControl()
        foreach ($rule in @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | Where-Object AccessControlType -eq 'Deny')) { [void]$acl.RemoveAccessRule($rule) }
        $handle.SetAccessControl($acl)
        foreach ($sub in $handle.GetSubKeyNames()) { Unlock-Tree "$Key\$sub" }
    } finally { $handle.Dispose() }
}
function Reset-Identity {
    # Only keys named after this run.
    foreach ($key in $upKeys) {
        if ($key -notmatch "^Software\\nsis-update-$([regex]::Escape($runId))(-[a-z-]+)?$") { throw "Unexpected key $key" }
        Unlock-Tree $key
        Remove-Item -LiteralPath "HKCU:\$key" -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $agentDirectory) { Get-ChildItem -LiteralPath $agentDirectory -Filter 'arconte-recover-*.exe' -File | Remove-Item -Force }
}
function Get-RegState([string]$Key) {
    $handle = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Key)
    if (-not $handle) { return '(sin clave)' }
    try {
        $parts = @(foreach ($name in ($handle.GetValueNames() | Sort-Object)) { "$name=$($handle.GetValueKind($name)):$($handle.GetValue($name))" })
        foreach ($sub in ($handle.GetSubKeyNames() | Sort-Object)) { $parts += "[$sub]{" + (Get-RegState "$Key\$sub") + '}' }
        $parts -join ';'
    } finally { $handle.Dispose() }
}
function New-Scenario([string]$Name) {
    Reset-Identity
    $root = "$t\$Name"; New-Item -ItemType Directory -Force "$root\Escritorio", "$root\Inicio" | Out-Null
    [pscustomobject]@{ Root = $root; Dir = "$root\Instalación á"; Other = "$root\Otro destino"; Desktop = "$root\Escritorio\$up.lnk"; Menu = "$root\Inicio\$up.lnk"; Before = ''; Token = [guid]::NewGuid().ToString() }
}
function Get-UpState($s) {
    (Get-Snapshot $s.Dir) + ' ## ' + (Get-RegState "Software\$up") + ' ## ' + (Get-RegState "Software\$up-uninstall") + ' ## ' + (Get-Hash $s.Desktop) + (Get-Hash $s.Menu)
}
# Only for checking the installed baseline while a specific pending extraction
# remains inside it. All other entries, registration and shortcuts still count.
function Get-UpStateWithoutTransaction($s, [string]$Id) {
    $prefix = '.arconte-update-'+$Id
    $files = (Get-ChildItem -LiteralPath $s.Dir -Recurse -Force | Sort-Object FullName | ForEach-Object {
        $relative = $_.FullName.Substring($s.Dir.Length + 1)
        if ($relative -ne $prefix -and -not $relative.StartsWith($prefix+'\',[StringComparison]::OrdinalIgnoreCase)) {
            if ($_.PSIsContainer) { "$relative\" } else { "$relative=" + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.Substring(0, 8) }
        }
    }) -join '|'
    $files + ' ## ' + (Get-RegState "Software\$up") + ' ## ' + (Get-RegState "Software\$up-uninstall") + ' ## ' + (Get-Hash $s.Desktop) + (Get-Hash $s.Menu)
}
function Invoke-Setup([string]$Installer, $s, [string]$Extra = '', [string]$Directory = $s.Dir) {
    Start-Harness "$Installer-install.exe" "/S --currentuser --arconte-fault-token=$($s.Token) $Extra /DESKTOP=`"$($s.Desktop)`" /MENU=`"$($s.Menu)`" /D=$Directory"
}
# A previous version installed by this installer, with files of the user's in its folder.
function New-Installed([string]$Name) {
    $s = New-Scenario $Name
    if ((Invoke-Setup 'up1' $s) -ne 0) { throw "Could not prepare the previous version for $Name" }
    Set-Content -LiteralPath "$($s.Dir)\mi-proyecto.txt" 'archivo del usuario'; Set-Content -LiteralPath "$($s.Dir)\resources\mi-documento.txt" 'archivo del usuario'
    $s.Before = Get-UpState $s
    $s
}
# A previous version as 0.1.0 (no marker) or 0.1.1 (marker) left it: no recorded
# file list, the elevation helper present, DWORD values in its registration.
function New-Legacy([string]$Name, [switch]$Marker) {
    $s = New-Scenario $Name
    foreach ($file in "$up.exe", 'shared.dll', 'only-v2.dat', 'locales\es.pak', 'resources\app.asar', 'resources\elevate.exe', "Uninstall $up.exe") {
        New-Item -ItemType Directory -Force (Split-Path "$($s.Dir)\$file") | Out-Null; Set-Content -LiteralPath "$($s.Dir)\$file" "anterior $file" -NoNewline
    }
    New-Item -Path "HKCU:\Software\$up" | Out-Null
    Set-ItemProperty "HKCU:\Software\$up" InstallLocation $s.Dir; Set-ItemProperty "HKCU:\Software\$up" KeepShortcuts 'true'; Set-ItemProperty "HKCU:\Software\$up" ShortcutName $up
    if ($Marker) { Set-ItemProperty "HKCU:\Software\$up" ManifestUninstall '1' }
    New-Item -Path "HKCU:\Software\$up-uninstall" | Out-Null
    Set-ItemProperty "HKCU:\Software\$up-uninstall" DisplayName "$up 0.1"; Set-ItemProperty "HKCU:\Software\$up-uninstall" DisplayVersion '0.1'
    Set-ItemProperty "HKCU:\Software\$up-uninstall" UninstallString "`"$($s.Dir)\Uninstall $up.exe`" /currentuser"
    New-ItemProperty "HKCU:\Software\$up-uninstall" -Name NoModify -Value 1 -PropertyType DWord | Out-Null
    New-ItemProperty "HKCU:\Software\$up-uninstall" -Name EstimatedSize -Value 4321 -PropertyType DWord | Out-Null
    $link = $shellForUpdate.CreateShortcut($s.Desktop); $link.TargetPath = "$($s.Dir)\$up.exe"; $link.Save()
    $s.Before = Get-UpState $s
    $s
}
function Get-Journal([string]$Name) { (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-update" -ErrorAction SilentlyContinue).$Name }
function Get-TransactionFolders($s) { @(Get-ChildItem -LiteralPath $s.Root -Recurse -Directory -Force -Filter '.arconte-update-*' -ErrorAction SilentlyContinue) }
# Nothing of a transaction is left: no journal, no pending recovery, no folder, no agent.
# Folders of remains kept next to an installation of the scenario.
function Get-Recovered($s) { @(Get-ChildItem -LiteralPath $s.Root -Directory -Force -Filter '*.arconte-recovered-*' -ErrorAction SilentlyContinue | Sort-Object Name) }
# What a kept folder holds, with nothing left out: the installer must add nothing to it.
function Get-Kept($folder) { if (-not $folder) { return '(nada)' }; (@(Get-ChildItem -LiteralPath $folder.FullName -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($folder.FullName.Length + 1) + '=' + (Get-Content -LiteralPath $_.FullName -Raw) }) | Sort-Object) -join '|' }
function Join-Kept([string[]]$Entries) { ($Entries | Sort-Object) -join '|' }
function Test-Indexed($folder, [string]$Id) { $folder -and (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-update-recovered" -ErrorAction SilentlyContinue).($folder.FullName) -eq $Id }
function Test-Noticed($folder, [string]$Id = '') { $value = if ($folder) { (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-update-recovered\notice" -ErrorAction SilentlyContinue).($folder.FullName) }; [bool]$value -and (-not $Id -or $value -eq $Id) }
function Set-Partial([string]$Path, [int]$Bytes) { $stream = [IO.File]::Open($Path, 'Open', 'Write'); try { $stream.SetLength($Bytes) } finally { $stream.Dispose() } }
function Test-Settled($s, [switch]$Recovered) {
    # Unless the case expects it, nothing may have been set aside either.
    if (-not $Recovered -and (Get-Recovered $s).Count) { return $false }
    $armed = (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-runonce" -ErrorAction SilentlyContinue)."$up update recovery"
    # An agent that has just settled a transaction cannot delete itself. It may
    # remain only if it is listed, with its hash, for the next run to remove.
    $listed = (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-update-agents" -ErrorAction SilentlyContinue)
    $unlisted = @(Get-ChildItem -LiteralPath $agentDirectory -Filter 'arconte-recover-*.exe' -ErrorAction SilentlyContinue | Where-Object { -not $listed -or $listed.($_.FullName) -ne (Get-FileHash -LiteralPath $_.FullName).Hash })
    -not (Test-Path "HKCU:\Software\$up-update") -and -not $armed -and (Get-TransactionFolders $s).Count -eq 0 -and $unlisted.Count -eq 0
}
function Get-AgentCount { @(Get-ChildItem -LiteralPath $agentDirectory -Filter 'arconte-recover-*.exe' -ErrorAction SilentlyContinue).Count }
# Runs what Windows would run at the next sign-in: the recorded RunOnce command.
function Invoke-Agent([string]$Extra = '') {
    $command = (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-runonce" -ErrorAction SilentlyContinue)."$up update recovery"
    if (-not $command) { $command = "`"$(Get-Journal AgentPath)`" --arconte-recover=$(Get-Journal Id)" }
    if ($command -notmatch '^"([^"]+)" (--arconte-recover=\S+)$') { return -1 }
    (Start-Process -FilePath $Matches[1] -ArgumentList "$($Matches[2]) $Extra" -Wait -PassThru -WindowStyle Hidden).ExitCode
}
function Test-Updated($s, [string]$Directory = $s.Dir) {
    (Get-Content -LiteralPath "$Directory\$up.exe" -Raw -ErrorAction SilentlyContinue) -eq 'programa v2' -and
        (Get-Content -LiteralPath "$Directory\only-v2.dat" -Raw -ErrorAction SilentlyContinue) -eq 'solo v2' -and
        (Get-ItemProperty "HKCU:\Software\$up-uninstall").DisplayVersion -eq '2.0.0' -and (Get-ItemProperty "HKCU:\Software\$up").InstallLocation -eq $Directory
}
function Get-Unsettled($s) {
    $parts = @()
    if (Test-Path "HKCU:\Software\$up-update") { $parts += "diario(Id=$(Get-Journal Id) fase=$(Get-Journal Phase))" }
    if ((Get-ItemProperty -LiteralPath "HKCU:\Software\$up-runonce" -ErrorAction SilentlyContinue)."$up update recovery") { $parts += 'RunOnce armado' }
    $folders = Get-TransactionFolders $s; if ($folders.Count) { $parts += "carpetas: " + (($folders | ForEach-Object { (Get-ChildItem -LiteralPath $_.FullName -Recurse -Force -File | ForEach-Object { $_.FullName.Substring($s.Root.Length + 1) }) -join ',' }) -join ';') }
    $agents = Get-ChildItem -LiteralPath $agentDirectory -Filter 'arconte-recover-*.exe' -ErrorAction SilentlyContinue; if ($agents) { $parts += "agentes=$(@($agents).Count) anotados=$(Get-RegState "Software\$up-update-agents")" }
    $parts -join ' | '
}
function Add-Update([string]$Case, $Exit, $Expected, $Condition, [string]$Note = '') {
    if (-not $Condition -and $s) { $Note = "$Note [sin resolver: $(Get-Unsettled $s)]" }
    Add-Result 'update' $Case $Exit $Expected $Condition $Note
}
# The fixture's own record that the fault fired where it was asked to: without it,
# "exit 2 and the previous version intact" would also describe an update that
# gave up earlier for some other reason.
function Test-Fault($s, [string]$Expected, [string]$Which = 'arconte-fault') {
    (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-qa-faults\$($s.Token)" -ErrorAction SilentlyContinue).$Which -eq $Expected
}
$shellForUpdate = New-Object -ComObject WScript.Shell

# ---------- Without a previous version ----------
$s = New-Scenario 'nueva-fallo'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed'
Add-Update 'instalación nueva que falla al colocar: no queda nada' $e 2 (-not (Test-Path -LiteralPath $s.Dir) -and -not (Test-Path "HKCU:\Software\$up") -and -not (Test-Path "HKCU:\Software\$up-uninstall") -and -not (Test-Path -LiteralPath $s.Desktop) -and (Test-Settled $s))
$s = New-Scenario 'nueva-muerte'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'; $r = Invoke-Agent
Add-Update 'instalación nueva que muere al colocar; el agente la deshace' $e 77 ($r -eq 0 -and -not (Test-Path -LiteralPath $s.Dir) -and -not (Test-Path "HKCU:\Software\$up") -and (Test-Settled $s)) "agente=$r"
$s = New-Scenario 'nueva-correcta'; $e = Invoke-Setup 'up2' $s
Add-Update 'instalación nueva correcta' $e 0 ((Test-Updated $s) -and (Test-Settled $s) -and (Test-Path -LiteralPath $s.Desktop) -and (Get-RegState "Software\$up") -match '\[Files\]')

# ---------- Update that succeeds ----------
$s = New-Installed 'correcta'; $e = Invoke-Setup 'up2' $s
Add-Update 'actualización correcta: versión nueva, lista exacta y archivos ajenos intactos' $e 0 ((Test-Updated $s) -and (Test-Settled $s) -and -not (Test-Path -LiteralPath "$($s.Dir)\only-v1.dat") -and
    (Get-Content "$($s.Dir)\mi-proyecto.txt") -eq 'archivo del usuario' -and (Get-Content "$($s.Dir)\resources\mi-documento.txt") -eq 'archivo del usuario') (Get-Files $s.Dir)

# ---------- A detected failure at each point: the previous version is back, exactly ----------
foreach ($point in @(@('begin'), @('journal'), @('extract'), @('extract', 'corrupt'), @('snapshot'), @('withdrawing'), @('withdraw-file', 'fail', 2), @('withdrawn'), @('registration-removed'),
        @('place-file', 'fail', 2), @('placed'), @('registry'), @('shortcuts'), @('before-commit'))) {
    $kind = if ($point.Count -gt 1) { $point[1] } else { 'fail' }; $hit = if ($point.Count -gt 2) { $point[2] } else { 1 }
    $s = New-Installed "fallo-$($point[0])-$kind"; $e = Invoke-Setup 'up2' $s "--arconte-fault=$($point[0]) --arconte-fault-kind=$kind --arconte-fault-hit=$hit"
    $fired = Test-Fault $s "$($point[0])|$kind|$hit"; $state = (Get-UpState $s) -eq $s.Before
    # Extracted content that is not the recorded one is not deleted, by anybody: it is kept outside.
    $settled = if ($kind -eq 'corrupt') { $kept = Get-Recovered $s; (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=programa v2x" } else { Test-Settled $s }
    Add-Update "fallo en '$($point[0])' ($kind): vuelve la versión anterior idéntica" $e 2 ($fired -and $state -and $settled) "punto-alcanzado=$fired idéntica=$state"
}

# ---------- The process dies at each point; the agent settles it ----------
foreach ($point in @(@('journal'), @('extract'), @('snapshot'), @('withdraw-file', 2), @('withdrawn'), @('place-file', 3), @('placed'), @('registry'), @('before-commit'))) {
    $hit = if ($point.Count -gt 1) { $point[1] } else { 1 }
    $s = New-Installed "muerte-$($point[0])"; $e = Invoke-Setup 'up2' $s "--arconte-fault=$($point[0]) --arconte-fault-kind=kill --arconte-fault-hit=$hit"
    $phase = Get-Journal Phase; $fired = Test-Fault $s "$($point[0])|kill|$hit"; $r = Invoke-Agent; $state = (Get-UpState $s) -eq $s.Before
    Add-Update "muerte en '$($point[0])' (fase $phase): el agente devuelve la versión anterior idéntica" $e 77 ($fired -and $r -eq 0 -and $state -and (Test-Settled $s)) "punto-alcanzado=$fired agente=$r idéntica=$state"
}
$s = New-Installed 'muerte-committed'; $e = Invoke-Setup 'up2' $s '--arconte-fault=committed --arconte-fault-kind=kill'; $phase = Get-Journal Phase; $r = Invoke-Agent
Add-Update "muerte tras el commit (fase $phase): el agente termina la limpieza y queda la versión nueva" $e 77 ($r -eq 0 -and (Test-Updated $s) -and (Test-Settled $s) -and -not (Test-Path -LiteralPath "$($s.Dir)\only-v1.dat")) "agente=$r"

$agents = Get-AgentCount; $r = Invoke-Setup 'up2' $s
Add-Update 'el agente usado queda anotado y la siguiente ejecución del instalador lo elimina' $r 0 ($agents -eq 1 -and (Get-AgentCount) -eq 0 -and -not (Test-Path "HKCU:\Software\$up-update-agents") -and (Test-Updated $s)) "agentes antes=$agents después=$(Get-AgentCount)"

# ---------- Remains that cannot be recognised are kept, outside the installation ----------
$dying = '--arconte-fault=extract --arconte-fault-kind=kill'
$foreignNote = 'de-otra-persona.txt=no tocar'
function New-Foreign([string]$Path, [string]$Text = 'no tocar') { New-Item -ItemType Directory $Path | Out-Null; Set-Content -LiteralPath "$Path\de-otra-persona.txt" $Text -NoNewline }

$s = New-Installed 'conserva-parcial'; $e = Invoke-Setup 'up2' $s $dying; $phase = Get-Journal Phase; $id = Get-Journal Id; $new = Join-Path (Get-Journal NewDirectory) 'new'
Set-Partial "$new\$up.exe" 4; Remove-Item -LiteralPath "$new\only-v2.dat", "$new\resources\app.asar"; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update "muerte extrayendo con un archivo a medias (fase $phase): no se borra, sale del árbol instalado y vuelve la anterior idéntica" $e 77 ($phase -eq 'extracting' -and $r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and
    $kept.Count -eq 1 -and $kept[0].Name -eq "Instalación á.arconte-recovered-$id" -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id) -and (Test-Noticed $kept[0] $id)) "agente=$r conservado=$(Get-Kept $kept[0])"

$s = New-Installed 'conserva-alterado'; $e = Invoke-Setup 'up2' $s '--arconte-fault=extract --arconte-fault-kind=corrupt --arconte-fault2=extract --arconte-fault2-kind=kill'; $id = Get-Journal Id
$fired = (Test-Fault $s 'extract|corrupt|1') -and (Test-Fault $s 'extract|kill|1' 'arconte-fault2'); $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'archivo extraído alterado y muerte, solo con indicadores del fixture: se conserva fuera' $e 77 ($fired -and $r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=programa v2x" -and (Test-Indexed $kept[0] $id)) "puntos-alcanzados=$fired agente=$r conservado=$(Get-Kept $kept[0])"

$s = New-Scenario 'conserva-nueva'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'instalación nueva que muere extrayendo: el destino no queda y lo incierto se conserva a su lado' $e 77 ($r -eq 0 -and -not (Test-Path -LiteralPath $s.Dir) -and -not (Test-Path "HKCU:\Software\$up") -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agente=$r conservado=$(Get-Kept $kept[0])"

$s = New-Installed 'conserva-ajenos'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $new = Join-Path (Get-Journal NewDirectory) 'new'
Set-Partial "$new\$up.exe" 4; Set-Content -LiteralPath "$new\nota-ajena.txt" 'archivo ajeno' -NoNewline; Set-Content -LiteralPath "$new\shared.dll" 'contenido ajeno' -NoNewline; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'fase extracting: archivo ajeno insertado y archivo del paquete sustituido por otro contenido: los dos se conservan intactos' $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and
    (Get-Kept $kept[0]) -eq (Join-Kept "new\$up.exe=prog", 'new\nota-ajena.txt=archivo ajeno', 'new\shared.dll=contenido ajeno') -and (Test-Indexed $kept[0] $id)) "agente=$r conservado=$(Get-Kept $kept[0])"

$s = New-Installed 'conserva-verificado'; $e = Invoke-Setup 'up2' $s '--arconte-fault=snapshot --arconte-fault-kind=kill'; $phase = Get-Journal Phase; $id = Get-Journal Id
Set-Content -LiteralPath (Join-Path (Get-Journal NewDirectory) 'new\shared.dll') 'contenido ajeno' -NoNewline; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update "fase ${phase}: archivo sustituido tras verificar lo extraído: se conserva intacto, fuera" $e 77 ($phase -eq 'staged' -and $r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq 'new\shared.dll=contenido ajeno' -and (Test-Indexed $kept[0] $id)) "agente=$r conservado=$(Get-Kept $kept[0])"

$s = New-Installed 'conserva-commit'; $e = Invoke-Setup 'up2' $s '--arconte-fault=committed --arconte-fault-kind=kill'; $id = Get-Journal Id
Set-Content -LiteralPath (Join-Path (Get-Journal OldDirectory) 'old\only-v1.dat') 'cambiado por alguien' -NoNewline; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'tras el commit, un archivo apartado de la versión anterior que alguien cambió: se conserva fuera y queda la versión nueva' $e 77 ($r -eq 0 -and (Test-Updated $s) -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq 'old\only-v1.dat=cambiado por alguien' -and (Test-Indexed $kept[0] $id)) "agente=$r conservado=$(Get-Kept $kept[0])"

# Two folders in one transaction: both are recorded and both are listed to be announced.
$s = New-Installed 'conserva-dos'; $e = Invoke-Setup 'up2' $s '--arconte-fault=committed --arconte-fault-kind=kill' $s.Other; $id = Get-Journal Id
Set-Content -LiteralPath (Join-Path (Get-Journal OldDirectory) 'old\only-v1.dat') 'cambiado por alguien' -NoNewline; Set-Content -LiteralPath (Join-Path (Get-Journal NewDirectory) 'nota-ajena.txt') 'archivo ajeno' -NoNewline; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'otro destino tras el commit, con restos en las dos carpetas: se conservan las dos y el aviso pendiente nombra las dos' $e 77 ($r -eq 0 -and (Test-Updated $s $s.Other) -and (Test-Settled $s -Recovered) -and $kept.Count -eq 2 -and
    $kept[0].Name -eq "Instalación á.arconte-recovered-$id" -and (Get-Kept $kept[0]) -eq 'old\only-v1.dat=cambiado por alguien' -and $kept[1].Name -eq "Otro destino.arconte-recovered-$id" -and (Get-Kept $kept[1]) -eq 'nota-ajena.txt=archivo ajeno' -and
    (Test-Indexed $kept[0] $id) -and (Test-Indexed $kept[1] $id) -and (Test-Noticed $kept[0] $id) -and (Test-Noticed $kept[1] $id)) "agente=$r carpetas=$(($kept | ForEach-Object Name) -join ', ')"

# The process that extracts, when what it extracted is not what it should be.
$s = New-Installed 'conserva-mismo-proceso'; $e = Invoke-Setup 'up2' $s '--arconte-fault=extract --arconte-fault-kind=corrupt'; $kept = Get-Recovered $s
Add-Update 'el propio instalador encuentra alterado lo que extrajo: tampoco lo borra; lo conserva fuera y deja la anterior idéntica' $e 2 ((Test-Fault $s 'extract|corrupt|1') -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=programa v2x" -and (Test-Noticed $kept[0])) "conservado=$(Get-Kept $kept[0])"

# The process dies while keeping them.
$s = New-Installed 'conserva-muerte-antes'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$r1 = Invoke-Agent '--arconte-fault=conserve-recorded --arconte-fault-kind=kill'; $recorded = Get-Journal 'Recovery-new'
$open = (Get-Journal Id) -eq $id -and (Get-Journal Phase) -eq 'rolled-back' -and (Test-Path -LiteralPath "$tx\new\$up.exe") -and -not (Get-Recovered $s).Count -and $recorded -eq "$($s.Dir).arconte-recovered-$id"
$r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'muerte tras anotar el destino y antes de mover: nada se ha movido, el diario sigue; el siguiente agente lo conserva' $e 77 ($r1 -eq 77 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and $kept[0].FullName -eq $recorded -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agente1=$r1 pendiente=$open agente2=$r2 conservado=$(Get-Kept $kept[0])"

$s = New-Installed 'conserva-muerte-despues'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$r1 = Invoke-Agent '--arconte-fault=conserve-moved --arconte-fault-kind=kill'; $kept = Get-Recovered $s
$open = (Get-Journal Id) -eq $id -and -not (Test-Path -LiteralPath $tx) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and -not (Test-Indexed $kept[0] $id)
$r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'muerte tras mover y antes de registrarlo: el diario sigue y nombra la carpeta; el siguiente agente la registra sin tocarla' $e 77 ($r1 -eq 77 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agente1=$r1 pendiente=$open agente2=$r2 conservado=$(Get-Kept $kept[0])"

$s = New-Installed 'conserva-muerte-reintento'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$r1 = Invoke-Agent '--arconte-fault=conserve-recorded --arconte-fault-kind=kill'; $r2 = Invoke-Agent '--arconte-fault=conserve-moved --arconte-fault-kind=kill'; $open = (Get-Journal Id) -eq $id -and -not (Test-Path -LiteralPath $tx); $r3 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'muerte antes de mover y otra muerte en el reintento, ya movido: el tercer agente termina con una sola carpeta' $e 77 ($r1 -eq 77 -and $r2 -eq 77 -and $open -and $r3 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agentes=$r1,$r2,$r3"

# A record that cannot be made durable.
$s = New-Installed 'conserva-flush-diario'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$r1 = Invoke-Agent '--arconte-fault=flush-recovery'; $open = (Get-Journal Id) -eq $id -and (Test-Path -LiteralPath "$tx\new\$up.exe") -and -not (Get-Recovered $s).Count; $r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'no se puede asegurar el destino en el diario: no se mueve nada y queda pendiente; después se conserva' $e 77 ($r1 -eq 2 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agente1=$r1 pendiente=$open agente2=$r2"

$s = New-Installed 'conserva-flush-indice'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$r1 = Invoke-Agent '--arconte-fault=flush-recovered-index'; $kept = Get-Recovered $s; $open = (Get-Journal Id) -eq $id -and (Get-Journal Phase) -eq 'rolled-back' -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog"; $r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'movido pero no se puede asegurar el registro propio: el diario no se cierra; después se registra' $e 77 ($r1 -eq 2 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agente1=$r1 pendiente=$open agente2=$r2"

# The name is taken.
$s = New-Installed 'conserva-colision'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4
New-Foreign "$($s.Dir).arconte-recovered-$id"; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'el nombre de destino ya existe con archivos de otro: no se toca y lo incierto va a un nombre nuevo' $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 2 -and (Get-Kept $kept[0]) -eq $foreignNote -and -not (Test-Indexed $kept[0] $id) -and
    $kept[1].Name -eq "Instalación á.arconte-recovered-$id-2" -and (Get-Kept $kept[1]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[1] $id)) "agente=$r carpetas=$(($kept | ForEach-Object Name) -join ', ')"

$s = New-Installed 'conserva-colision-tardia'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4
$r1 = Invoke-Agent '--arconte-fault=conserve-recorded --arconte-fault-kind=kill'; New-Foreign (Get-Journal 'Recovery-new'); $r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'alguien crea el destino ya anotado mientras el proceso estaba muerto: no se toca y se usa otro nombre' $e 77 ($r1 -eq 77 -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 2 -and (Get-Kept $kept[0]) -eq $foreignNote -and -not (Test-Indexed $kept[0] $id) -and
    (Get-Kept $kept[1]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[1] $id)) "agente1=$r1 agente2=$r2 carpetas=$(($kept | ForEach-Object Name) -join ', ')"

$s = New-Installed 'conserva-nueve'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4; $base = "$($s.Dir).arconte-recovered-$id"
foreach ($n in 1..9) { New-Foreign $(if ($n -eq 1) { $base } else { "$base-$n" }) "no tocar $n" }
$r1 = Invoke-Agent; $kept = Get-Recovered $s
$open = (Get-Journal Id) -eq $id -and (Get-Journal Phase) -eq 'rolled-back' -and (Test-Path -LiteralPath "$tx\new\$up.exe") -and $kept.Count -eq 9 -and -not @($kept | Where-Object { (Get-Kept $_) -notmatch '^de-otra-persona\.txt=no tocar \d$' -or (Test-Indexed $_ $id) }).Count
Remove-Item -LiteralPath "$base-5" -Recurse -Force; $r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'los nueve nombres están ocupados por otros: no se usa ninguno y queda pendiente con su diario; al quedar uno libre se conserva ahí' $e 77 ($r1 -eq 2 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 9 -and
    (Get-Kept (Get-Item -LiteralPath "$base-5")) -eq "new\$up.exe=prog" -and @($kept | Where-Object { (Get-Kept $_) -match '^de-otra-persona\.txt=no tocar \d$' }).Count -eq 8) "agente1=$r1 pendiente=$open agente2=$r2"

# What the journal says about where they went is not taken on trust.
$s = New-Installed 'conserva-junction-destino'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4
$r1 = Invoke-Agent '--arconte-fault=conserve-moved --arconte-fault-kind=kill'; $moved = Get-Journal 'Recovery-new'
Move-Item -LiteralPath $moved -Destination "$($s.Root)\guardada"; New-Item -ItemType Directory "$($s.Root)\objetivo" | Out-Null; Set-Content -LiteralPath "$($s.Root)\objetivo\dato.txt" 'dato ajeno' -NoNewline
New-Item -ItemType Junction -Path $moved -Target "$($s.Root)\objetivo" | Out-Null; $r2 = Invoke-Agent
$open = (Get-Journal Id) -eq $id -and -not (Test-Path "HKCU:\Software\$up-update-recovered") -and (Get-Content -LiteralPath "$($s.Root)\objetivo\dato.txt" -Raw) -eq 'dato ajeno' -and @(Get-ChildItem -LiteralPath "$($s.Root)\objetivo" -Force).Count -eq 1
[IO.Directory]::Delete($moved); Move-Item -LiteralPath "$($s.Root)\guardada" -Destination $moved; $r3 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'tras mover, alguien pone un junction donde estaba la carpeta conservada: no se registra ni se sigue, queda pendiente; al volver la carpeta se registra' $e 77 ($r1 -eq 77 -and $r2 -eq 2 -and $open -and $r3 -eq 0 -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agentes=$r1,$r2,$r3 pendiente=$open"

$s = New-Installed 'conserva-ruta-externa'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4
$r1 = Invoke-Agent '--arconte-fault=conserve-moved --arconte-fault-kind=kill'; $moved = Get-Journal 'Recovery-new'; New-Foreign "$($s.Root)\externa"
Set-ItemProperty -LiteralPath "HKCU:\Software\$up-update" -Name 'Recovery-new' -Value "$($s.Root)\externa"; $r2 = Invoke-Agent
$open = (Get-Journal Id) -eq $id -and -not (Test-Path "HKCU:\Software\$up-update-recovered") -and (Get-Kept (Get-Item -LiteralPath "$($s.Root)\externa")) -eq $foreignNote
Set-ItemProperty -LiteralPath "HKCU:\Software\$up-update" -Name 'Recovery-new' -Value $moved; $r3 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'el diario nombra como destino una carpeta de otro sitio y la de la transacción ya no está: no se registra esa carpeta ni se cierra' $e 77 ($r1 -eq 77 -and $r2 -eq 2 -and $open -and $r3 -eq 0 -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Test-Indexed $kept[0] $id) -and
    -not (Get-ItemProperty "HKCU:\Software\$up-update-recovered").("$($s.Root)\externa")) "agentes=$r1,$r2,$r3 pendiente=$open"

$s = New-Installed 'conserva-ruta-externa-2'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4
$r1 = Invoke-Agent '--arconte-fault=conserve-recorded --arconte-fault-kind=kill'; New-Foreign "$($s.Root)\externa"
Set-ItemProperty -LiteralPath "HKCU:\Software\$up-update" -Name 'Recovery-new' -Value "$($s.Root)\externa"; $r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'el diario nombra una carpeta de otro sitio y la de la transacción sigue ahí: se ignora ese nombre y se conserva junto a la instalación' $e 77 ($r1 -eq 77 -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and $kept[0].Name -eq "Instalación á.arconte-recovered-$id" -and
    (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Get-Kept (Get-Item -LiteralPath "$($s.Root)\externa")) -eq $foreignNote -and -not (Get-ItemProperty "HKCU:\Software\$up-update-recovered").("$($s.Root)\externa")) "agentes=$r1,$r2"

$s = New-Installed 'conserva-perdida'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$r1 = Invoke-Agent '--arconte-fault=conserve-recorded --arconte-fault-kind=kill'; Remove-Item -LiteralPath $tx -Recurse -Force; $r2 = Invoke-Agent
Add-Update 'el diario anotó un destino y la carpeta no está ni en su sitio ni en el destino: no se cierra en silencio' $e 77 ($r1 -eq 77 -and $r2 -eq 2 -and (Get-Journal Id) -eq $id -and (Get-Journal Phase) -eq 'rolled-back' -and -not (Test-Path "HKCU:\Software\$up-update-recovered") -and (Get-UpState $s) -eq $s.Before) "agentes=$r1,$r2"

# It cannot be moved now.
$s = New-Installed 'conserva-en-uso'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
$handle = [IO.File]::Open("$tx\new\$up.exe", 'Open', 'Read', 'ReadWrite')
try { $r1 = Invoke-Agent; $open = (Get-Journal Id) -eq $id -and (Get-Journal Phase) -eq 'rolled-back' -and (Test-Path -LiteralPath "$tx\new\$up.exe") -and -not (Get-Recovered $s).Count } finally { $handle.Dispose() }
$r2 = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'el archivo incierto está abierto por otro programa: no se mueve, queda pendiente con su diario; al cerrarlo se conserva' $e 77 ($r1 -eq 2 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog") "agente1=$r1 pendiente=$open agente2=$r2"

# A link somebody put among them is moved as it is, never followed.
$s = New-Installed 'conserva-enlace'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Set-Partial "$tx\new\$up.exe" 4
New-Item -ItemType Directory "$($s.Root)\objetivo" | Out-Null; Set-Content -LiteralPath "$($s.Root)\objetivo\dato.txt" 'dato ajeno' -NoNewline
New-Item -ItemType Junction -Path "$tx\new\enlace-ajeno" -Target "$($s.Root)\objetivo" | Out-Null; $r = Invoke-Agent; $kept = Get-Recovered $s
$link = if ($kept.Count -eq 1) { Get-Item -LiteralPath "$($kept[0].FullName)\new\enlace-ajeno" -Force -ErrorAction SilentlyContinue }
$intact = (Get-Content -LiteralPath "$($s.Root)\objetivo\dato.txt" -Raw) -eq 'dato ajeno' -and @(Get-ChildItem -LiteralPath "$($s.Root)\objetivo" -Force).Count -eq 1
Add-Update 'junction ajeno dentro de la carpeta de extracción: se mueve el enlace tal cual y su objetivo no se toca' $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s -Recovered) -and $link -and ($link.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $intact -and
    (Get-Content -LiteralPath "$($kept[0].FullName)\new\$up.exe" -Raw) -eq 'prog' -and (Test-Indexed $kept[0] $id)) "agente=$r enlace=$([bool]$link) objetivo-intacto=$intact"

# Another destination, and recovery by a later installer.
$s = New-Installed 'conserva-otro-destino'; $e = Invoke-Setup 'up2' $s $dying $s.Other; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4; $r = Invoke-Agent; $kept = Get-Recovered $s
Add-Update 'otro destino que muere extrayendo: el destino nuevo no queda, lo incierto se conserva a su lado y la anterior sigue idéntica' $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and -not (Test-Path -LiteralPath $s.Other) -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and
    $kept[0].Name -eq "Otro destino.arconte-recovered-$id" -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Indexed $kept[0] $id)) "agente=$r carpetas=$(($kept | ForEach-Object Name) -join ', ')"

$s = New-Installed 'conserva-instalador'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Set-Partial (Join-Path (Get-Journal NewDirectory) "new\$up.exe") 4; $r = Invoke-Setup 'up2' $s; $kept = Get-Recovered $s
Add-Update 'archivo a medias y se ejecuta de nuevo el instalador en silencio: actualiza, lo incierto queda fuera y el aviso sigue pendiente' $e 77 ($r -eq 0 -and (Test-Updated $s) -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Kept $kept[0]) -eq "new\$up.exe=prog" -and (Test-Noticed $kept[0] $id)) "instalador=$r"

# The agent is lost before the previous version was touched: nothing is abandoned.
$s = New-Installed 'sin-agente-en-uso'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; $tx = Get-Journal NewDirectory; Remove-Item -LiteralPath (Get-Journal AgentPath) -Force
$pendingFiles = Get-Kept (Get-Item -LiteralPath $tx)
$handle = [IO.File]::Open("$tx\new\shared.dll", 'Open', 'Read', 'ReadWrite')
try {
    $r1 = Invoke-Setup 'up2' $s
    $checks = [ordered]@{
        journal = (Get-Journal Id) -eq $id
        extraction = (Get-Kept (Get-Item -LiteralPath $tx)) -eq $pendingFiles
        unmoved = -not (Get-Recovered $s).Count
        installed = (Get-UpStateWithoutTransaction $s $id) -eq $s.Before
    }
    $open = -not ($checks.Values -contains $false)
} finally { $handle.Dispose() }
$r2 = Invoke-Setup 'up2' $s; $kept = Get-Recovered $s
Add-Update 'agente perdido y la carpeta extraída no se puede mover: el instalador se detiene con el diario intacto; al poder moverla, la conserva entera y actualiza' $e 77 ($r1 -eq 2 -and $open -and $r2 -eq 0 -and (Test-Updated $s) -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and
    (Get-Content -LiteralPath "$($kept[0].FullName)\new\only-v2.dat" -Raw) -eq 'solo v2' -and (Test-Indexed $kept[0] $id)) "instalador1=$r1 pendiente=$open componentes=$($checks|ConvertTo-Json -Compress) instalador2=$r2"

$s = New-Scenario 'sin-agente-nueva'; $e = Invoke-Setup 'up2' $s $dying; $id = Get-Journal Id; Remove-Item -LiteralPath (Get-Journal AgentPath) -Force; $r = Invoke-Setup 'up2' $s; $kept = Get-Recovered $s
Add-Update 'agente perdido en una instalación nueva: lo extraído se conserva entero fuera y la instalación posterior termina' $e 77 ($r -eq 0 -and (Test-Updated $s) -and (Test-Settled $s -Recovered) -and $kept.Count -eq 1 -and (Get-Content -LiteralPath "$($kept[0].FullName)\new\only-v2.dat" -Raw) -eq 'solo v2' -and (Test-Indexed $kept[0] $id)) "instalador=$r"

# ---------- Other ways of recovering ----------
$s = New-Installed 'recupera-instalador'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'; $r = Invoke-Setup 'up2' $s
Add-Update 'tras una muerte, ejecutar de nuevo el instalador recupera y actualiza' $e 77 ($r -eq 0 -and (Test-Updated $s) -and (Test-Settled $s)) "instalador=$r"
# The uninstaller that was placed is the new version's. Once the agent has put
# the previous version back, it must not remove it with its own file list.
$s = New-Installed 'recupera-desinstalador'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'
$r1 = Start-Harness 'up2-uninstall.exe' "/S _?=$($s.Dir)"; $restored = (Get-UpState $s) -eq $s.Before; $agents = Get-AgentCount
# What Windows would run next: the uninstaller that is installed now, from a copy outside the folder.
Copy-Item -LiteralPath "$($s.Dir)\Uninstall $up.exe" "$($s.Root)\desinstalador-instalado.exe"
$r2 = (Start-Process "$($s.Root)\desinstalador-instalado.exe" -ArgumentList "/S _?=$($s.Dir)" -Wait -PassThru -WindowStyle Hidden).ExitCode
Add-Update 'tras una muerte, el desinstalador de la versión nueva recupera la anterior y no la retira; el instalado deja solo los archivos ajenos' $e 77 ($r1 -eq 2 -and $restored -and $agents -eq 0 -and $r2 -eq 0 -and (Test-Settled $s) -and
    (Get-Files $s.Dir) -eq 'mi-proyecto.txt,resources\mi-documento.txt' -and -not (Test-Path "HKCU:\Software\$up") -and -not (Test-Path "HKCU:\Software\$up-uninstall") -and -not (Test-Path "HKCU:\Software\$up-update-agents")) "nuevo=$r1 restaurada=$restored agentes=$agents instalado=$r2; quedan: $(Get-Files $s.Dir)"
$s = New-Scenario 'recupera-desinstalador-misma'; $r0 = Invoke-Setup 'up2' $s; Set-Content -LiteralPath "$($s.Dir)\mi-proyecto.txt" 'archivo del usuario'
$e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'; $r = Start-Harness 'up2-uninstall.exe' "/S _?=$($s.Dir)"
Add-Update 'reinstalación de la misma versión que muere: su desinstalador recupera y desinstala, y deja solo el archivo ajeno' $e 77 ($r0 -eq 0 -and $r -eq 0 -and (Test-Settled $s) -and (Get-Files $s.Dir) -eq 'mi-proyecto.txt' -and
    -not (Test-Path "HKCU:\Software\$up") -and (Get-AgentCount) -eq 0 -and -not (Test-Path "HKCU:\Software\$up-update-agents")) "instalación=$r0 desinstalador=$r; quedan: $(Get-Files $s.Dir); agentes=$(Get-AgentCount)"

# ---------- Failures while going back ----------
$s = New-Installed 'doble-fallo'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault2=restore-file --arconte-fault2-kind=undo --arconte-fault2-hit=2'
$open = [bool](Get-Journal Id); $fired = (Test-Fault $s 'placed|fail|1') -and (Test-Fault $s 'restore-file|undo|2' 'arconte-fault2'); $r = Invoke-Agent
Add-Update 'segundo fallo durante la reversión: queda pendiente y el agente la completa' $e 2 ($fired -and $open -and $r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "puntos-alcanzados=$fired pendiente=$open agente=$r"
$s = New-Installed 'muerte-reversion'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault2=restore-file --arconte-fault2-kind=kill --arconte-fault2-hit=2'; $r = Invoke-Agent
Add-Update 'muerte durante la reversión: el agente la completa' $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "agente=$r"
$s = New-Installed 'muerte-limpieza'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault2=discard-new-done --arconte-fault2-kind=kill'; $phase = Get-Journal Phase; $r = Invoke-Agent
Add-Update "muerte limpiando tras restaurar (fase $phase): no se vuelve a mover la versión restaurada" $e 77 ($phase -eq 'rolled-back' -and $r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "agente=$r"
$s = New-Installed 'flush-reversion'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault2=flush-rolled-back'
$files = (Get-Snapshot $s.Dir) -ne '' -and (Get-Content "$($s.Dir)\$up.exe" -Raw) -eq 'programa v1'; $open = [bool](Get-Journal Id); $r = Invoke-Agent
Add-Update 'no se puede asegurar el fin de la reversión: no se limpia hasta poder confirmarlo' $e 2 ($files -and $open -and $r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "pendiente=$open agente=$r"

# ---------- What cannot be read or deleted while going back is not somebody else's ----------
$s = New-Scenario 'enlace-nuevo-en-uso'; $e = Invoke-Setup 'up2' $s '--arconte-fault=before-commit --arconte-fault-kind=kill'
$created = Test-Path -LiteralPath $s.Desktop; $handle = [IO.File]::Open($s.Desktop, 'Open', 'Read', 'None')
try { $r1 = Invoke-Agent; $open = [bool](Get-Journal Id) -and (Get-Journal Phase) -ne 'rolled-back' -and (Test-Path -LiteralPath $s.Desktop) } finally { $handle.Dispose() }
$r2 = Invoke-Agent
Add-Update 'acceso directo nuevo en uso al deshacer una instalación nueva: queda pendiente; al liberarlo no queda nada' $e 77 ($created -and $r1 -eq 2 -and $open -and $r2 -eq 0 -and -not (Test-Path -LiteralPath $s.Desktop) -and -not (Test-Path -LiteralPath $s.Dir) -and -not (Test-Path "HKCU:\Software\$up") -and (Test-Settled $s)) "creado=$created agente1=$r1 pendiente=$open agente2=$r2"
$s = New-Scenario 'registro-nuevo-no-se-borra'; $e = Invoke-Setup 'up2' $s '--arconte-fault=before-commit --arconte-fault-kind=kill'
$handle = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\$up", [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [Security.AccessControl.RegistryRights]'ReadKey, ChangePermissions')
$acl = $handle.GetAccessControl(); $acl.AddAccessRule([Security.AccessControl.RegistryAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User, [Security.AccessControl.RegistryRights]'Delete', 'ContainerInherit', 'None', 'Deny'))
$handle.SetAccessControl($acl); $handle.Dispose(); $r1 = Invoke-Agent
$open = [bool](Get-Journal Id) -and (Get-Journal Phase) -ne 'rolled-back' -and (Test-Path "HKCU:\Software\$up"); Unlock-Tree "Software\$up"; $r2 = Invoke-Agent
Add-Update 'clave nueva del registro que no se puede borrar al deshacer: queda pendiente; al poder borrarla no queda nada' $e 77 ($r1 -eq 2 -and $open -and $r2 -eq 0 -and -not (Test-Path "HKCU:\Software\$up") -and -not (Test-Path "HKCU:\Software\$up-uninstall") -and -not (Test-Path -LiteralPath $s.Dir) -and (Test-Settled $s)) "agente1=$r1 pendiente=$open agente2=$r2"
$s = New-Installed 'copia-de-enlace-en-uso'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault2=discard-new-done --arconte-fault2-kind=kill'
$copy = Join-Path (Get-Journal NewDirectory) 'links\desktop.lnk'; $had = Test-Path -LiteralPath $copy; $handle = [IO.File]::Open($copy, 'Open', 'Read', 'None')
try { $r1 = Invoke-Agent; $open = [bool](Get-Journal Id) -and (Get-Journal Phase) -eq 'rolled-back' -and (Test-Path -LiteralPath $copy) } finally { $handle.Dispose() }
$r2 = Invoke-Agent
Add-Update 'copia guardada del acceso directo en uso al limpiar: el diario se conserva; al liberarla termina' $e 77 ($had -and $r1 -eq 2 -and $open -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "copia=$had agente1=$r1 pendiente=$open agente2=$r2"

# ---------- A commit that cannot be made durable ----------
$s = New-Installed 'flush-commit'; $e = Invoke-Setup 'up2' $s '--arconte-fault=flush-committed'
$both = (Get-Content "$($s.Dir)\$up.exe" -Raw) -eq 'programa v2' -and @(Get-ChildItem -LiteralPath (Get-Journal OldDirectory) -Recurse -File -Filter "$up.exe").Count -eq 1
$state = Get-UpState $s; $r1 = Invoke-Agent '--arconte-fault=flush-committed'; $unchanged = (Get-UpState $s) -eq $state -and [bool](Get-Journal Id); $r2 = Invoke-Agent
Add-Update 'commit visible pero no asegurado: ni se deshace ni se descarta; se resuelve al poder confirmarlo' $e 2 ($both -and $r1 -eq 2 -and $unchanged -and $r2 -eq 0 -and (Test-Updated $s) -and (Test-Settled $s)) "ambas=$both agente1=$r1 sin-cambios=$unchanged agente2=$r2"

# ---------- Things that appear during an interruption ----------
$s = New-Installed 'ajeno-aparece'; $e = Invoke-Setup 'up2' $s '--arconte-fault=withdrawn --arconte-fault-kind=kill'
Set-Content -LiteralPath "$($s.Dir)\shared.dll" 'archivo ajeno aparecido' -NoNewline; $old = Get-Journal OldDirectory; $r1 = Invoke-Agent
$kept = (Get-Content "$($s.Dir)\shared.dll" -Raw) -eq 'archivo ajeno aparecido' -and (Test-Path -LiteralPath "$old\old\shared.dll"); Remove-Item -LiteralPath "$($s.Dir)\shared.dll"; $r2 = Invoke-Agent
Add-Update 'archivo ajeno aparecido en el sitio de uno apartado: se conservan ambos; al quitarlo se recupera' $e 77 ($r1 -eq 2 -and $kept -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "agente1=$r1 conservados=$kept agente2=$r2"
$s = New-Installed 'enlace-aparece'; $e = Invoke-Setup 'up2' $s '--arconte-fault=withdrawn --arconte-fault-kind=kill'
New-Item -ItemType Directory "$($s.Root)\objetivo" | Out-Null; Set-Content "$($s.Root)\objetivo\es.pak" 'dato ajeno'
$emptied = (Test-Path -LiteralPath "$($s.Dir)\locales") -and -not @(Get-ChildItem -LiteralPath "$($s.Dir)\locales" -Force).Count
if (Test-Path -LiteralPath "$($s.Dir)\locales") { Remove-Item -LiteralPath "$($s.Dir)\locales" -Recurse -Force }
New-Item -ItemType Junction -Path "$($s.Dir)\locales" -Target "$($s.Root)\objetivo" | Out-Null; $r1 = Invoke-Agent
$kept = (Get-Content "$($s.Root)\objetivo\es.pak") -eq 'dato ajeno' -and @(Get-ChildItem "$($s.Root)\objetivo").Count -eq 1
[IO.Directory]::Delete("$($s.Dir)\locales"); New-Item -ItemType Directory "$($s.Dir)\locales" | Out-Null; $r2 = Invoke-Agent
Add-Update 'junction insertado en una carpeta durante la interrupción: no se atraviesa; al quitarlo se recupera' $e 77 ($emptied -and $r1 -eq 2 -and $kept -and $r2 -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "carpeta-vaciada=$emptied agente1=$r1 intacto=$kept agente2=$r2"

# ---------- The agent only obeys its own transaction ----------
$s = New-Installed 'agente-identidad'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'; $state = Get-UpState $s; $id = Get-Journal Id; $agent = Get-Journal AgentPath
$r1 = Start-Harness 'up2-install.exe' "--arconte-recover=$id"
Copy-Item -LiteralPath $agent "$($s.Root)\copia-del-agente.exe"; $r2 = (Start-Process "$($s.Root)\copia-del-agente.exe" -ArgumentList "--arconte-recover=$id" -Wait -PassThru -WindowStyle Hidden).ExitCode
$r3 = (Start-Process $agent -ArgumentList '--arconte-recover=00000000-0000-0000-0000-000000000000' -Wait -PassThru -WindowStyle Hidden).ExitCode
$r4 = (Start-Process $agent -ArgumentList '--arconte-recover' -Wait -PassThru -WindowStyle Hidden).ExitCode
$untouched = (Get-UpState $s) -eq $state; $r5 = Invoke-Agent
Add-Update 'otro programa, otra ruta, otro identificador o indicador vacío: no hacen nada; el agente propio sí' $e 77 ($r1 -eq 3 -and $r2 -eq 3 -and $r3 -eq 3 -and $r4 -eq 3 -and $untouched -and $r5 -eq 0 -and (Get-UpState $s) -eq $s.Before) "$r1 $r2 $r3 $r4 sin-cambios=$untouched agente=$r5"
$s = New-Installed 'sin-agente-temprano'; $e = Invoke-Setup 'up2' $s '--arconte-fault=extract --arconte-fault-kind=kill'; Remove-Item -LiteralPath (Get-Journal AgentPath) -Force; $r = Invoke-Setup 'up2' $s
Add-Update 'agente perdido antes de tocar la versión anterior: un instalador posterior no queda bloqueado' $e 77 ($r -eq 0 -and (Test-Updated $s) -and -not (Test-Path "HKCU:\Software\$up-update")) "instalador=$r"
$s = New-Installed 'sin-agente-tarde'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'; $old = Get-Journal OldDirectory; Remove-Item -LiteralPath (Get-Journal AgentPath) -Force; $state = Get-UpState $s; $r = Invoke-Setup 'up2' $s
Add-Update 'agente perdido con la versión anterior apartada: el instalador se detiene sin tocar nada' $e 77 ($r -eq 2 -and (Get-UpState $s) -eq $state -and (Test-Path -LiteralPath "$old\old\$up.exe")) "instalador=$r"

# ---------- A later installation while something is still pending ----------
$s = New-Installed 'limpieza-pendiente'; $e = Invoke-Setup 'up2' $s '--arconte-fault=committed --arconte-fault-kind=kill'
$leftover = Get-ChildItem -LiteralPath (Get-Journal OldDirectory) -Recurse -File -Filter 'only-v1.dat' | Select-Object -First 1
$handle = [IO.File]::Open($leftover.FullName, 'Open', 'Read', 'None')
try { $r1 = Invoke-Setup 'up2' $s; $blocked = [bool](Get-Journal Id) -and (Get-Journal Phase) -eq 'committed' -and (Test-Path -LiteralPath $leftover.FullName) } finally { $handle.Dispose() }
$r2 = Invoke-Setup 'up2' $s
Add-Update 'limpieza pendiente por archivo en uso: otra instalación espera sin perder el diario; al liberarlo termina' $e 77 ($r1 -eq 2 -and $blocked -and $r2 -eq 0 -and (Test-Updated $s) -and (Test-Settled $s)) "bloqueada=$r1/$blocked después=$r2"
$s = New-Installed 'reintento-sin-destino'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed --arconte-fault-kind=kill'
$default = Join-Path $env:LOCALAPPDATA "Programs\$up"; $existed = Test-Path -LiteralPath $default
$r = Start-Harness 'up2-install.exe' "/S --currentuser /DESKTOP=`"$($s.Desktop)`" /MENU=`"$($s.Menu)`""
Add-Update 'reintento sin /D= tras una muerte, con instalación en ruta propia: se actualiza donde estaba' $e 77 ($r -eq 0 -and (Test-Updated $s) -and (Test-Settled $s) -and -not $existed -and -not (Test-Path -LiteralPath $default)) "instalador=$r"

# ---------- Blocked resources ----------
$s = New-Installed 'archivo-en-uso'; $handle = [IO.File]::Open("$($s.Dir)\shared.dll", 'Open', 'Read', 'None')
try { $e = Invoke-Setup 'up2' $s } finally { $handle.Dispose() }
Add-Update 'archivo de la versión instalada en uso: no se toca nada' $e 2 ((Get-UpState $s) -eq $s.Before -and (Test-Settled $s))
$s = New-Installed 'registro-sin-permiso'
$handle = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\$up", [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [Security.AccessControl.RegistryRights]'ReadKey, ChangePermissions')
$acl = $handle.GetAccessControl(); $acl.AddAccessRule([Security.AccessControl.RegistryAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User, [Security.AccessControl.RegistryRights]'SetValue, CreateSubKey, Delete', 'ContainerInherit', 'None', 'Deny'))
$handle.SetAccessControl($acl); $handle.Dispose(); $e = Invoke-Setup 'up2' $s
# The journal's copy of that key carries its access rules, so the journal cannot
# be deleted whole. What must hold is that it is no longer a transaction.
$armed = (Get-ItemProperty -LiteralPath "HKCU:\Software\$up-runonce" -ErrorAction SilentlyContinue)."$up update recovery"
Add-Update 'registro de la instalación sin permiso de escritura: vuelve la versión anterior idéntica y no queda transacción abierta' $e 2 ((Get-UpState $s) -eq $s.Before -and (Get-TransactionFolders $s).Count -eq 0 -and -not (Get-Journal Id) -and -not $armed) "diario: $(Get-RegState "Software\$up-update")"

# ---------- A different destination ----------
$s = New-Installed 'otro-destino-fallo'; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed' $s.Other
Add-Update 'otro destino, fallo al colocar: la anterior idéntica en su sitio y el destino nuevo no existe' $e 2 ((Get-UpState $s) -eq $s.Before -and -not (Test-Path -LiteralPath $s.Other) -and (Test-Settled $s))
$s = New-Installed 'otro-destino-muerte'; $e = Invoke-Setup 'up2' $s '--arconte-fault=place-file --arconte-fault-kind=kill --arconte-fault-hit=2' $s.Other; $r = Invoke-Agent
Add-Update 'otro destino, muerte al colocar: el agente restaura la anterior y retira el destino nuevo' $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and -not (Test-Path -LiteralPath $s.Other) -and (Test-Settled $s)) "agente=$r"
$s = New-Installed 'otro-destino-correcto'; $e = Invoke-Setup 'up2' $s '' $s.Other
Add-Update 'otro destino correcto: la nueva en el destino y en el anterior solo quedan los archivos ajenos' $e 0 ((Test-Updated $s $s.Other) -and (Test-Settled $s) -and (Get-Files $s.Dir) -eq 'mi-proyecto.txt,resources\mi-documento.txt') (Get-Files $s.Dir)

# ---------- Previous versions that recorded no file list ----------
foreach ($legacy in @(@('tipo 0.1.0', $false), @('tipo 0.1.1', $true))) {
    $s = New-Legacy "anterior-$($legacy[1])-fallo" -Marker:$legacy[1]; $e = Invoke-Setup 'up2' $s '--arconte-fault=placed'
    Add-Update "anterior $($legacy[0]), fallo al colocar: idéntica, con sus valores DWORD y su elevate.exe" $e 2 ((Get-UpState $s) -eq $s.Before -and (Test-Settled $s))
    $s = New-Legacy "anterior-$($legacy[1])-muerte" -Marker:$legacy[1]; $e = Invoke-Setup 'up2' $s '--arconte-fault=registry --arconte-fault-kind=kill'; $r = Invoke-Agent
    Add-Update "anterior $($legacy[0]), muerte al registrar: el agente la devuelve idéntica" $e 77 ($r -eq 0 -and (Get-UpState $s) -eq $s.Before -and (Test-Settled $s)) "agente=$r"
    $s = New-Legacy "anterior-$($legacy[1])-correcta" -Marker:$legacy[1]; $e = Invoke-Setup 'up2' $s
    Add-Update "anterior $($legacy[0]), actualización correcta: sin restos de la anterior" $e 0 ((Test-Updated $s) -and (Test-Settled $s) -and -not (Test-Path -LiteralPath "$($s.Dir)\resources\elevate.exe")) (Get-Files $s.Dir)
}

& (Join-Path $PSScriptRoot 'bar-cases.ps1')

[void][Runtime.InteropServices.Marshal]::ReleaseComObject($shellForUpdate)
Reset-Identity
if ((Test-Path -LiteralPath $agentDirectory) -and (Split-Path -Leaf $agentDirectory) -eq "nsis-update-$runId-updater" -and -not @(Get-ChildItem -LiteralPath $agentDirectory -Force).Count) { Remove-Item -LiteralPath $agentDirectory }
Add-Result 'update' 'las pruebas de actualización no dejan claves ni agentes' 0 0 (-not @($upKeys | Where-Object { Test-Path "HKCU:\$_" }).Count -and -not (Test-Path -LiteralPath $agentDirectory))
