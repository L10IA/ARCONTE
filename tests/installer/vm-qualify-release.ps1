<#
.SYNOPSIS
    Pre-flight and qualification harness for ARCONTE Windows installer releases.

.DESCRIPTION
    Validates candidate installer artifacts, DPI r3 collector integrity, host free RAM,
    read-only VirtualBox VM state, and optional evidence root constraints.
    By default (or with -DryRun), never starts, clones, or modifies any VirtualBox VM.
#>
[CmdletBinding()]
param(
    [Parameter()]
    [string]$CandidateSetupPath = '',

    [Parameter()]
    [string]$CandidateVersion = '',

    [Parameter()]
    [string]$ExpectedSetupSha256 = '',

    [Parameter()]
    [string]$BaselineSetupPath = '',

    [Parameter()]
    [string]$VmName = '',

    [Parameter()]
    [string]$EvidenceRoot = '',

    [Parameter()]
    [double]$MinFreeRamGiB = 6.0,

    [Parameter()]
    [int]$RamSamples = 5,

    [Parameter()]
    [int]$RamSampleIntervalSeconds = 12,

    [Parameter()]
    [string]$ReportPath = '',

    [Parameter()]
    [switch]$DryRun,

    [Parameter()]
    [switch]$ExecuteLive
)

if ([string]::IsNullOrWhiteSpace($VmName)) { throw 'Indique el laboratorio autorizado mediante -VmName.' }
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not ('ArconteVmQualify.ReparseHelper' -as [type])) {
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace ArconteVmQualify {
    public static class ReparseHelper {
        private const uint IO_REPARSE_TAG_SURROGATE = 0x20000000u;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WIN32_FIND_DATAW {
            public uint dwFileAttributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftCreationTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastAccessTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastWriteTime;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint dwReserved0;
            public uint dwReserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string cFileName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)]
            public string cAlternateFileName;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr FindFirstFileW(string lpFileName, out WIN32_FIND_DATAW lpFindFileData);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool FindClose(IntPtr hFindFile);

        private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);

        public static bool IsSurrogateReparsePoint(string path) {
            if (string.IsNullOrWhiteSpace(path)) return false;
            FileAttributes attrs;
            try {
                attrs = File.GetAttributes(path);
            }
            catch {
                return false;
            }
            if ((attrs & FileAttributes.ReparsePoint) == 0) {
                return false;
            }
            string root = Path.GetPathRoot(path);
            string trimmed = path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (!string.IsNullOrEmpty(root) &&
                string.Equals(trimmed, root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)) {
                return true;
            }
            WIN32_FIND_DATAW data;
            IntPtr handle = FindFirstFileW(trimmed, out data);
            if (handle == INVALID_HANDLE_VALUE) {
                return true;
            }
            try {
                return (data.dwReserved0 & IO_REPARSE_TAG_SURROGATE) != 0;
            }
            finally {
                FindClose(handle);
            }
        }
    }
}
'@
}

function Resolve-PsUnresolvedPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}

function Test-HasReparsePointInChain {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter()][switch]$StrictAnyReparse
    )

    $fullPath = Resolve-PsUnresolvedPath -Path $Path
    $current = $fullPath
    while ($current -and $current.Length -gt 0) {
        if (Test-Path -LiteralPath $current) {
            if ($StrictAnyReparse.IsPresent) {
                $item = Get-Item -LiteralPath $current -Force
                if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                    return $true
                }
            }
            else {
                if ([ArconteVmQualify.ReparseHelper]::IsSurrogateReparsePoint($current)) {
                    return $true
                }
            }
        }
        $parent = [System.IO.Path]::GetDirectoryName($current)
        if ($parent -eq $current) {
            break
        }
        $current = $parent
    }
    return $false
}

