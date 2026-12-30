"""Draws the widgets' own art as Android vectors: the clock faces and hands, the
weather, and the round shapes older phones need (Android 10 and 11 can't round a
widget's corners themselves). Run after changing it: python android/gen_widget_art.py

The clock numerals are DM Sans (res/font, OFL), read straight from the font file:
a widget is drawn by the launcher, which can't use an app's own fonts.
"""
from __future__ import annotations

import json
import math
import re
import struct
from pathlib import Path

RES = Path(__file__).resolve().parent / "app/src/main/res"
HEAD = '<?xml version="1.0" encoding="utf-8"?>\n<!-- Drawn by android/gen_widget_art.py: change it there. -->\n'


# ------------------------------------------------------------------ a font's outlines


class Font:
    """Just enough TrueType to read a digit's outline and width."""

    def __init__(self, path: Path) -> None:
        self.b = b = path.read_bytes()
        n = struct.unpack(">H", b[4:6])[0]
        self.t = {b[12 + 16 * i : 16 + 16 * i].decode(): struct.unpack(">II", b[20 + 16 * i : 28 + 16 * i]) for i in range(n)}
        self.units = self.u16(self.t["head"][0] + 18)
        self.long = self.u16(self.t["head"][0] + 50)
        self.hm = self.u16(self.t["hhea"][0] + 34)

    def u16(self, at: int) -> int:
        return struct.unpack(">H", self.b[at : at + 2])[0]

    def s16(self, at: int) -> int:
        return struct.unpack(">h", self.b[at : at + 2])[0]

    def glyph_of(self, ch: str) -> int:
        cmap = self.t["cmap"][0]
        for i in range(self.u16(cmap + 2)):
            sub = cmap + struct.unpack(">I", self.b[cmap + 8 + 8 * i : cmap + 12 + 8 * i])[0]
            if self.u16(sub) != 4:
                continue
            seg = self.u16(sub + 6) // 2
            ends, starts = sub + 14, sub + 16 + 2 * seg
            deltas, ranges = starts + 2 * seg, starts + 4 * seg
            c = ord(ch)
            for s in range(seg):
                if self.u16(ends + 2 * s) >= c >= self.u16(starts + 2 * s):
                    r = self.u16(ranges + 2 * s)
                    if r == 0:
                        return (c + self.u16(deltas + 2 * s)) & 0xFFFF
                    g = self.u16(ranges + 2 * s + r + 2 * (c - self.u16(starts + 2 * s)))
                    return (g + self.u16(deltas + 2 * s)) & 0xFFFF
        raise KeyError(ch)

    def width(self, ch: str) -> int:
        g = min(self.glyph_of(ch), self.hm - 1)
        return self.u16(self.t["hmtx"][0] + 4 * g)

    def contours(self, ch: str) -> list[list[tuple[int, int, bool]]]:
        g, loca = self.glyph_of(ch), self.t["loca"][0]
        off = struct.unpack(">I", self.b[loca + 4 * g : loca + 4 * g + 4])[0] if self.long else 2 * self.u16(loca + 2 * g)
        p = self.t["glyf"][0] + off
        nc = self.s16(p)
        assert nc > 0, f"{ch} is a composite glyph"
        ends = [self.u16(p + 10 + 2 * i) for i in range(nc)]
        p += 10 + 2 * nc
        p += 2 + self.u16(p)
        flags: list[int] = []
        while len(flags) <= ends[-1]:
            f = self.b[p]
            p += 1
            flags.append(f)
            if f & 8:
                flags += [f] * self.b[p]
                p += 1

        def axis(short: int, same: int) -> list[int]:
            nonlocal p
            v, out = 0, []
            for f in flags:
                if f & short:
                    v += self.b[p] if f & same else -self.b[p]
                    p += 1
                elif not f & same:
                    v += self.s16(p)
                    p += 2
                out.append(v)
            return out

        xs, ys = axis(2, 16), axis(4, 32)
        pts = [(x, y, bool(f & 1)) for x, y, f in zip(xs, ys, flags)]
        out, a = [], 0
        for e in ends:
            out.append(pts[a : e + 1])
            a = e + 1
        return out

    def path(self, text: str, cx: float, cy: float, size: float) -> str:
        """[text] centred on (cx, cy), its digits [size] tall in the em."""
        k = size / self.units
        cap = 700 * k * (self.units / 1000)
        x0 = cx - sum(self.width(c) for c in text) * k / 2
        out = []
        for ch in text:
            for c in self.contours(ch):
                # Quadratic curves: a corner between two off-curve points is halfway.
                full: list[tuple[float, float, bool]] = []
                for i, (x, y, on) in enumerate(c):
                    px, py, pon = c[i - 1]
                    if not on and not pon:
                        full.append(((x + px) / 2, (y + py) / 2, True))
                    full.append((x, y, on))
                while not full[0][2]:
                    full.append(full.pop(0))
                f = lambda q: f"{x0 + q[0] * k:.2f},{cy + cap / 2 - q[1] * k:.2f}"  # noqa: E731
                d, i = f"M{f(full[0])}", 1
                while i < len(full):
                    if full[i][2]:
                        d += f"L{f(full[i])}"
                        i += 1
                    else:
                        d += f"Q{f(full[i])} {f(full[(i + 1) % len(full)])}"
                        i += 2
                out.append(d + "Z")
            x0 += self.width(ch) * k
        return "".join(out)


