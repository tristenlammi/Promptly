#!/usr/bin/env bash
# A short look. Goes away again.
app="$1"; out="$2"; mkdir -p "$out"
work=$(mktemp -d); mkdir -p $work/data/shell; echo '{"projects":true}' > $work/data/shell/promptly.json
open -n "$app" --env "PP_DATA_DIR=$work/data" --env "PP_LOG_DIR=$out" --env PP_FAKE_PROVIDER=1 --args --open=projects; sleep 9
SE='tell application "System Events" to tell (first process whose bundle identifier is "org.promptly.projects")'
items() { sudo sfltool dumpbtm 2>/dev/null | grep -i -A12 "promptly" | head -30; }
echo "== before"; items
osascript -e "$SE to keystroke \",\" using command down"; sleep 2; screencapture -x "$out/settings.png"
cat > $work/find.js <<'J'
function run(a) {
  const p = Application("System Events").processes.whose({ bundleIdentifier: "org.promptly.projects" })[0];
  let n = 0, hit = null; const until = Date.now() + 25000;
  const go = (e) => {
    if (hit || Date.now() > until) return; n++;
    let r = "", d = "", t = ""; try { r = e.role(); d = e.description() || ""; t = e.title() || ""; } catch (x) {}
    if (/Open at sign-in/.test(d + t) && /CheckBox|Button|Switch/.test(r)) { hit = e; return; }
    let kids = []; try { kids = e.uiElements(); } catch (x) {}
    for (const k of kids) go(k);
  };
  go(p.windows[0]);
  if (!hit) return "not found after " + n;
  const at = hit.position(), v = hit.value(); hit.actions.byName("AXPress").perform(); delay(2);
  return "looked at " + n + ", at " + at + ", was " + v + ", is " + hit.value();
}
J
osascript -l JavaScript $work/find.js; sleep 1; screencapture -x "$out/on.png"; echo "== on"; items
osascript -l JavaScript $work/find.js; sleep 1; echo "== off"; items
tail -n 5 "$out"/*.log; true
