"""Projects: who may call what.

Admin accounts only for now, and only while the server-wide switch is on. A
project, its threads and its computer are their owner's alone: to another
admin they don't exist (404, and never in a list). No admin route shows
projects, runs, folders, computers or what a project cost.

The table below names every route under ``/api/projects``. A new route fails
``test_every_route_is_in_the_table`` until it is added here, so nobody can
add one without deciding who may call it.
"""
from __future__ import annotations

import pathlib
import uuid

from sqlalchemy import text

from tests.projects_fake import FakeRunner, client, hdr, paired, person, project, turn_on  # noqa: F401

P = "/api/projects"

# (method, path, body, what the owner gets, kind)
#   {p} the owner's project   {t} a thread in it   {r} the owner's computer
#   {c} a pairing code nobody has answered   {mine} a code the owner allowed
#   {x} a file the owner attached in {p}   {m} a team the owner saved
#   {u} a finished prompt in {t}   {g} a question that prompt asked   {d} a decision in the log
# kind:
#   "object"  about one thing of the owner's: another admin gets 404
#   "list"    the caller's own things: another admin gets 200 and none of the owner's
#   "code"    a code nobody has answered yet is anyone's (any admin) to answer
# The owner's status None means "not called here" (a never-ending stream;
# tests/test_projects_api.py reads it).
PERSON_ROUTES: list[tuple[str, str, dict | None, int | None, str]] = [
    ("GET", "/runners", None, 200, "list"),
    ("GET", "/runners/connect/code/{c}", None, 200, "code"),
    ("POST", "/runners/connect/code/{c}/deny", None, 200, "code"),
    ("GET", "/runners/connect/code/{mine}", None, 200, "object"),
    ("POST", "/runners/connect/code/{mine}/approve", None, 409, "object"),
    ("POST", "/runners/connect/code/{mine}/deny", None, 200, "object"),
    ("PATCH", "/runners/{r}", {"name": "Desk PC"}, 200, "object"),
    ("GET", "/runners/{r}/folders", None, 200, "object"),
    ("POST", "/runners/{r}/pick-folder", None, 200, "object"),
    ("GET", "/runners/{r}/pick-folder", None, 200, "object"),
    ("DELETE", "/runners/{r}/pick-folder", None, 200, "object"),
    ("GET", "", None, 200, "list"),
    # About a model and its price, not about anyone's project: any admin gets the same answer.
    ("GET", "/budget-floor", None, 200, "list"),
    ("POST", "", {"name": "Another", "runner_id": "{r}", "folder_id": "{f}", "budget_micros": 1_000_000}, 409, "object"),
    ("GET", "/{p}", None, 200, "object"),
    ("PATCH", "/{p}", {"name": "Renamed"}, 200, "object"),
    ("GET", "/{p}/status", None, 200, "object"),
    ("GET", "/{p}/events", None, None, "object"),
    ("GET", "/{p}/threads", None, 200, "object"),
    ("POST", "/{p}/threads", {"title": "Second"}, 201, "object"),
    ("GET", "/threads/{t}", None, 200, "object"),
    # Working in a project (runs_router.py). The stream never ends; test_projects_loop.py reads it.
    ("GET", "/threads/{t}/events", None, None, "object"),
    ("GET", "/{p}/tree", None, 200, "object"),
    ("GET", "/{p}/file?path=README.md", None, 200, "object"),
    ("GET", "/{p}/memory", None, 200, "object"),
    ("GET", "/{p}/check-suggestions", None, 200, "object"),
    # Docker projects: the offer for a folder with Docker files, and a project's services.
    ("GET", "/runners/{r}/folders/{f}/docker-files", None, 200, "object"),
    ("GET", "/{p}/docker-files", None, 200, "object"),
    ("GET", "/{p}/services", None, 200, "object"),
    ("PATCH", "/{p}/decisions/{d}", {"struck": True}, 200, "object"),
    ("GET", "/{p}/gates", None, 200, "object"),
    # Decisions the AI asked for (tests/test_projects_decisions.py answers real ones). No such decision here: the owner's own 404.
    ("GET", "/{p}/asks", None, 200, "object"),
    ("POST", "/{p}/asks/answer", {"answers": [{"id": "00000000-0000-4000-8000-000000000002", "option": 0}]}, 404, "object"),
    ("GET", "/{p}/history", None, 200, "object"),
    # No model is chosen for the project yet, so the owner is told to choose one (and nothing starts).
    ("POST", "/threads/{t}/turns", {"prompt": "Tidy the readme"}, 422, "object"),
    ("GET", "/turns/{u}", None, 200, "object"),
    ("GET", "/turns/{u}/changes", None, 200, "object"),
    ("POST", "/turns/{u}/stop", None, 200, "object"),
    ("POST", "/turns/{u}/resume", None, 409, "object"),
    ("POST", "/gates/{g}/answer", {"approve": True, "budget_micros": 9_000_000}, 200, "object"),
    # The crew (crew_router.py). {j} a landed job of that prompt, {a} the agent that worked it.
    # A person's own counts per model: any admin gets their own, and none of the owner's.
    ("GET", "/scores", None, 200, "list"),
    ("GET", "/{p}/crew", None, 200, "object"),
    ("GET", "/turns/{u}/jobs", None, 200, "object"),
    ("GET", "/jobs/{j}", None, 200, "object"),
    ("POST", "/jobs/{j}/stop", None, 200, "object"),
    # It has ended, so there is nothing to give new instructions to.
    ("POST", "/jobs/{j}/rebrief", {"text": "Do it another way"}, 409, "object"),
    # The owner's own word to a job's agent: this job is over, and says so.
    ("POST", "/jobs/{j}/tell", {"text": "One more thing"}, 409, "object"),
    # Attachments (attach_router.py). No file was sent with this one.
    ("POST", "/{p}/attachments", None, 422, "object"),
    ("GET", "/attachments/{x}", None, 200, "object"),
    ("GET", "/attachments/{x}/content", None, 200, "object"),
    ("DELETE", "/attachments/{x}", None, 200, "object"),
    ("GET", "/agents/{a}", None, 200, "object"),
    ("GET", "/agents/{a}/changes", None, 200, "object"),
    ("GET", "/agents/{a}/events", None, None, "object"),
    # Not a model of this project's crew.
    ("POST", "/agents/{a}/handover", {"provider_id": "00000000-0000-4000-8000-000000000001", "model_id": "another"}, 422, "object"),
    ("PUT", "/{p}/crew", {"members": []}, 200, "object"),
    # Saved teams (crew_router.py): a person's own. The project has no crew any more, so there is none to save.
    ("GET", "/crew/templates", None, 200, "list"),
    ("POST", "/{p}/crew/template", {"name": "My team"}, 422, "object"),
    ("DELETE", "/crew/templates/{m}", None, 200, "object"),
    ("POST", "/{p}/rewind", {"turn_id": "{u}"}, 409, "object"),
    ("POST", "/{p}/rewind/undo", None, 409, "object"),
    # The live preview (preview_router.py): what is shown, start one, stop it.
    ("GET", "/{p}/preview", None, 200, "object"),
    ("POST", "/{p}/preview", {"static_dir": ""}, 200, "object"),
    # A one-time way in to that preview's own address (preview_origin.py): the owner's only.
    ("POST", "/{p}/preview/ticket", None, 200, "object"),
    # Where previews can have an address of their own: about the server, not about anyone's project.
    ("GET", "/preview-address", None, 200, "list"),
    ("DELETE", "/{p}/preview", None, 200, "object"),
    # Onto the computer and folder it is already on: allowed, and nothing changes.
    ("POST", "/{p}/move", {"runner_id": "{r}", "folder_id": "{f}"}, 200, "object"),
    # Last: they take away what the rows above look at.
    ("DELETE", "/{p}", None, 200, "object"),
    ("DELETE", "/runners/{r}", None, 200, "object"),
]
# Anyone signed in may ask whether Projects is there for them. It says yes or no.
OPEN_ROUTES = [("GET", "/available")]
# What a computer calls with nobody signed in: asking to be paired, collecting
# its credential (with a secret only it holds), and dialling in (with that
# credential). All three are refused while Projects is off.
COMPUTER_ROUTES = [("POST", "/runners/connect/start"), ("POST", "/runners/connect/poll"), ("WS", "/runner/ws")]
# The live preview's own content: the owner's app, shown from this server's
# address. Reached by a long random key in the path that only the project's
# owner is given (by the three ``/{p}/preview`` rows above), and by nothing
# else: **no session is read here on purpose**. A previewed page is sandboxed
# (it has no origin), so it sends no cookies, and nothing of the signed-in
# person may ride along to somebody's app. tests/test_projects_preview.py has
# the rules; here it is only said that these routes are known, and that they
# carry no dependency at all.
PREVIEW_ROUTES = [(m, "/pv/{key}/{path:path}") for m in ("GET", "POST", "PUT", "PATCH", "DELETE", "WS")] + [("GET", "/pv/{key}")]
# ...and the small page of Promptly's own that frames a preview's own address
# (preview_origin.frame_page): the same for everybody, nothing of anyone's in it.
PREVIEW_ROUTES += [("GET", "/preview-frame")]


