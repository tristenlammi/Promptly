"""What a page draws, letter by letter, and taking letters out of it.

:func:`read_page` walks a page's instructions (and those of the forms it
draws) and says for every letter where it lies and which instruction drew it.
:meth:`Page.write` puts the instructions back with some letters, pictures or
paths left out: whatever stays is written exactly as it was, and stays where
it was, because the room of a letter that goes is kept.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any

from pypdf.generic import (
    ArrayObject,
    ByteStringObject,
    ContentStream,
    DictionaryObject,
    FloatObject,
    NameObject,
    StreamObject,
)

from .fonts import PdfFont, _obj, string_bytes
from .geometry import IDENTITY, Matrix, apply, box, mul, unit_box

MAX_OPERATIONS = 600_000
MAX_DEPTH = 6

_FILL = {b"g", b"rg", b"k", b"cs", b"sc", b"scn"}
_PAINT = {b"f", b"F", b"f*", b"S", b"s", b"B", b"B*", b"b", b"b*", b"n", b"sh"}
_DRAWS = re.compile(rb"/([^\s/<>\[\]()]+)\s+Do\b")
_SHOW = {b"Tj", b"TJ", b"'", b'"'}

_ONE = {"/DeviceGray", "/CalGray", "/G"}
_FOUR = {"/DeviceCMYK", "/CMYK"}


@dataclass(slots=True)
class Glyph:
    stream: int
    op: int
    item: int
    at: int
    code: int
    text: str
    font: PdfFont
    size: float
    m: Matrix  # from letter space (1 = the font's size) to the page
    width: float  # in letter space, with its share of the spacing
    advance: float  # what the pen moved, in text space units before the size
    look: "Look"

    @property
    def origin(self) -> tuple[float, float]:
        return self.m[4], self.m[5]

    def quad(self) -> list[tuple[float, float]]:
        f, w = self.font, max(self.width, 0.05)
        return [apply(self.m, 0, f.descent), apply(self.m, w, f.descent), apply(self.m, w, f.ascent), apply(self.m, 0, f.ascent)]

    def box(self) -> tuple[float, float, float, float]:
        return box(self.quad())


@dataclass(slots=True)
class Look:
    """How letters are drawn, besides their font."""

    rgb: tuple[float, float, float] = (0.0, 0.0, 0.0)
    raw: tuple = ()  # the instructions that set the colour, when they mean the same at the page's end
    render: int = 0
    gs: str | None = None


@dataclass(slots=True)
class Picture:
    stream: int
    op: int
    m: Matrix
    name: str | None  # None: written into the instructions themselves
    obj: Any
    clip: bool = False

    def box(self) -> tuple[float, float, float, float]:
        return unit_box(self.m)


@dataclass(slots=True)
class Path:
    stream: int
    first: int  # the first instruction of its shape
    last: int  # the one that paints it
    subs: list[tuple[int, int, tuple[float, float, float, float], bool]]  # from, to, box, has curves


@dataclass
class Stream:
    ops: list
    resources: DictionaryObject
    parent: int | None = None
    via: int = 0  # the parent's instruction that draws it
    obj: Any = None
    drop: dict[tuple[int, int], set[int]] = field(default_factory=dict)  # (op, item) → places of letters
    gone: set[int] = field(default_factory=set)  # whole instructions
    swap: dict[int, list] = field(default_factory=dict)  # an instruction → others
    fonts: dict[str, PdfFont] = field(default_factory=dict)

    @property
    def touched(self) -> bool:
        return bool(self.drop or self.gone or self.swap)


class Page:
    def __init__(self, page: Any, pdf: Any) -> None:
        self.page, self.pdf = page, pdf
        self.streams: list[Stream] = []
        self.glyphs: list[Glyph] = []
        self.pictures: list[Picture] = []
        self.paths: list[Path] = []
        self._fonts: dict[int, PdfFont] = {}
        self._count = 0
        self._depth_open: set[int] = set()
        contents = page.get_contents()
        ops = contents.operations if contents is not None else []
        res = _obj(page.get("/Resources"))
        if res is None:
            res = DictionaryObject()
        self.streams.append(Stream(ops, res))
        self._walk(0, IDENTITY, Look(), 0)
        for g in self.glyphs:
            g.font.saw({g.code})

    # ------------------------------------------------------------ reading

    def _font(self, s: Stream, name: str) -> PdfFont | None:
        if name in s.fonts:
            return s.fonts[name]
        d = _obj((_obj(s.resources.get("/Font")) or {}).get(name))
        if not isinstance(d, DictionaryObject):
            return None
        f = self._fonts.get(id(d))
        if f is None:
            f = self._fonts[id(d)] = PdfFont(d)
        s.fonts[name] = f
        return f

    def _walk(self, at: int, start: Matrix, look: Look, depth: int) -> None:
        s = self.streams[at]
        self._count += len(s.ops)
        if self._count > MAX_OPERATIONS:
            from . import PdfEdError

            raise PdfEdError("This page is too detailed to edit.")
        ctm = start
        font: PdfFont | None = None
        size, tc, tw, th, tl, rise = 1.0, 0.0, 0.0, 1.0, 0.0, 0.0
        clip = False
        space = "/DeviceGray"
        stack: list = []
        tm = tlm = IDENTITY
        look = Look(look.rgb, look.raw if at == 0 else (), 0, look.gs)
        pending: list[tuple[int, tuple[float, float]]] = []  # points of the path so far
        subs: list[tuple[int, int, tuple, bool]] = []
        first: int | None = None
        sub_from, curves, clips = 0, False, False
        point = (0.0, 0.0)

        def close_sub(upto: int) -> None:
            nonlocal pending, curves
            if pending:
                subs.append((sub_from, upto, box([p for _, p in pending]), curves))
            pending, curves = [], False

        for i, (args, op) in enumerate(s.ops):
            try:
                if op == b"q":
                    stack.append((ctm, font, size, tc, tw, th, tl, rise, look, clip, space))
                elif op == b"Q":
                    if stack:
                        ctm, font, size, tc, tw, th, tl, rise, look, clip, space = stack.pop()
                elif op == b"cm":
                    ctm = mul(_m(args), ctm)
                elif op == b"BT":
                    tm = tlm = IDENTITY
                elif op == b"Tf":
                    font, size = self._font(s, str(args[0])), float(args[1])
                elif op == b"Tc":
                    tc = float(args[0])
                elif op == b"Tw":
                    tw = float(args[0])
                elif op == b"Tz":
                    th = float(args[0]) / 100
                elif op == b"TL":
                    tl = float(args[0])
                elif op == b"Ts":
                    rise = float(args[0])
                elif op == b"Tr":
                    look = Look(look.rgb, look.raw, int(args[0]), look.gs)
                elif op in (b"Td", b"TD"):
                    if op == b"TD":
                        tl = -float(args[1])
                    tm = tlm = mul((1, 0, 0, 1, float(args[0]), float(args[1])), tlm)
                elif op == b"Tm":
                    tm = tlm = _m(args)
                elif op == b"T*":
                    tm = tlm = mul((1, 0, 0, 1, 0, -tl), tlm)
                elif op in _SHOW:
                    if op in (b"'", b'"'):
                        tm = tlm = mul((1, 0, 0, 1, 0, -tl), tlm)
                    if op == b'"':
                        tw, tc = float(args[0]), float(args[1])
                    if font is None:
                        continue
                    tm = self._show(at, i, args, op, font, size, tc, tw, th, rise, tm, ctm, look)
                elif op in _FILL:
                    space, look = _fill(s, args, op, space, look, at == 0)
                elif op == b"gs":
                    g = _obj((_obj(s.resources.get("/ExtGState")) or {}).get(args[0])) or {}
                    if "/ca" in g or "/BM" in g:
                        look = Look(look.rgb, look.raw, look.render, str(args[0]) if at == 0 else None)
                    if "/Font" in g:
                        fr = _obj(g["/Font"])
                        d = _obj(fr[0])
                        font = self._fonts.setdefault(id(d), PdfFont(d))
                        size = float(fr[1])
                elif op in (b"m", b"l", b"c", b"v", b"y", b"re", b"h"):
                    if first is None:
                        first = sub_from = i
                    if op in (b"m", b"re"):
                        close_sub(i)
                        sub_from = i
                    v = [float(x) for x in args]
                    if op == b"re":
                        x, y, w, h = v
                        pending += [(i, apply(ctm, *p)) for p in ((x, y), (x + w, y), (x + w, y + h), (x, y + h))]
                    elif op != b"h":
                        pending += [(i, apply(ctm, v[k], v[k + 1])) for k in range(0, len(v) - 1, 2)]
                        curves = curves or op in (b"c", b"v", b"y")
                elif op in (b"W", b"W*"):
                    clips = True
                elif op in _PAINT:
                    if op != b"sh" and first is not None:
                        close_sub(i)
                        if not clips and op != b"n":
                            self.paths.append(Path(at, first, i, subs))
                    if clips:
                        clip = True
                    subs, first, clips, pending, curves = [], None, False, [], False
                elif op == b"INLINE IMAGE":
                    self.pictures.append(Picture(at, i, ctm, None, args, clip))
                elif op == b"Do":
                    self._do(at, i, str(args[0]), ctm, look, clip, depth)
            except (TypeError, ValueError, IndexError, AttributeError, KeyError):
                # One instruction that makes no sense changes nothing about the others.
                continue

    def _show(self, at: int, i: int, args: Any, op: bytes, font: PdfFont, size: float, tc: float, tw: float, th: float, rise: float, tm: Matrix, ctm: Matrix, look: Look) -> Matrix:
        items = args[0] if op == b"TJ" else [args[-1]]
        n = font.bytes
        for k, item in enumerate(items):
            if isinstance(item, (int, float)):
                tm = mul((1, 0, 0, 1, -float(item) / 1000 * size * th, 0), tm)
                continue
            data = string_bytes(item)
            for j, code in enumerate(font.codes(data)):
                w = font.width(code)
                extra = tc + (tw if n == 1 and code == 32 else 0.0)
                move = (w * size + extra) * th
                m = mul(mul((size * th, 0, 0, size, 0, rise), tm), ctm)
                self.glyphs.append(Glyph(at, i, k, j, code, font.text(code), font, size, m, w, (w * size + extra), look))
                tm = mul((1, 0, 0, 1, move, 0), tm)
        return tm

    def _do(self, at: int, i: int, name: str, ctm: Matrix, look: Look, clip: bool, depth: int) -> None:
        s = self.streams[at]
        x = _obj((_obj(s.resources.get("/XObject")) or {}).get(name))
        if not isinstance(x, StreamObject):
            return
        kind = x.get("/Subtype")
        if kind == "/Image":
            self.pictures.append(Picture(at, i, ctm, name, x, clip))
        elif kind == "/Form" and depth < MAX_DEPTH and id(x) not in self._depth_open:
            m = _obj(x.get("/Matrix"))
            inner = mul(_m(m), ctm) if m else ctm
            res = _obj(x.get("/Resources")) or s.resources
            self.streams.append(Stream(ContentStream(x, self.pdf).operations, res, at, i, x))
            self._depth_open.add(id(x))
            self._walk(len(self.streams) - 1, inner, look, depth + 1)
            self._depth_open.discard(id(x))

    # ------------------------------------------------------------ taking out

    def drop(self, g: Glyph) -> None:
        self.streams[g.stream].drop.setdefault((g.op, g.item), set()).add(g.at)

    def write(self, after: bytes = b"") -> None:
        """The page, without what was dropped, and with ``after`` drawn on top."""
        # From the innermost form outwards, so each finds its new children.
        for at in range(len(self.streams) - 1, 0, -1):
            if self.streams[at].touched:
                self._write_form(at)
        top = self.streams[0]
        if not top.touched and not after:
            return
        if top.touched:
            self._prune(0, after)
        body = _data(self._ops(top), self.pdf) if top.touched else _data(top.ops, self.pdf)
        depth = low = 0
        for _, op in top.ops:
            depth += (op == b"q") - (op == b"Q")
            low = min(low, depth)
        # The page's own instructions between brackets, also when theirs are not in pairs.
        head, tail = b"q\n" * (1 - low), b"\nQ" * max(depth - low + 1, 1)
        new = StreamObject()
        new._data = head + body + tail + b"\n" + after
        self.page[NameObject("/Contents")] = self.pdf._add_object(new.flate_encode())

    def _write_form(self, at: int) -> None:
        """Forms may be shared by many pages, so this page gets its own copy."""
        s = self.streams[at]
        old = s.obj
        self._prune(at)
        new = StreamObject()
        for k, v in old.items():
            if k not in ("/Length", "/Filter", "/DecodeParms"):
                new[NameObject(k)] = v
        # With the resources it had, now with children of its own.
        new[NameObject("/Resources")] = s.resources
        new._data = _data(self._ops(s), self.pdf)
        ref = self.pdf._add_object(new.flate_encode())
        parent = self.streams[s.parent]  # type: ignore[index]
        # Another drawing of the same form keeps the old one, so this one has a new name.
        name = self.own_name(s.parent, "/XObject", "PfX", ref)  # type: ignore[arg-type]
        parent.swap[s.via] = [([NameObject(name)], b"Do")]

    def _prune(self, at: int, after: bytes = b"") -> None:
        """Forgets pictures and forms a stream no longer draws: while they are listed, they
        stay in the file."""
        s = self.streams[at]
        had = _obj(s.resources.get("/XObject"))
        if not had:
            return
        used = {str(a[0]) for a, op in self._ops(s) if op == b"Do" and a}
        used |= {"/" + n.decode("latin-1") for n in _DRAWS.findall(after)}
        for child in self.streams:
            # A form without resources of its own takes them from who draws it.
            if child is not s and child.obj is not None and "/Resources" not in child.obj:
                used |= {str(a[0]) for a, op in self._ops(child) if op == b"Do" and a}
        if all(k in used for k in had):
            return
        self._own(at)
        s.resources[NameObject("/XObject")] = DictionaryObject({NameObject(k): dict.__getitem__(had, k) for k in had if k in used})

    def _own(self, at: int) -> None:
        s = self.streams[at]
        if "/_own" not in s.fonts:
            s.resources = DictionaryObject(s.resources)
            s.fonts["/_own"] = None  # type: ignore[assignment]
            if at == 0:
                self.page[NameObject("/Resources")] = s.resources

    def own_name(self, at: int, kind: str, stem: str, ref: Any) -> str:
        """Gives a stream something under a new name, without changing what others share."""
        s = self.streams[at]
        self._own(at)
        had = DictionaryObject(_obj(s.resources.get(kind)) or {})
        n = 1
        while f"/{stem}{n}" in had:
            n += 1
        had[NameObject(f"/{stem}{n}")] = ref
        s.resources[NameObject(kind)] = had
        return f"/{stem}{n}"

    def _ops(self, s: Stream) -> list:
        at = self.streams.index(s)
        shows: dict[int, dict[tuple[int, int], Glyph]] = {}
        wanted = {op for op, _ in s.drop}
        for g in self.glyphs:
            if g.stream == at and g.op in wanted:
                shows.setdefault(g.op, {})[(g.item, g.at)] = g
        out: list = []
        for i, (args, op) in enumerate(s.ops):
            if i in s.gone:
                continue
            if i in s.swap:
                out += s.swap[i]
                continue
            if i not in wanted:
                out.append((args, op))
                continue
            if op == b'"':
                out += [([args[0]], b"Tw"), ([args[1]], b"Tc")]
            if op in (b"'", b'"'):
                out.append(([], b"T*"))
            items = args[0] if op == b"TJ" else [args[-1]]
            new = ArrayObject()
            for k, item in enumerate(items):
                gone = s.drop.get((i, k))
                if not gone:
                    new.append(item if isinstance(item, (int, float)) else ByteStringObject(string_bytes(item)))
                    continue
                data, keep, n = string_bytes(item), b"", None
                for j in range(len(data)):
                    g = shows[i].get((k, j))
                    if g is None:
                        break
                    n = g.font.bytes
                    if j in gone:
                        if keep:
                            new.append(ByteStringObject(keep))
                            keep = b""
                        new.append(FloatObject(round(-g.advance / (g.size or 1) * 1000, 3)))
                    else:
                        keep += data[j * n : j * n + n]
                if keep:
                    new.append(ByteStringObject(keep))
            out.append(([new], b"TJ"))
        return out


def _m(a: Any) -> Matrix:
    return tuple(float(_obj(x)) for x in list(a)[:6])  # type: ignore[return-value]


def _data(ops: list, pdf: Any) -> bytes:
    c = ContentStream(None, pdf)
    c.operations = ops
    return c.get_data()


def cmyk(c: float, m: float, y: float, k: float) -> tuple[float, float, float]:
    return ((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k))


def _components(space: Any) -> tuple[int, Any]:
    space = _obj(space)
    if isinstance(space, list) and space:
        kind = str(_obj(space[0]))
        if kind == "/ICCBased":
            return int(_obj(_obj(space[1]).get("/N", 3))), None
        if kind in ("/CalRGB", "/Lab"):
            return 3, None
        if kind == "/CalGray":
            return 1, None
        if kind in ("/Separation", "/DeviceN"):
            return -1, space
        return 0, None
    name = str(space)
    return (1 if name in _ONE else 4 if name in _FOUR else 3 if name in ("/DeviceRGB", "/RGB") else 0), None


def _fill(s: Stream, args: Any, op: bytes, space: Any, look: Look, page: bool) -> tuple[Any, Look]:
    raw = (list(args), op)
    if op == b"cs":
        name = str(args[0])
        space = _obj((_obj(s.resources.get("/ColorSpace")) or {}).get(name)) or name
        return space, Look((0.0, 0.0, 0.0), (raw,) if page else (), look.render, look.gs)
    v = [float(x) for x in args if isinstance(x, (int, float))]
    before: tuple = ()
    if op == b"g":
        space, rgb = "/DeviceGray", (v[0],) * 3
    elif op == b"rg":
        space, rgb = "/DeviceRGB", tuple(v[:3])
    elif op == b"k":
        space, rgb = "/DeviceCMYK", cmyk(*v[:4])
    else:
        before = look.raw[:1] if look.raw and look.raw[0][1] == b"cs" else ()
        n, spot = _components(space)
        if spot is not None:
            # A colour of its own ink: 0 is none of it. Dark is near enough to show it.
            rgb = (1 - (v[0] if v else 1),) * 3
        elif len(v) == 1:
            rgb = (v[0],) * 3
        elif len(v) == 4:
            rgb = cmyk(*v)
        elif len(v) == 3:
            rgb = tuple(v)
        else:
            rgb = (0.0, 0.0, 0.0)
    rgb = tuple(min(1.0, max(0.0, c)) for c in rgb)
    return space, Look(rgb, (*before, raw) if page else (), look.render, look.gs)  # type: ignore[arg-type]


def read_page(page: Any, pdf: Any) -> Page:
    return Page(page, pdf)


def angle(m: Matrix) -> float:
    return math.atan2(m[1], m[0])
