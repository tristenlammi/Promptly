#!/usr/bin/env bash
# Everything a release should pass: Rust formatting and tests, the UI's typecheck, lint, tests
# and build, and the end-to-end journey through the real engine and the built UI.
#
#   scripts/check.sh           everything
#   scripts/check.sh --quick   without the end-to-end step
#
# Runs every step even if an earlier one fails, prints a summary, exits 1 if any failed.
# Builds are capped at 8 jobs so the computer stays usable. The end-to-end step needs Edge or
# Chrome and git (see e2e/README.md).
set -uo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"
jobs=8
export CARGO_BUILD_JOBS=$jobs
quick=0
[ "${1:-}" = "--quick" ] && quick=1

names=()
results=()
secs=()

step() { # step "name" dir command...
  local name="$1" dir="$2"
  shift 2
  echo
  echo "=== $name ==="
  local start=$SECONDS
  if (cd "$dir" && "$@"); then results+=("ok"); else results+=("FAILED"); fi
  names+=("$name")
  secs+=("$((SECONDS - start))")
}

if [ ! -d "$app/ui/node_modules" ]; then
  step "UI: install packages (npm ci)" "$app/ui" npm ci --no-audit --no-fund
fi

step "Rust: formatting" "$app" cargo fmt --all --check
step "Rust: tests (whole workspace)" "$app" cargo test --workspace -j "$jobs"
step "UI: typecheck" "$app/ui" npm run typecheck
step "UI: lint" "$app/ui" npm run lint
step "UI: tests" "$app/ui" npm test
step "UI: build" "$app/ui" npm run build
if [ "$quick" = 0 ]; then
  step "Engine: build (for the end-to-end test)" "$app" cargo build -p pp-engine-bin -j "$jobs"
  step "End-to-end: the core journey" "$app/e2e" npm test
fi

echo
echo "=== Summary ==="
failed=0
for i in "${!names[@]}"; do
  printf '%-45s %-7s %5ss\n' "${names[$i]}" "${results[$i]}" "${secs[$i]}"
  [ "${results[$i]}" = ok ] || failed=1
done
if [ "$failed" = 1 ]; then echo "Some steps FAILED."; exit 1; fi
echo "All steps passed."
