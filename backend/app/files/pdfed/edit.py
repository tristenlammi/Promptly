"""Changing the words and pictures a page already has.

A change names a block by its number (:func:`blocks.read_blocks` gives the
same numbers for the same page) and says what it should be. The old letters
go; the new ones are drawn in their place. Words that did not change keep the
look they had, so one bold word in a paragraph stays bold.
"""
from __future__ import annotations

import difflib
import io
import math
import re
from dataclasses import dataclass
from typing import Any

from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject, StreamObject

from .blocks import Block, read_blocks, size_of
from .content import Glyph, Page
from .fonts import Embedder, face_for, nearest
from .geometry import Matrix, apply, box, inverse, mul, num, nums


@dataclass
class Look:
    """A letter to draw: like ``like``, unless something else is asked for."""

    like: Glyph
    size: float  # beside the letter it is like: 1 is the same
    bold: bool
    italic: bool
    family: str | None
    rgb: tuple[float, float, float] | None

    @property
    def own(self) -> bool:
        """Can the PDF's own font be meant?"""
        f = self.like.font
        return self.family is None and self.bold == f.bold and self.italic == f.italic

    @property
    def key(self) -> tuple:
        g = self.like
        return (id(g.font), g.look.rgb, g.look.gs, g.look.render, round(size_of(g) * self.size, 2), self.bold, self.italic, self.family, self.rgb)


def describe(page: Page, blocks: list[Block]) -> dict:
    """What can be clicked, for the editor."""
    out = []
    for b in blocks:
        g = b.glyphs[0]
        family, bold, italic = g.font.family, g.font.bold, g.font.italic
        x0, y0, x1, y1 = b.box()
        ll, lr, _, ul = b.corners()
        out.append({
            "n": b.n,
            "text": b.text,
            "lines": [ln.text for ln in b.lines],
            "box": [round(v, 2) for v in (x0, y0, x1, y1)],
            "turn": round(math.degrees(b.turn), 1),
            # Its upper left corner and measures, before it is turned.
            "corner": [round(v, 2) for v in ul],
            "w": round(math.dist(ll, lr), 2),
            "h": round(math.dist(ll, ul), 2),
            "size": round(b.size, 2),
            "leading": round(b.leading, 2),
            "align": b.align,
            "font": family,
            "bold": bold,
            "italic": italic,
            "color": hex_of(g.look.rgb),
            "locked": any(not x.font.known for x in b.glyphs),
        })
    pics = []
    for i, p in enumerate(page.pictures):
        x0, y0, x1, y1 = p.box()
        if x1 - x0 < 3 or y1 - y0 < 3:
            continue
        pics.append({"n": i, "box": [round(v, 2) for v in (x0, y0, x1, y1)]})
    return {"blocks": out, "pictures": pics}


def hex_of(rgb: tuple[float, float, float]) -> str:
    return "#" + "".join(f"{round(c * 255):02x}" for c in rgb)


def rgb_of(s: str | None) -> tuple[float, float, float] | None:
    if not s or len(s) != 7 or s[0] != "#":
        return None
    try:
        return tuple(int(s[i : i + 2], 16) / 255 for i in (1, 3, 5))  # type: ignore[return-value]
    except ValueError:
        return None


# ---------------------------------------------------------------- words


