param(
    [Parameter(Mandatory)][string]$FaultInstaller,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile = 'before-with-foreign.json',
    [switch]$DifferentDestination,
    [string[]]$Cases = @('begin','extract-corrupt','snapshot','withdraw-partial','withdrawn','place-partial','placed','registry','shortcuts','before-commit')
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
$setup=(Resolve-Path -LiteralPath $FaultInstaller).Path
if([IO.Path]::GetFileName($setup) -notlike '*FAULTS*.exe'){throw 'Use the explicitly named QA fixture'}
$lab=Get-Content -LiteralPath $LabState -Raw | ConvertFrom-Json
$root=[IO.Path]::GetFullPath($lab.root)
$temporary=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Temp'))
if((Split-Path -Parent $root) -ne $temporary -or (Split-Path -Leaf $root) -notmatch '^arconte-update-[0-9a-f-]{36}$'){
    throw 'Unknown lab root'
}
$destination=[IO.Path]::GetFullPath($lab.destination)
if(-not $destination.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Destination outside lab root'}
$evidence=(New-Item -ItemType Directory -Force -Path $EvidenceDirectory).FullName
$snapshot=(Resolve-Path -LiteralPath $SnapshotDirectory).Path
if(-not(Test-Path -LiteralPath (Join-Path $snapshot $SnapshotFile))){throw 'Capture the previous version first'}
$definitions=@{
    'begin'=@{point='begin';kind='fail';hit=1}
    'extract-corrupt'=@{point='extract';kind='corrupt';hit=1}
    'snapshot'=@{point='snapshot';kind='fail';hit=1}
    'withdraw-partial'=@{point='withdraw-file';kind='fail';hit=5}
    'withdrawn'=@{point='withdrawn';kind='fail';hit=1}
    'place-partial'=@{point='place-file';kind='fail';hit=5}
    'placed'=@{point='placed';kind='fail';hit=1}
    'registry'=@{point='registry';kind='fail';hit=1}
    'shortcuts'=@{point='shortcuts';kind='fail';hit=1}
    'before-commit'=@{point='before-commit';kind='fail';hit=1}
}
foreach($name in $Cases){if(-not $definitions.ContainsKey($name)){throw "Unknown case: $name"}}
$results=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=(Get-FileHash -LiteralPath $setup).Hash;scenarios=$results;error=$null}
function SaveReport([string]$stage){$report.stage=$stage;$report|ConvertTo-Json -Depth 10|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
try{
    foreach($name in $Cases){
        if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close the lab application first'}
        if(Test-Path -LiteralPath 'HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update'){throw 'Resolve the previous transaction before running the next case'}
        $case=$definitions[$name]
        $target=$destination
        if($DifferentDestination){
            $target=Join-Path $root ('Nuevo destino '+$name)
            if(Test-Path -LiteralPath $target){throw 'Use a new test destination'}
        }
        $token=[guid]::NewGuid().ToString()
        $traceKey='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-qa-faults\'+$token
        SaveReport ($name+'/updating')
        $arguments="/S --currentuser --arconte-fault-token=$token --arconte-fault=$($case.point) --arconte-fault-kind=$($case.kind) --arconte-fault-hit=$($case.hit) /D=$target"
        $process=Start-Process -FilePath $setup -ArgumentList $arguments -WindowStyle Hidden -PassThru
        $null=$process.Handle
        if(-not $process.WaitForExit(300000)){throw "Installer did not finish case $name; left running for inspection"}
        $process.Refresh()
        if($process.ExitCode -ne 2){throw "Case $name returned $($process.ExitCode), expected rollback failure code 2"}
        $trace=(Get-ItemProperty -LiteralPath $traceKey).'arconte-fault'
        if($trace -ne ($case.point+'|'+$case.kind+'|'+$case.hit)){throw "Case $name did not reach the requested failure point"}
        @{token=$token;observed=$trace}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $evidence ($name+'-fault.json')) -Encoding UTF8
        SaveReport ($name+'/verifying-restored')
        # A fresh PowerShell process keeps each real application/desktop check
        # isolated. A previous successful report cannot satisfy this assertion.
        & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'windows-upgrade-state.ps1') -Mode Restored -LabState $LabState -EvidenceDirectory $snapshot -SnapshotFile $SnapshotFile
        if($LASTEXITCODE -ne 0){throw "Case $name did not restore the original installation"}
        $observed=Get-Content -LiteralPath (Join-Path $snapshot 'restored-results.json') -Raw | ConvertFrom-Json
        if($observed.status -ne 'passed'){throw "Case $name has no passing recovery evidence"}
        if($DifferentDestination -and (Test-Path -LiteralPath $target)){throw 'Failed relocation left the new installation directory'}
        Copy-Item -LiteralPath (Join-Path $snapshot 'restored-results.json') -Destination (Join-Path $evidence ($name+'-restored.json'))
        Copy-Item -LiteralPath (Join-Path $snapshot 'restored-persisted-task.png') -Destination (Join-Path $evidence ($name+'-persisted-task.png'))
        $results.Add([ordered]@{name=$name;point=$case.point;kind=$case.kind;hit=$case.hit;exitCode=$process.ExitCode;target=$target;differentDestination=[bool]$DifferentDestination;restored=$true;taskPersisted=$true;databasePreserved=$true})
        SaveReport ($name+'/passed')
    }
    $report.status='passed'
}catch{$report.status='failed';$report.error=$_.Exception.Message;throw}
finally{$report|ConvertTo-Json -Depth 10|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