def _template(path: str) -> str:
    return (
        path.split("?")[0]
        .replace("{p}", "{project_id}")
        .replace("{u}", "{turn_id}")
        .replace("{g}", "{gate_id}")
        .replace("{j}", "{job_id}")
        .replace("{a}", "{agent_id}")
        .replace("{x}", "{attachment_id}")
        .replace("{d}", "{decision_id}")
        .replace("{t}", "{thread_id}")
        .replace("{r}", "{runner_id}")
        .replace("{f}", "{folder_id}")
        .replace("{m}", "{template_id}")
        .replace("{c}", "{code}")
        .replace("{mine}", "{code}")
    )


def _fill(value, ids: dict[str, str]):
    if isinstance(value, str):
        for k, v in ids.items():
            value = value.replace("{" + k + "}", v)
        return value
    if isinstance(value, dict):
        return {k: _fill(v, ids) for k, v in value.items()}
    return value


async def _call(client, who, method: str, path: str, body, ids):
    kwargs = {"headers": hdr(who)} if who is not None else {}
    if body is not None:
        kwargs["json"] = _fill(body, ids)
    return await client.request(method, P + _fill(path, ids), **kwargs)


async def _world(client, db, owner):
    """The owner has a connected computer, a project on it with one thread,
    a pairing code they have allowed and one nobody has answered."""
    runner = await paired(client, owner)
    proj = await project(client, owner, runner)
    thread = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(owner), json={"title": "First"})).json()
    waiting = await FakeRunner("Laptop").ask_to_pair(client)
    allowed = await FakeRunner("Old tower").ask_to_pair(client)
    assert (await client.post(f"{P}/runners/connect/code/{allowed['code']}/approve", headers=hdr(owner))).status_code == 200
    # The owner's pick-folder row needs a folder to be "chosen" on the computer.
    runner.picks.append(("notes", {}))
    from app.projects.models import ProjAgent, ProjCrewTemplate, ProjDecision, ProjGate, ProjJob, ProjTurn

    pid, tid = uuid.UUID(proj["id"]), uuid.UUID(thread["id"])
    turn = ProjTurn(thread_id=tid, seq=1, prompt="Add a readme", status="done", summary={"state": "not_checked", "files": []})
    db.add(turn)
    await db.flush()
    gate = ProjGate(user_id=owner.id, project_id=pid, turn_id=turn.id, kind="budget", payload={})
    decision = ProjDecision(user_id=owner.id, project_id=pid, seq=1, text="Use pnpm")
    job = ProjJob(user_id=owner.id, project_id=pid, turn_id=turn.id, seq=1, role="builder", title="Add the readme", brief="Write a readme.", state="landed", files_changed=[])
    db.add_all([gate, decision, job])
    await db.flush()
    agent = ProjAgent(user_id=owner.id, project_id=pid, turn_id=turn.id, job_id=job.id, role="builder", model_id="some-model", brief="Write a readme.", state="done")
    team = ProjCrewTemplate(user_id=owner.id, name="The owner's team", members=[])
    db.add_all([agent, team])
    await db.commit()
    made = await client.post(f"{P}/{proj['id']}/attachments", headers=hdr(owner), files={"file": ("notes.txt", b"The owner's notes.", "text/plain")})
    assert made.status_code == 201, made.text
    ids = {
        "x": made.json()["id"],
        "p": proj["id"], "t": thread["id"], "r": runner.runner_id, "f": proj["folder"]["id"], "c": waiting["code"], "mine": allowed["code"],
        "u": str(turn.id), "g": str(gate.id), "d": str(decision.id), "j": str(job.id), "a": str(agent.id), "m": str(team.id),
    }  # fmt: skip
    return runner, ids


