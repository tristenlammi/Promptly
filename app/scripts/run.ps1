<#
.SYNOPSIS
  Builds the desktop app from this folder's source and opens it. No installer.

.DESCRIPTION
  For using the app day to day while it is still being changed. Each run builds what has
  changed since the last one (the first run takes several minutes, later ones about a
  minute), copies the program to target\run\ and starts that copy. The copy is what runs, so
  building and testing in this folder never disturbs the open app, and the open app keeps
  the version it started with until you run this again.

  To pick up changes: quit the app (tray icon, Quit), then run this script again.

  It uses your real data folder, the same one an installed copy would use, so projects and
  threads stay where they are. It is a debug build: a little slower than the installer's,
  and right-click, Inspect works in the window.

  -NoBuild starts the copy made last time without building.

.EXAMPLE
  scripts\run.ps1
  scripts\run.ps1 -NoBuild
#>
param([switch]$NoBuild)

$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot
$built = Join-Path $app 'target\debug\promptly-projects.exe'
$runDir = Join-Path $app 'target\run'
$copy = Join-Path $runDir 'promptly-projects.exe'

# The app's log of each run, and of the last build, go here, where whoever works on the app can
# read them: node scripts\logs.mjs
$logs = Join-Path $app '.logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$env:PP_LOG_DIR = $logs

# The app allows one copy of itself at a time, and Windows will not replace a running program.
$open = Get-Process -Name 'promptly-projects' -ErrorAction SilentlyContinue
if ($open) {
  $where = ($open | ForEach-Object { $_.Path } | Select-Object -Unique) -join ', '
  throw "Promptly Projects is open ($where). Quit it from its tray icon first, then run this again."
}

if (-not $NoBuild) {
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

  Push-Location (Join-Path $app 'shell\src-tauri')
  try {
    # Builds the UI too (Tauri's before-build step) and puts it inside the program.
    # Through cmd, which joins what cargo says on both of its outputs without PowerShell taking
    # it for errors.
    $said = New-Object System.IO.StreamWriter((Join-Path $logs 'build.log'), $false)
    try {
      cmd /c 'cargo tauri build --debug --no-bundle 2>&1' | ForEach-Object { Write-Host $_; $said.WriteLine($_) }
      $said.WriteLine("(ended with code $LASTEXITCODE)")
    } finally { $said.Close() }
    if ($LASTEXITCODE) { throw "The build failed (code $LASTEXITCODE). The copy from last time is untouched: scripts\run.ps1 -NoBuild opens it." }
  } finally {
    Pop-Location
  }

  New-Item -ItemType Directory -Force -Path $runDir | Out-Null
  Copy-Item -LiteralPath $built -Destination $copy -Force
}

if (-not (Test-Path -LiteralPath $copy)) { throw 'Nothing has been built yet. Run scripts\run.ps1 without -NoBuild.' }
Start-Process -FilePath $copy -WorkingDirectory $runDir
Write-Host "Opened $copy (logs: $logs)"
