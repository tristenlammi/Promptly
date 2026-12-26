"""Fonts: what a PDF's own font can say, and ours for the letters it lacks.

Most PDFs carry only the letters they use. :class:`PdfFont` reads which those
are, so a changed line keeps its font when every new letter is in it.
Otherwise :class:`OwnFont` embeds the letters needed from a free font of the
same kind (Liberation has the measures of Arial, Times and Courier).
"""
from __future__ import annotations

import io
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Any

from pypdf._codecs import adobe_glyphs, charset_encoding
from pypdf.generic import (
    ArrayObject,
    ByteStringObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NumberObject,
    StreamObject,
    TextStringObject,
)

FONT_DIRS = (Path("/usr/share/fonts/truetype/liberation"), Path("/usr/share/fonts/truetype/dejavu"))
CJK = Path("/usr/share/fonts/opentype/noto")
_SUBSET = re.compile(r"^/?[A-Z]{6}\+")


def _obj(v: Any) -> Any:
    return v.get_object() if v is not None and hasattr(v, "get_object") else v


def _raw(v: Any) -> bytes:
    if isinstance(v, (bytes, bytearray)):
        return bytes(v)
    if isinstance(v, TextStringObject):
        return v.original_bytes
    return str(v).encode("latin-1", "replace")


string_bytes = _raw

# ---------------------------------------------------------------- ToUnicode

_BLOCK = re.compile(rb"begin(bfchar|bfrange|codespacerange|cidrange|cidchar)(.*?)end\1", re.S)
_TOKEN = re.compile(rb"<([0-9A-Fa-f\s]*)>|(\[)|(\])|(\d+)")


def _hex(b: bytes) -> bytes:
    b = re.sub(rb"\s", b"", b)
    return bytes.fromhex((b + b"0" * (len(b) % 2)).decode())


def _uni(b: bytes) -> str:
    return b.decode("utf-16-be", "ignore") if len(b) > 1 else b.decode("latin-1")


def parse_cmap(data: bytes) -> tuple[dict[int, str], set[int], dict[int, int]]:
    """(code → text, lengths of codes in bytes, code → CID) of a CMap."""
    uni: dict[int, str] = {}
    lengths: set[int] = set()
    cids: dict[int, int] = {}
    for m in _BLOCK.finditer(data):
        kind = m.group(1)
        toks: list[Any] = []
        stack: list[list] = []
        for t in _TOKEN.finditer(m.group(2)):
            if t.group(2):
                stack.append([])
            elif t.group(3):
                if stack:
                    toks.append(stack.pop())
            else:
                v = _hex(t.group(1)) if t.group(1) is not None else int(t.group(4))
                (stack[-1] if stack else toks).append(v)
        if len(uni) > 200_000 or len(cids) > 200_000:
            break
        if kind == b"codespacerange":
            lengths |= {len(t) for t in toks if isinstance(t, bytes)}
        elif kind == b"bfchar":
            for a, b in zip(toks[::2], toks[1::2]):
                if isinstance(a, bytes) and isinstance(b, bytes):
                    uni[int.from_bytes(a, "big")] = _uni(b)
        elif kind == b"cidchar":
            for a, b in zip(toks[::2], toks[1::2]):
                if isinstance(a, bytes) and isinstance(b, int):
                    cids[int.from_bytes(a, "big")] = b
        else:
            for a, b, c in zip(toks[::3], toks[1::3], toks[2::3]):
                if not (isinstance(a, bytes) and isinstance(b, bytes)):
                    continue
                lo, hi = int.from_bytes(a, "big"), int.from_bytes(b, "big")
                hi = min(hi, lo + 65535)
                if kind == b"cidrange":
                    if isinstance(c, int):
                        cids.update({x: c + x - lo for x in range(lo, hi + 1)})
                elif isinstance(c, list):
                    uni.update({lo + i: _uni(x) for i, x in enumerate(c) if isinstance(x, bytes) and lo + i <= hi})
                elif isinstance(c, bytes) and c:
                    base = int.from_bytes(c, "big")
                    for x in range(lo, hi + 1):
                        try:
                            uni[x] = _uni((base + x - lo).to_bytes(len(c), "big"))
                        except OverflowError:
                            break
    return uni, lengths, cids


