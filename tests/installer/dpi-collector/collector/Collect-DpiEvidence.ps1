# ARCONTE DPI QA r2 - passive metadata collector. Windows PowerShell 5.1. ASCII only.
#
# Records, for ONE window of ONE process named by the caller, who it is and
# what Windows says about its DPI, its scale and its rectangles. It reads; it
# sends no input, takes no picture, and changes nothing in the product, in
# Windows or in any other program.
#
# Result: "collected" or "blocked". Never "passed": whether a case passes is
# decided by people from this record plus what they saw; see GUIA.md.
#
# Exit codes:  0 collected   2 blocked (report written)
#              3 refused (bad arguments, harness or output path; no report)
#              anything else: the script itself failed - not a collection.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$EvidenceRoot,
    [Parameter(Mandatory = $true)][string]$CandidateId,
    [Parameter(Mandatory = $true)][int]$ProcessId,
    [Parameter(Mandatory = $true)][string]$WindowHandle,
    [Parameter(Mandatory = $true)][string]$ExpectedExecutableSha256,
    [string]$ExpectedAsarSha256 = '',
    [Parameter(Mandatory = $true)][ValidateSet('application', 'startup-notice', 'installer', 'uninstaller')][string]$Surface,
    [Parameter(Mandatory = $true)][string]$CaseId,
    [Parameter(Mandatory = $true)][ValidateSet(100, 125, 150, 200)][int]$RequestedScalePercent,
    [Parameter(Mandatory = $true)][ValidateSet('light', 'dark', 'system', 'forced-colors', 'not-applicable')][string]$DeclaredTheme,
    [Parameter(Mandatory = $true)][string]$Producer,
    [string]$AttemptId = '',
    [string]$Note = ''
)
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

function Refuse([string]$Message) {
    [Console]::Error.WriteLine('REFUSED: ' + $Message)
    exit 3
}

function Get-Sha256Hex([string]$Path) {
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try { return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '') } finally { $sha.Dispose() }
    } finally { $stream.Dispose() }
}

# Hash of a file, or the original error if it could not be read.
function Get-FileIdentity([string]$Path) {
    try { return [ordered]@{ path = $Path; sha256 = (Get-Sha256Hex $Path); error = $null } }
    catch { return [ordered]@{ path = $Path; sha256 = $null; error = ($_.Exception.GetType().FullName + ': ' + $_.Exception.Message) } }
}

function Write-NewFile([string]$Path, [string]$Text) {
    $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($Text)
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}

# Value of a key in a dictionary returned by the native layer, or $null.
function Val($Dictionary, [string]$Key) {
    if ($null -ne $Dictionary -and $Dictionary.ContainsKey($Key)) { return $Dictionary[$Key] }
    return $null
}

function Format-Reading($Value) {
    if ($null -eq $Value) { return '<absent>' }
    if ($Value -is [Collections.IDictionary]) {
        $parts = foreach ($key in ($Value.Keys | Sort-Object)) { $key + '=' + (Format-Reading $Value[$key]) }
        return '{' + ($parts -join ',') + '}'
    }
    return [string]$Value
}

# What one component of the output path is, read from the component itself (a
# link is not followed): 'absent' or 'directory'. Anything else is refused: a
# reparse point (a cloud folder too: what cannot be told apart from a link is
# treated as one), something that is not a directory, and any error other
# than "not found", which leaves the answer unknown.
function Get-OutputPathState([string]$Path) {
    try { $attributes = [IO.File]::GetAttributes($Path) }
    catch {
        $inner = $_.Exception
        while ($null -ne $inner.InnerException) { $inner = $inner.InnerException }
        if ($inner -is [IO.FileNotFoundException] -or $inner -is [IO.DirectoryNotFoundException]) { return 'absent' }
        Refuse ('cannot read attributes of ' + $Path + ': ' + $inner.GetType().FullName + ': ' + $inner.Message)
    }
    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Refuse ('output path passes through a reparse point: ' + $Path) }
    if (($attributes -band [IO.FileAttributes]::Directory) -eq 0) { Refuse ('output path component is not a directory: ' + $Path) }
    return 'directory'
}

