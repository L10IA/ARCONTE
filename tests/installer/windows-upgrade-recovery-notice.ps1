# Checks the visible recovery notice without starting another installation.
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedInstallerSha256,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    # Resume only a previously observed laboratory installer left at a notice.
    [int]$ExistingProcessId=0
)
$ErrorActionPreference='Stop'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Use the disposable LAB-EJEMPLO standard account.'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a standard account.'}
$setup=(Resolve-Path -LiteralPath $Installer).Path
if((Get-FileHash -LiteralPath $setup).Hash -ne $ExpectedInstallerSha256){throw 'Unexpected installer hash.'}
$subkey='Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update-recovered'
$notice='HKCU:\'+$subkey+'\notice'
$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($subkey+'\notice')
if($null -eq $key){throw 'Run the conservation cases first; there are no pending notices.'}
try{$paths=@($key.GetValueNames())}finally{$key.Dispose()}
if(-not $paths.Count){throw 'No pending paths.'}
foreach($path in $paths){
    $full=[IO.Path]::GetFullPath($path)
    $temporary=(Join-Path $env:LOCALAPPDATA 'Temp')+'\'
    if(-not $full.StartsWith($temporary,[StringComparison]::OrdinalIgnoreCase) -or $full -notmatch '\.arconte-recovered-[0-9a-f-]{36}(?:-[2-9])?$'){
        throw 'Notice outside the disposable laboratory.'
    }
}
if(Test-Path ('HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d-update')){throw 'Resolve the pending transaction first.'}
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
# Reuse only the UI helper definitions; never execute the wizard scenarios.
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'windows-wizard.ps1') -Raw
$start=$source.IndexOf('Add-Type -AssemblyName')
$end=$source.IndexOf('$results = New-Object')
if($start -lt 0 -or $end -le $start){throw 'Wizard helper boundaries changed.'}
. ([scriptblock]::Create($source.Substring($start,$end-$start)))
$pages=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';installerSha256=$ExpectedInstallerSha256;expectedPaths=$paths;pages=$pages;noticeRemoved=$false;indexKept=$false;error=$null}
function Save{$report|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
function Text-Of([IntPtr]$Window){
    try{
        $element=[Windows.Automation.AutomationElement]::FromHandle($Window)
        @($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | ForEach-Object {$_.Current.Name}) -join "`n"
    }catch [Windows.Automation.ElementNotAvailableException]{
        # MessageBox creates a new native window for the next page.
        ''
    }
}
try{
    Save
    if($ExistingProcessId){
        $process=Get-Process -Id $ExistingProcessId -ErrorAction Stop
        if($process.Path -ne $setup){throw 'The existing process is not this installer.'}
    }else{
        $process=Start-Process -FilePath $setup -PassThru -WindowStyle Hidden
    }
    $null=$process.Handle
    $seen=@{}
    while(Test-Path -LiteralPath $notice){
        if($pages.Count -ge $paths.Count+1){throw 'Unexpected extra recovery pages.'}
        $window=Await {$h=[WizardNative]::Window($process.Id);if($h -ne [IntPtr]::Zero){$h}} 'recovery notice'
        $text=Await {$value=Text-Of $window;if($value.Contains('Se conservaron sin cambiarlos en estas carpetas:')){$value}} 'recovery page text'
        if($text.Contains('HKCU') -or $text -match 'y \d+ más'){throw 'The recovery notice exposes implementation details or omits paths.'}
        $onPage=@($paths|Where-Object {$text.Contains($_)})
        if(-not $onPage.Count){throw 'A recovery page names no expected path.'}
        foreach($path in $onPage){$seen[$path]=$true}
        $pages.Add([ordered]@{number=$pages.Count+1;text=$text;paths=$onPage})
        Shot $window ('notice-'+$pages.Count)
        Save
        # Windows may implement this as a task dialog with a generated control
        # ID. Locate the visible action by its label, not a hard-coded IDOK.
        $accept=Control $window 'Aceptar'
        [WizardNative]::SetForegroundWindow($window)|Out-Null
        [WizardNative]::PressButton($accept)
        Await {
            if(-not (Test-Path -LiteralPath $notice)){$true}
            else{$next=[WizardNative]::Window($process.Id);if($next -ne [IntPtr]::Zero -and (Text-Of $next) -ne $text){$true}}
        } 'next recovery page or welcome' | Out-Null
    }
    if($seen.Count -ne $paths.Count){throw 'Not every conserved directory was shown.'}
    $report.noticeRemoved=$true
    $index=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($subkey)
    if($null -eq $index){throw 'Acknowledging the notice deleted the permanent index.'}
    try{foreach($path in $paths){if(-not $index.GetValue($path)){throw 'A permanent index entry disappeared.'}}}finally{$index.Dispose()}
    $report.indexKept=$true
    $window=Await {$h=[WizardNative]::Window($process.Id);if($h -ne [IntPtr]::Zero -and [WizardNative]::Child($h,'Siguiente >') -ne [IntPtr]::Zero){$h}} 'wizard welcome after notice'
    Shot $window 'welcome-after-notice'
    Click $window 2
    Await {
        $process.Refresh()
        if($process.HasExited){$true}
        else{
            $dialog=[WizardNative]::Window($process.Id)
            if($dialog -ne [IntPtr]::Zero){$yes=[WizardNative]::Child($dialog,'Sí');if($yes -ne [IntPtr]::Zero){[WizardNative]::SetForegroundWindow($dialog)|Out-Null;[WizardNative]::PressButton($yes)}}
        }
    } 'cancel before installing' | Out-Null
    $report.status='passed';Save
}catch{$report.status='failed';$report.error=$_.Exception.Message;Save;throw}
