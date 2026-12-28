# Compila ArconteMcp.exe (x64) con las herramientas de Visual C++ y deja en bin\ el ejecutable y su manifiesto.
$ErrorActionPreference = 'Stop'
# Desde PowerShell 7 se heredan sus módulos, y Windows PowerShell 5.1 pierde Get-FileHash.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$source = Join-Path $PSScriptRoot 'ArconteMcp.c'
$resource = Join-Path $PSScriptRoot 'ArconteMcp.rc'
$objects = Join-Path $PSScriptRoot 'build'
$output = Join-Path $PSScriptRoot 'bin'
$exe = Join-Path $output 'ArconteMcp.exe'
$package = Join-Path $PSScriptRoot '..\..\package.json'
$version = (Get-Content -LiteralPath $package -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'package.json must carry a plain x.y.z version.' }
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere -PathType Leaf)) { throw 'Install the Visual C++ x86/x64 build tools before building ArconteMcp.' }
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) { throw 'Visual C++ x86/x64 build tools were not found.' }
$vcvars = Join-Path $installation 'VC\Auxiliary\Build\vcvarsall.bat'
# cmd expands percent expressions even inside quotes. Reject such paths before invoking it.
foreach ($value in @($PSScriptRoot, $vcvars)) {
    if ($value -match '[%"\r\n]') { throw 'The native build paths contain characters unsupported by cmd.' }
}
$null = New-Item -ItemType Directory -Path $output, $objects -Force
foreach ($stale in @($exe, (Join-Path $output 'manifest.json'))) {
    if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Force }
}
$inputs = [ordered]@{}
foreach ($file in @('ArconteMcp.c', 'ArconteMcp.rc', 'build.ps1')) {
    $inputs[$file] = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $file) -Algorithm SHA256).Hash
}
Set-Content -LiteralPath (Join-Path $objects 'version.h') -Encoding ASCII -Value @(
    "#define ARCONTE_VERSION $($version.Replace('.', ',')),0",
    "#define ARCONTE_VERSION_TEXT `"$version`"")
$previousPath = $env:PATH
try {
    $env:PATH = $previousPath + ';' + (Split-Path -Parent $vswhere)
    # /SUBSYSTEM:WINDOWS: no console window flashes when a client starts it; its pipes work the same.
    # /DEPENDENTLOADFLAG:0x800: Windows libraries load from System32 only, never from the client's folder.
    $command = "`"$vcvars`" x64 >nul" +
        " && rc /nologo /i `"$objects`" /fo `"$objects\ArconteMcp.res`" `"$resource`"" +
        " && cl /nologo /c /O1 /W4 /WX /MT /GS /guard:cf /experimental:deterministic `"/pathmap:$PSScriptRoot=.`" `"/Fo$objects\ArconteMcp.obj`" `"$source`"" +
        " && link /nologo /SUBSYSTEM:WINDOWS /ENTRY:mainCRTStartup /Brepro /DYNAMICBASE /HIGHENTROPYVA /NXCOMPAT /GUARD:CF /CETCOMPAT" +
        " /DEPENDENTLOADFLAG:0x800 /MANIFEST:EMBED `"/OUT:$exe`" `"$objects\ArconteMcp.obj`" `"$objects\ArconteMcp.res`" ws2_32.lib kernel32.lib"
    & cmd.exe /d /c $command *> (Join-Path $objects 'build.log')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'ArconteMcp build failed; inspect packages\arconte-mcp\build\build.log.' }
    $dump = (& cmd.exe /d /c "`"$vcvars`" x64 >nul && dumpbin /nologo /headers /imports `"$exe`"" 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw 'ArconteMcp binary inspection failed.' }
    Set-Content -LiteralPath (Join-Path $objects 'dumpbin.txt') -Encoding UTF8 -Value $dump
    if ($dump -notmatch '8664 machine \(x64\)') { throw 'ArconteMcp has an unexpected architecture.' }
    # The relay only needs the kernel and local sockets. Anything able to start programs must not slip in.
    $libraries = @([regex]::Matches($dump, '(?m)^\s+(\S+\.dll)\s*$') | ForEach-Object { $_.Groups[1].Value.ToUpperInvariant() } | Sort-Object -Unique)
    if (($libraries -join ',') -ne 'KERNEL32.DLL,WS2_32.DLL') { throw "ArconteMcp imports unexpected libraries: $($libraries -join ', ')." }
    if ($dump -match '\b(CreateProcess|WinExec|ShellExecute|CreateRemoteThread|WriteProcessMemory)') { throw 'ArconteMcp imports a function that can start or modify programs.' }
} finally {
    $env:PATH = $previousPath
}
foreach ($file in @($inputs.Keys)) {
    if ((Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $file) -Algorithm SHA256).Hash -ne $inputs[$file]) { throw "$file changed during the build." }
}
[ordered]@{
    version = $version
    inputs = $inputs
    exeSha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
    exeBytes = (Get-Item -LiteralPath $exe).Length
    toolchain = 'MSVC x64 ' + (Get-Content -LiteralPath (Join-Path $installation 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt') -Raw).Trim()
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'manifest.json') -Encoding UTF8
Write-Output "ArconteMcp.exe $version ($((Get-Item -LiteralPath $exe).Length) bytes)"