# ---------------------------------------------------------------- the PDF's own


def style_of(name: str, flags: int = 0) -> tuple[str, bool, bool]:
    """(sans | serif | mono, bold, italic) by a font's name and flags."""
    n = _SUBSET.sub("", name).lstrip("/").lower()
    bold = bool(re.search(r"bold|black|heavy|semibd|demi|-bd|,bd|medium\b", n)) or bool(flags & (1 << 18))
    italic = bool(re.search(r"ital|obli|slant|-it\b", n)) or bool(flags & (1 << 6))
    if flags & 1 or re.search(r"mono|courier|consol|menlo|code|typewriter|cmtt", n):
        family = "mono"
    elif re.search(r"sans|arial|helvet|calibri|verdana|tahoma|segoe|roboto|inter|aptos|gothic|open|lato|gill|frutiger|univers|myriad", n):
        family = "sans"
    elif flags & 2 or re.search(r"times|serif|georgia|garamond|cambria|roman|minion|palatino|book|baskerville|caslon|^cm[a-z]+\d|^nimbusrom|^lmroman|charter|merriweather|century", n):
        family = "serif"
    else:
        family = "sans"
    return family, bold, italic


def nearest(name: str, family: str) -> str:
    """Which of ours looks most like the PDF's."""
    n = name.lower()
    if re.search(r"dejavuserif|bitstreamveraserif", n):
        return "wide-serif"
    if re.search(r"dejavusans(?!mono)|verdana|veras|tahoma", n):
        return "wide"
    return family


