"""The PDF editor's engine: words change in place and nothing else does, marks
come back as they were, blacked-out things are gone from the file, and pages
can be put together from several documents."""
from __future__ import annotations

import io

import pypdfium2 as pdfium
import pytest
from PIL import Image, ImageChops, ImageDraw
from pypdf import PdfReader, PdfWriter
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

from app.files.pdfed import PdfEdError
from app.files.pdfed.build import build, page_words, preview


def _simple(*pages: list[tuple[float, float, str]], size=(400, 300), font=("Helvetica", 12)) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=size)
    for lines in pages:
        c.setFont(*font)
        for x, y, t in lines:
            c.drawString(x, y, t)
        c.showPage()
    c.save()
    return buf.getvalue()


def _styled(html: str) -> bytes:
    from weasyprint import HTML

    return HTML(string=f"<style>@page{{size:400pt 300pt;margin:30pt}}body{{font:11pt 'Liberation Serif'}}</style>{html}").write_pdf()


def _text(data: bytes, page: int = 0) -> str:
    doc = pdfium.PdfDocument(data)
    try:
        return doc[page].get_textpage().get_text_bounded().replace("\r\n", "\n")
    finally:
        doc.close()


def _look(data: bytes, page: int = 0, scale: float = 2) -> Image.Image:
    doc = pdfium.PdfDocument(data)
    try:
        return doc[page].render(scale=scale).to_pil().convert("RGB")
    finally:
        doc.close()


def _everything(data: bytes) -> bytes:
    """Every object of the file, unpacked."""
    r = PdfReader(io.BytesIO(data))
    out = b""
    for i in range(1, r.trailer["/Size"]):
        try:
            o = r.get_object(i)
        except Exception:  # noqa: BLE001 — free places
            continue
        if o is None:
            continue
        out += repr(o).encode()
        if hasattr(o, "get_data") and o.get("/Subtype") != "/Image":
            out += o.get_data()
    return out


def _page(**kw) -> dict:
    return {"pages": [{"index": 0, **kw}]}


# ---------------------------------------------------------------- words


def test_a_changed_line_leaves_every_other_pixel_alone():
    data = _simple([(40, 240, "Invoice number 1044"), (40, 200, "Total: 120 dollars"), (40, 160, "Thank you")])
    blocks = page_words(data, 0)["blocks"]
    total = next(b for b in blocks if "Total" in b["text"])
    out = build(data, _page(words=[{"n": total["n"], "text": "Total: 95 dollars and 50 cents"}]), {}, {})
    assert "Total: 95 dollars and 50 cents" in _text(out) and "120" not in _text(out)
    box = ImageChops.difference(_look(data), _look(out)).getbbox()
    top, bottom = (300 - total["box"][3]) * 2 - 2, (300 - total["box"][1]) * 2 + 2
    assert box and box[1] >= top and box[3] <= bottom
    # The same font does it: none was added.
    fonts = PdfReader(io.BytesIO(out)).pages[0]["/Resources"]["/Font"]
    assert {str(f.get_object()["/BaseFont"]) for f in fonts.values()} == {"/Helvetica"}


def test_a_paragraph_is_one_block_and_wraps_again():
    words = "The office will be closed from Monday until further notice, so please send your forms by post before the end of the month and not later."
    data = _styled(f"<h2>Notice</h2><p>{words}</p><p>Another one.</p>")
    b = page_words(data, 0)["blocks"]
    assert [x["text"] for x in b] == ["Notice", words, "Another one."] and len(b[1]["lines"]) > 1
    longer = words.replace("Monday", "the first Monday of the new year")
    one, boxes = preview(data, {"index": 0, "words": [{"n": 1, "text": longer}]}, {})
    assert longer in " ".join(_text(one).split())
    # Not wider than it was.
    assert boxes[1][2] <= b[1]["box"][2] + 2


def test_a_bold_word_stays_bold_when_the_line_changes():
    data = _styled("<p>We <b>must</b> have it today.</p>")
    out = build(data, _page(words=[{"n": 0, "text": "We must have it tomorrow today."}]), {}, {})
    p = page_words(out, 0)
    assert " ".join(p["blocks"][0]["text"].split()) == "We must have it tomorrow today."
    names = {str(f.get_object()["/BaseFont"]) for f in PdfReader(io.BytesIO(out)).pages[0]["/Resources"]["/Font"].values()}
    assert any("Bold" in n for n in names)


