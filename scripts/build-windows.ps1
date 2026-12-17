[CmdletBinding()]
param(
  [switch]$ReuseDependencies,
  [string]$VerifiedZip
)
# Local preview only. No installer registry mutation, certificate access or global tools.
$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
if ($env:OS -ne "Windows_NT") { throw "Run this script on Windows x64." }
$old = @{}
$keys = @('CSC_IDENTITY_AUTO_DISCOVERY','ELECTRON_BUILDER_CACHE')
foreach ($key in $keys) { $old[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
Push-Location $root
try {
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  $env:ELECTRON_BUILDER_CACHE = Join-Path $root "release\build-cache\packager"
  if (!$ReuseDependencies) {
    & npm.cmd ci --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
    if ($VerifiedZip) { & node scripts/prepare-electron.cjs $VerifiedZip }
    else { & node scripts/prepare-electron.cjs }
    if ($LASTEXITCODE -ne 0) { throw "Electron verification failed." }
  }
  if (!(Test-Path -LiteralPath "node_modules\electron\dist\electron.exe")) { throw "Electron is not prepared." }
  & npm.cmd run check
  if ($LASTEXITCODE -ne 0) { throw "Checks failed." }
  & npm.cmd run dist:preview
  if ($LASTEXITCODE -ne 0) { throw "Preview packaging failed." }
  & npm.cmd run verify:preview
  if ($LASTEXITCODE -ne 0) { throw "Packaged startup verification failed." }
  $version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
  $file = Join-Path $root "release\preview\Pandora-Preview-$version.exe"
  if (!(Test-Path -LiteralPath $file)) { throw "Portable preview is missing." }
  Get-FileHash -Algorithm SHA256 -LiteralPath $file
} finally {
  Pop-Location
  foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $old[$key], 'Process') }
}
