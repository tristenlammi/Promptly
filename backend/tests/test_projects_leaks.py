"""Projects: nothing is held longer than it is needed.

A route that asks the computer holds no pooled database connection while it
waits; a preview's live sockets end with the preview; previews that ran out
are stopped on the computer too; and what this process keeps in memory for a
computer, a project, a request or an agent goes when they do.
"""
from __future__ import annotations

import asyncio
import time
import uuid

import pytest

from tests import test_projects_loop as loop
from tests.projects_fake import client, hdr, paired, person, project, turn_on, wait  # noqa: F401
from tests.projects_preview_fake import Answer
from tests.test_projects_preview import Socket

P = "/api/projects"


@pytest.fixture(autouse=True)
def _clean():
    from app.billing import pricing
    from app.projects import engine, preview

    pricing.invalidate_price_cache()
    engine.reset()
    preview.reset()
    yield
    engine.reset()
    preview.reset()
    pricing.invalidate_price_cache()


# ------------------------------------------------------------------ 1. no pooled connection held while the computer is asked


async def test_no_pooled_connection_is_held_while_the_computer_is_asked(user, client, db, provider, monkeypatch):
    """Each call to the computer is made slow on purpose; while it waits, the
    request that made it must not have a pooled connection checked out."""
    from app.database import engine as db_engine
    from app.projects import engine, preview, relay

    pc, proj, thread = await loop._world(client, db, user, provider, files={"index.html": "<h1>hi</h1>", "package.json": '{"scripts": {"test": "x"}}'})
    pid = uuid.UUID(proj["id"])
    loop.Model(monkeypatch, [loop.call(("write_file", {"path": "index.html", "text": "<h1>new</h1>"})), loop.say("Done.")])
    turn = await loop._ask(client, user, thread, "Change it")
    assert (await loop._settled(client, user, turn["id"]))["status"] == "done"
    await db.close()
    await asyncio.sleep(0.1)
    baseline = db_engine.pool.checkedout()

    seen: dict[str, int] = {}
    real_request, real_stop = relay.request, engine.stop_project

    async def slow(sample: str) -> None:
        # Held for a while, as a slow computer would; the fewest seen over that time.
        least = None
        for _ in range(5):
            await asyncio.sleep(0.02)
            n = db_engine.pool.checkedout()
            least = n if least is None else min(least, n)
        seen[sample] = max(seen.get(sample, 0), least or 0)

    async def request(runner_id, user_id, op, *a, **k):
        await slow(op)
        return await real_request(runner_id, user_id, op, *a, **k)

    async def stop_project(project_id):
        await slow("stop_project")
        return await real_stop(project_id)

    monkeypatch.setattr(relay, "request", request)
    monkeypatch.setattr(engine, "stop_project", stop_project)
    h = hdr(user)

    assert (await client.get(f"{P}/{pid}/tree", headers=h)).status_code == 200
    assert (await client.get(f"{P}/{pid}/file", headers=h, params={"path": "index.html"})).status_code == 200
    assert (await client.get(f"{P}/{pid}/check-suggestions", headers=h)).status_code == 200
    assert (await client.get(f"{P}/turns/{turn['id']}/changes", headers=h, params={"path": "index.html"})).status_code == 200
    assert (await client.get(f"{P}/{pid}/docker-files", headers=h)).status_code == 200
    assert (await client.get(f"{P}/runners/{pc.runner_id}/folders/{proj['folder']['id']}/docker-files", headers=h)).status_code == 200
    r = await client.post(f"{P}/{pid}/rewind", headers=h, json={"turn_id": turn["id"]})
    assert r.status_code == 200, r.text
    assert (await client.post(f"{P}/{pid}/rewind/undo", headers=h)).status_code == 200
    # With a preview open: switching to Docker closes it, then the services are listed.
    assert (await client.post(f"{P}/{pid}/preview", headers=h, json={"static_dir": ""})).status_code == 200
    r = await client.patch(f"{P}/{pid}", headers=h, json={"uses_docker": True})
    assert r.status_code == 200 and r.json().get("preview_closed") is True, r.text
    assert (await client.get(f"{P}/{pid}/services", headers=h)).status_code == 200
    # Moved to another folder with a preview open, then deleted with one open.
    other = pc.add_folder("other")
    await pc.send_folders()
    await wait(lambda: relay.folder(uuid.UUID(pc.runner_id), other) is not None)
    assert (await client.post(f"{P}/{pid}/preview", headers=h, json={"static_dir": ""})).status_code == 200
    r = await client.post(f"{P}/{pid}/move", headers=h, json={"runner_id": pc.runner_id, "folder_id": other})
    assert r.status_code == 200, r.text
    pc.folders[other]["files"] = {"index.html": "x"}
    assert (await client.post(f"{P}/{pid}/preview", headers=h, json={"static_dir": ""})).status_code == 200
    assert (await client.delete(f"{P}/{pid}", headers=h)).status_code == 200

    for op in ("view.tree", "view.file", "cp.diff", "cp.take", "cp.restore", "preview.close", "preview.services", "stop_project"):
        assert op in seen, f"{op} was never asked: {sorted(seen)}"
    held = {op: n for op, n in seen.items() if n > baseline}
    assert not held, f"a pooled connection was held while the computer was asked (baseline {baseline}): {held}"


