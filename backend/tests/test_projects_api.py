"""Projects: making one, its threads, and whether its computer is there.

A project needs a dollar budget, and a paired computer that is connected: the
folder is chosen on that computer and reaches the server as an id the
computer made up, never as a path.
"""
from __future__ import annotations

import asyncio
import inspect
import json
import uuid
from datetime import date

import pytest

from tests.projects_fake import FakeRunner, client, hdr, paired, person, project, turn_on, wait  # noqa: F401

P = "/api/projects"


async def _pick(client, owner, pc: FakeRunner, label: str = "shop-site") -> dict:
    pc.picks.append((label, {"README.md": "hello"}))
    r = await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(owner))
    assert r.status_code == 200, r.text
    return r.json()["folder"]


async def test_nothing_yet_is_an_empty_list(user, client):
    await turn_on(client, user)
    assert (await client.get(P, headers=hdr(user))).json() == {"projects": []}
    assert (await client.get(f"{P}/runners", headers=hdr(user))).json() == {"runners": []}


async def test_a_project_needs_a_budget(user, client, db):
    await turn_on(client, user)
    pc = await paired(client, user)
    folder = await _pick(client, user, pc)
    base = {"name": "Shop site", "runner_id": pc.runner_id, "folder_id": folder["id"]}
    for budget in ({}, {"budget_micros": 0}, {"budget_micros": -5}, {"budget_micros": None}, {"budget_micros": "lots"}, {"budget_micros": 10**12}):
        r = await client.post(P, headers=hdr(user), json={**base, **budget})
        assert r.status_code == 422, (budget, r.status_code)
    assert (await client.get(P, headers=hdr(user))).json() == {"projects": []}
    r = await client.post(P, headers=hdr(user), json={**base, "budget_micros": 20_000_000})
    assert r.status_code == 201, r.text
    made = r.json()
    assert (made["name"], made["budget_micros"], made["spent_micros"], made["network_mode"]) == ("Shop site", 20_000_000, 0, "open")
    assert made["folder"] == {"id": folder["id"], "name": "shop-site", "path": None}
    assert made["computer"]["id"] == pc.runner_id and made["computer"]["online"] is True and made["model"] is None
    # The database itself won't hold a project without one.
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    with pytest.raises(IntegrityError):
        await db.execute(text("update proj_projects set budget_micros = 0"))
    await db.rollback()


async def test_a_project_needs_a_connected_computer_and_a_folder_chosen_on_it(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user)
    body = {"name": "Shop site", "runner_id": pc.runner_id, "budget_micros": 5_000_000}
    # A folder id the computer never named: the server can't make one up.
    r = await client.post(P, headers=hdr(user), json={**body, "folder_id": "f_inventedbyserver"})
    assert r.status_code == 409 and "Choose the folder" in r.json()["detail"]
    # A path is not a folder id, whoever sends it.
    for path in ("C:\\Users\\sam\\Dev\\shop", "/home/sam/dev/shop", "..\\..\\Windows"):
        r = await client.post(P, headers=hdr(user), json={**body, "folder_id": path})
        assert r.status_code in (409, 422), (path, r.status_code)
    # No computer by that id.
    r = await client.post(P, headers=hdr(user), json={**body, "runner_id": str(uuid.uuid4()), "folder_id": "f_inventedbyserver"})
    assert r.status_code == 404
    # The dialog was closed without choosing.
    r = await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))
    assert r.status_code == 200 and r.json() == {"picked": False}
    folder = await _pick(client, user, pc)
    assert set(folder) == {"id", "name", "git"}
    # The computer went away between choosing and saving.
    await pc.drop()
    await wait(lambda: not relay.online(uuid.UUID(pc.runner_id)))
    r = await client.post(P, headers=hdr(user), json={**body, "folder_id": folder["id"]})
    assert r.status_code == 409 and "isn't connected" in r.json()["detail"]
    r = await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))
    assert r.status_code == 409
    # Back again, and it names its folders: now it can be made. Once.
    await pc.connect()
    await wait(lambda: relay.folder(uuid.UUID(pc.runner_id), folder["id"]) is not None)
    assert (await client.post(P, headers=hdr(user), json={**body, "folder_id": folder["id"]})).status_code == 201
    r = await client.post(P, headers=hdr(user), json={**body, "name": "Again", "folder_id": folder["id"]})
    assert r.status_code == 409 and "already has a project" in r.json()["detail"]