function Test-RegularFileArtifact {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter()][string]$ExpectedSha256 = '',
        [Parameter()][string]$ExpectedProductVersion = ''
    )

    $result = [ordered]@{
        path                   = $Path
        resolvedPath           = $null
        exists                 = $false
        isRegularFile          = $false
        hasReparsePoint        = $false
        sizeBytes              = $null
        productVersion         = $null
        expectedProductVersion = if ([string]::IsNullOrWhiteSpace($ExpectedProductVersion)) { $null } else { $ExpectedProductVersion.Trim() }
        productVersionMatch    = $null
        sha256                 = $null
        expectedSha256         = if ([string]::IsNullOrWhiteSpace($ExpectedSha256)) { $null } else { $ExpectedSha256.Trim().ToUpperInvariant() }
        sha256Match            = $null
        valid                  = $false
        errors                 = @()
    }

    if ([string]::IsNullOrWhiteSpace($Path)) {
        $result.errors += 'Path is empty.'
        return $result
    }

    if ($Path -match '[\*\?]') {
        $result.errors += 'Path contains invalid wildcard characters.'
        return $result
    }

    $resolved = Resolve-PsUnresolvedPath -Path $Path
    $result.resolvedPath = $resolved

    if (-not (Test-Path -LiteralPath $resolved)) {
        $result.errors += 'File does not exist.'
        return $result
    }

    $item = Get-Item -LiteralPath $resolved -Force
    $result.exists = $true
    $result.resolvedPath = $item.FullName

    if ($item.PSIsContainer) {
        $result.errors += 'Target path is a directory, expected a regular file.'
        return $result
    }

    $reparse = Test-HasReparsePointInChain -Path $item.FullName
    $result.hasReparsePoint = $reparse
    if ($reparse -or [ArconteVmQualify.ReparseHelper]::IsSurrogateReparsePoint($item.FullName)) {
        $result.errors += 'Target file or ancestor directory is a surrogate symlink or junction reparse point.'
        return $result
    }

    $result.isRegularFile = $true
    $result.sizeBytes = [int64]$item.Length

    try {
        $verInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($item.FullName)
        if (-not [string]::IsNullOrWhiteSpace($verInfo.ProductVersion)) {
            $result.productVersion = $verInfo.ProductVersion.Trim()
        }
    }
    catch {
        $result.productVersion = $null
    }

    if (-not [string]::IsNullOrWhiteSpace($ExpectedProductVersion)) {
        $normExpectedVer = $ExpectedProductVersion.Trim()
        $verMatch = ($null -ne $result.productVersion) -and ($result.productVersion -eq $normExpectedVer)
        $result.productVersionMatch = $verMatch
        if (-not $verMatch) {
            $result.errors += "ProductVersion mismatch: expected '$normExpectedVer', actual '$($result.productVersion)'."
            return $result
        }
    }

    $hash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToUpperInvariant()
    $result.sha256 = $hash

    if (-not [string]::IsNullOrWhiteSpace($ExpectedSha256)) {
        $normExpected = $ExpectedSha256.Trim().ToUpperInvariant()
        $match = ($hash -eq $normExpected)
        $result.sha256Match = $match
        if (-not $match) {
            $result.errors += "SHA-256 mismatch: expected $normExpected, actual $hash."
            return $result
        }
    }

    $result.valid = $true
    return $result
}

