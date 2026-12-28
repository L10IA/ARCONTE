param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$LabState,
    [Parameter(Mandatory)][string]$EvidenceFile,
    [Parameter(Mandatory)][string]$Phase,
    [string]$PhaseValue = 'Phase',
    [int]$TimeoutSeconds = 300
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
$setup=(Resolve-Path -LiteralPath $Installer).Path
$lab=Get-Content -LiteralPath $LabState -Raw | ConvertFrom-Json
$root=[IO.Path]::GetFullPath($lab.root)
$temporary=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Temp'))
if((Split-Path -Parent $root) -ne $temporary -or (Split-Path -Leaf $root) -notmatch '^arconte-update-[0-9a-f-]{36}$'){
    throw 'Unknown lab root'
}
$destination=[IO.Path]::GetFullPath($lab.destination)
if(-not $destination.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Destination outside lab root'}
if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close the lab application first'}
$transaction='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update'
if(Test-Path -LiteralPath $transaction){throw 'Resolve the previous transaction before this test'}
$report=[ordered]@{status='running';phase=$Phase;phaseValue=$PhaseValue;installerSha256=(Get-FileHash -LiteralPath $setup).Hash;destination=$destination;processTerminated=$false;error=$null}
try{
    $process=Start-Process -FilePath $setup -ArgumentList "/S --currentuser /D=$destination" -WindowStyle Hidden -PassThru
    $report.processId=$process.Id
    $deadline=[DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do{
        $process.Refresh()
        if($process.HasExited){throw "Installer exited ($($process.ExitCode)) before phase $Phase"}
        $current=Get-ItemProperty -LiteralPath $transaction -Name $PhaseValue -ErrorAction SilentlyContinue
        if($null -ne $current -and $current.$PhaseValue -eq $Phase){
            # Kill only the installer process this script launched. Recovery is
            # a separate observed step, not part of this interruption helper.
            Stop-Process -Id $process.Id -Force
            $process.WaitForExit()
            $report.processTerminated=$true
            $report.transactionAfterStop=Get-ItemProperty -LiteralPath $transaction | Select-Object * -ExcludeProperty PSPath,PSParentPath,PSChildName,PSDrive,PSProvider
            break
        }
        Start-Sleep -Milliseconds 10
    }while([DateTime]::UtcNow -lt $deadline)
    if(-not $report.processTerminated){throw "Phase $Phase was not observed; installer left running for inspection"}
    $report.status='interrupted'
}catch{$report.status='failed';$report.error=$_.Exception.Message;throw}
finally{$report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $EvidenceFile -Encoding UTF8}
