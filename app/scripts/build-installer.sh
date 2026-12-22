#!/usr/bin/env bash
# Builds the Linux bundles (.deb and AppImage) on a Linux machine with the packages listed in
# shell/README.md ("Linux build machine"). Not run yet: Linux has never been built.
# On Windows use scripts/build-installer.ps1.
#
# The bundles are written to target/release/bundle/{deb,appimage}/.
set -euo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"
export CARGO_BUILD_JOBS=8

command -v cargo-tauri >/dev/null || {
  echo 'The Tauri command line tool is missing. Install it once with:  cargo install tauri-cli --version "^2" --locked' >&2
  exit 1
}
[ -d "$app/ui/node_modules" ] || (cd "$app/ui" && npm ci --no-audit --no-fund)

cd "$app/shell/src-tauri"
cargo tauri build --bundles deb,appimage
ls -l "$app"/target/release/bundle/deb/*.deb "$app"/target/release/bundle/appimage/*.AppImage