if ($PSVersionTable.PSVersion.Major -ne 5) { Refuse ('Windows PowerShell 5.1 is required; this is ' + $PSVersionTable.PSVersion) }

# ---- arguments ---------------------------------------------------------------
$segment = '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}[A-Za-z0-9]$|^[A-Za-z0-9]$'
$sha = '^[0-9A-Fa-f]{64}$'
foreach ($pair in @(@('CandidateId', $CandidateId), @('CaseId', $CaseId))) {
    if ($pair[1] -notmatch $segment) { Refuse ($pair[0] + ' must be 1-64 characters of A-Z a-z 0-9 . _ - and start and end with a letter or digit') }
}
if ($AttemptId -eq '') { $AttemptId = 'attempt-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') }
if ($AttemptId -notmatch $segment) { Refuse 'AttemptId has characters that are not allowed' }
if ($Producer.Trim() -eq '') { Refuse 'Producer must say who runs the collector' }
if ($ExpectedExecutableSha256 -notmatch $sha) { Refuse 'ExpectedExecutableSha256 must be 64 hexadecimal characters' }
$asarRequired = ($Surface -eq 'application' -or $Surface -eq 'startup-notice')
if ($asarRequired -and $ExpectedAsarSha256 -notmatch $sha) { Refuse ('surface ' + $Surface + ' requires ExpectedAsarSha256 (64 hexadecimal characters): the executable alone does not identify the renderer') }
if (-not $asarRequired -and $ExpectedAsarSha256 -ne '') { Refuse ('surface ' + $Surface + ' has no app.asar: do not pass ExpectedAsarSha256') }
if ($ProcessId -le 0) { Refuse 'ProcessId must be the id of the target process' }
$hwnd = [long]0
try {
    if ($WindowHandle -match '^0[xX][0-9A-Fa-f]{1,16}$') { $hwnd = [Convert]::ToInt64($WindowHandle.Substring(2), 16) }
    elseif ($WindowHandle -match '^[0-9]{1,19}$') { $hwnd = [Convert]::ToInt64($WindowHandle, 10) }
} catch { $hwnd = 0 }
if ($hwnd -le 0) { Refuse 'WindowHandle must be the window handle as a decimal number or as 0x followed by hexadecimal digits' }

# ---- the harness's own sources, before --------------------------------------
$here = $PSScriptRoot
$manifestPath = Join-Path $here 'harness-manifest.json'
$required = @('Collect-DpiEvidence.ps1', 'DpiQa.Native.cs')
$expected = @{}
try {
    $manifest = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    # In 5.1 a JSON array arrives as one Object[]; take it from the property
    # and look at each entry instead of trusting a count.
    $entries = @($manifest.files)
    foreach ($entry in $entries) {
        if ($entry -is [array] -or $null -eq $entry.PSObject.Properties['path'] -or $null -eq $entry.PSObject.Properties['sha256']) { throw 'an entry of "files" is not an object with path and sha256' }
        if ($entry.path -notmatch '^[A-Za-z0-9._-]+$' -or $entry.sha256 -notmatch $sha) { throw ('malformed entry: ' + $entry.path) }
        if ($expected.ContainsKey($entry.path)) { throw ('duplicate entry: ' + $entry.path) }
        $expected[$entry.path] = $entry.sha256.ToUpperInvariant()
    }
} catch { Refuse ('harness-manifest.json is missing or not usable: ' + $_.Exception.Message) }
foreach ($name in $required) { if (-not $expected.ContainsKey($name)) { Refuse ('harness-manifest.json does not list ' + $name) } }

