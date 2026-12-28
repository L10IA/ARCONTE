# A later installer must conserve an early extraction whose agent is missing.
# It must wait when that extraction cannot be moved. One fresh baseline per run.
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$FaultInstaller,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedInstallerSha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedFaultSha256,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile='before-with-foreign.json',
    [string]$ExpectedVersion='0.1.2'
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
# Import pure helpers, not the commit suite's actions.
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'windows-upgrade-commit.ps1') -Raw
$start=$source.IndexOf('function Assert(');$end=$source.IndexOf('# ---- End of shared lab helpers.')
if($start -lt 0 -or $end -le $start){throw 'Shared helper boundaries changed.'}
. ([scriptblock]::Create($source.Substring($start,$end-$start)))
$setup=(Resolve-Path -LiteralPath $Installer).Path
$fixture=(Resolve-Path -LiteralPath $FaultInstaller).Path
Assert ((Get-FileHash -LiteralPath $setup).Hash -eq $ExpectedInstallerSha256) 'Unexpected ordinary installer.'
Assert ((Get-FileHash -LiteralPath $fixture).Hash -eq $ExpectedFaultSha256 -and [IO.Path]::GetFileName($fixture) -like '*FAULTS*.exe') 'Unexpected QA fixture.'
$lab=Resolve-Lab (Get-Content -LiteralPath $LabState -Raw|ConvertFrom-Json) ([IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Temp')))
$destination=$lab.destination
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$guid='6ab8e295-cdd8-5a3b-972c-f708a253222d'
$journalSubkey="Software\$guid-update"
$journal='HKCU:\'+$journalSubkey
$installSubkey="Software\$guid";$uninstallSubkey="Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$database=Join-Path $env:LOCALAPPDATA 'ARCONTE\state\arconte.sqlite'
$links=@((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ARCONTE.lnk'),(Join-Path ([Environment]::GetFolderPath('Programs')) 'ARCONTE.lnk'))
$steps=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=$ExpectedInstallerSha256;fixtureSha256=$ExpectedFaultSha256;steps=$steps;error=$null}
function Save([string]$Stage){$report.stage=$Stage;$report|ConvertTo-Json -Depth 14|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
function Observe{
    [ordered]@{files=Get-FileInventory $destination;installRegistry=Get-RegistryInventory $installSubkey;uninstallRegistry=Get-RegistryInventory $uninstallSubkey;shortcuts=Get-ShortcutInventory $links;database=(Get-FileHash -LiteralPath $database).Hash}
}
$lock=$null
try{
    Assert (-not (Test-Path -LiteralPath $journal)) 'Resolve the existing transaction first.'
    Invoke-StateCheck (Join-Path $PSScriptRoot 'windows-upgrade-state.ps1') 'Restored' $LabState $SnapshotDirectory $SnapshotFile $ExpectedVersion $evidence 'baseline'
    $token=[guid]::NewGuid().ToString()
    Save 'extracting'
    $exitCode=Invoke-Program $fixture ("/S --currentuser --arconte-fault-token=$token --arconte-fault=extract --arconte-fault-kind=kill /D=$destination") 300
    Assert ($exitCode -eq 77) 'Fixture did not stop at extraction.'
    $trace=Get-RegistryValues ("Software\$guid-qa-faults\"+$token)
    Assert ($trace['arconte-fault'] -eq 'extract|kill|1') 'Expected extraction marker missing.'
    $pending=Get-RegistryValues $journalSubkey
    Assert ($pending.Phase -eq 'extracting') 'Previous version may already have been withdrawn.'
    $agent=Assert-Agent $pending $ExpectedFaultSha256 $env:LOCALAPPDATA
    $transaction=Join-Path $destination ('.arconte-update-'+$pending.Id)
    Assert ($pending.NewDirectory -eq $transaction -and -not (Test-Linked $transaction)) 'Unexpected transaction directory.'
    $extracted=Get-FileInventory $transaction
    Assert ([bool]$extracted) 'Expected extracted payload.'
    $savedAgent=Join-Path $evidence 'missing-agent.exe'
    Assert (-not (Test-Path -LiteralPath $savedAgent)) 'Evidence copy already exists.'
    Move-Item -LiteralPath $agent -Destination $savedAgent
    Assert ((Get-FileHash -LiteralPath $savedAgent).Hash -eq $ExpectedFaultSha256) 'The removed agent changed.'
    $steps.Add([ordered]@{name='agent-removed';exitCode=$exitCode;id=$pending.Id;agentPreservedAt=$savedAgent;extractedFiles=$extracted})
    $held=Join-Path $transaction 'new\ARCONTE.exe'
    $lock=[IO.File]::Open($held,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    $before=Observe
    Save 'retry-while-locked'
    $retryExit=Invoke-Program $setup ('/S --currentuser /D='+$destination) 300
    Assert ($retryExit -eq 2) 'Installer did not wait for the locked extraction.'
    $after=Observe
    $changed=@(Compare-Observation $before $after)
    Assert ($changed.Count -eq 0) ('Failed retry changed installed or extracted state: '+($changed -join ', '))
    $journalAfter=Get-RegistryValues $journalSubkey
    Assert ($journalAfter.Id -eq $pending.Id -and $journalAfter.Phase -eq 'extracting') 'Failed retry lost its original transaction.'
    Assert ((Get-FileInventory $transaction) -eq $extracted) 'Failed retry changed the extraction.'
    $steps.Add([ordered]@{name='retry-locked';exitCode=$retryExit;unchanged=@($before.Keys);journalRetained=$true})
    $lock.Dispose();$lock=$null
    Save 'retry-after-unlock'
    $retryExit=Invoke-Program $setup ('/S --currentuser /D='+$destination) 300
    Assert ($retryExit -eq 0 -and -not (Test-Path -LiteralPath $journal)) 'Later installer did not settle and update.'
    $index=Get-RegistryValues ($journalSubkey+'-recovered')
    $paths=@($index.Keys | Where-Object {$index[$_] -eq $pending.Id})
    Assert ($paths.Count -eq 1) 'Missing permanent record of the conserved extraction.'
    $expected=$destination+'.arconte-recovered-'+$pending.Id
    Assert ($paths[0] -match ('^'+[regex]::Escape($expected)+'(?:-[2-9])?$')) 'Conserved extraction left the expected sibling location.'
    Assert (-not (Test-Linked $paths[0]) -and (Get-FileInventory $paths[0]) -eq $extracted) 'The installer did not conserve every extracted file unchanged.'
    Invoke-StateCheck (Join-Path $PSScriptRoot 'windows-upgrade-state.ps1') 'Upgraded' $LabState $SnapshotDirectory $SnapshotFile $ExpectedVersion $evidence 'final'
    $steps.Add([ordered]@{name='retry-unlocked';exitCode=$retryExit;conservedAt=$paths[0];allExtractedFilesPreserved=$true;upgraded=$true;taskAndDatabasePreserved=$true})
    $report.status='passed';Save 'complete'
}catch{$report.status='failed';$report.error=$_.Exception.Message;Save $report.stage;throw}
finally{if($lock){$lock.Dispose()}}
