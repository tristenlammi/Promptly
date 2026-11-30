"""Projects: Docker projects, any file put in the project, and reading an attachment again.

* "This project uses Docker" is said on **every** ``sandbox.ensure`` (true
  or false, never left out), is only ever changed by the owner, and only
  while the project is idle.
* A folder with Docker files is offered Docker; asking switches nothing.
* A command that needs ``docker`` in a plain project tells the model to ask
  the owner; nothing is switched.
* ``docker_unavailable`` / ``docker_not_ready`` / ``docker_wall`` (and a
  Promptly Desktop too old to know Docker projects) fail the request with
  one plain sentence, the computer's own words under Details, and nothing
  else asked of the folder.
* The model of a Docker project is told what Docker it has.
* ``preview.services`` for the owner's page.
* "Put this in the project" for bytes: ``fs.put_begin`` / ``fs.put_chunk``
  / ``fs.put_end``, a hash that doesn't match, a piece refused (the put is
  given up), Stop in the middle (given up before the closing checkpoint),
  too large, an older runner, and no checkpoint while a put is open.
* ``read_attachment``: this project's owner's files only.
* A scanned PDF is read the way the chat reads one.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import os
import uuid

import pytest

from tests.projects_fake import Command, client, hdr, paired, person, project, turn_on, wait  # noqa: F401
from tests.test_projects_loop import Model, _files, _settled, call, say
from tests.test_projects_loop import _world as _lone_world

P = "/api/projects"


@pytest.fixture(autouse=True)
def _clean_engine():
    from app.billing import pricing
    from app.projects import engine

    pricing.invalidate_price_cache()
    engine.reset()
    yield
    engine.reset()
    pricing.invalidate_price_cache()


def _png(side: int = 64) -> bytes:
    """A picture that does not shrink: ``side`` 512 is about 790 KB, so it goes in several pieces."""
    from PIL import Image

    out = io.BytesIO()
    Image.frombytes("RGB", (side, side), os.urandom(side * side * 3)).save(out, format="PNG")
    return out.getvalue()


def _scan_pdf() -> bytes:
    """A PDF with a page and no text of its own (what a scan is to the reader)."""
    from pypdf import PdfWriter

    w = PdfWriter()
    w.add_blank_page(width=200, height=200)
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()


async def _attach(client, user, proj, name, data, mime, expect=201):
    r = await client.post(f"{P}/{proj['id']}/attachments", headers=hdr(user), files={"file": (name, data, mime)})
    assert r.status_code == expect, r.text
    return r.json()


async def _send(client, user, thread, prompt="Do the thing", attachments=None, expect=202):
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": prompt, "attachments": attachments or []})
    assert r.status_code == expect, r.text
    return r.json()


async def _docker(client, user, proj, on=True, expect=200):
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": on})
    assert r.status_code == expect, r.text
    return r.json()


def _ops(pc, *names):
    """The ops the computer was asked, in order (all but the folder dialog, or only those named)."""
    return [m["op"] for m in pc.asked if (m["op"] in names if names else m["op"] != "folder.pick")]


async def _project_says(client, user, proj, key, want, seconds=3.0):
    for _ in range(int(seconds / 0.02)):
        got = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
        if (got["computer"] or {}).get(key, "?") == want:
            return got
        await asyncio.sleep(0.02)
    raise AssertionError(f"{key} is {(got['computer'] or {}).get(key)!r}")


# ------------------------------------------------------------------ A. the kind of project


async def test_the_kind_is_said_on_every_sandbox_ensure_and_the_model_of_a_docker_project_is_told(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    assert proj["uses_docker"] is False and proj["computer"]["docker"] == {"available": True, "reason": ""}
    model = Model(monkeypatch, [say("Nothing to do."), say("Still nothing.")])
    t = await _settled(client, user, (await _send(client, user, thread))["id"])
    assert t["status"] == "done", t
    # A plain project says so out loud: the field is never left out.
    assert pc.ensures == [{"docker": False}]
    assert "Docker project" not in model.asked[0]["system"]

    proj = await _docker(client, user, proj, True)
    assert proj["uses_docker"] is True and proj["docker_offer"] is False
    t = await _settled(client, user, (await _send(client, user, thread, "Again"))["id"])
    assert t["status"] == "done", t
    assert pc.ensures == [{"docker": False}, {"docker": True}]
    folder = pc.folders[proj["folder"]["id"]]
    assert folder["docker"] is True and folder["remade"] == 1 and _files(pc, proj) == {"README.md": "hello"}
    system = model.asked[1]["system"]
    assert "## This is a Docker project" in system and "docker compose" in system
    for must in ("--privileged", "host networking", "/var/run/docker.sock", "publish its port", "Nothing outside the sandbox is reachable"):
        assert must in system, must
    # No copy here: the cold-build note is for a builder's copy only.
    assert "Your copy has a Docker of its own" not in system


async def test_a_project_can_be_made_a_docker_project_when_it_is_created(user, client, db, provider, monkeypatch):
    await turn_on(client, user)
    pc = await paired(client, user)
    pc.picks.append(("stack", {"compose.yaml": "services: {}\n"}))
    folder = (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))).json()["folder"]
    r = await client.post(P, headers=hdr(user), json={"name": "Stack", "runner_id": pc.runner_id, "folder_id": folder["id"], "budget_micros": 5_000_000, "uses_docker": True})
    assert r.status_code == 201, r.text
    assert r.json()["uses_docker"] is True and r.json()["docker_offer"] is False
    got = (await client.get(f"{P}/{r.json()['id']}", headers=hdr(user))).json()
    assert got["uses_docker"] is True and (await client.get(f"{P}/{got['id']}/docker-files", headers=hdr(user))).json() == {"offer": False, "found": []}


async def test_the_kind_changes_only_while_the_project_is_idle(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    pc.commands["slow"] = Command(out=[("o", "working\n")], hold_after=1)
    Model(monkeypatch, [call(("run_command", {"command": "slow"})), say("Done.")])
    turn = await _send(client, user, thread, "Run it")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": True})
    assert r.status_code == 409 and "in the middle of something" in r.json()["detail"]
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["uses_docker"] is False
    # Saying what it already is changes nothing and is not refused.
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": False})).status_code == 200
    pc.release()
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    assert (await _docker(client, user, proj, True))["uses_docker"] is True
    # A paused request is still "in the middle of something".
    pc.fail["sandbox.ensure"] = ("Pause was pressed.", "paused")
    turn = await _send(client, user, thread, "Again")
    assert (await _settled(client, user, turn["id"]))["status"] == "paused"
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": False})).status_code == 409
    # Someone else's project is not there at all.
    other = await person(db, "admin")
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(other), json={"uses_docker": False})).status_code == 404


async def test_a_folder_with_docker_files_is_offered_docker_and_asking_switches_nothing(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "x", "docker-compose.yml": "services: {}\n", "Dockerfile": "FROM scratch\n", "sub/compose.yaml": "no"})
    fid = proj["folder"]["id"]
    assert proj["docker_offer"] is True
    r = await client.get(f"{P}/runners/{pc.runner_id}/folders/{fid}/docker-files", headers=hdr(user))
    assert r.status_code == 200 and r.json() == {"found": ["docker-compose.yml", "Dockerfile"]}
    r = await client.get(f"{P}/{proj['id']}/docker-files", headers=hdr(user))
    assert r.json() == {"offer": True, "found": ["docker-compose.yml", "Dockerfile"]}
    # Looked at with the owner's read-only list, top level only; nothing read, nothing switched.
    assert set(_ops(pc)) == {"view.tree"} and all(m["args"]["depth"] == 1 for m in pc.asked if m["op"] == "view.tree")
    got = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
    assert got["uses_docker"] is False and got["docker_offer"] is True
    # A run of a project that was only offered Docker is still a plain one.
    Model(monkeypatch, [say("Nothing.")])
    assert (await _settled(client, user, (await _send(client, user, thread))["id"]))["status"] == "done"
    assert pc.ensures == [{"docker": False}]
    # "Not now": never offered again, and the computer is not even asked.
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"docker_offer": False})
    assert r.status_code == 200 and r.json()["docker_offer"] is False and r.json()["uses_docker"] is False
    before = len(pc.asked)
    assert (await client.get(f"{P}/{proj['id']}/docker-files", headers=hdr(user))).json() == {"offer": False, "found": []}
    assert len(pc.asked) == before
    # A folder with none, a folder id the computer never named, a computer that is away: no offer, no error.
    assert (await client.get(f"{P}/runners/{pc.runner_id}/folders/f_nosuchfolder0000000/docker-files", headers=hdr(user))).json() == {"found": []}
    other = await person(db, "admin")
    assert (await client.get(f"{P}/runners/{pc.runner_id}/folders/{fid}/docker-files", headers=hdr(other))).status_code == 404
    await pc.drop()
    assert (await client.get(f"{P}/runners/{pc.runner_id}/folders/{fid}/docker-files", headers=hdr(user))).json() == {"found": []}


async def test_docker_missing_in_a_plain_project_tells_the_model_to_ask_the_owner_and_switches_nothing(user, client, db, provider, monkeypatch):
    from app.projects import tools

    pc, proj, thread = await _lone_world(client, db, user, provider)
    pc.commands["sh -c 'docker build .'"] = Command(out=[("e", "sh: 1: docker: not found\n")], exit=1)
    pc.commands["ls"] = Command(out=[("o", "README.md\n")])
    model = Model(monkeypatch, [call(("run_command", {"command": "docker compose up -d"})), call(("run_command", {"command": "sh -c 'docker build .'"})), call(("run_command", {"command": "ls"})), say("I need Docker.")])
    t = await _settled(client, user, (await _send(client, user, thread, "Start the stack"))["id"])
    assert t["status"] == "done", t
    results = [s["payload"] for s in t["steps"] if s["kind"] == "result"]
    for r in results[:2]:
        assert r["ok"] is True and "this project is not a Docker project" in r["data"]["note"] and "ask_owner" in r["data"]["note"]
    assert "note" not in results[2]["data"]
    # The model reads it as part of the tool's result.
    assert "not a Docker project" in str(model.asked[1]["messages"][-1]["content"])
    # Only the owner switches: nothing was changed, and the sandbox was asked for as a plain one.
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["uses_docker"] is False and pc.ensures == [{"docker": False}]
    # A subagent can't ask the owner: it is told to say so to the orchestrator.
    assert "orchestrator must ask the owner" in tools.docker_hint("docker ps", {"exit": 127}, can_ask=False)
    # Not every failure that mentions docker, and never in a Docker project (the engine does not ask there).
    assert tools.docker_hint("cat docker-notes.md", {"exit": 127}, can_ask=True) is None
    assert tools.docker_hint("docker build .", {"exit": 1, "head": "error: failed to solve"}, can_ask=True) is None


def test_what_each_kind_of_agent_is_told_about_docker():
    from app.projects import memory

    assert memory.docker_block(False) == "" and memory.docker_block(False, "orchestrator") == ""
    lone, copy, lead = memory.docker_block(True), memory.docker_block(True, copy=True), memory.docker_block(True, "orchestrator")
    assert "Your copy has a Docker of its own" in copy and "first build here starts from nothing" in copy and copy.startswith(lone)
    # The orchestrator is told a copy's first build is a cold one, so it does not fan heavy builds out.
    assert "cold one" in lead and "Do not split work across several builders" in lead and "run_command" not in lead
    assert "## This is a Docker project" in memory.system_prompt(project_name="x", rules=None, decisions=[], work=[], check_commands=None, docker=True)


# ------------------------------------------------------------------ B. when the sandbox can't be had


@pytest.mark.parametrize(
    ("code", "said", "detail"),
    [
        ("docker_unavailable", "isn't set up for Docker projects yet", "Sysbox is not installed"),
        ("docker_not_ready", "didn't start in time", "dockerd: timeout"),
        ("docker_wall", "safety check for Docker sandboxes didn't pass", "found a way out"),
    ],
)
async def test_a_docker_sandbox_that_cannot_be_had_fails_plainly_with_the_reason_under_details(user, client, db, provider, monkeypatch, code, said, detail):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    await _docker(client, user, proj, True)
    pc.docker_fail = code
    model = Model(monkeypatch, [say("never")])
    t = await _settled(client, user, (await _send(client, user, thread))["id"])
    assert t["status"] == "failed", t
    s = t["summary"]
    assert said in s["error"] and detail in s["error_detail"] and s["error_code"] == code and s["not_started"] == "sandbox"
    # Nothing else was asked of the folder, no model was called, and it is not tried again by itself.
    assert _ops(pc) == ["sandbox.ensure"] and pc.ensures == [{"docker": True}] and model.asked == []
    # The owner's Continue asks again; the computer is still told it is a Docker project.
    pc.docker_fail = None
    r = await client.post(f"{P}/turns/{t['id']}/resume", headers=hdr(user))
    assert r.status_code == 200, r.text
    assert (await _settled(client, user, t["id"]))["status"] == "done" and pc.ensures == [{"docker": True}, {"docker": True}]


async def test_a_promptly_desktop_too_old_for_docker_projects_is_said_and_no_plain_sandbox_is_used(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    await _docker(client, user, proj, True)
    pc.old = True  # ignores ``docker`` and answers without the field
    model = Model(monkeypatch, [say("never")])
    t = await _settled(client, user, (await _send(client, user, thread))["id"])
    assert t["status"] == "failed" and t["summary"]["error_code"] == "docker_old" and "too old for Docker projects" in t["summary"]["error"]
    assert model.asked == [] and "cp.take" not in _ops(pc)


async def test_the_computer_says_whether_it_can_do_docker_projects(user, client, db, provider):
    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    assert proj["computer"]["docker"] == {"available": True, "reason": ""}
    await pc.drop()
    pc.docker_hello = {"available": False, "reason": "Sysbox is not installed\x07 on it", "extra": "x" * 5000}
    await pc.connect()
    await _project_says(client, user, proj, "docker", {"available": False, "reason": "Sysbox is not installed  on it"})
    # An older Promptly Desktop doesn't say: None, and nothing is refused on the strength of it.
    await pc.drop()
    pc.docker_hello = None
    await pc.connect()
    await _project_says(client, user, proj, "docker", None)
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": True})).status_code == 200


# ------------------------------------------------------------------ C. services


async def test_the_services_of_a_docker_project(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    # A plain project: said without asking the computer.
    assert (await client.get(f"{P}/{proj['id']}/services", headers=hdr(user))).json() == {"docker": False, "compose": False, "services": [], "note": None}
    assert _ops(pc) == []
    await _docker(client, user, proj, True)
    # No sandbox is running yet, and asking starts none.
    assert (await client.get(f"{P}/{proj['id']}/services", headers=hdr(user))).json()["docker"] is False and pc.ensures == []
    Model(monkeypatch, [say("Up.")])
    assert (await _settled(client, user, (await _send(client, user, thread))["id"]))["status"] == "done"
    r = (await client.get(f"{P}/{proj['id']}/services", headers=hdr(user))).json()
    assert r["docker"] is True and r["compose"] is False and "no configuration file" in r["note"]
    pc.folders[proj["folder"]["id"]]["services"] = [
        {"service": "web", "name": "stack-web-1", "state": "running", "health": "healthy", "ports": [{"published": 8080, "target": 80, "protocol": "tcp"}, {"published": "x"}], "container": "not passed on"},
        {"service": "db", "name": "stack-db-1", "state": "exited", "health": "", "ports": []},
    ]
    r = (await client.get(f"{P}/{proj['id']}/services", headers=hdr(user))).json()
    assert r == {
        "docker": True,
        "compose": True,
        "note": None,
        "services": [
            {"service": "db", "name": "stack-db-1", "state": "exited", "health": "", "ports": []},
            {"service": "web", "name": "stack-web-1", "state": "running", "health": "healthy", "ports": [{"published": 8080, "target": 80, "protocol": "tcp"}]},
        ],
    }
    sent = [m for m in pc.asked if m["op"] == "preview.services"][-1]
    # About the folder's own sandbox, naming nothing but (optionally) a folder inside the project.
    assert sent["args"] == {} and sent["folder"] == proj["folder"]["id"] and "sandbox" not in sent
    assert (await client.get(f"{P}/{proj['id']}/services?dir=apps/api", headers=hdr(user))).status_code == 200
    assert [m for m in pc.asked if m["op"] == "preview.services"][-1]["args"] == {"dir": "apps/api"}
    for bad in ("../x", "a b", "-rf", "a/-b", "/etc", "a;b"):
        assert (await client.get(f"{P}/{proj['id']}/services", params={"dir": bad}, headers=hdr(user))).status_code == 422, bad
    # An older Promptly Desktop, someone else, a computer that is away.
    pc.old = True
    r = await client.get(f"{P}/{proj['id']}/services", headers=hdr(user))
    assert r.status_code == 409 and "too old to list a project's services" in r.json()["detail"]
    assert (await client.get(f"{P}/{proj['id']}/services", headers=hdr(await person(db, "admin")))).status_code == 404
    await pc.drop()
    assert (await client.get(f"{P}/{proj['id']}/services", headers=hdr(user))).status_code == 409


async def test_the_agent_can_list_the_services_too(user, client, db, provider, monkeypatch):
    from app.projects import tools

    pc, proj, thread = await _lone_world(client, db, user, provider)
    model = Model(monkeypatch, [call(("preview_services", {})), say("Not a Docker project."), call(("preview_services", {}), ("preview_services", {"dir": "../x"}), ("preview_services", {"dir": "a b"})), say("web is up on 8080."), call(("preview_services", {})), say("Too old.")])
    t = await _settled(client, user, (await _send(client, user, thread))["id"])
    got = next(s["payload"] for s in t["steps"] if s["kind"] == "result")
    # A plain project: said without asking the computer.
    assert got["ok"] is True and got["data"]["docker"] is False and "not a Docker project" in got["data"]["note"] and "preview.services" not in _ops(pc)
    await _docker(client, user, proj, True)
    pc.folders[proj["folder"]["id"]]["services"] = [{"service": "web", "name": "s-web-1", "state": "running", "health": "", "ports": [{"published": 8080, "target": 80, "protocol": "tcp"}]}]
    t = await _settled(client, user, (await _send(client, user, thread, "What is up?"))["id"])
    got = [s["payload"] for s in t["steps"] if s["kind"] == "result"]
    assert got[0]["ok"] is True and got[0]["data"]["services"] == [{"service": "web", "name": "s-web-1", "state": "running", "health": "", "ports": [{"published": 8080, "target": 80, "protocol": "tcp"}]}]
    assert got[1]["ok"] is False and got[1]["code"] == "outside" and got[2]["ok"] is False and got[2]["code"] in ("outside", "bad_call")
    sent = [m for m in pc.asked if m["op"] == "preview.services"]
    # Once, about the folder's own sandbox, and never kept by the runner.
    assert len(sent) == 1 and sent[0]["args"] == {} and "sandbox" not in sent[0] and sent[0]["id"] not in pc.outbox
    assert "preview_services lists what is running" in model.asked[2]["system"]
    pc.old = True
    pc.folders[proj["folder"]["id"]]["docker"] = True
    t = await _settled(client, user, (await _send(client, user, thread, "Again"))["id"])
    # (An older app fails the Docker sandbox itself first: the request says so and nothing is asked.)
    assert t["status"] == "failed" and t["summary"]["error_code"] == "docker_old"
    # Who has it: whoever works in the folder or plans; not a scout, a reviewer or an adviser.
    assert {r for r, names in tools.BY_ROLE.items() if "preview_services" in names} == {"orchestrator", "builder"} and "preview_services" in tools.LONE


# ------------------------------------------------------------------ D. any file put in the project


async def test_a_picture_is_put_in_the_project_in_pieces_inside_the_checkpoint_and_a_rewind_takes_it_away(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    fid = proj["folder"]["id"]
    model = Model(monkeypatch, [say("Got it.")])
    data = _png(512)
    assert len(data) > 2 * 262_144
    pic = await _attach(client, user, proj, "shot.png", data, "image/png")
    assert pic["can_put"] is True and pic["put_as"] == "file"
    from app.projects import events

    heard = events.subscribe(user.id)
    turn = await _send(client, user, thread, "Use this picture", [{"id": pic["id"], "unseen_ok": True, "put_path": "assets/shot.png"}])
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t
    kinds = [s["kind"] for s in t["steps"]]
    assert kinds[:4] == ["checkpoint", "put", "put_done", "model"]
    put, done = t["steps"][1], t["steps"][2]
    assert put["payload"] == {"att": pic["id"], "name": "shot.png", "path": "assets/shot.png", "src": "prompt", "size": len(data)}
    assert done["payload"]["ok"] is True and done["payload"]["created"] is True and done["request_id"] == put["request_id"]
    # begin (size and SHA-256 promised, under the step's id), the pieces in order, end. Nothing else in between.
    ops = [m for m in pc.asked if m["op"].startswith("fs.put_")]
    assert [m["op"] for m in ops] == ["fs.put_begin", *["fs.put_chunk"] * (len(ops) - 2), "fs.put_end"] and len(ops) > 3
    begin = ops[0]
    assert begin["id"] == put["request_id"] and begin["args"] == {"path": "assets/shot.png", "size": len(data), "sha256": hashlib.sha256(data).hexdigest()} and begin.get("sandbox")
    chunks = [m for m in ops if m["op"] == "fs.put_chunk"]
    assert [m["args"]["seq"] for m in chunks] == list(range(1, len(chunks) + 1)) and len(chunks) == -(-len(data) // 262_144)
    assert all(len(m["args"]["data"]) <= 349_528 for m in chunks)
    # The pieces are not kept by the runner and nothing of them is in a step.
    assert all(m["id"] not in pc.outbox for m in chunks) and begin["id"] in pc.outbox
    assert pc.blobs[fid]["assets/shot.png"] == data and pc.puts == {}
    assert not any(".promptly-put-" in path for path in _files(pc, proj))
    # No checkpoint, check or landing was asked while the put was open, and the order on the line shows it.
    assert pc.during_put == []
    order = [m["op"] for m in pc.asked if m["op"] in ("cp.take", "fs.put_begin", "fs.put_end")]
    assert order == ["cp.take", "fs.put_begin", "fs.put_end", "cp.take"]
    # Progress went to the owner's page as it arrived (live, not stored).
    said = []
    while not heard.empty():
        e = heard.get_nowait()
        if e.get("ev") == "put":
            said.append((e["att"], e["src"], e["sent"], e["size"]))
    events.unsubscribe(user.id, heard)
    assert len(said) == len(chunks) and said[-1] == (pic["id"], "prompt", len(data), len(data)) and [s[2] for s in said] == sorted(s[2] for s in said)
    assert "It was put in the project folder at assets/shot.png." in str(model.asked[0]["messages"][0]["content"])
    # One of the prompt's changes, so a rewind takes it away.
    assert any(f["path"] == "assets/shot.png" and f["change"] == "added" for f in t["summary"]["files"])
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"]})
    assert r.status_code == 200 and "assets/shot.png" not in _files(pc, proj)


@pytest.mark.parametrize(
    ("op", "code", "said", "given_up"),
    [
        ("fs.put_end", "bad_hash", "didn't arrive on your computer whole", False),
        ("fs.put_end", "wrong_size", "didn't arrive on your computer whole", False),
        ("fs.put_chunk", "out_of_order", "That is not the next piece", True),
        ("fs.put_chunk", "no_put", "let go of the file", False),
        ("fs.put_begin", "too_large", "too big to put in the project", False),
        ("fs.put_begin", "busy", "taking other files", False),
    ],
)
async def test_a_put_that_does_not_go_through_is_said_and_nothing_is_left_open(user, client, db, provider, monkeypatch, op, code, said, given_up):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    model = Model(monkeypatch, [say("Noted.")])
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    pc.fail_once[op] = [({"out_of_order": "That is not the next piece."}.get(code, "the runner's own words"), code)]
    turn = await _send(client, user, thread, "Use this", [{"id": pic["id"], "unseen_ok": True, "put_path": "assets/shot.png"}])
    t = await _settled(client, user, turn["id"])
    # The request itself goes on: the file is still attached for the AI, which is told it was not put.
    assert t["status"] == "done", t
    done = next(s["payload"] for s in t["steps"] if s["kind"] == "put_done")
    assert done["ok"] is False and done["code"] == code and said in done["error"]
    assert "but that did not work" in str(model.asked[0]["messages"][0]["content"])
    assert "assets/shot.png" not in _files(pc, proj)
    # A put the runner still held is given up; one it had already let go of is not asked about.
    assert ("fs.put_abort" in _ops(pc)) is given_up
    assert pc.during_put == []


async def test_stop_in_the_middle_of_a_put_gives_it_up_before_the_closing_checkpoint(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    Model(monkeypatch, [say("never")])
    pic = await _attach(client, user, proj, "shot.png", _png(512), "image/png")
    pc.put_hold = asyncio.Event()
    turn = await _send(client, user, thread, "Use this", [{"id": pic["id"], "unseen_ok": True, "put_path": "assets/shot.png"}])
    await asyncio.wait_for(pc.put_waiting.wait(), 5)
    assert len(pc.puts) == 1 and any(".promptly-put-" in p for p in _files(pc, proj))
    assert (await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))).status_code == 200
    await asyncio.sleep(0.05)
    pc.put_hold.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "stopped", t
    done = next(s["payload"] for s in t["steps"] if s["kind"] == "put_done")
    assert done["ok"] is False and done["code"] == "cancelled"
    ops = _ops(pc)
    # Given up, and only then the closing save of the folder: the half-written file is in no checkpoint.
    assert "fs.put_abort" in ops and "fs.put_end" not in ops and ops.index("fs.put_abort") < len(ops) - 1 - ops[::-1].index("cp.take")
    assert pc.puts == {} and pc.during_put == [] and not any(".promptly-put-" in p for p in _files(pc, proj))
    assert all(not any(".promptly-put-" in p for p in cp["files"]) for cp in pc.folders[proj["folder"]["id"]]["checkpoints"].values())
    assert t["summary"]["files"] == []


async def test_no_checkpoint_is_asked_while_a_put_is_open_in_the_project(user, client, db, provider, monkeypatch):
    from app.projects import engine

    pc, proj, thread = await _lone_world(client, db, user, provider)
    Model(monkeypatch, [say("Done.")])
    gate = engine.put_gate(uuid.UUID(proj["id"]))
    await gate.acquire()  # as a put in this project holds it
    try:
        turn = await _send(client, user, thread)
        await wait(lambda: "sandbox.ensure" in _ops(pc))
        await asyncio.sleep(0.2)
        assert "cp.take" not in _ops(pc)
        # Looking is never held up.
        assert (await client.get(f"{P}/{proj['id']}/tree", headers=hdr(user))).status_code == 200
    finally:
        gate.release()
    assert (await _settled(client, user, turn["id"]))["status"] == "done" and _ops(pc).count("cp.take") == 2
    # Stop is still heard while a checkpoint waits for a put.
    await gate.acquire()
    try:
        turn = await _send(client, user, thread, "Again")
        await asyncio.sleep(0.2)
        assert (await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))).status_code == 200
    finally:
        gate.release()
    assert (await _settled(client, user, turn["id"]))["status"] == "stopped"


async def test_an_older_promptly_desktop_cannot_take_bytes_and_says_update_while_text_still_goes(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    pc.old = True
    model = Model(monkeypatch, [say("Noted."), say("Read.")])
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["binary_puts"] is None
    turn = await _send(client, user, thread, "Use this", [{"id": pic["id"], "unseen_ok": True, "put_path": "assets/shot.png"}])
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t
    done = next(s["payload"] for s in t["steps"] if s["kind"] == "put_done")
    assert done["ok"] is False and done["code"] == "old_runner" and "Update Promptly Desktop on that computer" in done["error"]
    assert _ops(pc, "fs.put_begin", "fs.put_chunk", "fs.put_end", "fs.put_abort") == ["fs.put_begin"]
    assert "but that did not work" in str(model.asked[0]["messages"][0]["content"])
    # Now it is known: said before anything is sent, and the page is told.
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["binary_puts"] is False
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "x", "attachments": [{"id": pic["id"], "unseen_ok": True, "put_path": "assets/shot.png"}]})
    assert r.status_code == 422 and "Update Promptly Desktop on that computer" in r.json()["detail"]
    # Without "put" the picture still goes to the AI, and small plain text is still put, with the ordinary fs.write.
    doc = await _attach(client, user, proj, "notes.md", b"# Notes\n", "text/markdown")
    turn = await _send(client, user, thread, "And this", [{"id": doc["id"], "put_path": "docs/notes.md"}, {"id": pic["id"], "unseen_ok": True}])
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and _files(pc, proj)["docs/notes.md"] == "# Notes\n"
    # A new line (an updated app dials in again) is asked afresh.
    await pc.drop()
    pc.old = False
    await pc.connect()
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["binary_puts"] is None


# ------------------------------------------------------------------ E. reading an attachment again, and scans


async def test_read_attachment_gives_this_projects_owners_file_and_nothing_else(user, client, db, provider, monkeypatch):
    from app.projects import attach, tools

    pc, proj, thread = await _lone_world(client, db, user, provider)
    doc = await _attach(client, user, proj, "brief.md", b"# Brief\nMake it blue.\n", "text/markdown")
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    # Another project of the same owner, and another person's project.
    pc.picks.append(("second", {"README.md": "x"}))
    folder = (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))).json()["folder"]
    second = (await client.post(P, headers=hdr(user), json={"name": "Second", "runner_id": pc.runner_id, "folder_id": folder["id"], "budget_micros": 5_000_000})).json()
    elsewhere = await _attach(client, user, second, "secret.md", b"another project's\n", "text/markdown")
    model = Model(
        monkeypatch,
        [
            say("Blue it is."),
            call(("read_attachment", {"id": doc["id"]}), ("read_attachment", {"id": elsewhere["id"]}), ("read_attachment", {"id": str(uuid.uuid4())}), ("read_attachment", {"id": pic["id"]}), ("read_attachment", {"id": "not-an-id"})),
            say("Read again."),
        ],
    )
    t1 = await _settled(client, user, (await _send(client, user, thread, "Follow the brief", [{"id": doc["id"]}]))["id"])
    assert t1["status"] == "done"
    t2 = await _settled(client, user, (await _send(client, user, thread, "What did the brief say again?"))["id"])
    assert t2["status"] == "done", t2
    # A later request is not sent the file again: it is named, with how to read it.
    earlier = str(model.asked[1]["messages"][0]["content"])
    assert f"brief.md (attachment id {doc['id']})" in earlier and "read_attachment" in earlier and "Make it blue" not in earlier
    got = [s["payload"] for s in t2["steps"] if s["kind"] == "result"]
    assert got[0]["ok"] is True and got[0]["data"]["text"] == "# Brief\nMake it blue." and got[0]["data"]["name"] == "brief.md"
    for refused in (got[1], got[2], got[4]):
        assert refused["ok"] is False and refused["code"] == "not_found" and "another project" not in str(refused)
    assert got[3]["ok"] is True and "text" not in got[3]["data"] and "picture" in got[3]["data"]["note"]
    # Nothing of it went to the computer.
    assert not any("read_attachment" in str(m) or doc["id"] in str(m) for m in pc.asked)
    # Someone else's id does not exist for another person, whatever project is named.
    other = await person(db, "admin")
    assert (await attach.read_for_tool(other.id, uuid.UUID(proj["id"]), doc["id"]))["code"] == "not_found"
    # A subagent reads what its job was handed, nothing more.
    assert (await attach.read_for_tool(user.id, uuid.UUID(proj["id"]), doc["id"], only=set()))["code"] == "not_found"
    assert (await attach.read_for_tool(user.id, uuid.UUID(proj["id"]), doc["id"], only={doc["id"]}))["ok"] is True
    # Every agent that has tools has it; an adviser has none.
    assert all("read_attachment" in names for role, names in tools.BY_ROLE.items() if role != "adviser") and "read_attachment" in tools.LONE and tools.BY_ROLE["adviser"] == ()


async def test_a_scanned_pdf_is_read_the_way_the_chat_reads_one(user, client, db, provider, monkeypatch):
    from app.files import vision_extract
    from app.projects import attach

    pc, proj, thread = await _lone_world(client, db, user, provider)
    scan = await _attach(client, user, proj, "letter.pdf", _scan_pdf(), "application/pdf")
    assert scan["kind"] == "file"
    model = Model(monkeypatch, [say("One."), say("Two."), call(("read_attachment", {"id": scan["id"]})), say("Three.")])
    # No reading step is set up and this model doesn't see: the plain note, as before.
    await _settled(client, user, (await _send(client, user, thread, "Read the letter", [{"id": scan["id"]}]))["id"])
    first = str(model.asked[0]["messages"][0]["content"])
    assert "a scanned PDF" in first and "could not be read" in first and "do not guess" in first

    seen: list[bool] = []

    async def _read(db_, files, vision):
        seen.append(vision)
        assert files[0].filename.startswith("letter") and files[0].user_id == user.id
        return '[Text read from the scanned PDF "letter.pdf", which may contain reading errors:]\nDear Sam, the roof leaks.\n', []

    monkeypatch.setattr(vision_extract, "read_scanned_pdfs", _read)
    scan2 = await _attach(client, user, proj, "letter2.pdf", _scan_pdf(), "application/pdf")
    await _settled(client, user, (await _send(client, user, thread, "And this one", [{"id": scan2["id"]}]))["id"])
    second = str(model.asked[1]["messages"][-1]["content"])
    assert "Dear Sam, the roof leaks." in second and "read for you by a reading step" in second and seen == [False]
    # read_attachment reads a scan the same way.
    t = await _settled(client, user, (await _send(client, user, thread, "Read the first again"))["id"])
    got = next(s["payload"] for s in t["steps"] if s["kind"] == "result")
    assert got["ok"] is True and "Dear Sam, the roof leaks." in got["data"]["text"] and "reading errors" in got["data"]["note"]
    # For a model that sees, the pages go as pictures.
    class _Part:
        url = "data:image/png;base64,AAAA"

    async def _pages(db_, files, vision):
        return '[The pages of the scanned PDF "letter.pdf" follow as images.]\n', [_Part()]

    monkeypatch.setattr(vision_extract, "read_scanned_pdfs", _pages)
    rows = {scan["id"]: await attach.mine(db, user.id, scan["id"])}
    words, images = await attach.parts([{"id": scan["id"], "name": "letter.pdf"}], rows, sees_images=True, can_pass_on=False, cache={})
    assert "Its pages are shown to you as pictures" in words and images == [{"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA", "detail": "auto"}}]


def test_a_command_that_ran_out_of_time_is_told_why_and_what_to_do():
    from app.projects import tools

    said = tools.hang_hint({"exit": None, "timed_out": True}, None)
    assert f"after {tools.DEFAULT_COMMAND_S} seconds" in said and "plain `kill`" in said and "Do not run the same command again" in said
    assert "after 30 seconds" in tools.hang_hint({"timed_out": True}, 30)
    # A command that ended, however it ended, is told nothing.
    assert tools.hang_hint({"exit": 1, "timed_out": False}, 30) is None and tools.hang_hint({"exit": 0}, None) is None
    assert "plain `kill $pid`" in tools.RunCommand.description