# ------------------------------------------------------------------ vectors


def circle(x: float, y: float, r: float) -> str:
    return f"M{x - r:.2f},{y:.2f}a{r:.2f},{r:.2f} 0 1,0 {2 * r:.2f},0a{r:.2f},{r:.2f} 0 1,0 {-2 * r:.2f},0Z"


def fill(d: str, color: str, alpha: float = 1) -> str:
    a = f' android:fillAlpha="{alpha:g}"' if alpha < 1 else ""
    return f'    <path android:fillColor="{color}"{a} android:pathData="{d}" />\n'


def stroke(d: str, color: str, w: float, alpha: float = 1) -> str:
    a = f' android:strokeAlpha="{alpha:g}"' if alpha < 1 else ""
    return f'    <path android:strokeColor="{color}" android:strokeWidth="{w:g}"{a} android:strokeLineCap="round" android:strokeLineJoin="round" android:pathData="{d}" />\n'


def save(name: str, dp: int, view: int, *parts: str) -> None:
    (RES / "drawable" / f"{name}.xml").write_text(
        f'{HEAD}<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
        f'    android:width="{dp}dp" android:height="{dp}dp" android:viewportWidth="{view}" android:viewportHeight="{view}">\n'
        f'{"".join(parts)}</vector>\n',
        encoding="utf-8",
        newline="\n",
    )


def at(angle: float, r: float, c: float = 100) -> tuple[float, float]:
    a = math.radians(angle - 90)
    return c + r * math.cos(a), c + r * math.sin(a)


def line(a: tuple[float, float], b: tuple[float, float]) -> str:
    return f"M{a[0]:.2f},{a[1]:.2f}L{b[0]:.2f},{b[1]:.2f}"


INK, INK2, CARD = "@color/wg_ink", "@color/wg_ink_soft", "@color/wg_dial"
TERRACOTTA, WHITE = "#FFD97757", "#FFFFFFFF"
# Big, because AnalogClock only ever scales its art down.
FACE = 420


