param(
    [Parameter(Mandatory)][string]$FaultInstaller,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile='before-with-foreign.json',
    [switch]$DifferentDestination,
    [string[]]$Cases=@('early','withdraw-partial','place-partial','registry','undo-fails','undo-partial','cleanup-interrupted')
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable standard-account lab'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account'}
$setup=(Resolve-Path -LiteralPath $FaultInstaller).Path
if([IO.Path]::GetFileName($setup) -notlike '*FAULTS*.exe'){throw 'Use the explicitly named QA fixture'}
$lab=Get-Content -LiteralPath $LabState -Raw | ConvertFrom-Json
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
$definitions=@{
    'early'=@{point='begin';hit=1;kind='kill';exit=77}
    'withdraw-partial'=@{point='withdraw-file';hit=5;kind='kill';exit=77}
    'place-partial'=@{point='place-file';hit=5;kind='kill';exit=77}
    'registry'=@{point='registry';hit=1;kind='kill';exit=77}
    'undo-fails'=@{point='placed';hit=1;kind='fail';exit=2;second='restore-file';secondHit=5;secondKind='undo'}
    'undo-partial'=@{point='placed';hit=1;kind='fail';exit=77;second='restore-file';secondHit=5;secondKind='kill'}
    'cleanup-interrupted'=@{point='placed';hit=1;kind='fail';exit=77;second='discard-new-done';secondHit=1;secondKind='kill'}
}
foreach($name in $Cases){if(-not $definitions.ContainsKey($name)){throw "Unknown case: $name"}}
function Run([string]$File,[string]$Arguments){
    $process=Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    $null=$process.Handle
    if(-not $process.WaitForExit(300000)){throw 'Process did not finish; left running for inspection'}
    $process.Refresh()
    $process.ExitCode
}
$results=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=(Get-FileHash -LiteralPath $setup).Hash;scenarios=$results;error=$null}
function Save([string]$stage){$report.stage=$stage;$report|ConvertTo-Json -Depth 12|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
try{
    foreach($name in $Cases){
        if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close the lab application first'}
        if(Test-Path -LiteralPath $journal){throw 'Resolve the prior transaction first'}
        $case=$definitions[$name]
        $target=$destination
        if($DifferentDestination){
            $target=Join-Path $root ('Destino interrumpido '+$name)
            if(Test-Path -LiteralPath $target){throw 'Use a new test destination'}
        }
        $token=[guid]::NewGuid().ToString()
        $traceKey='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-qa-faults\'+$token
        $arguments="/S --currentuser --arconte-fault-token=$token --arconte-fault=$($case.point) --arconte-fault-kind=$($case.kind) --arconte-fault-hit=$($case.hit)"
        if($case.second){$arguments+=" --arconte-fault2=$($case.second) --arconte-fault2-kind=$($case.secondKind) --arconte-fault2-hit=$($case.secondHit)"}
        Save ($name+'/interrupting')
        $exitCode=Run $setup ($arguments+" /D=$target")
        if($exitCode -ne $case.exit){throw "Case $name exit $exitCode, expected $($case.exit)"}
        $trace=Get-ItemProperty -LiteralPath $traceKey | Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
        if($trace.'arconte-fault' -ne ($case.point+'|'+$case.kind+'|'+$case.hit)){throw 'First failure point was not reached'}
        if($case.second -and $trace.'arconte-fault2' -ne ($case.second+'|'+$case.secondKind+'|'+$case.secondHit)){throw 'Second failure point was not reached'}
        $trace|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $evidence ($name+'-fault.json')) -Encoding UTF8
        $pending=Get-ItemProperty -LiteralPath $journal | Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
        $pending|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $evidence ($name+'-journal.json')) -Encoding UTF8
        if($pending.Id -notmatch '^[0-9a-f-]{36}$'){throw 'Missing valid transaction identifier'}
        $agent=[IO.Path]::GetFullPath($pending.AgentPath)
        $expected=Join-Path $env:LOCALAPPDATA ('arconte-updater\arconte-recover-'+$pending.Id+'.exe')
        if($agent -ne $expected){throw 'Recovery agent outside expected private cache'}
        foreach($path in @($agent,(Split-Path -Parent $agent))){
            if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked agent'}
        }
        if((Get-FileHash -LiteralPath $agent).Hash -ne $report.installerSha256 -or $pending.AgentSha256 -ne $report.installerSha256){throw 'Recovery agent differs from the tested fixture'}
        Save ($name+'/recovering')
        $recoveryExit=Run $agent ("/S --arconte-recover="+$pending.Id)
        if($recoveryExit -ne 0){throw "Recovery returned $recoveryExit"}
        if(Test-Path -LiteralPath $journal){throw 'Recovery left a transaction pending'}
        Save ($name+'/verifying-restored')
        & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'windows-upgrade-state.ps1') -Mode Restored -LabState $LabState -EvidenceDirectory $SnapshotDirectory -SnapshotFile $SnapshotFile
        if($LASTEXITCODE -ne 0){throw 'Recovered state differs from the baseline'}
        $observed=Get-Content -LiteralPath (Join-Path $SnapshotDirectory 'restored-results.json') -Raw|ConvertFrom-Json
        if($observed.status -ne 'passed'){throw 'Missing successful application evidence'}
        if($DifferentDestination -and (Test-Path -LiteralPath $target)){throw 'Interrupted relocation left the new installation directory'}
        foreach($suffix in @('results.json','persisted-task.png')){
            Copy-Item -LiteralPath (Join-Path $SnapshotDirectory ('restored-'+$suffix)) -Destination (Join-Path $evidence ($name+'-'+$suffix))
        }
        $results.Add([ordered]@{name=$name;exitCode=$exitCode;phase=$pending.Phase;recoveryExit=$recoveryExit;target=$target;differentDestination=[bool]$DifferentDestination;restored=$true;taskPersisted=$true;databasePreserved=$true})
        Save ($name+'/passed')
    }
    $report.status='passed'
}catch{$report.status='failed';$report.error=$_.Exception.Message;throw}
finally{$report|ConvertTo-Json -Depth 12|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