def _mentions(response, ids: dict[str, str]) -> bool:
    return any(ids[k] in response.text for k in ("p", "t", "r", "f", "u", "g", "d", "j", "a"))


# ------------------------------------------------------------------ the table is complete


def test_every_route_is_in_the_table():
    from fastapi.routing import APIRoute
    from starlette.routing import WebSocketRoute

    from app.main import app

    real: set[tuple[str, str]] = set()
    for route in app.routes:
        path = getattr(route, "path", "")
        if not path.startswith(P):
            continue
        if isinstance(route, APIRoute):
            real |= {(m, path) for m in route.methods if m not in ("HEAD", "OPTIONS")}
        elif isinstance(route, WebSocketRoute) or type(route).__name__ == "APIWebSocketRoute":
            real.add(("WS", path))
    table = {(m, P + _template(path)) for m, path, *_ in PERSON_ROUTES}
    table |= {(m, P + path) for m, path in OPEN_ROUTES + COMPUTER_ROUTES + PREVIEW_ROUTES}
    assert real - table == set(), f"routes nobody has decided the access of: {sorted(real - table)}"
    assert table - real == set(), f"the table names routes that don't exist: {sorted(table - real)}"


def _depends_on(dependant, fn) -> bool:
    return any(d.call is fn or _depends_on(d, fn) for d in dependant.dependencies)