def test_letters_the_font_lacks_come_from_another():
    data = _styled("<p>abc</p>")
    out = build(data, _page(words=[{"n": 0, "text": "Quartz 中 Ж"}]), {}, {})
    assert "Quartz 中 Ж" in _text(out)


def test_moving_recolouring_and_deleting_words():
    data = _simple([(40, 240, "Move me"), (40, 200, "Delete me")])
    n = {b["text"]: b for b in page_words(data, 0)["blocks"]}
    out = build(data, _page(words=[{"n": n["Move me"]["n"], "dx": 50, "dy": -100, "color": "#ff0000", "size": 24}, {"n": n["Delete me"]["n"], "delete": True}]), {}, {})
    (b,) = page_words(out, 0)["blocks"]
    assert b["text"] == "Move me" and b["color"] == "#ff0000" and b["size"] == pytest.approx(24, abs=0.1)
    assert b["box"][0] == pytest.approx(90, abs=1)


def test_words_in_a_shared_form_change_only_on_their_page():
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 300))
    c.beginForm("head")
    c.setFont("Helvetica", 12)
    c.drawString(40, 270, "Shared heading")
    c.endForm()
    for i in range(2):
        c.doForm("head")
        c.drawString(40, 100, f"Page {i + 1}")
        c.showPage()
    c.save()
    data = buf.getvalue()
    n = next(b["n"] for b in page_words(data, 0)["blocks"] if b["text"] == "Shared heading")
    out = build(data, {"pages": [{"index": 0, "words": [{"n": n, "text": "Heading one"}]}, {"index": 1}]}, {}, {})
    assert "Heading one" in _text(out, 0) and "Shared" not in _text(out, 0)
    assert "Shared heading" in _text(out, 1)


def _with_picture(color="teal") -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 300))
    c.drawImage(ImageReader(Image.new("RGB", (60, 40), color)), 50, 50, 120, 80)
    c.drawString(40, 250, "Beside a picture")
    c.showPage()
    c.save()
    return buf.getvalue()


def test_pictures_move_change_and_go():
    data = _with_picture()
    (pic,) = page_words(data, 0)["pictures"]
    assert pic["box"] == [50, 50, 170, 130]
    moved = build(data, _page(pictures=[{"n": 0, "box": [200, 100, 260, 140]}]), {}, {})
    assert page_words(moved, 0)["pictures"][0]["box"] == [200, 100, 260, 140]
    im = _look(moved)
    assert im.getpixel((460, 360)) == (0, 128, 128) and im.getpixel((200, 400)) == (255, 255, 255)
    new = io.BytesIO()
    Image.new("RGB", (30, 20), "red").save(new, "PNG")
    swapped = build(data, _page(pictures=[{"n": 0, "file": "p"}]), {"p": new.getvalue()}, {})
    assert _look(swapped).getpixel((200, 400)) == (255, 0, 0)
    gone = build(data, _page(pictures=[{"n": 0, "delete": True}]), {}, {})
    assert not page_words(gone, 0)["pictures"] and b"'/Subtype': '/Image'" not in _everything(gone)


# ---------------------------------------------------------------- marks


MARKS = [
    {"type": "highlight", "quads": [[40, 238, 120, 252]], "color": "#ffe14d", "opacity": 1},
    {"type": "underline", "quads": [[40, 198, 120, 212]], "color": "#d04030"},
    {"type": "ink", "paths": [[200, 100, 220, 120, 240, 100]], "width": 3, "color": "#2255cc"},
    {"type": "arrow", "from": [200, 60], "to": [260, 80], "width": 2, "color": "#d04030"},
    {"type": "rect", "box": [300, 60, 360, 100], "width": 2, "color": "#118844", "fill": "#ddffdd"},
    {"type": "ellipse", "box": [300, 120, 360, 160], "width": 2, "color": "#118844", "opacity": 0.5},
    {"type": "text", "box": [40, 60, 180, 100], "lines": ["Added words", "naïve 中"], "size": 14, "font": "serif", "color": "#aa2277"},
    {"type": "tick", "box": [200, 200, 220, 220], "color": "#118844"},
    {"type": "note", "at": [370, 280], "text": "Please check", "author": "Ann", "color": "#ffd24d", "replies": [{"author": "Bob", "text": "Done", "when": "2026-12-26T08:00:00+00:00"}]},
]


