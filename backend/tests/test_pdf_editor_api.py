"""The PDF editor's routes: what a page says, saving the plan, copies, who may
do what, and that a signature is only ever its owner's."""
from __future__ import annotations

import base64
import io
import json

import pytest
from PIL import Image, ImageDraw
from pypdf import PdfReader

from tests.test_pdf_viewer_wp65 import _auth, _pdf, _upload, _user, client  # noqa: F401


async def _rev(c, user, fid):
    return (await c.get(f"/api/files/{fid}/pdf", headers=_auth(user))).json()["revision"]


async def _build(c, user, fid, plan, *, how="save", rev=None, files=None, **fields):
    rev = rev or await _rev(c, user, fid)
    parts = [(k, (k, v, "application/octet-stream")) for k, v in (files or {}).items()] or [("_", ("_", b"", "text/plain"))]
    return await c.post(f"/api/files/{fid}/pdf/build", data={"plan": json.dumps(plan), "revision": rev, "as": how, **fields}, files=parts, headers=_auth(user))


async def _text(c, user, fid):
    dl = await c.get(f"/api/files/{fid}/download", headers=_auth(user))
    return [p.extract_text().strip() for p in PdfReader(io.BytesIO(dl.content)).pages]


@pytest.mark.asyncio
async def test_words_change_is_previewed_and_saved_as_a_version(client, user):  # noqa: F811
    fid = await _upload(client, user, "Bill.pdf", _pdf("Total 120", "Second"))
    rev = await _rev(client, user, fid)
    r = await client.post(f"/api/files/{fid}/pdf/words", json={"index": 0, "revision": rev}, headers=_auth(user))
    assert r.status_code == 200, r.text
    (b,) = r.json()["blocks"]
    assert b["text"] == "Total 120"
    words = [{"n": b["n"], "text": "Total 95"}]
    r = await client.post(f"/api/files/{fid}/pdf/preview", data={"plan": json.dumps({"index": 0, "words": words}), "revision": rev}, files={"_": ("_", b"", "text/plain")}, headers=_auth(user))
    assert r.status_code == 200, r.text
    assert "Total 95" in PdfReader(io.BytesIO(base64.b64decode(r.json()["pdf"]))).pages[0].extract_text()
    assert r.json()["boxes"]["0"][0] == pytest.approx(b["box"][0], abs=0.5)
    assert await _text(client, user, fid) == ["Total 120", "Second"]

    r = await _build(client, user, fid, {"pages": [{"index": 1}, {"index": 0, "words": words}]})
    assert r.status_code == 200, r.text
    assert await _text(client, user, fid) == ["Second", "Total 95"]
    assert r.json()["revision"] == await _rev(client, user, fid) != rev
    v = (await client.get(f"/api/files/{fid}/versions", headers=_auth(user))).json()["versions"]
    assert [x["source"] for x in v] == ["edit"]
    # Made for the bytes before that save: refused.
    assert (await _build(client, user, fid, {"pages": [{"index": 0}]}, rev=rev)).status_code == 409


@pytest.mark.asyncio
async def test_copies_merge_other_pdfs_and_get_free_names(client, user):  # noqa: F811
    fid = await _upload(client, user, "A.pdf", _pdf("A1", "A2"))
    other = await _upload(client, user, "B.pdf", _pdf("B1"))
    plan = {"pages": [{"index": 0}, {"from": f"file:{other}", "index": 0}, {"from": "sent", "index": 0}]}
    r = await _build(client, user, fid, plan, how="copy", files={"sent": _pdf("C1")}, name="A.pdf")
    assert r.status_code == 200, r.text
    assert r.json()["filename"] == "A (2).pdf" and await _text(client, user, r.json()["file_id"]) == ["A1", "B1", "C1"]
    assert await _text(client, user, fid) == ["A1", "A2"]
    r = await _build(client, user, fid, plan, how="size", files={"sent": _pdf("C1")})
    assert r.json()["size_bytes"] > 500 and r.json()["file_id"] is None