def clocks() -> None:
    font = Font(RES / "font/dm_sans_500.ttf")
    save("wc_disc", FACE, 200, fill(circle(100, 100, 100), CARD))
    save("wc_disc_glass", FACE, 200, fill(circle(100, 100, 100), "@color/wg_glass"))
    save("wc_disc_orbit", FACE, 200, fill(circle(100, 100, 100), TERRACOTTA))

    # Dial: numbers inside a ring of fine minute marks.
    small = "".join(line(at(i * 6, 90.5), at(i * 6, 93.5)) for i in range(60) if i % 5)
    big = "".join(line(at(i * 30, 88.5), at(i * 30, 93.5)) for i in range(12))
    nums = "".join(font.path(str(n), *at(n * 30, 73), 19) for n in range(1, 13))
    save("wc_dial", FACE, 200, stroke(small, INK2, 1, 0.55), stroke(big, INK, 1.9), fill(nums, INK))
    # The same without numbers, for a clock too small to read them on.
    save("wc_dial_plain", FACE, 200, stroke("".join(line(at(i * 30, 80 if i % 3 else 74), at(i * 30, 88)) for i in range(12)), INK, 4.5, 0.85))

    def hand(name: str, color: str, w: float, tip: float, tail: float, hub: float, *more: str) -> None:
        save(name, FACE, 200, stroke(line((100, 100 + tail), (100, 100 - tip)), color, w), fill(circle(100, 100, hub), color), *more)

    hand("wc_hand_hour", INK, 7, 44, 0, 5)
    hand("wc_hand_minute", INK, 4.6, 72, 0, 5)
    hand("wc_hand_second", TERRACOTTA, 1.6, 82, 17, 3.6, fill(circle(100, 100, 1.3), CARD))
    hand("wc_hand_hour_plain", INK, 12, 40, 0, 6)
    hand("wc_hand_minute_plain", INK, 8, 68, 0, 6)

    # Orbit: the hour is the big ball, the minute the small one further out.
    dots = "".join(circle(*at(i * 30, 84), 1.7 if i % 3 else 2.6) for i in range(12))
    save("wc_orbit", FACE, 200, stroke(circle(100, 100, 56), WHITE, 1.2, 0.35), fill(dots, WHITE, 0.6))
    save("wc_orbit_hour", FACE, 200, fill(circle(100, 44, 14), WHITE))
    save("wc_orbit_minute", FACE, 200, fill(circle(100, 16, 9.5), TERRACOTTA), fill(circle(100, 16, 7), WHITE))
    # … and see-through: the wallpaper behind, so the balls bring the colour.
    save("wc_orbit_ink", FACE, 200, stroke(circle(100, 100, 56), INK, 1.2, 0.25), fill(dots, INK, 0.45))
    save("wc_orbit_hour_ink", FACE, 200, fill(circle(100, 44, 14), TERRACOTTA))
    save("wc_orbit_minute_ink", FACE, 200, fill(circle(100, 16, 7), INK))


# ------------------------------------------------------------------ weather

CLOUD = "M7.2,18.6a4.4,4.4 0 0,1 -0.5,-8.77a5.6,5.6 0 0,1 10.77,-0.93a4.9,4.9 0 0,1 -0.77,9.7Z"


def moved(d: str, dx: float, dy: float) -> str:
    """[d] (an M, arcs and Z) moved along: only the absolute points move."""
    out, i = "", 0
    while i < len(d):
        if d[i] == "M":
            j = d.index("a", i)
            x, y = map(float, d[i + 1 : j].split(","))
            out += f"M{x + dx:g},{y + dy:g}"
            i = j
        else:
            out += d[i]
            i += 1
    return out


def sun(x: float, y: float, r: float, ray: float, c: str, turn: tuple[int, int] = (0, 360)) -> list[str]:
    rays = "".join(line(at2(x, y, a, r + 1.9), at2(x, y, a, r + 1.9 + ray)) for a in range(*turn, 45))
    return [fill(circle(x, y, r), c), stroke(rays, c, 1.6)]


def at2(x: float, y: float, a: float, r: float) -> tuple[float, float]:
    t = math.radians(a)
    return x + r * math.cos(t), y + r * math.sin(t)


def moon(x: float, y: float, r: float, c: str) -> str:
    # A circle with a bite out of it.
    a, b = at2(x, y, -75, r), at2(x, y, 15, r)
    return fill(f"M{a[0]:.2f},{a[1]:.2f}A{r},{r} 0 1,0 {b[0]:.2f},{b[1]:.2f}A{r * 0.82:.2f},{r * 0.82:.2f} 0 0,1 {a[0]:.2f},{a[1]:.2f}Z", c)


