param(
 [Parameter(Mandatory)][string]$ExpectedExeSha256,
 [Parameter(Mandatory)][string]$ExpectedVersion,
 [Parameter(Mandatory)][string]$Fixture,
 [Parameter(Mandatory)][string]$ExpectedFixtureSha256,
 [Parameter(Mandatory)][string]$EvidenceDirectory,
 [int]$Attempts = 5,
 [switch]$SkipBriefCase,
 [switch]$KeepLabFolders
)
# What the installed application does, with a window, when another program
# keeps the private copy its opener makes of a database without ARCONTE's mark.
# The application runs on a synthetic data folder (ARCONTE_DATA_DIR) and a
# temporary folder of its own, both under a new folder of this run. Those
# variables are given to the child only; this session's are not changed.
# The real data folder of the account is inventoried before and after.
# The clipboard of this guest is used (the window's "Copiar ruta" is pressed
# for real) and its text is put back at the end.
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
if($Attempts -lt 1 -or $Attempts -gt 10){throw 'Attempts must be 1 to 10'}
if(Test-Path -LiteralPath $EvidenceDirectory){throw 'Evidence already exists'}
$destination=Get-ItemPropertyValue $key InstallLocation
if((Get-ItemProperty $uninstallKey).DisplayVersion -ne $ExpectedVersion){throw 'Wrong installed version'}
$exe=Join-Path $destination 'ARCONTE.exe'
if((Get-FileHash -LiteralPath $exe).Hash -ne $ExpectedExeSha256){throw 'Wrong installed executable'}
if((Get-FileHash -LiteralPath $Fixture).Hash -ne $ExpectedFixtureSha256){throw 'Wrong fixture'}
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$report=[ordered]@{status='running';stage='preflight';version=$ExpectedVersion;exe=$exe;exeSha256=$ExpectedExeSha256;fixtureSha256=$ExpectedFixtureSha256;error=$null}
function Save([string]$Stage){$report.stage=$Stage;$report|ConvertTo-Json -Depth 8|Set-Content (Join-Path $evidence 'results.json') -Encoding UTF8}
Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public static class StartupNative {
  public delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] private static extern uint SendInput(uint count,Input[] inputs,int size);
  private struct Point { public int X,Y; }
  public struct MouseInput { public int X,Y; public uint Data,Flags,Time; public UIntPtr Extra; }
  public struct Input { public uint Type; public MouseInput Mouse; }
  public struct Rect { public int L,T,R,B; }
  public static string Text(IntPtr h) { var s=new StringBuilder(4096); GetWindowText(h,s,s.Capacity); return s.ToString(); }
  public static string ClassName(IntPtr h) { var s=new StringBuilder(256); GetClassName(h,s,s.Capacity); return s.ToString(); }
  public static IntPtr[] Windows(int pid) { var found=new List<IntPtr>(); EnumWindows((h,p)=>{uint id;GetWindowThreadProcessId(h,out id);if(id==pid&&IsWindowVisible(h)){found.Add(h);}return true;},IntPtr.Zero);return found.ToArray(); }
  public static void PressPoint(IntPtr root,int x,int y) {
    SetForegroundWindow(root);
    if(!SetCursorPos(x,y))throw new Exception("Cannot position guest cursor");
    if(GetAncestor(WindowFromPoint(new Point{X=x,Y=y}),2)!=root)throw new Exception("Guest dialog is covered");
    var inputs=new[]{new Input{Mouse=new MouseInput{Flags=2}},new Input{Mouse=new MouseInput{Flags=4}}};
    if(SendInput(2,inputs,Marshal.SizeOf(typeof(Input)))!=2)throw new Exception("Guest input was not delivered");
  }
  [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr h, ref Point p);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  // The inside of a window, where its page is drawn, in screen coordinates.
  public static Rect ClientBounds(IntPtr h) {
    Rect r; if(!GetClientRect(h,out r))throw new Exception("No client area");
    var origin=new Point{X=0,Y=0}; if(!ClientToScreen(h,ref origin))throw new Exception("No client origin");
    return new Rect{L=origin.X,T=origin.Y,R=origin.X+r.R,B=origin.Y+r.B};
  }
  // A key with a modifier, typed into the window that has the keyboard, which must be the one given.
  public static void Chord(IntPtr root,byte modifier,byte key) {
    SetForegroundWindow(root);
    if(GetForegroundWindow()!=root)throw new Exception("Guest window does not have the keyboard");
    keybd_event(modifier,0,0,UIntPtr.Zero); keybd_event(key,0,0,UIntPtr.Zero);
    keybd_event(key,0,2,UIntPtr.Zero); keybd_event(modifier,0,2,UIntPtr.Zero);
  }
}
// Stands in for a program that opens new files and does not let them be
// deleted meanwhile (a scanner, an indexer): waits on its own thread for the
// opener's private copy to appear in a folder, opens it for reading and holds
// it for a time, or until it is told to let go. The copy exists for about a
// millisecond, so the wait does not sleep.
public sealed class CopyHolder {
  public volatile string HeldPath;
  public volatile bool Released;
  public volatile string Failure;
  private readonly ManualResetEvent release=new ManualResetEvent(false);
  private volatile bool stop;
  private Thread thread;
  public static CopyHolder Start(string temp,int holdMs,int limitMs) {
    var holder=new CopyHolder();
    holder.thread=new Thread(()=>holder.Run(temp,holdMs,limitMs));
    holder.thread.IsBackground=true;
    holder.thread.Start();
    return holder;
  }
  private void Run(string temp,int holdMs,int limitMs) {
    try {
      DateTime deadline=DateTime.UtcNow.AddMilliseconds(limitMs);
      while(!stop&&DateTime.UtcNow<deadline) {
        string[] directories;
        try { directories=Directory.GetDirectories(temp,"arconte-db-check-*"); } catch(Exception) { continue; }
        foreach(string directory in directories) {
          string file=Path.Combine(directory,"copy.sqlite");
          if(!File.Exists(file))continue;
          FileStream handle;
          // Others may read and write it; nobody may delete it.
          try { handle=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite); } catch(Exception) { continue; }
          HeldPath=file;
          release.WaitOne(holdMs>0?holdMs:limitMs);
          handle.Dispose();
          Released=true;
          return;
        }
      }
    } catch(Exception error) { Failure=error.Message; }
  }
  public void Release() { release.Set(); }
  public void Stop() { stop=true; release.Set(); if(thread!=null)thread.Join(5000); }
}
'@
[StartupNative]::SetProcessDPIAware() | Out-Null
function Await([scriptblock]$Condition, [string]$Description, [int]$Seconds = 60) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do { $value = & $Condition; if ($value) { return $value }; Start-Sleep -Milliseconds 150 } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out: $Description"
}
function Shot([IntPtr]$Window, [string]$Name) {
    $rect = New-Object StartupNative+Rect
    [StartupNative]::GetWindowRect($Window, [ref]$rect) | Out-Null
    $bitmap = New-Object Drawing.Bitmap(($rect.R-$rect.L), ($rect.B-$rect.T))
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $dc = $graphics.GetHdc()
    try { if (-not [StartupNative]::PrintWindow($Window, $dc, 2)) { throw 'Window capture failed' } }
    finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    try { $bitmap.Save((Join-Path $evidence "$Name.png"), [Drawing.Imaging.ImageFormat]::Png) } finally { $bitmap.Dispose() }
}
# The whole primary screen, as the person sees it.
function ScreenShot([string]$Name) {
    $width=[StartupNative]::GetSystemMetrics(0);$height=[StartupNative]::GetSystemMetrics(1)
    $bitmap = New-Object Drawing.Bitmap($width, $height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen(0, 0, 0, 0, $bitmap.Size) } finally { $graphics.Dispose() }
    try { $bitmap.Save((Join-Path $evidence "$Name.png"), [Drawing.Imaging.ImageFormat]::Png) } finally { $bitmap.Dispose() }
}
function Sha([string]$Path){(Get-FileHash -LiteralPath $Path).Hash}
# Bytes 60-63 and 68-71 of a SQLite file: user_version and application_id.
function Header([string]$Path){
 $stream=[IO.File]::Open($Path,'Open','Read','ReadWrite')
 try{$bytes=New-Object byte[] 100;if($stream.Read($bytes,0,100) -ne 100){throw 'Short database header'}}finally{$stream.Dispose()}
 [ordered]@{magic=[Text.Encoding]::ASCII.GetString($bytes,0,15);userVersion=[int]$bytes[60]*16777216+[int]$bytes[61]*65536+[int]$bytes[62]*256+[int]$bytes[63];applicationId=('{0:X2}{1:X2}{2:X2}{3:X2}' -f $bytes[68],$bytes[69],$bytes[70],$bytes[71])}
}
# Names, sizes, modification times and file hashes; 'absent' when not there.
function Inventory([string]$Path){
 if(-not (Test-Path -LiteralPath $Path)){return 'absent'}
 $lines=Get-ChildItem -LiteralPath $Path -Recurse -Force|Sort-Object FullName|ForEach-Object{
  if($_.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link in lab profile'}
  $size='';$digest=''
  if(-not $_.PSIsContainer){
   $size=$_.Length
   $stream=[IO.File]::OpenRead(('\\?\'+[IO.Path]::GetFullPath($_.FullName)))
   $hasher=[Security.Cryptography.SHA256]::Create()
   try{$digest=[BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','')}
   finally{$stream.Dispose();$hasher.Dispose()}
  }
  $_.FullName.Substring($Path.Length)+'|'+$size+'|'+$_.LastWriteTimeUtc.Ticks+'|'+$digest}
 $text=($lines -join "`n")
 $sha=[Security.Cryptography.SHA256]::Create()
 try{([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))) -replace '-','')+' entries='+@($lines).Count}finally{$sha.Dispose()}
}
$labPrefix=Join-Path (Join-Path $env:LOCALAPPDATA 'Temp') 'arconte-startup-'
$labFolders=New-Object Collections.Generic.List[string]
$children=New-Object Collections.Generic.List[Diagnostics.Process]
$holders=New-Object Collections.Generic.List[CopyHolder]
function NewLab {
 $root=$labPrefix+[guid]::NewGuid()
 New-Item -ItemType Directory -Path $root|Out-Null
 $labFolders.Add($root)
 $data=(New-Item -ItemType Directory -Path (Join-Path $root 'data')).FullName
 $temp=(New-Item -ItemType Directory -Path (Join-Path $root 'tmp')).FullName
 $database=Join-Path $data 'arconte.sqlite'
 Copy-Item -LiteralPath $Fixture -Destination $database
 if((Sha $database) -ne $ExpectedFixtureSha256){throw 'Fixture copy differs'}
 [ordered]@{root=$root;data=$data;temp=$temp;database=$database;written=(Get-Item -LiteralPath $database).LastWriteTimeUtc.Ticks}
}
# The installed application, with the synthetic folders in its environment only.
function StartApplication($Lab){
 $info=New-Object Diagnostics.ProcessStartInfo
 $info.FileName=$exe;$info.WorkingDirectory=$destination;$info.UseShellExecute=$false
 $info.EnvironmentVariables['ARCONTE_DATA_DIR']=$Lab.data
 $info.EnvironmentVariables['TEMP']=$Lab.temp
 $info.EnvironmentVariables['TMP']=$Lab.temp
 if($info.EnvironmentVariables.ContainsKey('ELECTRON_RUN_AS_NODE')){$info.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')}
 $process=[Diagnostics.Process]::Start($info)
 $null=$process.Handle
 $children.Add($process)
 $process
}
# What the started process shows first: its window that says a copy was left behind, the
# system's message box, its main window, or nothing because it ended.
$noticeTitle='ARCONTE: no se abrió'
function FirstWindow([Diagnostics.Process]$Process){
 Await {
  $Process.Refresh()
  if($Process.HasExited){return [ordered]@{kind='exited'}}
  foreach($handle in [StartupNative]::Windows($Process.Id)){
   $class=[StartupNative]::ClassName($handle);$title=[StartupNative]::Text($handle)
   if($class -eq '#32770'){return [ordered]@{kind='dialog';handle=$handle;class=$class;title=$title}}
   if($title -ceq $noticeTitle){return [ordered]@{kind='notice';handle=$handle;class=$class;title=$title}}
   if($title -like '*ARCONTE*'){return [ordered]@{kind='window';handle=$handle;class=$class;title=$title}}
  }
 } 'notice, message box, main window or exit of the application' 120
}
function Box($Element){$b=$Element.Current.BoundingRectangle;[ordered]@{x=[int]$b.X;y=[int]$b.Y;width=[int]$b.Width;height=[int]$b.Height}}
function Within($Box,$Rect){$Box.x -ge $Rect.L -and $Box.y -ge $Rect.T -and ($Box.x+$Box.width) -le $Rect.R -and ($Box.y+$Box.height) -le $Rect.B}
# The element of the page of a window that is called exactly so, whatever kind of control
# it says it is, once it is on screen. Only what lies inside the page counts: the window's
# own frame has a button that is also called "Cerrar".
function Named([IntPtr]$Window,[string]$Name,[int]$Seconds=30){
 Await {
  $inner=[StartupNative]::ClientBounds($Window)
  $root=[Windows.Automation.AutomationElement]::FromHandle($Window)
  $condition=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,$Name)
  foreach($element in $root.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)){
   if(-not $element.Current.IsOffscreen -and -not $element.Current.BoundingRectangle.IsEmpty -and (Within (Box $element) $inner)){return $element}
  }
 } "element of the page named $Name" $Seconds
}
function PressElement([IntPtr]$Window,$Element){$b=Box $Element;[StartupNative]::PressPoint($Window,[int]($b.x+$b.width/2),[int]($b.y+$b.height/2))}
# The clipboard of this guest, set to something that is not the folder before each try.
function ClipboardSentinel{
 $value='arconte-vm-sentinel-'+[guid]::NewGuid()
 $deadline=[DateTime]::UtcNow.AddSeconds(10);$lastError=''
 do{
  try{
   Set-Clipboard -Value $value -ErrorAction Stop
   if((Get-Clipboard -Raw -ErrorAction Stop) -ceq $value){return $value}
  }catch{$lastError=$_.Exception.Message}
  Start-Sleep -Milliseconds 100
 }while([DateTime]::UtcNow -lt $deadline)
 throw "Clipboard sentinel could not be written and read back: $lastError"
}
function ClipboardBecomes([string]$Expected,[string]$Sentinel,[string]$What){
 $deadline=[DateTime]::UtcNow.AddSeconds(10)
 $seen=$Sentinel;$lastError=''
 do{
  try{
   $seen=Get-Clipboard -Raw -ErrorAction Stop
   if($seen -ceq $Expected){return $seen}
   $lastError=''
  }catch{$lastError=$_.Exception.Message}
  Start-Sleep -Milliseconds 100
 }while([DateTime]::UtcNow -lt $deadline)
 throw "After $What the clipboard did not hold the exact folder within 10 seconds. Last text: $seen. Last read error: $lastError"
}
function Elements([IntPtr]$Window){
 $root=[Windows.Automation.AutomationElement]::FromHandle($Window)
 foreach($element in $root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)){
  $bounds=$element.Current.BoundingRectangle
  $box=$null
  if(-not $bounds.IsEmpty){$box=[ordered]@{x=[int]$bounds.X;y=[int]$bounds.Y;width=[int]$bounds.Width;height=[int]$bounds.Height}}
  [ordered]@{name=[string]$element.Current.Name;type=$element.Current.ControlType.ProgrammaticName;id=[string]$element.Current.AutomationId;offscreen=[bool]$element.Current.IsOffscreen;bounds=$box}
 }
}
function StopOwnChild([Diagnostics.Process]$Process){
 $Process.Refresh()
 if(-not $Process.HasExited){try{$Process.Kill()}catch{};$Process.WaitForExit(15000)|Out-Null}
}
function CloseApplication([Diagnostics.Process]$Process){
 $Process.Refresh()
 if(-not $Process.HasExited){$Process.CloseMainWindow()|Out-Null}
 Await {$Process.Refresh();$Process.HasExited} 'application closes' 60|Out-Null
}

# ---------- The copy is kept by another program: the application must not open ----------
function PendingCase {
 for($attempt=1;$attempt -le $Attempts;$attempt++){
  $lab=NewLab
  $case=[ordered]@{attempt=$attempt;lab=$lab.root}
  $report['pending']=$case;Save "pending-attempt-$attempt"
  $holder=[CopyHolder]::Start($lab.temp,0,300000);$holders.Add($holder)
  $process=StartApplication $lab
  $first=FirstWindow $process
  $case['firstWindow']=$first.kind
  if($first.kind -eq 'window' -and -not $holder.HeldPath){
   # The stand-in missed the copy, which exists for about a millisecond: not a result. Close and try again.
   CloseApplication $process;$holder.Stop();$case['note']='stand-in missed the copy';continue
  }
  if($first.kind -eq 'dialog'){
   # The system's message box is what is shown only when the window could not be: it shortens the folder.
   Shot $first.handle 'pending-unexpected-message-box';ScreenShot 'pending-screen'
   throw 'The system message box appeared instead of the window where the folder can be read whole'
  }
  if($first.kind -ne 'notice'){throw "Expected the window of the notice, got: $($first.kind)"}
  if(-not $holder.HeldPath){throw 'The notice appeared although the stand-in holds no copy'}
  $dialog=$first.handle
  $copy=$holder.HeldPath;$copyFolder=Split-Path $copy
  $case['dialogTitle']=$first.title;$case['windowClass']=$first.class;$case['copyFolder']=$copyFolder
  $elements=Await {
   $found=@(Elements $dialog)
   if($found|Where-Object{$_.name -like '*ARCONTE no se abri*'}){,$found}
  } 'text of the notice' 30
  $case['elements']=$elements
  $text=(($elements|ForEach-Object{$_.name}) -join "`n") -replace "`r`n","`n"
  $text|Set-Content (Join-Path $evidence 'pending-dialog-text.txt') -Encoding UTF8
  $rect=New-Object StartupNative+Rect;[StartupNative]::GetWindowRect($dialog,[ref]$rect)|Out-Null
  $inner=[StartupNative]::ClientBounds($dialog)
  $case['dialogBounds']=[ordered]@{x=$rect.L;y=$rect.T;width=($rect.R-$rect.L);height=($rect.B-$rect.T)}
  $case['pageBounds']=[ordered]@{x=$inner.L;y=$inner.T;width=($inner.R-$inner.L);height=($inner.B-$inner.T)}
  $case['screen']=[ordered]@{width=[StartupNative]::GetSystemMetrics(0);height=[StartupNative]::GetSystemMetrics(1)}
  Shot $dialog 'pending-dialog'
  ScreenShot 'pending-screen'
  Save 'pending-dialog-captured'
  # What the notice says.
  foreach($expected in @(
    'ARCONTE no se abrió',
    'Puede estar abierta en otro programa o faltar permiso para eliminarla.',
    'La base original no se modificó.',
    'La copia temporal sigue en esta carpeta:',
    'ARCONTE no la borrará después.',
    'Si otro programa la tiene abierta, ciérralo.',
    'Si no puedes borrarla, revisa los permisos de esa carpeta.')){
   if($text.IndexOf($expected,[StringComparison]::Ordinal) -lt 0){throw "The notice does not say: $expected"}
  }
  if($text.IndexOf($copyFolder,[StringComparison]::Ordinal) -lt 0){throw "The notice does not give the exact folder of the copy: $copyFolder"}
  if($text.Contains('...') -or $text.Contains([string][char]0x2026)){throw 'Something in the notice is shortened'}
  $case['textVerified']=$true;$case['pathVerified']=$true
  if($rect.L -lt 0 -or $rect.T -lt 0 -or $rect.R -gt $case.screen.width -or $rect.B -gt $case.screen.height){throw 'The window does not fit on the screen'}
  # What follows does not rest on what accessibility says of the text alone: the two
  # actions are used with the real mouse and keyboard, and the clipboard must then hold
  # the folder, character for character.
  $pathElement=Named $dialog $copyFolder
  $copyElement=Named $dialog 'Copiar ruta'
  $closeElement=Named $dialog 'Cerrar'
  $case['pathElement']=[ordered]@{type=$pathElement.Current.ControlType.ProgrammaticName;bounds=(Box $pathElement)}
  $case['copyControl']=[ordered]@{type=$copyElement.Current.ControlType.ProgrammaticName;bounds=(Box $copyElement)}
  $case['closeControl']=[ordered]@{type=$closeElement.Current.ControlType.ProgrammaticName;bounds=(Box $closeElement)}
  foreach($part in 'pathElement','copyControl','closeControl'){if(-not (Within $case[$part].bounds $inner)){throw "$part is not inside the page of the window"}}
  $case['partsInsidePage']=$true
  # Line by line, where the renderer says the text of the folder is, when it offers that (recorded; judged only if offered).
  $ranges=$null;$case['pathLines']='text ranges not offered by this window'
  try{
   $document=[Windows.Automation.AutomationElement]::FromHandle($dialog).FindFirst([Windows.Automation.TreeScope]::Subtree,(New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Document)))
   $pattern=$null
   if($document -and $document.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern,[ref]$pattern)){
    $range=$pattern.RangeFromChild($pathElement)
    $ranges=[ordered]@{text=$range.GetText(-1);lines=@($range.GetBoundingRectangles()|ForEach-Object{[ordered]@{x=[int]$_.X;y=[int]$_.Y;width=[int]$_.Width;height=[int]$_.Height}})}
   }
  }catch{$ranges=$null;$case['pathLines']='text ranges failed: '+$_.Exception.Message}
  if($ranges){
   $case['pathLines']=$ranges
   if($ranges.text -cne $copyFolder){throw 'The text range of the folder is not the folder'}
   foreach($line in $ranges.lines){if(-not (Within $line $inner)){throw 'A line of the folder is outside the page of the window'}}
   $case['pathLinesInsidePage']=$true
  }
  # "Copiar ruta", pressed: the clipboard holds the folder exactly, and the window says so.
  $sentinel=ClipboardSentinel
  $case['sentinelBeforeButton']=$sentinel
  PressElement $dialog $copyElement
  Named $dialog 'Ruta copiada al portapapeles.' 15|Out-Null
  $case['clipboardAfterButton']=ClipboardBecomes $copyFolder $sentinel 'Copiar ruta'
  $case['copiedBy']='Copiar ruta (real click)';$case['copiedNoteShown']=$true
  Shot $dialog 'pending-dialog-copied'
  # The folder itself, clicked (which selects all of it) and copied with Ctrl+C: again exactly the folder.
  $sentinel=ClipboardSentinel
  $case['sentinelBeforeSelection']=$sentinel
  PressElement $dialog (Named $dialog $copyFolder)
  Start-Sleep -Milliseconds 300
  [StartupNative]::Chord($dialog,0x11,0x43)
  $case['clipboardAfterSelection']=ClipboardBecomes $copyFolder $sentinel 'selecting the folder and Ctrl+C'
  Shot $dialog 'pending-dialog-selected'
  $case['pathOnScreen']=$true
  # The database itself, while the dialog is up: the same bytes, the same time of writing, no mark, nothing next to it.
  $case['databaseSha256']=Sha $lab.database;$case['databaseHeader']=Header $lab.database
  if($case.databaseSha256 -ne $ExpectedFixtureSha256 -or (Get-Item -LiteralPath $lab.database).LastWriteTimeUtc.Ticks -ne $lab.written){throw 'The database was changed'}
  foreach($suffix in '-wal','-shm','-journal'){if(Test-Path -LiteralPath ($lab.database+$suffix)){throw "A $suffix file appeared next to the database"}}
  if($case.databaseHeader.applicationId -ne '00000000'){throw 'The database was marked'}
  $case['databaseUntouched']=$true
  # The copy is there, it is a copy of that database, and it is the only thing of the opener's in the temporary folder.
  if((Sha $copy) -ne $ExpectedFixtureSha256){throw 'The pending copy is not a copy of the database'}
  $checks=@(Get-ChildItem -LiteralPath $lab.temp -Directory -Filter 'arconte-db-check-*')
  if($checks.Count -ne 1 -or $checks[0].FullName -ne $copyFolder){throw 'Unexpected private copies in the temporary folder'}
  Save 'pending-closing-dialog'
  # Close it as a person would, with "Cerrar". There is no other way out here: if the
  # real click does not end the application, the case fails.
  PressElement $dialog (Named $dialog 'Cerrar')
  Await {$process.Refresh();$process.HasExited} 'application ends after Cerrar' 30|Out-Null
  $case['closedBy']='Cerrar (real click)'
  $case['exitCode']=$process.ExitCode
  if($process.ExitCode -ne 1){throw "Exit code $($process.ExitCode), expected 1"}
  # With the application gone and the other program still holding it, and after it lets go: the copy stays.
  if(-not (Test-Path -LiteralPath $copy)){throw 'The copy disappeared when the application ended'}
  $holder.Release()
  Await {$holder.Released} 'stand-in lets go' 15|Out-Null
  Start-Sleep -Milliseconds 500
  if(-not (Test-Path -LiteralPath $copy) -or (Sha $copy) -ne $ExpectedFixtureSha256){throw 'The copy did not stay after the other program let go'}
  if((Sha $lab.database) -ne $ExpectedFixtureSha256 -or (Get-Item -LiteralPath $lab.database).LastWriteTimeUtc.Ticks -ne $lab.written){throw 'The database was changed after the dialog'}
  $case['copyPersists']=$true
  $case['dataFolderEntries']=@(Get-ChildItem -LiteralPath $lab.data -Force|ForEach-Object{$_.Name})
  $case['passed']=$true;Save 'pending-passed';return
 }
 throw "The stand-in never had the copy open in $Attempts attempts: the case was not exercised"
}

