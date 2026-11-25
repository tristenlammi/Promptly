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
    assert made["folder"] == {"id": folder["id"], "name": "shop-site"}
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
    assert src.index("await db.close()") < src.index("relay.request(")
    assert "db" not in inspect.signature(router._stream).parameters
