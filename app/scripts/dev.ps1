<#
.SYNOPSIS
  Runs the desktop app in development: the UI with hot reload, the engine and the window.

.DESCRIPTION
  Installs the UI's packages if they are missing, then runs `cargo tauri dev` (the first run
  compiles for several minutes; later runs are quick). Close the window to stop it.

  -Fake adds the demo agent (a scripted agent that needs no sign-in) and a temporary data
  folder, so the app can be tried without touching real projects or the real database. The
  temporary folder is removed when the app ends.

.EXAMPLE
  scripts\dev.ps1            # the real app, your real data folder
  scripts\dev.ps1 -Fake      # the demo agent, a throwaway data folder
#>
param([switch]$Fake)

$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { throw 'Rust is not installed (cargo was not found). See https://rustup.rs' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not installed (node was not found). Version 22.4 or later is needed.' }
if (-not (Get-Command cargo-tauri -ErrorAction SilentlyContinue)) {
  throw 'The Tauri command line tool is missing. Install it once with:  cargo install tauri-cli --version "^2" --locked'
}

if (-not (Test-Path (Join-Path $app 'ui\node_modules'))) {
  Write-Host 'Installing the UI packages (npm ci)...'
  Push-Location (Join-Path $app 'ui')
  try { npm ci --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm ci failed.' } } finally { Pop-Location }
}

$tempData = $null
if ($Fake) {
  $tempData = Join-Path ([IO.Path]::GetTempPath()) ('pp-dev-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $tempData | Out-Null
  $env:PP_FAKE_PROVIDER = '1'
  $env:PP_DATA_DIR = $tempData
  Write-Host "Demo agent on. Throwaway data folder: $tempData"
}

Push-Location (Join-Path $app 'shell\src-tauri')
try {
  cargo tauri dev
  if ($LASTEXITCODE) { throw "cargo tauri dev ended with code $LASTEXITCODE." }
} finally {
  Pop-Location
  # The folder this script made, removed by its exact path.
  if ($tempData -and (Test-Path -LiteralPath $tempData)) { Remove-Item -LiteralPath $tempData -Recurse -Force -ErrorAction SilentlyContinue }
}
