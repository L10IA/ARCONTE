param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$BaselineInstaller,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [string]$ExpectedVersion = '0.1.2'
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
$setup=(Resolve-Path -LiteralPath $Installer).Path
$baseline=(Resolve-Path -LiteralPath $BaselineInstaller).Path
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory -Force).FullName
$key='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d'
$uninstallKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\6ab8e295-cdd8-5a3b-972c-f708a253222d'
if((Test-Path $key) -or (Get-Process ARCONTE -ErrorAction SilentlyContinue)){throw 'Installation identity must be unused.'}
$root=(New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('arconte-lifecycle-'+[guid]::NewGuid()))).FullName
$database=Join-Path $env:LOCALAPPDATA 'ARCONTE\state\arconte.sqlite'
if(-not(Test-Path -LiteralPath $database)){throw 'Run the wizard persistence suite first.'}
$databaseHash=(Get-FileHash -LiteralPath $database).Hash
$results=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=(Get-FileHash $setup).Hash;baselineSha256=(Get-FileHash $baseline).Hash;scenarios=$results;error=$null}
function SaveReport([string]$stage){$report.stage=$stage;$report|ConvertTo-Json -Depth 8|Set-Content (Join-Path $evidence 'results.json') -Encoding UTF8}
function Assert([bool]$value,[string]$message){if(-not $value){throw $message}}
function HashTree([string]$path){
    @(Get-ChildItem -LiteralPath $path -File -Recurse -Force | Sort-Object FullName | ForEach-Object {
        $_.FullName.Substring($path.Length)+':'+(Get-FileHash -LiteralPath $_.FullName).Hash
    }) -join "`n"
}
function RunSetup([string]$file,[string]$destination,[int]$expected=0){
    # NSIS requires /D last, without quoting its value (spaces are supported).
    $p=Start-Process -FilePath $file -ArgumentList "/S --currentuser /D=$destination" -Wait -PassThru
    Assert ($p.ExitCode -eq $expected) "Unexpected installer exit $($p.ExitCode), expected $expected"
}
function RemoveApp([string]$destination,[int]$expected=0){
    Assert ([IO.Path]::GetFullPath($destination).StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) 'Uninstall path outside test root'
    # The ordinary NSIS bootstrap returns 0 after its copied child exits. On
    # expected failures, run in place to observe the actual removal exit code.
    # Successful removal uses the ordinary bootstrap so it can delete itself.
    $arguments=if($expected -eq 0){'/S --currentuser'}else{"/S --currentuser _?=$destination"}
    $p=Start-Process -FilePath (Join-Path $destination 'Uninstall ARCONTE.exe') -ArgumentList $arguments -Wait -PassThru
    Assert ($p.ExitCode -eq $expected) "Unexpected uninstaller exit $($p.ExitCode), expected $expected"
    if($expected -eq 0){Assert (-not(Test-Path $key)) 'Installation registration remains'}
}
function Passed([string]$name){Assert ((Get-FileHash $database).Hash -eq $databaseHash) 'User database changed';$results.Add(@{name=$name;passed=$true;databasePreserved=$true});SaveReport $name}
try {
    $destination=Join-Path $root 'Candidato ARCONTE á'
    SaveReport 'install-candidate'
    RunSetup $setup $destination
    Assert ((Get-ItemPropertyValue $key ManifestUninstall) -eq '1') 'Safe removal marker absent'
    Passed 'candidate-install'

    SaveReport 'reinstall-candidate'
    RunSetup $setup $destination
    Assert (Test-Path (Join-Path $destination 'ARCONTE.exe')) 'Reinstalled executable absent'
    Passed 'candidate-over-candidate'

    SaveReport 'locked-uninstall'
    $before=HashTree $destination
    $locked=[IO.File]::Open((Join-Path $destination 'vulkan-1.dll'),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
    try {RemoveApp $destination 2} finally {$locked.Dispose()}
    Assert ((HashTree $destination) -eq $before) 'Blocked uninstall changed packaged files'
    Assert (Test-Path $key) 'Blocked uninstall lost registration'
    Assert (-not(Get-ItemProperty $key).PendingRemoval) 'Blocked uninstall left pending removal'
    Passed 'locked-uninstall-preserves-all-files'

    SaveReport 'preserve-user-files'
    $sentinels=@((Join-Path $destination 'mi-proyecto.txt'),(Join-Path $destination 'resources\mi-documento.txt'))
    $lookalike=Join-Path $destination '.arconte-uninstall-user'
    New-Item -ItemType Directory -Path $lookalike|Out-Null
    $sentinels+=Join-Path $lookalike 'ARCONTE.exe'
    foreach($file in $sentinels){[IO.File]::WriteAllText($file,'Synthetic file owned by user')}
    RemoveApp $destination
    foreach($file in $sentinels){Assert ([IO.File]::ReadAllText($file) -eq 'Synthetic file owned by user') 'User file was changed'}
    Assert (-not(Test-Path $uninstallKey)) 'Uninstall registration remains'
    Passed 'user-files-and-unregistered-staging-preserved'

    $previous=Join-Path $root 'Anterior ARCONTE á'
    SaveReport 'install-baseline'
    RunSetup $baseline $previous
    Assert (-not(Get-ItemProperty $key).ManifestUninstall) 'Baseline unexpectedly has safe removal marker'
    $foreign=@((Join-Path $previous 'mi-proyecto.txt'),(Join-Path $previous 'resources\mi-documento.txt'))
    foreach($file in $foreign){[IO.File]::WriteAllText($file,'Synthetic upgrade sentinel')}
    $before=HashTree $previous
    SaveReport 'reject-unsafe-legacy-upgrade'
    RunSetup $setup $previous 2
    Assert ((HashTree $previous) -eq $before) 'Rejected upgrade changed old installation'
    Passed 'legacy-upgrade-refuses-foreign-files'
    # Delete only the two exact synthetic files just created above.
    foreach($file in $foreign){Assert ([IO.File]::ReadAllText($file) -eq 'Synthetic upgrade sentinel') 'Sentinel changed';Remove-Item -LiteralPath $file}
    SaveReport 'upgrade-clean-baseline'
    RunSetup $setup $previous
    Assert ((Get-ItemPropertyValue $key ManifestUninstall) -eq '1') 'Upgrade safe removal marker absent'
    Assert ((Get-ItemPropertyValue $uninstallKey DisplayVersion) -eq $ExpectedVersion) "Upgrade version not $ExpectedVersion"
    Passed 'legacy-clean-upgrade'
    RemoveApp $previous
    Assert (-not(Test-Path -LiteralPath $previous)) 'Upgraded installation folder remains'
    Passed 'upgraded-uninstall'

    $occupied=(New-Item -ItemType Directory -Path (Join-Path $root 'Ocupado ARCONTE')).FullName
    [IO.File]::WriteAllText((Join-Path $occupied 'proyecto.txt'),'Synthetic project')
    $before=HashTree $occupied
    SaveReport 'reject-occupied-directory'
    RunSetup $setup $occupied 2
    Assert ((HashTree $occupied) -eq $before) 'Occupied directory changed'
    Passed 'occupied-directory-rejected'

    $target=(New-Item -ItemType Directory -Path (Join-Path $root 'Link target')).FullName
    [IO.File]::WriteAllText((Join-Path $target 'project.txt'),'Synthetic junction target')
    $junction=Join-Path $root 'Enlace ARCONTE'
    New-Item -ItemType Junction -Path $junction -Target $target|Out-Null
    $before=HashTree $target
    SaveReport 'reject-linked-directory'
    RunSetup $setup (Join-Path $junction 'ARCONTE') 2
    Assert ((HashTree $target) -eq $before) 'Junction target changed'
    Assert (-not(Test-Path (Join-Path $target 'ARCONTE'))) 'Installer created directory through junction'
    Passed 'junction-directory-rejected'

    SaveReport 'preserve-foreign-shortcuts'
    $links=@((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ARCONTE.lnk'),
        (Join-Path ([Environment]::GetFolderPath('Programs')) 'ARCONTE.lnk'))
    foreach($link in $links){Assert (-not(Test-Path -LiteralPath $link)) 'Shortcut identity must be unused'}
    $shell=New-Object -ComObject WScript.Shell
    $linkHashes=@{}
    foreach($link in $links){
        $shortcut=$shell.CreateShortcut($link)
        $shortcut.TargetPath=Join-Path $env:WINDIR 'System32\notepad.exe'
        $shortcut.Description='Synthetic unrelated shortcut '+[guid]::NewGuid()
        $shortcut.Save()
        $linkHashes[$link]=(Get-FileHash -LiteralPath $link).Hash
    }
    $foreignInstall=Join-Path $root 'Accesos ARCONTE'
    RunSetup $setup $foreignInstall
    foreach($link in $links){Assert ((Get-FileHash -LiteralPath $link).Hash -eq $linkHashes[$link]) 'Installation changed unrelated shortcut'}
    RemoveApp $foreignInstall
    foreach($link in $links){Assert ((Get-FileHash -LiteralPath $link).Hash -eq $linkHashes[$link]) 'Uninstall changed unrelated shortcut'}
    Passed 'foreign-shortcuts-preserved-on-install-and-uninstall'
    # Remove only our two synthetic links after verifying their original hashes.
    foreach($link in $links){Remove-Item -LiteralPath $link}
    $report.status='passed'
} catch {$report.status='failed';$report.error=$_.Exception.Message;throw}
finally {$report|ConvertTo-Json -Depth 8|Set-Content (Join-Path $evidence 'results.json') -Encoding UTF8}