def drops(xs: list[float], y: float, dy: float, c: str, w: float = 1.6) -> str:
    return stroke("".join(line((x, y), (x - dy * 0.36, y + dy)) for x in xs), c, w)


def weather() -> None:
    """Two palettes: on the widget's own background (colours follow light and
    dark), and on the sky."""
    for tail, s, m, cloud, rain, bolt in (
        ("", "@color/wx_sun", "@color/wx_moon", "@color/wx_cloud", "@color/wx_rain", "@color/wx_bolt"),
        ("_sky", "#FFFFD479", "#FFF6EBD5", WHITE, "#FFD3E9FB", "#FFFFD479"),
    ):
        up = moved(CLOUD, 0, -3.4)
        save(f"wx_clear{tail}", 24, 24, *sun(12, 12, 4.6, 2.2, s))
        save(f"wx_clear_night{tail}", 24, 24, moon(12, 12, 8, m))
        low = moved(CLOUD, 0.6, 1.2)
        save(f"wx_partly{tail}", 24, 24, *sun(8.6, 8, 3.7, 1.7, s, (180, 316)), fill(low, cloud))
        save(f"wx_partly_night{tail}", 24, 24, moon(8.4, 7.4, 5.2, m), fill(low, cloud))
        save(f"wx_cloudy{tail}", 24, 24, fill(moved(CLOUD, 2.6, -3), cloud, 0.5), fill(moved(CLOUD, -1, 0.6), cloud))
        save(f"wx_fog{tail}", 24, 24, fill(moved(CLOUD, 0, -4), cloud, 0.75), stroke("M5,17.6H19M7.5,20.8H16.5", cloud, 1.7))
        save(f"wx_drizzle{tail}", 24, 24, fill(up, cloud), drops([8.6, 12.4, 16.2], 18.3, 1.8, rain))
        save(f"wx_rain{tail}", 24, 24, fill(up, cloud), drops([8.8, 12.8, 16.8], 18, 4, rain, 1.8))
        flakes = "".join(circle(x, y, 1.15) for x, y in ((8, 18.6), (12, 20.6), (16, 18.6), (9.6, 22.3), (14.4, 22.3)))
        save(f"wx_snow{tail}", 24, 24, fill(up, cloud), fill(flakes, rain))
        save(f"wx_storm{tail}", 24, 24, fill(up, cloud), fill("M12.9,14.6L8.8,19.4H11.6L10.6,23.2L15.2,17.9H12.2L13.9,14.6Z", bolt))


# ------------------------------------------------------------------ icons