# ---------- The copy is held only for a moment: the application opens ----------
function BriefCase {
 for($attempt=1;$attempt -le $Attempts;$attempt++){
  $lab=NewLab
  $case=[ordered]@{attempt=$attempt;lab=$lab.root}
  $report['brief']=$case;Save "brief-attempt-$attempt"
  $holder=[CopyHolder]::Start($lab.temp,400,300000);$holders.Add($holder)
  $process=StartApplication $lab
  $first=FirstWindow $process
  $case['firstWindow']=$first.kind
  if($first.kind -ne 'window'){
   if($first.kind -eq 'dialog' -or $first.kind -eq 'notice'){Shot $first.handle 'brief-unexpected-dialog'}
   throw "Expected the main window, got: $($first.kind)"
  }
  $held=$holder.HeldPath
  if($held){Await {$holder.Released} 'stand-in lets go' 15|Out-Null}
  Shot $first.handle 'brief-window'
  CloseApplication $process;$holder.Stop()
  $case['exitCode']=$process.ExitCode
  if(-not $held){$case['note']='stand-in missed the copy';continue}
  if($process.ExitCode -ne 0){throw "Exit code $($process.ExitCode), expected 0"}
  if(@(Get-ChildItem -LiteralPath $lab.temp -Directory -Filter 'arconte-db-check-*').Count -ne 0){throw 'A private copy was left in the temporary folder'}
  $case['databaseHeader']=Header $lab.database
  if($case.databaseHeader.applicationId -ne '4152434F'){throw 'The database was opened but not marked'}
  $case['copyDeleted']=$true;$case['passed']=$true;Save 'brief-passed';return
 }
 throw "The stand-in never had the copy open in $Attempts attempts: the brief case was not exercised"
}