function Get-HarnessSources {
    $list = New-Object Collections.ArrayList
    foreach ($name in ($expected.Keys | Sort-Object)) {
        $identity = Get-FileIdentity (Join-Path $here $name)
        [void]$list.Add([ordered]@{ file = $name; expectedSha256 = $expected[$name]; sha256 = $identity.sha256; error = $identity.error; matches = ($identity.sha256 -eq $expected[$name]) })
    }
    return , $list.ToArray()
}
$manifestSha = Get-Sha256Hex $manifestPath
$sourcesBefore = Get-HarnessSources
foreach ($source in $sourcesBefore) {
    if (-not $source.matches) { Refuse ('harness source does not match its manifest: ' + $source.file + ' expected ' + $source.expectedSha256 + ' found ' + $source.sha256 + ' ' + $source.error) }
}
try { Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $here 'DpiQa.Native.cs'), [Text.Encoding]::UTF8)) -Language CSharp }
catch { Refuse ('DpiQa.Native.cs did not compile: ' + $_.Exception.Message) }

# ---- a new directory for this attempt ---------------------------------------
if ($EvidenceRoot -match '[*?]') { Refuse 'EvidenceRoot must be a literal path' }
try { $root = [IO.Path]::GetFullPath($EvidenceRoot) } catch { Refuse ('EvidenceRoot is not a valid path: ' + $_.Exception.Message) }
if ($root -notmatch '^[A-Za-z]:\\') { Refuse 'EvidenceRoot must be on a local drive' }
# The root and every one of its ancestors, from the drive down, must be plain
# directories that already exist.
$chain = New-Object Collections.ArrayList
$current = $root
while ($current) { $chain.Insert(0, $current); $current = [IO.Path]::GetDirectoryName($current) }
foreach ($component in $chain) {
    if ((Get-OutputPathState $component) -ne 'directory') { Refuse ('EvidenceRoot must already exist: ' + $component + ' is absent') }
}
# Below the root, one component at a time: each is looked at BEFORE anything
# is created under it, so nothing is ever written behind a link.
$themeSegment = $DeclaredTheme
if ($DeclaredTheme -eq 'not-applicable') { $themeSegment = 'na' }
$parent = $root
foreach ($part in @($CandidateId, ('scale-' + $RequestedScalePercent), ('theme-' + $themeSegment), $Surface, $CaseId)) {
    $next = Join-Path $parent $part
    if ((Get-OutputPathState $next) -eq 'absent') {
        try { [void][IO.Directory]::CreateDirectory($next) } catch { Refuse ('could not create ' + $next + ': ' + $_.Exception.Message) }
        if ((Get-OutputPathState $next) -ne 'directory') { Refuse ('not a plain directory after creating it: ' + $next) }
    }
    $parent = $next
}
$attempt = Join-Path $parent $AttemptId
if ((Get-OutputPathState $attempt) -ne 'absent') { Refuse ('the attempt already exists and is not overwritten: ' + $attempt) }
try { New-Item -ItemType Directory -Path $attempt | Out-Null } catch { Refuse ('could not create a new attempt directory: ' + $_.Exception.Message) }

$started = [DateTime]::UtcNow.ToString('o')
Write-NewFile (Join-Path $attempt 'attempt-started.json') (([ordered]@{
            schema = 'arconte-dpi-qa/attempt-started/2'; note = 'Written when the attempt began. Without report.json beside it the attempt was interrupted and is not a result.'
            startedUtc = $started; producer = $Producer; candidateId = $CandidateId; surface = $Surface; caseId = $CaseId
            requestedScalePercent = $RequestedScalePercent; declaredTheme = $DeclaredTheme; processId = $ProcessId; windowHandle = $WindowHandle
        } | ConvertTo-Json -Depth 4))

# ---- reading -----------------------------------------------------------------
$blockers = New-Object Collections.ArrayList
function Block([string]$Code, [string]$Detail) { [void]$blockers.Add([ordered]@{ code = $Code; detail = $Detail }) }