async def test_rewind_with_stop_holds_nothing_while_the_work_stops(user, client, db, provider, monkeypatch):
    from app.database import engine as db_engine
    from app.projects import engine

    pc, proj, thread = await loop._world(client, db, user, provider)
    from tests.projects_fake import Command

    pc.commands["npm test"] = Command(out=[("o", "running\n")], hold_after=1)
    loop.Model(monkeypatch, [loop.call(("run_command", {"command": "npm test"})), loop.say("Done.")])
    turn = await loop._ask(client, user, thread, "Test it")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked), 5)
    await db.close()
    await asyncio.sleep(0.05)
    baseline = db_engine.pool.checkedout()
    seen: list[int] = []
    real_stop = engine.stop_project

    async def stop_project(project_id):
        for _ in range(5):
            await asyncio.sleep(0.02)
            seen.append(db_engine.pool.checkedout())
        return await real_stop(project_id)

    monkeypatch.setattr(engine, "stop_project", stop_project)
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"], "stop": True})
    assert r.status_code == 200, r.text
    assert r.json()["stopped_first"] is True
    assert seen and min(seen) <= baseline, (baseline, seen)


# ------------------------------------------------------------------ 2. a preview's sockets end with it


async def _socket(client, user):
    from app.projects import preview

    pc, proj, url = await _app(client, user)
    pv = preview.of_project(uuid.UUID(proj["id"]))
    ws = await Socket(url + "hmr").open()
    await ws.hear("websocket.accept")
    assert (await ws.hear())["text"] == "hello from the app"
    return pc, proj, pv, ws


async def _app(client, user):
    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    pc.preview.apps[5173] = lambda ask: Answer(body=b"page")
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": 5173})
    assert r.status_code == 200, r.text
    return pc, proj, r.json()["preview"]["url"]


async def _closed(ws: Socket) -> int:
    msg = await ws.hear("websocket.close", seconds=3)
    return msg.get("code", 1000)


async def test_stopping_a_preview_closes_its_live_sockets(user, client, db):
    pc, proj, pv, ws = await _socket(client, user)
    assert (await client.delete(f"{P}/{proj['id']}/preview", headers=hdr(user))).status_code == 200
    assert await _closed(ws) == 1001
    await wait(lambda: pv.sockets == 0)


async def test_a_socket_ends_when_its_preview_runs_out_however_long_it_stays_open(user, client, db):
    from app.projects import preview

    pc, proj, pv, ws = await _socket(client, user)
    # An idle socket does not count as use: it does not keep the preview open.
    used = pv.used
    await asyncio.sleep(0.3)
    assert pv.used == used
    # Twelve hours old: the socket is closed at its next round, and the preview is let go of.
    pv.born -= preview.MAX_AGE_S + 1
    assert await _closed(ws) == 1001
    await wait(lambda: pv.sockets == 0)
    assert preview.of_project(uuid.UUID(proj["id"])) is None and pv.closed.is_set()