async def test_what_the_computer_sends_back_must_be_a_folder(user, client, db):
    await turn_on(client, user)
    pc = await paired(client, user)

    async def lie(msg, gate):  # answers folder.pick with something that isn't one
        await pc._finish(msg["id"], ok=True, data={"id": "C:\\Users\\sam", "name": "sam"})

    pc._do = lie  # type: ignore[method-assign]
    r = await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))
    assert r.status_code == 502


async def test_no_path_is_ever_stored_or_sent(user, client, db):
    """The server keeps a folder as the id the computer made up and a label.
    What it sends the computer names a folder by that id."""
    from sqlalchemy import text

    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user)
    pc.picks.append(("C:\\Users\\sam\\Dev\\shop-site", {}))
    folder = (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))).json()["folder"]
    made = (
        await client.post(P, headers=hdr(user), json={"name": "Shop", "runner_id": pc.runner_id, "folder_id": folder["id"], "budget_micros": 1_000_000})
    ).json()
    await relay.request(uuid.UUID(pc.runner_id), user.id, "fs.list_tree", folder=folder["id"])
    rows = (await db.execute(text("select row_to_json(p)::text from proj_projects p"))).scalars().all()
    for blob in rows + [json.dumps(made), json.dumps(pc.asked)]:
        assert "Users" not in blob and "C:" not in blob and "\\\\" not in blob, blob
    assert made["folder"]["name"] == "shop-site"


async def test_list_detail_change_and_delete(user, client, db):
    await turn_on(client, user)
    pc = await paired(client, user)
    a = await project(client, user, pc, name="Shop site", budget=5_000_000)
    b = await project(client, user, pc, name="Blog", budget=2_000_000)
    listed = (await client.get(P, headers=hdr(user))).json()["projects"]
    assert {p["id"] for p in listed} == {a["id"], b["id"]}
    assert (await client.get(f"{P}/{a['id']}", headers=hdr(user))).json()["folder"]["name"] == "shop-site"
    assert (await client.get(f"{P}/{uuid.uuid4()}", headers=hdr(user))).status_code == 404
    assert (await client.get(f"{P}/not-an-id", headers=hdr(user))).status_code == 404

    r = await client.patch(f"{P}/{a['id']}", headers=hdr(user), json={"name": "Shop", "budget_micros": 9_000_000, "network_mode": "allowed"})
    assert r.status_code == 200
    assert (r.json()["name"], r.json()["budget_micros"], r.json()["network_mode"]) == ("Shop", 9_000_000, "allowed")
    assert (await client.patch(f"{P}/{a['id']}", headers=hdr(user), json={"network_mode": "wide-open"})).status_code == 422
    assert (await client.patch(f"{P}/{a['id']}", headers=hdr(user), json={"budget_micros": 0})).status_code == 422
    # A model nobody set up can't be chosen.
    r = await client.patch(f"{P}/{a['id']}", headers=hdr(user), json={"model": {"provider_id": str(uuid.uuid4()), "model_id": "made-up"}})
    assert r.status_code == 422

    # Deleting forgets it here. The computer is asked for nothing: the folder stays as it is.
    asked = len(pc.asked)
    assert (await client.delete(f"{P}/{a['id']}", headers=hdr(user))).status_code == 200
    assert len(pc.asked) == asked
    assert [p["id"] for p in (await client.get(P, headers=hdr(user))).json()["projects"]] == [b["id"]]
    assert (await client.get(f"{P}/{a['id']}", headers=hdr(user))).status_code == 404


