param(
  [string]$OutputDirectory = "dist"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$webRoot = Join-Path $projectRoot "web"
# 卡片资源与桌面版共用仓库根目录的 cards/
$cardsRoot = (Resolve-Path -LiteralPath (Join-Path $projectRoot "..\cards")).Path
$distDir = if ([IO.Path]::IsPathRooted($OutputDirectory)) {
  [IO.Path]::GetFullPath($OutputDirectory)
} else {
  [IO.Path]::GetFullPath((Join-Path $projectRoot $OutputDirectory))
}

if (-not $distDir.StartsWith($projectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Output directory must stay inside the project root: $distDir"
}
if (-not (Test-Path -LiteralPath $webRoot)) {
  throw "Web source directory not found: $webRoot"
}

if (Test-Path -LiteralPath $distDir) {
  [IO.Directory]::Delete($distDir, $true)
}
[IO.Directory]::CreateDirectory($distDir) | Out-Null
Copy-Item -Path (Join-Path $webRoot "*") -Destination $distDir -Recurse -Force

$cardsOutput = Join-Path $distDir "cards"
[IO.Directory]::CreateDirectory($cardsOutput) | Out-Null
[IO.Directory]::CreateDirectory((Join-Path $distDir "assets")) | Out-Null

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
  Where-Object { $_.MimeType -eq "image/jpeg" } |
  Select-Object -First 1

function Save-ResizedImage {
  param(
    [Parameter(Mandatory = $true)][string]$SourcePath,
    [Parameter(Mandatory = $true)][string]$DestinationPath,
    [Parameter(Mandatory = $true)][int]$MaxDimension,
    [ValidateSet("jpeg", "png")][string]$Format = "jpeg",
    [int]$Quality = 88,
    [string]$Background = "#0b0f17"
  )

  $image = [System.Drawing.Image]::FromFile($SourcePath)
  try {
    $scale = [Math]::Min(1.0, $MaxDimension / [Math]::Max($image.Width, $image.Height))
    $width = [Math]::Max(1, [int][Math]::Round($image.Width * $scale))
    $height = [Math]::Max(1, [int][Math]::Round($image.Height * $scale))
    $bitmap = New-Object System.Drawing.Bitmap($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
      $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

      if ($Format -eq "jpeg") {
        $graphics.Clear([System.Drawing.ColorTranslator]::FromHtml($Background))
      } else {
        $graphics.Clear([System.Drawing.Color]::Transparent)
      }

      $graphics.DrawImage($image, 0, 0, $width, $height)

      if ($Format -eq "jpeg") {
        $encoderParameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
        $encoderParameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
          [System.Drawing.Imaging.Encoder]::Quality,
          [long]$Quality
        )
        try {
          $bitmap.Save($DestinationPath, $jpegCodec, $encoderParameters)
        } finally {
          $encoderParameters.Dispose()
        }
      } else {
        $bitmap.Save($DestinationPath, [System.Drawing.Imaging.ImageFormat]::Png)
      }
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  } finally {
    $image.Dispose()
  }
}

function Convert-CardAsset {
  param(
    [Parameter(Mandatory = $true)][string]$CardSourceDir,
    [Parameter(Mandatory = $true)][string]$CardOutputDir,
    [string]$RelativeSource,
    [Parameter(Mandatory = $true)][string]$OutputBaseName,
    [Parameter(Mandatory = $true)][int]$MaxDimension,
    [ValidateSet("jpeg", "png")][string]$Format = "jpeg",
    [int]$Quality = 88
  )

  if ([string]::IsNullOrWhiteSpace($RelativeSource)) { return $null }
  $sourcePath = Join-Path $CardSourceDir $RelativeSource
  if (-not (Test-Path -LiteralPath $sourcePath)) {
    throw "Missing requested asset: $sourcePath"
  }

  $extension = if ($Format -eq "jpeg") { ".jpg" } else { ".png" }
  $fileName = $OutputBaseName + $extension
  $destinationPath = Join-Path $CardOutputDir $fileName
  Save-ResizedImage -SourcePath $sourcePath -DestinationPath $destinationPath `
    -MaxDimension $MaxDimension -Format $Format -Quality $Quality
  return $fileName
}

function New-AppIcon {
  param(
    [Parameter(Mandatory = $true)][string]$SourceCardPath,
    [Parameter(Mandatory = $true)][string]$DestinationPath,
    [Parameter(Mandatory = $true)][int]$Size,
    [switch]$Maskable
  )

  $bitmap = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.Clear([System.Drawing.Color]::Transparent)

    $inset = if ($Maskable) { 0 } else { [int]($Size * 0.045) }
    $innerSize = $Size - (2 * $inset)
    $bounds = [System.Drawing.Rectangle]::new($inset, $inset, $innerSize, $innerSize)
    $radius = if ($Maskable) { 0 } else { [int]($Size * 0.22) }
    $backgroundPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    if ($radius -gt 0) {
      $diameter = $radius * 2
      $backgroundPath.AddArc($bounds.X, $bounds.Y, $diameter, $diameter, 180, 90)
      $backgroundPath.AddArc($bounds.Right - $diameter, $bounds.Y, $diameter, $diameter, 270, 90)
      $backgroundPath.AddArc($bounds.Right - $diameter, $bounds.Bottom - $diameter, $diameter, $diameter, 0, 90)
      $backgroundPath.AddArc($bounds.X, $bounds.Bottom - $diameter, $diameter, $diameter, 90, 90)
      $backgroundPath.CloseFigure()
    } else {
      $backgroundPath.AddRectangle($bounds)
    }

    $backgroundBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      $bounds,
      [System.Drawing.ColorTranslator]::FromHtml("#18253a"),
      [System.Drawing.ColorTranslator]::FromHtml("#070a11"),
      125
    )
    try {
      $graphics.FillPath($backgroundBrush, $backgroundPath)
    } finally {
      $backgroundBrush.Dispose()
      $backgroundPath.Dispose()
    }

    $ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(45, 141, 220, 255), [Math]::Max(1, $Size / 96))
    try {
      $graphics.DrawEllipse($ringPen, $Size * 0.16, $Size * 0.16, $Size * 0.68, $Size * 0.68)
    } finally {
      $ringPen.Dispose()
    }

    $cardImage = [System.Drawing.Image]::FromFile($SourceCardPath)
    try {
      $cardWidth = [int]($Size * 0.44)
      $cardHeight = [int]($cardWidth * 1.4)
      $cardX = [int](($Size - $cardWidth) / 2)
      $cardY = [int]($Size * 0.17)

      $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(110, 0, 0, 0))
      try {
        $graphics.FillEllipse($shadowBrush, $Size * 0.23, $Size * 0.77, $Size * 0.54, $Size * 0.1)
      } finally {
        $shadowBrush.Dispose()
      }

      $graphics.DrawImage($cardImage, $cardX, $cardY, $cardWidth, $cardHeight)
      $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(155, 220, 246, 255), [Math]::Max(1, $Size / 192))
      try {
        $graphics.DrawRectangle($borderPen, $cardX, $cardY, $cardWidth, $cardHeight)
      } finally {
        $borderPen.Dispose()
      }
    } finally {
      $cardImage.Dispose()
    }

    $circleDiameter = [int]($Size * 0.21)
    $circleX = [int]($Size * 0.64)
    $circleY = [int]($Size * 0.66)
    $circleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(238, 11, 23, 36))
    $circlePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(165, 141, 220, 255), [Math]::Max(1, $Size / 128))
    try {
      $graphics.FillEllipse($circleBrush, $circleX, $circleY, $circleDiameter, $circleDiameter)
      $graphics.DrawEllipse($circlePen, $circleX, $circleY, $circleDiameter, $circleDiameter)
    } finally {
      $circleBrush.Dispose()
      $circlePen.Dispose()
    }

    $font = New-Object System.Drawing.Font("Arial", [Math]::Max(9, $Size * 0.055), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $textBrush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml("#dff6ff"))
    $format = New-Object System.Drawing.StringFormat
    try {
      $format.Alignment = [System.Drawing.StringAlignment]::Center
      $format.LineAlignment = [System.Drawing.StringAlignment]::Center
      $textRect = New-Object System.Drawing.RectangleF($circleX, $circleY, $circleDiameter, $circleDiameter)
      $graphics.DrawString("3D", $font, $textBrush, $textRect, $format)
    } finally {
      $format.Dispose()
      $textBrush.Dispose()
      $font.Dispose()
    }

    $bitmap.Save($DestinationPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}

$cardItems = New-Object System.Collections.ArrayList
$cardDirectories = Get-ChildItem -LiteralPath $cardsRoot -Directory |
  Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "card.json") } |
  Sort-Object Name

foreach ($directory in $cardDirectories) {
  $configPath = Join-Path $directory.FullName "card.json"
  $card = Get-Content -Raw -LiteralPath $configPath -Encoding UTF8 | ConvertFrom-Json
  if ([string]::IsNullOrWhiteSpace($card.id)) { throw "Missing id in $configPath" }

  $cardOutputDir = Join-Path $cardsOutput $card.id
  [IO.Directory]::CreateDirectory($cardOutputDir) | Out-Null

  $frontFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.front -OutputBaseName "front" -MaxDimension 1200 -Format jpeg -Quality 90
  $backFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.back -OutputBaseName "back" -MaxDimension 1200 -Format jpeg -Quality 88
  $foilFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.foilMask -OutputBaseName "foil-mask" -MaxDimension 1024 -Format png
  $backFoilFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.backFoilMask -OutputBaseName "back-foil-mask" -MaxDimension 1024 -Format png
  $slabFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.slabFront -OutputBaseName "slab-front" -MaxDimension 1200 -Format png
  $labelFrontFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.labelFront -OutputBaseName "label-front" -MaxDimension 900 -Format png
  $labelBackFile = Convert-CardAsset -CardSourceDir $directory.FullName -CardOutputDir $cardOutputDir `
    -RelativeSource $card.assets.labelBack -OutputBaseName "label-back" -MaxDimension 900 -Format png

  $hasSlab = $null -ne $card.slab
  $slabEnabled = $false
  if ($hasSlab) {
    if ($card.slab.toggleable -eq $false) {
      $slabEnabled = $true
    } elseif ($card.slab.PSObject.Properties.Name -contains "enabledByDefault") {
      $slabEnabled = [bool]$card.slab.enabledByDefault
    }
  }

  $thumbSource = if ($slabEnabled -and $slabFile) { Join-Path $cardOutputDir $slabFile } else { Join-Path $cardOutputDir $frontFile }
  $thumbPath = Join-Path $cardOutputDir "thumb.jpg"
  Save-ResizedImage -SourcePath $thumbSource -DestinationPath $thumbPath -MaxDimension 640 -Format jpeg -Quality 86 -Background "#0b0f17"

  $urls = [ordered]@{
    front = "cards/$($card.id)/$frontFile"
    back = "cards/$($card.id)/$backFile"
    foilMask = if ($foilFile) { "cards/$($card.id)/$foilFile" } else { $null }
    backFoilMask = if ($backFoilFile) { "cards/$($card.id)/$backFoilFile" } else { $null }
    slabFront = if ($slabFile) { "cards/$($card.id)/$slabFile" } else { $null }
    labelFront = if ($labelFrontFile) { "cards/$($card.id)/$labelFrontFile" } else { $null }
    labelBack = if ($labelBackFile) { "cards/$($card.id)/$labelBackFile" } else { $null }
  }

  $card | Add-Member -NotePropertyName hasSlab -NotePropertyValue $hasSlab -Force
  $card | Add-Member -NotePropertyName slabEnabled -NotePropertyValue $slabEnabled -Force
  $card | Add-Member -NotePropertyName thumbnail -NotePropertyValue "cards/$($card.id)/thumb.jpg" -Force
  $card | Add-Member -NotePropertyName urls -NotePropertyValue ([pscustomobject]$urls) -Force
  [void]$cardItems.Add($card)
}

$manifestPath = Join-Path $cardsOutput "manifest.json"
$sortedCards = @($cardItems | Sort-Object id)
$signatureParts = New-Object System.Collections.ArrayList
foreach ($directory in $cardDirectories) {
  foreach ($sourceFile in (Get-ChildItem -LiteralPath $directory.FullName -File | Sort-Object Name)) {
    [void]$signatureParts.Add(("{0}/{1}:{2}:{3}" -f $directory.Name, $sourceFile.Name, $sourceFile.Length, $sourceFile.LastWriteTimeUtc.Ticks))
  }
}
$signatureText = "thumb-640-q86|" + ($sortedCards | ConvertTo-Json -Depth 40 -Compress) + "|" + ($signatureParts -join "|")
$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
  $manifestVersion = -join ($sha256.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($signatureText))[0..4] | ForEach-Object { $_.ToString("x2") })
} finally {
  $sha256.Dispose()
}
$manifestObject = [ordered]@{
  version = $manifestVersion
  generatedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  cards = $sortedCards
}
$manifestJson = ($manifestObject | ConvertTo-Json -Depth 40) + [Environment]::NewLine
[IO.File]::WriteAllText($manifestPath, $manifestJson, (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("Card manifest version: {0}" -f $manifestVersion)

$defaultCard = $cardItems | Where-Object { $_.id -eq "giannis-contenders-optic-vips-red-ice" } | Select-Object -First 1
if (-not $defaultCard) { $defaultCard = $cardItems | Select-Object -First 1 }
$defaultFront = Join-Path $cardsOutput (Join-Path $defaultCard.id "front.jpg")

New-AppIcon -SourceCardPath $defaultFront -DestinationPath (Join-Path $distDir "assets/icon-192.png") -Size 192
New-AppIcon -SourceCardPath $defaultFront -DestinationPath (Join-Path $distDir "assets/icon-512.png") -Size 512
New-AppIcon -SourceCardPath $defaultFront -DestinationPath (Join-Path $distDir "assets/icon-maskable-512.png") -Size 512 -Maskable
New-AppIcon -SourceCardPath $defaultFront -DestinationPath (Join-Path $distDir "assets/apple-touch-icon.png") -Size 180

$distFiles = Get-ChildItem -LiteralPath $distDir -Recurse -File
$distBytes = ($distFiles | Measure-Object Length -Sum).Sum
Write-Host ("Mobile build complete: {0} cards, {1} files, {2:N1} MB" -f $cardItems.Count, $distFiles.Count, ($distBytes / 1MB))
Write-Host ("Output: {0}" -f $distDir)