def _looks(b: Block, new: str, change: dict) -> list[tuple[str, Look]]:
    """Every letter of ``new`` with its look: that of the letter it was, or of its neighbour."""
    old: list[tuple[str, Glyph]] = []
    for i, ln in enumerate(b.lines):
        chars = [(ch, c.glyph) for c in ln.chars for ch in c.text]
        text = "".join(ch for ch, _ in chars)
        lead = len(text) - len(text.lstrip())
        chars = chars[lead : len(text.rstrip())]
        if i and old and chars:
            if old[-1][0] == "\u00ad":
                old.pop()
            elif b.text[len(old) : len(old) + 1] == " ":
                old.append((" ", old[-1][1]))
        last = old[-1][1] if old else None
        for ch, g in chars:
            last = g or last
            old.append((ch, last))  # type: ignore[arg-type]
    first = b.glyphs[0]
    from_old: list[Glyph] = []
    # Word by word: a word that changed looks as the one it takes the place of.
    a, b_ = _words("".join(c for c, _ in old)), _words(new)
    starts = [0]
    for t in a:
        starts.append(starts[-1] + len(t))
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b_, autojunk=False).get_opcodes():
        for k, j in enumerate(range(j1, j2)):
            if tag == "equal":
                from_old += [g for _, g in old[starts[i1 + k] : starts[i1 + k + 1]]]
                continue
            if i2 > i1:
                at = starts[min(i1 + k, i2 - 1)]
                if not b_[j].isspace():
                    # Not the look of a space between two words.
                    at = next((starts[x] for x in range(min(i1 + k, i2 - 1), i2) if not a[x].isspace()), at)
                near = old[at][1]
            else:
                near = old[starts[i1] - 1][1] if i1 else first
            from_old += [near] * len(b_[j])
    size = float(change.get("size") or 0) / b.size if change.get("size") else 1.0
    size = min(20.0, max(0.05, size))
    rgb = rgb_of(change.get("color"))
    family = change.get("font") if change.get("font") in ("sans", "serif", "mono") else None
    bold, italic = change.get("bold"), change.get("italic")
    made: dict[int, Look] = {}
    out = []
    for ch, g in zip(new, from_old):
        look = made.get(id(g))
        if look is None:
            look = made[id(g)] = Look(g, size, g.font.bold if bold is None else bool(bold), g.font.italic if italic is None else bool(italic), family, rgb)
        out.append((ch, look))
    return out


def _words(text: str) -> list[str]:
    return re.findall(r"\s|[^\W_]+|[\W_]", text)


def _joined(letters: list[tuple[str, Look]]) -> list[tuple[str, Look]]:
    """fi and its like as the one shape the PDF's font has for them."""
    text = "".join(ch for ch, _ in letters)
    out, i = [], 0
    while i < len(letters):
        look = letters[i][1]
        t = look.like.font.join(text, i) if look.own else text[i]
        if any(letters[k][1].key != look.key for k in range(i, i + len(t))):
            t = text[i]
        out.append((t, look))
        i += len(t)
    return out


@dataclass
class _Piece:
    ch: str
    look: Look
    w: float