def test_marks_come_back_as_they_were_and_can_be_taken_away():
    data = _simple([(40, 240, "Hello there"), (40, 200, "Second line")])
    out = build(data, _page(marks=MARKS), {}, {}, author="Me")
    back = page_words(out, 0)["marks"]
    assert [m["type"] for m in back] == [m["type"] for m in MARKS]
    assert back[4]["box"] == MARKS[4]["box"] and back[6]["lines"] == ["Added words", "naïve 中"]
    assert back[8]["author"] == "Ann" and [r["text"] for r in back[8]["replies"]] == ["Done"] and back[0]["author"] == "Me"
    im = _look(out)
    assert im.getpixel((660, 440)) == (221, 255, 221)
    # Kept marks stay the same objects; dropping a note takes its answers along.
    kept = build(out, _page(drop=[back[8]["annot"], back[4]["annot"]]), {}, {})
    left = page_words(kept, 0)["marks"]
    assert [m["type"] for m in left] == [m["type"] for i, m in enumerate(MARKS) if i not in (4, 8)]
    assert b"Done" not in _everything(kept)


def test_a_signature_keeps_its_see_through_ground():
    sig = io.BytesIO()
    im = Image.new("RGBA", (100, 50), (0, 0, 0, 0))
    ImageDraw.Draw(im).rectangle((0, 0, 49, 49), fill=(0, 0, 200, 255))
    im.save(sig, "PNG")
    out = build(_simple([(40, 240, "Sign:")]), _page(marks=[{"type": "signature", "box": [100, 100, 200, 150], "file": "s"}]), {"s": sig.getvalue()}, {})
    look = _look(out)
    assert look.getpixel((250, 350)) == (0, 0, 200) and look.getpixel((370, 350)) == (255, 255, 255)
    flat = build(out, {"pages": [{"index": 0}], "flatten": True}, {}, {})
    assert "/Annots" not in PdfReader(io.BytesIO(flat)).pages[0] or not PdfReader(io.BytesIO(flat)).pages[0]["/Annots"]
    assert _look(flat).getpixel((250, 350)) == (0, 0, 200)


def test_marks_from_other_programs_can_be_picked_up():
    from pypdf.annotations import FreeText, Highlight, Line
    from pypdf.generic import ArrayObject, FloatObject

    w = PdfWriter(clone_from=PdfReader(io.BytesIO(_simple([(40, 240, "x")]))))
    w.add_annotation(0, Line(p1=(10, 10), p2=(60, 60), rect=(10, 10, 60, 60), text="l"))
    w.add_annotation(0, FreeText(text="typed", rect=(100, 100, 200, 130), font_size="14pt", font_color="ff0000"))
    q = ArrayObject([FloatObject(v) for v in (40, 250, 80, 250, 40, 238, 80, 238)])
    w.add_annotation(0, Highlight(rect=(40, 238, 80, 250), quad_points=q))
    buf = io.BytesIO()
    w.write(buf)
    m = page_words(buf.getvalue(), 0)["marks"]
    assert [x["type"] for x in m] == ["line", "text", "highlight"] and m[1]["text"] == "typed"


# ---------------------------------------------------------------- blacking out


