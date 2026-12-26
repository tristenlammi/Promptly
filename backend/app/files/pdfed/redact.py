"""Blacking out: what lies under a box really goes.

Letters are taken out of the page's instructions, the pixels of pictures are
painted over, drawings inside the box are dropped, and so are marks, form
fields and links that touch it. What can't be taken apart that surely becomes
a picture of the page, blacked out (:func:`as_picture`). At the end
:func:`still_there` reads the page with another program to be sure.
"""
from __future__ import annotations

import io
import logging
from typing import Any

from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject

from .content import Page
from .edit import _raster, picture_object
from .fonts import _obj
from .geometry import apply, inside, inverse, nums, overlap

logger = logging.getLogger("promptly.files.pdf_edit")

Box = tuple[float, float, float, float]


def _area(b: Box) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def _shared(a: Box, b: Box) -> float:
    return _area((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))


def redact(page: Page, boxes: list[Box], words: set[str]) -> bool:
    """Takes out what lies under ``boxes``. False: this page has to become a picture."""
    lost = ""
    for g in page.glyphs:
        x0, y0, x1, y1 = g.box()
        # A touch of the room above or below a letter is not the letter.
        dx, dy = (x1 - x0) * 0.12, (y1 - y0) * 0.22
        core = (x0 + dx, y0 + dy, x1 - dx, y1 - dy)
        if any(overlap(core, b) for b in boxes):
            if not g.font.known:
                return False
            page.drop(g)
            lost += g.text
        elif lost and not lost.endswith(" "):
            lost += " "
    words.update(w for w in lost.split() if len(w) > 2)
    for p in page.pictures:
        hit = [b for b in boxes if overlap(p.box(), b)]
        if hit and not _blank(page, p, hit):
            return False
    for path in page.paths:
        s = page.streams[path.stream]
        for first, last, b, curved in path.subs:
            fat = (b[0] - 0.1, b[1] - 0.1, b[2] + 0.1, b[3] + 0.1)
            for r in boxes:
                if not overlap(fat, r):
                    continue
                part = _shared(fat, r) / max(_area(fat), 1e-6)
                if inside(b, r) or (curved and (part > 0.3 or (b[3] - b[1]) < 2 * (r[3] - r[1]))):
                    s.gone.update(range(first, last))
                    break
    _forget(page)
    return True


def _forget(page: Page) -> None:
    """Words kept beside the letters for reading aloud."""
    for s in page.streams:
        props = _obj(s.resources.get("/Properties")) or {}
        for i, (args, op) in enumerate(s.ops):
            if op not in (b"BDC", b"DP") or len(args) < 2 or i in s.gone:
                continue
            d = args[1] if isinstance(args[1], DictionaryObject) else _obj(props.get(args[1])) if args[0] != "/OC" else None
            if isinstance(d, DictionaryObject) and any(k in d for k in ("/ActualText", "/Alt", "/E")):
                s.swap[i] = [([args[0]], b"BMC" if op == b"BDC" else b"MP")]


def _blank(page: Page, p: Any, boxes: list[Box]) -> bool:
    """Paints over the pixels of a picture."""
    from PIL import ImageDraw

    if p.name is None:
        # Written into the page itself: these are small, so it goes as a whole.
        page.streams[p.stream].gone.add(p.op)
        return True
    if all(inside(p.box(), b) for b in boxes[:1]):
        page.streams[p.stream].gone.add(p.op)
        return True
    back = inverse(p.m)
    im = image_of(p.obj)
    if back is None or im is None:
        return False
    w, h = im.size
    draw = ImageDraw.Draw(im)
    masks = []
    for k in ("/SMask", "/Mask"):
        m = _obj(p.obj.get(k))
        if m is not None and not isinstance(m, list):
            mi = image_of(m)
            if mi is None:
                return False
            masks.append((k, mi.convert("L")))
    for b in boxes:
        pts = [apply(back, x, y) for x, y in ((b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3]))]
        draw.polygon([(x * w, (1 - y) * h) for x, y in pts], fill=0 if len(im.getbands()) == 1 else (0,) * len(im.getbands()))
        for _, mi in masks:
            ImageDraw.Draw(mi).polygon([(x * mi.width, (1 - y) * mi.height) for x, y in pts], fill=255)
    if _obj(p.obj.get("/ImageMask")):
        new = im.convert("L")
        ref = page.pdf._add_object(_raster(new.tobytes(), new.size, "/DeviceGray"))
    else:
        buf = io.BytesIO()
        im = im.convert("L") if im.mode in ("1", "L", "LA") else im.convert("RGB")
        im.save(buf, "PNG")
        ref = picture_object(page.pdf, buf.getvalue())
    for k, mi in masks:
        _obj(ref)[NameObject("/SMask")] = page.pdf._add_object(_raster(mi.tobytes(), mi.size, "/DeviceGray"))
    name = page.own_name(p.stream, "/XObject", "PfI", ref)
    page.streams[p.stream].swap[p.op] = [([NameObject(name)], b"Do")]
    return True


