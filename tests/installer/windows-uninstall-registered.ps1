param(
 [string]$Installer,
 [string]$ExpectedInstallerSha256,
 [Parameter(Mandatory)][string]$ExpectedExeSha256,
 [Parameter(Mandatory)][string]$ExpectedVersion,
 [Parameter(Mandatory)][string]$EvidenceDirectory,
 [switch]$UseExistingLabInstallation
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Disposable standard-user VM only'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Standard account required'}
$sessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId
if($sessionId -eq 0 -or -not (Get-Process explorer -ErrorAction SilentlyContinue|Where-Object SessionId -eq $sessionId)){throw 'Interactive standard account required'}
if(Get-Process ARCONTE -ErrorAction SilentlyContinue){throw 'Close ARCONTE before this test'}
$key='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d'
$uninstallKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\6ab8e295-cdd8-5a3b-972c-f708a253222d'
if(Test-Path ($key+'-update')){throw 'Pending update'}
if(Test-Path -LiteralPath $EvidenceDirectory){throw 'Evidence already exists'}
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$report=[ordered]@{status='running';stage='preflight';version=$ExpectedVersion;error=$null}
function Save([string]$Stage){$report.stage=$Stage;$report|ConvertTo-Json -Depth 4|Set-Content (Join-Path $evidence 'results.json') -Encoding UTF8}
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


try {
 if(-not $UseExistingLabInstallation){
  if(Test-Path $key){throw 'Installation identity is occupied'}
  if(-not $Installer -or (Get-FileHash -LiteralPath $Installer).Hash -ne $ExpectedInstallerSha256){throw 'Wrong installer'}
  $root=Join-Path (Join-Path $env:LOCALAPPDATA 'Temp') ('arconte-registered-'+[guid]::NewGuid())
  New-Item -ItemType Directory -Path $root|Out-Null
  $target=Join-Path $root 'ARCONTE'
  $setup=Start-Process -FilePath $Installer -ArgumentList ('/S --currentuser /D='+$target) -PassThru -WindowStyle Hidden
  $null=$setup.Handle
  if(-not $setup.WaitForExit(300000)){throw 'Installer left running'}
  $setup.Refresh();if($setup.ExitCode -ne 0){throw 'Setup failed'}
  $report['installerSha256']=$ExpectedInstallerSha256
 }
 $destination=Get-ItemPropertyValue $key InstallLocation
 $registration=Get-ItemProperty $uninstallKey
 if($registration.DisplayVersion -ne $ExpectedVersion){throw 'Wrong installed version'}
 $labPrefix=(Join-Path $env:LOCALAPPDATA 'Temp\arconte-')
 if(-not [IO.Path]::GetFullPath($destination).StartsWith($labPrefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Installation outside synthetic lab'}
 if((Get-FileHash -LiteralPath (Join-Path $destination 'ARCONTE.exe')).Hash -ne $ExpectedExeSha256){throw 'Wrong installed executable'}
 $binary=Join-Path $destination 'Uninstall ARCONTE.exe'
 $expectedCommand='"'+$binary+'" /currentuser'
 if($registration.UninstallString -cne $expectedCommand){throw 'Unexpected registered command'}
 $database=Join-Path $env:LOCALAPPDATA 'ARCONTE\state\arconte.sqlite'
 $before=(Get-FileHash -LiteralPath $database).Hash
 $report['registeredCommand']=$expectedCommand
 $report['databaseBeforeSha256']=$before
 $report['uninstallerSha256']=(Get-FileHash -LiteralPath $binary).Hash
 Save 'launching-registered-command'
 # Exactly the visible registered command, without _?= or a manual copy.
 $launcher=Start-Process -FilePath $binary -ArgumentList '/currentuser' -PassThru
 $null=$launcher.Handle
 $ui=Await {
  Get-Process -ErrorAction SilentlyContinue|Where-Object {$_.SessionId -eq $sessionId -and $_.MainWindowTitle -eq 'Desinstalación de ARCONTE'}|Select-Object -First 1
 } 'ordinary uninstaller window'
 $null=$ui.Handle
 $window=Await {$h=[WizardNative]::Window($ui.Id);if($h -ne [IntPtr]::Zero){$h}} 'uninstaller handle'
 $childPath=(Get-CimInstance Win32_Process -Filter ('ProcessId='+$ui.Id)).ExecutablePath
 if($ui.Id -eq $launcher.Id -or $childPath -eq $binary){throw 'Did not exercise the ordinary temporary-copy handoff'}
 if((Get-FileHash -LiteralPath $childPath).Hash -ne $report.uninstallerSha256){throw 'Temporary child differs from installed uninstaller'}
 $report['launcherPid']=$launcher.Id;$report['childPid']=$ui.Id;$report['childPath']=$childPath
 Control $window 'Desinstalar ARCONTE' | Out-Null
 $report['welcomeTextVerified']=$true
 Shot $window 'welcome'
 Click $window 1
 $checkbox=Control $window 'Eliminar la base de Tareas'
 if([WizardNative]::SendMessage($checkbox,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -ne 0){throw 'Deletion selected by default'}
 Shot $window 'data-default-unchecked'
 Save 'uninstalling-with-data-preserved'
 Click $window 1
 Await {-not (Test-Path $key)} 'registration removed'|Out-Null
 Await {[WizardNative]::IsWindowEnabled([WizardNative]::GetDlgItem($window,1))} 'finish enabled'|Out-Null
 Control $window 'ARCONTE se ha desinstalado' | Out-Null
 $report['finishTextVerified']=$true
 Shot $window 'finished'
 Click $window 1
 Await {$ui.Refresh();$ui.HasExited} 'temporary child closes'|Out-Null
 Await {$launcher.Refresh();$launcher.HasExited} 'launcher closes'|Out-Null
 Await {-not (Test-Path -LiteralPath $binary)} 'original uninstaller removed'|Out-Null
 if((Test-Path $uninstallKey) -or (Test-Path (Join-Path $destination 'ARCONTE.exe'))){throw 'Installed application remains'}
 if((Get-FileHash -LiteralPath $database).Hash -ne $before){throw 'Normal registered uninstall changed database'}
 $report['launcherExit']=$launcher.ExitCode;$report['childExit']=$ui.ExitCode
 if($ui.ExitCode -ne 0){throw 'Uninstaller child failed'}
 $report['databasePreserved']=$true;$report['defaultUnchecked']=$true;$report['temporaryHandoffVerified']=$true
 $report.status='passed';Save 'completed'
} catch {$report.status='failed';$report.error=$_.Exception.Message;Save $report.stage;throw}