class PdfFont:
    """A font as the page's instructions use it."""

    def __init__(self, d: DictionaryObject) -> None:
        self.dict = d
        self.kind = str(d.get("/Subtype", ""))
        self.base = str(d.get("/BaseFont", "") or "")
        self.subset = bool(_SUBSET.match(self.base))
        self.wide = self.kind == "/Type0"
        # Written downwards: read, but not changed.
        self.vertical = False
        self.bytes = 2 if self.wide else 1
        self.known = True
        self.scale = 0.001
        self.uni: dict[int, str] = {}
        self.widths: dict[int, float] = {}
        self.default = 0.0
        self.seen: set[int] = set()
        self.cids: dict[int, int] = {}
        top = d
        if self.wide:
            kids = _obj(d.get("/DescendantFonts"))
            top = _obj(kids[0]) if kids else d
            self._wide(top)
        else:
            self._narrow()
        fd = _obj(top.get("/FontDescriptor")) or {}
        flags = int(_obj(fd.get("/Flags", 0)) or 0)
        self.family, self.bold, self.italic = style_of(self.base, flags)
        self.embedded = any(k in fd for k in ("/FontFile", "/FontFile2", "/FontFile3"))
        up, down = float(_obj(fd.get("/Ascent", 0)) or 0), float(_obj(fd.get("/Descent", 0)) or 0)
        self.ascent = up / 1000 if 300 < up < 1500 else 0.9
        self.descent = -abs(down) / 1000 if 50 < abs(down) < 600 else -0.22
        tu = _obj(d.get("/ToUnicode"))
        if isinstance(tu, StreamObject):
            try:
                uni, lengths, _ = parse_cmap(tu.get_data())
                self.uni.update({k: v for k, v in uni.items() if v})
            except Exception:  # noqa: BLE001 — a broken map is the same as none
                pass
        if not isinstance(self.uni, _Same):
            # The one sign for "fi" is two letters to whoever reads or types.
            self.uni = {k: unicodedata.normalize("NFKC", v) if any("\ufb00" <= c <= "\ufb06" for c in v) else v for k, v in self.uni.items()}
        self._back: dict[str, int] | None = None
        self.joined: list[str] = []

    def _wide(self, kid: DictionaryObject) -> None:
        enc = _obj(self.dict.get("/Encoding"))
        if isinstance(enc, StreamObject):
            try:
                _, lengths, self.cids = parse_cmap(enc.get_data())
            except Exception:  # noqa: BLE001
                lengths = {0}
            if len(lengths) == 1 and lengths <= {1, 2}:
                self.bytes = lengths.pop()
            else:
                self.known = False
        else:
            name = str(enc or "")
            self.vertical = name.endswith("-V")
            # The other named ones mix one and two bytes.
            self.known = name.startswith("/Identity") or "UCS2" in name or "UTF16" in name
            if "UCS2" in name or "UTF16" in name:
                self.uni = _Same()
        self.default = float(_obj(kid.get("/DW", 1000)) or 0) * 0.001
        w = _obj(kid.get("/W")) or []
        i, by_cid = 0, {}
        while i < len(w):
            first = int(_obj(w[i]))
            nxt = _obj(w[i + 1]) if i + 1 < len(w) else None
            if isinstance(nxt, list):
                by_cid.update({first + k: float(_obj(x)) * 0.001 for k, x in enumerate(nxt)})
                i += 2
            elif i + 2 < len(w):
                v = float(_obj(w[i + 2])) * 0.001
                by_cid.update({c: v for c in range(first, min(int(nxt), first + 65535) + 1)})
                i += 3
            else:
                break
        self.widths = {code: by_cid[cid] for code, cid in self.cids.items() if cid in by_cid} if self.cids else by_cid

    def _narrow(self) -> None:
        d = self.dict
        enc = _obj(d.get("/Encoding"))
        base = enc if isinstance(enc, NameObject) else (enc.get("/BaseEncoding") if isinstance(enc, DictionaryObject) else None)
        n = self.base.lower()
        if base is None:
            base = "/Symbol" if "symbol" in n else "/ZapfDingbats" if "dingbat" in n else "/WinAnsiEncoding" if self.kind == "/TrueType" else "/StandardEncoding"
        table = charset_encoding.get(str(base)) or charset_encoding["/StandardEncoding"]
        self.uni = {i: c for i, c in enumerate(table[:256]) if c and c != "\x00"}
        if isinstance(enc, DictionaryObject):
            at = 0
            for x in _obj(enc.get("/Differences")) or []:
                x = _obj(x)
                if isinstance(x, (int, float)):
                    at = int(x)
                else:
                    ch = _glyph_text(str(x))
                    if ch:
                        self.uni[at] = ch
                    else:
                        self.uni.pop(at, None)
                    at += 1
        if self.kind == "/Type3":
            m = _obj(d.get("/FontMatrix")) or [0.001]
            self.scale = abs(float(_obj(m[0]))) or 0.001
        fd = _obj(d.get("/FontDescriptor")) or {}
        self.default = float(_obj(fd.get("/MissingWidth", 0)) or 0) * self.scale
        ws = _obj(d.get("/Widths"))
        if ws:
            first = int(_obj(d.get("/FirstChar", 0)) or 0)
            self.widths = {first + i: float(_obj(x) or 0) * self.scale for i, x in enumerate(ws)}
        elif self.kind != "/Type3":
            # One of the fourteen every reader has: Liberation has their measures.
            own = own_font(*style_of(self.base))
            self.widths = {c: own.width(u) for c, u in self.uni.items()}

    def codes(self, data: bytes) -> list[int]:
        if self.bytes == 1:
            return list(data)
        return [int.from_bytes(data[i : i + 2], "big") for i in range(0, len(data) - 1, 2)]

    def width(self, code: int) -> float:
        return self.widths.get(code, self.default)

    def text(self, code: int) -> str:
        return self.uni.get(code, "")

    def code_for(self, ch: str) -> int | None:
        """The code that draws ``ch`` with this font, if it surely can."""
        if self._back is None:
            back: dict[str, int] = {}
            if self.known and not self.vertical and not isinstance(self.uni, _Same):
                mapped = isinstance(_obj(self.dict.get("/ToUnicode")), StreamObject)
                for code, u in self.uni.items():
                    # Two or three together are letters joined in one shape, as fi often is.
                    if not 1 <= len(u) <= 3:
                        continue
                    # A cut-down font has the letters it was cut down to: those its map
                    # names, or those that were used.
                    sure = code in self.seen or (not self.subset and not self.wide and self.kind != "/Type3") or (mapped and (self.wide or self.widths.get(code, 0) > 0) and self.kind != "/Type3")
                    if sure and (u not in back or code in self.seen):
                        back[u] = code
            self._back = back
            self.joined = sorted((u for u in back if len(u) > 1), key=len, reverse=True)
        return self._back.get(ch)

    def join(self, text: str, at: int) -> str:
        """The joined letters this font has for what begins at ``at``, or that one letter."""
        self.code_for("")
        return next((u for u in self.joined if text.startswith(u, at)), text[at])

    def saw(self, codes: set[int]) -> None:
        if not codes <= self.seen:
            self.seen |= codes
            self._back = None


