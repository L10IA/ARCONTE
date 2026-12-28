param([switch]$Test)
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere)) { throw 'No se encontró vswhere.exe. Instala Visual Studio Build Tools con Desarrollo para escritorio con C++.' }
$vsRoot = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vsRoot) { throw 'Instala Visual Studio Build Tools con Desarrollo para escritorio con C++.' }
$devCmd = Join-Path $vsRoot 'VC\Auxiliary\Build\vcvars64.bat'
$devEnvironment = & $env:ComSpec /d /c "`"$devCmd`" >nul && set"
foreach ($entry in $devEnvironment) { if ($entry -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process') } }
$env:VSLANG = '1033'
$cmake = Join-Path $vsRoot 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
$ninja = Join-Path $vsRoot 'Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'
# Escribe en build/src la copia bilingüe del código antes de compilarlo.
& node (Join-Path $PSScriptRoot '..\..\build\i18n\bar.mjs')
if ($LASTEXITCODE) { throw 'No se pudieron preparar los textos en inglés de la Barra.' }
& $cmake -S $PSScriptRoot -B (Join-Path $PSScriptRoot 'build') -G Ninja "-DCMAKE_MAKE_PROGRAM=$ninja" -DCMAKE_BUILD_TYPE=Release "-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT="
if ($LASTEXITCODE) { throw 'No se pudo configurar el proyecto.' }
& $cmake --build (Join-Path $PSScriptRoot 'build') --parallel 2
if ($LASTEXITCODE) { throw 'Error de compilación.' }
if ($Test) {
    $buildDir = Join-Path $PSScriptRoot 'build'
    $ctest = Join-Path (Split-Path $cmake) 'ctest.exe'
    & $ctest --test-dir $buildDir --output-on-failure -R '^(core-self-test|codex-child-isolation)$'
    if ($LASTEXITCODE) { throw 'Falló la verificación nativa de ArconteBar.' }
}