@pytest.mark.asyncio
async def test_a_locked_pdf_stays_locked_until_the_password_comes_off(client, user):  # noqa: F811
    fid = await _upload(client, user, "Open.pdf", _pdf("Secret 1"))
    r = await _build(client, user, fid, {"pages": [{"index": 0}], "password": "hunter two"}, how="copy", name="Locked")
    assert r.status_code == 200, r.text
    locked = r.json()["file_id"]

    async def read(password):
        dl = await client.get(f"/api/files/{locked}/download", headers=_auth(user))
        r = PdfReader(io.BytesIO(dl.content))
        if not r.is_encrypted:
            return "open", r.pages[0].extract_text().strip()
        return "locked", r.pages[0].extract_text().strip() if r.decrypt(password) else None

    assert await read("hunter two") == ("locked", "Secret 1") and await read("wrong") == ("locked", None)
    assert (await _build(client, user, locked, {"pages": [{"index": 0}]})).status_code == 422
    words = [{"n": 0, "text": "Secret 2"}]
    r = await _build(client, user, locked, {"pages": [{"index": 0, "words": words}], "password": "hunter two"}, password="hunter two")
    assert r.status_code == 200, r.text
    assert await read("hunter two") == ("locked", "Secret 2")
    r = await _build(client, user, locked, {"pages": [{"index": 0}]}, password="hunter two")
    assert r.status_code == 200, r.text
    assert await read("") == ("open", "Secret 2")


@pytest.mark.asyncio
async def test_strangers_get_nothing_and_viewers_only_a_copy(client, db, user):  # noqa: F811
    fid = await _upload(client, user, "Mine.pdf", _pdf("Private"))
    other = await _user(db, "other")
    theirs = await _upload(client, other, "Theirs.pdf", _pdf("Theirs"))
    rev = await _rev(client, user, fid)
    for path, body in (("words", {"json": {"index": 0, "revision": rev}}), ("read", {"json": {"index": 0, "revision": rev}})):
        assert (await client.post(f"/api/files/{fid}/pdf/{path}", headers=_auth(other), **body)).status_code == 404
    assert (await _build(client, other, fid, {"pages": [{"index": 0}]}, how="copy", rev=rev)).status_code == 404
    # Nor can a PDF be taken in by naming it.
    r = await _build(client, user, fid, {"pages": [{"from": f"file:{theirs}", "index": 0}]}, how="copy")
    assert r.status_code == 404

    r = await client.post("/api/files/grants", json={"file_id": fid, "user_ids": [str(other.id)], "can_edit": False}, headers=_auth(user))
    if r.status_code in (200, 201):
        assert (await _build(client, other, fid, {"pages": [{"index": 0}]}, rev=rev)).status_code == 403
        assert (await _build(client, other, fid, {"pages": [{"index": 0}]}, how="copy", rev=rev)).status_code == 200


@pytest.mark.asyncio
async def test_a_plan_that_makes_no_sense_is_refused(client, user):  # noqa: F811
    fid = await _upload(client, user, "X.pdf", _pdf("x"))
    for plan in ({"pages": [{"index": 9}]}, {"pages": []}, {"pages": [{"index": 0, "marks": [{"type": "rect"}]}]}, {"pages": "no"}):
        assert (await _build(client, user, fid, plan)).status_code == 422
    assert (await _build(client, user, fid, {"pages": [{"index": 0}]}, how="else")).status_code == 422
    assert await _text(client, user, fid) == ["x"]


@pytest.mark.asyncio
async def test_signatures_are_tidied_and_private(client, db, user):  # noqa: F811
    paper = Image.new("RGB", (600, 400), (238, 236, 230))
    ImageDraw.Draw(paper).line((150, 200, 300, 150, 420, 230), fill=(20, 20, 60), width=8)
    buf = io.BytesIO()
    paper.save(buf, "JPEG")
    r = await client.post("/api/files/pdf-signatures", files={"file": ("s.jpg", buf.getvalue(), "image/jpeg")}, headers=_auth(user))
    assert r.status_code == 201, r.text
    im = Image.open(io.BytesIO(base64.b64decode(r.json()["picture"].split(",")[1])))
    # Cut to the ink, on nothing.
    assert im.mode == "RGBA" and 250 < im.width < 310 and im.getpixel((2, 2))[3] < 40
    other = await _user(db, "other")
    assert (await client.get("/api/files/pdf-signatures", headers=_auth(other))).json() == []
    await client.delete(f"/api/files/pdf-signatures/{r.json()['id']}", headers=_auth(other))
    assert len((await client.get("/api/files/pdf-signatures", headers=_auth(user))).json()) == 1
    assert (await client.delete(f"/api/files/pdf-signatures/{r.json()['id']}", headers=_auth(user))).status_code == 204
    assert (await client.get("/api/files/pdf-signatures", headers=_auth(user))).json() == []
    r = await client.post("/api/files/pdf-signatures", files={"file": ("s.png", b"not a picture", "image/png")}, headers=_auth(user))
    assert r.status_code == 422