# What ONE reading must satisfy by itself. Each failure blocks and names the
# reading. Returns the reasons why this reading's rectangles cannot be taken
# as physical pixels (none if they can).
function Test-Reading($Snapshot, [string]$Label) {
    $reasons = New-Object Collections.ArrayList
    if (-not (Val $Snapshot 'isWindow')) {
        Block 'window-absent' ($Label + ': no window has the handle ' + $WindowHandle)
        [void]$reasons.Add($Label + ': there was no window to read')
        return , $reasons.ToArray()
    }
    if ((Val $Snapshot 'processId') -ne $ProcessId) { Block 'window-process-mismatch' ($Label + ': the window belongs to process ' + (Val $Snapshot 'processId') + ', not to ' + $ProcessId) }
    if (-not (Val $Snapshot 'visible')) { Block 'window-not-visible' ($Label + ': the window exists but is not visible') }
    if (Val $Snapshot 'minimized') { Block 'window-minimized' ($Label + ': a minimized window has no meaningful rectangles') }
    if (Val $Snapshot 'notResponding') { Block 'window-not-responding' ($Label + ': Windows reports the window as not responding') }
    foreach ($item in @(Val $Snapshot 'unknown')) { Block 'measurement-unknown' ($Label + ': ' + $item['field'] + ': ' + $item['reason']) }
    $thread = Val $Snapshot 'collectorThread'
    if (-not (Val $thread 'usedPerMonitor')) { [void]$reasons.Add($Label + ': the collector thread was not per-monitor aware while reading') }
    if (-not (Val $thread 'restored')) { [void]$reasons.Add($Label + ': the collector thread context was not shown to be restored') }
    $monitorRect = Val $Snapshot 'monitorRectPx'; $mode = Val $Snapshot 'displayMode'
    if ($null -eq $monitorRect -or $null -eq $mode) { [void]$reasons.Add($Label + ': monitor rectangle or display mode is unknown') }
    elseif ($monitorRect['width'] -ne $mode['widthPx'] -or $monitorRect['height'] -ne $mode['heightPx']) {
        [void]$reasons.Add($Label + ': monitor rectangle ' + $monitorRect['width'] + 'x' + $monitorRect['height'] + ' is not the display mode ' + $mode['widthPx'] + 'x' + $mode['heightPx'] + ': coordinates look virtualized')
    }
    return , $reasons.ToArray()
}

