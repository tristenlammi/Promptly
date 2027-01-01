#!/usr/bin/env bash
# Uses a built Promptly.app on a Mac as a person does, with the keys, the menus and the Dock, in
# front of a stand-in for their server (`mac-server.py`), and checks what comes of it. Needs the
# right to control the computer, which GitHub's Macs give every script. On your own Mac it would
# take over the keyboard for a minute and leave two small files in Downloads.
#
#   scripts/mac-use.sh <Promptly.app> <folder for pictures and the logs>
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="$(cd "$1" && pwd)"
mkdir -p "$2"
seen="$(cd "$2" && pwd)"
program="$app/Contents/MacOS/promptly"
port=8799
work="$(mktemp -d)"
data="$work/data"
mkdir -p "$data/shell"
touch "$work/said"
echo "{\"server\":\"http://localhost:$port\",\"showing\":true,\"projects\":true}" >"$data/shell/promptly.json"
rm -f ~/Downloads/mac-use*.txt
bad=0

good() { echo "ok      $*"; }
fail() { echo "FAILED  $*"; bad=$((bad + 1)); pic "failed-$bad"; }
pic() { screencapture -x "$seen/$1.png" || true; }
running() { pgrep -f "$program" >/dev/null; }
# until_ 10 some command: is it so within ten seconds?
until_() { local n=$(($1 * 4)); shift; while [ "$n" -gt 0 ]; do "$@" >/dev/null 2>&1 && return 0; sleep 0.25; n=$((n - 1)); done; return 1; }
check() { local what="$1" long="$2"; shift 2; if until_ "$long" "$@"; then good "$what"; else fail "$what"; fi; }
no() { ! "$@"; }
# What the page said since `mark`.
mark() { from=$(wc -l <"$work/said"); }
says() { tail -n "+$((from + 1))" "$work/said" | grep -q "$1"; }
logged() { grep -q "$1" "$seen"/*.log; }
page() { echo "$1" >"$work/todo.new" && mv "$work/todo.new" "$work/todo"; }
serve() { python3 "$here/mac-server.py" "$port" "$work" & server=$!; }
start() { open -n "$app" --env "PP_DATA_DIR=$data" --env "PP_LOG_DIR=$seen" --env PP_FAKE_PROVIDER=1 --args "$@"; }
mac() { osascript -e 'with timeout of 15 seconds' -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"org.promptly.projects\")
$1
end tell" -e 'end timeout' 2>&1; }
press() { mac "keystroke \"$1\" using ${2:-command down}" >/dev/null; }
menu() { mac "click menu item \"$2\" of menu 1 of menu bar item \"$1\" of menu bar 1" >/dev/null || fail "no $2 in $1"; }
windows() { mac 'get count of windows'; }
has_windows() { [ "$(windows)" = "$1" ]; }
sheet() { mac 'get count of sheets of window 1' | grep -q '[1-9]'; }
# The system asks the person something, over everything else. They say yes.
allow() { osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to click button "Allow" of window 1' >/dev/null 2>&1; }
escape() { allow; mac 'key code 53' >/dev/null; }
closed() { escape; ! sheet; }
on_the_page() { osascript -l JavaScript "$here/mac-words.js" | grep -q "$1"; }
width() { grep '^width' "$work/said" | tail -1 | cut -d' ' -f2; }

serve
until_ 10 curl -sf "http://localhost:$port/api/health" || fail "the stand-in does not answer"
mark
start
check "the server's page is there" 60 says "loaded; was here before: false"
check "the app is in front" 10 eval "[ \"\$(mac 'get frontmost')\" = true ]"
sleep 2
pic promptly
page info; check "the page reaches the app" 5 says "desktop_info"

echo "menus: $(mac 'get name of menu bar items of menu bar 1')"
for m in Promptly File View Window; do echo "  $m: $(mac "get name of menu items of menu 1 of menu bar item \"$m\" of menu bar 1")"; done
mac 'click menu bar item "View" of menu bar 1' >/dev/null & sleep 1.5; pic menu; mac 'key code 53' >/dev/null; wait $! 2>/dev/null

mark; press j; check "a key with ⌘ reaches the server's page" 5 says "key j"
wide="$(width)"
mark; menu View "Zoom In"; check "Zoom In makes its page larger" 5 says "width"
echo "  $wide points wide, then $(width)"
pic larger
mark; press 0; check "⌘0 puts it back" 5 says "width $wide\$"
mark; page select; sleep 1; press c; press v; check "⌘C and ⌘V" 5 says "pasted copied here"

page download; check "a file comes down" 10 grep -q "from the server" ~/Downloads/mac-use.txt
page blob; check "a file made in the page comes down" 10 grep -q "made in the page" ~/Downloads/mac-use-made.txt
page print; check "the page can be printed" 10 sheet; sleep 1; allow; sleep 1; pic print
check "and that be given up" 5 closed
page paper; check "so can what it made in a frame" 10 sheet; sleep 2; pic paper; check "and given up" 5 closed
press p; check "⌘P prints too" 10 sheet; check "and that be given up too" 5 closed

# The mouse, and not only what it would press: the buttons and the title bar share their place with
# the page's own row.
mouse() { osascript -l JavaScript "$here/mac-mouse.js" "$@"; }
place() { mac 'get position of window 1'; }
mouse click 598 51; check "a click in the top row goes to Projects" 5 on_the_page "Your agents"
sleep 1; pic projects
if [ -n "${CLAUDE_IS_THERE:-}" ]; then
  check "which finds a program that only the shell knows" 10 no on_the_page "Claude Code isn't installed"
fi
before="$(place)"; mouse drag 300 51 340 111; sleep 1; echo "  the window was at $before, is at $(place)"
if [ "$(place)" != "$before" ]; then good "the top row moves the window"; else fail "the top row moves the window"; fi
pic moved
press ,; sleep 1.5; pic settings
press 1; sleep 1; pic promptly-again

mark
press w; check "⌘W closes the window" 5 has_windows 0
if running; then good "and the app goes on"; else fail "and the app goes on"; fi
open "$app"; check "opened again, the window is back" 10 has_windows 1
sleep 1; pic back
if says loaded; then fail "the page was not loaded anew"; else good "the page was not loaded anew"; fi

menu Window "Projects in Its Own Window"; check "Projects in a window of its own" 10 has_windows 2
sleep 1.5; pic two-windows
press w; check "which closes by itself" 5 has_windows 1

kill "$server"; wait "$server" 2>/dev/null
menu View "Reload Promptly"; check "a server that is gone is noticed" 15 logged "server could not be reached"
sleep 1; pic gone
mark; serve; check "and found when it is back" 20 says loaded
pic found

mac 'click menu item "Quit Promptly" of menu 1 of menu bar item "Promptly" of menu bar 1' >/dev/null
check "Quit quits" 20 no running
mark; start; check "the sign-in is still there the next time" 40 says "loaded; was here before: true"

badge() { osascript -e 'tell application "System Events" to tell process "Dock" to get value of attribute "AXStatusLabel" of UI element "Promptly" of list 1' 2>&1; }
shows() { [ "$(badge)" = "$1" ]; }
mark; page badge; check "a number for the Dock" 5 says "desktop_badge null"
# GitHub's Macs have what shows notifications switched off, and their screen does not show the
# question. That the person was asked is in the system's log, and their yes goes into its own file.
# Nobody's own Mac is to be written to like this.
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  centre() { open -a /System/Library/CoreServices/NotificationCenter.app; }
  centre
  asked() { log show --last 1m --predicate 'process == "usernoted"' --style compact | grep -q "request for permission for org.promptly.projects"; }
  check "for which the person is asked" 5 asked
  python3 "$here/mac-allow.py" || fail "no yes could be given"
  press q; until_ 20 no running
  killall usernoted NotificationCenter cfprefsd; sleep 2; centre; sleep 1
  mark; start; until_ 40 says loaded
  page badge; check "then it is on the app's icon" 10 shows 3
  mark; page notify; check "and a notification can be sent" 10 says "desktop_notify null"
  sleep 1; pic allowed
fi
press q; check "⌘Q quits" 20 no running
if logged "the app ended"; then good "in good order"; else fail "in good order"; fi

kill "$server"
cp "$work/said" "$seen/said.txt"
cp ~/Library/Logs/DiagnosticReports/promptly* "$seen" 2>/dev/null
rm -rf "$work" ~/Downloads/mac-use*.txt
echo "$bad failed"
[ "$bad" = 0 ]
