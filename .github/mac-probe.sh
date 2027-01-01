#!/usr/bin/env bash
# A look at what a script may do with the app on GitHub's Mac. Goes away again.
set -uo pipefail
app="$1"; out="$2"; mkdir -p "$out"
data="$(mktemp -d)"; mkdir -p "$data/shell"; echo '{"projects":true}' > "$data/shell/promptly.json"
open -n "$app" --env "PP_DATA_DIR=$data" --env "PP_LOG_DIR=$out" --env PP_FAKE_PROVIDER=1
sleep 12
pic() { screencapture -x "$out/$1.png"; }
ask() { echo "== $1"; shift; osascript "$@" 2>&1 | head -c 6000; echo; }
SE='tell application "System Events" to tell (first process whose bundle identifier is "org.promptly.projects")'
pic 0
ask menus -e "$SE to get name of menu bar items of menu bar 1"
ask windows -e "$SE to get {name, position, size} of windows"
ask buttons -e "$SE to get {description, position, size} of buttons of window 1"
ask tree -e "$SE to get {role, description, name} of entire contents of window 1"
ask palette -e "$SE to keystroke \"k\" using command down"; sleep 2; pic 1-cmd-k
ask escape -e "$SE to key code 53"; sleep 1
ask settings -e "$SE to keystroke \",\" using command down"; sleep 2; pic 2-cmd-comma
ask close -e "$SE to keystroke \"w\" using command down"; sleep 2; pic 3-cmd-w
echo "still there: $(pgrep -f "$app/Contents/MacOS" || echo no)"
open "$app"; sleep 3; pic 4-opened-again
cat "$out"/*.log