def test_every_route_a_person_calls_carries_the_one_dependency():
    from fastapi.routing import APIRoute

    from app.main import app
    from app.projects.access import require_on, require_projects_user

    spared = {P + path for _, path in OPEN_ROUTES + COMPUTER_ROUTES}
    seen = 0
    for route in app.routes:
        if not isinstance(route, APIRoute) or not route.path.startswith(P):
            continue
        if route.path in {P + path for _, path in PREVIEW_ROUTES}:
            # The key in the path is the whole of it: no session, no database, nothing of the caller's.
            from app.auth.deps import get_current_user
            from app.database import get_db

            for reads in (get_current_user, require_projects_user, get_db):
                assert not _depends_on(route.dependant, reads), f"{route.path} reads something of the caller's ({reads.__name__})"
            continue
        if route.path in spared:
            if route.path != P + "/available":
                assert _depends_on(route.dependant, require_on), route.path
            continue
        seen += 1
        assert _depends_on(route.dependant, require_projects_user), f"{route.methods} {route.path} is missing require_projects_user"
    assert seen >= len({_template(p) for _, p, *_ in PERSON_ROUTES})


# ------------------------------------------------------------------ the four kinds of caller


async def test_someone_not_signed_in_gets_nothing(user, client, db):
    await turn_on(client, user)
    _runner, ids = await _world(client, db, user)
    for method, path, body, _owner, _kind in PERSON_ROUTES:
        r = await _call(client, None, method, path, body, ids)
        assert r.status_code == 401, (method, path, r.status_code)
    assert (await client.get(f"{P}/available")).status_code == 401
    assert (await client.get("/api/admin/projects/settings")).status_code == 401


async def test_someone_who_is_not_an_admin_gets_404_everywhere(user, client, db):
    await turn_on(client, user)
    _runner, ids = await _world(client, db, user)
    sam = await person(db, "user")
    assert (await client.get(f"{P}/available", headers=hdr(sam))).json() == {"available": False}
    for method, path, body, _owner, _kind in PERSON_ROUTES:
        r = await _call(client, sam, method, path, body, ids)
        assert r.status_code == 404, (method, path, r.status_code)
        assert not _mentions(r, ids)
    # Not the switch either.
    assert (await client.get("/api/admin/projects/settings", headers=hdr(sam))).status_code == 403
    assert (await client.patch("/api/admin/projects/settings", headers=hdr(sam), json={"enabled": False})).status_code == 403
    # Nothing was changed by any of it.
    assert (await client.get(f"{P}/{ids['p']}", headers=hdr(user))).json()["name"] == "Shop site"
    assert (await client.get(f"{P}/runners/connect/code/{ids['c']}", headers=hdr(user))).json()["status"] == "pending"


