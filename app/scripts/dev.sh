#!/usr/bin/env bash
# Runs the desktop app in development: the UI with hot reload, the engine and the window.
#
#   scripts/dev.sh          the real app, your real data folder
#   scripts/dev.sh --fake   the demo agent (no sign-in needed) and a throwaway data folder
#
# Installs the UI's packages if they are missing, then runs `cargo tauri dev` (the first run
# compiles for several minutes). Close the window to stop it.
set -euo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"

fake=0
for arg in "$@"; do
  case "$arg" in
    --fake) fake=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (only --fake)" >&2; exit 2 ;;
  esac
done

command -v cargo >/dev/null || { echo "Rust is not installed (cargo not found). See https://rustup.rs" >&2; exit 1; }
command -v node >/dev/null || { echo "Node.js is not installed (node not found). Version 22.4 or later is needed." >&2; exit 1; }
command -v cargo-tauri >/dev/null || {
  echo 'The Tauri command line tool is missing. Install it once with:  cargo install tauri-cli --version "^2" --locked' >&2
  exit 1
}

if [ ! -d "$app/ui/node_modules" ]; then
  echo "Installing the UI packages (npm ci)..."
  (cd "$app/ui" && npm ci --no-audit --no-fund)
fi

if [ "$fake" = 1 ]; then
  temp_data="$(mktemp -d "${TMPDIR:-/tmp}/pp-dev-XXXXXXXX")"
  # The folder this script made, removed by its exact path.
  trap 'rm -rf -- "$temp_data"' EXIT
  export PP_FAKE_PROVIDER=1
  export PP_DATA_DIR="$temp_data"
  echo "Demo agent on. Throwaway data folder: $temp_data"
fi

cd "$app/shell/src-tauri"
cargo tauri dev