$executable = [ordered]@{ expectedSha256 = $ExpectedExecutableSha256.ToUpperInvariant(); path = $null; sha256Before = $null; sha256After = $null; matches = $false }
$asar = [ordered]@{ required = $asarRequired; expectedSha256 = $null; path = $null; sha256Before = $null; sha256After = $null; matches = $false }
if ($asarRequired) { $asar.expectedSha256 = $ExpectedAsarSha256.ToUpperInvariant() }
$process = [ordered]@{ requestedProcessId = $ProcessId; first = $null; second = $null; sameProcess = $false }
$window = [ordered]@{ requestedHandle = $WindowHandle; first = $null; second = $null; stable = $false }
$scale = [ordered]@{ requestedPercent = $RequestedScalePercent; observedPercent = $null; source = 'GetScaleFactorForMonitor with S_OK, asked in the collector thread''s own context'; hresult = $null; matchesRequested = $false; windowDpiCrossCheck = 'not-evaluated' }
$geometry = [ordered]@{ physicalVerified = $false; devModeLayout = $null; reasons = @() }
$derived = $null
$handle = [long]0
try {
    $layout = [ArconteDpiQa2.Native]::DevModeLayout()
    $geometry.devModeLayout = $layout

    $open = [ArconteDpiQa2.Native]::OpenTarget($ProcessId)
    $handle = [long]$open['handle']
    if ($handle -eq 0) { Block 'process-absent' ([string]$open['error']) }
    else {
        $p1 = [ArconteDpiQa2.Native]::ProcessState($handle)
        $process.first = $p1
        foreach ($item in @(Val $p1 'unknown')) { Block 'process-unknown' ($item['field'] + ': ' + $item['reason']) }
        if ((Val $p1 'running') -eq $false) { Block 'process-exited' 'the target process had already ended' }
        $image = Val $p1 'imagePath'
        if ($image) {
            $executable.path = $image
            $before = Get-FileIdentity $image
            $executable.sha256Before = $before.sha256
            if ($null -eq $before.sha256) { Block 'executable-unreadable' $before.error }
            elseif ($before.sha256 -ne $executable.expectedSha256) { Block 'executable-identity-mismatch' ('expected ' + $executable.expectedSha256 + ' but the process image ' + $image + ' is ' + $before.sha256) }
            if ($asarRequired) {
                $asar.path = Join-Path (Join-Path ([IO.Path]::GetDirectoryName($image)) 'resources') 'app.asar'
                $asarBefore = Get-FileIdentity $asar.path
                $asar.sha256Before = $asarBefore.sha256
                if ($null -eq $asarBefore.sha256) { Block 'asar-unreadable' $asarBefore.error }
                elseif ($asarBefore.sha256 -ne $asar.expectedSha256) { Block 'asar-identity-mismatch' ('expected ' + $asar.expectedSha256 + ' but ' + $asar.path + ' is ' + $asarBefore.sha256) }
            }
        }

        $s1 = [ArconteDpiQa2.Native]::Snapshot($hwnd)
        $window.first = $s1
        $g1 = Test-Reading $s1 'first reading'
        if (Val $s1 'isWindow') {
            # The same reading again. It must meet the same invariants by
            # itself, and the window must still be the same one, in the same place.
            $s2 = [ArconteDpiQa2.Native]::Snapshot($hwnd)
            $window.second = $s2
            $g2 = Test-Reading $s2 'second reading'
            $changed = New-Object Collections.ArrayList
            foreach ($key in @('isWindow', 'processId', 'threadId', 'className', 'visible', 'minimized', 'windowDpi', 'windowDpiAwareness', 'monitorHex', 'scaleFactorHResult', 'scaleFactorRawValue', 'scaleFactorPercent',
                    'dwmFrameBoundsPx', 'windowRectPx', 'clientRectPx', 'monitorRectPx', 'workAreaPx', 'displayMode')) {
                $a = Format-Reading (Val $s1 $key); $b = Format-Reading (Val $s2 $key)
                if ($a -ne $b) { [void]$changed.Add($key + ': ' + $a + ' then ' + $b) }
            }
            if ($changed.Count -gt 0) { Block 'window-changed-during-measure' ($changed -join '; ') } else { $window.stable = $true }

            # Scale: only GetScaleFactorForMonitor with S_OK counts.
            $scale.hresult = Val $s1 'scaleFactorHResult'
            $observed = Val $s1 'scaleFactorPercent'
            if ($null -eq $observed) { Block 'scale-unknown' ('GetScaleFactorForMonitor gave no usable value (HRESULT ' + $scale.hresult + ')') }
            else {
                $scale.observedPercent = $observed
                if ($observed -ne $RequestedScalePercent) { Block 'scale-mismatch' ('requested ' + $RequestedScalePercent + ' % but the monitor reports ' + $observed + ' %') }
                else { $scale.matchesRequested = $true }
                $awareness = Val $s1 'windowDpiAwareness'
                $windowDpi = Val $s1 'windowDpi'
                if ($null -ne $awareness -and $null -ne $windowDpi) {
                    if ($awareness['awarenessName'] -eq 'per-monitor') {
                        if (([long]$windowDpi * 100) -eq ([long]$observed * 96)) { $scale.windowDpiCrossCheck = 'consistent' }
                        else { $scale.windowDpiCrossCheck = 'contradicts'; Block 'scale-ambiguous' ('a per-monitor aware window reports ' + $windowDpi + ' DPI, which is not ' + $observed + ' % of 96') }
                    } else { $scale.windowDpiCrossCheck = 'not-applicable: the window is ' + $awareness['awarenessName'] + ', so its DPI is not the monitor''s' }
                }
            }

            # Rectangles count as physical pixels only if every condition holds
            # in BOTH readings.
            $reasons = New-Object Collections.ArrayList
            if (-not $layout['verified']) { [void]$reasons.Add('DEVMODE layout differs from the documented one: ' + (Format-Reading $layout)) }
            foreach ($reason in @($g1) + @($g2)) { [void]$reasons.Add($reason) }
            $geometry.reasons = $reasons.ToArray()
            if ($reasons.Count -eq 0) { $geometry.physicalVerified = $true } else { Block 'geometry-unverified' ($reasons -join '; ') }

            if ($geometry.physicalVerified -and $scale.matchesRequested) {
                $work = Val $s1 'workAreaPx'; $frame = Val $s1 'dwmFrameBoundsPx'
                $derived = [ordered]@{ note = 'Arithmetic only: physical pixels x 100 / observed scale. Compare with what Electron reports; not a measurement of the product.' }
                if ($null -ne $work) { $derived.workAreaDip = [ordered]@{ width = [Math]::Round($work['width'] * 100.0 / $observed, 2); height = [Math]::Round($work['height'] * 100.0 / $observed, 2) } }
                if ($null -ne $frame) { $derived.dwmFrameDip = [ordered]@{ width = [Math]::Round($frame['width'] * 100.0 / $observed, 2); height = [Math]::Round($frame['height'] * 100.0 / $observed, 2) } }
            }
        }

        # The process again, and the files again.
        $p2 = [ArconteDpiQa2.Native]::ProcessState($handle)
        $process.second = $p2
        if ((Val $p1 'running') -eq $true -and (Val $p2 'running') -ne $true) { Block 'process-exited' 'the target process ended during the measurement' }
        if ($null -ne (Val $p1 'creationFileTime') -and (Val $p1 'creationFileTime') -eq (Val $p2 'creationFileTime') -and (Val $p1 'imagePath') -eq (Val $p2 'imagePath')) { $process.sameProcess = $true }
        else { Block 'process-changed' 'creation time or image path differ between the two readings, or are unknown' }
        if ($executable.path) {
            $after = Get-FileIdentity $executable.path
            $executable.sha256After = $after.sha256
            if ($null -eq $after.sha256 -or $after.sha256 -ne $executable.sha256Before) { Block 'executable-changed-during-measure' ('before ' + $executable.sha256Before + ' after ' + $after.sha256 + ' ' + $after.error) }
            $executable.matches = ($executable.sha256Before -eq $executable.expectedSha256 -and $after.sha256 -eq $executable.expectedSha256)
        }
        if ($asarRequired -and $asar.path) {
            $asarAfter = Get-FileIdentity $asar.path
            $asar.sha256After = $asarAfter.sha256
            if ($null -eq $asarAfter.sha256 -or $asarAfter.sha256 -ne $asar.sha256Before) { Block 'asar-changed-during-measure' ('before ' + $asar.sha256Before + ' after ' + $asarAfter.sha256 + ' ' + $asarAfter.error) }
            $asar.matches = ($asar.sha256Before -eq $asar.expectedSha256 -and $asarAfter.sha256 -eq $asar.expectedSha256)
        }
    }
} catch {
    Block 'collector-error' ($_.Exception.GetType().FullName + ': ' + $_.Exception.Message + ' at ' + $_.InvocationInfo.PositionMessage)
} finally {
    if ($handle -ne 0) { [ArconteDpiQa2.Native]::CloseTarget($handle) }
}

