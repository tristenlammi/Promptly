<#
.SYNOPSIS
  Everything a release should pass: Rust formatting and tests, the UI's typecheck, lint, tests
  and build, and the end-to-end journey through the real engine and the built UI.

.DESCRIPTION
  Runs every step even if an earlier one fails, then prints a summary and exits with 1 if any
  step failed. Builds are capped at 8 jobs so the computer stays usable.
  The end-to-end step needs Edge or Chrome and git on this computer (see e2e\README.md).
  -Quick skips the end-to-end step.
#>
param([switch]$Quick)

$ErrorActionPreference = 'Continue'
$app = Split-Path -Parent $PSScriptRoot
$jobs = 8
$env:CARGO_BUILD_JOBS = "$jobs"
$results = New-Object System.Collections.Generic.List[object]

function Invoke-Step([string]$Name, [string]$Dir, [scriptblock]$Run) {
  Write-Host ""
  Write-Host "=== $Name ===" -ForegroundColor Cyan
  $started = Get-Date
  Push-Location $Dir
  try {
    $global:LASTEXITCODE = 0
    & $Run
    $ok = ($LASTEXITCODE -eq 0)
  } catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    $ok = $false
  } finally {
    Pop-Location
  }
  $secs = [int]((Get-Date) - $started).TotalSeconds
  $results.Add([pscustomobject]@{ Step = $Name; Result = $(if ($ok) { 'ok' } else { 'FAILED' }); Seconds = $secs })
}

$ui = Join-Path $app 'ui'
$e2e = Join-Path $app 'e2e'

if (-not (Test-Path (Join-Path $ui 'node_modules'))) {
  Invoke-Step 'UI: install packages (npm ci)' $ui { npm ci --no-audit --no-fund }
}

Invoke-Step 'Rust: formatting' $app { cargo fmt --all --check }
Invoke-Step 'Rust: tests (whole workspace)' $app { cargo test --workspace -j $jobs }
Invoke-Step 'UI: typecheck' $ui { npm run typecheck }
Invoke-Step 'UI: lint' $ui { npm run lint }
Invoke-Step 'UI: tests' $ui { npm test }
Invoke-Step 'UI: build' $ui { npm run build }
if (-not $Quick) {
  Invoke-Step 'Engine: build (for the end-to-end test)' $app { cargo build -p pp-engine-bin -j $jobs }
  Invoke-Step 'End-to-end: the core journey' $e2e { npm test }
}

Write-Host ""
Write-Host "=== Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize | Out-String | Write-Host
if ($results | Where-Object Result -ne 'ok') {
  Write-Host 'Some steps FAILED.' -ForegroundColor Red
  exit 1
}
Write-Host 'All steps passed.' -ForegroundColor Green
exit 0