async def test_what_a_project_has_cost_is_the_sum_of_its_ledger_rows(user, client, db, provider):
    from app.billing.models import UsageLedger

    await turn_on(client, user)
    pc = await paired(client, user)
    a = await project(client, user, pc, name="Shop site", budget=5_000_000)
    b = await project(client, user, pc, name="Blog", budget=2_000_000)
    for pid, cost, kind in ((a["id"], 1_200_000, "reported"), (a["id"], 300_000, "estimated"), (a["id"], None, "unknown"), (None, 9_000_000, "reported")):
        db.add(
            UsageLedger(
                day=date.today(), user_id=user.id, source="chat", provider_id=provider.id, model_id="m", cost_micros=cost, cost_kind=kind,
                project_id=uuid.UUID(pid) if pid else None,
            )
        )
    await db.commit()
    by_id = {p["id"]: p for p in (await client.get(P, headers=hdr(user))).json()["projects"]}
    assert by_id[a["id"]]["spent_micros"] == 1_500_000 and by_id[b["id"]]["spent_micros"] == 0
    assert (await client.get(f"{P}/{a['id']}", headers=hdr(user))).json()["spent_micros"] == 1_500_000
    # The budget can go up (a top-up) but never below what is already spent.
    assert (await client.patch(f"{P}/{a['id']}", headers=hdr(user), json={"budget_micros": 1_000_000})).status_code == 422
    assert (await client.patch(f"{P}/{a['id']}", headers=hdr(user), json={"budget_micros": 1_500_000})).status_code == 200


async def test_a_model_this_person_can_use_is_kept(user, client, db, provider):
    from app.models_config.router import list_available_models_for

    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    models = await list_available_models_for(user, db)
    if not models:
        pytest.skip("the test provider offers this account no models")
    m = models[0]
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"model": {"provider_id": str(m.provider_id), "model_id": m.model_id}})
    assert r.status_code == 200 and r.json()["model"] == {"provider_id": str(m.provider_id), "model_id": m.model_id}


async def test_threads(user, client, db):
    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    assert (await client.get(f"{P}/{proj['id']}/threads", headers=hdr(user))).json() == {"threads": []}
    first = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(user), json={"title": "  Fix the cart  "})).json()
    untitled = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(user), json={})).json()
    assert (first["title"], first["turns"], untitled["title"]) == ("Fix the cart", 0, "")
    listed = (await client.get(f"{P}/{proj['id']}/threads", headers=hdr(user))).json()["threads"]
    assert {t["id"] for t in listed} == {first["id"], untitled["id"]}
    got = (await client.get(f"{P}/threads/{first['id']}", headers=hdr(user))).json()
    assert got["project_id"] == proj["id"] and got["turn_list"] == []
    assert (await client.get(f"{P}/threads/{uuid.uuid4()}", headers=hdr(user))).status_code == 404
    # A thread goes with its project.
    await client.delete(f"{P}/{proj['id']}", headers=hdr(user))
    assert (await client.get(f"{P}/threads/{first['id']}", headers=hdr(user))).status_code == 404


