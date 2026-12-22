<#
.SYNOPSIS
  Makes the key that signs new versions of the app. Run once, by the owner of the app.

.DESCRIPTION
  Asks for a password, writes the private key to .tauri\promptly-projects.key in your user
  folder, and puts the public half in shell\src-tauri\update-key.pub, which is built into the app.

  Keep a copy of the private key and its password somewhere safe (a password manager), and never
  put it in the repository. Without it no installed app can be updated again: everyone has to
  install the next version by hand. Whoever else has it can send every installed app a program.
#>
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot
$key = Join-Path $HOME '.tauri\promptly-projects.key'
$public = Join-Path $app 'shell\src-tauri\update-key.pub'

if (Test-Path $key) { throw "There is a key already: $key. A new one would cut off every installed app." }
if ((Get-Content $public -Raw -ErrorAction SilentlyContinue) -match '\S') {
  throw "The app has a key already, but its private half is not on this computer. Copy it to $key instead of making a new one."
}
cargo tauri signer generate -w $key
if ($LASTEXITCODE) { throw 'No key was made.' }
Copy-Item "$key.pub" $public -Force

''
"The private key is $key"
'Copy it and its password to your password manager now. It cannot be made again.'
'Next: scripts\release.ps1 <version>'
