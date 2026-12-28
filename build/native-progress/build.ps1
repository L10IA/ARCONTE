param([string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'generated\native-progress'))
$ErrorActionPreference = 'Stop'
# Desde PowerShell 7 se heredan sus módulos, y Windows PowerShell 5.1 pierde Get-FileHash.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$srcDir = $PSScriptRoot
$source = Join-Path $srcDir 'ArconteProgress.c'
$resource = Join-Path $srcDir 'ArconteProgress.rc'
$package = Join-Path (Split-Path -Parent (Split-Path -Parent $srcDir)) 'package.json'
$scriptHash = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash
$resourceHash = (Get-FileHash -LiteralPath $resource -Algorithm SHA256).Hash
$sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
function Read-ProductVersion {
    $text = (Get-Content -LiteralPath $package -Raw -Encoding UTF8 | ConvertFrom-Json).version
    if ($text -isnot [string] -or $text -notmatch '\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z') {
        throw 'Expected a plain x.y.z version in package.json.'
    }
    foreach ($part in $text.Split('.')) {
        if ([int]$part -gt 65535) { throw 'Windows version components cannot exceed 65535.' }
    }
    return $text
}
$version = Read-ProductVersion
$destination = [IO.Path]::GetFullPath($OutputDirectory)
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere -PathType Leaf)) { throw 'Install the Visual C++ x86/x64 build tools before packaging Windows.' }
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) { throw 'Visual C++ x86/x64 build tools were not found.' }
$vcvars = Join-Path $installation 'VC\Auxiliary\Build\vcvarsall.bat'
# cmd expands percent expressions even inside quotes. Reject such paths before invoking it.
foreach ($value in @($source, $srcDir, $destination, $vcvars)) {
    if ($value -match '[%"\r\n]') { throw 'The native build paths contain characters unsupported by cmd.' }
}
$output = Join-Path $destination 'x86-unicode'
$objects = Join-Path $destination 'obj'
$null = New-Item -ItemType Directory -Path $output, $objects -Force
Set-Content -LiteralPath (Join-Path $objects 'ArconteProgressVersion.h') -Encoding ASCII -Value @(
    "#define ARCONTE_VERSION $($version.Replace('.', ',')),0",
    "#define ARCONTE_VERSION_TEXT `"$version`"")
$dll = Join-Path $output 'ArconteProgress.dll'
if (Test-Path -LiteralPath $dll) { Remove-Item -LiteralPath $dll -Force }
$previousPath = $env:PATH
try {
    $env:PATH = $previousPath + ';' + (Split-Path -Parent $vswhere)
    $command = "`"$vcvars`" x86 >nul" +
        " && cl /nologo /c /O1 /W4 /WX /MT /GS /guard:cf /experimental:deterministic `"/pathmap:$srcDir=.`" /Fo`"$objects\ArconteProgress.obj`" `"$source`"" +
        " && rc /nologo /i `"$objects`" /fo `"$objects\ArconteProgress.res`" `"$resource`"" +
        " && link /nologo /DLL /Brepro /DYNAMICBASE /NXCOMPAT /SAFESEH /GUARD:CF /OUT:`"$dll`" /IMPLIB:`"$objects\ArconteProgress.lib`" `"$objects\ArconteProgress.obj`" `"$objects\ArconteProgress.res`" user32.lib gdi32.lib kernel32.lib uxtheme.lib"
    & cmd.exe /d /c $command *> (Join-Path $destination 'build.log')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $dll -PathType Leaf)) { throw 'Native progress build failed; inspect build.log.' }
    $dump = & cmd.exe /d /c "`"$vcvars`" x86 >nul && dumpbin /nologo /exports /imports /headers `"$dll`"" 2>&1
    if ($LASTEXITCODE -ne 0) { throw 'Native progress binary inspection failed.' }
    $dump | Set-Content -LiteralPath (Join-Path $destination 'dumpbin.txt') -Encoding UTF8
    if (($dump -join "`n") -notmatch '14C machine \(x86\)' -or
        ($dump -join "`n") -notmatch '(?m)^\s+\d+\s+[0-9A-F]+\s+[0-9A-F]{8}\s+Attach\s*$' -or
        ($dump -join "`n") -notmatch '(?m)^\s+\d+\s+[0-9A-F]+\s+[0-9A-F]{8}\s+CheckApplications\s*$' -or
        ($dump -join "`n") -notmatch '(?m)^\s+\d+\s+[0-9A-F]+\s+[0-9A-F]{8}\s+AttachPalette\s*$') { throw 'Native progress binary has an unexpected architecture or export.' }
    $dllHash = (Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($dll)
    $productParts = @($info.ProductMajorPart, $info.ProductMinorPart, $info.ProductBuildPart, $info.ProductPrivatePart)
    $fileParts = @($info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart)
    if ($info.ProductName -cne 'ARCONTE' -or $info.OriginalFilename -cne 'ArconteProgress.dll' -or
        $info.ProductVersion -cne $version -or $info.FileVersion -cne $version -or
        ($productParts -join '.') -cne "$version.0" -or ($fileParts -join '.') -cne "$version.0") {
        throw 'Native progress VERSIONINFO does not match package.json.'
    }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $sourceHash -or
        (Get-FileHash -LiteralPath $resource -Algorithm SHA256).Hash -ne $resourceHash -or
        (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash -ne $scriptHash -or
        (Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash -ne $dllHash -or (Read-ProductVersion) -cne $version) {
        throw 'Native progress inputs or binary changed during compilation.'
    }
    $vcVersion = (Get-Content -LiteralPath (Join-Path $installation 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt') -Raw).Trim()
    [ordered]@{
        source = 'build/native-progress/ArconteProgress.c'
        sourceSha256 = $sourceHash
        resource = 'build/native-progress/ArconteProgress.rc'
        resourceSha256 = $resourceHash
        productName = $info.ProductName
        version = $info.ProductVersion
        buildScriptSha256 = $scriptHash
        toolchain = 'MSVC x86 ' + $vcVersion
        dll = 'x86-unicode/ArconteProgress.dll'
        dllSha256 = $dllHash
        dllBytes = (Get-Item -LiteralPath $dll).Length
        status = 'built-not-qualified'
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $destination 'manifest.json') -Encoding UTF8
} finally {
    $env:PATH = $previousPath
}