# ---- the harness's own sources, after ---------------------------------------
$sourcesAfter = Get-HarnessSources
$harnessUnchanged = $true
for ($i = 0; $i -lt $sourcesBefore.Count; $i++) {
    if ($null -eq $sourcesAfter[$i].sha256 -or $sourcesAfter[$i].sha256 -ne $sourcesBefore[$i].sha256) { $harnessUnchanged = $false; Block 'harness-changed' ($sourcesBefore[$i].file + ' changed while the collector ran') }
}

# ---- context that can be read without touching anything ---------------------
$os = [ordered]@{ version = [Environment]::OSVersion.Version.ToString() }
try {
    $current = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    foreach ($name in @('ProductName', 'DisplayVersion', 'CurrentBuild', 'UBR')) { if ($current.PSObject.Properties[$name]) { $os[$name] = [string]$current.$name } }
} catch { $os.note = 'registry version values unreadable: ' + $_.Exception.Message }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$theme = [ordered]@{ declared = $DeclaredTheme; windowsAppsUseLightTheme = $null; highContrastOn = $null }
try {
    $personalize = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
    if ($personalize.PSObject.Properties['AppsUseLightTheme']) { $theme.windowsAppsUseLightTheme = ([int]$personalize.AppsUseLightTheme -ne 0) }
} catch { $theme.note = 'AppsUseLightTheme unreadable: ' + $_.Exception.Message }
try { $system = [ArconteDpiQa2.Native]::SystemState(); $theme.highContrastOn = Val $system 'highContrastOn' } catch { $theme.highContrastNote = $_.Exception.Message }

