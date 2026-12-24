<#
.SYNOPSIS
  Builds the Windows installer (NSIS, per user, no administrator rights needed).

.DESCRIPTION
  Builds the Passwords extension that goes into the browser side, installs the UI's packages if
  missing, then runs `cargo tauri build` (a release build: the
  first run takes a long time; the UI is built by Tauri's own before-build step). The first
  time, Tauri downloads NSIS itself. The installer is written to
  target\release\bundle\nsis\ and named from the version in Cargo.toml.
  Nothing is installed or run by this script.
#>
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot
$env:CARGO_BUILD_JOBS = '8'

if (-not (Get-Command cargo-tauri -ErrorAction SilentlyContinue)) {
  throw 'The Tauri command line tool is missing. Install it once with:  cargo install tauri-cli --version "^2" --locked'
}
if (-not (Test-Path (Join-Path $app 'ui\node_modules'))) {
  Push-Location (Join-Path $app 'ui')
  try { npm ci --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm ci failed.' } } finally { Pop-Location }
}

# The extension the browser fills passwords with. It lies beside the program (installer.conf.json).
# It is built with the web app's packages.
$web = Join-Path $app '..\frontend'
if (-not (Test-Path (Join-Path $web 'node_modules'))) {
  Push-Location $web
  try { npm ci --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm ci failed for the web app.' } } finally { Pop-Location }
}
Push-Location (Join-Path $app '..\passwords\extension')
try {
  node build.mjs chrome --app
  if ($LASTEXITCODE) { throw 'The Passwords extension was not built.' }
} finally { Pop-Location }

Push-Location (Join-Path $app 'shell\src-tauri')
try {
  cargo tauri build --bundles nsis --config installer.conf.json
  if ($LASTEXITCODE) { throw "cargo tauri build ended with code $LASTEXITCODE." }
} finally {
  Pop-Location
}
Get-ChildItem (Join-Path $app 'target\release\bundle\nsis') -Filter *-setup.exe |
  ForEach-Object { '{0}  ({1:N1} MB)' -f $_.FullName, ($_.Length / 1MB) }
