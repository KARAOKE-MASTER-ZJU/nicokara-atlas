$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$workspace = Split-Path -Parent $PSScriptRoot
$source = [Drawing.Image]::FromFile((Join-Path $workspace 'apps/web/assets/aya-chibi.png'))
try {
    foreach ($icon in @(@{Size=32;Name='favicon.png'}, @{Size=180;Name='apple-touch-icon.png'})) {
        $bitmap = New-Object Drawing.Bitmap($icon.Size, $icon.Size)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        try {
            $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.DrawImage($source, 0, 0, $icon.Size, $icon.Size)
            $bitmap.Save((Join-Path $workspace "apps/web/public/icons/$($icon.Name)"), [Drawing.Imaging.ImageFormat]::Png)
        } finally { $graphics.Dispose(); $bitmap.Dispose() }
    }
} finally { $source.Dispose() }