async def test_another_admin_gets_404_and_never_sees_it_in_a_list(user, client, db):
    await turn_on(client, user)
    runner, ids = await _world(client, db, user)
    other = await person(db, "admin")
    assert (await client.get(f"{P}/available", headers=hdr(other))).json() == {"available": True}
    asked_before = len(runner.asked)
    for method, path, body, _owner, kind in PERSON_ROUTES:
        if kind == "code":
            continue  # theirs to answer too: see test_pairing in tests/test_projects_pairing.py
        r = await _call(client, other, method, path, body, ids)
        if kind == "list":
            assert r.status_code == 200, (method, path, r.status_code)
            assert r.json() in ({"runners": []}, {"projects": []}) or set(r.json()) == {"min_micros", "why"} or set(r.json()) == {"domain", "problem", "probe"} or r.json().get("scores") == [] or r.json() == {"templates": []}, (method, path, r.text)
        else:
            assert r.status_code == 404, (method, path, r.status_code)
        assert not _mentions(r, ids), (method, path)
    # The owner's computer was asked for nothing on the other admin's behalf.
    assert len(runner.asked) == asked_before
    # And everything is as the owner left it.
    mine = (await client.get(P, headers=hdr(user))).json()["projects"]
    assert [(p["id"], p["name"]) for p in mine] == [(ids["p"], "Shop site")]
    assert [r["id"] for r in (await client.get(f"{P}/runners", headers=hdr(user))).json()["runners"]] == [ids["r"]]


async def test_the_owner_gets_what_the_table_says(user, client, db):
    await turn_on(client, user)
    _runner, ids = await _world(client, db, user)
    assert (await client.get(f"{P}/available", headers=hdr(user))).json() == {"available": True}
    for method, path, body, owner_gets, _kind in PERSON_ROUTES:
        if owner_gets is None:
            continue
        r = await _call(client, user, method, path, body, ids)
        assert r.status_code == owner_gets, (method, path, r.status_code, r.text)


# ------------------------------------------------------------------ the switch


async def test_off_by_default_and_off_means_404_for_the_owner_too(user, client, db):
    assert (await client.get("/api/admin/projects/settings", headers=hdr(user))).json() == {"enabled": False, "preview_domain": None, "preview_problem": None}
    assert (await client.get(f"{P}/available", headers=hdr(user))).json() == {"available": False}
    assert (await client.get(P, headers=hdr(user))).status_code == 404
    assert (await client.post(f"{P}/runners/connect/start", json={"name": "PC", "platform": "windows"})).status_code == 404

    await turn_on(client, user)
    runner, ids = await _world(client, db, user)
    from app.projects import relay

    assert relay.online(uuid.UUID(ids["r"]))
    await turn_on(client, user, False)
    # The computer's line was closed there and then: "not allowed right now", never "removed"
    # (a runner told "removed" throws its sign-in away and has to be connected afresh).
    assert relay.CLOSE_NOT_ALLOWED == 4423 and relay.CLOSE_REVOKED == 4403
    assert await runner.closed() == relay.CLOSE_NOT_ALLOWED
    assert not relay.online(uuid.UUID(ids["r"]))
    for method, path, body, _owner, _kind in PERSON_ROUTES:
        r = await _call(client, user, method, path, body, ids)
        assert r.status_code == 404, (method, path, r.status_code)
    # A computer can't ask, can't collect, and can't dial in.
    assert (await client.post(f"{P}/runners/connect/start", json={"name": "PC", "platform": "windows"})).status_code == 404
    assert (await client.post(f"{P}/runners/connect/poll", json={"id": str(uuid.uuid4()), "poll_secret": "x" * 40})).status_code == 404
    # However often it asks while Projects is off, it is "not allowed right now" each time,
    # and that is never counted as a wrong sign-in (it asks again every minute).
    for _ in range(relay.MAX_BAD_HELLOS + 2):
        await runner.connect()
        assert runner.welcome is None and await runner.closed() == relay.CLOSE_NOT_ALLOWED
    # Nothing was lost: back on, it is all still there, and the same sign-in works.
    await turn_on(client, user)
    assert [p["id"] for p in (await client.get(P, headers=hdr(user))).json()["projects"]] == [ids["p"]]
    await runner.connect()
    assert runner.welcome is not None and runner.welcome["t"] == "welcome"
    assert relay.online(uuid.UUID(ids["r"]))


