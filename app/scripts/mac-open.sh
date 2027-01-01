#!/usr/bin/env bash
# Opens a built Promptly.app on a Mac as the Finder does (not from this shell, whose PATH a real
# start does not have), on a data folder of its own with the scripted agent, and checks that the
# window and its page came up, that it stays up, and that ⌘Q's way of ending it stops the engine
# first and leaves nothing running. Twice: as it is the first time, and at Projects.
#
#   scripts/mac-open.sh <Promptly.app> <folder for pictures and the logs>
set -euo pipefail
app="$(cd "$1" && pwd)"
mkdir -p "$2"
pictures="$(cd "$2" && pwd)"
program="$app/Contents/MacOS/promptly"

running() { pgrep -f "$program" || true; }
tell() { echo "--- $*"; }
fail() {
  echo "FAILED ($name): $*" >&2
  screencapture -x "$pictures/$name-failed.png" || true
  cat "$seen"/*.log 2>/dev/null || true
  cp ~/Library/Logs/DiagnosticReports/promptly* "$seen" 2>/dev/null || true
  pkill -9 -f "$program" 2>/dev/null || true
  exit 1
}
logged() { # logged "text" seconds
  for _ in $(seq "$2"); do
    if grep -q "$1" "$seen"/*.log 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

try() { # try name settings [argument]
  name="$1"
  seen="$pictures/$name"
  mkdir -p "$seen"
  data="$(mktemp -d)"
  mkdir -p "$data/shell"
  echo "$2" >"$data/shell/promptly.json"
  shift 2
  [ -z "$(running)" ] || fail "it is running already"
  open -n "$app" --env "PP_DATA_DIR=$data" --env "PP_LOG_DIR=$seen" --env PP_FAKE_PROVIDER=1 --args "$@"

  logged "window opened" 60 || fail "no window after a minute"
  logged "page loaded" 60 || fail "the window's page did not load"
  logged "the shell said where programs are" 1 || fail "the shell's PATH was not taken over"
  sleep 8
  screencapture -x "$pictures/$name.png" || tell "no picture could be taken"
  [ -n "$(running)" ] || fail "it ended by itself"

  osascript -e 'with timeout of 20 seconds' -e 'tell application id "org.promptly.projects" to quit' -e 'end timeout' ||
    tell "the quit was not answered"
  for _ in $(seq 20); do
    [ -z "$(running)" ] && break
    sleep 1
  done
  [ -z "$(running)" ] || fail "it did not quit"
  logged "the app ended" 1 || fail "it was cut off instead of ending"
  cat "$seen"/*.log
  rm -rf "$data"
  tell "$name: opened, stayed and quit"
}

try first '{}'
try projects '{"projects":true}' --open=projects
