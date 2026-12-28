param(
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [string]$Cache = $(if ($env:ELECTRON_BUILDER_CACHE) { $env:ELECTRON_BUILDER_CACHE } else { Join-Path $env:LOCALAPPDATA 'electron-builder\Cache' })
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $EvidenceDirectory) { throw 'Use a new evidence directory; earlier attempts are retained.' }
$root = (New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../../build/installer-visual.nsh')).Path
$harness = Join-Path $PSScriptRoot 'visual-terminal.nsi'
$compiler = Get-ChildItem -LiteralPath $Cache -Filter makensis.exe -Recurse -File |
    Where-Object { $_.Directory.Name -eq 'Bin' } | Select-Object -First 1
if (-not $compiler) { throw "NSIS compiler not found under $Cache" }
$proof = [ordered]@{
    scope = 'Synthetic native MUI labels and no-MUI no-op; no installation, DPI or high-contrast visual acceptance'
    sourceSha256 = (Get-FileHash -LiteralPath $source).Hash
    harnessSha256 = (Get-FileHash -LiteralPath $harness).Hash
    runs = @()
}
try {
    foreach ($mode in @('mui', 'silent')) {
        $program = Join-Path $root "terminal-$mode.exe"
        $result = Join-Path $root "terminal-$mode.json"
        $arguments = @('/V2', '/INPUTCHARSET', 'UTF8', "/DVISUAL=$source", "/DOUT=$program", "/DRESULT=$result")
        if ($mode -eq 'silent') { $arguments += '/DNO_MUI=1' }
        & $compiler.FullName @arguments $harness *> (Join-Path $root "compile-$mode.log")
        if ($LASTEXITCODE -ne 0) { throw "Compilation failed: $mode" }
        $run = Start-Process -FilePath $program -WindowStyle Hidden -PassThru
        if (-not $run.WaitForExit(30000)) {
            # Only this run's newly created, synthetic test process.
            Stop-Process -InputObject $run -Force
            throw "Test did not finish: $mode"
        }
        $run.Refresh()
        $record = [ordered]@{
            mode = $mode; exitCode = $run.ExitCode
            programSha256 = (Get-FileHash -LiteralPath $program).Hash
            result = (Get-Content -LiteralPath $result -Raw | ConvertFrom-Json)
        }
        $proof.runs += $record
        if ($record.exitCode -ne 0 -or -not $record.result.passed -or $record.result.cases -ne 8) { throw "Test failed: $mode" }
    }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $proof.sourceSha256 -or
        (Get-FileHash -LiteralPath $harness).Hash -ne $proof.harnessSha256) { throw 'Source changed during the test' }
    $proof.sourcesUnchanged = $true
} finally {
    $proof | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $root 'proof.json') -Encoding utf8
}
$proof | ConvertTo-Json -Depth 6
