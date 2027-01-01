#!/usr/bin/env bash
# A short look. Goes away again.
app="$1"; out="$2"; mkdir -p "$out"
open -a /System/Library/CoreServices/NotificationCenter.app; sleep 2
work=$(mktemp -d); mkdir -p $work/data/shell; echo '{"server":"http://localhost:8799","showing":true,"projects":true}' > $work/data/shell/promptly.json
python3 app/scripts/mac-server.py 8799 $work & sleep 1
start() { open -n "$app" --env "PP_DATA_DIR=$work/data" --env "PP_LOG_DIR=$out" --env PP_FAKE_PROVIDER=1; sleep 9; }
b() { osascript -e 'tell application "System Events" to tell process "Dock" to get value of attribute "AXStatusLabel" of UI element "Promptly" of list 1' 2>&1; }
start
echo notify > $work/todo; sleep 3; screencapture -x "$out/asked.png"
echo "== log"
log show --last 15s --predicate 'process == "usernoted" OR process == "NotificationCenter"' --style compact 2>/dev/null | grep -i "present\|suppress\|dnd\|mirror\|shar" | tail -14 | cut -c60-760
echo "== prefs"
f=$(ls ~/Library/Group\ Containers/group.com.apple.usernoted/Library/Preferences/*.plist ~/Library/Preferences/com.apple.ncprefs.plist 2>/dev/null); echo "$f"
echo "$f" | while read -r p; do echo "-- $p"; plutil -p "$p" | grep -n -B8 -A8 org.promptly | head -40; done
echo "== yes"
cat > $work/yes.py <<'P'
import plistlib, sys, subprocess
for p in sys.stdin.read().split("\n"):
    if not p: continue
    d = plistlib.loads(subprocess.run(["plutil", "-convert", "xml1", "-o", "-", p], capture_output=True).stdout)
    for a in d.get("apps", []):
        if a.get("bundle-id") == "org.promptly.projects":
            a["auth"] = 7
            a["flags"] = a.get("flags", 0) | 0x2 | 0x4 | 0x8 | 0x10 | (1 << 25)
            print("set", {k: v for k, v in a.items() if k != "req"})
            print(subprocess.run(["defaults", "import", p[:-6], "-"], input=plistlib.dumps(d), capture_output=True))
P
echo "$f" | python3 $work/yes.py
pkill -f Promptly.app/Contents/MacOS; sleep 2; killall usernoted NotificationCenter cfprefsd; sleep 2; open -a /System/Library/CoreServices/NotificationCenter.app; sleep 2
start
echo badge > $work/todo; sleep 2; echo "badge $(b)"; echo notify > $work/todo; sleep 2; screencapture -x "$out/later.png"; tail -5 $work/said
log show --last 15s --predicate 'process == "usernoted" OR process == "NotificationCenter"' --style compact 2>/dev/null | grep -i "promptly" | tail -10 | cut -c60-500
tail -n 3 "$out"/*.log; true
