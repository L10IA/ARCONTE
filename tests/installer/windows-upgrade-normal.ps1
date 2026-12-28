param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile='before-with-foreign.json'
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Disposable standard-account lab only'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account'}
$setup=(Resolve-Path -LiteralPath $Installer).Path
if([IO.Path]::GetFileName($setup) -like '*FAULTS*'){throw 'Use the ordinary installer'}
$lab=Get-Content -LiteralPath $LabState -Raw|ConvertFrom-Json
$root=[IO.Path]::GetFullPath($lab.root)
$destination=[IO.Path]::GetFullPath($lab.destination)
if((Split-Path -Parent $root) -ne (Join-Path $env:LOCALAPPDATA 'Temp') -or
    (Split-Path -Leaf $root) -notmatch '^arconte-update-[0-9a-f-]{36}$' -or
    -not $destination.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unknown lab root'}
foreach($path in @($root,$destination)){
    if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked lab path'}
}
$evidence=(New-Item -ItemType Directory -Force -Path $EvidenceDirectory).FullName
$journal='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update'
$results=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=(Get-FileHash $setup).Hash;scenarios=$results;error=$null}
function Save([string]$stage){$report.stage=$stage;$report|ConvertTo-Json -Depth 12|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
function Run([string]$File,[string]$Arguments){
    $p=Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    $null=$p.Handle
    if(-not $p.WaitForExit(300000)){throw 'Process left running for inspection'}
    $p.Refresh();$p.ExitCode
}
function Restored([string]$Case){
    if(Test-Path -LiteralPath $journal){throw 'Pending transaction after recovery'}
    & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'windows-upgrade-state.ps1') -Mode Restored -LabState $LabState -EvidenceDirectory $SnapshotDirectory -SnapshotFile $SnapshotFile
    if($LASTEXITCODE -ne 0){throw 'Restored state differs'}
    foreach($suffix in @('results.json','persisted-task.png')){
        Copy-Item -LiteralPath (Join-Path $SnapshotDirectory ('restored-'+$suffix)) -Destination (Join-Path $evidence ($Case+'-'+$suffix))
    }
}
try{
    if((Test-Path $journal) -or (Get-Process ARCONTE -ErrorAction SilentlyContinue)){throw 'Close the application and settle the pending update first'}
    Save 'locked-file'
    $locked=[IO.File]::Open((Join-Path $destination 'vulkan-1.dll'),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try{$exitCode=Run $setup ("/S --currentuser /D=$destination")}finally{$locked.Dispose()}
    if($exitCode -ne 2){throw "Locked update exit $exitCode, expected 2"}
    Restored 'locked-file'
    $results.Add([ordered]@{name='locked-file';exitCode=$exitCode;restored=$true;taskPersisted=$true;databasePreserved=$true})
    Save 'external-termination'
    $interruption=Join-Path $evidence 'external-termination.json'
    & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'windows-interrupt-update.ps1') -Installer $setup -LabState $LabState -EvidenceFile $interruption -Phase withdrawing
    if($LASTEXITCODE -ne 0){throw 'External interruption did not succeed'}
    $stopped=Get-Content -LiteralPath $interruption -Raw|ConvertFrom-Json
    if($stopped.status -ne 'interrupted' -or -not $stopped.processTerminated){throw 'Missing external termination evidence'}
    $j=Get-ItemProperty -LiteralPath $journal|Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
    if($j.Phase -notin @('withdrawing','placing','registering')){throw 'Process was not stopped before commit'}
    if($j.Id -notmatch '^[0-9a-f-]{36}$' -or $j.Target -ne $destination){throw 'Unexpected transaction'}
    $agent=Join-Path $env:LOCALAPPDATA ('arconte-updater\arconte-recover-'+$j.Id+'.exe')
    if($j.AgentPath -ne $agent -or $j.AgentSha256 -ne $report.installerSha256 -or (Get-FileHash $agent).Hash -ne $report.installerSha256){throw 'Wrong recovery agent'}
    foreach($path in @($agent,(Split-Path -Parent $agent))){
        if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked recovery agent'}
    }
    $recoveryExit=Run $agent ('/S --arconte-recover='+$j.Id)
    if($recoveryExit -ne 0){throw "Recovery exit $recoveryExit"}
    Restored 'external-termination'
    $results.Add([ordered]@{name='external-termination';phase=$j.Phase;recoveryExit=$recoveryExit;restored=$true;taskPersisted=$true;databasePreserved=$true})
    $report.status='passed'
    Save 'complete'
}catch{$report.status='failed';$report.error=$_.Exception.Message;Save $report.stage;throw}
