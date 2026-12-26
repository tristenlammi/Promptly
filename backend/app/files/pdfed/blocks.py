"""Letters put together into the lines and paragraphs a person sees.

A PDF knows only letters at places. A **line** is letters on one baseline
without a wide gap; a **block** is lines below each other that read as one
paragraph: the same size and kind, evenly spaced, and each but the last as
long as the paragraph is wide. That is what one clicks to change.
"""
from __future__ import annotations

import math
import re
import statistics
from dataclasses import dataclass, field

from .content import Glyph, Page, angle
from .geometry import Matrix, apply, box

_BULLET = re.compile(r"^\s*([•●▪■◦‣·–—\-*]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s")


@dataclass
class Style:
    """What a letter looks like, for drawing others the same."""

    glyph: Glyph
    size: float

    @property
    def key(self) -> tuple:
        g = self.glyph
        return id(g.font), round(self.size, 1), g.look.rgb


@dataclass
class Char:
    text: str
    glyph: Glyph | None  # None: a space that is only a gap
    u: float
    end: float


@dataclass
class Line:
    chars: list[Char]
    u0: float
    u1: float
    v: float
    size: float
    turn: float

    @property
    def text(self) -> str:
        return "".join(c.text for c in self.chars)


@dataclass
class Block:
    lines: list[Line]
    turn: float
    align: str = "left"
    n: int = 0
    glyphs: list[Glyph] = field(default_factory=list)

    @property
    def size(self) -> float:
        return self.lines[0].size

    @property
    def u0(self) -> float:
        return min(ln.u0 for ln in self.lines)

    @property
    def u1(self) -> float:
        return max(ln.u1 for ln in self.lines)

    @property
    def leading(self) -> float:
        if len(self.lines) > 1:
            return (self.lines[0].v - self.lines[-1].v) / (len(self.lines) - 1)
        return self.size * 1.2

    @property
    def text(self) -> str:
        """As one paragraph: a word broken at a line's end is whole again."""
        out = ""
        for ln in self.lines:
            t = ln.text.strip()
            if out.endswith("\u00ad"):
                out = out[:-1] + t
            elif out and not out.endswith(" ") and not _no_space(out[-1], t[:1]):
                out += " " + t
            else:
                out += t
        return out

    def frame(self) -> Matrix:
        """From along-and-across to the page."""
        c, s = math.cos(self.turn), math.sin(self.turn)
        return (c, s, -s, c, 0, 0)

    def corners(self) -> list[tuple[float, float]]:
        """Its rectangle on the page, from its lower left, whichever way it is turned."""
        lo = self.lines[-1].v - 0.24 * self.lines[-1].size
        hi = self.lines[0].v + 0.92 * self.lines[0].size
        f = self.frame()
        return [apply(f, *p) for p in ((self.u0, lo), (self.u1, lo), (self.u1, hi), (self.u0, hi))]

    def box(self) -> tuple[float, float, float, float]:
        return box(self.corners())


def _no_space(a: str, b: str) -> bool:
    """Chinese and Japanese go on without one."""
    return bool(b) and ord(a) > 0x2E80 and ord(b) > 0x2E80


def size_of(g: Glyph) -> float:
    return math.hypot(g.m[2], g.m[3])


def _lines(page: Page) -> list[Line]:
    turned: dict[int, list[tuple[float, float, Glyph]]] = {}
    for g in page.glyphs:
        # Mode 3 is words that are not seen, under a scan. 7 only clips.
        if g.look.render in (3, 7) or g.font.vertical or not size_of(g) > 0.5:
            continue
        turned.setdefault(round(math.degrees(angle(g.m)) * 2), []).append((0.0, 0.0, g))
    out: list[Line] = []
    for key, items in turned.items():
        turn = math.radians(key / 2)
        c, s = math.cos(turn), math.sin(turn)
        placed = []
        for _, _, g in items:
            x, y = g.origin
            placed.append((x * c + y * s, -x * s + y * c, g))
        placed.sort(key=lambda p: (-p[1], p[0]))
        rows: list[list[tuple[float, float, Glyph]]] = []
        for p in placed:
            near = 0.28 * size_of(p[2])
            if rows and abs(rows[-1][0][1] - p[1]) < max(near, 0.6):
                rows[-1].append(p)
            else:
                rows.append([p])
        for row in rows:
            row.sort(key=lambda p: p[0])
            gaps = [b[0] - a[0] - a[2].width * math.hypot(a[2].m[0], a[2].m[1]) for a, b in zip(row, row[1:])]
            gaps = [g for g in gaps if 0.16 * size_of(row[0][2]) < g < 3 * size_of(row[0][2])]
            spaces = [p[2].width * math.hypot(p[2].m[0], p[2].m[1]) for p in row if p[2].text == " "]
            usual = min(statistics.median_low(gaps), 0.6 * size_of(row[0][2])) if gaps else 0.25 * size_of(row[0][2])
            if spaces:
                usual = max(0.25 * size_of(row[0][2]), min(usual, 0.4 * size_of(row[0][2])))
            line: list[Char] = []
            last: tuple[float, float, Glyph] | None = None
            for p in row:
                u, _, g = p
                size = size_of(g)
                w = g.width * math.hypot(g.m[0], g.m[1])
                if last is not None:
                    prev_end = line[-1].end
                    gap = u - prev_end
                    if gap > 1.6 * size or (gap > 0.62 * size and gap > 1.9 * usual) or gap < -1.2 * size:
                        out += _line(line, row, turn)
                        line = []
                    elif gap > 0.16 * size and line[-1].text != " " and g.text != " ":
                        line.append(Char(" ", None, prev_end, u))
                    elif abs(gap + w) < 0.12 * size and g.text == line[-1].text:
                        # The same letter twice, a hair apart: bold as some programs make it.
                        line[-1].glyph and page_twins(page).setdefault(id(line[-1].glyph), []).append(g)
                        continue
                line.append(Char(g.text or "\ufffd", g, u, u + w))
                last = p
            out += _line(line, row, turn)
    return out


