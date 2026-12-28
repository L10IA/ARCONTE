param(
    [Parameter(Mandatory)][ValidateSet('Capture','Restored','Upgraded')][string]$Mode,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [string]$ExpectedVersion = '0.1.2',
    [ValidatePattern('^before(?:-[a-z0-9-]+)?\.json$')][string]$SnapshotFile = 'before.json'
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
$sessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId
if($sessionId -eq 0 -or -not (Get-Process explorer -ErrorAction SilentlyContinue|Where-Object SessionId -eq $sessionId)){
    throw 'Sign in interactively as the standard test account before checking application state.'
}
$lab=Get-Content -LiteralPath $LabState -Raw | ConvertFrom-Json
$root=[IO.Path]::GetFullPath($lab.root)
$temporary=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Temp'))
if((Split-Path -Parent $root) -ne $temporary -or (Split-Path -Leaf $root) -notmatch '^arconte-update-[0-9a-f-]{36}$'){
    throw 'Unknown lab root'
}
$destination=[IO.Path]::GetFullPath($lab.destination)
if(-not $destination.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Installation outside lab root'}
foreach($path in @($root,$destination)){
    if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked lab path'}
}
if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close the lab application first'}
$evidence=(New-Item -ItemType Directory -Force -Path $EvidenceDirectory).FullName
$snapshotPath=Join-Path $evidence $SnapshotFile
$database=Join-Path $env:LOCALAPPDATA 'ARCONTE\state\arconte.sqlite'
$guid='6ab8e295-cdd8-5a3b-972c-f708a253222d'
$installSubkey="Software\$guid"
$uninstallSubkey="Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$links=@((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ARCONTE.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'ARCONTE.lnk'))
function Assert([bool]$condition,[string]$message){if(-not $condition){throw $message}}
function FileInventory([string]$Directory){
    $entries=Get-ChildItem -LiteralPath $Directory -Force -Recurse
    if($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }){throw 'Linked installation entry'}
    @($entries | Where-Object {-not $_.PSIsContainer} | Sort-Object FullName | ForEach-Object {
        $_.FullName.Substring($Directory.Length)+':'+(Get-FileHash -LiteralPath $_.FullName).Hash
    }) -join "`n"
}
function RegistryInventory([string]$Subkey){
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Subkey)
    if($null -eq $key){return '<absent>'}
    try{
        $values=@($key.GetValueNames() | Sort-Object | ForEach-Object {
            [ordered]@{name=$_;kind=$key.GetValueKind($_).ToString();value=$key.GetValue($_,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}
        })
        $children=@($key.GetSubKeyNames() | Sort-Object | ForEach-Object {
            [ordered]@{name=$_;contents=RegistryInventory ($Subkey+'\'+$_)}
        })
        [ordered]@{values=$values;children=$children} | ConvertTo-Json -Depth 20 -Compress
    }finally{$key.Dispose()}
}
function ShortcutInventory {
    @($links | ForEach-Object {
        if(Test-Path -LiteralPath $_){$_+':'+(Get-FileHash -LiteralPath $_).Hash}else{$_+':<absent>'}
    }) -join "`n"
}
function ApplicationEvidence([string]$Title,[bool]$Create){
    # Reuse the reviewed guest-only UI helpers from the interactive suite.
    # No part of its main installation loop is evaluated.
    $source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-wizard.ps1'))
    $start=$source.IndexOf('Add-Type -AssemblyName')
    $end=$source.IndexOf('$results = New-Object')
    Assert ($start -ge 0 -and $end -gt $start) 'Wizard helper boundaries changed'
    if(-not ('WizardNative' -as [type])){Invoke-Expression $source.Substring($start,$end-$start)}
    Start-Process -FilePath (Join-Path $destination 'ARCONTE.exe')
    $appProcess=ApplicationProcess
    Assert ($appProcess.Path -eq (Join-Path $destination 'ARCONTE.exe')) 'Unexpected application process'
    $appWindow=Await { $h=[WizardNative]::Window($appProcess.Id);if($h -ne [IntPtr]::Zero){$h} } 'application window'
    try{
        InvokeAccessible $appWindow 'Abrir tareas'
        if($Create){
            $field=Accessible $appWindow 'Título' 'ControlType.Edit'
            $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($Title)
            InvokeAccessible $appWindow 'Guardar tarea'
        }
        Accessible $appWindow $Title | Out-Null
        Shot $appWindow ($Mode.ToLowerInvariant()+'-persisted-task')
    }finally{
        $appProcess.CloseMainWindow() | Out-Null
        Await { $appProcess.Refresh();$appProcess.HasExited } 'application closes' | Out-Null
    }
}
$report=[ordered]@{status='running';mode=$Mode;destination=$destination;error=$null}
try{
    $registered=Get-ItemPropertyValue -LiteralPath "HKCU:\$installSubkey" -Name InstallLocation
    Assert ([IO.Path]::GetFullPath($registered) -eq $destination) 'Unexpected registered installation'
    if($Mode -eq 'Capture'){
        Assert (-not(Test-Path -LiteralPath $snapshotPath)) 'Baseline snapshot already exists'
        $title='Reversion E1 '+[guid]::NewGuid().ToString('N').Substring(0,12)
        ApplicationEvidence $title $true
        $snapshot=[ordered]@{
            destination=$destination;title=$title;capturedAt=(Get-Date -Format o)
            files=FileInventory $destination
            installRegistry=RegistryInventory $installSubkey
            uninstallRegistry=RegistryInventory $uninstallSubkey
            shortcuts=ShortcutInventory
            databaseSha256=(Get-FileHash -LiteralPath $database).Hash
            displayVersion=(Get-ItemPropertyValue -LiteralPath "HKCU:\$uninstallSubkey" -Name DisplayVersion)
        }
        $snapshot | ConvertTo-Json -Depth 22 | Set-Content -LiteralPath $snapshotPath -Encoding UTF8
        $report.displayVersion=$snapshot.displayVersion
    }else{
        $snapshot=Get-Content -LiteralPath $snapshotPath -Raw | ConvertFrom-Json
        Assert ($snapshot.destination -eq $destination) 'Snapshot belongs to another installation'
        Assert ((Get-FileHash -LiteralPath $database).Hash -eq $snapshot.databaseSha256) 'Update changed user database'
        if($Mode -eq 'Restored'){
            Assert ((FileInventory $destination) -eq $snapshot.files) 'Restored files differ from baseline'
            Assert ((RegistryInventory $installSubkey) -eq $snapshot.installRegistry) 'Installation registry differs from baseline'
            Assert ((RegistryInventory $uninstallSubkey) -eq $snapshot.uninstallRegistry) 'Uninstall registry differs from baseline'
            Assert ((ShortcutInventory) -eq $snapshot.shortcuts) 'Restored shortcuts differ from baseline'
        }else{
            Assert ((Get-ItemPropertyValue -LiteralPath "HKCU:\$uninstallSubkey" -Name DisplayVersion) -eq $ExpectedVersion) 'Wrong upgraded version'
            Assert ((FileInventory $destination) -ne $snapshot.files) 'Update did not change application payload'
            Assert (Test-Path -LiteralPath (Join-Path $destination 'Uninstall ARCONTE.exe')) 'Upgraded uninstaller is absent'
            $foreignRecord=Join-Path $evidence 'foreign-files.json'
            if(Test-Path -LiteralPath $foreignRecord){
                $foreign=Get-Content -LiteralPath $foreignRecord -Raw | ConvertFrom-Json
                foreach($entry in $foreign.files){
                    Assert ([IO.Path]::GetFullPath($entry.path).StartsWith($destination+'\',[StringComparison]::OrdinalIgnoreCase)) 'Foreign-file evidence outside installation'
                    Assert ((Get-FileHash -LiteralPath $entry.path).Hash -eq $entry.sha256) 'Update changed a user file'
                }
            }
        }
        ApplicationEvidence $snapshot.title $false
        Assert ((Get-FileHash -LiteralPath $database).Hash -eq $snapshot.databaseSha256) 'Reopened application changed user database'
        $report.taskPersisted=$true
        $report.databasePreserved=$true
    }
    $report.status='passed'
}catch{$report.status='failed';$report.error=$_.Exception.Message;throw}
finally{$report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidence ($Mode.ToLowerInvariant()+'-results.json')) -Encoding UTF8}
