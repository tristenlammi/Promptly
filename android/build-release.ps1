# Build the signed Promptly Android app (home-screen launchers + photo backup)
# and say where phones get it:
#   android/dist/Promptly.apk                (gitignored: at ~140 MB it is over GitHub's limit for a repo)
#   frontend/public/downloads/Promptly.json  (what the app checks for updates)
#   frontend/nginx.spa.conf                  (/downloads/Promptly.apk leads to the GitHub release)
#
# -Release <version> (needed): the Promptly release it goes out with. The APK is attached to that
# release on GitHub by scripts/publish-android.mjs, before main is pushed.
#
# Bump versionCode (+1) and versionName in app/build.gradle.kts first — phones
# only offer the update when versionCode goes up. Changed the app list or the
# icons? Re-run gen_suite.py first (needs Pillow — e.g. in the backend image).
# The key's SHA-256 is in frontend/public/.well-known/assetlinks.json; a new
# key means updating that file.
#
# The signing key lives OUTSIDE the repo, in %USERPROFILE%\.promptly\. It is made
# on the first run. BACK THAT FOLDER UP: Android only installs an update signed
# with the same key, so losing it means every phone has to uninstall and
# reinstall the app.
#
# -Play: the Google Play build instead (the "play" flavor: no self-updater, no
# REQUEST_INSTALL_PACKAGES), as an app bundle signed with the same key (Play's
# "upload key"), into android/dist/Promptly-play-<version>.aab (gitignored). Upload it
# to Play Console → Internal testing. Same versionCode numbering as the APK: Play
# refuses a versionCode it has seen. Nothing is copied to frontend/public.
# Play re-signs with its own app-signing key: its SHA-256 goes in
# frontend/public/.well-known/assetlinks.json (see docs/maps-offline-plan.md, WP-A2).

#
# -To <folder>: the APK and its .json go there and nothing else changes, to try a build that isn't
# released.

param([switch]$Play, [string]$To, [string]$Release)

$ErrorActionPreference = "Stop"
if (-not $Play -and -not $To -and $Release -notmatch '^v?\d+\.\d+\.\d+$') { throw "Which Promptly release is it for? -Release 0.66.0 (or -To <folder> to only try it)" }
$root = $PSScriptRoot
$keyDir = Join-Path $env:USERPROFILE ".promptly"
$props = Join-Path $keyDir "keystore.properties"
$store = Join-Path $keyDir "promptlysync.jks"

if (-not $env:JAVA_HOME) { $env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-17.0.20.101-hotspot" }
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA "Android\Sdk" }

if (-not (Test-Path $props)) {
    Write-Host "No signing key yet - making one in $keyDir"
    New-Item -ItemType Directory -Force $keyDir | Out-Null
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    $pass = [Convert]::ToBase64String($bytes) -replace '[+/=]', ''
    & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore $store -storetype PKCS12 -alias promptlysync `
        -keyalg RSA -keysize 4096 -validity 36500 -storepass $pass -keypass $pass `
        -dname "CN=PromptlySync" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
    @(
        "storeFile=$($store -replace '\\', '/')",
        "storePassword=$pass",
        "keyAlias=promptlysync",
        "keyPassword=$pass"
    ) | Set-Content -Encoding ascii $props
    Write-Host "Made $store - BACK UP $keyDir (both files)." -ForegroundColor Yellow
}

$gradle = Get-Content (Join-Path $root "app\build.gradle.kts") -Raw
$code = [int]([regex]::Match($gradle, 'versionCode\s*=\s*(\d+)').Groups[1].Value)
$name = [regex]::Match($gradle, 'versionName\s*=\s*"([^"]+)"').Groups[1].Value

if ($Play) {
    Push-Location $root
    try {
        & .\gradlew.bat :app:bundlePlayRelease "-Psigning=$props" --console=plain
        if ($LASTEXITCODE -ne 0) { throw "Gradle build failed" }
    } finally {
        Pop-Location
    }
    $aab = Join-Path $root "app\build\outputs\bundle\playRelease\app-play-release.aab"
    if (-not (Test-Path $aab)) { throw "No signed bundle at $aab" }
    $dist = Join-Path $root "dist"
    New-Item -ItemType Directory -Force $dist | Out-Null
    $out = Join-Path $dist "Promptly-play-$name.aab"
    Copy-Item $aab $out -Force
    Write-Host "Promptly for Android $name ($code), Play build -> android/dist/Promptly-play-$name.aab ($([math]::Round((Get-Item $out).Length / 1MB, 1)) MB)" -ForegroundColor Green
    Write-Host "To the testers: node android/play-upload.mjs android/dist/Promptly-play-$name.aab  (or by hand: Play Console -> Testing -> Internal testing)"
    exit 0
}

Push-Location $root
try {
    & .\gradlew.bat :app:assembleServerRelease "-Psigning=$props" --console=plain
    if ($LASTEXITCODE -ne 0) { throw "Gradle build failed" }
} finally {
    Pop-Location
}

$apk = Join-Path $root "app\build\outputs\apk\server\release\app-server-release.apk"
if (-not (Test-Path $apk)) { throw "No signed APK at $apk" }

$out = if ($To) { $To } else { Join-Path $root "dist" }
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item $apk (Join-Path $out "Promptly.apk") -Force
$file = Get-Item (Join-Path $out "Promptly.apk")
$sha = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
$about = [ordered]@{ version = $name; version_code = $code; size_bytes = $file.Length; sha256 = $sha }
# No byte-order mark (Windows PowerShell's utf8 adds one; the app's JSON parser chokes on it).
$utf8 = New-Object System.Text.UTF8Encoding $false
$where = if ($To) { $out } else { Join-Path $root "..\frontend\public\downloads" }
if (-not $To) { $about.url = "https://github.com/tristenlammi/Promptly/releases/download/v$($Release.TrimStart('v'))/Promptly.apk" }
[System.IO.File]::WriteAllText((Join-Path $where "Promptly.json"), ($about | ConvertTo-Json), $utf8)
if (-not $To) {
    $conf = (Resolve-Path (Join-Path $root "..\frontend\nginx.spa.conf")).Path
    $text = [System.IO.File]::ReadAllText($conf)
    $line = [regex]'return 302 https://github\.com/\S+/Promptly\.apk;'
    if ($line.Matches($text).Count -ne 1) { throw "No redirect for Promptly.apk in $conf" }
    [System.IO.File]::WriteAllText($conf, $line.Replace($text, "return 302 $($about.url);"), $utf8)
}

Write-Host "Promptly for Android $name ($code) -> $out ($([math]::Round($file.Length / 1MB, 1)) MB)" -ForegroundColor Green
