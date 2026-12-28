# Takes out the Home Assistant that used to come with Promptly (v0.44 to
# v0.71). Promptly Home now connects to a Home Assistant you run yourself.
# Read by update.ps1 and install.ps1; not run by itself. Bash: old-home.sh.
#
# It only ever touches what an older Promptly added, by exact name, and only
# when that container belongs to this install. Your own Home Assistant, a
# container with a similar name, and every folder are left alone. Safe to run
# any number of times.

# What an older version called them, on Linux and on Docker Desktop.
$OldHomeContainers = @(
    "Promptly-HomeConnector", "Promptly-HomeMusic", "Promptly-Home",
    "Promptly-HomeConnector-Desktop", "Promptly-HomeMusic-Desktop", "Promptly-Home-Desktop"
)
$OldHomeImages = @(
    "ghcr.io/home-assistant/home-assistant:2026.11.1",
    "ghcr.io/music-assistant/server:2.10.12",
    "promptly-home-connector:local"
)
$script:OldHomeSeen = $false
$OldHomePart = "(?m)^COMPOSE_PROFILES=(.*[,`"'])?home(-desktop)?(?=[,`"'\s]|$)"

function Invoke-OldHomeDocker([string[]]$With) {
    $ErrorActionPreference = "Continue"
    & docker @With 2>$null
}

# The text of a .env without the old Home's part. Every other part stays
# exactly as it was.
function Remove-OldHomeFromEnv([string]$Text) {
    if ($Text -notmatch $OldHomePart) { return $Text }
    $script:OldHomeSeen = $true
    foreach ($again in 1, 2) {   # both variants could be there
        $Text = [regex]::Replace($Text, "(?m)^(COMPOSE_PROFILES=[`"']?)home(-desktop)?,", '$1')
        $Text = [regex]::Replace($Text, "(?m)^(COMPOSE_PROFILES=[`"']?)home(-desktop)?(?=[`"'\s]|$)", '$1')
        $Text = [regex]::Replace($Text, "(?m)^(COMPOSE_PROFILES=.*),home(-desktop)?(?=[,`"'\s]|$)", '$1')
    }
    return $Text
}

# Its containers, then its images when nothing else uses them.
function Remove-OldHome {
    $ours = "$(@(Invoke-OldHomeDocker @("compose", "config") | Where-Object { $_ -match "^name:" })[0])" -replace "^name:\s*", ""
    $ours = $ours.Trim().Trim('"', "'")
    if ($ours) {
        foreach ($name in $OldHomeContainers) {
            # Read as JSON: Windows PowerShell loses the quotes a --format with a label needs.
            $label = $null
            try {
                $found = (Invoke-OldHomeDocker @("inspect", "--type", "container", $name)) -join "`n" | ConvertFrom-Json
                $label = @($found)[0].Config.Labels."com.docker.compose.project"
            } catch { }
            if (-not $label -or $label -cne $ours) { continue }
            $script:OldHomeSeen = $true
            Invoke-OldHomeDocker @("stop", $name) | Out-Null
            Invoke-OldHomeDocker @("rm", $name) | Out-Null
            if ($LASTEXITCODE -ne 0) { Invoke-OldHomeDocker @("rm", "-f", $name) | Out-Null }
            if ($LASTEXITCODE -eq 0) { Write-Host "  Removed $name" -ForegroundColor Green }
            else { Write-Host "  $name couldn't be removed. To do it yourself: docker rm -f $name" -ForegroundColor Yellow }
        }
    }
    if ($script:OldHomeSeen) {
        foreach ($image in $OldHomeImages) {
            Invoke-OldHomeDocker @("image", "inspect", $image) | Out-Null
            if ($LASTEXITCODE -ne 0) { continue }
            # Any container made from it, running or not, is a reason to leave it.
            # So is not being able to find out.
            $using = @(Invoke-OldHomeDocker @("ps", "-aq", "--filter", "ancestor=$image") | Where-Object { $_ })
            if ($LASTEXITCODE -ne 0 -or $using.Count) { continue }
            Invoke-OldHomeDocker @("image", "rm", $image) | Out-Null
            if ($LASTEXITCODE -eq 0) { Write-Host "  Removed the image $image" -ForegroundColor Green }
        }
        Write-Host "  The Home Assistant that came with Promptly is gone. In Home, connect your own:" -ForegroundColor Yellow
        Write-Host "  its address and an access token." -ForegroundColor Yellow
        if (Test-Path "data/home" -PathType Container) {
            Write-Host "  The folder data\home is no longer used. It was left as it is; you can delete it." -ForegroundColor Yellow
        }
    }
    # A leftover here never fails the update.
    $global:LASTEXITCODE = 0
}

# Undoing the update to a version that still had it: the .env text with its
# part back, if the copy the update made had it.
function Restore-OldHomeToEnv([string]$Text, [string]$Copy) {
    if ($Copy -notmatch $OldHomePart -or $Text -match $OldHomePart) { return $Text }
    $part = if ($Copy -match "(?m)^COMPOSE_PROFILES=(.*[,`"'])?home-desktop") { "home-desktop" } else { "home" }
    $Text = [regex]::Replace($Text, "(?m)^(COMPOSE_PROFILES=[`"']?[^`"'\s]*)", "`$1,$part")
    return [regex]::Replace($Text, "(?m)^(COMPOSE_PROFILES=[`"']?),", '$1')
}