def page_twins(page: Page) -> dict[int, list[Glyph]]:
    if not hasattr(page, "twins"):
        page.twins = {}  # type: ignore[attr-defined]
    return page.twins  # type: ignore[attr-defined]


def _line(chars: list[Char], row: list, turn: float) -> list[Line]:
    while chars and not chars[-1].text.strip():
        chars.pop()
    while chars and not chars[0].text.strip():
        chars.pop(0)
    if not chars:
        return []
    real = [c.glyph for c in chars if c.glyph]
    size = statistics.median(size_of(g) for g in real)
    c, s = math.cos(turn), math.sin(turn)
    v = statistics.median(-g.origin[0] * s + g.origin[1] * c for g in real)
    return [Line(list(chars), chars[0].u, chars[-1].end, v, size, turn)]


def _kind(ln: Line) -> tuple:
    """The font and colour most of a line is in."""
    seen: dict[tuple, int] = {}
    for c in ln.chars:
        if c.glyph:
            k = (c.glyph.font.family, c.glyph.font.bold, c.glyph.look.rgb)
            seen[k] = seen.get(k, 0) + 1
    return max(seen, key=seen.get)  # type: ignore[arg-type]


def read_blocks(page: Page) -> list[Block]:
    """The page's paragraphs, from the top down. Always the same for the same page."""
    lines = _lines(page)
    lines.sort(key=lambda ln: (ln.turn, -ln.v, ln.u0))
    blocks: list[Block] = []
    open_: list[Block] = []
    for ln in lines:
        best: Block | None = None
        for b in open_:
            if b.turn == ln.turn and _goes_on(b, ln):
                best = b if best is None or b.lines[-1].v < best.lines[-1].v else best
        if best is None:
            best = Block([], ln.turn)
            blocks.append(best)
            open_.append(best)
        best.lines.append(ln)
        open_ = [b for b in open_ if b.turn == ln.turn and b.lines[-1].v - ln.v < 3 * b.size]
    twins = page_twins(page)
    for i, b in enumerate(blocks):
        b.n = i
        b.align = _align(b)
        b.glyphs = [g for ln in b.lines for c in ln.chars if c.glyph for g in (c.glyph, *twins.get(id(c.glyph), []))]
    return blocks


def _goes_on(b: Block, ln: Line) -> bool:
    last = b.lines[-1]
    drop = last.v - ln.v
    if abs(last.size - ln.size) > 0.06 * last.size or _kind(last) != _kind(ln):
        return False
    if not 0.9 * ln.size <= drop <= 1.9 * ln.size:
        return False
    if len(b.lines) > 1 and abs(drop - b.leading) > 0.12 * b.leading:
        return False
    if _BULLET.match(ln.text):
        return False
    e = 0.7 * ln.size
    left = abs(ln.u0 - min(x.u0 for x in b.lines[1:] or [last])) < e
    middle = abs((ln.u0 + ln.u1) / 2 - (b.u0 + b.u1) / 2) < e / 2
    right = abs(ln.u1 - b.u1) < e / 2
    if len(b.lines) == 1:
        # A first line may be set in, or stick out before a list's text.
        if not (left or middle or right) and not (0 < abs(ln.u0 - last.u0) < 4 * ln.size and ln.u1 > last.u0):
            return False
    elif not (left or middle or right):
        return False
    # A line that ends early ends a paragraph: the next word would have fitted.
    word = ln.text.split(" ", 1)[0]
    first = next((c for c in ln.chars if c.text == " "), None)
    w = (first.u if first else ln.u1) - ln.u0
    wide = max(b.u1, ln.u1)
    if left and not (middle and not right) and word and last.u1 + w + 0.3 * ln.size < wide - 0.02 * (wide - b.u0) and len(b.lines) + 1 > 1:
        return False
    return True


def _align(b: Block) -> str:
    if len(b.lines) < 2:
        return "left"
    e = 0.12 * b.size
    body = b.lines[1:]
    lefts, rights = [ln.u0 for ln in body], [ln.u1 for ln in b.lines]
    left = max(lefts) - min(lefts) < 3 * e
    if left and len(b.lines) >= 3 and max(rights[:-1]) - min(rights[:-1]) < e:
        return "justify"
    if left:
        return "left"
    mids = [(ln.u0 + ln.u1) / 2 for ln in b.lines]
    if max(mids) - min(mids) < 3 * e:
        return "center"
    return "right" if max(rights) - min(rights) < 3 * e else "left"
