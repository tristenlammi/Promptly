<#
.SYNOPSIS
  Makes a new version of the Windows app and puts it where Promptly hands it out.

.DESCRIPTION
  scripts\release.ps1 0.2.0

  Sets the version in Cargo.toml, builds the installer, signs it (it asks for the key's
  password; see make-update-key.ps1) and copies it to frontend\public\downloads of the Promptly
  source. Nothing is committed or sent: once that is on your Promptly server, its Install apps
  page offers the new version and installed apps update themselves to it.
#>
param([Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version)
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot

$toml = Join-Path $app 'Cargo.toml'
$text = [System.IO.File]::ReadAllText($toml)
$line = [regex]'(?ms)(^\[workspace\.package\][^\[]*?^version = ")(\d+\.\d+\.\d+)(")'
$found = $line.Match($text)
if (-not $found.Success) { throw "There is no version in $toml." }
if ([version]$Version -lt [version]$found.Groups[2].Value) {
  throw "The app is at $($found.Groups[2].Value) already. Installed apps only take a newer version."
}
[System.IO.File]::WriteAllText($toml, $line.Replace($text, "`${1}$Version`${3}", 1))

& (Join-Path $PSScriptRoot 'build-installer.ps1')
node (Join-Path $PSScriptRoot 'publish.mjs')
if ($LASTEXITCODE) { throw 'The new version was built but not published.' }
