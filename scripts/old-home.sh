# shellcheck shell=bash
# Takes out the Home Assistant that used to come with Promptly (v0.44 to
# v0.71). Promptly Home now connects to a Home Assistant you run yourself.
# Read by update.sh and install.sh; not run by itself. PowerShell: old-home.ps1.
#
# It only ever touches what an older Promptly added, by exact name, and only
# when that container belongs to this install. Your own Home Assistant, a
# container with a similar name, and every folder are left alone. Safe to run
# any number of times.

# What an older version called them, on Linux and on Docker Desktop.
OLD_HOME_CONTAINERS=(
  Promptly-HomeConnector Promptly-HomeMusic Promptly-Home
  Promptly-HomeConnector-Desktop Promptly-HomeMusic-Desktop Promptly-Home-Desktop
)
OLD_HOME_IMAGES=(
  ghcr.io/home-assistant/home-assistant:2026.11.1
  ghcr.io/music-assistant/server:2.10.12
  promptly-home-connector:local
)
OLD_HOME_SEEN=false

# old_home_in FILE: is its "home" or "home-desktop" part in COMPOSE_PROFILES?
old_home_in() {
  [[ -f "$1" ]] && grep -qE "^COMPOSE_PROFILES=(.*[,\"'])?home(-desktop)?([,\"'[:space:]]|\$)" "$1"
}

# Out of COMPOSE_PROFILES in .env; every other part stays exactly as it was.
old_home_out_of_env() {
  old_home_in .env || return 0
  OLD_HOME_SEEN=true
  # Twice: both variants could be there.
  local take=(
    -e "s/^(COMPOSE_PROFILES=[\"']?)home(-desktop)?,/\\1/"
    -e "s/^(COMPOSE_PROFILES=[\"']?)home(-desktop)?([\"'[:space:]]|\$)/\\1\\3/"
    -e "s/^(COMPOSE_PROFILES=.*),home(-desktop)?([,\"'[:space:]]|\$)/\\1\\3/"
  )
  sed -i.bak -E "${take[@]}" "${take[@]}" .env && rm -f .env.bak
}

# Its containers, then its images when nothing else uses them.
old_home_remove() {
  local ours name image
  ours="$(docker compose config 2>/dev/null | sed -n 's/^name:[[:space:]]*//p' | tr -d "\"'\r" || true)"
  if [[ -n "$ours" ]]; then
    for name in "${OLD_HOME_CONTAINERS[@]}"; do
      [[ "$(docker inspect --type container --format '{{index .Config.Labels "com.docker.compose.project"}}' "$name" 2>/dev/null || true)" == "$ours" ]] || continue
      OLD_HOME_SEEN=true
      docker stop "$name" >/dev/null 2>&1 || true
      if docker rm "$name" >/dev/null 2>&1 || docker rm -f "$name" >/dev/null 2>&1; then
        green "  Removed $name"
      else
        yellow "  $name couldn't be removed. To do it yourself: docker rm -f $name"
      fi
    done
  fi
  $OLD_HOME_SEEN || return 0
  for image in "${OLD_HOME_IMAGES[@]}"; do
    docker image inspect "$image" >/dev/null 2>&1 || continue
    # Any container made from it, running or not, is a reason to leave it.
    # So is not being able to find out.
    name="$(docker ps -aq --filter "ancestor=$image" 2>/dev/null)" || continue
    [[ -z "$name" ]] || continue
    docker image rm "$image" >/dev/null 2>&1 && green "  Removed the image $image" || true
  done
  yellow "  The Home Assistant that came with Promptly is gone. In Home, connect your own:"
  yellow "  its address and an access token."
  if [[ -d data/home ]]; then
    yellow "  The folder data/home is no longer used. It was left as it is; you can delete it."
  fi
  return 0
}

# Undoing the update to a version that still had it: put its part back.
# $1 is the copy of .env the update made.
old_home_back() {
  old_home_in "$1" && ! old_home_in .env || return 0
  local part=home
  grep -qE "^COMPOSE_PROFILES=(.*[,\"'])?home-desktop" "$1" && part=home-desktop
  sed -i.bak -E "s/^(COMPOSE_PROFILES=[\"']?[^\"'[:space:]]*)/\\1,${part}/; s/^(COMPOSE_PROFILES=[\"']?),/\\1/" .env && rm -f .env.bak
}
