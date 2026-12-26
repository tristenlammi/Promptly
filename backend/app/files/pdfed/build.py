"""A whole document from the editor's plan, and what the editor asks about a page.

The plan is always about the PDF as it was opened::

    {"pages": [{"from": "base", "index": 0, "turn": 90,
                "words": [...], "pictures": [...], "drop": [3], "marks": [...],
                "redact": [[x0, y0, x1, y1]...], "fields": [...], "read": [...]}, ...],
     "shrink": "light" | "strong" | null, "flatten": false, "password": null}

``from`` names another document of ``sources``, or ``blank`` with a ``size``.
Boxes are in the page's own coordinates. A document whose pages stay as they
are keeps everything else it has: bookmarks, links, forms.
"""
from __future__ import annotations

import io
from typing import Any

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, NameObject, NumberObject

from . import PdfEdError
from .blocks import read_blocks
from .content import read_page
from .edit import change_pictures, change_words, describe
from .finish import add_fields, needs_reading, shrink, words_under
from .fonts import Embedder, _obj
from .marks import MarkWriter, drop_marks, flatten, read_marks
from .redact import as_picture, clean_document, cover, drop_fields, drop_touching, redact, still_there

MAX_PAGES = 5000


def open_pdf(data: bytes, password: str | None = None) -> PdfReader:
    try:
        r = PdfReader(io.BytesIO(data), strict=False)
        if r.is_encrypted and not r.decrypt(password or ""):
            raise PdfEdError("This PDF has a password.")
        len(r.pages)
        return r
    except PdfEdError:
        raise
    except Exception as e:  # noqa: BLE001 — pypdf raises broadly
        raise PdfEdError("That PDF couldn't be read.") from e


def _one(data: bytes, index: int, password: str | None) -> tuple[PdfWriter, Any]:
    r = open_pdf(data, password)
    if not 0 <= index < len(r.pages):
        raise PdfEdError("That page isn't there.")
    w = PdfWriter()
    return w, w.add_page(r.pages[index])


def page_words(data: bytes, index: int, password: str | None = None) -> dict:
    """What can be clicked on a page: its paragraphs, pictures and marks."""
    w, page = _one(data, index, password)
    marks = read_marks(page)
    p = read_page(page, w)
    out = describe(p, read_blocks(p))
    out["marks"] = marks
    out["scan"] = needs_reading(page, w)
    return out


def preview(data: bytes, plan: dict, files: dict[str, bytes], password: str | None = None) -> tuple[bytes, dict[int, list[float]]]:
    """One page with its changed words and pictures and without the marks that were taken
    away, for the editor to show. New marks are drawn there.
    Also says where the changed words lie now."""
    w, page = _one(data, int(plan.get("index") or 0), password)
    fonts = Embedder(w)
    drop_marks(page, {int(i) for i in plan.get("drop") or []})
    boxes: dict[int, list[float]] = {}
    _change(page, w, plan, files, fonts, boxes)
    fonts.finish()
    return _bytes(w), boxes


def _change(page: Any, w: PdfWriter, plan: dict, files: dict[str, bytes], fonts: Embedder, boxes: dict[int, list[float]] | None = None) -> None:
    words, pics = plan.get("words") or [], plan.get("pictures") or []
    if not words and not pics:
        return
    p = read_page(page, w)
    after = change_pictures(p, pics, files) + b"\n" + change_words(p, read_blocks(p), words, fonts, boxes)
    p.write(after)