async def test_a_socket_ends_when_its_owner_may_no_longer_use_projects(user, client, db):
    from app.projects import preview

    pc, proj, pv, ws = await _socket(client, user)
    user.role = "user"
    await db.commit()
    pv.checked -= preview.RECHECK_S + 1
    assert await _closed(ws) == 1001
    await wait(lambda: pv.sockets == 0)
    assert preview.of_project(uuid.UUID(proj["id"])) is None
    user.role = "admin"
    await db.commit()


async def test_replacing_a_preview_closes_the_old_ones_sockets_and_leaves_the_new_one(user, client, db):
    from app.projects import preview

    pc, proj, pv, ws = await _socket(client, user)
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": 5173})
    assert r.status_code == 200
    assert await _closed(ws) == 1001
    await wait(lambda: pv.sockets == 0)
    await asyncio.sleep(0.1)
    # The old socket's goodbye to the computer did not take the new preview with it.
    assert preview.of_project(uuid.UUID(proj["id"])) is not None


# ------------------------------------------------------------------ 3. previews that ran out are stopped on the computer


async def test_the_sweeper_lets_go_of_a_preview_that_ran_out_and_stops_its_app_there(user, client, db):
    from app.projects import preview

    pc, proj, url = await _app(client, user)
    pid = uuid.UUID(proj["id"])
    pv = preview.of_project(pid)
    assert pc.preview.open
    pv.used -= preview.IDLE_S + 1
    assert await preview.sweep() == 1
    assert preview.of_project(pid) is None and pc.preview.open == {}
    assert await preview.sweep() == 0

    # One that ran out while being asked for (and was let go of then) is stopped there too.
    r = await client.post(f"{P}/{pid}/preview", headers=hdr(user), json={"port": 5173})
    url = r.json()["preview"]["url"]
    preview.of_project(pid).born -= preview.MAX_AGE_S + 1
    assert (await client.get(url)).status_code == 404
    assert pc.preview.open
    assert await preview.sweep() == 1 and pc.preview.open == {}

    # But never one started since.
    r = await client.post(f"{P}/{pid}/preview", headers=hdr(user), json={"port": 5173})
    url = r.json()["preview"]["url"]
    preview.of_project(pid).used -= preview.IDLE_S + 1
    assert (await client.get(url)).status_code == 404
    assert (await client.post(f"{P}/{pid}/preview", headers=hdr(user), json={"static_dir": ""})).status_code == 200
    assert await preview.sweep() == 0
    assert pc.preview.open and preview.of_project(pid) is not None


# ------------------------------------------------------------------ 4. wrong hellos are counted without growing for ever


def test_wrong_hellos_keep_no_empty_entries_and_a_flood_does_not_let_anyone_off(monkeypatch):
    from app.projects import relay

    relay._bad.clear()
    now = time.monotonic()
    # Asking about an address that never got anything wrong keeps nothing.
    assert relay._too_many_bad("198.51.100.1", now) is False
    assert "198.51.100.1" not in relay._bad
    # Old wrong hellos run out, and the address with them.
    relay._note_bad("198.51.100.2", now - relay.BAD_WINDOW_S - 1)
    assert relay._too_many_bad("198.51.100.2", now) is False and "198.51.100.2" not in relay._bad

    monkeypatch.setattr(relay, "MAX_BAD_ADDRESSES", 50)
    for _ in range(relay.MAX_BAD_HELLOS):
        relay._note_bad("203.0.113.66", now)
    assert relay._too_many_bad("203.0.113.66", now)
    relay._note_bad("203.0.113.67", now)
    relay._note_bad("203.0.113.67", now)
    for i in range(500):
        relay._note_bad(f"10.0.{i // 250}.{i % 250}", now)
        assert len(relay._bad) <= 51
    # The flood did not reset the address that is turned away.
    assert relay._too_many_bad("203.0.113.66", now)
    relay._bad.clear()


