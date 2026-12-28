# Derives the bitmaps of the installer's side panel from the approved artwork.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File build\generate-installer-visual.ps1 -Package <approved visual package>
#   ... -Verify      derives again in memory and compares with what is in build\installer-visual
#
# The approved package is private and stays where it is: it is only read. Nothing is drawn,
# recoloured or regenerated here. Every output pixel is the average of the source pixels it
# covers (an exact area average, in plain arithmetic), of a crop that keeps the proportions
# of the original. NSIS needs 24-bit BMP files; that is the only reason these files exist.
#
# The logo is not touched: build\assets\arconte.ico and arconte.png are not read or written.
# The lockup of mark and name comes from the package's own composition on its own background.
#
# Windows PowerShell 5.1 or PowerShell 7 on Windows. No Electron, no browser, no network.
#
# -Adjustment is the approved complement v7.1 of the installer (its orange progress): a folder with
# estado-revision.json and installer-orange.css. Its colours and sizes are read from there and
# written to metrics.nsh, so that the NSIS script does not carry them a second time. Read only.
param(
    [Parameter(Mandatory)][string]$Package,
    [Parameter(Mandatory)][string]$Adjustment,
    [string]$Output = '',
    [switch]$Verify
)
$ErrorActionPreference = 'Stop'
# (Windows PowerShell 5.1 does not yet know the folder of the script while it reads the parameters.)
if (-not $Output) { $Output = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'installer-visual' }
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -TypeDefinition @'
using System;
public static class ArconteRaster {
    static byte Round(double value) { int i = (int)Math.Floor(value + 0.5); return (byte)(i < 0 ? 0 : (i > 255 ? 255 : i)); }
    // src: BGRA, top-down. The crop (cx, cy, cw, ch) is in source pixels and may fall between pixels.
    // Each output pixel is the average of what it covers, over the background where the source is transparent.
    public static byte[] AreaAverage(byte[] src, int sw, int sh, double cx, double cy, double cw, double ch, int ow, int oh, byte bgB, byte bgG, byte bgR) {
        byte[] dst = new byte[ow * oh * 3];
        double sx = cw / ow, sy = ch / oh;
        for (int y = 0; y < oh; y++) {
            double y0 = cy + y * sy, y1 = cy + (y + 1) * sy;
            int iy0 = (int)Math.Floor(y0), iy1 = (int)Math.Ceiling(y1);
            for (int x = 0; x < ow; x++) {
                double x0 = cx + x * sx, x1 = cx + (x + 1) * sx;
                int ix0 = (int)Math.Floor(x0), ix1 = (int)Math.Ceiling(x1);
                double b = 0, g = 0, r = 0, a = 0, area = 0;
                for (int yy = iy0; yy < iy1; yy++) {
                    double wy = Math.Min(y1, yy + 1) - Math.Max(y0, yy);
                    if (wy <= 0) continue;
                    for (int xx = ix0; xx < ix1; xx++) {
                        double wx = Math.Min(x1, xx + 1) - Math.Max(x0, xx);
                        if (wx <= 0) continue;
                        double w = wx * wy;
                        area += w;
                        if (yy < 0 || yy >= sh || xx < 0 || xx >= sw) continue;   // outside the source: background
                        int p = (yy * sw + xx) * 4;
                        double alpha = src[p + 3] / 255.0;
                        b += w * alpha * src[p]; g += w * alpha * src[p + 1]; r += w * alpha * src[p + 2]; a += w * alpha;
                    }
                }
                int q = (y * ow + x) * 3;
                double rest = area <= 0 ? 1 : 1 - a / area;
                if (area <= 0) area = 1;
                dst[q] = Round(b / area + bgB * rest); dst[q + 1] = Round(g / area + bgG * rest); dst[q + 2] = Round(r / area + bgR * rest);
            }
        }
        return dst;
    }
    // 24-bit BMP, bottom-up, rows padded to four bytes.
    public static byte[] Bmp24(byte[] bgr, int w, int h) {
        int stride = (w * 3 + 3) & ~3;
        byte[] file = new byte[54 + stride * h];
        file[0] = 0x42; file[1] = 0x4D;
        BitConverter.GetBytes(file.Length).CopyTo(file, 2); BitConverter.GetBytes(54).CopyTo(file, 10); BitConverter.GetBytes(40).CopyTo(file, 14);
        BitConverter.GetBytes(w).CopyTo(file, 18); BitConverter.GetBytes(h).CopyTo(file, 22);
        BitConverter.GetBytes((short)1).CopyTo(file, 26); BitConverter.GetBytes((short)24).CopyTo(file, 28);
        BitConverter.GetBytes(stride * h).CopyTo(file, 34); BitConverter.GetBytes(2835).CopyTo(file, 38); BitConverter.GetBytes(2835).CopyTo(file, 42);
        for (int y = 0; y < h; y++) Buffer.BlockCopy(bgr, y * w * 3, file, 54 + (h - 1 - y) * stride, w * 3);
        return file;
    }
    // The box of everything opaque that is not the colour of the first pixel. A transparent pixel is
    // ground, not content: the composition is exported with a transparent edge one pixel wide.
    public static int[] ContentBox(byte[] src, int sw, int sh, int tolerance) {
        int x0 = sw, y0 = sh, x1 = -1, y1 = -1;
        for (int y = 0; y < sh; y++) for (int x = 0; x < sw; x++) {
            int p = (y * sw + x) * 4;
            if (src[p + 3] < 128) continue;
            if (Math.Abs(src[p] - src[0]) > tolerance || Math.Abs(src[p + 1] - src[1]) > tolerance || Math.Abs(src[p + 2] - src[2]) > tolerance) {
                if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
            }
        }
        return new int[] { x0, y0, x1 + 1, y1 + 1 };
    }
    // Mean of each channel, of a BGR buffer or of a crop of a BGRA one: what must not move when an image is made smaller.
    public static double[] Mean(byte[] bgr) { double b = 0, g = 0, r = 0; int n = bgr.Length / 3; for (int i = 0; i < n; i++) { b += bgr[i * 3]; g += bgr[i * 3 + 1]; r += bgr[i * 3 + 2]; } return new double[] { b / n, g / n, r / n }; }
}
'@
function Sha256([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
function Sha256Bytes([byte[]]$Bytes) { $sha = [Security.Cryptography.SHA256]::Create(); try { ([BitConverter]::ToString($sha.ComputeHash($Bytes))).Replace('-', '') } finally { $sha.Dispose() } }
# Any image the system decodes (PNG, WebP), as BGRA top-down.
function Read-Image([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $frame = [Windows.Media.Imaging.BitmapDecoder]::Create($stream, 'PreservePixelFormat', 'OnLoad').Frames[0]
        $converted = New-Object Windows.Media.Imaging.FormatConvertedBitmap($frame, [Windows.Media.PixelFormats]::Bgra32, $null, 0)
        $pixels = New-Object byte[] ($converted.PixelWidth * $converted.PixelHeight * 4)
        $converted.CopyPixels($pixels, $converted.PixelWidth * 4, 0)
        [pscustomobject]@{ pixels = $pixels; width = $converted.PixelWidth; height = $converted.PixelHeight }
    } finally { $stream.Dispose() }
}
$Package = (Resolve-Path -LiteralPath $Package).Path
# The panel is 164 pixels wide at 100 %; everything is derived at twice that, and Windows makes it
# smaller at run time (never larger, up to 200 %). The scene keeps the proportion it has in the approved design.
$sceneWidth = 328; $sceneHeight = 304
$lockupHeight = 60
$scenes = [ordered]@{
    'bienvenida' = '09-instalador-cuentas-importacion\assets\arquitectura.webp'
    'ubicacion'  = '09-instalador-cuentas-importacion\assets\instalador\02-ubicacion.png'
    'accesos'    = '09-instalador-cuentas-importacion\assets\instalador\03-accesos.png'
    'resumen'    = '09-instalador-cuentas-importacion\assets\instalador\04-revision.png'
    'instalando' = '09-instalador-cuentas-importacion\assets\instalador\05-instalacion.png'
    'listo'      = '09-instalador-cuentas-importacion\assets\instalador\06-listo.png'
    'conservar'  = '09-instalador-cuentas-importacion\assets\instalador\07-conservar.png'
}
$lockupSource = '01-identidad\composiciones\horizontal-oscuro.png'
$outputs = [ordered]@{}; $records = New-Object Collections.Generic.List[object]

# The lockup: the package's composition of mark and name on its dark background, cut to its content.
$image = Read-Image (Join-Path $Package $lockupSource)
$background = [byte[]]($image.pixels[0], $image.pixels[1], $image.pixels[2])
if ($image.pixels[3] -ne 255) { throw 'The lockup composition is expected to have an opaque background' }
# The composition has a faint texture on its ground; only what clearly stands out from it is content.
$box = [ArconteRaster]::ContentBox($image.pixels, $image.width, $image.height, 40)
$boxWidth = $box[2] - $box[0]; $boxHeight = $box[3] - $box[1]
if ($boxWidth -le 0 -or $boxHeight -le 0) { throw 'The lockup composition has no content' }
$lockupWidth = [int][Math]::Ceiling($lockupHeight * $boxWidth / $boxHeight)
# The crop has exactly the proportion of the output, centred on the content: what it adds around it is background.
$cropHeight = [double]$boxHeight; $cropWidth = $cropHeight * $lockupWidth / $lockupHeight
$cropX = $box[0] - ($cropWidth - $boxWidth) / 2; $cropY = [double]$box[1]
$bgr = [ArconteRaster]::AreaAverage($image.pixels, $image.width, $image.height, $cropX, $cropY, $cropWidth, $cropHeight, $lockupWidth, $lockupHeight, $background[0], $background[1], $background[2])
$outputs['lockup.bmp'] = [ArconteRaster]::Bmp24($bgr, $lockupWidth, $lockupHeight)
$records.Add([ordered]@{ file = 'lockup.bmp'; width = $lockupWidth; height = $lockupHeight; sha256 = (Sha256Bytes $outputs['lockup.bmp']); source = $lockupSource.Replace('\', '/'); sourceSha256 = (Sha256 (Join-Path $Package $lockupSource)); sourceSize = "$($image.width)x$($image.height)"
        crop = [ordered]@{ x = [Math]::Round($cropX, 4); y = [Math]::Round($cropY, 4); width = [Math]::Round($cropWidth, 4); height = [Math]::Round($cropHeight, 4) }
        contentBox = [ordered]@{ left = $box[0]; top = $box[1]; right = $box[2]; bottom = $box[3]; tolerance = 40 }; method = 'area average of the content box, over the composition''s own background'; meanBgr = @([ArconteRaster]::Mean($bgr) | ForEach-Object { [Math]::Round($_, 3) }) })

foreach ($name in $scenes.Keys) {
    $image = Read-Image (Join-Path $Package $scenes[$name])
    # Cover, centred: the largest crop of the original with the proportion of the panel's picture.
    $cropWidth = [double]$image.width; $cropHeight = $cropWidth * $sceneHeight / $sceneWidth
    if ($cropHeight -gt $image.height) { $cropHeight = [double]$image.height; $cropWidth = $cropHeight * $sceneWidth / $sceneHeight }
    $cropX = ($image.width - $cropWidth) / 2; $cropY = ($image.height - $cropHeight) / 2
    $bgr = [ArconteRaster]::AreaAverage($image.pixels, $image.width, $image.height, $cropX, $cropY, $cropWidth, $cropHeight, $sceneWidth, $sceneHeight, $background[0], $background[1], $background[2])
    # The same crop averaged down to a single pixel: its mean colour, by the same arithmetic, to compare with the mean of the output.
    $whole = [ArconteRaster]::AreaAverage($image.pixels, $image.width, $image.height, $cropX, $cropY, $cropWidth, $cropHeight, 1, 1, 0, 0, 0)
    $mean = [ArconteRaster]::Mean($bgr)
    $drift = [Math]::Max([Math]::Max([Math]::Abs($mean[0] - $whole[0]), [Math]::Abs($mean[1] - $whole[1])), [Math]::Abs($mean[2] - $whole[2]))
    if ($drift -gt 1) { throw "The mean colour of $name moved by $drift" }
    $file = "scene-$name.bmp"
    $outputs[$file] = [ArconteRaster]::Bmp24($bgr, $sceneWidth, $sceneHeight)
    $records.Add([ordered]@{ file = $file; width = $sceneWidth; height = $sceneHeight; sha256 = (Sha256Bytes $outputs[$file]); source = $scenes[$name].Replace('\', '/'); sourceSha256 = (Sha256 (Join-Path $Package $scenes[$name])); sourceSize = "$($image.width)x$($image.height)"
            crop = [ordered]@{ x = [Math]::Round($cropX, 4); y = [Math]::Round($cropY, 4); width = [Math]::Round($cropWidth, 4); height = [Math]::Round($cropHeight, 4) }; method = 'area average of a centred crop with the proportion of the panel picture'
            meanBgr = @($mean | ForEach-Object { [Math]::Round($_, 3) }); meanBgrOfSourceCrop = @($whole | ForEach-Object { [int]$_ }); meanDrift = [Math]::Round($drift, 3) })
}
# What the NSIS script needs to know about these files, so that no size or colour is written twice.
$colorref = '0x00{0:X2}{1:X2}{2:X2}' -f $background[0], $background[1], $background[2]
$rgb = '{0:X2}{1:X2}{2:X2}' -f $background[2], $background[1], $background[0]
$metrics = @(
    '; Written by build/generate-installer-visual.ps1 together with the bitmaps next to it. Do not edit.',
    "!define ARCONTE_VISUAL_SCENE_WIDTH $sceneWidth", "!define ARCONTE_VISUAL_SCENE_HEIGHT $sceneHeight",
    "!define ARCONTE_VISUAL_LOCKUP_WIDTH $lockupWidth", "!define ARCONTE_VISUAL_LOCKUP_HEIGHT $lockupHeight"
    "; The background of the package's own lockup composition: the colour of the panel.",
    "!define ARCONTE_VISUAL_PANEL_COLORREF $colorref", "!define ARCONTE_VISUAL_PANEL_RGB `"$rgb`""
)
# The complement v7.1: what its record of the approved design says, checked against the variables of
# its style sheet. One disagreement between the two and nothing is written.
$Adjustment = (Resolve-Path -LiteralPath $Adjustment).Path
$statePath = Join-Path $Adjustment 'estado-revision.json'; $cssPath = Join-Path $Adjustment 'installer-orange.css'
$state = [IO.File]::ReadAllText($statePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$css = [IO.File]::ReadAllText($cssPath, [Text.Encoding]::UTF8)
function Css-Variable([string]$Name) { $m = [regex]::Match($css, '(?m)^\s*--' + [regex]::Escape($Name) + '\s*:\s*([^;]+);'); if (-not $m.Success) { throw "The style sheet of the complement has no --$Name" }; $m.Groups[1].Value.Trim() }
function Rgb([string]$Hex) { if ($Hex -notmatch '^#([0-9A-Fa-f]{6})$') { throw "Not a colour: $Hex" }; $Matches[1].ToUpperInvariant() }
function Colorref([string]$RgbHex) { '0x00{0}{1}{2}' -f $RgbHex.Substring(4, 2), $RgbHex.Substring(2, 2), $RgbHex.Substring(0, 2) }
$design = [ordered]@{
    progress = Rgb $state.design.fill; track = Rgb $state.design.track; ink = Rgb $state.design.text
    height = [int]$state.design.heightPx; radius = [int]$state.design.radiusPx; stageRadius = [int]$state.design.activeStageRadiusPx; stageLabel = [string]$state.design.activeStageLabel
}
$agree = ((Rgb (Css-Variable 'installer-progress')) -eq $design.progress) -and ((Rgb (Css-Variable 'installer-progress-track')) -eq $design.track) -and ((Rgb (Css-Variable 'installer-progress-ink')) -eq $design.ink) -and
    ((Rgb (Css-Variable 'installer-progress-surface')) -eq $design.track) -and ((Css-Variable 'installer-progress-height') -eq "$($design.height)px") -and ((Css-Variable 'installer-progress-radius') -eq "$($design.radius)px") -and
    ($css -match '\.install-main \.stage\.active\s*\{[^}]*border-radius:\s*' + $design.stageRadius + 'px')
if (-not $agree) { throw 'estado-revision.json and installer-orange.css of the complement do not say the same' }
if ($state.cssSha256 -and ($state.cssSha256.ToUpperInvariant() -ne (Sha256 $cssPath))) { throw 'installer-orange.css is not the file estado-revision.json records' }
if ($design.stageLabel -notmatch '^[\x20-\x7E]+$') { throw 'The label of the step in course is expected in plain ASCII' }
$metrics += @(
    "; The approved complement v7.1 (ajuste-instalador-naranja-v7.1): progress, its track, the text that goes with it.",
    "!define ARCONTE_VISUAL_PROGRESS_COLORREF $(Colorref $design.progress)", "!define ARCONTE_VISUAL_PROGRESS_RGB `"$($design.progress)`"",
    "!define ARCONTE_VISUAL_TRACK_COLORREF $(Colorref $design.track)", "!define ARCONTE_VISUAL_TRACK_RGB `"$($design.track)`"",
    "!define ARCONTE_VISUAL_INK_RGB `"$($design.ink)`"",
    "; In pixels of a screen at 100 %.",
    "!define ARCONTE_VISUAL_PROGRESS_HEIGHT $($design.height)", "!define ARCONTE_VISUAL_PROGRESS_RADIUS $($design.radius)", "!define ARCONTE_VISUAL_STAGE_RADIUS $($design.stageRadius)",
    "!define ARCONTE_VISUAL_STAGE_LABEL `"$($design.stageLabel)`"", ''
)
$metrics = $metrics -join "`r`n"
$outputs['metrics.nsh'] = [Text.Encoding]::ASCII.GetBytes($metrics)
$records.Add([ordered]@{ file = 'metrics.nsh'; sha256 = (Sha256Bytes $outputs['metrics.nsh']); method = 'sizes of the bitmaps and the background colour read from the lockup composition; colours and sizes of the complement v7.1 read from its record and checked against its style sheet'
        adjustment = [ordered]@{ source = 'ajuste-instalador-naranja-v7.1-20261113 (private; not in the repository)'; estadoRevisionSha256 = (Sha256 $statePath); installerOrangeCssSha256 = (Sha256 $cssPath); approval = [string]$state.approval; values = $design } })

if ($Verify) {
    $problems = 0
    foreach ($file in $outputs.Keys) {
        $path = Join-Path $Output $file
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { "MISSING  $file"; $problems++; continue }
        $same = (Sha256 $path) -eq (Sha256Bytes $outputs[$file])
        '{0}  {1}' -f $(if ($same) { 'same    ' } else { 'DIFFERS ' }), $file
        if (-not $same) { $problems++ }
    }
    $manifest = Get-Content -LiteralPath (Join-Path $Output 'manifest.json') -Raw | ConvertFrom-Json
    foreach ($record in $records) { $listed = @($manifest.files | Where-Object { $_.file -eq $record.file }); if ($listed.Count -ne 1 -or $listed[0].sha256 -ne $record.sha256 -or ($record.sourceSha256 -and $listed[0].sourceSha256 -ne $record.sourceSha256)) { "MANIFEST DIFFERS  $($record.file)"; $problems++ } }
    $extra = @(Get-ChildItem -LiteralPath $Output -File | Where-Object { $_.Name -ne 'manifest.json' -and -not $outputs.Contains($_.Name) })
    foreach ($file in $extra) { "NOT DERIVED HERE  $($file.Name)"; $problems++ }
    "verified: $($outputs.Count) files derived again from the package, problems: $problems"
    if ($problems) { exit 1 }
    return
}
if (-not (Test-Path -LiteralPath $Output)) { New-Item -ItemType Directory -Path $Output | Out-Null }
foreach ($file in $outputs.Keys) { [IO.File]::WriteAllBytes((Join-Path $Output $file), $outputs[$file]) }
$manifest = [ordered]@{
    what = 'Bitmaps of the installer side panel, derived from the approved visual package v7. Technical derivatives only: nothing drawn, recoloured or regenerated.'
    generator = 'build/generate-installer-visual.ps1'; generatorSha256 = (Sha256 $PSCommandPath)
    package = 'paquete-visual-completo-v7-20261113 (private; not in the repository)'
    panelBackgroundRgb = $rgb; scale = 'twice the size at 100 %; made smaller at run time, never larger up to 200 %'
    files = $records
}
[IO.File]::WriteAllText((Join-Path $Output 'manifest.json'), ($manifest | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
$records | ForEach-Object { '{0}  {1}  {2}' -f $_.sha256, $(if ($_.width) { "$($_.width)x$($_.height)".PadRight(8) } else { ''.PadRight(8) }), $_.file }
"panel background #$rgb   written to $Output"