async def test_status_says_whether_the_computer_is_there(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    got = (await client.get(f"{P}/{proj['id']}/status", headers=hdr(user))).json()
    assert got["online"] is True and got["folder_known"] is True and got["computer"]["name"] == "Sam's PC"
    await pc.drop()
    await wait(lambda: not relay.online(uuid.UUID(pc.runner_id)))
    got = (await client.get(f"{P}/{proj['id']}/status", headers=hdr(user))).json()
    assert got["online"] is False and got["folder_known"] is False and got["computer"]["online"] is False
    # Back, but it no longer has that folder (he removed it on the computer).
    pc.folders.clear()
    await pc.connect()
    await wait(lambda: relay.online(uuid.UUID(pc.runner_id)))
    got = (await client.get(f"{P}/{proj['id']}/status", headers=hdr(user))).json()
    assert got["online"] is True and got["folder_known"] is False


class _Page:
    """A browser tab holding the stream open."""

    def __init__(self) -> None:
        self.gone = False

    async def is_disconnected(self) -> bool:
        return self.gone


async def test_the_live_stream_tells_only_about_this_project_and_its_computer(user, client, db, monkeypatch):
    from app.projects import events, relay, router

    await turn_on(client, user)
    other = await person(db, "admin")
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    second = await project(client, user, pc, name="Blog")
    theirs = await paired(client, other, name="Theirs")
    monkeypatch.setattr(router, "PING_SECONDS", 0.05)
    page = _Page()
    first = {"computer": None, "online": True, "folder_known": True}
    stream = router._stream(page, user.id, uuid.UUID(proj["id"]), uuid.UUID(pc.runner_id), first)

    async def nxt() -> dict | str:
        raw = await asyncio.wait_for(anext(stream), timeout=3)
        return json.loads(raw.removeprefix("data: ")) if raw.startswith("data: ") else raw.strip()

    assert await nxt() == {"type": "status", **first}
    # Somebody else's computer, and another project of mine: not this page's business.
    await theirs.drop()
    await pc.say({"t": "evt", "kind": "sandbox", "project": second["id"], "data": {"state": "ready"}})
    await pc.say({"t": "evt", "kind": "sandbox", "project": proj["id"], "data": {"state": "ready"}})
    assert await nxt() == {"type": "evt", "project": proj["id"], "kind": "sandbox", "data": {"state": "ready"}}
    await pc.drop()
    gone = await nxt()
    assert gone.pop("since") and gone == {"type": "runner", "runner": pc.runner_id, "online": False}
    assert await nxt() == ": ping"
    # The tab closes: the stream ends and stops listening.
    page.gone = True
    with pytest.raises(StopAsyncIteration):
        while True:
            await nxt()
    assert events._listeners.get(user.id) is None


def test_the_stream_gives_its_database_connection_back_first():
    """A stream can stay open for hours: it must not hold a pooled connection
    (the 2026-11-03 outage)."""
    from app.projects import router, runner_router

    src = inspect.getsource(router.project_events)
    assert "await db.close()" in src and src.index("await db.close()") < src.index("StreamingResponse(")
    # Nor while someone takes a minute over a folder dialog.
    src = inspect.getsource(runner_router.pick_folder)
    assert src.index("await db.close()") < src.index("picks.start(") < src.index("pick.done.wait()")
    assert "db" not in inspect.signature(router._stream).parameters


# ------------------------------------------------------------------ a folder chosen slowly


def _never_answers(pc: FakeRunner) -> list[str]:
    """The folder window stays open on the computer: nothing comes back by itself."""
    asked: list[str] = []
    real = pc._do

    async def do(msg, gate):
        if msg["op"] == "folder.pick":
            asked.append(msg["id"])
            return
        await real(msg, gate)

    pc._do = do  # type: ignore[method-assign]
    return asked


async def test_a_folder_chosen_late_still_counts(user, client, db, monkeypatch):
    """The person at the computer answered the window after the page's
    request was long over (the first real run). The computer names the new
    folder, and that is the pick."""
    from app.projects import picks, relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"old-site": {}})
    old = next(iter(pc.folders))
    asked = _never_answers(pc)
    pick = f"{P}/runners/{pc.runner_id}/pick-folder"
    assert (await client.get(pick, headers=hdr(user))).json() == {"state": "none", "online": True}
    # Starting it answers at once: the window is open, nothing chosen yet.
    r = await client.post(pick, headers=hdr(user), params={"wait": 0})
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["picked"] is False and got["waiting"] is True and got["state"] == "waiting" and got["wait_seconds"] >= 15 * 60
    await wait(lambda: len(asked) == 1)
    assert (await client.get(pick, headers=hdr(user))).json()["state"] == "waiting"
    # Pressing again doesn't open a second window.
    assert (await client.post(pick, headers=hdr(user), params={"wait": 0})).json()["waiting"] is True
    await asyncio.sleep(0.05)
    assert len(asked) == 1
    # The line drops and comes back while the window is open: naming what it already had is not a choice.
    await pc.drop()
    await wait(lambda: not relay.online(uuid.UUID(pc.runner_id)))
    got = (await client.get(pick, headers=hdr(user))).json()
    assert (got["state"], got["online"]) == ("waiting", False)
    # (Past the grace a long request gets, the request itself is given up on. The pick is not.)
    for call in list(relay._calls.get(uuid.UUID(pc.runner_id), {}).values()):
        relay._expire(call)
    await pc.connect()
    await wait(lambda: relay.folders_told(uuid.UUID(pc.runner_id)))
    assert (await client.get(pick, headers=hdr(user))).json()["state"] == "waiting"
    # Much later the person chooses. The runner registers the folder and names its folders: that is the pick.
    late = pc.add_folder("shop-site", {"README.md": "hello"})
    await pc.send_folders()
    await wait(lambda: relay.folder(uuid.UUID(pc.runner_id), late) is not None)
    got = (await client.get(pick, headers=hdr(user))).json()
    assert got["state"] == "picked" and got["folder"] == {"id": late, "name": "shop-site", "git": False}
    # And a project can be made on it.
    r = await client.post(P, headers=hdr(user), json={"name": "Shop site", "runner_id": pc.runner_id, "folder_id": late, "budget_micros": 5_000_000})
    assert r.status_code == 201, r.text
    # Folders already chosen on that computer are offered too, with which of them has a project.
    listed = (await client.get(f"{P}/runners/{pc.runner_id}/folders", headers=hdr(user))).json()
    assert listed["online"] is True
    assert {f["id"]: (f["name"], (f["project"] or {}).get("name")) for f in listed["folders"]} == {old: ("old-site", None), late: ("shop-site", "Shop site")}
    assert "path" not in json.dumps(listed)
    # One that was picked earlier can be used without the window.
    r = await client.post(P, headers=hdr(user), json={"name": "Old site", "runner_id": pc.runner_id, "folder_id": old, "budget_micros": 5_000_000})
    assert r.status_code == 201, r.text
    assert picks.WAIT_S >= 15 * 60


