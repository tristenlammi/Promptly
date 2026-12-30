"""The still pictures of the widgets in the phone's widget picker (res/drawable*/wg_preview_*).

Android 15 and later draw them live from sample data (Widgets.publishPreviews), but only so
often, and older phones never do: these are what's shown then. They're photographs of the
real widgets in the debug app's gallery (sample data, never anyone's own), on white and on
black, so what's see-through can be worked out.

    python widget_previews.py <adb.exe> <serial> [habits …]     (needs Pillow, the debug app, Android 14+)
"""
import collections
import io
import os
import subprocess
import sys
import time

from PIL import Image, ImageChops

ADB = [sys.argv[1], "-s", sys.argv[2]]
RES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app", "src", "main", "res")
SCALE, WIDE, TALL, PAD = 2, 720, 1500, 14
# How big a widget of so many places is, near enough.
CELLS = {(4, 2): (330, 190), (3, 2): (245, 190), (2, 2): (170, 170), (4, 1): (330, 90), (1, 1): (90, 90), (2, 3): (170, 280), (3, 3): (245, 280), (4, 3): (330, 280)}
KINDS = {
    "clock": (2, 2), "weather": (4, 2), "timers": (4, 2), "alarms": (3, 2), "habits": (4, 2), "month": (4, 3), "dinner": (3, 2), "budget": (3, 2),
    "agenda": (4, 2), "tasks": (3, 2), "notes": (3, 3), "one_note": (2, 3), "photo": (2, 2), "apps": (4, 2), "talk": (1, 1), "quick_add": (4, 1),
    "today": (4, 2), "macros": (3, 2), "social": (4, 2), "people": (4, 2), "maps": (3, 2), "on_the_way": (3, 2), "countdown": (2, 2), "health": (3, 2),
    "mail": (3, 2), "study": (3, 2), "suggestions": (4, 3),
}
if sys.argv[3:]:  # only these
    KINDS = {k: KINDS[k] for k in sys.argv[3:]}
GALLERY = {"one_note": "note", "quick_add": "quickadd", "on_the_way": "ontheway"}
MORE = {"photo": " shape=heart"}


def sh(cmd):
    return subprocess.run(ADB + ["shell", cmd], capture_output=True, check=False).stdout


def shot(spec, flat):
    sh("am force-stop org.promptly.app")
    sh(f"am start -n org.promptly.app/org.promptly.sync.widgets.WidgetGallery --es flat {flat} --es show '{spec}'")
    time.sleep(12)
    return Image.open(io.BytesIO(subprocess.run(ADB + ["exec-out", "screencap", "-p"], capture_output=True, check=True).stdout)).convert("RGB")


def pages():
    """The same laying out as the gallery's own, so we know where each one is."""
    page, x, y, tall = [], PAD, 30, 0
    for kind, cells in KINDS.items():
        w, h = CELLS[cells]
        if x + w > WIDE - 2 and x > PAD:
            x, y, tall = PAD, y + tall + PAD, 0
        if y + h > TALL:
            yield page
            page, x, y, tall = [], PAD, 30, 0
        page.append((kind, x, y, w, h))
        x, tall = x + w + PAD, max(tall, h)
    yield page


def cut(white, black):
    """On white and on black: where they're alike it's solid. Only what's reached from the edge
    can be see-through (a countdown moves on between the two)."""
    diff = ImageChops.difference(white, black).convert("L")
    w, h = white.size
    d, px = diff.load(), white.load()
    out = Image.new("RGBA", (w, h))
    o = out.load()
    seen = set()
    todo = collections.deque([(x, y) for x in range(w) for y in (0, h - 1)] + [(x, y) for y in range(h) for x in (0, w - 1)])
    while todo:
        x, y = p = todo.popleft()
        if p in seen or not (0 <= x < w and 0 <= y < h) or d[x, y] < 6:
            continue
        seen.add(p)
        todo.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    for y in range(h):
        for x in range(w):
            a = 255 - d[x, y] if (x, y) in seen else 255
            o[x, y] = (*(max(0, min(255, round(255 - (255 - c) * 255 / a))) for c in px[x, y]), a) if a else (0, 0, 0, 0)
    return out


# Nine minutes past ten: the hands stand clear of the date, and it's morning on the others.
sh("settings put global auto_time 0")
now = time.localtime()
sh(f"cmd alarm set-time {int(time.mktime((now.tm_year, now.tm_mon, now.tm_mday, 10, 7, 30, 0, 0, -1)) * 1000)}")
sh(f"wm size {WIDE * SCALE}x{TALL * SCALE}")
sh(f"wm density {160 * SCALE}")
for night, folder in (("no", "drawable-nodpi"), ("yes", "drawable-night-nodpi")):
    sh(f"cmd uimode night {night}")
    os.makedirs(os.path.join(RES, folder), exist_ok=True)
    for page in pages():
        spec = "; ".join(f"{GALLERY.get(k, k)} {w}x{h}{MORE.get(k, '')}" for k, _, _, w, h in page)
        white, black = shot(spec, "white"), shot(spec, "black")
        for k, x, y, w, h in page:
            box = tuple(v * SCALE for v in (x, y, x + w, y + h))
            cut(white.crop(box), black.crop(box)).save(os.path.join(RES, folder, f"wg_preview_{k}.webp"), quality=88, method=6)
            print(folder, k)
sh("cmd uimode night no")