class _Pen:
    """Measures and draws letters at the end of a page."""

    def __init__(self, page: Page, fonts: Embedder) -> None:
        self.page, self.fonts = page, fonts
        self.names: dict[int, str] = {}
        self.out: list[str] = []
        self.whole: dict[tuple, bool] = {}

    def settle(self, letters: list[tuple[str, Look]]) -> None:
        """A look keeps the PDF's own font only if that has all of its letters: half a word in
        another font is worse than all of it."""
        need: dict[tuple, set[str]] = {}
        looks: dict[tuple, Look] = {}
        for ch, look in letters:
            if ch != " " and ch != "\n":
                need.setdefault(look.key, set()).add(ch)
                looks[look.key] = look
        for k, chars in need.items():
            f = looks[k].like.font
            self.whole[k] = looks[k].own and f.kind != "/Type3" and all(f.code_for(c) is not None for c in chars)

    def width(self, ch: str, look: Look) -> float:
        g = look.like
        across = math.hypot(g.m[0], g.m[1]) * look.size
        spacing = 0.0
        if g.size:
            spacing = (g.advance - g.width * g.size) / g.size
            if g.text == " ":
                spacing = 0.0
        if ch == " ":
            code = g.font.code_for(" ")
            w = g.font.width(code) if code is not None and look.own else face_for(" ", *self._style(look)).width(" ")
            return (w + spacing) * across
        if self.whole.get(look.key):
            return (g.font.width(g.font.code_for(ch)) + spacing) * across  # type: ignore[arg-type]
        return (face_for(ch, *self._style(look)).width(ch) + spacing) * math.hypot(g.m[2], g.m[3]) * look.size

    @staticmethod
    def _style(look: Look) -> tuple[str, bool, bool]:
        f = look.like.font
        return look.family or nearest(f.base, f.family), look.bold, look.italic

    def line(self, pieces: list[_Piece], u: float, v: float, frame: Matrix, stretch: float = 0.0) -> None:
        """Draws one line, in runs of one look. Spaces move the pen and are written too, so the
        words are still words when they are copied."""
        i = 0
        while i < len(pieces):
            look, start, j = pieces[i].look, u, i
            face = None
            own = self.whole.get(look.key, False)
            if not own:
                face = face_for(pieces[i].ch, *self._style(look))
            while j < len(pieces) and pieces[j].look.key == look.key:
                if not own and pieces[j].ch != " " and face_for(pieces[j].ch, *self._style(look)) is not face:
                    if pieces[i].ch == " " and all(p.ch == " " for p in pieces[i:j]):
                        face = face_for(pieces[j].ch, *self._style(look))
                    else:
                        break
                u += pieces[j].w + (stretch if pieces[j].ch == " " else 0)
                j += 1
            self._run(pieces[i:j], look, own, face, start, v, frame, stretch)
            i = j

    def _run(self, run: list[_Piece], look: Look, own: bool, face: Any, u: float, v: float, frame: Matrix, stretch: float) -> None:
        g = look.like
        high = size_of(g) * look.size
        if own:
            # As the letter it is like, squeezed or slanted as that is.
            k = look.size / high
            a, b, c, d = (x * k for x in g.m[:4])
            across = math.hypot(a, b)
        else:
            c0, s0 = frame[0], frame[1]
            # Keeps a face that mirrors: a page may be drawn upside down.
            up = 1 if g.m[0] * g.m[3] - g.m[1] * g.m[2] >= 0 else -1
            a, b, c, d, across = c0, s0, -s0 * up, c0 * up, 1.0
        x, y = u * frame[0] + v * frame[2], u * frame[1] + v * frame[3]
        name = self._font(g, own, face)
        parts: list[str] = []
        for p in run:
            want = (p.w + (stretch if p.ch == " " else 0)) / (high * across)
            if own:
                code = g.font.code_for(p.ch)
                has = g.font.width(code) if code is not None else 0.0
                if code is not None:
                    parts.append("<" + code.to_bytes(g.font.bytes, "big").hex() + ">")
            else:
                has = face.width(p.ch)
                parts.append(self.fonts.encode(face, p.ch))
            if abs(want - has) > 0.0005:
                parts.append(num((has - want) * 1000))
        color = look.rgb
        if color is None and g.look.raw and g.stream == 0:
            paint = "\n".join(_op(args, op) for args, op in g.look.raw)
        else:
            paint = nums(*(color or g.look.rgb)) + " rg"
        gs = f"{g.look.gs} gs\n" if g.look.gs else ""
        self.out.append(f"q\n{gs}{paint}\nBT\n{name} {num(high)} Tf\n{nums(a, b, c, d, x, y)} Tm\n[{''.join(_join(parts))}] TJ\nET\nQ")

    def _font(self, g: Glyph, own: bool, face: Any) -> str:
        key = id(g.font) if own else id(face)
        if key not in self.names:
            if own:
                res = g.font.dict
                ref = getattr(res, "indirect_reference", None) or self.page.pdf._add_object(res)
                self.names[key] = self.page.own_name(0, "/Font", "PfF", ref)
            else:
                self.names[key] = self.page.own_name(0, "/Font", "PfF", self.fonts.ref(face))
        return self.names[key]


def _join(parts: list[str]) -> list[str]:
    """Neighbouring strings as one."""
    out: list[str] = []
    for p in parts:
        if out and p[0] == "<" and out[-1][0] == "<":
            out[-1] = out[-1][:-1] + p[1:]
        else:
            out.append(p)
    return out


def _op(args: Any, op: bytes) -> str:
    buf = io.BytesIO()
    for a in args:
        a.write_to_stream(buf)
        buf.write(b" ")
    return buf.getvalue().decode("latin-1") + op.decode()