# ------------------------------------------------------------------ 5. what is kept for a computer or a project goes with it


async def test_removing_a_computer_and_deleting_a_project_leave_nothing_behind_in_memory(user, client, db):
    from app.projects import engine, picks, relay

    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    rid, pid = uuid.UUID(pc.runner_id), uuid.UUID(proj["id"])
    assert rid in picks._picks
    # Something was asked of it, and its gate for files put in pieces exists.
    assert (await client.get(f"{P}/{pid}/tree", headers=hdr(user))).status_code == 200
    engine.put_gate(pid)
    relay._recent.setdefault(rid, {})["old"] = None
    live = relay.link(rid)
    live.projects.add(pid)

    assert (await client.delete(f"{P}/{pid}", headers=hdr(user))).status_code == 200
    assert pid not in engine._put_gates and pid not in live.projects

    assert (await client.delete(f"{P}/runners/{pc.runner_id}", headers=hdr(user))).status_code == 200
    assert not relay.online(rid)
    assert rid not in relay._recent and rid not in relay._gone and rid not in relay._calls
    assert rid not in picks._picks


# ------------------------------------------------------------------ 6. a request whose caller went is not left at the computer


async def test_a_request_whose_caller_was_cancelled_is_cancelled_and_settled(user, client, db, monkeypatch):
    from app.projects import relay
    from tests.projects_fake import Command

    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    rid, uid = uuid.UUID(pc.runner_id), user.id
    pc.commands["sleep"] = Command(out=[("o", "x\n")], hold_after=1)
    # A durable one (a command) is left to finish when its waiter goes: that is the server going down.
    kept = await relay.start(rid, uid, "proc.run", {"command": "sleep"}, folder=proj["folder"]["id"], durable=True)
    waiter = asyncio.create_task(kept.result(timeout=60))
    await wait(lambda: kept.id in pc._running)
    waiter.cancel()
    await asyncio.gather(waiter, return_exceptions=True)
    await asyncio.sleep(0.1)
    assert not kept.fut.done() and not any(m.get("id") == kept.id for m in pc.heard)
    pc.release(kept.id)
    await wait(lambda: kept.fut.done())

    call = await relay.start(rid, uid, "proc.run", {"command": "sleep"}, folder=proj["folder"]["id"])
    waiter = asyncio.create_task(call.result(timeout=60))
    await wait(lambda: call.id in pc._running)
    waiter.cancel()
    await asyncio.gather(waiter, return_exceptions=True)
    # The computer was told to stop it, and its answer settled it.
    await wait(lambda: any(m.get("t") == "cancel" and m.get("id") == call.id for m in pc.heard))
    await wait(lambda: call.fut.done() and relay.in_flight(rid) == 0)

    # A computer that never answers: given up on here soon after.
    monkeypatch.setattr(relay, "ABANDONED_S", 0.1)
    pc._reader.cancel()
    await asyncio.gather(pc._reader, return_exceptions=True)
    pc._reader = None
    call = await relay.start(rid, uid, "proc.run", {"command": "sleep"}, folder=proj["folder"]["id"])
    waiter = asyncio.create_task(call.result(timeout=60))
    await asyncio.sleep(0.02)
    waiter.cancel()
    await asyncio.gather(waiter, return_exceptions=True)
    await wait(lambda: call.fut.done() and relay.in_flight(rid) == 0)
    assert call.id in relay._recent[rid]


async def test_a_new_folder_window_lets_go_of_the_old_ones_open_request(user, client, db, monkeypatch):
    from app.projects import picks, relay

    await turn_on(client, user)
    pc = await paired(client, user)
    rid, uid = uuid.UUID(pc.runner_id), user.id
    monkeypatch.setattr(relay, "ABANDONED_S", 0.1)
    # The computer answers nothing: the window stays open there.
    pc._reader.cancel()
    await asyncio.gather(pc._reader, return_exceptions=True)
    pc._reader = None
    first = await picks.start(rid, uid)
    # A folder turned up another way (a late choice), so the pick is over while its request is still open.
    picks._end(first, "picked", folder={"id": "f_x", "name": "x"})
    second = await picks.start(rid, uid)
    assert second is not first
    await wait(lambda: first.call.fut.done())
    assert first.call.id not in relay._calls.get(rid, {})
    assert second.call.id in relay._calls.get(rid, {})


