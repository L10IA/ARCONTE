param(
 [Parameter(Mandatory=$true)][string]$EvidenceDirectory,
 [string]$SourceDirectory
)
$ErrorActionPreference='Stop'
if(!$SourceDirectory){$SourceDirectory=Join-Path $PSScriptRoot '../../../build/native-progress'}
if(Test-Path -LiteralPath $EvidenceDirectory){throw 'Use a new evidence directory; earlier attempts are retained.'}
$root=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$source=(Resolve-Path -LiteralPath (Join-Path $SourceDirectory 'ArconteProgress.c')).Path
$sourceHash=(Get-FileHash -LiteralPath $source).Hash
$vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$installation=& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if($LASTEXITCODE -ne 0 -or !$installation){throw 'Install the Visual C++ x86/x64 build tools to run these tests.'}
$vcvars=Join-Path $installation 'VC\Auxiliary\Build\vcvarsall.bat'
foreach($value in @($root,$vcvars)){if($value -match '[%"\r\n]'){throw 'Unsupported cmd path'}}
$previousPath=$env:PATH
$proof=[ordered]@{scope='Synthetic Win32 control tests; no product installation, native DPI, NSIS lifetime or accessibility acceptance';sourceSha256=$sourceHash;runs=@()}
try{
 $env:PATH=$previousPath+';'+(Split-Path -Parent $vswhere)
 foreach($name in @('gdi-fallback-test','thread-test','palette-test','initial-native-test','process-test')){
  $dir=(New-Item -ItemType Directory -Path (Join-Path $root $name)).FullName
  Copy-Item -LiteralPath $source -Destination "$dir\under-test.c"
  Copy-Item -LiteralPath "$PSScriptRoot\$name.c" -Destination $dir
  if((Get-FileHash -LiteralPath "$dir\under-test.c").Hash -ne $sourceHash){throw 'Source changed before test compilation'}
  & cmd.exe /d /c "`"$vcvars`" x86 >nul && cl /nologo /O1 /W4 /WX /MT /GS /Fo`"$dir\test.obj`" /Fe`"$dir\test.exe`" `"$dir\$name.c`" /link /Brepro /DYNAMICBASE /NXCOMPAT /SAFESEH user32.lib gdi32.lib kernel32.lib comctl32.lib uxtheme.lib" *> "$dir\compile.log"
  if($LASTEXITCODE -ne 0){throw "Compilation failed: $name"}
  & "$dir\test.exe" > "$dir\results.json"
  $code=$LASTEXITCODE
  $proof.runs+=[ordered]@{test=$name;exitCode=$code;testSha256=(Get-FileHash -LiteralPath "$dir\$name.c").Hash;programSha256=(Get-FileHash -LiteralPath "$dir\test.exe").Hash;result=(Get-Content -LiteralPath "$dir\results.json" -Raw|ConvertFrom-Json)}
  if($code -ne 0){throw "Test failed: $name"}
 }
 if((Get-FileHash -LiteralPath $source).Hash -ne $sourceHash){throw 'Source changed during tests'}
 $proof.sourcesUnchanged=$true
}finally{
 $env:PATH=$previousPath
 $proof|ConvertTo-Json -Depth 8|Set-Content -LiteralPath "$root\proof.json" -Encoding UTF8
}
$proof|ConvertTo-Json -Depth 8
