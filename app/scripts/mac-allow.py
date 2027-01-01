#!/usr/bin/env python3
"""Says yes, for the person, to Promptly's notifications on a Mac that is only for tests
(`mac-use.sh`)."""

import plistlib
import subprocess
import sys
from pathlib import Path

name = "group.com.apple.usernoted"
kept = Path.home() / "Library/Group Containers" / name / "Library/Preferences" / name
run = lambda *a, **more: subprocess.run(a, check=True, capture_output=True, **more).stdout
all_of_it = plistlib.loads(run("plutil", "-convert", "xml1", "-o", "-", f"{kept}.plist"))
ours = [a for a in all_of_it["apps"] if a.get("bundle-id") == "org.promptly.projects"]
if not ours:
    sys.exit("the system does not know Promptly")
for app in ours:
    app["auth"] = 7  # badges, sounds and alerts
    app["flags"] = app.get("flags", 0) | 0x1E | 1 << 25
run("defaults", "import", str(kept), "-", input=plistlib.dumps(all_of_it))