def _bytes(w: PdfWriter) -> bytes:
    _sweep(w)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def _sweep(w: PdfWriter) -> None:
    """Forgets everything nothing leads to: what was taken out must not travel along."""
    seen: set[int] = set()
    todo: list[Any] = [w.root_object.indirect_reference, getattr(w, "_info_obj", None), getattr(w, "_info", None), getattr(w, "_ID", None)]
    todo = [t for t in todo if t is not None]
    while todo:
        o = todo.pop()
        if isinstance(o, IndirectObject):
            if o.pdf is not w or o.idnum in seen:
                continue
            seen.add(o.idnum)
            o = w._objects[o.idnum - 1] if o.idnum <= len(w._objects) else None
        ref = getattr(o, "indirect_reference", None)
        if ref is not None and ref.pdf is w:
            seen.add(ref.idnum)
        if isinstance(o, dict):
            todo += [v for v in dict.values(o) if isinstance(v, (IndirectObject, dict, list))]
        elif isinstance(o, list):
            todo += [v for v in list.__iter__(o) if isinstance(v, (IndirectObject, dict, list))]
    keep = getattr(w, "_encrypt_entry", None)
    for i, o in enumerate(w._objects):
        if o is not None and i + 1 not in seen and o is not keep:
            w._objects[i] = None


def _turn(page: Any, by: int) -> None:
    if by % 360:
        page[NameObject("/Rotate")] = NumberObject((int(_obj(page.get("/Rotate", 0)) or 0) + by) % 360)


def _widgets(page: Any) -> set[int]:
    return {r.idnum for r in list.__iter__(_obj(page.get("/Annots")) or ArrayObject()) if isinstance(r, IndirectObject) and (_obj(r) or {}).get("/Subtype") == "/Widget"}


def build(data: bytes, plan: dict, files: dict[str, bytes], sources: dict[str, bytes], *, author: str = "", password: str | None = None) -> bytes:
    base = open_pdf(data, password)
    todo = plan.get("pages")
    if not isinstance(todo, list) or not todo:
        raise PdfEdError("A PDF needs at least one page.")
    if len(todo) > MAX_PAGES:
        raise PdfEdError("That is more pages than a PDF can have here.")
    w = PdfWriter(clone_from=base)
    own = list(w.pages)
    readers: dict[str, PdfReader] = {}
    pages: list[Any] = []
    used: set[int] = set()
    foreign: list[Any] = []
    for p in todo:
        src, i = str(p.get("from") or "base"), int(p.get("index") or 0)
        if src == "blank":
            size = p.get("size") or [595.28, 841.89]
            page = w.add_blank_page(min(14400, max(9, float(size[0]))), min(14400, max(9, float(size[1]))))
        elif src == "base":
            if not 0 <= i < len(own):
                raise PdfEdError("One of the pages isn't in the PDF any more.")
            if i in used:
                # The same page once more has to be a page of its own.
                page = w.add_page(base.pages[i])
                foreign.append(page)
            else:
                page = own[i]
                used.add(i)
        else:
            if src not in sources:
                raise PdfEdError("One of the documents to add is missing.")
            r = readers.get(src) or readers.setdefault(src, open_pdf(sources[src]))
            if not 0 <= i < len(r.pages):
                raise PdfEdError("One of the pages to add isn't there.")
            page = w.add_page(r.pages[i])
            foreign.append(page)
        pages.append(page)

    fonts = Embedder(w)
    marks = MarkWriter(w, fonts, files, author)
    words: set[str] = set()
    fields: set[int] = set()
    pictures: list[tuple[int, list]] = []
    black: list[tuple[int, list]] = []
    for n, (p, page) in enumerate(zip(todo, pages)):
        drop_marks(page, {int(i) for i in p.get("drop") or []})
        _change(page, w, p, files, fonts)
        if p.get("read"):
            words_under(page, w, p["read"], fonts)
        boxes = [(min(b[0], b[2]), min(b[1], b[3]), max(b[0], b[2]), max(b[1], b[3])) for b in ([float(v) for v in x] for x in p.get("redact") or []) if len(b) == 4]
        if boxes:
            fields |= drop_touching(page, boxes)
            c = read_page(page, w)
            if redact(c, boxes, words):
                c.write(cover(boxes))
            else:
                pictures.append((n, boxes))
            black.append((n, boxes))
        for m in p.get("marks") or []:
            try:
                marks.add(page, m)
            except (KeyError, TypeError, ValueError, IndexError) as e:
                raise PdfEdError("One of the marks couldn't be saved.") from e
        add_fields(page, w, p.get("fields") or [])
        _turn(page, int(p.get("turn") or 0))

    # Pages that were taken out leave nothing behind, also where a bookmark still leads to them.
    for i, page in enumerate(own):
        if i not in used:
            fields |= _widgets(page)
            for k in list(page):
                if k not in ("/Type", "/MediaBox", "/Parent"):
                    del page[NameObject(k)]
    _order(w, pages)
    if fields:
        drop_fields(w, fields)
    _adopt_fields(w, foreign)
    fonts.finish()

    if black:
        clean_document(w, words, set())
        # As it looks now, for the pages that become pictures, and to look for what is left.
        for _ in range(2):
            now = _bytes(w)
            for n, boxes in black:
                if (n, boxes) not in pictures and still_there(now, n, boxes):
                    pictures.append((n, boxes))
            if not pictures:
                break
            for n, boxes in pictures:
                as_picture(now, n, pages[n], w, boxes)
            pictures = []
    if plan.get("flatten"):
        for page in pages:
            flatten(page, w)
        w.root_object.pop("/AcroForm", None)
    if plan.get("shrink"):
        shrink(w, str(plan["shrink"]))
        w.compress_identical_objects(remove_duplicates=True, remove_unreferenced=True)
    if plan.get("password"):
        _sweep(w)
        w.encrypt(str(plan["password"])[:127], algorithm="AES-256")
        buf = io.BytesIO()
        w.write(buf)
        return buf.getvalue()
    return _bytes(w)