def image_of(x: Any) -> Any | None:
    """A PDF's picture as Pillow's, or None when it can't be read."""
    from pypdf.generic._image_xobject import _xobj_to_image

    try:
        bare = type(x)()
        bare.update({k: v for k, v in x.items() if k not in ("/SMask", "/Mask")})
        bare._data = x._data
        im = _xobj_to_image(bare)[2]
        if im is None:
            return None
        im.load()
        if im.mode == "P":
            im = im.convert("RGB")
        if im.mode == "CMYK":
            im = im.convert("RGB")
        return im if im.size == (int(_obj(x["/Width"])), int(_obj(x["/Height"]))) else None
    except Exception:  # noqa: BLE001 — pypdf and Pillow raise broadly
        logger.info("a picture in a PDF couldn't be read", exc_info=True)
        return None


def cover(boxes: list[Box]) -> bytes:
    """Black where the words were."""
    return ("q 0 g\n" + "\n".join(f"{nums(b[0], b[1], b[2] - b[0], b[3] - b[1])} re f" for b in boxes) + "\nQ").encode()


def drop_touching(page: Any, boxes: list[Box]) -> set[int]:
    """Marks, links and form fields under a box go too. Answers the fields that went."""
    annots = _obj(page.get("/Annots"))
    if not annots:
        return set()
    from .marks import drop_marks

    hit, fields = set(), set()
    for i, r in enumerate(list.__iter__(annots)):
        a = _obj(r)
        rect = _obj(a.get("/Rect")) if isinstance(a, DictionaryObject) else None
        if not rect:
            continue
        v = [float(_obj(x)) for x in rect]
        b = (min(v[0], v[2]), min(v[1], v[3]), max(v[0], v[2]), max(v[1], v[3]))
        if any(overlap(b, x) for x in boxes):
            hit.add(i)
            if a.get("/Subtype") == "/Widget":
                fields.add(getattr(r, "idnum", -1))
    drop_marks(page, hit)
    return fields


def still_there(data: bytes, page: int, boxes: list[Box]) -> bool:
    """Does another reader find words under the boxes?"""
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(data)
    try:
        t = doc[page].get_textpage()
        for i in range(t.count_chars()):
            ch = t.get_text_range(i, 1)
            if not ch.strip():
                continue
            left, bottom, right, top = t.get_charbox(i)
            mid = ((left + right) / 2, (bottom + top) / 2)
            if any(b[0] < mid[0] < b[2] and b[1] < mid[1] < b[3] for b in boxes):
                return True
        return False
    finally:
        doc.close()


def as_picture(data: bytes, index: int, page: Any, writer: Any, boxes: list[Box]) -> None:
    """Makes ``page`` a picture of itself, blacked out. ``data[index]`` is how it looked."""
    import pypdfium2 as pdfium
    from PIL import ImageDraw

    doc = pdfium.PdfDocument(data)
    try:
        src = doc[index]
        turn = src.get_rotation()
        src.set_rotation(0)
        x0, y0, x1, y1 = src.get_cropbox()
        scale = min(200 / 72, 5000 / max(x1 - x0, y1 - y0, 1))
        im = src.render(scale=scale, may_draw_forms=False, draw_annots=False).to_pil().convert("RGB")
        src.set_rotation(turn)
    finally:
        doc.close()
    d = ImageDraw.Draw(im)
    kx, ky = im.width / (x1 - x0), im.height / (y1 - y0)
    for b in boxes:
        d.rectangle(((b[0] - x0) * kx, (y1 - b[3]) * ky, (b[2] - x0) * kx, (y1 - b[1]) * ky), fill="black")
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=88)
    ref = picture_object(writer, buf.getvalue())
    from pypdf.generic import StreamObject

    s = StreamObject()
    s._data = f"q {nums(x1 - x0, 0, 0, y1 - y0, x0, y0)} cm /P Do Q".encode()
    page[NameObject("/Contents")] = writer._add_object(s.flate_encode())
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): DictionaryObject({NameObject("/P"): ref})})


