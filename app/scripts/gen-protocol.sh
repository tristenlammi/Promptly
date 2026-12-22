#!/usr/bin/env bash
# Regenerates the UI's TypeScript from crates/protocol. Run from anywhere, after any change there.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf ui/src/protocol/generated
cargo test -p pp-protocol --quiet
cargo run -p pp-protocol --example gen_ts --quiet