async def test_an_admin_who_stops_being_one_loses_it_and_so_does_their_computer(user, client, db):
    await turn_on(client, user)
    other = await person(db, "admin")
    runner = await paired(client, other)
    proj = await project(client, other, runner)
    other.role = "user"
    await db.commit()
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(other))).status_code == 404
    assert (await client.post(f"{P}/runners/{runner.runner_id}/pick-folder", headers=hdr(other))).status_code == 404
    from app.projects import relay

    await runner.drop()
    await runner.connect()
    # Its owner may not use Projects right now. The computer itself was not removed: it keeps its sign-in.
    assert runner.welcome is None and await runner.closed() == relay.CLOSE_NOT_ALLOWED
    # An admin again: the same computer, the same sign-in, the same project.
    other.role = "admin"
    await db.commit()
    await runner.connect()
    assert runner.welcome is not None and relay.online(uuid.UUID(runner.runner_id))
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(other))).json()["computer"]["online"] is True


# ------------------------------------------------------------------ admins see none of it


def test_the_only_admin_routes_about_projects_are_the_switch():
    from app.main import app

    found = sorted(
        (m, r.path) for r in app.routes for m in (getattr(r, "methods", None) or []) if r.path.startswith("/api/admin") and "project" in r.path.lower()
    )
    assert found == [("GET", "/api/admin/projects/settings"), ("PATCH", "/api/admin/projects/settings")]


def test_no_admin_code_reads_the_projects_tables():
    """Nothing that serves ``/api/admin`` touches projects, their threads,
    their computers or the ledger's per-project column."""
    app_dir = pathlib.Path(__file__).resolve().parents[1] / "app"
    admin_files = list((app_dir / "admin").rglob("*.py")) + [p for p in app_dir.rglob("admin_router.py")] + [p for p in app_dir.rglob("*_admin.py")]
    assert admin_files
    for path in admin_files:
        src = path.read_text(encoding="utf-8")
        if path.parent.name == "projects":
            # The switch itself: it may read the setting and close lines, nothing more.
            assert "from .models" not in src and "projects.models" not in src and "billing" not in src, path
            continue
        for word in (
            "app.projects", "proj_projects", "proj_threads", "proj_turns", "proj_steps", "proj_runners", "ProjProject", "project_id",
            "proj_gates", "proj_decisions", "proj_work", "proj_rewinds", "proj_asks", "ProjAsk",
        ):  # fmt: skip
            assert word not in src, f"{path.name} mentions {word}"


async def test_the_switch_says_only_on_or_off(user, client, db):
    await turn_on(client, user)
    await _world(client, db, user)
    other = await person(db, "admin")
    # ...and where previews are shown, which is about the server too. Nothing of anyone's projects.
    assert (await client.get("/api/admin/projects/settings", headers=hdr(other))).json() == {"enabled": True, "preview_domain": None, "preview_problem": None}


async def test_it_all_goes_when_the_account_goes(user, client, db):
    await turn_on(client, user)
    other = await person(db, "admin")
    runner = await paired(client, other)
    proj = await project(client, other, runner)
    await client.post(f"{P}/{proj['id']}/threads", headers=hdr(other), json={"title": "First"})
    await FakeRunner("Laptop").ask_to_pair(client)
    await db.execute(text("delete from users where id = :id"), {"id": other.id})
    await db.commit()
    for table in ("proj_runners", "proj_projects", "proj_threads", "proj_turns", "proj_steps", "proj_gates", "proj_decisions", "proj_work", "proj_rewinds", "proj_asks"):
        assert (await db.execute(text(f"select count(*) from {table}"))).scalar() == 0, table