def icons() -> None:
    save("wg_pause", 24, 24, stroke("M9,7V17M15,7V17", WHITE, 2.6))
    save("wg_play", 24, 24, fill("M9,6.6a1,1 0 0,1 1.5,-0.87L18.6,11.1a1,1 0 0,1 0,1.75L10.5,18.27A1,1 0 0,1 9,17.4Z", WHITE))
    save("wg_stop", 24, 24, stroke("M7.8,7.8L16.2,16.2M16.2,7.8L7.8,16.2", WHITE, 2.3))
    save("wg_timer", 24, 24, stroke(circle(12, 13.4, 7.4) + "M12,13.4V9.4M9.8,2.8H14.2", WHITE, 1.9))
    save("wg_alarm", 24, 24, stroke(circle(12, 13, 7.2) + "M12,9.2V13L14.6,14.7M3.6,6.6L6.8,3.8M20.4,6.6L17.2,3.8", WHITE, 1.9))
    def lined(name: str, d: str, w: float = 1.9) -> None:
        save(f"wg_{name}", 24, 24, stroke(d, WHITE, w))

    lined("chat", "M5.6,5h12.8a2.1,2.1 0 0,1 2.1,2.1v7.3a2.1,2.1 0 0,1 -2.1,2.1H11.6L7.4,20v-3.5H5.6a2.1,2.1 0 0,1 -2.1,-2.1V7.1a2.1,2.1 0 0,1 2.1,-2.1z")
    lined("mail", "M5.4,5.6h13.2a2,2 0 0,1 2,2v8.8a2,2 0 0,1 -2,2H5.4a2,2 0 0,1 -2,-2V7.6a2,2 0 0,1 2,-2zM4,7.4l8,5.8l8,-5.8")
    lined("health", "M3,12.6h3.6l2.5,-6.8l4.5,12.6l2.7,-7.6l1,1.8H21")
    lined("spark", "M11.2,4.6c0.8,4.5 2.9,6.6 7.4,7.4c-4.5,0.8 -6.6,2.9 -7.4,7.4c-0.8,-4.5 -2.9,-6.6 -7.4,-7.4c4.5,-0.8 6.6,-2.9 7.4,-7.4zM18.8,3.8v3.4M17.1,5.5h3.4")
    lined("bell", "M5.8,16.6c1.3,-1.2 1.6,-2.8 1.6,-5.9a4.6,4.6 0 0,1 9.2,0c0,3.1 0.3,4.7 1.6,5.9zM10.3,19.4a2,2 0 0,0 3.4,0")
    lined("study", "M12,6.6C10,5 7,4.7 4,5.1v12.6c3,-0.4 6,-0.1 8,1.5c2,-1.6 5,-1.9 8,-1.5V5.1C17,4.7 14,5 12,6.6zM12,6.6V19.2")
    lined("home", "M4.2,11.2L12,4.6l7.8,6.6M6.4,9.6v9.2h11.2V9.6M10.2,18.8v-4.6h3.6v4.6")
    lined("work", "M5.4,8h13.2a1.8,1.8 0 0,1 1.8,1.8v7.4a1.8,1.8 0 0,1 -1.8,1.8H5.4a1.8,1.8 0 0,1 -1.8,-1.8V9.8A1.8,1.8 0 0,1 5.4,8zM9,8V5.4h6V8M3.8,12.6h16.4")
    lined("calendar", "M6,5.6h12a2,2 0 0,1 2,2v10a2,2 0 0,1 -2,2H6a2,2 0 0,1 -2,-2v-10a2,2 0 0,1 2,-2zM4.2,10h15.6M8.4,3.6v3.6M15.6,3.6v3.6")
    lined("dinner", "M5,12h14a7,5.6 0 0,1 -4.4,6.6H9.4A7,5.6 0 0,1 5,12zM9.4,3.8c-1,1.3 1,2.3 0,3.8M14.2,3.8c-1,1.3 1,2.3 0,3.8")
    lined("wallet", "M6,6h11.4a1.6,1.6 0 0,1 1.6,1.6V9M6,6a2,2 0 0,0 -2,2v8.8a2,2 0 0,0 2,2h12.2a1.8,1.8 0 0,0 1.8,-1.8v-6.2A1.8,1.8 0 0,0 18.2,9H6a2,2 0 0,1 -2,-1.6M16,13.9h0.1")
    lined("habit", circle(12, 12, 8.2) + "M8.4,12.3L10.9,14.8L15.6,9.6")
    lined("food", "M7.2,3.8v5M4.8,3.8v3.6a2.4,2.4 0 0,0 4.8,0V3.8M7.2,9.8v10.4M17,20.2v-6.6M17,13.6h-2.6c0,-4.6 0.6,-8.4 2.6,-9.8z")
    lined("day", circle(12, 12, 4) + "M12,3.4v1.8M12,18.8v1.8M3.4,12h1.8M18.8,12h1.8M5.9,5.9l1.3,1.3M16.8,16.8l1.3,1.3M18.1,5.9l-1.3,1.3M7.2,16.8l-1.3,1.3")
    save("wg_cart", 24, 24, stroke("M3.5,4.5H5.6L7.8,15.2H17.6L19.9,7.6H6.3", WHITE, 1.9), fill(circle(9, 19, 1.5), WHITE), fill(circle(16.6, 19, 1.5), WHITE))
    save("wg_circle", 24, 24, stroke(circle(12, 12, 9), WHITE, 1.7))
    save("wg_circle_done", 24, 24, fill(circle(12, 12, 9.85), TERRACOTTA), stroke("M7.8,12.4L10.7,15.3L16.2,9.3", WHITE, 2))
    save("wg_check", 24, 24, stroke("M6.4,12.6L10.4,16.6L17.8,8.4", WHITE, 2.6))
    save("wg_drop", 24, 24, fill("M12,3.2C12,3.2 5.8,9.9 5.8,14.6a6.2,6.2 0 0,0 12.4,0C18.2,9.9 12,3.2 12,3.2Z", WHITE))