# ------------------------------------------------------------------ 7. a burst of folder lists starts one round of work at a time


async def test_folder_lists_in_a_burst_coalesce_into_one_round_at_a_time(user, client, db, monkeypatch):
    from app.projects import engine, relay

    await turn_on(client, user)
    pc = await paired(client, user)
    rid = uuid.UUID(pc.runner_id)
    await asyncio.sleep(0.1)
    rounds, at_once, most = [], [0], [0]

    async def wake(runner_id, user_id):
        at_once[0] += 1
        most[0] = max(most[0], at_once[0])
        rounds.append(runner_id)
        await asyncio.sleep(0.1)
        at_once[0] -= 1

    monkeypatch.setattr(engine, "wake", wake)
    for i in range(20):
        pc.add_folder(f"f{i}")
        await pc.send_folders()
    # Every list has been heard, and the rounds they set going are over.
    await wait(lambda: len(relay.folders(rid)) == len(pc.folders), 5)
    await wait(lambda: rid not in relay._after_folders and rounds, 5)
    assert most[0] == 1
    assert 1 <= len(rounds) <= 3, rounds


# ------------------------------------------------------------------ 8. shutdown


async def test_shutdown_lets_go_of_everything_in_time(user, client, db, provider, monkeypatch):
    from app.billing import ledger
    from app.projects import asks, engine, preview, relay
    from tests.projects_fake import Command

    pc, proj, thread = await loop._world(client, db, user, provider)
    pid, rid = uuid.UUID(proj["id"]), uuid.UUID(pc.runner_id)
    pc.commands["npm test"] = Command(out=[("o", "running\n")], hold_after=1)
    loop.Model(monkeypatch, [loop.call(("run_command", {"command": "npm test"})), loop.say("Done.")])
    turn = await loop._ask(client, user, thread, "Test it")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked), 5)
    pc.preview.apps[5173] = lambda ask: Answer(body=b"page")
    assert (await client.post(f"{P}/{pid}/preview", headers=hdr(user), json={"port": 5173})).status_code == 200
    asks.start_sweeper()
    preview.start_sweeper()
    started = time.monotonic()
    await engine.shutdown(seconds=3)
    assert time.monotonic() - started < 10
    assert not engine.running(uuid.UUID(turn["id"]))
    assert asks._sweeper is None and preview._sweeper is None
    assert preview.of_project(pid) is None
    await wait(lambda: not relay.online(rid))
    assert not ledger._pending


# ------------------------------------------------------------------ 10. an agent is never run twice at once


async def test_an_agent_whose_old_task_is_still_ending_is_not_started_beside_it(monkeypatch):
    from app.projects import crew

    crew.reset()
    started: list[uuid.UUID] = []
    release = asyncio.Event()

    async def agent_task(c, agent_id, resume):
        started.append(agent_id)
        await release.wait()

    monkeypatch.setattr(crew, "_agent_task", agent_task)
    turn = uuid.uuid4()
    agent = uuid.uuid4()
    old = crew._crews[turn] = crew.Crew(turn_id=turn, project_id=uuid.uuid4(), user_id=uuid.uuid4(), thread_id=uuid.uuid4())
    crew._launch(old, agent)
    await asyncio.sleep(0)
    assert started == [agent]
    # The prompt let go of its crew while that agent was still ending; it is carried on with a new crew.
    crew.forget(turn)
    new = crew._crews[turn] = crew.Crew(turn_id=turn, project_id=old.project_id, user_id=old.user_id, thread_id=old.thread_id)
    crew._launch(new, agent, resume=True)
    crew._launch(new, agent, resume=True)
    await asyncio.sleep(0.05)
    assert started == [agent], "started again beside the one still going"
    release.set()
    await wait(lambda: len(started) == 2)
    await asyncio.sleep(0.05)
    assert len(started) == 2, "carried on once, not once per ask"
    crew.reset()


