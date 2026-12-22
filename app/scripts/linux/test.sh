#!/usr/bin/env bash
# Build and test the app on Linux, in a Docker container. One command, nothing installed on
# the host: the image (Dockerfile here: rust:1-bookworm + git + the shell's webkit/gtk packages)
# runs as a non-root user, the source is mounted read-only and copied inside, and build output
# lives in a named volume (pp-linux-cache) so repeat runs are fast.
#
#   bash scripts/linux/test.sh [step ...]     steps: build clippy test shell smoke   (default: all)
#   PP_LINUX_ARGS="-p pp-proc" bash scripts/linux/test.sh test     (cargo filter for `test`)
#
# Limits: 8 parallel jobs, 4 test threads. Delete the cache: docker volume rm pp-linux-cache
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="$(cd "$here/../.." && pwd)"
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
if [ -n "${MSYSTEM:-}" ] && command -v cygpath >/dev/null; then app="$(cygpath -m "$app")"; here="$(cygpath -m "$here")"; fi
image=pp-linux-check:1
volume=pp-linux-cache

docker info >/dev/null 2>&1 || { echo "Docker is not running (or cannot run Linux containers)." >&2; exit 2; }
docker build -q -t "$image" "$here" >/dev/null
docker volume create "$volume" >/dev/null
# a new volume is root-owned: hand it to the container's user once
docker run --rm -u 0 -v "$volume:/cache" "$image" chown -R dev:dev /cache

name="pp-linux-run-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run --rm --init --name "$name" \
  -v "$app:/host-app:ro" -v "$volume:/cache" \
  -e PP_LINUX_ARGS="${PP_LINUX_ARGS:-}" \
  "$image" bash /host-app/scripts/linux/inner.sh "${@:-all}"