# ------------------------------------------------------------------ the pictures of habits


def habit_pictures() -> None:
    """The line pictures a habit can have (Lucide, ISC), the ones the web app draws:
    from its own list and its own copy of them. A name Android hasn't got yet shows
    the habit's first letter there, so run this after adding one."""
    front = RES.parents[4] / "frontend"
    page = (front / "src/items/kinds/habits/pictures.tsx").read_text(encoding="utf-8")
    names = re.findall(r'"([a-z-]+)": [A-Z]', page[page.index("PICTURES: Record") : page.index("FROM_EMOJI")])
    for name in names:
        js = (front / f"node_modules/lucide-react/dist/esm/icons/{name}.js").read_text(encoding="utf-8")
        body = js[js.index("createLucideIcon(") : js.index("export {")]
        shapes = []
        for tag, attrs in re.findall(r'"(path|circle|rect|line|polyline|polygon|ellipse)",\s*\{([^}]*)\}', body):
            a = dict(re.findall(r'(\w+): "([^"]*)"', attrs))
            n = {k: float(v) for k, v in a.items() if re.fullmatch(r"-?[\d.]+", v)}
            if tag == "path":
                shapes.append(a["d"])
            elif tag == "circle":
                shapes.append(circle(n["cx"], n["cy"], n["r"]))
            elif tag == "line":
                shapes.append(line((n["x1"], n["y1"]), (n["x2"], n["y2"])))
            elif tag == "rect":
                r, w, h = n.get("rx", 0), n["width"], n["height"]
                turn = lambda x, y: f"a{r:g},{r:g} 0 0,1 {x:g},{y:g}" if r else ""  # noqa: E731
                shapes.append(f"M{n['x'] + r:g},{n['y']:g}h{w - 2 * r:g}{turn(r, r)}v{h - 2 * r:g}{turn(-r, r)}h{2 * r - w:g}{turn(-r, -r)}v{2 * r - h:g}{turn(r, -r)}Z")
            elif tag in ("polyline", "polygon"):
                p = a["points"].replace(",", " ").split()
                shapes.append("M" + "L".join(f"{x},{y}" for x, y in zip(p[::2], p[1::2])) + ("Z" if tag == "polygon" else ""))
            else:
                raise ValueError(f"{name}: {tag}")
        assert len(shapes) == body.count("key: "), name
        save(f"wh_{name.replace('-', '_')}", 24, 24, *(stroke(d, WHITE, 1.75) for d in shapes))
    known = "\n".join(f'        "{n}" to R.drawable.wh_{n.replace("-", "_")},' for n in names)
    (RES.parent / "java/org/promptly/sync/widgets/HabitPictures.kt").write_text(
        "package org.promptly.sync.widgets\n\nimport org.promptly.sync.R\n\n"
        "/** The line picture of a habit by its name. Drawn by android/gen_widget_art.py: change it there. */\n"
        f"object HabitPictures {{\n    val all: Map<String, Int> = mapOf(\n{known}\n    )\n}}\n",
        encoding="utf-8",
        newline="\n",
    )


# ------------------------------------------------------------------ the clocks' layouts
# TextClock, AnalogClock and Chronometer move by themselves, drawn by the home
# screen: the app never wakes for them. Glance has none of them, so they come in
# as plain layouts.

NS = 'xmlns:android="http://schemas.android.com/apk/res/android"'