function Test-DpiCollectorManifest {
    param([Parameter(Mandatory = $true)][string]$InstallerTestsRoot)

    $collectorDir = Join-Path $InstallerTestsRoot 'dpi-collector\collector'
    $manifestPath = Join-Path $collectorDir 'harness-manifest.json'

    $result = [ordered]@{
        manifestPath = $manifestPath
        schema       = $null
        valid        = $false
        files        = @()
        errors       = @()
    }

    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        $result.errors += 'harness-manifest.json not found.'
        return $result
    }

    if ([ArconteVmQualify.ReparseHelper]::IsSurrogateReparsePoint($manifestPath)) {
        $result.errors += 'harness-manifest.json is a symlink or junction.'
        return $result
    }

    try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    }
    catch {
        $result.errors += "Failed to parse harness-manifest.json: $($_.Exception.Message)"
        return $result
    }

    if ($null -eq $manifest -or (-not ($manifest -is [psobject]))) {
        $result.errors += 'harness-manifest.json root is not a JSON object.'
        return $result
    }

    $schemaProp = $manifest.PSObject.Properties['schema']
    if ($null -eq $schemaProp) {
        $result.errors += 'harness-manifest.json missing required "schema" property.'
        return $result
    }
    $schemaVal = [string]$schemaProp.Value
    $result.schema = $schemaVal
    if ($schemaVal -ne 'arconte-dpi-qa/harness-manifest/2') {
        $result.errors += "Unexpected harness-manifest schema '$schemaVal'."
        return $result
    }

    $filesProp = $manifest.PSObject.Properties['files']
    if ($null -eq $filesProp -or $null -eq $filesProp.Value -or ($filesProp.Value -is [string])) {
        $result.errors += 'harness-manifest.json missing required "files" array.'
        return $result
    }
    $entries = @($filesProp.Value)
    if ($entries.Count -eq 0) {
        $result.errors += 'harness-manifest.json "files" array is empty.'
        return $result
    }

    $allOk = $true
    $seenNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $collectorFull = ([System.IO.Path]::GetFullPath($collectorDir)).TrimEnd('\') + '\'

    foreach ($entry in $entries) {
        if ($null -eq $entry -or (-not ($entry -is [psobject]))) {
            $allOk = $false
            $result.errors += 'Malformed entry in harness-manifest.json files list.'
            continue
        }
        $pathProp = $entry.PSObject.Properties['path']
        $shaProp = $entry.PSObject.Properties['sha256']
        if ($null -eq $pathProp -or $null -eq $shaProp -or [string]::IsNullOrWhiteSpace([string]$pathProp.Value) -or [string]::IsNullOrWhiteSpace([string]$shaProp.Value)) {
            $allOk = $false
            $result.errors += 'Manifest file entry missing path or sha256 property.'
            continue
        }

        $relName = ([string]$pathProp.Value).Trim()
        if ($relName -notmatch '^[A-Za-z0-9._-]+$') {
            $allOk = $false
            $result.errors += "Invalid manifest filename '$relName' (must match ^[A-Za-z0-9._-]+$)."
            continue
        }
        if (-not $seenNames.Add($relName)) {
            $allOk = $false
            $result.errors += "Duplicate manifest filename '$relName'."
            continue
        }

        $filePath = [System.IO.Path]::GetFullPath((Join-Path $collectorDir $relName))
        if (-not $filePath.StartsWith($collectorFull, [System.StringComparison]::OrdinalIgnoreCase)) {
            $allOk = $false
            $result.errors += "Resolved path escapes collector directory for '$relName'."
            continue
        }

        $expected = ([string]$shaProp.Value).Trim().ToUpperInvariant()
        $actual = $null
        $match = $false

        if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
            $allOk = $false
            $result.errors += "Missing collector file '$relName'."
        }
        elseif ([ArconteVmQualify.ReparseHelper]::IsSurrogateReparsePoint($filePath)) {
            $allOk = $false
            $result.errors += "Collector file '$relName' is a symlink or junction."
        }
        else {
            $actual = (Get-FileHash -LiteralPath $filePath -Algorithm SHA256).Hash.ToUpperInvariant()
            $match = ($actual -eq $expected)
            if (-not $match) {
                $allOk = $false
                $result.errors += "SHA-256 mismatch for '$relName'."
            }
        }

        $result.files += [ordered]@{
            path     = $relName
            expected = $expected
            actual   = $actual
            match    = $match
        }
    }

    foreach ($requiredFile in @('Collect-DpiEvidence.ps1', 'DpiQa.Native.cs')) {
        if (-not $seenNames.Contains($requiredFile)) {
            $allOk = $false
            $result.errors += "harness-manifest.json must include required file '$requiredFile'."
        }
    }

    $result.valid = $allOk
    return $result
}

function Get-HostFreeRamGiB {
    try {
        $freeKiB = $null
        if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) {
            $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
            if ($null -eq $os -or $null -eq $os.FreePhysicalMemory) {
                return $null
            }
            $freeKiB = [double]$os.FreePhysicalMemory
        }
        else {
            $os = Get-WmiObject -Class Win32_OperatingSystem -ErrorAction Stop
            if ($null -eq $os -or $null -eq $os.FreePhysicalMemory) {
                return $null
            }
            $freeKiB = [double]$os.FreePhysicalMemory
        }
        return [math]::Round(($freeKiB / 1048576.0), 3)
    }
    catch {
        return $null
    }
}