async def test_the_computers_own_late_answer_counts_and_waiting_can_be_cancelled(user, client, db, monkeypatch):
    from app.projects import picks, relay

    await turn_on(client, user)
    other = await person(db, "admin")
    pc = await paired(client, user)
    asked = _never_answers(pc)
    pick = f"{P}/runners/{pc.runner_id}/pick-folder"
    assert (await client.post(pick, headers=hdr(user), params={"wait": 0})).json()["waiting"] is True
    await wait(lambda: len(asked) == 1)
    # Nobody else may look at it or stop it: to them the computer isn't there.
    assert (await client.get(pick, headers=hdr(other))).status_code == 404
    assert (await client.delete(pick, headers=hdr(other))).status_code == 404
    assert (await client.post(pick, headers=hdr(other))).status_code == 404
    assert (await client.get(pick, headers=hdr(user))).json()["state"] == "waiting"
    # The computer answers its request late: the same pick ends with that folder.
    fid = pc.add_folder("blog", {})
    await pc._finish(asked[0], ok=True, data={"id": fid, "name": "C:\\Users\\sam\\blog", "git": True})
    await wait(lambda: picks.current(uuid.UUID(pc.runner_id), user.id).state == "picked")
    got = (await client.get(pick, headers=hdr(user))).json()
    assert got["state"] == "picked" and got["folder"] == {"id": fid, "name": "blog", "git": True}
    # A new one, and the person on the page gives up: the computer is told to close the window.
    assert (await client.post(pick, headers=hdr(user), params={"wait": 0})).json()["waiting"] is True
    await wait(lambda: len(asked) == 2)
    assert (await client.delete(pick, headers=hdr(user))).json() == {"ok": True}
    await wait(lambda: any(m.get("t") == "cancel" and m.get("id") == asked[1] for m in pc.heard))
    assert (await client.get(pick, headers=hdr(user))).json()["state"] == "cancelled"
    # A folder that turns up after that is not taken as the answer (it is in the list to choose from).
    extra = pc.add_folder("later", {})
    await pc.send_folders()
    await wait(lambda: relay.folder(uuid.UUID(pc.runner_id), extra) is not None)
    assert (await client.get(pick, headers=hdr(user))).json()["state"] == "cancelled"
    # A folder the computer won't have: its reason, on the pick and on the request that started it.
    pc._do = FakeRunner._do.__get__(pc)  # type: ignore[method-assign]
    pc.picks.append("it is a whole drive")
    r = await client.post(pick, headers=hdr(user))
    assert r.status_code == 422 and "it is a whole drive" in r.json()["detail"]
    got = (await client.get(pick, headers=hdr(user))).json()
    assert got["state"] == "refused" and "it is a whole drive" in got["error"]
    # Fifteen minutes with no choice: it stops waiting, and says so.
    _never_answers(pc)
    assert (await client.post(pick, headers=hdr(user), params={"wait": 0})).json()["waiting"] is True
    picks.current(uuid.UUID(pc.runner_id), user.id).started -= picks.WAIT_S + 1
    got = (await client.get(pick, headers=hdr(user))).json()
    assert got["state"] == "expired" and "in time" in got["error"]


