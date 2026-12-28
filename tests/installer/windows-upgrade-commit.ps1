# Laboratory suite: an update whose commit cannot be made durable, or that is
# interrupted right after it. One case per run, each from the captured
# previous version; the state after a commit is never taken for the baseline.
#
#   flush-committed       the fixture cannot flush the commit: it must stop
#                         with both versions and the journal kept; the agent,
#                         failing the same way, must change nothing; the agent
#                         without the fault finishes the commit.
#   committed-interrupted the fixture dies right after a durable commit; the
#                         agent only finishes tidying up.
#
# Only for the disposable LAB-EJEMPLO machine. Keep UTF-8 with BOM (PowerShell 5.1).
param(
    [Parameter(Mandatory)][string]$FaultInstaller,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile='before-with-foreign.json',
    [ValidateSet('flush-committed','committed-interrupted')][string]$Case='flush-committed',
    [string]$ExpectedVersion='0.1.2',
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedInstallerSha256,
    [ValidateRange(30,3600)][int]$TimeoutSeconds=300
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
# ---- Shared lab helpers. Kept identical in windows-upgrade-commit.ps1 and
# ---- windows-upgrade-uninstall-recovery.ps1; they take what they check as
# ---- arguments so that they can be exercised without the laboratory.
function Assert([bool]$Condition,[string]$Message){if(-not $Condition){throw $Message}}
function Test-Linked([string]$Path){
    [bool]((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)
}
function Resolve-Lab($Lab,[string]$Temporary){
    if(-not $Lab.root -or -not $Lab.destination){throw 'Incomplete lab state'}
    $root=[IO.Path]::GetFullPath([string]$Lab.root)
    if((Split-Path -Parent $root) -ne $Temporary -or (Split-Path -Leaf $root) -notmatch '^arconte-update-[0-9a-f-]{36}$'){
        throw 'Unknown lab root'
    }
    $destination=[IO.Path]::GetFullPath([string]$Lab.destination)
    if(-not $destination.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Installation outside lab root'}
    foreach($path in @($root,$destination)){
        if(Test-Linked $path){throw 'Linked lab path'}
    }
    [pscustomobject]@{root=$root;destination=$destination}
}
# Same text as FileInventory in windows-upgrade-state.ps1, so that its
# snapshots can be compared with what is on disk.
function Get-FileInventory([string]$Directory){
    $entries=@(Get-ChildItem -LiteralPath $Directory -Force -Recurse)
    if($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }){throw 'Linked installation entry'}
    @($entries | Where-Object {-not $_.PSIsContainer} | Sort-Object FullName | ForEach-Object {
        $_.FullName.Substring($Directory.Length)+':'+(Get-FileHash -LiteralPath $_.FullName).Hash
    }) -join "`n"
}
function ConvertFrom-Inventory([string]$Inventory){
    $map=@{}
    foreach($line in ($Inventory -split "`n")){
        if(-not $line){continue}
        $cut=$line.LastIndexOf(':')
        if($cut -lt 2){throw 'Malformed inventory line'}
        $map[$line.Substring(0,$cut)]=$line.Substring($cut+1)
    }
    $map
}
# Same text as RegistryInventory in windows-upgrade-state.ps1.
function Get-RegistryInventory([string]$Subkey){
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Subkey)
    if($null -eq $key){return '<absent>'}
    try{
        $values=@($key.GetValueNames() | Sort-Object | ForEach-Object {
            [ordered]@{name=$_;kind=$key.GetValueKind($_).ToString();value=$key.GetValue($_,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}
        })
        $children=@($key.GetSubKeyNames() | Sort-Object | ForEach-Object {
            [ordered]@{name=$_;contents=Get-RegistryInventory ($Subkey+'\'+$_)}
        })
        [ordered]@{values=$values;children=$children} | ConvertTo-Json -Depth 20 -Compress
    }finally{$key.Dispose()}
}
# The values of one HKCU key as plain text, for evidence: read through .NET, so
# no provider metadata (PSPath, PSDrive, PSProvider) can reach the JSON.
function Get-RegistryValues([string]$Subkey){
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Subkey)
    if($null -eq $key){return $null}
    try{
        $values=[ordered]@{}
        foreach($name in ($key.GetValueNames() | Sort-Object)){
            $label=$name
            if($label -eq ''){$label='(default)'}
            $values[$label]=[string]$key.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        }
        $values
    }finally{$key.Dispose()}
}
function Get-RegistryValue([string]$Subkey,[string]$Name){
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Subkey)
    if($null -eq $key){return $null}
    try{$key.GetValue($Name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}finally{$key.Dispose()}
}
function Test-RegistryKey([string]$Subkey){
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Subkey)
    if($null -eq $key){return $false}
    $key.Dispose()
    $true
}
function Get-ShortcutInventory([string[]]$Links){
    @($Links | ForEach-Object {
        if(Test-Path -LiteralPath $_){$_+':'+(Get-FileHash -LiteralPath $_).Hash}else{$_+':<absent>'}
    }) -join "`n"
}
function Get-TransactionDirectories([string]$Directory){
    if(-not(Test-Path -LiteralPath $Directory -PathType Container)){return @()}
    @(Get-ChildItem -LiteralPath $Directory -Force | Where-Object { $_.PSIsContainer -and $_.Name -like '.arconte-update-*' } | ForEach-Object { $_.FullName })
}
# Names of the observations that differ between two [ordered] tables.
function Compare-Observation($Before,$After){
    @($Before.Keys | Where-Object { [string]$Before[$_] -ne [string]$After[$_] })
}
# The journal must name an agent that is this very fixture, where agents live.
function Assert-Agent($Journal,[string]$InstallerSha256,[string]$LocalAppData){
    Assert ([string]$Journal.Id -match '^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$') 'Missing valid transaction identifier'
    Assert ([bool]$Journal.AgentPath) 'The journal names no recovery agent'
    $agent=[IO.Path]::GetFullPath([string]$Journal.AgentPath)
    $expected=Join-Path $LocalAppData ('arconte-updater\arconte-recover-'+$Journal.Id+'.exe')
    Assert ($agent -eq $expected) 'Recovery agent outside expected private cache'
    Assert (Test-Path -LiteralPath $agent -PathType Leaf) 'Recovery agent is missing'
    foreach($path in @($agent,(Split-Path -Parent $agent))){
        Assert (-not(Test-Linked $path)) 'Linked agent'
    }
    Assert ((Get-FileHash -LiteralPath $agent).Hash -eq $InstallerSha256 -and [string]$Journal.AgentSha256 -eq $InstallerSha256) 'Recovery agent differs from the tested fixture'
    $agent
}
# Every file of the baseline must still exist with its recorded content, either
# set aside by the transaction or in place; the named ones must be set aside.
function Assert-BaselineKept([hashtable]$Baseline,[string]$Destination,[string]$OldFiles,[string[]]$MustBeSetAside){
    foreach($relative in $MustBeSetAside){
        Assert ($Baseline.ContainsKey($relative)) "Baseline lacks $relative"
        $copy=$OldFiles+$relative
        Assert (Test-Path -LiteralPath $copy -PathType Leaf) "Previous $relative was not kept"
        Assert ((Get-FileHash -LiteralPath $copy).Hash -eq $Baseline[$relative]) "Kept $relative differs from the baseline"
    }
    foreach($relative in @($Baseline.Keys)){
        $kept=$false
        foreach($candidate in @(($OldFiles+$relative),($Destination+$relative))){
            if((Test-Path -LiteralPath $candidate -PathType Leaf) -and (Get-FileHash -LiteralPath $candidate).Hash -eq $Baseline[$relative]){$kept=$true;break}
        }
        Assert $kept "Baseline file is no longer recoverable: $relative"
    }
}
# The record of synthetic user files that windows-upgrade-state.ps1 also reads.
function Read-ForeignFiles([string]$Record,[string]$Destination){
    Assert (Test-Path -LiteralPath $Record -PathType Leaf) 'Foreign-file record is required'
    $foreign=Get-Content -LiteralPath $Record -Raw | ConvertFrom-Json
    $map=@{}
    foreach($entry in @($foreign.files)){
        Assert ([bool]$entry.path) 'Foreign-file evidence without path'
        $full=[IO.Path]::GetFullPath([string]$entry.path)
        Assert ($full.StartsWith($Destination+'\',[StringComparison]::OrdinalIgnoreCase)) 'Foreign-file evidence outside installation'
        Assert ([string]$entry.sha256 -match '^[0-9A-Fa-f]{64}$') 'Foreign-file evidence without hash'
        $map[$full.Substring($Destination.Length)]=[string]$entry.sha256
    }
    Assert ($map.Count -gt 0) 'Foreign-file record is empty'
    $map
}
# After an uninstallation: the folder holds the user's files, unchanged, and
# nothing else, not even an empty folder that leads to none of them.
function Assert-OnlyForeign([hashtable]$Foreign,[string]$Destination){
    Assert (Test-Path -LiteralPath $Destination -PathType Container) 'Uninstall removed the folder that holds user files'
    $left=ConvertFrom-Inventory (Get-FileInventory $Destination)
    foreach($relative in @($left.Keys)){
        Assert ($Foreign.ContainsKey($relative)) "Uninstall left a file that is not the user's: $relative"
    }
    foreach($relative in @($Foreign.Keys)){
        Assert ($left.ContainsKey($relative)) "Uninstall removed a user file: $relative"
        Assert ($left[$relative] -eq $Foreign[$relative]) "Uninstall changed a user file: $relative"
    }
    foreach($directory in @(Get-ChildItem -LiteralPath $Destination -Force -Recurse | Where-Object { $_.PSIsContainer })){
        $prefix=$directory.FullName.Substring($Destination.Length)+'\'
        $leads=@($Foreign.Keys | Where-Object { $_.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
        Assert $leads "Uninstall left a folder that holds no user file: $prefix"
    }
}
# The 0.1.0 uninstaller deletes its whole folder. It is never run next to user
# files: the installed version must be 0.1.1 or later and carry the marker that
# says its uninstaller removes only its own files.
function Assert-NotLegacy([string]$DisplayVersion,$Marker){
    $parsed=$null
    Assert ([version]::TryParse($DisplayVersion,[ref]$parsed)) 'Unreadable installed version'
    Assert ($parsed -ge [version]'0.1.1') 'Refusing to run the 0.1.0 uninstaller next to user files'
    Assert ([string]$Marker -eq '1') 'Installed version has no manifest-uninstall marker; refusing to run its uninstaller next to user files'
}
function Save-Json($Value,[string]$Path){
    $Value | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $Path -Encoding UTF8
}
function Invoke-Program([string]$File,[string]$Arguments,[int]$TimeoutSeconds){
    $process=Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    $null=$process.Handle
    if(-not $process.WaitForExit($TimeoutSeconds*1000)){throw 'Process did not finish; left running for inspection'}
    $process.Refresh()
    $process.ExitCode
}
# Runs windows-upgrade-state.ps1 in a process of its own and keeps its
# evidence under a label. A report from an earlier run cannot satisfy it.
function Invoke-StateCheck([string]$Verifier,[string]$Mode,[string]$LabStatePath,[string]$SnapshotDirectoryPath,[string]$SnapshotName,[string]$Version,[string]$EvidencePath,[string]$Label){
    $resultFile=Join-Path $SnapshotDirectoryPath ($Mode.ToLowerInvariant()+'-results.json')
    $picture=Join-Path $SnapshotDirectoryPath ($Mode.ToLowerInvariant()+'-persisted-task.png')
    $started=[DateTime]::UtcNow
    $arguments=@('-NoProfile','-ExecutionPolicy','Bypass','-File',$Verifier,'-Mode',$Mode,'-LabState',$LabStatePath,'-EvidenceDirectory',$SnapshotDirectoryPath,'-SnapshotFile',$SnapshotName)
    if($Mode -eq 'Upgraded'){$arguments+=@('-ExpectedVersion',$Version)}
    & "$PSHOME\powershell.exe" @arguments | Out-Host
    if($LASTEXITCODE -ne 0){throw "State verifier ($Mode) failed at ${Label}"}
    foreach($file in @($resultFile,$picture)){
        Assert (Test-Path -LiteralPath $file -PathType Leaf) "State verifier left no evidence at ${Label}"
        Assert ((Get-Item -LiteralPath $file).LastWriteTimeUtc -ge $started.AddSeconds(-2)) "State verifier evidence is older than ${Label}"
    }
    $observed=Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json
    Assert ($observed.status -eq 'passed' -and $observed.mode -eq $Mode) "State verifier did not pass at ${Label}"
    Copy-Item -LiteralPath $resultFile -Destination (Join-Path $EvidencePath ($Label+'-'+$Mode.ToLowerInvariant()+'-results.json'))
    Copy-Item -LiteralPath $picture -Destination (Join-Path $EvidencePath ($Label+'-'+$Mode.ToLowerInvariant()+'-persisted-task.png'))
}
# ---- End of shared lab helpers.
$setup=(Resolve-Path -LiteralPath $FaultInstaller).Path
if([IO.Path]::GetFileName($setup) -notlike '*FAULTS*.exe'){throw 'Use the explicitly named QA fixture'}
$installerSha256=(Get-FileHash -LiteralPath $setup).Hash
if($ExpectedInstallerSha256 -and $installerSha256 -ne $ExpectedInstallerSha256){throw 'The QA fixture is not the expected artifact'}
$lab=Resolve-Lab (Get-Content -LiteralPath $LabState -Raw | ConvertFrom-Json) ([IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Temp')))
$root=$lab.root
$destination=$lab.destination
$snapshot=(Resolve-Path -LiteralPath $SnapshotDirectory).Path
$snapshotPath=Join-Path $snapshot $SnapshotFile
if(-not(Test-Path -LiteralPath $snapshotPath -PathType Leaf)){throw 'Capture the previous version first'}
$evidence=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($EvidenceDirectory)
foreach($path in @($snapshot,$evidence)){
    if(($path+'\').StartsWith($destination+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Evidence inside the installation'}
}
$evidence=(New-Item -ItemType Directory -Force -Path $evidence).FullName
$resultPath=Join-Path $evidence ('commit-'+$Case+'-results.json')
if(Test-Path -LiteralPath $resultPath){throw 'This evidence directory already holds a result for this case'}

$guid='6ab8e295-cdd8-5a3b-972c-f708a253222d'
$installSubkey="Software\$guid"
$uninstallSubkey="Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$journalSubkey="Software\$guid-update"
$agentsSubkey="Software\$guid-update-agents"
$faultsSubkey="Software\$guid-qa-faults"
$runOnceSubkey='Software\Microsoft\Windows\CurrentVersion\RunOnce'
$runOnceValue='ARCONTE update recovery'
$database=Join-Path $env:LOCALAPPDATA 'ARCONTE\state\arconte.sqlite'
$links=@((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ARCONTE.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'ARCONTE.lnk'))
$verifier=Join-Path $PSScriptRoot 'windows-upgrade-state.ps1'
if(-not(Test-Path -LiteralPath $verifier -PathType Leaf)){throw 'windows-upgrade-state.ps1 must sit next to this script'}
$definitions=@{
    'flush-committed'=@{point='flush-committed';kind='fail';exit=2}
    'committed-interrupted'=@{point='committed';kind='kill';exit=77}
}
function Get-Observation{
    [ordered]@{
        files=Get-FileInventory $destination
        installRegistry=Get-RegistryInventory $installSubkey
        uninstallRegistry=Get-RegistryInventory $uninstallSubkey
        journal=Get-RegistryInventory $journalSubkey
        agents=Get-RegistryInventory $agentsSubkey
        shortcuts=Get-ShortcutInventory $links
        database=(Get-FileHash -LiteralPath $database).Hash
        runOnce=[string](Get-RegistryValue $runOnceSubkey $runOnceValue)
    }
}
$steps=New-Object Collections.Generic.List[object]
$report=[ordered]@{
    status='running';suite='upgrade-commit';case=$Case;stage='starting'
    computer=$env:COMPUTERNAME;account=$env:USERNAME;root=$root;destination=$destination
    installer=[IO.Path]::GetFileName($setup);installerSha256=$installerSha256
    snapshotFile=$SnapshotFile;expectedVersion=$ExpectedVersion;baselineVersion=$null
    steps=$steps;error=$null
}
function Save([string]$Stage){$report.stage=$Stage;Save-Json $report $resultPath}
try{
    Save 'preconditions'
    if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close the lab application first'}
    if(Test-RegistryKey $journalSubkey){throw 'Resolve the prior transaction first'}
    $baseline=Get-Content -LiteralPath $snapshotPath -Raw | ConvertFrom-Json
    Assert ($baseline.destination -eq $destination) 'Snapshot belongs to another installation'
    $report.baselineVersion=[string]$baseline.displayVersion
    Assert ([string]$baseline.displayVersion -ne $ExpectedVersion) 'The baseline already is the version under test'
    $baselineFiles=ConvertFrom-Inventory ([string]$baseline.files)
    # The run starts from the captured previous version, checked, not assumed.
    Invoke-StateCheck $verifier 'Restored' $LabState $snapshot $SnapshotFile $ExpectedVersion $evidence ($Case+'-precondition')
    Assert (-not(Get-Process ARCONTE -ErrorAction SilentlyContinue)) 'The lab application is still running'
    $steps.Add([ordered]@{name='baseline';restored=$true})

    $definition=$definitions[$Case]
    $token=[guid]::NewGuid().ToString()
    $expectedMarker=$definition.point+'|'+$definition.kind+'|1'
    Save 'updating'
    $exitCode=Invoke-Program $setup ("/S --currentuser --arconte-fault-token=$token --arconte-fault=$($definition.point) --arconte-fault-kind=$($definition.kind) /D=$destination") $TimeoutSeconds
    $marker=Get-RegistryValues ($faultsSubkey+'\'+$token)
    Save-Json ([ordered]@{token=$token;expected=$expectedMarker;observed=$marker}) (Join-Path $evidence ($Case+'-fault.json'))
    Assert ($exitCode -eq $definition.exit) "The fixture returned $exitCode, expected $($definition.exit)"
    Assert ($null -ne $marker -and $marker['arconte-fault'] -eq $expectedMarker) 'The requested failure point was not reached'

    # The commit is visible; nothing of either version may have been discarded.
    Save 'verifying-pending'
    $journal=Get-RegistryValues $journalSubkey
    Assert ($null -ne $journal) 'The journal was not kept'
    Save-Json $journal (Join-Path $evidence ($Case+'-journal.json'))
    $agent=Assert-Agent $journal $installerSha256 $env:LOCALAPPDATA
    Assert ($journal.Phase -eq 'committed') "The journal says $($journal.Phase), expected committed"
    $transaction=Join-Path $destination ('.arconte-update-'+$journal.Id)
    Assert ($journal.Target -eq $destination -and $journal.Previous -eq $destination) 'The journal names another installation'
    Assert ($journal.NewDirectory -eq $transaction -and $journal.OldDirectory -eq $transaction) 'The journal names an unexpected transaction folder'
    Assert ((Test-Path -LiteralPath $transaction -PathType Container) -and -not(Test-Linked $transaction)) 'The transaction folder is missing or linked'
    Assert ((Get-RegistryValue $runOnceSubkey $runOnceValue) -eq ('"'+$agent+'" --arconte-recover='+$journal.Id)) 'Recovery at the next sign-in is not armed for this transaction'
    Assert-BaselineKept $baselineFiles $destination ($transaction+'\old') @('\ARCONTE.exe','\Uninstall ARCONTE.exe','\resources\app.asar')
    Assert ((Get-RegistryInventory ($journalSubkey+'\registry\install')) -eq $baseline.installRegistry) 'The kept copy of the installation registry differs from the baseline'
    Assert ((Get-RegistryInventory ($journalSubkey+'\registry\uninstall')) -eq $baseline.uninstallRegistry) 'The kept copy of the uninstall registry differs from the baseline'
    foreach($name in @('desktop','start-menu')){
        if($journal[('Link-'+$name+'-saved')]){
            $copy=Join-Path $transaction ('links\'+$name+'.lnk')
            Assert (Test-Path -LiteralPath $copy -PathType Leaf) "The kept copy of the $name shortcut is missing"
            Assert ((Get-FileHash -LiteralPath $copy).Hash -eq $journal[('Link-'+$name+'-sha256')]) "The kept copy of the $name shortcut differs from its record"
        }
    }
    Assert ((Get-RegistryValue $uninstallSubkey 'DisplayVersion') -eq $ExpectedVersion) 'The new version is not the registered one'
    Assert ([IO.Path]::GetFullPath([string](Get-RegistryValue $installSubkey 'InstallLocation')) -eq $destination) 'The new version is registered elsewhere'
    Assert ((Get-FileHash -LiteralPath $database).Hash -eq $baseline.databaseSha256) 'The update changed the user database'
    $steps.Add([ordered]@{name='update';exitCode=$exitCode;marker=$marker['arconte-fault'];phase=$journal.Phase;transaction=$journal.Id;bothVersionsKept=$true;registryCopiesKept=$true})

    if($Case -eq 'flush-committed'){
        # The agent meets the same failure: it may neither go back nor tidy up.
        Save 'retry-that-fails'
        $before=Get-Observation
        $retryToken=[guid]::NewGuid().ToString()
        $retryExit=Invoke-Program $agent ("/S --arconte-recover=$($journal.Id) --arconte-fault-token=$retryToken --arconte-fault=flush-committed") $TimeoutSeconds
        $retryMarker=Get-RegistryValues ($faultsSubkey+'\'+$retryToken)
        Save-Json ([ordered]@{token=$retryToken;expected='flush-committed|fail|1';observed=$retryMarker}) (Join-Path $evidence ($Case+'-retry-fault.json'))
        Assert ($retryExit -eq 2) "The agent returned $retryExit, expected 2 (still pending)"
        Assert ($null -ne $retryMarker -and $retryMarker['arconte-fault'] -eq 'flush-committed|fail|1') 'The agent did not reach the requested failure point'
        $changed=@(Compare-Observation $before (Get-Observation))
        Assert ($changed.Count -eq 0) ('The failed retry changed: '+($changed -join ', '))
        Assert (Test-Path -LiteralPath $agent -PathType Leaf) 'The failed retry removed the agent'
        $steps.Add([ordered]@{name='retry-that-fails';exitCode=$retryExit;marker=$retryMarker['arconte-fault'];unchanged=@($before.Keys)})
    }

    # The agent, able to confirm the commit, finishes it.
    Save 'recovering'
    $recoveryExit=Invoke-Program $agent ("/S --arconte-recover=$($journal.Id)") $TimeoutSeconds
    Assert ($recoveryExit -eq 0) "The agent returned $recoveryExit, expected 0"
    Save 'verifying-committed'
    Assert (-not(Test-RegistryKey $journalSubkey)) 'Recovery left a transaction pending'
    Assert ($null -eq (Get-RegistryValue $runOnceSubkey $runOnceValue)) 'Recovery at sign-in is still armed'
    Assert (@(Get-TransactionDirectories $destination).Count -eq 0) 'The transaction folder was not removed'
    # A running agent cannot delete itself. It may stay only if it is listed,
    # with its hash, for the next installer or uninstaller to remove.
    $agentLeft=Test-Path -LiteralPath $agent -PathType Leaf
    if($agentLeft){
        Assert ((Get-RegistryValue $agentsSubkey $agent) -eq $installerSha256) 'The used agent was left without its index entry'
    }
    if($baselineFiles.ContainsKey('\resources\elevate.exe')){
        Assert (-not(Test-Path -LiteralPath (Join-Path $destination 'resources\elevate.exe'))) 'A file that only the previous version had is still installed'
    }
    Invoke-StateCheck $verifier 'Upgraded' $LabState $snapshot $SnapshotFile $ExpectedVersion $evidence ($Case+'-final')
    Assert ((Get-FileHash -LiteralPath $database).Hash -eq $baseline.databaseSha256) 'The user database changed'
    $steps.Add([ordered]@{name='recovery';exitCode=$recoveryExit;journalRemoved=$true;transactionFolderRemoved=$true;agentLeftListed=$agentLeft;upgraded=$true;taskPersisted=$true;databasePreserved=$true})
    $report.status='passed'
    $report.stage='passed'
}catch{$report.status='failed';$report.error=$_.Exception.Message;throw}
finally{Save-Json $report $resultPath}
