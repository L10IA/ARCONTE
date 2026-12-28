# ARCONTE DPI QA r2 - SYNTHETIC tests of the collector. Windows PowerShell 5.1. ASCII only.
#
# These run the real collector against a private window made here
# (SyntheticTarget.cs) on whatever machine runs them. They show that the
# collector compiles, attributes and blocks as written. They are not the
# example lab VM, not ARCONTE, and certify nothing about native DPI.
#
# Everything is written under -OutputDirectory, which must not exist. Nothing
# is deleted except the one junction this script creates for its own test,
# removed as a link without following it.
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$OutputDirectory)
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'Run with Windows PowerShell 5.1 (powershell.exe).' }
$out = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $out) { throw "OutputDirectory already exists: $out" }
New-Item -ItemType Directory -Path $out | Out-Null

$collectorDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) 'collector'
$collector = Join-Path $collectorDirectory 'Collect-DpiEvidence.ps1'
$powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$evidence = Join-Path $out 'evidence'
New-Item -ItemType Directory -Path $evidence | Out-Null

function Get-Sha([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }

$tests = New-Object Collections.ArrayList
function Record([string]$Id, [string]$What, [string]$Expected, [string]$Observed, [bool]$Ok) {
    [void]$tests.Add([ordered]@{ id = $Id; what = $What; expected = $Expected; observed = $Observed; ok = $Ok })
    Write-Output ('{0} {1}: {2}' -f $(if ($Ok) { 'ok  ' } else { 'FAIL' }), $Id, $What)
    if (-not $Ok) { Write-Output ('       expected ' + $Expected + ' / observed ' + $Observed) }
}

# Runs the collector in its own powershell.exe and returns exit code, output and report.
function Invoke-Collector([hashtable]$Arguments, [string]$Script = $collector) {
    $argv = New-Object Collections.ArrayList
    foreach ($item in @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $Script)) { [void]$argv.Add($item) }
    foreach ($key in $Arguments.Keys) { if ([string]$Arguments[$key] -ne '') { [void]$argv.Add('-' + $key); [void]$argv.Add([string]$Arguments[$key]) } }
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $lines = & $powershell @argv 2>&1 | ForEach-Object { [string]$_ }; $code = $LASTEXITCODE } finally { $ErrorActionPreference = $previous }
    $theme = [string]$Arguments['DeclaredTheme']; if ($theme -eq 'not-applicable') { $theme = 'na' }
    $attempt = $null; $report = $null
    if ($Arguments.ContainsKey('AttemptId')) {
        $attempt = $Arguments['EvidenceRoot']
        foreach ($part in @($Arguments['CandidateId'], ('scale-' + $Arguments['RequestedScalePercent']), ('theme-' + $theme), $Arguments['Surface'], $Arguments['CaseId'], $Arguments['AttemptId'])) { $attempt = Join-Path $attempt ([string]$part) }
        $reportPath = Join-Path $attempt 'report.json'
        if (Test-Path -LiteralPath $reportPath) { $report = [IO.File]::ReadAllText($reportPath, [Text.Encoding]::UTF8) | ConvertFrom-Json }
    }
    return [pscustomobject]@{ exit = $code; output = (@($lines) -join ' | '); attempt = $attempt; report = $report }
}

function Get-Codes($Result) {
    if ($null -eq $Result.report) { return '<no report>' }
    return (@($Result.report.blockers | ForEach-Object { $_.code }) -join ',')
}

$fixtures = New-Object Collections.ArrayList
function Start-Fixture([string]$Mode) {
    $handleFile = Join-Path $out ('fixture-handle-' + $Mode + '-' + $fixtures.Count + '.txt')
    $started = Start-Process -FilePath $fixtureExe -ArgumentList @(('"' + $handleFile + '"'), '120', $Mode) -PassThru
    [void]$fixtures.Add($started)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while (-not (Test-Path -LiteralPath $handleFile)) {
        if ([DateTime]::UtcNow -gt $deadline -or $started.HasExited) { throw "the synthetic fixture ($Mode) did not show its window" }
        Start-Sleep -Milliseconds 100
    }
    Start-Sleep -Milliseconds 300
    $parts = ([IO.File]::ReadAllText($handleFile)).Trim().Split(' ')
    return [pscustomobject]@{ process = $started; id = [int]$parts[0]; hwnd = $parts[1] }
}