def _order(w: PdfWriter, pages: list[Any]) -> None:
    root = _obj(w.root_object["/Pages"])
    had = _obj(root.get("/Kids"))
    refs = [p.indirect_reference for p in pages]
    flat = len(had) == len(refs) and all(getattr(a, "idnum", None) == b.idnum for a, b in zip(list.__iter__(had), refs))
    if flat:
        return
    w._flatten()  # what pages take from those above them becomes their own
    for p in pages:
        p[NameObject("/Parent")] = root.indirect_reference
    root[NameObject("/Kids")] = ArrayObject(refs)
    root[NameObject("/Count")] = NumberObject(len(refs))
    w.flattened_pages = list(pages)


def _adopt_fields(w: PdfWriter, pages: list[Any]) -> None:
    """Fields on pages from elsewhere join the form."""
    tops: dict[int, Any] = {}
    for p in pages:
        for i in _widgets(p):
            ref = w._objects[i - 1].indirect_reference
            for _ in range(20):
                up = _obj(ref).raw_get("/Parent") if "/Parent" in _obj(ref) else None
                if not isinstance(up, IndirectObject):
                    break
                ref = up
            tops[ref.idnum] = ref
    if not tops:
        return
    form = _obj(w.root_object.get("/AcroForm"))
    if not isinstance(form, DictionaryObject):
        form = DictionaryObject({NameObject("/Fields"): ArrayObject()})
        w.root_object[NameObject("/AcroForm")] = w._add_object(form)
    had = _obj(form.get("/Fields"))
    if had is None:
        had = ArrayObject()
    form[NameObject("/Fields")] = had
    names = {str(_obj(_obj(f).get("/T")) or "") for f in had}
    known = {getattr(f, "idnum", None) for f in list.__iter__(had)}
    from pypdf.generic import TextStringObject

    for i, ref in tops.items():
        if i in known:
            continue
        d = _obj(ref)
        t = str(_obj(d.get("/T")) or "Field")
        name, n = t, 2
        while name in names:
            name, n = f"{t} {n}", n + 1
        names.add(name)
        d[NameObject("/T")] = TextStringObject(name)
        had.append(ref)
