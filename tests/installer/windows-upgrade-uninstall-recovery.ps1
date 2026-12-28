# Laboratory suite: uninstalling while an update is unfinished.
#
# The fixture dies after placing the new version. Its uninstaller, copied out
# of the installation before any recovery, is then run on the installation: it
# must settle the update (the previous version comes back, complete), remove
# nothing and return 2, because what is installed is no longer its version.
# The uninstaller that came back is then run, and must leave exactly the
# user's files, with the user database untouched.
#
# The uninstaller of 0.1.0 deletes its whole folder: this suite refuses to run
# it. Only for the disposable LAB-EJEMPLO machine. Keep UTF-8 with BOM (PowerShell 5.1).
param(
    [Parameter(Mandatory)][string]$FaultInstaller,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile='before-with-foreign.json',
    [string]$ExpectedVersion='0.1.2',
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedInstallerSha256,
    [ValidateSet('/S','/currentuser /S')][string]$UninstallerSwitches='/S',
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
$resultPath=Join-Path $evidence 'uninstall-recovery-results.json'
if(Test-Path -LiteralPath $resultPath){throw 'This evidence directory already holds a result for this suite'}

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
$uninstallerName='Uninstall ARCONTE.exe'
$installedUninstaller=Join-Path $destination $uninstallerName

$steps=New-Object Collections.Generic.List[object]
$report=[ordered]@{
    status='running';suite='upgrade-uninstall-recovery';stage='starting'
    computer=$env:COMPUTERNAME;account=$env:USERNAME;root=$root;destination=$destination
    installer=[IO.Path]::GetFileName($setup);installerSha256=$installerSha256
    snapshotFile=$SnapshotFile;expectedVersion=$ExpectedVersion;baselineVersion=$null
    uninstallerSwitches=$UninstallerSwitches;newUninstaller=$null;restoredUninstaller=$null
    steps=$steps;error=$null
}
function Save([string]$Stage){$report.stage=$Stage;Save-Json $report $resultPath}
# Nothing of an update is left open: no journal, no recovery armed, no
# transaction folder, no agent and no index of agents.
function Assert-NothingPending([string]$Agent,[string]$When){
    Assert (-not(Test-RegistryKey $journalSubkey)) "A transaction is still pending $When"
    Assert ($null -eq (Get-RegistryValue $runOnceSubkey $runOnceValue)) "Recovery at sign-in is still armed $When"
    Assert (@(Get-TransactionDirectories $destination).Count -eq 0) "A transaction folder is left $When"
    Assert (-not(Test-Path -LiteralPath $Agent)) "The used agent is left $When"
    Assert (-not(Test-RegistryKey $agentsSubkey)) "The index of agents is left $When"
}
try{
    Save 'preconditions'
    if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close the lab application first'}
    if(Test-RegistryKey $journalSubkey){throw 'Resolve the prior transaction first'}
    $baseline=Get-Content -LiteralPath $snapshotPath -Raw | ConvertFrom-Json
    Assert ($baseline.destination -eq $destination) 'Snapshot belongs to another installation'
    $report.baselineVersion=[string]$baseline.displayVersion
    Assert ([string]$baseline.displayVersion -ne $ExpectedVersion) 'The baseline already is the version under test'
    $baselineFiles=ConvertFrom-Inventory ([string]$baseline.files)
    Assert ($baselineFiles.ContainsKey('\'+$uninstallerName)) 'The baseline has no uninstaller'
    $baselineUninstallerSha256=[string]$baselineFiles['\'+$uninstallerName]
    # Decided before anything is run: the version that will be uninstalled at
    # the end must not be one whose uninstaller deletes the whole folder.
    Assert-NotLegacy ([string]$baseline.displayVersion) (Get-RegistryValue $installSubkey 'ManifestUninstall')
    $foreign=Read-ForeignFiles (Join-Path $snapshot 'foreign-files.json') $destination
    foreach($relative in @($foreign.Keys)){
        Assert ($baselineFiles.ContainsKey($relative) -and $baselineFiles[$relative] -eq $foreign[$relative]) "The baseline snapshot does not hold the user file $relative"
    }
    Invoke-StateCheck $verifier 'Restored' $LabState $snapshot $SnapshotFile $ExpectedVersion $evidence 'precondition'
    Assert (-not(Get-Process ARCONTE -ErrorAction SilentlyContinue)) 'The lab application is still running'
    $steps.Add([ordered]@{name='baseline';restored=$true;userFiles=@($foreign.Keys | Sort-Object)})

    # 1. The update dies with the new version placed and not yet committed.
    $token=[guid]::NewGuid().ToString()
    Save 'interrupting'
    $exitCode=Invoke-Program $setup ("/S --currentuser --arconte-fault-token=$token --arconte-fault=registry --arconte-fault-kind=kill /D=$destination") $TimeoutSeconds
    $marker=Get-RegistryValues ($faultsSubkey+'\'+$token)
    Save-Json ([ordered]@{token=$token;expected='registry|kill|1';observed=$marker}) (Join-Path $evidence 'fault.json')
    Assert ($exitCode -eq 77) "The fixture returned $exitCode, expected 77"
    Assert ($null -ne $marker -and $marker['arconte-fault'] -eq 'registry|kill|1') 'The requested failure point was not reached'
    $journal=Get-RegistryValues $journalSubkey
    Assert ($null -ne $journal) 'The interrupted update left no journal'
    Save-Json $journal (Join-Path $evidence 'journal.json')
    $agent=Assert-Agent $journal $installerSha256 $env:LOCALAPPDATA
    Assert ($journal.Phase -eq 'registering') "The journal says $($journal.Phase), expected registering"
    Assert ($journal.Target -eq $destination -and $journal.Previous -eq $destination) 'The journal names another installation'
    $steps.Add([ordered]@{name='interrupted-update';exitCode=$exitCode;marker=$marker['arconte-fault'];phase=$journal.Phase;transaction=$journal.Id})

    # 2. The uninstaller that was placed is the new version's. Keep a copy
    #    outside the installation before anything recovers.
    Save 'copying-new-uninstaller'
    Assert (Test-Path -LiteralPath $installedUninstaller -PathType Leaf) 'The new version placed no uninstaller'
    $newSha256=(Get-FileHash -LiteralPath $installedUninstaller).Hash
    Assert ($newSha256 -ne $baselineUninstallerSha256) 'The placed uninstaller is the previous one: this run cannot show what a foreign uninstaller does'
    $newCopy=Join-Path $root ('uninstaller-new-'+$token+'.exe')
    Assert (-not(Test-Path -LiteralPath $newCopy)) 'The copy of the new uninstaller already exists'
    Copy-Item -LiteralPath $installedUninstaller -Destination $newCopy
    Assert ((Get-FileHash -LiteralPath $newCopy).Hash -eq $newSha256) 'The copy of the new uninstaller differs from its source'
    $report.newUninstaller=[ordered]@{path=$newCopy;sha256=$newSha256}

    # 3. It settles the update and then refuses to uninstall another version.
    Save 'new-uninstaller'
    $refusal=Invoke-Program $newCopy ($UninstallerSwitches+' _?='+$destination) $TimeoutSeconds
    Assert ($refusal -eq 2) "The new uninstaller returned $refusal, expected 2"
    Save 'verifying-restored'
    Assert-NothingPending $agent 'after the new uninstaller'
    Invoke-StateCheck $verifier 'Restored' $LabState $snapshot $SnapshotFile $ExpectedVersion $evidence 'after-new-uninstaller'
    Assert (-not(Get-Process ARCONTE -ErrorAction SilentlyContinue)) 'The lab application is still running'
    $steps.Add([ordered]@{name='new-uninstaller';exitCode=$refusal;restored=$true;nothingPending=$true;taskPersisted=$true;databasePreserved=$true})

    # 4. The uninstaller that came back removes its own version. Checked again
    #    on what is installed now, not on what the snapshot said.
    Save 'guarding-restored-uninstaller'
    Assert-NotLegacy ([string](Get-RegistryValue $uninstallSubkey 'DisplayVersion')) (Get-RegistryValue $installSubkey 'ManifestUninstall')
    Assert ((Get-RegistryValue $uninstallSubkey 'DisplayVersion') -eq [string]$baseline.displayVersion) 'The installed version is not the baseline'
    Assert (Test-Path -LiteralPath $installedUninstaller -PathType Leaf) 'The previous uninstaller did not come back'
    Assert ((Get-FileHash -LiteralPath $installedUninstaller).Hash -eq $baselineUninstallerSha256) 'The installed uninstaller is not the one of the baseline'
    $restoredCopy=Join-Path $root ('uninstaller-restored-'+$token+'.exe')
    Assert (-not(Test-Path -LiteralPath $restoredCopy)) 'The copy of the restored uninstaller already exists'
    Copy-Item -LiteralPath $installedUninstaller -Destination $restoredCopy
    Assert ((Get-FileHash -LiteralPath $restoredCopy).Hash -eq $baselineUninstallerSha256) 'The copy of the restored uninstaller differs from its source'
    $report.restoredUninstaller=[ordered]@{path=$restoredCopy;sha256=$baselineUninstallerSha256}
    foreach($relative in @($foreign.Keys)){
        Assert ((Get-FileHash -LiteralPath ($destination+$relative)).Hash -eq $foreign[$relative]) "A user file changed before uninstalling: $relative"
    }
    Save 'restored-uninstaller'
    # Run from a copy with _?=, as NSIS itself does, so that the exit code is
    # the one of the program that uninstalls.
    $removal=Invoke-Program $restoredCopy ($UninstallerSwitches+' _?='+$destination) $TimeoutSeconds
    Assert ($removal -eq 0) "The restored uninstaller returned $removal, expected 0"
    Save 'verifying-uninstalled'
    Assert-OnlyForeign $foreign $destination
    Assert (-not(Test-RegistryKey $installSubkey)) 'The installation registry is left'
    Assert (-not(Test-RegistryKey $uninstallSubkey)) 'The uninstall registry is left'
    foreach($link in $links){
        Assert (-not(Test-Path -LiteralPath $link)) "A shortcut is left: $link"
    }
    Assert (Test-Path -LiteralPath $database -PathType Leaf) 'Uninstalling removed the user database'
    Assert ((Get-FileHash -LiteralPath $database).Hash -eq $baseline.databaseSha256) 'Uninstalling changed the user database'
    Assert-NothingPending $agent 'after uninstalling'
    $steps.Add([ordered]@{name='restored-uninstaller';exitCode=$removal;left=@($foreign.Keys | Sort-Object);registryRemoved=$true;shortcutsRemoved=$true;databasePreserved=$true})
    $report.status='passed'
    $report.stage='passed'
}catch{$report.status='failed';$report.error=$_.Exception.Message;throw}
finally{Save-Json $report $resultPath}