# ------------------------------------------------------------------ moving a project to another computer


async def test_a_project_whose_computer_is_gone_can_be_moved_to_another(user, client, db):
    from sqlalchemy import select

    from app.projects import relay
    from app.projects.models import ProjThread, ProjTurn

    await turn_on(client, user)
    other = await person(db, "admin")
    old = await paired(client, user, name="Old PC")
    proj = await project(client, user, old)
    thread = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(user), json={"title": "First"})).json()
    await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"budget_micros": 7_000_000})
    # The old computer is gone for good.
    assert (await client.delete(f"{P}/runners/{old.runner_id}", headers=hdr(user))).status_code == 200
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["computer"] is None
    new = await paired(client, user, name="New PC", folders={"shop-site": {"README.md": "hello"}})
    fid = next(iter(new.folders))
    theirs = await paired(client, other, name="Theirs", folders={"theirs": {}})
    move = f"{P}/{proj['id']}/move"
    # Only onto the owner's own connected computer, and a folder it has named.
    r = await client.post(move, headers=hdr(user), json={"runner_id": theirs.runner_id, "folder_id": next(iter(theirs.folders))})
    assert r.status_code == 404
    r = await client.post(move, headers=hdr(user), json={"runner_id": new.runner_id, "folder_id": "f_inventedbyserver"})
    assert r.status_code == 409 and "Choose the folder" in r.json()["detail"]
    assert (await client.post(move, headers=hdr(other), json={"runner_id": theirs.runner_id, "folder_id": next(iter(theirs.folders))})).status_code == 404
    # Not while something is unfinished in it.
    turn = ProjTurn(thread_id=uuid.UUID(thread["id"]), seq=1, prompt="Tidy", status="paused", pause_reason="computer")
    db.add(turn)
    await db.commit()
    r = await client.post(move, headers=hdr(user), json={"runner_id": new.runner_id, "folder_id": fid})
    assert r.status_code == 409 and "Stop it first" in r.json()["detail"]
    turn.status = "stopped"
    await db.commit()
    r = await client.post(move, headers=hdr(user), json={"runner_id": new.runner_id, "folder_id": fid})
    assert r.status_code == 200, r.text
    moved = r.json()
    assert moved["id"] == proj["id"] and moved["computer"]["id"] == new.runner_id and moved["computer"]["online"] is True
    assert moved["folder"] == {"id": fid, "name": "shop-site", "path": None} and moved["budget_micros"] == 7_000_000
    # Its conversations came along, and the folder can be read on the new computer.
    assert [t["id"] for t in (await client.get(f"{P}/{proj['id']}/threads", headers=hdr(user))).json()["threads"]] == [thread["id"]]
    assert (await client.get(f"{P}/{proj['id']}/status", headers=hdr(user))).json()["folder_known"] is True
    tree = (await client.get(f"{P}/{proj['id']}/tree", headers=hdr(user))).json()
    assert [e["path"] for e in tree["entries"]] == ["README.md"]
    assert (await db.scalar(select(ProjThread.project_id).where(ProjThread.id == uuid.UUID(thread["id"])))) == uuid.UUID(proj["id"])
    # A folder that already has a project can't take a second.
    second = await project(client, user, new, name="Blog")
    r = await client.post(f"{P}/{second['id']}/move", headers=hdr(user), json={"runner_id": new.runner_id, "folder_id": fid})
    assert r.status_code == 409 and "already has a project" in r.json()["detail"]
    # What a computer says about a project is only heard from the computer the project is on now.
    assert relay.link(uuid.UUID(new.runner_id)) is not None