def _wrap(b: Block, letters: list[tuple[str, Look]], pen: _Pen, width: float | None, as_it_was: bool) -> list[list[_Piece]]:
    pieces = [_Piece(ch, look, 0.0 if ch == "\n" else pen.width(ch, look)) for ch, look in letters]
    if width is None:
        rows: list[list[_Piece]] = [[]]
        for p in pieces:
            if p.ch == "\n":
                rows.append([])
            else:
                rows[-1].append(p)
        return rows
    # While nothing before it changed, a line ends where it did.
    ends: list[int] = []
    at = 0
    new = "".join(p.ch for p in pieces)
    for ln in b.lines[:-1] if as_it_was else []:
        t = ln.text.strip()
        while at < len(new) and new[at] == " ":
            at += 1
        if new[at : at + len(t)] != t or new[at + len(t) : at + len(t) + 1] not in (" ", "\n", ""):
            break
        at += len(t)
        ends.append(at)
    rows, row, w, seen = [], [], 0.0, 0
    room = width * 1.004 + 0.1
    for i, p in enumerate(pieces):
        if p.ch == "\n" or (seen in ends and p.ch == " "):
            rows.append(row)
            row, w = [], 0.0
            seen += len(p.ch)
            continue
        fixed = bool(ends) and seen < ends[-1]
        seen += len(p.ch)
        row.append(p)
        w += p.w
        if w > room and not fixed and p.ch != " ":
            cut = max((k for k, q in enumerate(row) if q.ch == " "), default=-1)
            if cut <= 0:
                cut = len(row) - 1 if len(row) > 1 and ord(p.ch) > 0x2E80 else -1
                if cut < 0 or not row[:cut]:
                    if len(row) > 1 and sum(q.w for q in row[:-1]) > room:
                        continue
                    if len(row) <= 1 or not any(q.ch == " " for q in row):
                        continue
                rows.append(row[:cut])
                row = row[cut:]
            else:
                rows.append(row[:cut])
                row = row[cut + 1 :]
            w = sum(q.w for q in row)
    rows.append(row)
    return rows


def change_words(page: Page, blocks: list[Block], changes: list[dict], fonts: Embedder, boxes: dict[int, list[float]] | None = None) -> bytes:
    """Does the changes; answers what is to be drawn on top, and in ``boxes`` where that lies."""
    pen = _Pen(page, fonts)
    for ch in changes:
        n = int(ch.get("n", -1))
        if not 0 <= n < len(blocks):
            continue
        b = blocks[n]
        if any(not g.font.known for g in b.glyphs) and not ch.get("delete"):
            continue
        for g in b.glyphs:
            page.drop(g)
        text = str(ch.get("text", b.text))[:20_000].replace("\r", "").replace("\t", " ")
        if ch.get("delete") or not text.strip():
            continue
        letters = _looks(b, text, ch)
        joined = _joined(letters)
        pen.settle(joined)
        if all(pen.whole.values()):
            letters = joined
        else:
            # Those that can't keep their font have no joined letters either.
            letters = [(c, look) for t, look in joined for c in (t if not pen.whole.get(look.key) else [t])]
            pen.settle(letters)
        grow = float(ch.get("size") or b.size) / b.size
        had = b.u1 - b.u0
        same = text == b.text and grow == 1
        width = float(ch["width"]) if ch.get("width") else had if len(b.lines) > 1 else None
        rows = _wrap(b, letters, pen, width, all(pen.whole.get(k.key, True) for _, k in letters) and grow == 1 and not ch.get("width"))
        align = ch.get("align") if ch.get("align") in ("left", "center", "right", "justify") else b.align
        dx, dy = float(ch.get("dx") or 0), float(ch.get("dy") or 0)
        f = b.frame()
        back = inverse(f)
        du, dv = (dx * back[0] + dy * back[2], dx * back[1] + dy * back[3]) if back else (0.0, 0.0)
        lead = b.leading * grow
        wide = width if width is not None else had
        # The rest of a paragraph starts further in or out than its first line.
        body = b.lines[1].u0 if len(b.lines) > 1 else b.lines[0].u0
        spots: list[tuple[float, float]] = []
        for i, row in enumerate(rows):
            while row and row[-1].ch == " ":
                row.pop()
            if not row:
                continue
            w = sum(p.w for p in row)
            u = (b.lines[0].u0 if i == 0 else body) if align in ("left", "justify") else b.u0
            v = b.lines[0].v - i * lead
            if same and i < len(b.lines):
                v = b.lines[i].v
            stretch = 0.0
            spaces = sum(p.ch == " " for p in row)
            if align == "center":
                u = b.u0 + (wide - w) / 2
            elif align == "right":
                u = b.u0 + wide - w
            elif align == "justify" and i < len(rows) - 1 and spaces:
                stretch = max(-0.1 * b.size, min(0.8 * b.size, (b.u0 + wide - u - w) / spaces))
            pen.line(row, u + du, v + dv, f, stretch)
            end = u + w + stretch * spaces
            spots += [apply(f, a + du, c + dv) for a, c in ((u, v - 0.24 * b.size * grow), (end, v + 0.92 * b.size * grow), (u, v + 0.92 * b.size * grow), (end, v - 0.24 * b.size * grow))]
        if boxes is not None and spots:
            boxes[n] = [round(x, 2) for x in box(spots)]
    return "\n".join(pen.out).encode("latin-1", "replace")