def clean_document(writer: Any, words: set[str], fields: set[int]) -> None:
    """Places outside the pages where the words may be kept as well."""
    from pypdf.generic import TextStringObject

    root = writer.root_object
    for k in ("/StructTreeRoot", "/MarkInfo", "/Metadata", "/PieceInfo"):
        if k in root:
            del root[NameObject(k)]
    _unlist(writer)
    for p in writer.pages:
        for k in ("/Thumb", "/PieceInfo", "/Metadata", "/StructParents"):
            if k in p:
                del p[NameObject(k)]
    info = _obj(getattr(writer, "_info", None))
    if isinstance(info, DictionaryObject):
        for k in list(info):
            if k not in ("/CreationDate", "/ModDate", "/Producer", "/Creator"):
                del info[NameObject(k)]
    seen: set[int] = set()

    def titles(item: Any) -> None:
        while isinstance(item, DictionaryObject) and id(item) not in seen and len(seen) < 50_000:
            seen.add(id(item))
            t = str(_obj(item.get("/Title")) or "")
            if any(w in t for w in words):
                item[NameObject("/Title")] = TextStringObject("Blacked out")
            titles(_obj(item.get("/First")))
            item = _obj(item.get("/Next"))

    titles(_obj((_obj(root.get("/Outlines")) or DictionaryObject()).get("/First")))
    if fields:
        drop_fields(writer, fields)


def _unlist(writer: Any) -> None:
    """Pages often share one list of pictures, also of those they don't draw. A page that lists
    what another had blacked out would keep it in the file."""
    from pypdf.generic import StreamObject

    from .content import _DRAWS

    def names(res: Any, depth: int = 0) -> set[str]:
        out: set[str] = set()
        for x in (_obj(res.get("/XObject")) or {}).values():
            x = _obj(x)
            if isinstance(x, StreamObject) and x.get("/Subtype") == "/Form" and "/Resources" not in x and depth < 4:
                out |= {"/" + n.decode("latin-1") for n in _DRAWS.findall(x.get_data())}
        return out

    for p in writer.pages:
        res = _obj(p.get("/Resources"))
        had = _obj(res.get("/XObject")) if isinstance(res, DictionaryObject) else None
        if not had:
            continue
        c = p.get_contents()
        used = names(res) | ({"/" + n.decode("latin-1") for n in _DRAWS.findall(c.get_data())} if c is not None else set())
        if all(k in used for k in had):
            continue
        res = DictionaryObject(res)
        res[NameObject("/XObject")] = DictionaryObject({NameObject(k): dict.__getitem__(had, k) for k in had if k in used})
        p[NameObject("/Resources")] = res


def drop_fields(writer: Any, widgets: set[int]) -> None:
    """Takes form fields out of the form whose places on the pages have gone."""
    form = _obj(writer.root_object.get("/AcroForm"))
    if not isinstance(form, DictionaryObject):
        return

    def left(ref: Any, depth: int = 0) -> bool:
        if getattr(ref, "idnum", None) in widgets:
            return False
        d = _obj(ref)
        kids = _obj(d.get("/Kids")) if isinstance(d, DictionaryObject) else None
        if not kids or depth > 20:
            return isinstance(d, DictionaryObject)
        kept = [k for k in list.__iter__(kids) if left(k, depth + 1)]
        d[NameObject("/Kids")] = ArrayObject(kept)
        return bool(kept)

    form[NameObject("/Fields")] = ArrayObject([f for f in list.__iter__(_obj(form.get("/Fields")) or ArrayObject()) if left(f)])
    if "/XFA" in form:
        del form[NameObject("/XFA")]


__all__ = ["NumberObject", "as_picture", "clean_document", "cover", "drop_fields", "drop_touching", "image_of", "redact", "still_there"]
