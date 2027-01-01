"""What Promptly for Android really sends: a file its own test makes and holds
(``EngineTest.what_is_sent_is_what_the_server_is_tested_with``), so the app and
the server can't drift apart. And what the server says back to it."""
from __future__ import annotations

import json
import uuid
from datetime import datetime
from pathlib import Path

from app.items.kinds.health import SPEC, phones
from app.items.kinds.health import science as S
from app.items.kinds.health import watch as W
from tests.test_habits_circles import put
from tests.test_health_watch import WATCH, _phone, fresh, send
from tests.test_notes_core import H, client, mk_user  # noqa: F401 (fixtures)

SENT = json.loads((Path(__file__).parent / "data" / "health_phone_sends.json").read_text(encoding="utf-8"))
NOW = datetime.fromisoformat(SENT["now"])


def _take(d: dict, body: dict) -> dict:
    out = W.merge(d, W.Import(**body), NOW)
    clean = SPEC.validate(d)
    d.clear()
    d.update(clean)
    return out


def test_the_first_send_of_a_phone_is_all_kept():
    d = fresh()
    first, _later = SENT["sends"]
    out = _take(d, first)
    assert out["skipped"] == [] and out["saved"] == len(first["days"]) + len(first["records"])
    assert S.daily(d, "steps") == {"2026-12-29": 9100, "2026-12-30": 4200}  # the watch and the phone, not added up
    assert S.daily(d, "sleep") == {"2026-12-29": 8.0, "2026-12-30": 8.0}
    assert S.daily(d, "resting_hr") == {"2026-12-30": 57} and S.daily(d, "exercise") == {"2026-12-30": 42.0}
    [move] = d["watch"]["2026-12-30"]["moves"]
    assert (move["what"], move["km"], move["kcal"]) == ("Walk", 3.4, 182)
    assert d["watch"]["2026-12-30"]["heart"]["high"] == 143 and d["watch"]["2026-12-30"]["spo2"]["v"] == 96
    assert {(s["name"], s["kind"]) for s in d["sources"]} == {("Pixel Watch 4", "watch"), ("Withings Body Smart", "scale")}
    again = _take(d, first)
    assert again["saved"] == 0 and again["removed"] == 0


def test_a_first_watch_starts_the_page_and_a_choice_stays():
    d = fresh(today_tiles=[])
    _take(d, SENT["sends"][0])
    assert d["settings"]["today_tiles"] == ["sleep", "heart", "steps", "resting_hr", "hrv"]
    d["settings"]["today_tiles"] = []  # they took them off
    _take(d, SENT["sends"][1])
    assert d["settings"]["today_tiles"] == []
    d = fresh(today_tiles=["weight"])
    _take(d, SENT["sends"][0])
    assert d["settings"]["today_tiles"] == ["weight"]


def test_what_comes_later_shows_itself_once():
    """The numbers of a month may come before its nights."""
    first = SENT["sends"][0]
    d = fresh(today_tiles=[])
    _take(d, {**first, "records": []})
    assert d["settings"]["today_tiles"] == ["heart", "steps", "resting_hr", "hrv"]
    _take(d, {**first, "days": []})
    assert d["settings"]["today_tiles"] == ["sleep", "heart", "steps", "resting_hr", "hrv"]
    d["settings"]["today_tiles"] = ["steps"]
    _take(d, SENT["sends"][1])
    assert d["settings"]["today_tiles"] == ["steps"]  # taken off stays off


def test_the_second_send_corrects_and_takes_back():
    d = fresh()
    first, later = SENT["sends"]
    _take(d, first)
    out = _take(d, later)
    assert out["skipped"] == [] and out["removed"] == 2  # the walk, and a day without steps any more
    assert S.daily(d, "steps") == {"2026-12-30": 4200} and S.daily(d, "exercise") == {}
    assert S.daily(d, "sleep")["2026-12-30"] == 9.0 and [r["value"] for r in d["readings"]] == [72.4]
    assert _take(d, first)["saved"] <= 2  # an old one late: only what was taken back can come again
    assert S.daily(d, "sleep")["2026-12-30"] == 9.0 and [r["value"] for r in d["readings"]] == [72.4]


