"""The last touches: a smaller file, words under a scan, fields to fill in."""
from __future__ import annotations

import io
from typing import Any

from pypdf.generic import (
    ArrayObject,
    BooleanObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NumberObject,
    StreamObject,
    TextStringObject,
)

from .content import read_page
from .edit import _head
from .fonts import Embedder, _obj, face_for, own_font
from .geometry import num, nums
from .redact import image_of

# How sharp pictures stay, in dots per inch, and their JPEG quality.
LEVELS = {"light": (180, 82), "strong": (110, 62)}


def shrink(writer: Any, level: str) -> None:
    """Pictures no sharper than they need to be; the rest packed tightly."""
    dpi, quality = LEVELS.get(level, LEVELS["light"])
    shown: dict[int, tuple[Any, float]] = {}
    for p in writer.pages:
        try:
            page = read_page(p, writer)
        except Exception:  # noqa: BLE001 — a page that can't be read stays as it is
            continue
        for pic in page.pictures:
            ref = getattr(pic.obj, "indirect_reference", None)
            if pic.name is None or ref is None:
                continue
            a, b, c, d = pic.m[:4]
            wide = max((a * a + b * b) ** 0.5, 1) / 72
            high = max((c * c + d * d) ** 0.5, 1) / 72
            have = min(int(_obj(pic.obj["/Width"])) / wide, int(_obj(pic.obj["/Height"])) / high)
            was = shown.get(ref.idnum)
            shown[ref.idnum] = (pic.obj, min(have, was[1]) if was else have)
    from PIL import Image

    for x, have in shown.values():
        if _obj(x.get("/ImageMask")) or "/Mask" in x or int(_obj(x.get("/BitsPerComponent", 8)) or 8) == 1 or "/Decode" in x:
            continue
        w, h = int(_obj(x["/Width"])), int(_obj(x["/Height"]))
        if w * h < 10_000:
            continue
        im = image_of(x)
        if im is None or im.mode not in ("RGB", "L"):
            continue
        if have > dpi * 1.15:
            k = dpi / have
            im = im.resize((max(1, round(w * k)), max(1, round(h * k))), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality, optimize=True)
        if buf.tell() >= len(x._data) * 0.92:
            continue
        for k in ("/DecodeParms", "/Filter", "/ColorSpace", "/Intent"):
            if k in x:
                del x[NameObject(k)]
        x.update(_head(im.size, "/DeviceGray" if im.mode == "L" else "/DeviceRGB"))
        x[NameObject("/Filter")] = NameObject("/DCTDecode")
        x._data = buf.getvalue()
        if hasattr(x, "decoded_self"):
            x.decoded_self = None
    for o in writer._objects:
        if isinstance(o, StreamObject) and "/Filter" not in o and len(o._data) > 200:
            packed = o.flate_encode()
            o._data = packed._data
            o[NameObject("/Filter")] = NameObject("/FlateDecode")
    for k in ("/PieceInfo",):
        if k in writer.root_object:
            del writer.root_object[NameObject(k)]


# ---------------------------------------------------------------- words under a scan


def needs_reading(page: Any, pdf: Any) -> bool:
    """A page that is pictures and has no words."""
    try:
        p = read_page(page, pdf)
    except Exception:  # noqa: BLE001
        return False
    return bool(p.pictures) and sum(1 for g in p.glyphs if g.text.strip()) < 8


def words_under(page: Any, writer: Any, lines: list[dict], fonts: Embedder) -> None:
    """Puts read lines (``box`` = x, y, width, height from the top left, 0–1, as the page is
    seen) under the page, unseen, so they can be searched, marked and copied."""
    x0, y0, x1, y1 = (float(v) for v in page.cropbox)
    w, h = x1 - x0, y1 - y0
    turn = int(_obj(page.get("/Rotate", 0)) or 0) % 360
    page_ = read_page(page, writer)
    names: dict[str, str] = {}
    out = []
    for ln in lines[:3000]:
        text = " ".join(str(ln.get("text") or "").split())[:2000]
        b = ln.get("box") or []
        if not text or len(b) != 4:
            continue
        u, v, bw, bh = (float(x) for x in b)
        # From what is seen to the page's own corner and directions.
        lo = {0: (u, 1 - v - bh), 90: (v + bh, u), 180: (1 - u, v + bh), 270: (1 - v - bh, 1 - u)}[turn]
        dirs = {0: (1, 0, 0, 1), 90: (0, 1, -1, 0), 180: (-1, 0, 0, -1), 270: (0, -1, 1, 0)}[turn]
        seen_w, seen_h = (w, h) if turn % 180 == 0 else (h, w)
        along, high = bw * seen_w, bh * seen_h
        if along < 1 or high < 1:
            continue
        size = high * 0.8
        face = own_font("sans")
        if not all(face.has(c) or c == " " for c in text):
            face = next((f for f in (face_for(c, "sans", False, False) for c in text if not face.has(c)) if f), face)
        natural = sum(face.width(c) for c in text) * size
        if face.path not in names:
            names[face.path] = page_.own_name(0, "/Font", "PfF", fonts.ref(face))
        ox, oy = x0 + lo[0] * w, y0 + lo[1] * h
        ox, oy = ox + dirs[2] * high * 0.22, oy + dirs[3] * high * 0.22
        stretch = along / natural * 100 if natural else 100
        out.append(f"BT 3 Tr {names[face.path]} {num(size)} Tf {num(stretch)} Tz {nums(*dirs, ox, oy)} Tm {fonts.encode(face, text)} Tj ET")
    if out:
        page_.write(("q\n" + "\n".join(out) + "\nQ").encode())