def test_blacked_out_words_are_gone_from_the_file():
    data = _styled("<p>Name: <b>Ada Lovelace</b>, born 1815.</p><p>Public line.</p>")
    from pypdf.generic import NameObject, TextStringObject

    w = PdfWriter(clone_from=PdfReader(io.BytesIO(data)))
    w.add_metadata({"/Title": "About Ada Lovelace"})
    w.add_outline_item("Ada Lovelace", 0)
    w.pages[0][NameObject("/PieceInfo")] = TextStringObject("Lovelace")
    buf = io.BytesIO()
    w.write(buf)
    data = buf.getvalue()
    b = page_words(data, 0)["blocks"][0]
    y0, y1 = b["box"][1], b["box"][3]
    out = build(data, _page(redact=[[b["box"][0] + 32, y0, b["box"][0] + 102, y1]]), {}, {})
    text = _text(out)
    assert "Name:" in text and "1815" in text and "Public line." in text
    assert "Ada" not in text and "Lovelace" not in text
    everything = _everything(out)
    assert b"Lovelace" not in everything and b"Ada" not in everything
    assert _look(out).getpixel((int((b["box"][0] + 60) * 2), int((300 - (y0 + y1) / 2) * 2))) == (0, 0, 0)


def test_blacking_out_a_picture_changes_its_pixels():
    im = Image.new("RGB", (400, 300), "white")
    ImageDraw.Draw(im).rectangle((100, 100, 200, 150), fill=(250, 10, 10))
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 300))
    c.drawImage(ImageReader(im), 0, 0, 400, 300)
    c.showPage()
    c.save()
    out = build(buf.getvalue(), _page(redact=[[95, 145, 205, 205]]), {}, {})
    (pic,) = [i.image.convert("RGB") for i in PdfReader(io.BytesIO(out)).pages[0].images]
    assert pic.getpixel((150, 125)) == (0, 0, 0) and pic.getpixel((300, 250)) == (255, 255, 255)
    assert all(p != (250, 10, 10) for _, p in pic.getcolors(10_000))


def test_what_a_shared_form_said_is_gone_when_blacked_out():
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 300))
    c.beginForm("head")
    c.setFont("Helvetica", 12)
    c.drawString(40, 270, "Topsecret heading")
    c.endForm()
    for i in range(2):
        # The second page lists the form without drawing it.
        if i == 0:
            c.doForm("head")
        c.drawString(40, 100, f"Page {i + 1}")
        c.showPage()
    c.save()
    w = PdfWriter(clone_from=PdfReader(io.BytesIO(buf.getvalue())))
    from pypdf.generic import NameObject

    w.pages[1][NameObject("/Resources")] = w.pages[0]["/Resources"]
    buf = io.BytesIO()
    w.write(buf)
    out = build(buf.getvalue(), {"pages": [{"index": 0, "redact": [[30, 260, 200, 290]]}, {"index": 1}]}, {}, {})
    assert b"Topsecret" not in _everything(out) and "Page 1" in _text(out) and "Page 2" in _text(out, 1)


def test_blacking_out_takes_marks_and_fields_with_it():
    out = build(_simple([(40, 240, "x")]), _page(fields=[{"kind": "text", "box": [40, 100, 200, 120], "name": "Secret field"}], marks=[{"type": "text", "box": [40, 60, 180, 80], "lines": ["Hidden words"], "size": 12}]), {}, {})
    gone = build(out, _page(redact=[[30, 50, 210, 130]]), {}, {})
    everything = _everything(gone)
    assert b"Secret field" not in everything and b"Hidden words" not in everything
    assert not PdfReader(io.BytesIO(gone)).get_fields()


# ---------------------------------------------------------------- pages


def test_pages_are_ordered_turned_added_and_leave_nothing_behind():
    base = _simple([(40, 200, "One")], [(40, 200, "Two")], [(40, 200, "Three")])
    other = _simple([(40, 200, "Other A")], [(40, 200, "Other B")])
    plan = {"pages": [{"index": 2}, {"index": 0, "turn": 90}, {"from": "o", "index": 1}, {"index": 0}, {"from": "blank", "size": [200, 100]}]}
    out = build(base, plan, {}, {"o": other})
    r = PdfReader(io.BytesIO(out))
    assert [_text(out, i).strip() for i in range(4)] == ["Three", "One", "Other B", "One"]
    assert [p.rotation for p in r.pages] == [0, 90, 0, 0, 0] and float(r.pages[4].mediabox.width) == 200
    assert b"(Two)" not in _everything(out)