$status = 'collected'
if ($blockers.Count -gt 0) { $status = 'blocked' }
$report = [ordered]@{
    schema                  = 'arconte-dpi-qa/report/2'
    evidenceClass           = 'native-window-metadata'
    status                  = $status
    statusMeaning           = 'collected = identity, window, scale and rectangles were all read, agreed twice and are attributable. blocked = something was absent, different or unknown. Neither is a verdict on the case.'
    caseVerdict             = 'not-run'
    certifiesVisualFidelity = $false
    blockers                = $blockers.ToArray()
    producer                = $Producer
    startedUtc              = $started
    finishedUtc             = [DateTime]::UtcNow.ToString('o')
    candidateId             = $CandidateId
    surface                 = $Surface
    caseId                  = $CaseId
    attemptId               = $AttemptId
    note                    = $Note
    executable              = $executable
    asar                    = $asar
    process                 = $process
    window                  = $window
    scale                   = $scale
    geometry                = $geometry
    derived                 = $derived
    theme                   = $theme
    notMeasured             = @(
        [ordered]@{ field = 'content zoom factor'; reason = 'only the application can report it (webContents.getZoomFactor)' },
        [ordered]@{ field = 'appearance saved by the application'; reason = 'kept in the renderer''s localStorage; not read from outside' },
        [ordered]@{ field = 'Electron display scaleFactor and workArea'; reason = 'only the application can report them; compare with scale and derived' },
        [ordered]@{ field = 'what the window shows'; reason = 'no picture is taken and no accessibility tree is read' }
    )
    runtime                 = [ordered]@{
        os = $os; powershell = $PSVersionTable.PSVersion.ToString(); clr = [Environment]::Version.ToString(); collectorIs64Bit = [Environment]::Is64BitProcess
        computer = $env:COMPUTERNAME; user = $identity.Name
        collectorIsAdministrator = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    }
    harness                 = [ordered]@{ manifestSha256 = $manifestSha; sourcesBefore = $sourcesBefore; sourcesAfter = $sourcesAfter; unchanged = $harnessUnchanged }
}
$json = $report | ConvertTo-Json -Depth 12
# What was written must read back as what was meant.
try {
    $back = $json | ConvertFrom-Json
    if ($back.status -ne $status -or @($back.blockers).Count -ne $blockers.Count) { throw 'status or blockers did not survive serialization' }
} catch { Refuse ('the report could not be serialized faithfully; the attempt is left with attempt-started.json only: ' + $_.Exception.Message) }
$reportPath = Join-Path $attempt 'report.json'
Write-NewFile $reportPath $json
Write-NewFile (Join-Path $attempt 'report.sha256') ((Get-Sha256Hex $reportPath) + '  report.json')

Write-Output ('status=' + $status)
Write-Output ('report=' + $reportPath)
foreach ($blocker in $blockers) { Write-Output ('blocker=' + $blocker.code + ': ' + $blocker.detail) }
if ($status -eq 'collected') { exit 0 }
exit 2