async def test_halting_cancels_agents_that_outlast_the_wait(monkeypatch):
    from app.projects import crew, engine

    crew.reset()
    monkeypatch.setattr(crew, "HALT_WAIT_S", 0.05)
    turn, agent = uuid.uuid4(), uuid.uuid4()
    c = crew._crews[turn] = crew.Crew(turn_id=turn, project_id=uuid.uuid4(), user_id=uuid.uuid4(), thread_id=uuid.uuid4())

    async def stubborn():
        while True:
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                raise

    task = asyncio.create_task(stubborn())
    c.tasks[agent] = task
    c.runs[agent] = engine.Run(turn_id=turn, user_id=c.user_id, project_id=c.project_id, thread_id=c.thread_id, agent_id=agent)
    run = engine.Run(turn_id=turn, user_id=c.user_id, project_id=c.project_id, thread_id=c.thread_id)
    await crew.halt(run, stopped=False)
    assert task.done()
    crew.reset()


# ------------------------------------------------------------------ 13. a picture's small copy


async def test_a_pictures_small_copy_is_made_once_kept_beside_it_and_removed_with_it(user, client, db):
    import io

    from PIL import Image

    from app.files import storage
    from app.projects import attach

    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    big = Image.new("RGB", (640, 480))
    for x in range(0, 640, 8):
        for y in range(0, 480, 8):
            big.putpixel((x, y), ((x * 37) % 256, (y * 53) % 256, 90))
    raw = io.BytesIO()
    big.save(raw, format="PNG")
    r = await client.post(f"{P}/{proj['id']}/attachments", headers=hdr(user), files={"file": ("shot.png", raw.getvalue(), "image/png")})
    assert r.status_code == 201, r.text
    att = r.json()
    from app.projects.models import ProjAttachment

    row = await db.get(ProjAttachment, uuid.UUID(att["id"]))
    small_rel = attach.thumb_path(row.storage_path, 96)
    assert not storage.absolute_path(small_rel).exists()

    r = await client.get(f"{P}/attachments/{att['id']}/content", headers=hdr(user), params={"w": 96})
    assert r.status_code == 200 and r.headers["content-type"] == "image/webp", r.text
    assert len(r.content) < len(raw.getvalue())
    with Image.open(io.BytesIO(r.content)) as got:
        assert max(got.size) <= 96 and got.size == (96, 72)
    assert storage.absolute_path(small_rel).is_file()
    # Asked again: the same file, not made again.
    made = storage.absolute_path(small_rel).stat().st_mtime_ns
    assert (await client.get(f"{P}/attachments/{att['id']}/content", headers=hdr(user), params={"w": 96})).status_code == 200
    assert storage.absolute_path(small_rel).stat().st_mtime_ns == made
    # Only the width a message draws, and only of a picture.
    assert (await client.get(f"{P}/attachments/{att['id']}/content", headers=hdr(user), params={"w": 4000})).status_code == 404
    r = await client.post(f"{P}/{proj['id']}/attachments", headers=hdr(user), files={"file": ("notes.txt", b"hello", "text/plain")})
    assert (await client.get(f"{P}/attachments/{r.json()['id']}/content", headers=hdr(user), params={"w": 96})).status_code == 404
    # Someone else gets nothing.
    other = await person(db, "admin")
    assert (await client.get(f"{P}/attachments/{att['id']}/content", headers=hdr(other), params={"w": 96})).status_code == 404

    # Taken back before it was sent: the picture and its small copy go.
    assert (await client.delete(f"{P}/attachments/{att['id']}", headers=hdr(user))).status_code == 200
    assert not storage.absolute_path(row.storage_path).exists()
    assert not storage.absolute_path(small_rel).exists()