function Get-VirtualBoxReadOnlyStatus {
    param([Parameter(Mandatory = $true)][string]$Name)

    $vboxExe = $null
    $cmd = Get-Command 'VBoxManage.exe' -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) {
        $vboxExe = $cmd.Source
    }
    else {
        $defaultPath = Join-Path $env:ProgramFiles 'Oracle\VirtualBox\VBoxManage.exe'
        if (Test-Path -LiteralPath $defaultPath -PathType Leaf) {
            $vboxExe = $defaultPath
        }
    }

    $status = [ordered]@{
        vboxManageAvailable = [bool]$vboxExe
        vboxManagePath      = $vboxExe
        vmName              = $Name
        vmExists            = $false
        vmState             = $null
        readOnlyChecked     = $false
        note                = $null
    }

    if (-not $vboxExe) {
        $status.note = 'VBoxManage.exe not found on PATH or default Program Files location.'
        return $status
    }

    $status.readOnlyChecked = $true
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $rawOut = & $vboxExe showvminfo $Name --machinereadable 2>&1
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $prevPref
    }

    if ($exitCode -ne 0) {
        $status.vmExists = $false
        $status.note = "VM '$Name' not found or unreadable (exit $exitCode)."
        return $status
    }

    $status.vmExists = $true
    foreach ($line in $rawOut) {
        $text = [string]$line
        if ($text -match '^VMState="([^"]+)"') {
            $status.vmState = $Matches[1]
            break
        }
    }
    if (-not $status.vmState) {
        $status.vmState = 'unknown'
    }
    return $status
}