def layout(name: str, body: str, folder: str = "layout") -> None:
    (RES / folder).mkdir(exist_ok=True)
    (RES / folder / f"{name}.xml").write_text(HEAD + body, encoding="utf-8", newline="\n")


def text_view(kind: str, vid: str, color: str, gravity: str, family: str, extra: str = "", ns: str = "") -> str:
    return (
        f'<{kind} {ns}android:id="@+id/{vid}"\n    android:layout_width="match_parent" android:layout_height="match_parent"\n'
        f'    android:gravity="{gravity}" android:includeFontPadding="false" android:maxLines="1" android:singleLine="true"\n'
        f'    android:fontFamily="{family}" android:textColor="{color}" android:textSize="14dp" android:textAlignment="gravity"{extra} />\n'
    )


def layouts() -> None:
    colors = {"ink": INK, "soft": INK2, "white": WHITE, "faint": "#CCFFFFFF"}
    for cname, color in colors.items():
        for gname, gravity in (("start", "start|center_vertical"), ("center", "center"), ("end", "end|center_vertical")):
            layout(f"wc_time_{cname}_{gname}", text_view("TextClock", "wc_text", color, gravity, "sans-serif-medium", ns=NS + " "))
            layout(f"wc_words_{cname}_{gname}", text_view("TextClock", "wc_text", color, gravity, "sans-serif", ns=NS + " "))
        layout(f"wc_count_{cname}", text_view("Chronometer", "wc_count", color, "start|center_vertical", "sans-serif-medium", ns=NS + " "))
        layout(f"wc_count_{cname}_center", text_view("Chronometer", "wc_count", color, "center", "sans-serif-medium", ns=NS + " "))
    #      name          disc             date      dial             hour                  minute                  second
    faces = (
        ("dial", "wc_disc", True, "wc_dial", "wc_hand_hour", "wc_hand_minute", "wc_hand_second"),
        ("dial_glass", "wc_disc_glass", True, "wc_dial", "wc_hand_hour", "wc_hand_minute", "wc_hand_second"),
        ("plain", "wc_disc", False, "wc_dial_plain", "wc_hand_hour_plain", "wc_hand_minute_plain", None),
        ("plain_glass", "wc_disc_glass", False, "wc_dial_plain", "wc_hand_hour_plain", "wc_hand_minute_plain", None),
        ("bare", None, False, "wc_dial", "wc_hand_hour", "wc_hand_minute", "wc_hand_second"),
        ("orbit", "wc_disc_orbit", True, "wc_orbit", "wc_orbit_hour", "wc_orbit_minute", None),
        ("orbit_glass", "wc_disc_glass", True, "wc_orbit_ink", "wc_orbit_hour_ink", "wc_orbit_minute_ink", None),
    )
    for name, disc, middle, dial, hour, minute, second in faces:
        for folder in ("layout", "layout-v31") if second else ("layout",):
            tick = f' android:hand_second="@drawable/{second}"' if folder.endswith("31") else ""
            pic = f'    <ImageView android:layout_width="match_parent" android:layout_height="match_parent" android:scaleType="fitCenter" android:src="@drawable/{disc}" android:importantForAccessibility="no" />\n' if disc else ""
            words = ""
            if middle:
                words = "    " + text_view("TextClock", "wc_text", WHITE if name == "orbit" else (INK if name.startswith("orbit") else INK2), "center", "sans-serif-medium").replace("\n    ", "\n        ")
            layout(
                f"wc_face_{name}",
                f'<FrameLayout {NS}\n    android:layout_width="match_parent" android:layout_height="match_parent">\n{pic}{words}'
                f'    <AnalogClock android:id="@+id/wc_analog" android:layout_width="match_parent" android:layout_height="match_parent"\n'
                f'        android:dial="@drawable/{dial}" android:hand_hour="@drawable/{hour}" android:hand_minute="@drawable/{minute}"{tick} />\n'
                "</FrameLayout>\n",
                folder,
            )


if __name__ == "__main__":
    clocks()
    layouts()
    weather()
    icons()
    habit_pictures()