def test_bookmarks_and_forms_survive_a_save():
    data = build(_simple([(40, 200, "One")], [(40, 200, "Two")]), {"pages": [{"index": 0, "fields": [{"kind": "text", "box": [40, 100, 200, 120], "name": "Full name"}, {"kind": "check", "box": [40, 60, 56, 76], "name": "Agree"}]}, {"index": 1}]}, {}, {})
    w = PdfWriter(clone_from=PdfReader(io.BytesIO(data)))
    w.add_outline_item("Second", 1)
    buf = io.BytesIO()
    w.write(buf)
    out = build(buf.getvalue(), {"pages": [{"index": 1}, {"index": 0}]}, {}, {})
    r = PdfReader(io.BytesIO(out))
    assert set(r.get_fields()) == {"Full name", "Agree"}
    assert r.get_destination_page_number(r.outline[0]) == 0
    # A field whose page went goes too.
    assert not PdfReader(io.BytesIO(build(buf.getvalue(), {"pages": [{"index": 1}]}, {}, {}))).get_fields()


def test_an_empty_plan_and_missing_pages_are_refused():
    data = _simple([(40, 200, "One")])
    for plan in ({}, {"pages": []}, {"pages": [{"index": 4}]}, {"pages": [{"from": "nope", "index": 0}]}):
        with pytest.raises(PdfEdError):
            build(data, plan, {}, {})


# ---------------------------------------------------------------- finishing


def test_shrinking_makes_large_pictures_smaller():
    im = Image.effect_noise((1600, 1200), 60).convert("RGB")
    png = io.BytesIO()
    im.save(png, "PNG")
    data = build(_simple([(40, 280, "Photo")]), _page(marks=[{"type": "picture", "box": [50, 50, 250, 200], "file": "p"}]), {"p": png.getvalue()}, {})
    data = build(data, {"pages": [{"index": 0}], "flatten": True}, {}, {})
    small = build(data, {"pages": [{"index": 0}], "shrink": "strong"}, {}, {})
    assert len(small) < len(data) / 4 and "Photo" in _text(small)
    assert _look(small).getpixel((40, 40)) == (255, 255, 255)


def test_words_read_from_a_scan_can_be_found_but_not_seen():
    data = _with_picture("white")
    assert page_words(_with_picture(), 0)["scan"] is False
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 300))
    c.drawImage(ImageReader(Image.new("RGB", (400, 300), "white")), 0, 0, 400, 300)
    c.showPage()
    c.save()
    scan = buf.getvalue()
    assert page_words(scan, 0)["scan"] is True
    for turn in (0, 90, 180, 270):
        turned = build(scan, _page(turn=turn), {}, {})
        out = build(turned, _page(read=[{"text": "Hidden invoice 42", "box": [0.1, 0.1, 0.4, 0.05]}]), {}, {})
        assert "Hidden invoice 42" in _text(out)
        assert _look(out).getextrema() == ((255, 255),) * 3
        doc = pdfium.PdfDocument(out)
        page = doc[0]
        w, h = page.get_size()
        assert page.get_textpage().get_charbox(0) is not None
        x0, y0, x1, y1 = page.get_textpage().get_charbox(1)
        # On the page as it is seen, the line lies near the top left.
        dev = pdfium.raw.FPDF_PageToDevice
        import ctypes

        px, py = ctypes.c_int(), ctypes.c_int()
        dev(page, 0, 0, 1000, 1000, 0, (x0 + x1) / 2, (y0 + y1) / 2, px, py)
        assert 90 < px.value < 200 and 90 < py.value < 160, turn
        doc.close()
    assert data


def test_a_password_is_asked_for_and_kept_out():
    out = build(_simple([(40, 200, "Private")]), {"pages": [{"index": 0}], "password": "open sesame"}, {}, {})
    with pytest.raises(PdfEdError):
        page_words(out, 0)
    assert page_words(out, 0, "open sesame")["blocks"][0]["text"] == "Private"
    assert "Private" in _text(build(out, {"pages": [{"index": 0}]}, {}, {}, password="open sesame"))


def test_not_a_pdf_is_said_plainly():
    with pytest.raises(PdfEdError):
        page_words(b"%PDF-1.7 nonsense", 0)