class _Same(dict):
    """Codes that are the letters themselves."""

    def get(self, code: int, default: str = "") -> str:  # type: ignore[override]
        return chr(code) if code else default

    def update(self, *_a: Any) -> None:  # type: ignore[override]
        pass


def _glyph_text(name: str) -> str:
    if name in adobe_glyphs:
        return adobe_glyphs[name]
    n = name.lstrip("/").split(".")[0]
    if "/" + n in adobe_glyphs:
        return adobe_glyphs["/" + n]
    m = re.fullmatch(r"uni([0-9A-Fa-f]{4})|u([0-9A-Fa-f]{4,6})", n)
    return chr(int(m.group(1) or m.group(2), 16)) if m else ""


# ---------------------------------------------------------------- ours

_FILES = {
    "sans": ("LiberationSans", ("Regular", "Bold", "Italic", "BoldItalic")),
    "serif": ("LiberationSerif", ("Regular", "Bold", "Italic", "BoldItalic")),
    "mono": ("LiberationMono", ("Regular", "Bold", "Italic", "BoldItalic")),
    "wide": ("DejaVuSans", ("", "Bold", "", "Bold")),
    "wide-serif": ("DejaVuSerif", ("", "Bold", "", "Bold")),
}


@lru_cache(maxsize=16)
def _load(path: str, index: int = 0):  # noqa: ANN202
    from fontTools.ttLib import TTFont

    f = TTFont(path, fontNumber=index, lazy=True)
    return f, f.getBestCmap(), f["hmtx"], f["head"].unitsPerEm


@lru_cache(maxsize=32)
def own_font(family: str, bold: bool = False, italic: bool = False) -> "Face":
    if family == "cjk":
        return Face(str(next(iter(sorted(CJK.glob(f"NotoSansCJK-{'Bold' if bold else 'Regular'}.tt?"))), "")), family)
    stem, kinds = _FILES.get(family, _FILES["sans"])
    kind = kinds[bold + 2 * italic]
    for d in FONT_DIRS:
        p = d / (f"{stem}-{kind}.ttf" if kind else f"{stem}.ttf")
        if p.exists():
            return Face(str(p), family)
    raise FileNotFoundError(f"no font for {family}")


class Face:
    """A font file of ours."""

    def __init__(self, path: str, family: str) -> None:
        self.path, self.family = path, family
        self.font, self.cmap, self.hmtx, self.upm = _load(path)
        hhea = self.font["hhea"]
        self.ascent, self.descent = hhea.ascent / self.upm, hhea.descent / self.upm

    def has(self, ch: str) -> bool:
        return ord(ch) in self.cmap

    def width(self, ch: str) -> float:
        g = self.cmap.get(ord(ch)) if len(ch) == 1 else None
        return self.hmtx[g][0] / self.upm if g else 0.5


def face_for(ch: str, family: str, bold: bool, italic: bool) -> Face:
    """Ours for one letter: the kind asked for, or one that has it."""
    first = own_font(family, bold, italic)
    if first.has(ch):
        return first
    for other in ("wide", "cjk"):
        try:
            f = own_font(other, bold, italic)
        except Exception:  # noqa: BLE001 — not on this computer
            continue
        if f.has(ch):
            return f
    return first


