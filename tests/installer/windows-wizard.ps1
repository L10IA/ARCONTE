param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [ValidateSet('All','custom-11-preserve')][string]$Scenario = 'All'
)
$ErrorActionPreference = 'Stop'
# Run inside the disposable Windows lab, as its signed-in standard user.
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if ($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo') { throw 'This suite only runs as qa-demo in the LAB-EJEMPLO disposable VM.' }
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use the standard test account.' }
$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
if ($sessionId -eq 0 -or -not (Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $sessionId)) {
    throw 'Sign in interactively as the standard test account before running the visible wizard suite.'
}
$setup = (Resolve-Path -LiteralPath $Installer).Path
if (Test-Path -LiteralPath $EvidenceDirectory) { throw 'Use a new evidence directory for each attempt.' }
$evidence = (New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$guid = '6ab8e295-cdd8-5a3b-972c-f708a253222d'
$installKey = "HKCU:/Software/$guid"
$uninstallKey = "HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/$guid"
$links = @((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ARCONTE.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'ARCONTE.lnk'))
if ((Test-Path -LiteralPath $installKey) -or (Get-Process ARCONTE -ErrorAction SilentlyContinue) -or
    @($links | Where-Object { Test-Path -LiteralPath $_ }).Count) { throw 'Installation identity must be unused.' }

Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WizardNative {
  public delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, Callback c, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll", EntryPoint="SendMessageW", CharSet=CharSet.Unicode)] private static extern IntPtr ReadMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent,IntPtr child);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] private static extern uint SendInput(uint count,Input[] inputs,int size);
  private struct Point { public int X,Y; }
  public struct MouseInput { public int X,Y; public uint Data,Flags,Time; public UIntPtr Extra; }
  public struct Input { public uint Type; public MouseInput Mouse; }
  public struct Rect { public int L,T,R,B; }
  public static string Text(IntPtr h) { var s=new StringBuilder(4096); GetWindowText(h,s,s.Capacity); return s.ToString(); }
  public static string ControlText(IntPtr h) { var s=new StringBuilder(4096); ReadMessage(h,0xD,(IntPtr)s.Capacity,s); return s.ToString(); }
  public static IntPtr Window(int pid) { IntPtr found=IntPtr.Zero; EnumWindows((h,p)=>{uint id;GetWindowThreadProcessId(h,out id);if(id==pid&&IsWindowVisible(h)&&Text(h).Contains("ARCONTE")){found=h;return false;}return true;},IntPtr.Zero);return found; }
  public static IntPtr Child(IntPtr parent,string text) { IntPtr found=IntPtr.Zero;EnumChildWindows(parent,(h,p)=>{if(IsWindowVisible(h)&&Text(h).Replace("&","")==text){found=h;return false;}return true;},IntPtr.Zero);return found; }
  public static IntPtr Descendant(IntPtr parent,int id) { IntPtr found=IntPtr.Zero;EnumChildWindows(parent,(h,p)=>{if(IsWindowVisible(h)&&GetDlgCtrlID(h)==id){found=h;return false;}return true;},IntPtr.Zero);return found; }
  public static void PressButton(IntPtr button) {
    Rect r;if(!GetWindowRect(button,out r))throw new Exception("No button bounds");
    var p=new Point{X=(r.L+r.R)/2,Y=(r.T+r.B)/2};
    if(!SetCursorPos(p.X,p.Y))throw new Exception("Cannot position guest cursor");
    var hit=WindowFromPoint(p);
    if(hit!=button&&!IsChild(button,hit))throw new Exception("Button is covered by another guest window");
    var inputs=new[]{new Input{Mouse=new MouseInput{Flags=2}},new Input{Mouse=new MouseInput{Flags=4}}};
    if(SendInput(2,inputs,Marshal.SizeOf(typeof(Input)))!=2)throw new Exception("Guest input was not delivered");
  }
  public static void PressPoint(IntPtr root,int x,int y) {
    SetForegroundWindow(root);
    if(!SetCursorPos(x,y))throw new Exception("Cannot position guest cursor");
    if(GetAncestor(WindowFromPoint(new Point{X=x,Y=y}),2)!=root)throw new Exception("Guest application is covered");
    var inputs=new[]{new Input{Mouse=new MouseInput{Flags=2}},new Input{Mouse=new MouseInput{Flags=4}}};
    if(SendInput(2,inputs,Marshal.SizeOf(typeof(Input)))!=2)throw new Exception("Guest input was not delivered");
  }
}
'@
[WizardNative]::SetProcessDPIAware() | Out-Null
function Await([scriptblock]$Condition, [string]$Description, [int]$Seconds = 300) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do { $value = & $Condition; if ($value) { return $value }; Start-Sleep -Milliseconds 150 } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out: $Description"
}
function Click([IntPtr]$Window, [int]$Id) {
    $button = [WizardNative]::GetDlgItem($Window, $Id)
    if ($button -eq [IntPtr]::Zero -or -not [WizardNative]::IsWindowEnabled($button)) { throw "Button $Id unavailable" }
    [WizardNative]::SetForegroundWindow($Window) | Out-Null
    # Use real input inside the disposable guest. Synchronous BM_CLICK blocks
    # on nsDialogs' modal loop, and posted BM_CLICK can be ignored on its exit.
    [WizardNative]::PressButton($button)
}
function Shot([IntPtr]$Window, [string]$Name) {
    $rect = New-Object WizardNative+Rect
    [WizardNative]::GetWindowRect($Window, [ref]$rect) | Out-Null
    $bitmap = New-Object Drawing.Bitmap(($rect.R-$rect.L), ($rect.B-$rect.T))
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $dc = $graphics.GetHdc()
    try { if (-not [WizardNative]::PrintWindow($Window, $dc, 2)) { throw 'Window capture failed' } }
    finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    try { $bitmap.Save((Join-Path $evidence "$Name.png"), [Drawing.Imaging.ImageFormat]::Png) } finally { $bitmap.Dispose() }
}
function Control([IntPtr]$Window, [string]$Name) {
    return Await { $h=[WizardNative]::Child($Window,$Name); if($h -ne [IntPtr]::Zero){$h} } "control $Name"
}
function SetChecked([IntPtr]$Window, [string]$Name, [bool]$Expected) {
    $box = Control $Window $Name
    $checked = [WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -eq 1
    if ($checked -ne $Expected) {
        [WizardNative]::SetForegroundWindow($Window) | Out-Null
        [WizardNative]::PressButton($box)
        Await { ([WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -eq 1) -eq $Expected } "checkbox $Name changes" | Out-Null
    }
    if (([WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -eq 1) -ne $Expected) { throw "Checkbox failed: $Name" }
}
function Accessible([IntPtr]$Window, [string]$Name, [string]$ControlType = '') {
    return Await {
        $root=[Windows.Automation.AutomationElement]::FromHandle($Window)
        $root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
            Where-Object { ([string]$_.Current.Name).Trim() -eq $Name -and
                (-not $ControlType -or $_.Current.ControlType.ProgrammaticName -eq $ControlType) } | Select-Object -First 1
    } "accessible control $Name"
}
function InvokeAccessible([IntPtr]$Window, [string]$Name) {
    $element=Accessible $Window $Name
    $bounds=$element.Current.BoundingRectangle
    [WizardNative]::PressPoint($Window,[int]($bounds.X+$bounds.Width/2),[int]($bounds.Y+$bounds.Height/2))
}
function ApplicationProcess {
    return Await {
        Get-Process ARCONTE -ErrorAction SilentlyContinue | Where-Object { [WizardNative]::Window($_.Id) -ne [IntPtr]::Zero } | Select-Object -First 1
    } 'installed application process'
}
function SummaryDatabaseState {
    $root = Join-Path $env:LOCALAPPDATA 'ARCONTE/state'
    $files = foreach ($file in @('arconte.sqlite','arconte.sqlite-wal','arconte.sqlite-shm','.arconte-data-root')) {
        $path = Join-Path $root $file
        $present = Test-Path -LiteralPath $path
        if ($present -and -not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Expected a database-family file: $path" }
        [ordered]@{name=$file;present=$present;sha256=$(if($present){(Get-FileHash -LiteralPath $path).Hash}else{$null})}
    }
    [ordered]@{files=@($files)} | ConvertTo-Json -Depth 4 -Compress
}
function CheckSummary([IntPtr]$Window, [string]$Destination, [bool[]]$Selection, [string]$DatabaseBefore) {
    Control $Window 'Todo listo para instalar' | Out-Null
    Control $Window 'Instalar para' | Out-Null
    Control $Window ($env:USERNAME + ' · usuario actual') | Out-Null
    $shortcuts = if ($Selection[0] -and $Selection[1]) { 'Escritorio y menú Inicio' }
        elseif ($Selection[0]) { 'Solo en el escritorio' }
        elseif ($Selection[1]) { 'Solo en el menú Inicio' }
        else { 'Ninguno' }
    Control $Window $shortcuts | Out-Null
    Await {
        $summaryRoot = [Windows.Automation.AutomationElement]::FromHandle($Window)
        foreach ($element in $summaryRoot.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)) {
            if ($element.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) { continue }
            try {
                $pattern = $element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
                if ($pattern.Current.IsReadOnly -and $pattern.Current.Value -eq $Destination) { return $true }
            } catch { continue }
        }
    } 'summary contains the complete real destination in a read-only field' | Out-Null
    if ((Test-Path -LiteralPath $Destination) -or (Test-Path -LiteralPath $installKey) -or
        (Test-Path -LiteralPath $uninstallKey) -or @($links | Where-Object {Test-Path -LiteralPath $_}).Count) {
        throw 'An installation target was created before the person confirmed the summary.'
    }
    if ((SummaryDatabaseState) -ne $DatabaseBefore) { throw 'The database family changed before confirming the summary.' }
}
$results = New-Object Collections.Generic.List[object]
$runTag=[guid]::NewGuid().ToString('N').Substring(0,8)
$report = [ordered]@{ status='running'; stage='starting'; standardUser=$true; installerSha256=(Get-FileHash -LiteralPath $setup).Hash; requestedScenario=$Scenario; expectedCases=@(); completedCases=@(); scenarios=$results; error=$null }
function ProgressReport([string]$Stage) {
    $report.stage=$Stage
    $report.completedCases=@($results | ForEach-Object {$_.name})
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8
}
try {
    $cases=@(
        @{name='default-00';selection=@($false,$false);defaultPath=$true;userFiles=$false},
        @{name='default-repeat-00';selection=@($false,$false);defaultPath=$true;userFiles=$false},
        @{name='custom-10';selection=@($true,$false);defaultPath=$false;userFiles=$false},
        @{name='custom-01';selection=@($false,$true);defaultPath=$false;userFiles=$false},
        @{name='custom-11-preserve';selection=@($true,$true);defaultPath=$false;userFiles=$true}
    )
    if ($Scenario -ne 'All') { $cases = @($cases | Where-Object name -eq $Scenario) }
    if (-not $cases.Count) { throw 'The requested scenario set is empty.' }
    $report.expectedCases=@($cases | ForEach-Object {$_.name})
    foreach ($case in $cases) {
        $selection=$case.selection
        $name=$case.name
        if($case.defaultPath){
            $root=Join-Path $env:LOCALAPPDATA 'Programs'
            $destination=Join-Path $root 'ARCONTE'
        }else{
            $root = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('wizard-prueba-'+[guid]::NewGuid()))).FullName
            $destination = Join-Path $root 'Instalacion-á ARCONTE'
        }
        if(Test-Path -LiteralPath $destination){throw "Destination must not exist: $destination"}
        $summaryDataBefore=SummaryDatabaseState
        ProgressReport "$name/welcome"
        $process = Start-Process -FilePath $setup -PassThru
        $window = Await { $h=[WizardNative]::Window($process.Id);if($h -ne [IntPtr]::Zero){$h} } 'wizard window'
        Control $window 'Siguiente >' | Out-Null
        Shot $window "$name-welcome"
        Click $window 1
        $edit = Await { $h=[WizardNative]::Descendant($window,1019); if($h -ne [IntPtr]::Zero){$h} } 'directory page'
        if($case.defaultPath){
            if([IO.Path]::GetFullPath([WizardNative]::ControlText($edit)) -ne [IO.Path]::GetFullPath($destination)){throw 'Unexpected default install location'}
        }else{
            [WizardNative]::SendMessage($edit,0xC,[IntPtr]::Zero,$destination) | Out-Null
        }
        Shot $window "$name-directory"
        Click $window 1
        SetChecked $window 'Crear acceso en el escritorio' $selection[0]
        SetChecked $window 'Crear acceso en el menú Inicio' $selection[1]
        Click $window 3
        Control $window 'Siguiente >' | Out-Null
        Click $window 1
        foreach($pair in @(@('Crear acceso en el escritorio',$selection[0]),@('Crear acceso en el menú Inicio',$selection[1]))) {
            $box=Control $window $pair[0]
            if (([WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -eq 1) -ne $pair[1]) { throw 'Back navigation lost a shortcut preference' }
        }
        Shot $window "$name-back-preserved"
        ProgressReport "$name/summary"
        Click $window 1
        CheckSummary $window $destination $selection $summaryDataBefore
        Shot $window "$name-summary"
        Click $window 3
        foreach($pair in @(@('Crear acceso en el escritorio',$selection[0]),@('Crear acceso en el menú Inicio',$selection[1]))) {
            $box=Control $window $pair[0]
            if (([WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -eq 1) -ne $pair[1]) { throw 'Back from summary lost a shortcut preference' }
        }
        Click $window 1
        CheckSummary $window $destination $selection $summaryDataBefore
        ProgressReport "$name/installing"
        Click $window 1
        Control $window 'Terminar' | Out-Null
        Shot $window "$name-finished"
        $launchFromWizard=-not ($selection[0] -or $selection[1])
        SetChecked $window 'Ejecutar ARCONTE' $launchFromWizard
        Click $window 1
        Await { $process.Refresh(); $process.HasExited } 'installer exit' | Out-Null
        if ($process.ExitCode -ne 0) { throw 'Installer exited unsuccessfully' }
        $registered = Get-ItemPropertyValue -LiteralPath $installKey -Name InstallLocation
        if ([IO.Path]::GetFullPath($registered) -ne [IO.Path]::GetFullPath($destination)) { throw 'Unexpected install location' }
        for($i=0;$i -lt 2;$i++){ if((Test-Path -LiteralPath $links[$i]) -ne $selection[$i]){throw "Wrong shortcut state: $i"} }
        $executable = Join-Path $destination 'ARCONTE.exe'
        if (-not (Test-Path -LiteralPath $executable)) { throw 'Application missing' }
        ProgressReport "$name/opening"
        if (-not $launchFromWizard) {
            $shortcut=if($selection[0]){$links[0]}else{$links[1]}
            Start-Process -FilePath $shortcut
        }
        $appProcess = ApplicationProcess
        $appWindow = Await { $h=[WizardNative]::Window($appProcess.Id);if($h -ne [IntPtr]::Zero){$h} } 'installed application window'
        Start-Sleep -Seconds 2
        Shot $appWindow "$name-application"
        Accessible $appWindow 'Tu espacio de trabajo' | Out-Null
        # A small native work area starts with Entorno closed. Open it only then.
        $automationRoot=[Windows.Automation.AutomationElement]::FromHandle($appWindow)
        $contextHeading=$automationRoot.FindFirst([Windows.Automation.TreeScope]::Descendants,
            (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'Clientes de agentes')))
        if (-not $contextHeading) { InvokeAccessible $appWindow 'Entorno' }
        Accessible $appWindow 'Clientes de agentes' | Out-Null
        # The legacy and approved visual layouts order the same status/detail
        # differently. Check the provider's meaning within its own list item.
        foreach($provider in @('Codex','Claude Code','Gemini CLI')) {
            Await {
                $automationRoot=[Windows.Automation.AutomationElement]::FromHandle($appWindow)
                $automationRoot.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
                    Where-Object {
                        $name=[string]$_.Current.Name
                        $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem -and
                            $name.StartsWith($provider,[StringComparison]::Ordinal) -and
                            $name.Contains('Ejecutable sin localizar') -and $name.Contains('Sin detectar')
                    } | Select-Object -First 1
            } "unavailable provider $provider" | Out-Null
        }
        InvokeAccessible $appWindow 'Abrir tareas'
        # Unique across runs so a task from a previous installation cannot
        # satisfy the save/reopen assertion.
        $taskTitle="Prueba limpia $name $runTag"
        $titleField=Accessible $appWindow 'Título' 'ControlType.Edit'
        $titleField.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($taskTitle)
        InvokeAccessible $appWindow 'Guardar tarea'
        Accessible $appWindow $taskTitle | Out-Null
        $database=Join-Path $env:LOCALAPPDATA 'ARCONTE/state/arconte.sqlite'
        Await { Test-Path -LiteralPath $database } 'local database' | Out-Null
        $appProcess.CloseMainWindow() | Out-Null
        Await { $appProcess.Refresh(); $appProcess.HasExited } 'application closes' | Out-Null
        Start-Process -FilePath $executable
        $appProcess=ApplicationProcess
        $appWindow=[WizardNative]::Window($appProcess.Id)
        InvokeAccessible $appWindow 'Abrir tareas'
        Accessible $appWindow $taskTitle | Out-Null
        Shot $appWindow "$name-persisted-task"
        $appProcess.CloseMainWindow() | Out-Null
        Await { $appProcess.Refresh(); $appProcess.HasExited } 'reopened application closes' | Out-Null
        $hashBefore=(Get-FileHash -LiteralPath $database).Hash
        # Deliberately place user files in both the root and a packaged subfolder.
        $sentinels=@()
        if($case.userFiles){$sentinels=@((Join-Path $destination 'mi-proyecto.txt'),(Join-Path $destination 'resources/mi-documento.txt'))}
        foreach($sentinel in $sentinels){ [IO.File]::WriteAllText($sentinel,'Synthetic user file - preserve on uninstall') }
        $actual=(Resolve-Path -LiteralPath $destination).Path
        if ($actual -ne $destination -or (Split-Path -Parent $actual) -ne $root -or
            (Get-ChildItem -LiteralPath $actual -Force -Recurse -Attributes ReparsePoint)) { throw 'Unsafe uninstall target' }
        ProgressReport "$name/uninstalling"
        $remove=Start-Process -FilePath (Join-Path $actual 'Uninstall ARCONTE.exe') -ArgumentList '/S --currentuser' -WindowStyle Hidden -Wait -PassThru
        Await { -not (Test-Path -LiteralPath $executable) -and -not (Test-Path -LiteralPath $installKey) } 'application removed' | Out-Null
        if ($remove.ExitCode -ne 0 -or (Test-Path -LiteralPath $installKey) -or (Test-Path -LiteralPath $uninstallKey) -or
            @($links | Where-Object {Test-Path -LiteralPath $_}).Count) { throw 'Uninstall left registration or shortcuts' }
        foreach($sentinel in $sentinels){ if([IO.File]::ReadAllText($sentinel) -ne 'Synthetic user file - preserve on uninstall'){throw 'User file changed'} }
        if(-not $case.userFiles){Await {-not(Test-Path -LiteralPath $destination)} 'empty installation directory removed' | Out-Null}
        if((Get-FileHash -LiteralPath $database).Hash -ne $hashBefore){throw 'Database changed during uninstall'}
        $results.Add([ordered]@{name=$name;passed=$true;defaultPath=$case.defaultPath;backPreserved=$true;summaryMatchesChoices=$true;summaryBackPreserved=$true;summaryPreservesInstallTargets=$true;summaryPreservesDatabaseFamily=$true;databaseBeforeSummary=($summaryDataBefore | ConvertFrom-Json);appOpened=$true;openedFromWizard=$launchFromWizard;openedFromShortcut=(-not $launchFromWizard);taskPersisted=$true;optionalToolsAbsent=$true;userFilesPreserved=$case.userFiles;emptyDirectoryRemoved=(-not $case.userFiles);databasePreserved=$true})
        ProgressReport "$name/complete"
    }
    if ($results.Count -ne $cases.Count -or (($report.completedCases -join '|') -ne ($report.expectedCases -join '|'))) { throw 'The scenario set is incomplete.' }
    $report.status='passed'
} catch { $report.status='failed'; $report.error=$_.Exception.Message; throw }
finally { $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8 }
