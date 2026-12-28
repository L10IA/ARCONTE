param(
 [Parameter(Mandatory)][string]$Installer,
 [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedInstallerSha256,
 [Parameter(Mandatory)][string]$EvidenceDirectory
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Disposable standard-user VM only'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Standard account required'}
$sessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId
if($sessionId -eq 0 -or -not (Get-Process explorer -ErrorAction SilentlyContinue|Where-Object SessionId -eq $sessionId)){throw 'Interactive session required'}
$key='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d'
$uninstallKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\6ab8e295-cdd8-5a3b-972c-f708a253222d'
if((Test-Path $key) -or (Test-Path $uninstallKey) -or (Test-Path ($key+'-update')) -or (Get-Process ARCONTE -ErrorAction SilentlyContinue)){throw 'Installation identity must be unused'}
$links=@((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ARCONTE.lnk'),(Join-Path ([Environment]::GetFolderPath('Programs')) 'ARCONTE.lnk'))
if(@($links|Where-Object {Test-Path -LiteralPath $_}).Count){throw 'Shortcut identity must be unused'}
$setup=(Resolve-Path -LiteralPath $Installer).Path
if((Get-FileHash -LiteralPath $setup).Hash -ne $ExpectedInstallerSha256){throw 'Wrong source installer'}
if(Test-Path -LiteralPath $EvidenceDirectory){throw 'Evidence already exists'}
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$root=(New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA ('Temp\arconte-incomplete-'+[guid]::NewGuid()))).FullName
$partial=[IO.Path]::GetFullPath((Join-Path $root 'ARCONTE-incomplete.exe'))
$destination=[IO.Path]::GetFullPath((Join-Path $root 'Installation'))
if(-not $partial.StartsWith($root+'\') -or -not $destination.StartsWith($root+'\')){throw 'Unknown lab target'}
$database=Join-Path $env:LOCALAPPDATA 'ARCONTE\state\arconte.sqlite'
$before=if(Test-Path -LiteralPath $database){(Get-FileHash -LiteralPath $database).Hash}else{'absent'}
$report=[ordered]@{status='running';stage='prepare';installerSha256=$ExpectedInstallerSha256;databaseBefore=$before;labRoot=$root;partialPath=$partial;error=$null}
function Save{$report|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
function TextHash([string]$Text){
 $sha=[Security.Cryptography.SHA256]::Create()
 try{[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','')}finally{$sha.Dispose()}
}
function FileDigest([string]$Path){
 $stream=[IO.File]::OpenRead(('\\?\'+[IO.Path]::GetFullPath($Path)))
 $sha=[Security.Cryptography.SHA256]::Create()
 try{[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','')}finally{$stream.Dispose();$sha.Dispose()}
}
function TreeProof([string]$RootPath){
 if(-not (Test-Path -LiteralPath $RootPath)){return 'absent'}
 $base=[IO.Path]::GetFullPath($RootPath)
 $stack=New-Object 'Collections.Generic.Stack[string]';$stack.Push($base)
 $entries=New-Object 'Collections.Generic.List[string]'
 while($stack.Count){
  $item=Get-Item -LiteralPath $stack.Pop() -Force
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link in test state'}
  $relative=$item.FullName.Substring($base.Length)
  if($item.PSIsContainer){
   $entries.Add('D|'+$relative)
   foreach($child in (Get-ChildItem -LiteralPath $item.FullName -Force)){$stack.Push($child.FullName)}
  }else{$entries.Add('F|'+$relative+'|'+$item.Length+'|'+$item.LastWriteTimeUtc.Ticks+'|'+(FileDigest $item.FullName))}
 }
 TextHash (($entries|Sort-Object) -join "`n")
}
function RegistryProof{
 $records=New-Object 'Collections.Generic.List[object]'
 foreach($branch in (Get-ChildItem 'HKCU:\Software'|Where-Object {$_.PSChildName -like '6ab8e295-cdd8-5a3b-972c-f708a253222d*'}|Sort-Object Name)){
  foreach($entry in (@($branch)+@(Get-ChildItem -LiteralPath $branch.PSPath -Recurse)|Sort-Object Name)){
   $values=@(foreach($name in ($entry.GetValueNames()|Sort-Object)){[ordered]@{name=$name;kind=$entry.GetValueKind($name).ToString();value=$entry.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}})
   $records.Add([ordered]@{path=$entry.Name;values=$values})
  }
 }
 TextHash (ConvertTo-Json -InputObject @($records.ToArray()) -Depth 12 -Compress)
}
$cache=Join-Path $env:LOCALAPPDATA 'arconte-updater'
$dataRoot=Split-Path -Parent $database
$report.cacheBefore=TreeProof $cache;$report.dataBefore=TreeProof $dataRoot;$report.registryBefore=RegistryProof
# Reuse only the UI helper definitions, never the wizard scenarios.
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'windows-wizard.ps1') -Raw
$start=$source.IndexOf('Add-Type -AssemblyName');$end=$source.IndexOf('$results = New-Object')
if($start -lt 0 -or $end -le $start){throw 'Wizard helper boundaries changed'}
$report.helperSha256=TextHash $source.Substring($start,$end-$start)
. ([scriptblock]::Create($source.Substring($start,$end-$start)))
$process=$null
try{
 Save
 Copy-Item -LiteralPath $setup -Destination $partial
 $sourceLength=(Get-Item -LiteralPath $setup).Length
 $stream=[IO.File]::Open($partial,'Open','Write','None')
 try{$stream.SetLength([long][math]::Floor($sourceLength/2))}finally{$stream.Dispose()}
 $report.partialLength=(Get-Item -LiteralPath $partial).Length
 $report.sourceLength=$sourceLength
 $report.partialSha256=(Get-FileHash -LiteralPath $partial).Hash
 if($report.partialLength -ge $sourceLength -or $report.partialSha256 -eq $ExpectedInstallerSha256){throw 'The test did not truncate its own copy'}
 $report.stage='waiting-for-integrity-rejection';Save
 $process=Start-Process -FilePath $partial -ArgumentList ('/D='+$destination) -PassThru
 $null=$process.Handle
 $report.processId=$process.Id;Save
 $window=Await {$process.Refresh();if($process.HasExited){throw 'Incomplete installer exited without the required visible rejection'};if($process.MainWindowHandle -ne [IntPtr]::Zero){$process.MainWindowHandle}} 'integrity rejection dialog' 60
 $element=[Windows.Automation.AutomationElement]::FromHandle($window)
 $labels=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)|ForEach-Object{$_.Current.Name})
 if(($labels -join "`n") -notmatch 'Installer integrity check has failed'){throw 'Expected integrity rejection was not displayed'}
 $report.labels=$labels
 $report.windowTitle=[WizardNative]::Text($window)
 Shot $window 'incomplete-installer'
 $accept=Control $window 'Aceptar'
 [WizardNative]::SetForegroundWindow($window)|Out-Null
 [WizardNative]::PressButton($accept)
 if(-not $process.WaitForExit(30000)){throw 'Incomplete installer still running'}
 $process.Refresh();$report.exitCode=$process.ExitCode
 if($process.ExitCode -eq 0){throw 'Incomplete installer reported success'}
 if((Test-Path $destination) -or (Test-Path $key) -or (Test-Path $uninstallKey) -or (Test-Path ($key+'-update'))){throw 'Incomplete installer created an installation or transaction'}
 $after=if(Test-Path -LiteralPath $database){(Get-FileHash -LiteralPath $database).Hash}else{'absent'}
 if($after -ne $before -or (Get-FileHash -LiteralPath $setup).Hash -ne $ExpectedInstallerSha256){throw 'Original database or installer changed'}
 if(@($links|Where-Object {Test-Path -LiteralPath $_}).Count){throw 'Incomplete installer created a shortcut'}
 $report.cacheAfter=TreeProof $cache;$report.dataAfter=TreeProof $dataRoot;$report.registryAfter=RegistryProof
 if($report.cacheAfter -ne $report.cacheBefore -or $report.dataAfter -ne $report.dataBefore -or $report.registryAfter -ne $report.registryBefore){throw 'Cache, data or related registry changed'}
 $report.shortcutsAbsent=$true;$report.cachePreserved=$true;$report.dataPreserved=$true;$report.relatedRegistryPreserved=$true
 $report.databasePreserved=$true;$report.registrationAbsent=$true;$report.destinationAbsent=$true;$report.rejected=$true
 $report.status='passed';$report.stage='completed';Save
}catch{$report.status='failed';$report.error=$_.Exception.Message;Save;throw}
finally{
 if($process){
  $process.Refresh()
  if(-not $process.HasExited){
   try{$process.Kill();$report.stoppedOwnProcess=$true;$null=$process.WaitForExit(15000)}catch{$report.processCleanupError=$_.Exception.Message}
   $process.Refresh();$report.leftRunning=-not $process.HasExited;Save
  }
 }
}