function Test-EvidenceRootPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    $result = [ordered]@{
        path            = $Path
        valid           = $false
        isUnc           = $false
        isOneDrive      = $false
        isLocalFixed    = $false
        hasReparsePoint = $false
        driveRoot       = $null
        errors          = @()
    }

    if ([string]::IsNullOrWhiteSpace($Path)) {
        $result.errors += 'EvidenceRoot is empty.'
        return $result
    }

    if ($Path.StartsWith('\\') -or $Path.StartsWith('//')) {
        $result.isUnc = $true
        $result.errors += 'EvidenceRoot must not be a UNC network path.'
        return $result
    }

    if ($Path -match '[\*\?]') {
        $result.errors += 'EvidenceRoot contains invalid wildcard characters.'
        return $result
    }

    $fullPath = Resolve-PsUnresolvedPath -Path $Path
    if (Test-Path -LiteralPath $fullPath -PathType Leaf) {
        $result.errors += 'EvidenceRoot points to an existing regular file instead of a directory.'
        return $result
    }

    if ($fullPath -match '(?i)(^|\\)OneDrive(\\|$)') {
        $result.isOneDrive = $true
        $result.errors += 'EvidenceRoot must not be inside a OneDrive folder.'
        return $result
    }

    foreach ($envVar in @('OneDrive', 'OneDriveConsumer', 'OneDriveCommercial')) {
        $odRoot = [Environment]::GetEnvironmentVariable($envVar)
        if (-not [string]::IsNullOrWhiteSpace($odRoot)) {
            $normOd = [System.IO.Path]::GetFullPath($odRoot).TrimEnd('\')
            if ($fullPath.Equals($normOd, [System.StringComparison]::OrdinalIgnoreCase) -or
                $fullPath.StartsWith($normOd + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
                $result.isOneDrive = $true
                $result.errors += 'EvidenceRoot must not be inside a OneDrive-synced directory.'
                return $result
            }
        }
    }

    $root = [System.IO.Path]::GetPathRoot($fullPath)
    $result.driveRoot = $root
    try {
        $driveInfo = New-Object System.IO.DriveInfo($root)
        $result.isLocalFixed = ($driveInfo.DriveType -eq [System.IO.DriveType]::Fixed)
        if (-not $result.isLocalFixed) {
            $result.errors += "EvidenceRoot drive '$root' is not a local fixed disk (DriveType=$($driveInfo.DriveType))."
            return $result
        }
    }
    catch {
        $result.errors += "Unable to inspect drive '$root': $($_.Exception.Message)"
        return $result
    }

    $hasReparse = Test-HasReparsePointInChain -Path $fullPath -StrictAnyReparse
    $result.hasReparsePoint = $hasReparse
    if ($hasReparse) {
        $result.errors += 'EvidenceRoot or one of its parent directories is a symlink or reparse point.'
        return $result
    }

    $result.valid = $true
    return $result
}

function Test-ReportOutputPath {
    param(
        [Parameter(Mandatory = $true)][string]$ReportPath,
        [Parameter()][string]$CandidateResolvedPath = '',
        [Parameter()][string]$BaselineResolvedPath = '',
        [Parameter(Mandatory = $true)][string]$InstallerTestsRoot
    )

    if ([string]::IsNullOrWhiteSpace($ReportPath)) {
        return [ordered]@{ provided = $false; resolvedPath = $null; valid = $true; errors = @() }
    }

    $errors = @()
    if ($ReportPath.StartsWith('\\') -or $ReportPath.StartsWith('//')) {
        $errors += 'ReportPath must not be a UNC network path.'
    }
    if ($ReportPath -match '[\*\?]') {
        $errors += 'ReportPath contains invalid wildcard characters.'
    }
    $resolved = Resolve-PsUnresolvedPath -Path $ReportPath
    if (Test-Path -LiteralPath $resolved) {
        $errors += "ReportPath already exists and will not be overwritten: '$resolved'."
    }
    if (Test-HasReparsePointInChain -Path $resolved) {
        $errors += 'ReportPath or an ancestor directory is a surrogate symlink or junction.'
    }
    if (-not [string]::IsNullOrWhiteSpace($CandidateResolvedPath) -and
        $resolved.Equals($CandidateResolvedPath, [System.StringComparison]::OrdinalIgnoreCase)) {
        $errors += 'ReportPath must not collide with CandidateSetupPath.'
    }
    if (-not [string]::IsNullOrWhiteSpace($BaselineResolvedPath) -and
        $resolved.Equals($BaselineResolvedPath, [System.StringComparison]::OrdinalIgnoreCase)) {
        $errors += 'ReportPath must not collide with BaselineSetupPath.'
    }
    $dpiCollectorRoot = ([System.IO.Path]::GetFullPath((Join-Path $InstallerTestsRoot 'dpi-collector'))).TrimEnd('\') + '\'
    if ($resolved.StartsWith($dpiCollectorRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        $errors += 'ReportPath must not be written inside tests/installer/dpi-collector/.'
    }

    return [ordered]@{
        provided     = $true
        resolvedPath = $resolved
        valid        = ($errors.Count -eq 0)
        errors       = $errors
    }
}

# Resolve default CandidateSetupPath cleanly
if ([string]::IsNullOrWhiteSpace($CandidateSetupPath)) {
    $relFromScript = Resolve-PsUnresolvedPath -Path (Join-Path $PSScriptRoot '..\..\dist\ARCONTE-Setup-x64.exe')
    $relFromCwd = Resolve-PsUnresolvedPath -Path 'dist\ARCONTE-Setup-x64.exe'
    if (Test-Path -LiteralPath $relFromScript) {
        $CandidateSetupPath = $relFromScript
    }
    elseif (Test-Path -LiteralPath $relFromCwd) {
        $CandidateSetupPath = $relFromCwd
    }
    else {
        $CandidateSetupPath = $relFromScript
    }
}

$isDryRun = $DryRun.IsPresent -or (-not $ExecuteLive.IsPresent)

$candidateCheck = Test-RegularFileArtifact `
    -Path $CandidateSetupPath `
    -ExpectedSha256 $ExpectedSetupSha256 `
    -ExpectedProductVersion $CandidateVersion

$baselineCheck = $null
if (-not [string]::IsNullOrWhiteSpace($BaselineSetupPath)) {
    $baselineCheck = Test-RegularFileArtifact -Path $BaselineSetupPath
}

$reportCheck = Test-ReportOutputPath `
    -ReportPath $ReportPath `
    -CandidateResolvedPath ([string]$candidateCheck.resolvedPath) `
    -BaselineResolvedPath $(if ($baselineCheck) { [string]$baselineCheck.resolvedPath } else { '' }) `
    -InstallerTestsRoot $PSScriptRoot

if (-not $reportCheck.valid) {
    throw ($reportCheck.errors -join ' ')
}

$dpiManifestCheck = Test-DpiCollectorManifest -InstallerTestsRoot $PSScriptRoot

$currentFreeRamGiB = Get-HostFreeRamGiB
$ramGatePassedNow = ($null -ne $currentFreeRamGiB) -and ($currentFreeRamGiB -ge $MinFreeRamGiB)
$plannedWindowSeconds = if ($RamSamples -gt 1) { ($RamSamples - 1) * $RamSampleIntervalSeconds } else { 0 }

$ramGate = [ordered]@{
    minFreeRamGiB             = $MinFreeRamGiB
    requiredSamples           = $RamSamples
    sampleIntervalSeconds     = $RamSampleIntervalSeconds
    requiredWindowSeconds     = $plannedWindowSeconds
    elapsedWindowSeconds      = $null
    currentFreeRamGiB         = $currentFreeRamGiB
    meetsThresholdNow         = $ramGatePassedNow
    liveSamples               = @()
    liveGatePassed            = $null
}

$vboxStatus = Get-VirtualBoxReadOnlyStatus -Name $VmName

$evidenceCheck = $null
if (-not [string]::IsNullOrWhiteSpace($EvidenceRoot)) {
    $evidenceCheck = Test-EvidenceRootPath -Path $EvidenceRoot
}

$phases = @(
    [ordered]@{
        phase       = 1
        id          = 'cold-clone-and-ram-gate'
        title       = 'Cold clone prefix and host RAM gate'
        description = "Verify $($RamSamples) consecutive host RAM samples >= $($MinFreeRamGiB) GiB across $($plannedWindowSeconds)s (>= 45s) while '$VmName' is poweroff."
        status      = if ($isDryRun) { 'planned' } else { 'pending' }
    },
    [ordered]@{
        phase       = 2
        id          = 'clean-install-and-manifest'
        title       = 'Clean install and NSIS payload manifest verification'
        description = 'Install candidate cleanly and validate ARCONTE.exe, resources/app.asar, resources/mcp-bridges/src/bridge-policy.mjs, resources/arconte-bar/ArconteBar.exe, resources/egm/LICENSE, resources/egm/NOTICE, and NSIS manifest >= 687 files.'
        requiredArtifacts = @(
            'ARCONTE.exe',
            'resources/app.asar',
            'resources/mcp-bridges/src/bridge-policy.mjs',
            'resources/arconte-bar/ArconteBar.exe',
            'resources/egm/LICENSE',
            'resources/egm/NOTICE'
        )
        minNsisManifestFiles = 687
        status      = if ($isDryRun) { 'planned' } else { 'pending' }
    },
    [ordered]@{
        phase       = 3
        id          = 'upgrade-from-baseline'
        title       = 'Upgrade from 0.1.11 / 0.1.13 baseline preserving data'
        description = 'Upgrade from baseline 0.1.11 or 0.1.13 installation and verify user data, tasks, and SQLite state preservation.'
        supportedBaselines = @('0.1.11', '0.1.13')
        status      = if ($isDryRun) { 'planned' } else { 'pending' }
    },
    [ordered]@{
        phase       = 4
        id          = 'dpi-r3-collection'
        title       = 'DPI r3 evidence collection across scales'
        description = 'Run dpi-collector/collector/Collect-DpiEvidence.ps1 at Windows display scales 100%, 125%, 150%, and 200%.'
        scalesPercent = @(100, 125, 150, 200)
        status      = if ($isDryRun) { 'planned' } else { 'pending' }
    },
    [ordered]@{
        phase       = 5
        id          = 'clean-uninstall'
        title       = 'Clean uninstallation'
        description = 'Execute registered uninstaller and verify clean removal of binaries and shortcuts.'
        status      = if ($isDryRun) { 'planned' } else { 'pending' }
    }
)

$hardErrors = @()
if (-not $candidateCheck.valid) {
    $hardErrors += 'Candidate setup validation failed.'
}
if ($baselineCheck -and (-not $baselineCheck.valid)) {
    $hardErrors += 'Baseline setup validation failed.'
}
if (-not $dpiManifestCheck.valid) {
    $hardErrors += 'DPI collector harness-manifest.json integrity check failed.'
}
if ($evidenceCheck -and (-not $evidenceCheck.valid)) {
    $hardErrors += 'EvidenceRoot validation failed.'
}
if ($null -eq $currentFreeRamGiB) {
    $hardErrors += 'Unable to query Win32_OperatingSystem.FreePhysicalMemory.'
}

if (-not $isDryRun) {
    if ($MinFreeRamGiB -lt 6.0) {
        $hardErrors += 'Live execution requires MinFreeRamGiB >= 6.0.'
    }
    if ($RamSamples -lt 5) {
        $hardErrors += 'Live execution requires RamSamples >= 5.'
    }
    if ($RamSampleIntervalSeconds -lt 1 -or $plannedWindowSeconds -lt 45) {
        $hardErrors += 'Live execution requires at least 45 seconds across RAM samples.'
    }
    if (-not $vboxStatus.vmExists) {
        $hardErrors += "Live execution requested, but VirtualBox VM '$VmName' is not available."
    }
    elseif ($vboxStatus.vmState -ne 'poweroff') {
        $hardErrors += "Live execution requires VirtualBox VM '$VmName' in 'poweroff' state (current: '$($vboxStatus.vmState)')."
    }

    if ($hardErrors.Count -eq 0) {
        $samples = @()
        $allPassed = $true
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        for ($i = 1; $i -le $RamSamples; $i++) {
            $freeGiB = Get-HostFreeRamGiB
            $ok = ($null -ne $freeGiB) -and ($freeGiB -ge $MinFreeRamGiB)
            if (-not $ok) { $allPassed = $false }
            $samples += [ordered]@{
                sampleIndex    = $i
                timestampUtc   = (Get-Date).ToUniversalTime().ToString('o')
                freeRamGiB     = $freeGiB
                meetsThreshold = $ok
            }
            if ($i -lt $RamSamples) {
                Start-Sleep -Seconds $RamSampleIntervalSeconds
            }
        }
        $sw.Stop()
        $ramGate.elapsedWindowSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 3)
        $ramGate.liveSamples = $samples
        $windowOk = ($sw.Elapsed.TotalSeconds -ge 45.0)
        $ramGate.liveGatePassed = ($allPassed -and $windowOk)
        if (-not $allPassed) {
            $hardErrors += "Host free RAM gate failed: at least one sample was below $MinFreeRamGiB GiB or unreadable."
        }
        elseif (-not $windowOk) {
            $hardErrors += "Host free RAM sampling window ($($ramGate.elapsedWindowSeconds)s) was shorter than 45s."
        }
        else {
            $hardErrors += 'Live VM orchestration requires interactive approval: run phases inside the disposable VM clone via Guest Control after RAM gate passes.'
        }
    }
}

$overallStatus = if ($hardErrors.Count -eq 0) {
    # A dry run only checks inputs and prints the plan; nothing is installed or run in the VM,
    # so it must not read as a passed qualification.
    if ($isDryRun) { 'dry-run-preflight-only' } else { 'passed' }
}
else {
    'failed'
}

$report = [ordered]@{
    schema            = 'arconte-vm-qualify-release/1'
    generatedAtUtc    = (Get-Date).ToUniversalTime().ToString('o')
    mode              = if ($isDryRun) { 'dry-run' } else { 'live' }
    powershellVersion = $PSVersionTable.PSVersion.ToString()
    candidateVersion  = if ([string]::IsNullOrWhiteSpace($CandidateVersion)) { $null } else { $CandidateVersion.Trim() }
    overallStatus     = $overallStatus
    hardErrors        = $hardErrors
    checks            = [ordered]@{
        candidateSetup    = $candidateCheck
        baselineSetup     = $baselineCheck
        dpiCollector      = $dpiManifestCheck
        ramGate           = $ramGate
        virtualBox        = $vboxStatus
        evidenceRoot      = $evidenceCheck
    }
    phases            = $phases
}

$json = $report | ConvertTo-Json -Depth 8

if ($reportCheck.provided) {
    $resolvedReport = [string]$reportCheck.resolvedPath
    $reportDir = [System.IO.Path]::GetDirectoryName($resolvedReport)
    if (-not [string]::IsNullOrWhiteSpace($reportDir) -and (-not (Test-Path -LiteralPath $reportDir))) {
        New-Item -ItemType Directory -Path $reportDir -Force | Out-Null
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $fs = [System.IO.File]::Open($resolvedReport, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
        $writer = New-Object System.IO.StreamWriter($fs, $utf8NoBom)
        try {
            $writer.Write($json)
        }
        finally {
            $writer.Dispose()
        }
    }
    finally {
        $fs.Dispose()
    }
}

Write-Output $json

if ($hardErrors.Count -gt 0) {
    exit 1
}
exit 0
