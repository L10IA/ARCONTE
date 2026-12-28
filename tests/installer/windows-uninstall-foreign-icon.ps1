param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$ExpectedInstallerSha256,
    [Parameter(Mandatory)][string]$EvidenceDirectory
)
$ErrorActionPreference = 'Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if ($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo') {
    throw 'This regression runs only as qa-demo inside the disposable LAB-EJEMPLO VM.'
}
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use the standard test account.' }
$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
if ($sessionId -eq 0 -or -not (Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $sessionId)) {
    throw 'Sign in interactively as the standard test account before running this regression.'
}
$guid = '6ab8e295-cdd8-5a3b-972c-f708a253222d'
$key = "HKCU:\Software\$guid"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
if ((Test-Path $key) -or (Test-Path ($key + '-update')) -or (Get-Process ARCONTE -ErrorAction SilentlyContinue)) {
    throw 'Installation identity must be unused.'
}
$setup = (Resolve-Path -LiteralPath $Installer).Path
$installerHash = (Get-FileHash -LiteralPath $setup).Hash
if ($installerHash -ne $ExpectedInstallerSha256) { throw 'Unexpected installer artifact.' }
if (Test-Path -LiteralPath $EvidenceDirectory) { throw 'Use a new evidence directory.' }
$evidence = (New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$root = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('arconte-foreign-icon-' + [guid]::NewGuid()))).FullName
$destination = Join-Path $root 'Installation ARCONTE'
$report = [ordered]@{
    status = 'running'; installerSha256 = $installerHash; standardUser = $true
    destination = $destination; installedVersion = $null; uninstallExitCode = $null
    foreignFileSha256 = $null; foreignFilePreserved = $false; registrationRemoved = $false; error = $null
}
function Run-Program([string]$File, [string]$Arguments) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru -WindowStyle Hidden
    $null = $process.Handle
    if (-not $process.WaitForExit(300000)) { throw 'Test process remains active; inspect before cleanup or retry.' }
    $process.Refresh()
    return $process.ExitCode
}
try {
    $installExit = Run-Program $setup ('/S --currentuser /D=' + $destination)
    if ($installExit -ne 0) { throw ('Install failed: ' + $installExit) }
    if ((Get-ItemPropertyValue $key InstallLocation) -ne $destination) { throw 'Unexpected installed location.' }
    $report.installedVersion = Get-ItemPropertyValue $uninstallKey DisplayVersion
    $foreign = Join-Path $destination 'uninstallerIcon.ico'
    if (Test-Path -LiteralPath $foreign) { throw 'This candidate still installs a loose icon; test precondition is not met.' }
    [IO.File]::WriteAllText($foreign, 'Synthetic user content; this file was not installed by ARCONTE.')
    $report.foreignFileSha256 = (Get-FileHash -LiteralPath $foreign).Hash
    $copy = Join-Path $root 'uninstaller-under-test.exe'
    Copy-Item -LiteralPath (Join-Path $destination 'Uninstall ARCONTE.exe') -Destination $copy
    $report.uninstallExitCode = Run-Program $copy ('/S _?=' + $destination)
    $report.registrationRemoved = -not (Test-Path $key) -and -not (Test-Path $uninstallKey)
    $report.foreignFilePreserved = (Test-Path -LiteralPath $foreign) -and
        ((Get-FileHash -LiteralPath $foreign).Hash -eq $report.foreignFileSha256)
    if ($report.uninstallExitCode -ne 0) { throw 'Uninstaller did not complete.' }
    if (-not $report.registrationRemoved) { throw 'Application registration remains.' }
    if (-not $report.foreignFilePreserved) { throw 'Uninstaller removed or changed the unowned uninstallerIcon.ico.' }
    $remaining = @(Get-ChildItem -LiteralPath $destination -File -Recurse)
    if ($remaining.Count -ne 1 -or $remaining[0].FullName -ne $foreign) { throw 'Unexpected installation remainder.' }
    $report.status = 'passed'
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
    throw
} finally {
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8
}