$junction = Join-Path $out 'junction-root'
$midJunction = Join-Path (Join-Path $out 'intermediate-root') 'SYNTHETIC-FIXTURE'
try {
    # --- T01: the native layer compiles here and DEVMODE is laid out as documented
    Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $collectorDirectory 'DpiQa.Native.cs'), [Text.Encoding]::UTF8)) -Language CSharp
    $layout = [ArconteDpiQa2.Native]::DevModeLayout()
    Record 'T01' 'DpiQa.Native.cs compiles in PS 5.1 and DEVMODE has the documented size and offsets' 'size 220, dmPelsWidth 172, verified True' ('size ' + $layout['size'] + ', dmPelsWidth ' + $layout['dmPelsWidth'] + ', verified ' + $layout['verified']) ([bool]$layout['verified'])

    # --- the private target: an executable of our own with a synthetic app.asar beside it
    $fixtureDirectory = Join-Path $out 'fixture'
    New-Item -ItemType Directory -Path $fixtureDirectory, (Join-Path $fixtureDirectory 'resources') | Out-Null
    $fixtureExe = Join-Path $fixtureDirectory 'SyntheticTarget.exe'
    Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'SyntheticTarget.cs'), [Text.Encoding]::UTF8)) -Language CSharp `
        -OutputAssembly $fixtureExe -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms, System.Drawing
    $asarPath = Join-Path $fixtureDirectory 'resources\app.asar'
    [IO.File]::WriteAllText($asarPath, 'SYNTHETIC app.asar for DPI QA collector tests. Not an ARCONTE archive.')
    $exeSha = Get-Sha $fixtureExe; $asarSha = Get-Sha $asarPath
    $wrong = ('0' * 63) + '1'

    $aware = Start-Fixture 'per-monitor'
    $base = @{ EvidenceRoot = $evidence; CandidateId = 'SYNTHETIC-FIXTURE'; ProcessId = $aware.id; WindowHandle = $aware.hwnd; ExpectedExecutableSha256 = $exeSha; ExpectedAsarSha256 = $asarSha
        Surface = 'application'; CaseId = 'synthetic'; RequestedScalePercent = 100; DeclaredTheme = 'not-applicable'; Producer = 'synthetic-test' }
    function With([hashtable]$Changes) { $copy = $base.Clone(); foreach ($key in $Changes.Keys) { $copy[$key] = $Changes[$key] }; return $copy }

    # --- T02: find what this machine's monitor reports, then collect at that scale
    $probe = Invoke-Collector (With @{ AttemptId = 'probe-100' })
    $hostScale = $null
    if ($null -ne $probe.report) { $hostScale = $probe.report.scale.observedPercent }
    $good = $probe
    if ($null -ne $hostScale -and $hostScale -ne 100 -and @(125, 150, 200) -contains $hostScale) {
        $base['RequestedScalePercent'] = [int]$hostScale
        $good = Invoke-Collector (With @{ AttemptId = 'collected-at-host-scale' })
    }
    $r = $good.report
    $collected = ($good.exit -eq 0 -and $null -ne $r -and $r.status -eq 'collected')
    Record 'T02' 'right identity, live per-monitor window, scale as reported by the monitor: collected' 'exit 0, status collected' ('exit ' + $good.exit + ', blockers [' + (Get-Codes $good) + '], host scale ' + $hostScale + ' | ' + $good.output) $collected
    if ($collected) {
        $facts = ($r.executable.matches -and $r.asar.matches -and $r.process.sameProcess -and $r.window.stable -and $r.geometry.physicalVerified -and $r.scale.matchesRequested -and $r.harness.unchanged)
        Record 'T03' 'a collected report carries every attribution fact as true' 'all true' ('executable ' + $r.executable.matches + ', asar ' + $r.asar.matches + ', sameProcess ' + $r.process.sameProcess + ', stable ' + $r.window.stable + ', physical ' + $r.geometry.physicalVerified + ', scale ' + $r.scale.matchesRequested + ', harness ' + $r.harness.unchanged) ([bool]$facts)
        Record 'T04' 'a collected report is not a verdict' 'caseVerdict not-run, certifiesVisualFidelity False' ('caseVerdict ' + $r.caseVerdict + ', certifiesVisualFidelity ' + $r.certifiesVisualFidelity) ($r.caseVerdict -eq 'not-run' -and $r.certifiesVisualFidelity -eq $false)
        $w = $r.window.first
        Record 'T05' 'per-monitor fixture: awareness named, window DPI consistent with the scale, thread context restored' 'per-monitor-v2, consistent, restored True' ($w.windowDpiAwareness.context + ', ' + $r.scale.windowDpiCrossCheck + ', restored ' + $w.collectorThread.restored + ', windowDpi ' + $w.windowDpi) ($w.windowDpiAwareness.context -eq 'per-monitor-v2' -and $r.scale.windowDpiCrossCheck -eq 'consistent' -and $w.collectorThread.restored -eq $true)
        $recorded = ([IO.File]::ReadAllText((Join-Path $good.attempt 'report.sha256'))).Split(' ')[0]
        Record 'T06' 'report.sha256 is the hash of report.json' 'equal' ($recorded + ' / ' + (Get-Sha (Join-Path $good.attempt 'report.json'))) ($recorded -eq (Get-Sha (Join-Path $good.attempt 'report.json')))

        # --- T07: an attempt is never overwritten
        $before = Get-Sha (Join-Path $good.attempt 'report.json')
        $again = Invoke-Collector (With @{ AttemptId = $r.attemptId })
        Record 'T07' 'the same AttemptId again is refused and the first report is untouched' 'exit 3, same hash' ('exit ' + $again.exit + ', same hash ' + ($before -eq (Get-Sha (Join-Path $good.attempt 'report.json')))) ($again.exit -eq 3 -and $before -eq (Get-Sha (Join-Path $good.attempt 'report.json')))
    }

    # --- identity
    $x = Invoke-Collector (With @{ AttemptId = 'wrong-executable'; ExpectedExecutableSha256 = $wrong })
    Record 'T08' 'wrong executable hash: blocked' 'exit 2, executable-identity-mismatch' ('exit ' + $x.exit + ', [' + (Get-Codes $x) + ']') ($x.exit -eq 2 -and (Get-Codes $x) -match 'executable-identity-mismatch' -and $x.report.status -eq 'blocked')
    $x = Invoke-Collector (With @{ AttemptId = 'wrong-asar'; ExpectedAsarSha256 = $wrong })
    Record 'T09' 'right executable, wrong app.asar hash: blocked' 'exit 2, asar-identity-mismatch only' ('exit ' + $x.exit + ', [' + (Get-Codes $x) + ']') ($x.exit -eq 2 -and (Get-Codes $x) -eq 'asar-identity-mismatch')
    $x = Invoke-Collector (With @{ AttemptId = 'no-asar-argument'; ExpectedAsarSha256 = '' })
    Record 'T10' 'application surface without an app.asar hash: refused, nothing written' 'exit 3, no attempt directory' ('exit ' + $x.exit + ', attempt exists ' + (Test-Path -LiteralPath $x.attempt)) ($x.exit -eq 3 -and -not (Test-Path -LiteralPath $x.attempt))

    # --- window
    $x = Invoke-Collector (With @{ AttemptId = 'absent-window'; WindowHandle = '1' })
    Record 'T11' 'live process, handle that names no window: blocked' 'exit 2, window-absent only' ('exit ' + $x.exit + ', [' + (Get-Codes $x) + ']') ($x.exit -eq 2 -and (Get-Codes $x) -eq 'window-absent')
    $x = Invoke-Collector (With @{ AttemptId = 'foreign-process'; ProcessId = $PID; ExpectedExecutableSha256 = (Get-Sha $powershell); ExpectedAsarSha256 = ''; Surface = 'installer' })
    Record 'T12' 'a real window that belongs to another process than the one named: blocked' 'exit 2, window-process-mismatch from each of the two readings and nothing else' ('exit ' + $x.exit + ', [' + (Get-Codes $x) + ']') ($x.exit -eq 2 -and (Get-Codes $x) -eq 'window-process-mismatch,window-process-mismatch')

    # --- scale
    if ($collected) {
        $other = 200; if ($base['RequestedScalePercent'] -eq 200) { $other = 150 }
        $x = Invoke-Collector (With @{ AttemptId = 'other-scale'; RequestedScalePercent = $other })
        Record 'T13' 'a requested scale the monitor does not report: blocked' 'exit 2, scale-mismatch only' ('exit ' + $x.exit + ', [' + (Get-Codes $x) + ']') ($x.exit -eq 2 -and (Get-Codes $x) -eq 'scale-mismatch')
    }

    # --- SYNTHETIC INJECTION: a failure in the second reading only (T21-T23).
    # Windows did NOT produce these failures. A COPY of the collector is made
    # here, lines are added to it right after the second reading is taken,
    # and that copy, with a manifest of its own, is run against the same
    # live fixture. The real collector has no switch for this. Each copy
    # lives in a folder named INJECTED-..., and each report it writes carries
    # window.SYNTHETIC_INJECTION and the hash of the altered copy.
    if ($collected) {
        $marker = '            $window.second = $s2'
        $source = [IO.File]::ReadAllText($collector, [Text.Encoding]::UTF8)
        $occurrences = ([regex]::Matches($source, [regex]::Escape($marker))).Count
        $injections = [ordered]@{
            'thread-not-restored' = "`$s2['collectorThread']['restored'] = `$false"
            'unknown-value'       = "[void]`$s2['unknown'].Add(@{ field = 'synthetic'; reason = 'injected by the synthetic test' })"
            'not-responding'      = "`$s2['notResponding'] = `$true"
        }
        $expectedCode = @{ 'thread-not-restored' = 'geometry-unverified'; 'unknown-value' = 'measurement-unknown'; 'not-responding' = 'window-not-responding' }
        $number = 21
        foreach ($kind in $injections.Keys) {
            $id = 'T' + $number; $number++
            $what = 'INJECTED in a copy, second reading only (' + $kind + '): blocked, and only the second reading is named'
            if ($occurrences -ne 1) { Record $id $what 'the injection point exists exactly once in the collector' ('found ' + $occurrences + ' times') $false; continue }
            $copyDirectory = Join-Path $out ('INJECTED-second-reading-' + $kind)
            New-Item -ItemType Directory -Path $copyDirectory | Out-Null
            $label = "            `$window['SYNTHETIC_INJECTION'] = '" + $kind + " - the second reading was altered by a test copy of the collector; Windows did not report this'"
            $patched = $source.Replace($marker, ($marker + "`r`n" + $label + "`r`n            " + $injections[$kind]))
            [IO.File]::WriteAllText((Join-Path $copyDirectory 'Collect-DpiEvidence.ps1'), $patched, (New-Object Text.UTF8Encoding($false)))
            [IO.File]::Copy((Join-Path $collectorDirectory 'DpiQa.Native.cs'), (Join-Path $copyDirectory 'DpiQa.Native.cs'))
            $copyManifest = [ordered]@{ schema = 'arconte-dpi-qa/harness-manifest/2'; note = 'SYNTHETIC: manifest of an altered test copy, not of the collector'; files = @(
                    [ordered]@{ path = 'Collect-DpiEvidence.ps1'; sha256 = (Get-Sha (Join-Path $copyDirectory 'Collect-DpiEvidence.ps1')) },
                    [ordered]@{ path = 'DpiQa.Native.cs'; sha256 = (Get-Sha (Join-Path $copyDirectory 'DpiQa.Native.cs')) }) }
            [IO.File]::WriteAllText((Join-Path $copyDirectory 'harness-manifest.json'), ($copyManifest | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
            $x = Invoke-Collector (With @{ AttemptId = 'injected-' + $kind; CandidateId = 'SYNTHETIC-INJECTED' }) (Join-Path $copyDirectory 'Collect-DpiEvidence.ps1')
            $ok = $false; $observed = 'exit ' + $x.exit + ' ' + $x.output
            if ($null -ne $x.report) {
                $r2 = $x.report
                $notSecond = @($r2.blockers | Where-Object { -not ([string]$_.detail).StartsWith('second reading') }).Count
                $firstClean = (@($r2.window.first.unknown).Count -eq 0 -and $r2.window.first.collectorThread.restored -eq $true -and $r2.window.first.collectorThread.usedPerMonitor -eq $true -and $r2.window.first.notResponding -eq $false)
                $labelled = ($null -ne $r2.window.PSObject.Properties['SYNTHETIC_INJECTION'])
                $geometryOk = ($kind -ne 'thread-not-restored' -or $r2.geometry.physicalVerified -eq $false)
                $ok = ($x.exit -eq 2 -and $r2.status -eq 'blocked' -and (Get-Codes $x) -match $expectedCode[$kind] -and $notSecond -eq 0 -and $firstClean -and $labelled -and $geometryOk)
                $observed = 'exit ' + $x.exit + ', status ' + $r2.status + ', [' + (Get-Codes $x) + '], blockers not about the second reading ' + $notSecond + ', first reading clean ' + $firstClean + ', labelled ' + $labelled + ', physicalVerified ' + $r2.geometry.physicalVerified
            }
            Record $id $what ('exit 2, blocked, ' + $expectedCode[$kind] + ', 0 blockers about anything else, first reading clean, labelled') $observed ([bool]$ok)
        }
    }

    # --- an unaware window is recorded as such, not rejected for reporting 96
    $unaware = Start-Fixture 'unaware'
    $x = Invoke-Collector (With @{ AttemptId = 'unaware-window'; ProcessId = $unaware.id; WindowHandle = $unaware.hwnd })
    $ok = ($null -ne $x.report -and $x.report.window.first.windowDpiAwareness.awarenessName -eq 'unaware' -and $x.report.window.first.windowDpi -eq 96 -and ([string]$x.report.scale.windowDpiCrossCheck).StartsWith('not-applicable') -and (Get-Codes $x) -notmatch 'scale-ambiguous')
    Record 'T14' 'unaware fixture: awareness unaware, window DPI 96, no scale conclusion drawn from it' 'unaware, 96, not-applicable' ($(if ($null -ne $x.report) { $x.report.window.first.windowDpiAwareness.awarenessName + ', ' + $x.report.window.first.windowDpi + ', ' + $x.report.scale.windowDpiCrossCheck + ', status ' + $x.report.status + ' [' + (Get-Codes $x) + ']' } else { 'exit ' + $x.exit + ' ' + $x.output })) ([bool]$ok)

    # --- the target ends: its old ids no longer name it
    $unaware.process.Kill(); [void]$unaware.process.WaitForExit(10000)
    $x = Invoke-Collector (With @{ AttemptId = 'ended-process'; ProcessId = $unaware.id; WindowHandle = $unaware.hwnd })
    Record 'T15' 'process ended before the collector ran: blocked' 'exit 2, process-absent or process-exited or window-absent' ('exit ' + $x.exit + ', [' + (Get-Codes $x) + ']') ($x.exit -eq 2 -and (Get-Codes $x) -match 'process-absent|process-exited|window-absent')

    # --- arguments and output path
    $x = Invoke-Collector (With @{ CandidateId = '..\escape' })
    Record 'T16' 'a candidate id that is not a plain name: refused' 'exit 3' ('exit ' + $x.exit) ($x.exit -eq 3)
    $target = Join-Path $out 'junction-target'
    New-Item -ItemType Directory -Path $target | Out-Null
    & cmd.exe /c mklink /J "$junction" "$target" | Out-Null
    $x = Invoke-Collector (With @{ AttemptId = 'through-link'; EvidenceRoot = $junction })
    Record 'T17' 'an output root that is a junction: refused, nothing written behind it' 'exit 3, target empty' ('exit ' + $x.exit + ', entries in target ' + @(Get-ChildItem -LiteralPath $target -Force).Count) ($x.exit -eq 3 -and @(Get-ChildItem -LiteralPath $target -Force).Count -eq 0)

    # --- T19: a junction BELOW a legitimate root, where the candidate folder
    # would go. Nothing may be created behind it: its target starts empty and
    # must end empty.
    $midRoot = Split-Path $midJunction -Parent
    $midTarget = Join-Path $out 'intermediate-target'
    New-Item -ItemType Directory -Path $midRoot, $midTarget | Out-Null
    & cmd.exe /c mklink /J "$midJunction" "$midTarget" | Out-Null
    $targetBefore = @(Get-ChildItem -LiteralPath $midTarget -Force).Count
    $x = Invoke-Collector (With @{ AttemptId = 'through-intermediate-link'; EvidenceRoot = $midRoot })
    $targetAfter = @(Get-ChildItem -LiteralPath $midTarget -Force).Count
    $rootEntries = @(Get-ChildItem -LiteralPath $midRoot -Force).Count
    Record 'T19' 'a junction in place of the candidate folder, under a legitimate root: refused, nothing written behind it' 'exit 3, target empty before and after, root holds only the junction' ('exit ' + $x.exit + ', target entries ' + $targetBefore + ' then ' + $targetAfter + ', root entries ' + $rootEntries + ' | ' + $x.output) ($x.exit -eq 3 -and $targetBefore -eq 0 -and $targetAfter -eq 0 -and $rootEntries -eq 1)

    # --- T20: a file where a folder of the path should be
    $fileRoot = Join-Path $out 'file-in-the-way-root'
    New-Item -ItemType Directory -Path $fileRoot | Out-Null
    $fileInTheWay = Join-Path $fileRoot 'SYNTHETIC-FIXTURE'
    [IO.File]::WriteAllText($fileInTheWay, 'synthetic file in the way')
    $fileBefore = Get-Sha $fileInTheWay
    $x = Invoke-Collector (With @{ EvidenceRoot = $fileRoot })
    Record 'T20' 'a file where the candidate folder should be: refused, the file untouched' 'exit 3, same hash, root holds only the file' ('exit ' + $x.exit + ', same hash ' + ($fileBefore -eq (Get-Sha $fileInTheWay)) + ', root entries ' + @(Get-ChildItem -LiteralPath $fileRoot -Force).Count) ($x.exit -eq 3 -and $fileBefore -eq (Get-Sha $fileInTheWay) -and @(Get-ChildItem -LiteralPath $fileRoot -Force).Count -eq 1)

    # --- a harness that is not the one in its manifest does not run
    $tampered = Join-Path $out 'tampered-harness'
    New-Item -ItemType Directory -Path $tampered | Out-Null
    foreach ($name in @('Collect-DpiEvidence.ps1', 'DpiQa.Native.cs', 'harness-manifest.json')) { [IO.File]::Copy((Join-Path $collectorDirectory $name), (Join-Path $tampered $name)) }
    [IO.File]::AppendAllText((Join-Path $tampered 'DpiQa.Native.cs'), "`r`n// one line added by the synthetic test`r`n")
    $tamperedEvidence = Join-Path $out 'tampered-evidence'
    New-Item -ItemType Directory -Path $tamperedEvidence | Out-Null
    $x = Invoke-Collector (With @{ AttemptId = 'tampered'; EvidenceRoot = $tamperedEvidence }) (Join-Path $tampered 'Collect-DpiEvidence.ps1')
    Record 'T18' 'a native source that differs from harness-manifest.json: refused, nothing written' 'exit 3, evidence root empty' ('exit ' + $x.exit + ', entries ' + @(Get-ChildItem -LiteralPath $tamperedEvidence -Force).Count) ($x.exit -eq 3 -and @(Get-ChildItem -LiteralPath $tamperedEvidence -Force).Count -eq 0)
}
finally {
    foreach ($fixture in $fixtures) { if (-not $fixture.HasExited) { $fixture.Kill(); [void]$fixture.WaitForExit(10000) } }
    # The junction itself, as a link: a non-recursive delete does not follow it.
    foreach ($link in @($junction, $midJunction)) { if ([IO.Directory]::Exists($link)) { [IO.Directory]::Delete($link, $false) } }
}

$failed = @($tests | Where-Object { -not $_.ok }).Count
$summary = [ordered]@{
    schema = 'arconte-dpi-qa/synthetic-tests/2'
    synthetic = $true
    environment = 'the machine that ran this script; NOT the example lab VM; ARCONTE was not started'
    certifiesNativeDpi = $false
    injectedTests = 'T21-T23 run an altered COPY of the collector (folders INJECTED-...) that changes the second reading after it is taken. Those failures were injected by the test; Windows did not report them.'
    ranUtc = [DateTime]::UtcNow.ToString('o')
    powershell = $PSVersionTable.PSVersion.ToString()
    computer = $env:COMPUTERNAME
    collectorSha256 = (Get-Sha $collector)
    nativeSha256 = (Get-Sha (Join-Path $collectorDirectory 'DpiQa.Native.cs'))
    total = $tests.Count
    failed = $failed
    tests = $tests.ToArray()
}
[IO.File]::WriteAllText((Join-Path $out 'results.json'), ($summary | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
Write-Output ('{0} tests, {1} failed' -f $tests.Count, $failed)
if ($failed -gt 0) { exit 1 }
exit 0
