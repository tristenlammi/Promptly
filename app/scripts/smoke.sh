#!/usr/bin/env bash
# The backend working end to end, for a person to watch.
#
# Builds pp-engine, starts it with the fake agent (--fake) on a temporary data folder, and
# with a small client (crates/engine/examples/smoke.rs) adds a temporary project, makes a
# thread, runs a turn that writes a file and prints the diff. Exits 0 when all of that
# worked. The engine is the client's child and is stopped at the end: nothing is left
# running, and the temporary folders are removed.
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build -p pp-engine-bin --quiet
target="${CARGO_TARGET_DIR:-target}"
engine="$target/debug/pp-engine"
if [ -f "$engine.exe" ]; then
  engine="$engine.exe"
fi
cargo run -p pp-engine --example smoke --quiet -- "$engine"
