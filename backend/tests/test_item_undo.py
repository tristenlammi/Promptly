"""The assistant's Undo takes back one message and leaves later work alone."""
from __future__ import annotations

import copy

import pytest

from app.items.unmerge import unmerge
from tests.test_items_framework import _FakeModel, _auth, _kind, _new, _turn, client  # noqa: F401

pytestmark = pytest.mark.asyncio


def _row(i, **kw):
    return {"id": i, "text": i, **kw}


async def test_only_that_change_goes():
    before = {"goal": "a", "rows": [_row("1"), _row("2", n=1), _row("3")], "tags": ["x"]}
    after = copy.deepcopy(before)
    after["goal"] = "b"
    after["rows"] = [_row("1"), _row("2", n=5), _row("4")]  # 3 removed, 4 added
    after["tags"] = ["x", "y"]
    now = copy.deepcopy(after)
    now["rows"].append(_row("5"))
    now["rows"][0]["done"] = True
    now["note"] = "later"
    out = unmerge(before, after, now)
    assert out == {"goal": "a", "rows": [_row("1", done=True), _row("2", n=1), _row("3"), _row("5")], "tags": ["x"], "note": "later"}


async def test_what_was_changed_again_stays():
    before, after = {"goal": "a", "rows": [_row("1", n=1)]}, {"goal": "b", "rows": [_row("1", n=2)]}
    assert unmerge(before, after, {"goal": "c", "rows": [_row("1", n=3)]}) == {"goal": "c", "rows": [_row("1", n=3)]}
    # A row it changed that has gone since isn't brought back.
    assert unmerge(before, after, {"goal": "b", "rows": []}) == {"goal": "a", "rows": []}


async def test_nothing_since_is_a_plain_undo():
    before, after = {"rows": [_row("1"), _row("2")]}, {"rows": [_row("2"), _row("1")]}
    assert unmerge(before, after, copy.deepcopy(after)) == before
    assert unmerge(before, after, {"rows": after["rows"], "x": 1}) == {**before, "x": 1}


async def test_undo_keeps_what_came_after(client, db, user, monkeypatch):  # noqa: F811
    fid = (await _new(client, user))["file_id"]
    h = _auth(user)

    async def says(text):
        return (await _turn(db, user, fid, text, _FakeModel([{"tools": [("add_entry", {"text": text})]}, {"text": "ok"}]), monkeypatch))[-1]["version_id"]

    first, second = await says("bread"), await says("jam")
    await client.post(f"/api/items/{fid}/actions/add_entry", headers=h, json={"args": {"text": "by hand"}})
    r = await client.post(f"/api/items/{fid}/undo/{first}", headers=h)
    assert r.status_code == 200 and [e["text"] for e in r.json()["data"]["entries"]] == ["jam", "by hand"]
    # Asking twice changes nothing more.
    again = await client.post(f"/api/items/{fid}/undo/{first}", headers=h)
    assert again.status_code == 200 and again.json()["revision"] == r.json()["revision"]
    r = await client.post(f"/api/items/{fid}/undo/{second}", headers=h)
    assert [e["text"] for e in r.json()["data"]["entries"]] == ["by hand"]
    turns = (await client.get(f"/api/items/{fid}/ai", headers=h)).json()["turns"]
    assert [t.get("undone") for t in turns if t["role"] == "assistant"] == [True, True]
    assert not any(k in t for t in turns for k in ("made", "rev"))


async def test_an_old_message_says_so_instead_of_guessing(client, db, user, monkeypatch):  # noqa: F811
    from app.items import ai

    monkeypatch.setattr(ai, "_MADE_MAX", 0)
    fid = (await _new(client, user))["file_id"]
    h = _auth(user)
    vid = (await _turn(db, user, fid, "a", _FakeModel([{"tools": [("add_entry", {"text": "a"})]}, {"text": "ok"}]), monkeypatch))[-1]["version_id"]
    await client.post(f"/api/items/{fid}/actions/add_entry", headers=h, json={"args": {"text": "b"}})
    r = await client.post(f"/api/items/{fid}/undo/{vid}", headers=h)
    assert r.status_code == 409 and "version history" in r.json()["detail"]
    now = (await client.get(f"/api/items/{fid}", headers=h)).json()["data"]["entries"]
    assert [e["text"] for e in now] == ["a", "b"]
