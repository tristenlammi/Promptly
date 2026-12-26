"""Things put on top of a page: highlights, drawings, shapes, words, notes,
ticks, pictures and signatures.

Each is an ordinary PDF annotation with its own picture, so every reader shows
it the same. What the editor knows about it goes along (``/PromptlyMark``), so
it can be picked up and changed again; the common kinds made by other programs
can be too (:func:`read_marks`).

A mark is a dict in page coordinates: ``type`` and, by type,

* ``highlight | underline | strike`` — ``quads`` [[x0,y0,x1,y1]…] or eight numbers each
* ``ink`` — ``paths`` [[x,y,x,y…]…], ``width``
* ``line | arrow`` — ``from``, ``to``, ``width``
* ``rect | ellipse`` — ``box``, ``width``, ``fill``
* ``text`` — ``box``, ``lines``, ``size``, ``font``, ``bold``, ``italic``, ``align``, ``fill``
* ``tick | cross | dot`` — ``box``
* ``picture | signature`` — ``box``, ``file``
* ``note`` — ``at``, ``text``, ``author``, ``when``, ``replies`` [{author, text, when}…]

and ``color``, ``opacity``, ``turn`` (0, 90, 180, 270: how the page was turned
when it was put there).
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from typing import Any

from pypdf.generic import (
    ArrayObject,
    BooleanObject,
    ContentStream,
    DictionaryObject,
    FloatObject,
    NameObject,
    NumberObject,
    StreamObject,
    TextStringObject,
)

from .edit import hex_of, picture_object, rgb_of
from .fonts import Embedder, _obj, face_for
from .geometry import box as box_of
from .geometry import num, nums

KEEP = "/PromptlyMark"
_KINDS = {
    "highlight": "/Highlight", "underline": "/Underline", "strike": "/StrikeOut", "ink": "/Ink", "line": "/Line",
    "arrow": "/Line", "rect": "/Square", "ellipse": "/Circle", "text": "/FreeText", "note": "/Text",
    "tick": "/Stamp", "cross": "/Stamp", "dot": "/Stamp", "picture": "/Stamp", "signature": "/Stamp",
}
LINE_HEIGHT = 1.2


def _date(when: str | None = None) -> TextStringObject:
    try:
        d = datetime.fromisoformat((when or "").replace("Z", "+00:00"))
    except ValueError:
        d = datetime.now(timezone.utc)
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return TextStringObject(d.astimezone(timezone.utc).strftime("D:%Y%m%d%H%M%S+00'00'"))


def _iso(s: Any) -> str | None:
    m = re.match(r"D?:?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?([+\-Z])?(\d\d)?'?(\d\d)?", str(s or ""))
    if not m:
        return None
    y, mo, d, h, mi, s_ = (int(x) if x else e for x, e in zip(m.groups()[:6], (0, 1, 1, 0, 0, 0)))
    sign, oh, om = m.group(7), m.group(8) or "00", m.group(9) or "00"
    zone = "+00:00" if sign in (None, "Z") else f"{sign}{oh}:{om}"
    try:
        return datetime.fromisoformat(f"{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s_:02}{zone}").isoformat()
    except ValueError:
        return None


def _rect(b: tuple) -> ArrayObject:
    return ArrayObject([FloatObject(round(v, 3)) for v in b])


def _quads(m: dict) -> list[list[float]]:
    """Each as eight numbers: upper left, upper right, lower left, lower right."""
    out = []
    for q in m.get("quads") or []:
        q = [float(v) for v in q]
        if len(q) == 4:
            x0, y0, x1, y1 = q
            q = [x0, y1, x1, y1, x0, y0, x1, y0]
        if len(q) == 8:
            out.append(q)
    return out


def frame(box: list[float], turn: int) -> tuple[tuple, float, float]:
    """(matrix from the mark's own upright corner to the page, its width, its height)."""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    turn = int(turn or 0) % 360
    if turn == 90:
        return (0, 1, -1, 0, x1, y0), h, w
    if turn == 180:
        return (-1, 0, 0, -1, x1, y1), w, h
    if turn == 270:
        return (0, -1, 1, 0, x0, y1), h, w
    return (1, 0, 0, 1, x0, y0), w, h


class MarkWriter:
    def __init__(self, writer: Any, fonts: Embedder, files: dict[str, bytes], author: str) -> None:
        self.w, self.fonts, self.files, self.author = writer, fonts, files, author
        self._pictures: dict[str, Any] = {}

    def picture(self, key: str) -> Any | None:
        if key not in self._pictures:
            data = self.files.get(key)
            if data is None:
                return None
            self._pictures[key] = picture_object(self.w, data)
        return self._pictures[key]

    def add(self, page: Any, m: dict) -> None:
        kind = m.get("type")
        if kind not in _KINDS:
            return
        color = rgb_of(m.get("color")) or ((1.0, 0.85, 0.2) if kind in ("highlight", "note") else (0.0, 0.0, 0.0))
        fill = rgb_of(m.get("fill"))
        opacity = min(1.0, max(0.05, float(m.get("opacity") or 1)))
        width = min(60.0, max(0.0, float(m.get("width") if m.get("width") is not None else 1.5)))
        turn = int(m.get("turn") or 0)
        res = DictionaryObject()
        a = DictionaryObject({
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject(_KINDS[kind]),
            NameObject("/F"): NumberObject(4),
            NameObject("/C"): ArrayObject([FloatObject(round(c, 4)) for c in color]),
            NameObject("/T"): TextStringObject(str(m.get("author") or self.author)[:200]),
            NameObject("/M"): _date(m.get("when")),
        })
        if m.get("id"):
            a[NameObject("/NM")] = TextStringObject(str(m["id"])[:80])
        paint = nums(*color)
        if kind in ("highlight", "underline", "strike"):
            quads = _quads(m)
            if not quads:
                return
            rect = box_of([(q[i], q[i + 1]) for q in quads for i in range(0, 8, 2)])
            draw, pad = _text_marks(kind, quads, paint)
            a[NameObject("/QuadPoints")] = ArrayObject([FloatObject(round(v, 3)) for q in quads for v in q])
        elif kind == "ink":
            paths = [[float(v) for v in p] for p in m.get("paths") or [] if len(p) >= 2]
            if not paths:
                return
            rect, pad = box_of([(p[i], p[i + 1]) for p in paths for i in range(0, len(p) - 1, 2)]), width
            draw = f"{paint} RG {num(width)} w 1 J 1 j\n" + "\n".join(_curve(p) for p in paths)
            a[NameObject("/InkList")] = ArrayObject([ArrayObject([FloatObject(round(v, 3)) for v in p]) for p in paths])
        elif kind in ("line", "arrow"):
            (x0, y0), (x1, y1) = (tuple(float(v) for v in m[k]) for k in ("from", "to"))
            rect, pad = box_of([(x0, y0), (x1, y1)]), width * 4 + 4
            draw = f"{paint} RG {num(width)} w 1 J 1 j\n"
            if kind == "arrow":
                draw += _arrow(x0, y0, x1, y1, width)
                a[NameObject("/LE")] = ArrayObject([NameObject("/None"), NameObject("/OpenArrow")])
            else:
                draw += f"{nums(x0, y0)} m {nums(x1, y1)} l S"
            a[NameObject("/L")] = ArrayObject([FloatObject(round(v, 3)) for v in (x0, y0, x1, y1)])
        elif kind == "note":
            x, y = (float(v) for v in m["at"])
            rect, pad = (x, y - 20, x + 20, y), 0
            draw = _bubble(x, y, color)
            a[NameObject("/Name")] = NameObject("/Comment")
            a[NameObject("/F")] = NumberObject(4 | 8 | 16)
            a[NameObject("/Contents")] = TextStringObject(str(m.get("text") or "")[:20_000])
        else:
            b = [float(v) for v in m["box"]]
            rect = (min(b[0], b[2]), min(b[1], b[3]), max(b[0], b[2]), max(b[1], b[3]))
            pad = 0
            at, w, h = frame(list(rect), turn)
            if kind in ("rect", "ellipse"):
                draw = _shape(kind, rect, width, paint, fill)
                pad = 0
            elif kind == "text":
                draw = f"q {nums(*at)} cm\n" + self._words(m, w, h, color, fill, res) + "\nQ"
                a[NameObject("/Contents")] = TextStringObject("\n".join(_lines(m)))
                a[NameObject("/DA")] = TextStringObject(f"/Helv {num(float(m.get('size') or 12))} Tf {paint} rg")
                a[NameObject("/Q")] = NumberObject({"center": 1, "right": 2}.get(str(m.get("align")), 0))
            elif kind in ("picture", "signature"):
                ref = self.picture(str(m.get("file") or ""))
                if ref is None:
                    return
                res[NameObject("/XObject")] = DictionaryObject({NameObject("/P"): ref})
                draw = f"q {nums(*at)} cm {nums(w, 0, 0, h, 0, 0)} cm /P Do Q"
            else:
                draw = f"q {nums(*at)} cm\n{_symbol(kind, w, h, paint)}\nQ"
        if width and kind in ("rect", "ellipse", "ink", "line", "arrow"):
            a[NameObject("/BS")] = DictionaryObject({NameObject("/W"): FloatObject(width)})
        if fill and kind in ("rect", "ellipse"):
            a[NameObject("/IC")] = ArrayObject([FloatObject(round(c, 4)) for c in fill])
        x0, y0, x1, y1 = rect
        rect = (x0 - pad, y0 - pad, x1 + pad, y1 + pad)
        if opacity < 1 or kind == "highlight":
            gs = DictionaryObject({NameObject("/ca"): FloatObject(opacity), NameObject("/CA"): FloatObject(opacity)})
            if kind == "highlight":
                gs[NameObject("/BM")] = NameObject("/Multiply")
            res[NameObject("/ExtGState")] = DictionaryObject({NameObject("/G"): gs})
            draw = "/G gs\n" + draw
            a[NameObject("/CA")] = FloatObject(opacity)
        ap = StreamObject()
        ap.update({
            NameObject("/Type"): NameObject("/XObject"),
            NameObject("/Subtype"): NameObject("/Form"),
            NameObject("/BBox"): _rect(rect),
            NameObject("/Resources"): res,
        })
        if kind == "highlight":
            ap[NameObject("/Group")] = DictionaryObject({NameObject("/S"): NameObject("/Transparency")})
        ap._data = draw.encode("latin-1", "replace")
        a[NameObject("/Rect")] = _rect(rect)
        a[NameObject("/AP")] = DictionaryObject({NameObject("/N"): self.w._add_object(ap.flate_encode())})
        keep = {k: v for k, v in m.items() if k not in ("from_annot", "file", "text", "replies") or (k == "text" and kind != "note")}
        a[NameObject(KEEP)] = TextStringObject(json.dumps(keep, separators=(",", ":"))[:400_000])
        ref = self._put(page, a)
        if kind == "note":
            for r in (m.get("replies") or [])[:200]:
                self._put(page, DictionaryObject({
                    NameObject("/Type"): NameObject("/Annot"),
                    NameObject("/Subtype"): NameObject("/Text"),
                    NameObject("/F"): NumberObject(4 | 8 | 16 | 2),
                    NameObject("/Rect"): _rect(rect),
                    NameObject("/Contents"): TextStringObject(str(r.get("text") or "")[:20_000]),
                    NameObject("/T"): TextStringObject(str(r.get("author") or self.author)[:200]),
                    NameObject("/M"): _date(r.get("when")),
                    NameObject("/IRT"): ref,
                    NameObject("/RT"): NameObject("/R"),
                }))

    def _put(self, page: Any, a: DictionaryObject) -> Any:
        if getattr(page, "indirect_reference", None) is not None:
            a[NameObject("/P")] = page.indirect_reference
        ref = self.w._add_object(a)
        had = _obj(page.get("/Annots"))
        page[NameObject("/Annots")] = ArrayObject([*(had or []), ref])
        return ref

    def _words(self, m: dict, w: float, h: float, color: tuple, fill: tuple | None, res: DictionaryObject) -> str:
        size = min(400.0, max(2.0, float(m.get("size") or 12)))
        family = m.get("font") if m.get("font") in ("sans", "serif", "mono") else "sans"
        bold, italic, align = bool(m.get("bold")), bool(m.get("italic")), m.get("align")
        names = DictionaryObject()
        res[NameObject("/Font")] = names
        out = [f"{nums(*fill)} rg 0 0 {nums(w, h)} re f"] if fill else []
        out.append(f"{nums(*color)} rg")
        first = face_for("x", family, bold, italic)
        # As a browser sets it: the line's room is shared above and below the letters.
        lead = size * LINE_HEIGHT
        y = h - (lead - (first.ascent - first.descent) * size) / 2 - first.ascent * size
        used: dict[str, str] = {}
        for line in _lines(m):
            runs: list[tuple[Any, str]] = []
            for ch in line:
                f = face_for(ch, family, bold, italic)
                if runs and (runs[-1][0] is f or ch == " "):
                    runs[-1] = (runs[-1][0], runs[-1][1] + ch)
                else:
                    runs.append((f, ch))
            wide = sum(f.width(c) for f, t in runs for c in t) * size
            x = (w - wide) / 2 if align == "center" else w - wide if align == "right" else 0.0
            for f, t in runs:
                if f.path not in used:
                    used[f.path] = f"/F{len(used)}"
                    names[NameObject(used[f.path])] = self.fonts.ref(f)
                out.append(f"BT {used[f.path]} {num(size)} Tf {nums(x, y)} Td {self.fonts.encode(f, t)} Tj ET")
                x += sum(f.width(c) for c in t) * size
            y -= lead
        return "\n".join(out)


def _lines(m: dict) -> list[str]:
    lines = m.get("lines")
    if not isinstance(lines, list):
        lines = str(m.get("text") or "").split("\n")
    return [str(x)[:4000].replace("\n", " ") for x in lines[:2000]]


def _text_marks(kind: str, quads: list, paint: str) -> tuple[str, float]:
    out = []
    for ulx, uly, urx, ury, llx, lly, lrx, lry in quads:
        high = math.hypot(ulx - llx, uly - lly)
        if kind == "highlight":
            out.append(f"{paint} rg {nums(ulx, uly)} m {nums(urx, ury)} l {nums(lrx, lry)} l {nums(llx, lly)} l h f")
            continue
        k = 0.08 if kind == "underline" else 0.42
        x0, y0, x1, y1 = llx + (ulx - llx) * k, lly + (uly - lly) * k, lrx + (urx - lrx) * k, lry + (ury - lry) * k
        out.append(f"{paint} RG {num(max(0.6, high * 0.06))} w {nums(x0, y0)} m {nums(x1, y1)} l S")
    return "\n".join(out), 0


def _curve(p: list[float]) -> str:
    """A smooth line through the middles between the points."""
    pts = list(zip(p[::2], p[1::2]))
    if len(pts) == 1:
        return f"{nums(*pts[0])} m {nums(*pts[0])} l S"
    out = [f"{nums(*pts[0])} m"]
    cur = pts[0]
    for i in range(1, len(pts) - 1):
        c, n = pts[i], pts[i + 1]
        e = ((c[0] + n[0]) / 2, (c[1] + n[1]) / 2)
        out.append(nums(cur[0] + (c[0] - cur[0]) * 2 / 3, cur[1] + (c[1] - cur[1]) * 2 / 3, e[0] + (c[0] - e[0]) * 2 / 3, e[1] + (c[1] - e[1]) * 2 / 3, *e) + " c")
        cur = e
    out.append(f"{nums(*pts[-1])} l S")
    return "\n".join(out)


def _arrow(x0: float, y0: float, x1: float, y1: float, width: float) -> str:
    a = math.atan2(y1 - y0, x1 - x0)
    n = min(width * 3.2 + 4, max(math.hypot(x1 - x0, y1 - y0) * 0.6, 1))
    p, q = ((x1 - n * math.cos(a + s), y1 - n * math.sin(a + s)) for s in (0.5, -0.5))
    return f"{nums(x0, y0)} m {nums(x1, y1)} l S {nums(*p)} m {nums(x1, y1)} l {nums(*q)} l S"


def _shape(kind: str, r: tuple, width: float, paint: str, fill: tuple | None) -> str:
    x0, y0, x1, y1 = r
    i = width / 2
    x0, y0, x1, y1 = x0 + i, y0 + i, x1 - i, y1 - i
    do = "B" if fill and width else "f" if fill else "S"
    head = f"{paint} RG {num(width)} w" + (f" {nums(*fill)} rg" if fill else "")
    if kind == "rect":
        return f"{head} {nums(x0, y0, x1 - x0, y1 - y0)} re {do}"
    cx, cy, rx, ry, k = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0.5523
    return (
        f"{head} {nums(cx + rx, cy)} m "
        f"{nums(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry)} c "
        f"{nums(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy)} c "
        f"{nums(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry)} c "
        f"{nums(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy)} c h {do}"
    )


def _symbol(kind: str, w: float, h: float, paint: str) -> str:
    s = min(w, h)
    x, y = (w - s) / 2, (h - s) / 2
    if kind == "dot":
        return _shape("ellipse", (x + s * 0.2, y + s * 0.2, x + s * 0.8, y + s * 0.8), 0, paint, None).replace(" S", " f").replace("RG", "rg")
    head = f"{paint} RG {num(s * 0.13)} w 1 J 1 j "
    if kind == "tick":
        return head + f"{nums(x + s * 0.16, y + s * 0.5)} m {nums(x + s * 0.4, y + s * 0.24)} l {nums(x + s * 0.84, y + s * 0.78)} l S"
    return head + f"{nums(x + s * 0.2, y + s * 0.2)} m {nums(x + s * 0.8, y + s * 0.8)} l S {nums(x + s * 0.2, y + s * 0.8)} m {nums(x + s * 0.8, y + s * 0.2)} l S"


def _bubble(x: float, y: float, color: tuple) -> str:
    """A small speech bubble, 20 by 20, hanging from (x, y)."""
    dark = tuple(c * 0.55 for c in color)
    x0, y0, x1, y1, r = x + 1, y - 15, x + 19, y - 1, 3.5
    k = r * 0.45
    return (
        f"{nums(*color)} rg {nums(*dark)} RG 1 w 1 j\n"
        f"{nums(x0 + r, y0)} m {nums(x0 + 4, y0 - 4)} l {nums(x0 + 9, y0)} l {nums(x1 - r, y0)} l "
        f"{nums(x1 - k, y0, x1, y0 + k, x1, y0 + r)} c {nums(x1, y1 - r)} l {nums(x1, y1 - k, x1 - k, y1, x1 - r, y1)} c "
        f"{nums(x0 + r, y1)} l {nums(x0 + k, y1, x0, y1 - k, x0, y1 - r)} c {nums(x0, y0 + r)} l {nums(x0, y0 + k, x0 + k, y0, x0 + r, y0)} c h B\n"
        f"{nums(x0 + 4, y1 - 4.5)} m {nums(x1 - 4, y1 - 4.5)} l {nums(x0 + 4, y1 - 8.5)} m {nums(x1 - 7, y1 - 8.5)} l S"
    )


# ---------------------------------------------------------------- reading


def _numbers(v: Any) -> list[float]:
    return [float(_obj(x)) for x in _obj(v) or []]


def _hex(v: Any) -> str | None:
    c = _numbers(v)
    if len(c) == 1:
        c = c * 3
    if len(c) == 4:
        c = [(1 - x) * (1 - c[3]) for x in c[:3]]
    return hex_of(tuple(c)) if len(c) == 3 else None  # type: ignore[arg-type]


def read_marks(page: Any) -> list[dict]:
    """The page's marks, each with ``annot``: its place in the page's list. Those that can be
    changed have a ``type`` of ours; others only ``other`` with a box."""
    annots = _obj(page.get("/Annots")) or []
    replies: dict[int, list[dict]] = {}
    out: list[dict] = []
    refs = [getattr(r, "idnum", None) for r in annots]
    for i, r in enumerate(annots):
        a = _obj(r)
        if not isinstance(a, DictionaryObject):
            continue
        irt = a.raw_get("/IRT") if "/IRT" in a else None
        if irt is not None and a.get("/Subtype") == "/Text":
            to = getattr(irt, "idnum", None)
            if to in refs:
                replies.setdefault(refs.index(to), []).append({
                    "annot": i, "author": str(a.get("/T", "") or ""), "text": str(_obj(a.get("/Contents")) or ""), "when": _iso(_obj(a.get("/M")))})
            continue
        try:
            m = _read(a)
        except (TypeError, ValueError, KeyError, IndexError):
            m = None
        if m:
            m["annot"] = i
            out.append(m)
    for m in out:
        if m["type"] == "note":
            m["replies"] = _thread(m["annot"], replies)
    return out


def _picture_of(a: DictionaryObject) -> str | None:
    """A picture or signature put on earlier, to draw it again when it is moved."""
    import base64
    import io

    from .redact import image_of

    n = _obj((_obj(a.get("/AP")) or {}).get("/N"))
    x = _obj((_obj((_obj(n.get("/Resources")) or {}).get("/XObject")) or {}).get("/P")) if n else None
    im = image_of(x) if x is not None else None
    if im is None:
        return None
    im = im.convert("RGB")
    mask = image_of(_obj(x["/SMask"])) if "/SMask" in x else None
    if mask is not None:
        im.putalpha(mask.convert("L").resize(im.size))
    im.thumbnail((2000, 2000))
    buf = io.BytesIO()
    im.save(buf, "PNG" if mask is not None else "JPEG")
    return f"data:image/{'png' if mask is not None else 'jpeg'};base64," + base64.b64encode(buf.getvalue()).decode()


def _thread(i: int, replies: dict[int, list[dict]]) -> list[dict]:
    out = []
    for r in replies.get(i, []):
        out += [r, *_thread(r["annot"], replies)]
    return sorted(out, key=lambda r: r["when"] or "")


def _read(a: DictionaryObject) -> dict | None:
    sub = str(a.get("/Subtype", ""))
    if sub in ("/Link", "/Widget", "/Popup", "/PrinterMark", "/TrapNet", "/Watermark") or int(_obj(a.get("/F", 0)) or 0) & 2:
        return None
    rect = _numbers(a.get("/Rect"))
    x0, x1 = sorted((rect[0], rect[2]))
    y0, y1 = sorted((rect[1], rect[3]))
    who = {"author": str(_obj(a.get("/T")) or ""), "when": _iso(_obj(a.get("/M")))}
    text = str(_obj(a.get("/Contents")) or "")
    own = _obj(a.get(KEEP))
    if own:
        try:
            m = json.loads(str(own))
        except ValueError:
            m = None
        if isinstance(m, dict) and m.get("type") in _KINDS:
            m.update(who)
            if m["type"] == "note":
                m["text"] = text
            elif m["type"] in ("picture", "signature"):
                m["picture"] = _picture_of(a)
            # Another program may have moved it since.
            return m if m["type"] != "note" else {**m, "at": [x0, y1]}
    m: dict[str, Any] = {**who, "color": _hex(a.get("/C")), "opacity": float(_obj(a.get("/CA", 1)) or 1)}
    bs = _obj(a.get("/BS")) or {}
    m["width"] = float(_obj(bs.get("/W", 1)) if bs else 1)
    q = _numbers(a.get("/QuadPoints"))
    kinds = {"/Highlight": "highlight", "/Underline": "underline", "/Squiggly": "underline", "/StrikeOut": "strike"}
    if sub in kinds and len(q) >= 8:
        m.update(type=kinds[sub], quads=[q[i : i + 8] for i in range(0, len(q) - 7, 8)], text=text)
    elif sub == "/Ink":
        m.update(type="ink", paths=[_numbers(p) for p in _obj(a["/InkList"])])
    elif sub == "/Line":
        p = _numbers(a["/L"])
        ends = [str(_obj(e)) for e in _obj(a.get("/LE")) or []]
        m.update(type="arrow" if any("Arrow" in e for e in ends[1:]) else "line", **{"from": p[:2], "to": p[2:4]})
        if ends and "Arrow" in ends[0] and "Arrow" not in ends[-1]:
            m.update(type="arrow", **{"from": p[2:4], "to": p[:2]})
    elif sub in ("/Square", "/Circle"):
        m.update(type="rect" if sub == "/Square" else "ellipse", box=[x0, y0, x1, y1], fill=_hex(a.get("/IC")))
    elif sub == "/FreeText" and "/CL" not in a:
        da = str(_obj(a.get("/DA")) or "")
        s = re.search(r"([\d.]+)\s+Tf", da)
        c = re.search(r"([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg", da)
        g = re.search(r"([\d.]+)\s+g\b", da)
        m.update(
            type="text", box=[x0, y0, x1, y1], text=text, size=float(s.group(1)) if s and float(s.group(1)) else 12, font="sans",
            color=hex_of(tuple(float(v) for v in c.groups())) if c else hex_of((float(g.group(1)),) * 3) if g else "#000000",  # type: ignore[arg-type]
            align={1: "center", 2: "right"}.get(int(_obj(a.get("/Q", 0)) or 0), "left"),
        )
    elif sub == "/Text":
        m.update(type="note", at=[x0, y1], text=text)
    else:
        return {"type": "other", "box": [x0, y0, x1, y1], "text": text, **who}
    return m


def drop_marks(page: Any, which: set[int]) -> None:
    """Takes marks away, and the answers to them."""
    annots = _obj(page.get("/Annots"))
    if not annots or not which:
        return
    gone = {i for i in which if 0 <= i < len(annots)}
    ids = {getattr(annots[i] if False else list.__getitem__(annots, i), "idnum", None) for i in gone} - {None}
    more = True
    while more:
        more = False
        for i, r in enumerate(list.__iter__(annots)):
            a = _obj(r)
            if i in gone or not isinstance(a, DictionaryObject):
                continue
            for k in ("/IRT", "/Parent"):
                if a.get("/Subtype") != "/Widget" and k in a and getattr(a.raw_get(k), "idnum", -1) in ids:
                    gone.add(i)
                    ids.add(getattr(r, "idnum", None))
                    more = True
    page[NameObject("/Annots")] = ArrayObject([r for i, r in enumerate(list.__iter__(annots)) if i not in gone])


def flatten(page: Any, writer: Any) -> None:
    """Draws the marks and filled-in fields into the page itself."""
    from .content import _data

    annots = _obj(page.get("/Annots"))
    if not annots:
        return
    keep, out = ArrayObject(), []
    res = DictionaryObject(_obj(page.get("/Resources")) or {})
    xo = DictionaryObject(_obj(res.get("/XObject")) or {})
    for r in list.__iter__(annots):
        a = _obj(r)
        if not isinstance(a, DictionaryObject) or a.get("/Subtype") in ("/Link", "/Popup"):
            keep.append(r)
            continue
        flags = int(_obj(a.get("/F", 0)) or 0)
        n = _obj((_obj(a.get("/AP")) or {}).get("/N"))
        if isinstance(n, DictionaryObject) and not isinstance(n, StreamObject):
            n = _obj(n.get(_obj(a.get("/AS")) or "/Off"))
        if flags & 2 or a.get("/Subtype") == "/Text" or not isinstance(n, StreamObject):
            continue
        rect, bbox = _numbers(a.get("/Rect")), _numbers(n.get("/BBox"))
        m = tuple(_numbers(n.get("/Matrix")) or (1, 0, 0, 1, 0, 0))
        from .geometry import apply

        bx = box_of([apply(m, x, y) for x in bbox[::2] for y in bbox[1::2]])  # type: ignore[arg-type]
        x0, x1 = sorted(rect[::2])
        y0, y1 = sorted(rect[1::2])
        sx = (x1 - x0) / (bx[2] - bx[0]) if bx[2] > bx[0] else 1
        sy = (y1 - y0) / (bx[3] - bx[1]) if bx[3] > bx[1] else 1
        name = f"/PfA{len(out) + 1}"
        while name in xo:
            name += "a"
        xo[NameObject(name)] = getattr(n, "indirect_reference", None) or writer._add_object(n)
        out.append(f"q {nums(sx, 0, 0, sy, x0 - bx[0] * sx, y0 - bx[1] * sy)} cm {name} Do Q")
    page[NameObject("/Annots")] = keep
    if out:
        res[NameObject("/XObject")] = xo
        page[NameObject("/Resources")] = res
        old = page.get_contents()
        s = StreamObject()
        s._data = b"q\n" + (_data(old.operations, writer) if old is not None else b"") + b"\nQ\n" + "\n".join(out).encode()
        page[NameObject("/Contents")] = writer._add_object(s.flate_encode())


__all__ = ["BooleanObject", "ContentStream", "MarkWriter", "drop_marks", "flatten", "frame", "read_marks"]
