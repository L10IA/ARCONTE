# Real-binary tests for extraction interrupted before the payload is complete.
# Run only in the disposable standard-account Windows laboratory. UTF-8 BOM
# is required when sending this file to Windows PowerShell 5.1.
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedInstallerSha256,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile='before-with-foreign.json',
    [string[]]$Cases=@('external'),
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$CompletePayloadSha256,
    [ValidateRange(30,3600)][int]$TimeoutSeconds=300
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
function Assert([bool]$Condition,[string]$Message){if(-not $Condition){throw $Message}}
function Assert-Unlinked([string]$Path){
    $item=Get-Item -LiteralPath $Path -Force
    Assert (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) ('Linked path: '+$Path)
}
function Run([string]$File,[string]$Arguments){
    $process=Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    $null=$process.Handle
    if(-not $process.WaitForExit($TimeoutSeconds*1000)){throw 'Process did not finish; left running for inspection.'}
    $process.Refresh()
    $process.ExitCode
}
function Read-Journal{
    Get-ItemProperty -LiteralPath $journal | Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
}
function Recovered-Paths([string]$Id){
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($recoveredSubkey)
    if($null -eq $key){return}
    try{
        foreach($name in $key.GetValueNames()){
            if($name -and $key.GetValue($name) -eq $Id){$name}
        }
    }finally{$key.Dispose()}
}
$lab=Get-Content -LiteralPath $LabState -Raw|ConvertFrom-Json
$root=[IO.Path]::GetFullPath([string]$lab.root)
$destination=[IO.Path]::GetFullPath([string]$lab.destination)
Assert ((Split-Path -Parent $root) -eq (Join-Path $env:LOCALAPPDATA 'Temp') -and (Split-Path -Leaf $root) -match '^arconte-update-[0-9a-f-]{36}$') 'Unknown laboratory root.'
Assert ($destination.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) 'Installation outside laboratory root.'
foreach($path in @($root,$destination)){Assert-Unlinked $path}
$setup=(Resolve-Path -LiteralPath $Installer).Path
Assert ((Get-FileHash -LiteralPath $setup).Hash -eq $ExpectedInstallerSha256) 'Unexpected installer hash.'
$fixture=([IO.Path]::GetFileName($setup) -like '*FAULTS*.exe')
$allowed=@('external','corrupt','foreign','collision','conserve-recorded','conserve-moved','locked-remainder')
foreach($name in $Cases){
    Assert ($allowed -contains $name) ('Unknown case: '+$name)
    if($name -eq 'external'){
        Assert (-not $fixture -and $CompletePayloadSha256) 'External interruption requires the ordinary installer and complete payload hash.'
    }else{Assert $fixture 'Injected interruption requires an explicitly named FAULTS fixture.'}
}
$journal='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update'
$recoveredSubkey='Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update-recovered'
$runOnce='HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
$evidence=(New-Item -ItemType Directory -Force -Path $EvidenceDirectory).FullName
$results=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=$ExpectedInstallerSha256;scenarios=$results;error=$null}
function Save([string]$Stage){$report.stage=$Stage;$report|ConvertTo-Json -Depth 16|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
$lock=$null
try{
    foreach($name in $Cases){
        Assert (-not (Test-Path -LiteralPath $journal)) 'Resolve the previous transaction first.'
        Assert (-not (Get-Process ARCONTE -ErrorAction SilentlyContinue)) 'Close the laboratory application first.'
        $caseDirectory=(New-Item -ItemType Directory -Path (Join-Path $evidence $name)).FullName
        $token=[guid]::NewGuid().ToString()
        $traceKey='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-qa-faults\'+$token
        $case=[ordered]@{name=$name;status='running';interruption=$null;journal=$null;expectedFiles=@();recoveryAttempts=@();recoveredPaths=@()}
        $results.Add($case)
        Save ($name+'/interrupting')
        if($name -eq 'external'){
            $process=Start-Process -FilePath $setup -ArgumentList ('/S --currentuser /D='+$destination) -WindowStyle Hidden -PassThru
            $null=$process.Handle
            $deadline=[DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
            $newFile=$null;$stopped=$false
            do{
                $process.Refresh()
                if($process.HasExited){throw 'Installer finished before partial extraction was observed.'}
                if(-not $newFile){
                    $pending=Get-ItemProperty -LiteralPath $journal -ErrorAction SilentlyContinue
                    if($pending.Phase -eq 'extracting' -and $pending.NewDirectory){$newFile=$pending.NewDirectory+'\new\ARCONTE.exe'}
                }
                if($newFile -and [IO.File]::Exists($newFile)){
                    $length=[IO.FileInfo]::new($newFile).Length
                    # NSIS preallocates the complete length before writing: length
                    # alone cannot establish that a file has finished extracting.
                    if($length -gt 0){
                        Stop-Process -Id $process.Id -Force
                        $process.WaitForExit();$stopped=$true
                        $case.interruption=[ordered]@{method='Stop-Process';processId=$process.Id;observedLength=$length}
                        break
                    }
                }
                Start-Sleep -Milliseconds 5
            }while([DateTime]::UtcNow -lt $deadline)
            Assert $stopped 'No partial extraction observed; installer left for inspection.'
        }else{
            $exitCode=Run $setup ("/S --currentuser --arconte-fault-token=$token --arconte-fault=extract --arconte-fault-kind=corrupt --arconte-fault2=extract --arconte-fault2-kind=kill /D=$destination")
            Assert ($exitCode -eq 77) 'Fixture did not terminate at extraction.'
            $trace=Get-ItemProperty -LiteralPath $traceKey | Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
            Assert ($trace.'arconte-fault' -eq 'extract|corrupt|1' -and $trace.'arconte-fault2' -eq 'extract|kill|1') 'Extraction fault markers missing.'
            $case.interruption=[ordered]@{method='QA fixture';exitCode=$exitCode;trace=$trace}
        }
        $pending=Read-Journal
        $case.journal=$pending
        Assert ($pending.Phase -eq 'extracting' -and $pending.Id -match '^[0-9a-f-]{36}$') 'Expected extraction journal.'
        $transaction=[IO.Path]::GetFullPath([string]$pending.NewDirectory)
        Assert ($transaction -eq (Join-Path $destination ('.arconte-update-'+$pending.Id))) 'Unexpected transaction directory.'
        Assert-Unlinked $transaction
        $newFile=Join-Path $transaction 'new\ARCONTE.exe'
        $partialHash=(Get-FileHash -LiteralPath $newFile).Hash
        if($name -eq 'external'){Assert ($partialHash -ne $CompletePayloadSha256) 'The stopped executable is complete; this does not test partial extraction.'}
        $expected=New-Object Collections.Generic.List[object]
        $expected.Add([ordered]@{relative='new\ARCONTE.exe';sha256=$partialHash;bytes=(Get-Item -LiteralPath $newFile).Length})
        if($name -eq 'foreign'){
            $foreign=Join-Path $transaction 'new\archivo ajeno.txt'
            [IO.File]::WriteAllText($foreign,'Ajeno: '+$token,[Text.UTF8Encoding]::new($false))
            $expected.Add([ordered]@{relative='new\archivo ajeno.txt';sha256=(Get-FileHash -LiteralPath $foreign).Hash;bytes=(Get-Item -LiteralPath $foreign).Length})
            $other=Get-ChildItem -LiteralPath (Join-Path $transaction 'new') -Recurse -File | Where-Object {$_.FullName -ne $newFile -and $_.FullName -ne $foreign} | Select-Object -First 1
            Assert ([bool]$other) 'No second payload file available for the foreign replacement test.'
            [IO.File]::WriteAllText($other.FullName,'Sustitución ajena: '+$token,[Text.UTF8Encoding]::new($false))
            $expected.Add([ordered]@{relative=$other.FullName.Substring($transaction.Length+1);sha256=(Get-FileHash -LiteralPath $other.FullName).Hash;bytes=(Get-Item -LiteralPath $other.FullName).Length})
        }
        $collision=$null;$collisionHash=$null
        if($name -eq 'collision'){
            $collision=$destination+'.arconte-recovered-'+$pending.Id
            Assert (-not (Test-Path -LiteralPath $collision)) 'Collision fixture already exists.'
            $null=New-Item -ItemType Directory -Path $collision
            $marker=Join-Path $collision 'ajeno.txt'
            [IO.File]::WriteAllText($marker,$token)
            $collisionHash=(Get-FileHash -LiteralPath $marker).Hash
        }
        $case.expectedFiles=@($expected.ToArray());Save ($name+'/recovering')
        $agent=Join-Path $env:LOCALAPPDATA ('arconte-updater\arconte-recover-'+$pending.Id+'.exe')
        Assert ($pending.AgentPath -eq $agent -and $pending.AgentSha256 -eq $ExpectedInstallerSha256) 'Recovery agent registration differs.'
        foreach($path in @($agent,(Split-Path -Parent $agent))){Assert-Unlinked $path}
        Assert ((Get-FileHash -LiteralPath $agent).Hash -eq $ExpectedInstallerSha256) 'Recovery executable differs.'
        $arguments='/S --arconte-recover='+$pending.Id
        if($name -like 'conserve-*'){
            $firstExit=Run $agent ($arguments+" --arconte-fault-token=$token --arconte-fault=$name --arconte-fault-kind=kill")
            $case.recoveryAttempts+=@{exitCode=$firstExit;fault=$name}
            Assert ($firstExit -eq 77 -and (Test-Path -LiteralPath $journal)) 'Conservation interruption lost the journal.'
            $trace=Get-ItemProperty -LiteralPath $traceKey | Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
            Assert ($trace.'arconte-fault' -eq ($name+'|kill|1')) 'Conservation fault marker missing.'
            (Read-Journal)|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $caseDirectory 'interrupted-recovery.json') -Encoding UTF8
        }
        if($name -eq 'locked-remainder'){
            $lock=[IO.File]::Open($newFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
            $firstExit=Run $agent $arguments
            $case.recoveryAttempts+=@{exitCode=$firstExit;fault='file in use'}
            Assert ($firstExit -eq 2 -and (Test-Path -LiteralPath $journal) -and (Test-Path -LiteralPath $newFile)) 'Locked residual was lost or falsely completed.'
            $lock.Dispose();$lock=$null
        }
        $recoveryExit=Run $agent $arguments
        $case.recoveryAttempts+=@{exitCode=$recoveryExit;fault=$null}
        Assert ($recoveryExit -eq 0) 'Recovery did not finish.'
        Assert (-not (Test-Path -LiteralPath $journal)) 'Recovery left a transaction pending.'
        Assert (-not (Test-Path -LiteralPath $transaction)) 'Recovery left the extraction directory inside the installation.'
        Assert (-not (Get-ItemProperty -LiteralPath $runOnce -Name 'ARCONTE update recovery' -ErrorAction SilentlyContinue)) 'Recovery left RunOnce armed.'
        $paths=@(Recovered-Paths $pending.Id)
        $case.recoveredPaths=$paths
        Assert ($paths.Count -eq 1) 'Expected one durable record of conserved content.'
        $recovered=[IO.Path]::GetFullPath($paths[0])
        $expectedBase=$destination+'.arconte-recovered-'+$pending.Id
        Assert ($recovered -match ('^'+[regex]::Escape($expectedBase)+'(?:-[2-9])?$')) 'Conserved directory is outside the expected laboratory sibling.'
        Assert-Unlinked $recovered
        foreach($entry in $expected){
            $path=Join-Path $recovered $entry.relative
            Assert-Unlinked $path
            Assert ((Get-FileHash -LiteralPath $path).Hash -eq $entry.sha256) ('Conserved content changed: '+$entry.relative)
        }
        if($collision){
            Assert ($recovered -ne $collision) 'The installer reused a foreign directory.'
            $entries=@(Get-ChildItem -LiteralPath $collision -Force)
            Assert ($entries.Count -eq 1 -and $entries[0].Name -eq 'ajeno.txt' -and (Get-FileHash -LiteralPath $entries[0].FullName).Hash -eq $collisionHash) 'The colliding directory changed.'
        }
        Save ($name+'/verifying-restored')
        & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'windows-upgrade-state.ps1') -Mode Restored -LabState $LabState -EvidenceDirectory $SnapshotDirectory -SnapshotFile $SnapshotFile
        Assert ($LASTEXITCODE -eq 0) 'Restored state differs from the baseline.'
        $observed=Get-Content -LiteralPath (Join-Path $SnapshotDirectory 'restored-results.json') -Raw|ConvertFrom-Json
        Assert ($observed.status -eq 'passed') 'Missing successful application evidence.'
        foreach($suffix in @('results.json','persisted-task.png')){
            Copy-Item -LiteralPath (Join-Path $SnapshotDirectory ('restored-'+$suffix)) -Destination (Join-Path $caseDirectory ('restored-'+$suffix))
        }
        $case.status='passed';Save ($name+'/complete')
    }
    $report.status='passed';Save 'complete'
}catch{
    $report.status='failed';$report.error=$_.Exception.Message;Save $report.stage;throw
}finally{if($lock){$lock.Dispose()}}