# ---------------------------------------------------------------- pictures


def picture_object(pdf: Any, data: bytes) -> Any:
    """A picture file as an object of the PDF. JPEGs go in as they are."""
    from PIL import Image, ImageOps

    from . import PdfEdError

    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception as e:  # noqa: BLE001 — Pillow raises broadly
        raise PdfEdError("That picture couldn't be read.") from e
    turned = im.getexif().get(0x0112, 1) not in (0, 1)
    jpeg = im.format == "JPEG" and im.mode in ("RGB", "L") and not turned
    im = ImageOps.exif_transpose(im)
    if max(im.size) > 4000:
        im.thumbnail((4000, 4000))
        jpeg = False
    mask = None
    if "A" in im.getbands() or "transparency" in im.info:
        im = im.convert("RGBA")
        alpha = im.getchannel("A")
        if alpha.getextrema()[0] < 255:
            mask = pdf._add_object(_raster(alpha.tobytes(), alpha.size, "/DeviceGray"))
        im = im.convert("RGB")
        jpeg = False
    if im.mode not in ("RGB", "L"):
        im, jpeg = im.convert("RGB"), False
    space = "/DeviceGray" if im.mode == "L" else "/DeviceRGB"
    if jpeg:
        x = _head(im.size, space)
        x._data = data
        x[NameObject("/Filter")] = NameObject("/DCTDecode")
    elif mask is None and im.width * im.height > 400_000:
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=90)
        x = _head(im.size, space)
        x._data = buf.getvalue()
        x[NameObject("/Filter")] = NameObject("/DCTDecode")
    else:
        x = _raster(im.tobytes(), im.size, space)
    if mask is not None:
        x[NameObject("/SMask")] = mask
    return pdf._add_object(x)


def _head(size: tuple[int, int], space: str) -> StreamObject:
    x = StreamObject()
    x.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Image"),
        NameObject("/Width"): NumberObject(size[0]),
        NameObject("/Height"): NumberObject(size[1]),
        NameObject("/ColorSpace"): NameObject(space),
        NameObject("/BitsPerComponent"): NumberObject(8),
    })
    return x


def _raster(data: bytes, size: tuple[int, int], space: str) -> StreamObject:
    x = _head(size, space)
    x._data = data
    return x.flate_encode()


def change_pictures(page: Page, changes: list[dict], files: dict[str, bytes]) -> bytes:
    out: list[str] = []
    for ch in changes:
        n = int(ch.get("n", -1))
        if not 0 <= n < len(page.pictures):
            continue
        p = page.pictures[n]
        s = page.streams[p.stream]
        s.gone.add(p.op)
        if ch.get("delete"):
            continue
        new = files.get(str(ch.get("file") or ""))
        if new is not None:
            ref = picture_object(page.pdf, new)
        elif p.name is not None:
            ref = getattr(p.obj, "indirect_reference", None) or page.pdf._add_object(p.obj)
        else:
            s.gone.discard(p.op)
            continue
        m = p.m
        x0, y0, x1, y1 = p.box()
        if new is not None:
            m = (x1 - x0, 0, 0, y1 - y0, x0, y0)
        to = ch.get("box")
        if to and len(to) == 4 and x1 > x0 and y1 > y0:
            sx, sy = (float(to[2]) - float(to[0])) / (x1 - x0), (float(to[3]) - float(to[1])) / (y1 - y0)
            m = mul(m, (sx, 0, 0, sy, float(to[0]) - x0 * sx, float(to[1]) - y0 * sy))
        name = page.own_name(0, "/XObject", "PfI", ref)
        out.append(f"q\n{nums(*m)} cm\n{name} Do\nQ")
    return "\n".join(out).encode("latin-1")


__all__ = ["change_pictures", "change_words", "describe", "hex_of", "picture_object", "read_blocks", "rgb_of", "ArrayObject", "DictionaryObject"]
