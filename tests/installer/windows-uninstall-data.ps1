param(
 [Parameter(Mandatory)][string]$Installer,
 [Parameter(Mandatory)][string]$ExpectedInstallerSha256,
 [Parameter(Mandatory)][string]$ExpectedVersion,
 [Parameter(Mandatory)][string]$EvidenceDirectory
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
throw 'Ejemplo inactivo. Se requiere un laboratorio asignado y autorizado.'
if($env:COMPUTERNAME -ne 'LAB-EJEMPLO' -or $env:USERNAME -ne 'qa-demo'){throw 'Disposable LAB-EJEMPLO standard account only'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Standard account required'}
$sessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId
if($sessionId -eq 0 -or -not (Get-Process explorer -ErrorAction SilentlyContinue|Where-Object SessionId -eq $sessionId)){throw 'Sign in first'}
$setup=(Resolve-Path -LiteralPath $Installer).Path
if((Get-FileHash -LiteralPath $setup).Hash -ne $ExpectedInstallerSha256){throw 'Wrong installer'}
$key='HKCU:\Software\6ab8e295-cdd8-5a3b-972c-f708a253222d'
$uninstallKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\6ab8e295-cdd8-5a3b-972c-f708a253222d'
if((Test-Path $key) -or (Test-Path ($key+'-update')) -or (Get-Process ARCONTE -ErrorAction SilentlyContinue)){throw 'Installation identity must be unused'}
if(Test-Path -LiteralPath $EvidenceDirectory){throw 'Use fresh evidence directory'}
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$labTemp=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Temp'))
$root=(New-Item -ItemType Directory -Path (Join-Path $labTemp ('arconte-data-'+[guid]::NewGuid()))).FullName
$destination=Join-Path $root 'Application'
$state=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'ARCONTE\state'))
$original=Join-Path $root 'original-state'
$cache=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'arconte-updater\installer.exe'))
$originalCache=Join-Path $root 'original-installer-cache.exe'
$database=Join-Path $state 'arconte.sqlite'
$marker=Join-Path $state '.arconte-data-root'
$phrase='--arconte-delete-data=eliminar-mis-datos-de-arconte'
$checkbox='Eliminar la base de Tareas'
$results=New-Object Collections.Generic.List[object]
$report=[ordered]@{status='running';stage='starting';installerSha256=$ExpectedInstallerSha256;version=$ExpectedVersion;root=$root;originalState=$original;originalCache=$originalCache;originalStateRestored=$false;originalCacheRestored=$false;scenarios=$results;error=$null}
function Save([string]$Stage){$report.stage=$Stage;$report|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $evidence 'results.json') -Encoding UTF8}
function Assert([bool]$Condition,[string]$Message){if(-not $Condition){throw $Message}}
function Plain([string]$Path){
 for($p=[IO.Path]::GetFullPath($Path);$p;$p=Split-Path -Parent $p){
  if(Test-Path -LiteralPath $p){if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw ('Linked path: '+$p)}}
  if([IO.Path]::GetPathRoot($p) -eq $p){break}
 }
}
function Inventory([string]$Path){
 if(-not (Test-Path -LiteralPath $Path)){return '<absent>'}
 Plain $Path
 $entries=@(Get-ChildItem -LiteralPath $Path -Force -Recurse)
 if($entries|Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}){throw 'Unexpected link in lab data'}
 @($entries|Where-Object {-not $_.PSIsContainer}|Sort-Object FullName|ForEach-Object {$_.FullName.Substring($Path.Length)+':'+(HashLong $_.FullName)}) -join "`n"
}
function HashLong([string]$Path){
 $stream=[IO.File]::OpenRead(('\\?\'+[IO.Path]::GetFullPath($Path)))
 $sha=[Security.Cryptography.SHA256]::Create()
 try{[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','')}finally{$stream.Dispose();$sha.Dispose()}
}
function Run([string]$File,[string]$Arguments){
 $p=Start-Process -FilePath $File -ArgumentList $Arguments -PassThru -WindowStyle Hidden
 $null=$p.Handle
 if(-not $p.WaitForExit(300000)){throw 'Process remains running; inspect before retry'}
 $p.Refresh();$p.ExitCode
}
function Install {
 Assert (-not (Test-Path $key)) 'Identity occupied'
 Assert ((Run $setup ('/S --currentuser /D='+$destination)) -eq 0) 'Installation failed'
 Assert ((Get-ItemPropertyValue $key InstallLocation) -eq $destination) 'Wrong destination'
 Assert ((Get-ItemPropertyValue $uninstallKey DisplayVersion) -eq $ExpectedVersion) 'Wrong version'
}
function UninstallerCopy([string]$Name){
 $copy=Join-Path $root ($Name+'-uninstall.exe')
 Assert (-not (Test-Path -LiteralPath $copy)) 'Uninstaller copy already exists'
 Copy-Item -LiteralPath (Join-Path $destination 'Uninstall ARCONTE.exe') -Destination $copy
 $copy
}
function Removed {
 Assert (-not (Test-Path $key) -and -not (Test-Path $uninstallKey)) 'Registration remains'
 Assert (-not (Test-Path -LiteralPath $destination)) 'Application files remain'
}
function Passed([string]$Name){$results.Add([ordered]@{name=$Name;passed=$true});Save $Name}
function RetireState([string]$Name){
 Assert ((Split-Path -Parent $root) -eq $labTemp) 'Test root outside laboratory TEMP'
 $target=[IO.Path]::GetFullPath((Join-Path $root $Name))
 Assert ($target.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) 'State archive outside test root'
 Assert ($state -eq [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'ARCONTE\state'))) 'Unexpected state location'
 Assert (-not (Test-Path -LiteralPath $target)) 'Archive already exists'
 Plain $state;Plain $target
 if(Test-Path -LiteralPath $state){Move-Item -LiteralPath $state -Destination $target}
}
function FreshData([string]$Case){
 RetireState ($Case+'-previous-state')
 Copy-Item -LiteralPath (Join-Path $evidence 'fixture-state') -Destination $state -Recurse
 New-Item -ItemType Directory -Path (Join-Path $state 'Cache\mi-proyecto') -Force|Out-Null
 [IO.File]::WriteAllText((Join-Path $state 'Cache\mi-proyecto\source.txt'),'Synthetic foreign project - preserve')
 [IO.File]::WriteAllText((Join-Path $state 'foreign.txt'),'Synthetic foreign file - preserve')
}
function AssertForeign {
 Assert ([IO.File]::ReadAllText((Join-Path $state 'Cache\mi-proyecto\source.txt')) -eq 'Synthetic foreign project - preserve') 'Foreign project changed'
 Assert ([IO.File]::ReadAllText((Join-Path $state 'foreign.txt')) -eq 'Synthetic foreign file - preserve') 'Foreign file changed'
}
function WithoutDatabase([string]$Inventory){
 @($Inventory -split "`n"|Where-Object {$_ -notmatch '^\\arconte\.sqlite(?:-wal|-shm|-journal)?:[0-9A-F]{64}$'}) -join "`n"
}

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

function VisibleStart([string]$Name){
 $copy=UninstallerCopy $Name
 $p=Start-Process -FilePath $copy -ArgumentList ('_?='+$destination) -PassThru
 $null=$p.Handle
 $h=Await { $w=[WizardNative]::Window($p.Id);if($w -ne [IntPtr]::Zero){$w} } 'uninstaller welcome'
 Shot $h ($Name+'-welcome')
 Click $h 1
 $box=Control $h $checkbox
 Assert (([WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32()) -eq 0) 'Data deletion selected by default'
 Shot $h ($Name+'-data-unchecked')
 [pscustomobject]@{Process=$p;Window=$h}
}
function VisibleFinish($Ui,[string]$Name){
 Await { -not (Test-Path $key) } 'uninstaller removes registration'|Out-Null
 Await { [WizardNative]::IsWindowEnabled([WizardNative]::GetDlgItem($Ui.Window,1)) } 'finish button enabled'|Out-Null
 Shot $Ui.Window ($Name+'-finished')
 Click $Ui.Window 1
 Await { $Ui.Process.Refresh();$Ui.Process.HasExited } 'uninstaller closes'|Out-Null
 Assert ($Ui.Process.ExitCode -eq 0) 'Visible uninstall did not succeed'
 Removed
}
try {
 Save 'preserving-original-state'
 Plain $state;Plain $root;Plain $cache;Plain $originalCache
 $originalInventory=Inventory $state
 $report['originalInventory']=$originalInventory
 RetireState 'original-state'
 $cacheHash=$null
 if(Test-Path -LiteralPath $cache){
  Assert (-not (Get-Item -LiteralPath $cache).PSIsContainer) 'Installer cache is not a file'
  $cacheHash=(Get-FileHash -LiteralPath $cache).Hash
  $report['originalCacheSha256']=$cacheHash
  Assert ((Split-Path -Parent $originalCache) -eq $root) 'Backup outside lab root'
  Move-Item -LiteralPath $cache -Destination $originalCache
 }
 Install
 Assert (-not (Test-Path -LiteralPath $cache)) 'Installer duplicated itself in cache'
 Save 'creating-owned-data-with-application'
 Start-Process -FilePath (Join-Path $destination 'ARCONTE.exe')|Out-Null
 $appProcess=ApplicationProcess
 $appWindow=[WizardNative]::Window($appProcess.Id)
 InvokeAccessible $appWindow 'Abrir tareas'
 $title='Prueba consentimiento '+[guid]::NewGuid().ToString('N').Substring(0,8)
 $field=Accessible $appWindow 'Título' 'ControlType.Edit'
 $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($title)
 InvokeAccessible $appWindow 'Guardar tarea'
 Accessible $appWindow $title|Out-Null
 Shot $appWindow 'owned-data-created'
 $appProcess.CloseMainWindow()|Out-Null
 Await {$appProcess.Refresh();$appProcess.HasExited} 'application closes'|Out-Null
 $bytes=[IO.File]::ReadAllBytes($database)
 Assert ([Text.Encoding]::ASCII.GetString($bytes,68,4) -eq 'ARCO') 'Application did not mark SQLite'
 Assert ([IO.File]::ReadAllText($marker) -ceq "ARCONTE data root 1`r`n") 'Application did not mark its default root'
 Copy-Item -LiteralPath $database -Destination (Join-Path $evidence 'fixture.sqlite')
 Copy-Item -LiteralPath $marker -Destination (Join-Path $evidence 'fixture-marker')
 Copy-Item -LiteralPath $state -Destination (Join-Path $evidence 'fixture-state') -Recurse
 Passed 'real-app-creates-marked-data-and-no-installer-cache'

 Save 'visible-default-keeps-data'
 $before=Inventory $state
 $ui=VisibleStart 'default'
 Click $ui.Window 1
 VisibleFinish $ui 'default'
 Assert ((Inventory $state) -eq $before) 'Default uninstall changed data or Chromium profile'
 Passed 'visible-default-keeps-all-data'

 FreshData 'consent'
 Install
 $before=Inventory $state
 $ui=VisibleStart 'consent'
 SetChecked $ui.Window $checkbox $true
 Click $ui.Window 1
 $confirm=Await {
  $w=[WizardNative]::Window($ui.Process.Id)
  if($w -ne [IntPtr]::Zero -and [WizardNative]::IsWindowVisible([WizardNative]::GetDlgItem($w,7))){$w}
 } 'explicit deletion confirmation'
 Assert (([WizardNative]::SendMessage($confirm,0x400,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -band 0xFFFF) -eq 7) 'Confirmation does not default to No'
 Shot $confirm 'consent-confirmation'
 Click $confirm 7
 $box=Control $ui.Window $checkbox
 Await { [WizardNative]::SendMessage($box,0xF0,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -eq 0 } 'No clears consent after the dialog processes input'|Out-Null
 Assert ((Inventory $state) -eq $before -and (Test-Path $key)) 'Declining consent changed state'
 Shot $ui.Window 'consent-declined'
 Passed 'visible-No-clears-consent-and-keeps-everything'
 SetChecked $ui.Window $checkbox $true
 Click $ui.Window 1
 $confirm=Await {
  $w=[WizardNative]::Window($ui.Process.Id)
  if($w -ne [IntPtr]::Zero -and [WizardNative]::IsWindowVisible([WizardNative]::GetDlgItem($w,6))){$w}
 } 'second explicit deletion confirmation'
 Click $confirm 6
 VisibleFinish $ui 'consent'
 Assert (-not (Test-Path -LiteralPath $database)) 'Confirmed task data was not removed'
 Assert ((Inventory $state) -eq (WithoutDatabase $before)) 'Confirmed deletion changed something besides database files'
 AssertForeign
 Passed 'visible-Yes-removes-only-owned-data'

 FreshData 'silent'
 Install
 $before=Inventory $state
 $copy=UninstallerCopy 'silent-default'
 Assert ((Run $copy ('/S _?='+$destination)) -eq 0) 'Silent default uninstall failed'
 Removed
 Assert ((Inventory $state) -eq $before) 'Silent default changed recognised data'
 Passed 'silent-default-keeps-all-recognised-data'
 Install
 foreach($flag in @('--arconte-delete-data=si','--delete-app-data')){
  $copy=UninstallerCopy ('invalid-'+$results.Count)
  Assert ((Run $copy ('/S '+$flag+' _?='+$destination)) -eq 2) 'Invalid consent did not stop uninstall'
  Assert ((Test-Path $key) -and (Inventory $state) -eq $before -and (Test-Path (Join-Path $destination 'ARCONTE.exe'))) 'Invalid consent changed state'
  Passed ('invalid-consent-keeps-all-'+$flag)
 }
 $copy=UninstallerCopy 'locked'
 $locked=$null
 try {
  $locked=[IO.File]::Open($database,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read)
  Assert ((Run $copy ('/S '+$phrase+' _?='+$destination)) -eq 2) 'Locked data did not stop uninstall'
 }finally{if($locked){$locked.Dispose()}}
 Assert ((Inventory $state) -eq $before -and (Test-Path (Join-Path $destination 'ARCONTE.exe'))) 'Locked preflight changed files'
 Passed 'locked-data-keeps-app-and-data'
 Assert ((Run $copy ('/S '+$phrase+' _?='+$destination)) -eq 0) 'Explicit retry failed'
 Removed;AssertForeign
 Assert (-not (Test-Path -LiteralPath $database)) 'Silent deletion left database'
 Assert ((Inventory $state) -eq (WithoutDatabase $before)) 'Silent deletion changed something besides database files'
 Passed 'explicit-silent-retry-removes-only-owned-data'

 FreshData 'unknown-sidecar'
 [IO.File]::WriteAllText(($database+'-shm'),'Synthetic foreign notes, not SQLite shared memory')
 $before=Inventory $state
 Install
 $copy=UninstallerCopy 'unknown-sidecar'
 Assert ((Run $copy ('/S '+$phrase+' _?='+$destination)) -eq 3) 'Unknown sidecar was not reported'
 Removed
 Assert ((Inventory $state) -eq $before) 'Unknown sidecar group was changed'
 Passed 'foreign-sidecar-keeps-whole-database-group'

 Save 'preserving-preexisting-installer-cache'
 Assert (-not (Test-Path -LiteralPath $cache)) 'Unexpected installer cache appeared'
 New-Item -ItemType Directory -Path (Split-Path -Parent $cache) -Force|Out-Null
 [IO.File]::WriteAllText($cache,'Synthetic unowned installer.exe; preserve this exact file.')
 $sentinel=(Get-FileHash -LiteralPath $cache).Hash
 Install
 Assert ((Get-FileHash -LiteralPath $cache).Hash -eq $sentinel) 'Install replaced unowned cache file'
 $copy=UninstallerCopy 'cache'
 Assert ((Run $copy ('/S _?='+$destination)) -eq 0) 'Cache case uninstall failed'
 Removed
 Assert ((Get-FileHash -LiteralPath $cache).Hash -eq $sentinel) 'Uninstall changed unowned cache file'
 Move-Item -LiteralPath $cache -Destination (Join-Path $root 'synthetic-installer-cache.txt')
 Passed 'preexisting-installer-cache-preserved'

 Save 'restoring-original-state'
 Assert (-not (Get-Process ARCONTE -ErrorAction SilentlyContinue)) 'Application still running'
 RetireState 'last-test-state'
 if(Test-Path -LiteralPath $original){
  Assert ((Split-Path -Parent $original) -eq $root -and -not (Test-Path -LiteralPath $state)) 'Unsafe state restoration'
  Plain $original;Plain $state
  Move-Item -LiteralPath $original -Destination $state
 }
 Assert ((Inventory $state) -eq $originalInventory) 'Original lab data did not return intact'
 $report.originalStateRestored=$true
 if($cacheHash){
  Assert (-not (Test-Path -LiteralPath $cache) -and (Get-FileHash -LiteralPath $originalCache).Hash -eq $cacheHash) 'Unsafe cache restoration'
  Plain $cache;Plain $originalCache
  Move-Item -LiteralPath $originalCache -Destination $cache
  Assert ((Get-FileHash -LiteralPath $cache).Hash -eq $cacheHash) 'Original cache did not return intact'
 }
 $report.originalCacheRestored=$true
 $report.status='passed';Save 'completed'
}catch{
 $report.status='failed';$report.error=$_.Exception.Message;Save 'failed-preserved-for-inspection'
 # Keep both original and test state for inspection. Never recursively erase
 # data or launch a second uninstall as automatic cleanup after a failure.
 throw
}