$realState=Join-Path $env:LOCALAPPDATA 'ARCONTE\state'
$roaming=Join-Path $env:APPDATA 'ARCONTE'
$environmentBefore="$env:ARCONTE_DATA_DIR|$env:TEMP|$env:TMP"
$clipboardBefore=Get-Clipboard -Raw
try {
 $report['realStateBefore']=Inventory $realState
 $report['roamingBefore']=Inventory $roaming
 Save 'starting'
 PendingCase
 if(-not $SkipBriefCase){BriefCase}
 $report['realStateAfter']=Inventory $realState
 $report['roamingAfter']=Inventory $roaming
 # Reported, not judged here: whether the application wrote outside the folders it was given.
 $report['roamingChanged']=($report.roamingAfter -ne $report.roamingBefore)
 if($report.realStateAfter -ne $report.realStateBefore){throw 'The real data folder of the account changed'}
 if("$env:ARCONTE_DATA_DIR|$env:TEMP|$env:TMP" -ne $environmentBefore){throw 'The environment of this session changed'}
 $report.status='passed';Save 'completed'
} catch {
 $report.status='failed';$report.error=$_.Exception.Message;Save $report.stage;throw
} finally {
 # Only what this run started and made: its stand-ins, its own child processes, its own folders.
 foreach($holder in $holders){$holder.Stop()}
 foreach($child in $children){StopOwnChild $child}
 try{Set-Clipboard -Value $clipboardBefore}catch{}
 if($report.status -eq 'passed' -and -not $KeepLabFolders){
  foreach($folder in $labFolders){
   if($folder.StartsWith($labPrefix,[StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $folder)){Remove-Item -LiteralPath $folder -Recurse -Force}
  }
 }
 $report['labFoldersLeft']=@($labFolders|Where-Object{Test-Path -LiteralPath $_})
 $report|ConvertTo-Json -Depth 8|Set-Content (Join-Path $evidence 'results.json') -Encoding UTF8
}
