# 构建手机版并发布到 GitHub Pages（gh-pages 分支）
# 用法：在 mobile/ 目录执行 npm run deploy
$ErrorActionPreference = "Stop"

$mobileRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $mobileRoot "..")).Path
$distDir = Join-Path $mobileRoot "dist"

& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-mobile.ps1")
if ($LASTEXITCODE -ne 0) { throw "Build failed" }

$remote = (git -C $repoRoot remote get-url origin).Trim()
$sourceCommit = (git -C $repoRoot rev-parse --short HEAD).Trim()
$publishDir = Join-Path ([IO.Path]::GetTempPath()) ("card-show-pages-" + [Guid]::NewGuid().ToString("N"))
[IO.Directory]::CreateDirectory($publishDir) | Out-Null

try {
  Copy-Item -Path (Join-Path $distDir "*") -Destination $publishDir -Recurse -Force
  # 禁用 Jekyll，保证所有文件原样发布
  [IO.File]::WriteAllText((Join-Path $publishDir ".nojekyll"), "")

  Push-Location $publishDir
  try {
    git init -q -b gh-pages
    git config core.autocrlf false
    git add -A
    git -c user.name="haotian34" -c user.email="haotian34@users.noreply.github.com" commit -q -m "deploy: mobile build from $sourceCommit"
    git -c http.postBuffer=524288000 -c http.version=HTTP/1.1 push --force $remote gh-pages:gh-pages
    if ($LASTEXITCODE -ne 0) { throw "Push failed" }
  } finally {
    Pop-Location
  }
} finally {
  # git 的 pack 文件是只读的，需 -Force 才能删除
  Remove-Item -LiteralPath $publishDir -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "Deployed. URL: https://haotian34.github.io/CARD_show/"