class Embedder:
    """Puts our fonts in a document, each once, with the letters that were used."""

    def __init__(self, writer: Any) -> None:
        self.writer = writer
        self.used: dict[str, tuple[Face, dict[str, int], DictionaryObject, Any]] = {}

    def ref(self, face: Face) -> Any:
        if face.path not in self.used:
            d = DictionaryObject()
            self.used[face.path] = (face, {}, d, self.writer._add_object(d))
        return self.used[face.path][3]

    def encode(self, face: Face, text: str) -> str:
        """``text`` as the hex of a PDF string in this font."""
        self.ref(face)
        glyphs = self.used[face.path][1]
        out = []
        for ch in text:
            name = face.cmap.get(ord(ch))
            gid = face.font.getGlyphID(name) if name else 0
            if gid:
                glyphs[ch] = gid
            out.append(f"{gid:04X}")
        return "<" + "".join(out) + ">"

    def finish(self) -> None:
        """Writes the fonts, when every letter is known."""
        for face, glyphs, d, _ in self.used.values():
            self._write(face, glyphs, d)
        self.used.clear()

    def _write(self, face: Face, glyphs: dict[str, int], d: DictionaryObject) -> None:
        from fontTools import subset
        from fontTools.ttLib import TTFont

        f = TTFont(face.path, fontNumber=0, lazy=False)
        opts = subset.Options(retain_gids=True, glyph_names=False, notdef_outline=True, layout_features=[], hinting=False, name_IDs=[], drop_tables=["GSUB", "GPOS", "GDEF", "DSIG", "kern", "FFTM"])
        s = subset.Subsetter(opts)
        s.populate(unicodes=[ord(c) for c in glyphs] or [32])
        s.subset(f)
        buf = io.BytesIO()
        f.save(buf)
        file = StreamObject()
        cff = "CFF " in f
        if cff:
            file._data = f.getTableData("CFF ")
            file[NameObject("/Subtype")] = NameObject("/CIDFontType0C")
        else:
            file._data = buf.getvalue()
            file[NameObject("/Length1")] = NumberObject(len(file._data))
        file = file.flate_encode()
        add = self.writer._add_object
        ps = Path(face.path).stem
        tag = "".join(chr(65 + (len(glyphs) * k + ord(c)) % 26) for k, c in enumerate((ps * 2)[:6], 1))
        name = NameObject(f"/{tag}+{ps}")
        k = 1000 / face.upm
        head = f["head"]
        fd = DictionaryObject({
            NameObject("/Type"): NameObject("/FontDescriptor"),
            NameObject("/FontName"): name,
            NameObject("/Flags"): NumberObject(4),
            NameObject("/FontBBox"): ArrayObject([NumberObject(round(v * k)) for v in (head.xMin, head.yMin, head.xMax, head.yMax)]),
            NameObject("/ItalicAngle"): NumberObject(-12 if "Italic" in ps else 0),
            NameObject("/Ascent"): NumberObject(round(face.ascent * 1000)),
            NameObject("/Descent"): NumberObject(round(face.descent * 1000)),
            NameObject("/CapHeight"): NumberObject(700),
            NameObject("/StemV"): NumberObject(120 if "Bold" in ps else 80),
            NameObject("/FontFile3" if cff else "/FontFile2"): add(file),
        })
        w = ArrayObject()
        for ch, gid in sorted(glyphs.items(), key=lambda x: x[1]):
            w.append(NumberObject(gid))
            w.append(ArrayObject([FloatObject(round(face.width(ch) * 1000, 1))]))
        kid = DictionaryObject({
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/CIDFontType0" if cff else "/CIDFontType2"),
            NameObject("/BaseFont"): name,
            NameObject("/CIDSystemInfo"): DictionaryObject({
                NameObject("/Registry"): ByteStringObject(b"Adobe"),
                NameObject("/Ordering"): ByteStringObject(b"Identity"),
                NameObject("/Supplement"): NumberObject(0),
            }),
            NameObject("/FontDescriptor"): add(fd),
            NameObject("/DW"): NumberObject(500),
            NameObject("/W"): w,
        })
        if not cff:
            kid[NameObject("/CIDToGIDMap")] = NameObject("/Identity")
        rows = [f"<{gid:04X}> <{ch.encode('utf-16-be').hex().upper()}>" for ch, gid in glyphs.items()]
        body = "".join(f"{len(rows[i:i + 100])} beginbfchar\n" + "\n".join(rows[i : i + 100]) + "\nendbfchar\n" for i in range(0, len(rows), 100))
        tu = StreamObject()
        tu._data = (
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /P-UCS def\n/CMapType 2 def\n"
            "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" + body + "endcmap\nend\nend\n"
        ).encode()
        d.update({
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type0"),
            NameObject("/BaseFont"): name,
            NameObject("/Encoding"): NameObject("/Identity-H"),
            NameObject("/DescendantFonts"): ArrayObject([add(kid)]),
            NameObject("/ToUnicode"): add(tu.flate_encode()),
        })
