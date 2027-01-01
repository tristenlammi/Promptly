#!/usr/bin/env bash
# A short look. Goes away again.
app="$1"; out="$2"; mkdir -p "$out"; L=com.apple.notificationcenterui
echo "== state"; launchctl print-disabled gui/$UID | grep -i notif; launchctl print gui/$UID/$L 2>&1 | head -25; pgrep -fl -i notif
ls /System/Library/LaunchAgents | grep -i notif; csrutil status
echo "== start"; launchctl enable gui/$UID/$L; launchctl kickstart -k gui/$UID/$L; echo "kick $?"; sleep 3; pgrep -fl -i notificationcenter
open -a /System/Library/CoreServices/NotificationCenter.app; echo "open $?"; sleep 3; pgrep -fl -i notificationcenter
work=$(mktemp -d); mkdir -p $work/data/shell; echo '{"server":"http://localhost:8799","showing":true,"projects":true}' > $work/data/shell/promptly.json
python3 app/scripts/mac-server.py 8799 $work & sleep 1
open -n "$app" --env "PP_DATA_DIR=$work/data" --env "PP_LOG_DIR=$out" --env PP_FAKE_PROVIDER=1; sleep 12
b() { osascript -e 'tell application "System Events" to tell process "Dock" to get value of attribute "AXStatusLabel" of UI element "Promptly" of list 1' 2>&1; }
echo notify > $work/todo; sleep 3; screencapture -x "$out/asked.png"
osascript -e 'tell application "System Events" to get name of every process' 
osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "com.apple.notificationcenterui") to get entire contents of window 1' 2>&1 | head -c 3000
osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "com.apple.notificationcenterui") to get {role, description, position, size} of every UI element of window 1' 2>&1 | head -c 3000
echo; sleep 2; echo badge > $work/todo; sleep 2; echo "badge $(b)"; screencapture -x "$out/later.png"; cat $work/said | tail -4
log show --last 1m --predicate 'process == "usernoted" OR process == "NotificationCenter"' --style compact 2>/dev/null | grep -i promptly | tail -25 | cut -c1-300
cat "$out"/*.log | tail -4; true