def test_an_empty_day_only_takes_its_own():
    d = fresh()
    day = {"day": "2026-12-28", "metric": "steps", "source": WATCH, "changed": "2026-12-28T12:00:00+00:00"}
    send(d, days=[{**day, "value": 8000}, {"day": "2026-12-28", "metric": "heart", "value": 70, "source": WATCH}])
    assert send(d, days=[{**day, "value": None, "source": {"name": "Pixel 10", "kind": "phone"}}])["removed"] == 0
    assert send(d, days=[{**day, "value": None, "changed": "2026-12-28T11:00:00+00:00"}])["removed"] == 0
    assert send(d, days=[{**day, "value": None}])["removed"] == 1
    assert list(d["watch"]["2026-12-28"]) == ["heart"]
    assert send(d, days=[{**day, "value": None}]) == {"saved": 0, "removed": 0, "skipped": [], "heard": []}
    assert len(d["sources"]) == 1


async def test_the_phone_hears_when_everything_is_wanted_again(db, client):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    await put(db, ann, "health", {})
    await put(db, bob, "health", {})
    phone = await _phone(db, ann)
    first = SENT["sends"][0]

    async def bring() -> dict:
        r = await client.post("/api/items/k/health/import", auth=phone, json=first)
        assert r.status_code == 200
        return r.json()

    one = await bring()
    assert one["mark"] and (await bring())["mark"] == one["mark"]
    assert (await client.post("/api/items/k/health/import", headers=H(bob), json={})).json()["mark"] != one["mark"]
    from tests.test_habits_circles import get

    src = next(s for s in (await get(db, ann, "health"))["sources"] if s["kind"] == "watch")
    await client.delete(f"/api/items/k/health/sources/{src['id']}", headers=H(ann))
    assert (await bring())["mark"] == one["mark"]  # stopped: nothing to send again
    await client.post(f"/api/items/k/health/sources/{src['id']}/on", headers=H(ann))
    two = await bring()
    assert two["mark"] != one["mark"] and two["saved"] > 0


async def test_opening_health_asks_the_phone_once_in_a_while(db, client, monkeypatch):  # noqa: F811
    asked: list = []
    monkeypatch.setattr(phones, "spawn", lambda coro, name: (coro.close(), asked.append(name)))
    ann = await mk_user(db, "ann")
    await put(db, ann, "health", {})
    await client.get("/api/items/k/health/around", headers=H(ann))
    assert asked == []  # no phone ever sent anything
    await client.post("/api/items/k/health/import", headers=H(ann), json=SENT["sends"][0])
    for _ in range(3):
        await client.get("/api/items/k/health/around", headers=H(ann))
    assert asked == [f"health-push-{ann.id}"]


async def test_the_push_says_nothing_and_only_goes_to_an_app_that_knows_it(monkeypatch):
    from app.notifications import dispatch

    got: dict = {}

    class Session:
        async def __aenter__(self):
            return None

        async def __aexit__(self, *_a):
            return False

    async def deliver(_db, user_id, payload, *, only):
        got.update(user=user_id, payload=payload, only=only)

    monkeypatch.setattr(dispatch, "_session_maker", Session)
    monkeypatch.setattr(dispatch, "deliver", deliver)
    uid = uuid.uuid4()
    await phones._push(uid)
    assert got["user"] == uid and got["payload"].title == got["payload"].body == "" and got["payload"].category == "health"
    row = lambda ua: type("Row", (), {"user_agent": ua})()  # noqa: E731
    assert got["only"](row("PromptlyAndroid/1.23.0 (Android; Pixel)"))
    for old in ("PromptlyAndroid/1.22.0 (Android; Pixel)", "Mozilla/5.0 Chrome/140", None):
        assert not got["only"](row(old))