# ---------------------------------------------------------------- fields


def add_fields(page: Any, writer: Any, fields: list[dict]) -> None:
    """Places to fill in: ``{kind: text|check|choice, box, name, lines, options, value}``."""
    if not fields:
        return
    root = writer.root_object
    form = _obj(root.get("/AcroForm"))
    if not isinstance(form, DictionaryObject):
        form = DictionaryObject({NameObject("/Fields"): ArrayObject()})
        root[NameObject("/AcroForm")] = writer._add_object(form)
    dr = _obj(form.get("/DR")) or DictionaryObject()
    fonts = _obj(dr.get("/Font")) or DictionaryObject()
    for name, base in (("/Helv", "/Helvetica"), ("/ZaDb", "/ZapfDingbats")):
        if name not in fonts:
            d = DictionaryObject({NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"), NameObject("/BaseFont"): NameObject(base)})
            if name == "/Helv":
                d[NameObject("/Encoding")] = NameObject("/WinAnsiEncoding")
            fonts[NameObject(name)] = writer._add_object(d)
    dr[NameObject("/Font")] = fonts
    form[NameObject("/DR")] = dr
    form[NameObject("/DA")] = TextStringObject("/Helv 0 Tf 0 g")
    form[NameObject("/NeedAppearances")] = BooleanObject(True)
    had = _obj(form.get("/Fields"))
    if had is None:
        had = ArrayObject()
    names = {str(_obj(_obj(f).get("/T")) or "") for f in had if isinstance(_obj(f), DictionaryObject)}
    for f in fields[:500]:
        kind = f.get("kind")
        if kind not in ("text", "check", "choice"):
            continue
        b = [float(v) for v in f["box"]]
        rect = (min(b[0], b[2]), min(b[1], b[3]), max(b[0], b[2]), max(b[1], b[3]))
        w, h = rect[2] - rect[0], rect[3] - rect[1]
        stem = (str(f.get("name") or "").strip() or {"text": "Text", "check": "Tick box", "choice": "List"}[kind])[:100].replace(".", " ")
        name, n = stem, 2
        while name in names:
            name, n = f"{stem} {n}", n + 1
        names.add(name)
        size = min(12.0, max(6.0, h * 0.62)) if not f.get("lines") else 11.0
        a = DictionaryObject({
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Widget"),
            NameObject("/F"): NumberObject(4),
            NameObject("/Rect"): ArrayObject([FloatObject(round(v, 3)) for v in rect]),
            NameObject("/T"): TextStringObject(name),
            NameObject("/TU"): TextStringObject(stem),
            NameObject("/MK"): DictionaryObject({NameObject("/BC"): ArrayObject([FloatObject(0.6)] * 3), NameObject("/BG"): ArrayObject([FloatObject(v) for v in (0.96, 0.97, 1)])}),
            NameObject("/BS"): DictionaryObject({NameObject("/W"): NumberObject(1), NameObject("/S"): NameObject("/S")}),
            NameObject("/DA"): TextStringObject(f"/Helv {num(size)} Tf 0 g"),
        })
        turn = int(f.get("turn") or 0) % 360
        if turn:
            a["/MK"][NameObject("/R")] = NumberObject(turn)
        if getattr(page, "indirect_reference", None) is not None:
            a[NameObject("/P")] = page.indirect_reference
        look = f"0.96 0.97 1 rg 0.6 G 1 w 0.5 0.5 {nums(w - 1, h - 1)} re B"
        if kind == "check":
            a[NameObject("/FT")] = NameObject("/Btn")
            a[NameObject("/V")] = a[NameObject("/AS")] = NameObject("/Off")
            a["/MK"][NameObject("/CA")] = TextStringObject("4")
            s = min(w, h)
            tick = f"{look}\n0 0 0 RG {num(s * 0.11)} w 1 J 1 j {nums(w / 2 - s * 0.27, h / 2)} m {nums(w / 2 - s * 0.07, h / 2 - s * 0.2)} l {nums(w / 2 + s * 0.27, h / 2 + s * 0.2)} l S"
            a[NameObject("/AP")] = DictionaryObject({NameObject("/N"): DictionaryObject({NameObject("/Off"): _look(writer, look, w, h), NameObject("/Yes"): _look(writer, tick, w, h)})})
        else:
            a[NameObject("/FT")] = NameObject("/Tx" if kind == "text" else "/Ch")
            if kind == "text" and f.get("lines"):
                a[NameObject("/Ff")] = NumberObject(1 << 12)
            if kind == "choice":
                a[NameObject("/Ff")] = NumberObject(1 << 17)
                a[NameObject("/Opt")] = ArrayObject([TextStringObject(str(o)[:200]) for o in (f.get("options") or [])[:200]])
            a[NameObject("/V")] = TextStringObject("")
            a[NameObject("/AP")] = DictionaryObject({NameObject("/N"): _look(writer, look, w, h)})
        ref = writer._add_object(a)
        page[NameObject("/Annots")] = ArrayObject([*list.__iter__(_obj(page.get("/Annots")) or ArrayObject()), ref])
        had.append(ref)
    form[NameObject("/Fields")] = had


def _look(writer: Any, draw: str, w: float, h: float) -> Any:
    s = StreamObject()
    s.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Form"),
        NameObject("/BBox"): ArrayObject([FloatObject(0), FloatObject(0), FloatObject(round(w, 3)), FloatObject(round(h, 3))]),
        NameObject("/Resources"): DictionaryObject(),
    })
    s._data = draw.encode()
    return writer._add_object(s.flate_encode())
