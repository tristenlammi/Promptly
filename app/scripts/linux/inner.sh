#!/usr/bin/env bash
# Runs INSIDE the container (see test.sh). Copies the read-only source to /cache/work/app and runs
# the steps. Never more than 8 build jobs / 4 test threads.
set -uo pipefail
mkdir -p /cache/work
# Copy by content, not by timestamp: only files that differ are written (so cargo rebuilds
# exactly what changed), and files deleted on the host are deleted here.
rm -rf /cache/work-new && mkdir -p /cache/work-new /cache/work/app
cd /host-app
tar --exclude=./target --exclude=./node_modules --exclude=./ui --exclude=./e2e -cf - . | tar -m -C /cache/work-new -xf -
(cd /cache/work-new && find . -type f) | while read -r f; do
  if ! cmp -s "/cache/work-new/$f" "/cache/work/app/$f"; then mkdir -p "$(dirname "/cache/work/app/$f")"; cp "/cache/work-new/$f" "/cache/work/app/$f"; fi
done
(cd /cache/work/app && find . -type f) | while read -r f; do
  case "$f" in ./Cargo.lock) ;; *) [ -e "/cache/work-new/$f" ] || rm -f "/cache/work/app/$f" ;; esac
done
rm -rf /cache/work-new
mkdir -p /cache/work/app/ui
cd /cache/work/app
steps=("$@")
[ "${steps[0]:-all}" = all ] && steps=(build clippy test shell smoke)
fail=0
for s in "${steps[@]}"; do
  echo "=== $s ==="
  case "$s" in
    build)  cargo build -j 8 --workspace --exclude pp-shell ;;
    clippy) cargo clippy -j 8 --workspace --exclude pp-shell --all-targets ;;
    test)
      if [ -n "${PP_LINUX_ARGS:-}" ]; then
        # shellcheck disable=SC2086
        cargo test -j 8 ${PP_LINUX_ARGS} -- --test-threads=4
      else
        crates=$(cargo metadata --no-deps --format-version 1 | python3 -c 'import json,sys;print(" ".join(sorted(p["name"] for p in json.load(sys.stdin)["packages"] if p["name"]!="pp-shell")))')
        for p in $crates; do
          echo "--- $p ---"
          cargo test -j 8 -p "$p" -- --test-threads=4 || { echo "FAILED: $p"; fail=1; }
        done
      fi ;;
    shell)  cargo build -j 8 -p pp-shell && cargo test -j 8 -p pp-shell -- --test-threads=4 ;;
    smoke)  bash scripts/smoke.sh ;;
    *) echo "unknown step $s"; exit 2 ;;
  esac
  rc=$?
  if [ $rc -ne 0 ]; then echo "STEP FAILED: $s ($rc)"; fail=1; fi
done
exit $fail
