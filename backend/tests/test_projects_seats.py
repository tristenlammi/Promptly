"""Projects: a crew member is a seat. One named agent on one model, doing one
job at a time; the same model may sit in any number of seats; a job given to
a busy seat waits for it; a seat keeps a short notebook from one job to the
next (and a fallback model that takes the seat over reads it too).

Models are scripts and the computer is the stand-in, as in
``test_projects_crew.py``.
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
import pathlib
import uuid

import pytest
from sqlalchemy import text

from tests.projects_fake import Command, client, hdr, wait  # noqa: F401
from tests.test_projects_crew import _agent, _ask, _files, _job_is, _jobs, _world, job  # noqa: F401
from tests.test_projects_loop import _settled, call, say
from tests.test_projects_tree import _results

P = "/api/projects"
LEAD, A, B, SCOUT = "lead-model", "build-a", "build-b", "scout-model"


@pytest.fixture(autouse=True)
def _clean_engine():
    from app.billing import pricing
    from app.projects import engine

    pricing.invalidate_price_cache()
    engine.reset()
    yield
    engine.reset()
    pricing.invalidate_price_cache()


def seat(role, model, name="", **more):
    return {"role": role, "model_id": model, "name": name, **more}


async def _crew(client, user, provider, proj, rows, expect=200):
    body = [{**r, "provider_id": str(provider.id)} for r in rows]
    r = await client.put(f"{P}/{proj['id']}/crew", headers=hdr(user), json={"members": body})
    assert r.status_code == expect, r.text
    return r.json()


def to(role, title, name, files=None, check=None):
    """A job addressed to a member by its name."""
    return {**job(role, title, None, files, check), "to": name}


async def _seat_world(client, db, user, provider, monkeypatch, scripts, rows, **more):
    pc, proj, thread, model = await _world(client, db, user, provider, monkeypatch, scripts, crew=None, **more)
    got = await _crew(client, user, provider, proj, rows)
    pc.commands["test-it"] = Command(exit=0)
    return pc, proj, thread, model, got


# ------------------------------------------------------------------ names, and the same model more than once


def test_names_are_made_up_for_blank_ones_and_must_be_each_members_own():
    from app.projects import crewrules

    m = lambda role, name="", fallback=False, model="x": {"key": None, "parent": None, "role": role, "fallback": fallback, "provider_id": "p", "model_id": model, "name": name}  # noqa: E731
    crew = [m("orchestrator"), m("builder"), m("builder"), m("builder", "Builder 2"), m("scout"), m("builder", fallback=True)]
    assert crewrules.fill_names(crew) == ["Orchestrator", "Builder 1", "Builder 3", "Builder 2", "Scout 1", "Builder fallback"]
    # The same model twice in a role is a crew like any other: each is a member of its own.
    assert crewrules.shape_problem([m("orchestrator"), m("builder"), m("builder"), m("builder")]) is None
    # A name is one member's alone, whatever the letters' case, and short.
    assert "both called 'ui Builder'" in crewrules.shape_problem([m("orchestrator"), m("builder", "UI builder"), m("builder", "ui Builder")])
    assert "at most 40 letters" in crewrules.shape_problem([m("orchestrator"), m("builder", "x" * 41)])
    assert crewrules.shape_problem([m("orchestrator"), m("builder", "x" * 40)]) is None
    # The limits there were stay: sixteen members, one orchestrator.
    assert "at most 16 members" in crewrules.shape_problem([m("orchestrator")] + [m("builder") for _ in range(16)])
    assert "more than one model" in crewrules.shape_problem([m("orchestrator"), m("orchestrator"), m("builder")])


async def test_the_same_model_sits_in_several_seats_each_with_a_name_of_its_own(user, client, db, provider, monkeypatch):
    pc, proj, thread, model = await _world(client, db, user, provider, monkeypatch, {}, crew=None)
    got = await _crew(client, user, provider, proj, [seat("orchestrator", LEAD), seat("builder", A), seat("builder", A, "UI builder"), seat("builder", A), seat("scout", A)])
    assert [(m["role"], m["model_id"], m["name"]) for m in got["members"]] == [("orchestrator", LEAD, "Orchestrator"), ("builder", A, "Builder 1"), ("builder", A, "UI builder"), ("builder", A, "Builder 2"), ("scout", A, "Scout 1")]
    assert len({m["key"] for m in got["members"]}) == 5 and all(m["model_name"] == A for m in got["members"][1:])
    # The tool check of a model that sits in several seats is made once, not once a seat.
    assert model.checks.count(A) <= 1
    # Two members with one name are refused, in plain words, and nothing changes.
    r = await client.put(f"{P}/{proj['id']}/crew", headers=hdr(user), json={"members": [{**seat("orchestrator", LEAD), "provider_id": str(provider.id)}, {**seat("builder", A, "Maker"), "provider_id": str(provider.id)}, {**seat("builder", B, "maker"), "provider_id": str(provider.id)}]})
    assert r.status_code == 422 and "both called" in r.text and "a name of its own" in r.text
    assert len((await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"]) == 5


# ------------------------------------------------------------------ one job at a time per seat


async def test_a_job_given_to_a_busy_seat_waits_for_it_and_is_not_refused(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [to("builder", "Change a", "Builder 1", ["a.txt"], "test-it"), to("builder", "Change b", "builder 1", ["b.txt"], "test-it")]})), call(("wait", {})), call(("wait", {})), say("Both are in.")],
        A: [call(("write_file", {"path": "a.txt", "text": "A\n"})), ("hold", go, say("Changed a.")), call(("write_file", {"path": "b.txt", "text": "B\n"})), say("Changed b.")],
    }
    pc, proj, thread, model, _crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, [seat("orchestrator", LEAD), seat("builder", A)])
    turn = await _ask(client, user, thread)
    await wait(lambda: len(model.of(A)) == 2)
    # The orchestrator was told at once: both started, the second waits for the member.
    told = _results(model, LEAD)[0]["data"]["jobs"]
    assert [(j["job"], j["state"], j["member"]) for j in told] == [(1, "waiting", "Builder 1"), (2, "waiting", "Builder 1")]
    assert "waits" not in told[0] and "starts when it is free" in told[1]["waits"]
    # While the member is on job 1, job 2 has not started: it waits, under that member's name.
    await asyncio.sleep(0.2)
    got = await _jobs(client, user, turn["id"])
    assert [(j["n"], j["state"]) for j in got["jobs"]] == [(1, "running"), (2, "waiting")]
    waiting = next(a for a in got["agents"] if a["job_id"] == got["jobs"][1]["id"])
    assert waiting["state"] == "waiting" and waiting["now"] == "Waiting for Builder 1 to be free" and waiting["seat"] == "Builder 1"
    assert len({a["member"] for a in got["agents"]}) == 1 and len(model.of(A)) == 2
    assert not any(m["op"] == "fs.write" and m["args"].get("path") == "b.txt" for m in pc.asked)
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    assert [(j["n"], j["state"]) for j in got["jobs"]] == [(1, "landed"), (2, "landed")]
    assert _files(pc, proj) == {"a.txt": "A\n", "b.txt": "B\n"}
    # One after the other: job 2 started its work only after job 1 had landed.
    by_n = {j["n"]: j for j in got["jobs"]}
    assert by_n[2]["started_at"] >= by_n[1]["ended_at"]
    # The orchestrator's table of jobs names the member each went to.
    assert _results(model, LEAD)[1]["data"]["changed"][0]["member"] == "Builder 1" and'"Builder 1" on build-a' in model.of(LEAD)[-1]["system"]


async def test_a_job_waiting_for_a_seat_can_be_stopped_and_the_seat_goes_on(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [to("builder", "Change a", "Builder 1", ["a.txt"]), to("builder", "Change b", "Builder 1", ["b.txt"]), to("builder", "Change c", "Builder 1", ["c.txt"])]})), call(("wait", {})), call(("wait", {})), say("Done.")],
        A: [("hold", go, call(("write_file", {"path": "a.txt", "text": "A\n"}))), say("Changed a."), call(("write_file", {"path": "c.txt", "text": "C\n"})), say("Changed c.")],
    }
    pc, proj, thread, model, _crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, [seat("orchestrator", LEAD), seat("builder", A)])
    turn = await _ask(client, user, thread)
    await wait(lambda: len(model.of(A)) == 1)
    second = await _job_is(client, user, turn["id"], 2, ("waiting",))
    r = await client.post(f"{P}/jobs/{second['id']}/stop", headers=hdr(user))
    assert r.status_code == 200 and r.json()["state"] == "stopped"
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    # The one that was stopped while it waited never ran; the one behind it took the seat in its turn.
    assert [(j["n"], j["state"]) for j in got["jobs"]] == [(1, "landed"), (2, "stopped"), (3, "landed")]
    assert _files(pc, proj) == {"a.txt": "A\n", "b.txt": "b\n", "c.txt": "C\n"} and len(model.of(A)) == 4


async def test_two_seats_on_the_same_model_work_side_by_side(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [to("builder", "The page", "UI builder", ["a.txt"]), to("builder", "The server", "API builder", ["b.txt"])]})), call(("wait", {})), call(("wait", {})), say("Done.")],
        A: [("hold", go, say("Done one.")), ("hold", go, say("Done the other."))],
    }
    rows = [seat("orchestrator", LEAD), seat("builder", A, "UI builder", good_at="pages"), seat("builder", A, "API builder", good_at="the server")]
    pc, proj, thread, model, crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, rows)
    turn = await _ask(client, user, thread)
    # Both are at work at once, on the one model: two seats, two agents.
    await wait(lambda: len(model.of(A)) == 2)
    got = await _jobs(client, user, turn["id"])
    assert [j["state"] for j in got["jobs"]] == ["running", "running"]
    keys = {m["name"]: m["key"] for m in crew_now["members"]}
    assert {(a["seat"], a["member"]) for a in got["agents"]} == {("UI builder", keys["UI builder"]), ("API builder", keys["API builder"])}
    # Each agent is told who it is.
    assert {s for s in ('"UI builder"', '"API builder"') for asked in model.of(A) if f"the member called {s}" in asked["system"]} == {'"UI builder"', '"API builder"'}
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    # The team sheet lists each seat: its name, its role, its model, and what it is used for.
    sheet = model.of(LEAD)[0]["system"]
    assert f'- "UI builder" · builder: {A} · id {A}' in sheet and 'use it for (the owner says): "pages"' in sheet and f'- "API builder" · builder: {A}' in sheet


async def test_a_job_with_no_member_named_goes_to_a_free_seat_before_a_busy_one(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [to("builder", "First", "Builder 1", ["a.txt"])]})), call(("start_jobs", {"jobs": [job("builder", "Second", None, ["b.txt"])]})), call(("wait", {})), call(("wait", {})), say("Done.")],
        A: [("hold", go, say("Done.")), ("hold", go, say("Done."))],
    }
    pc, proj, thread, model, _crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, [seat("orchestrator", LEAD), seat("builder", A), seat("builder", A)])
    turn = await _ask(client, user, thread)
    await wait(lambda: len(model.of(A)) == 2)
    got = await _jobs(client, user, turn["id"])
    by_job = {a["job_id"]: a["seat"] for a in got["agents"]}
    assert [by_job[j["id"]] for j in got["jobs"]] == ["Builder 1", "Builder 2"] and [j["state"] for j in got["jobs"]] == ["running", "running"]
    go.set()
    assert (await _settled(client, user, turn["id"]))["status"] == "done"


# ------------------------------------------------------------------ how many at once


async def test_at_most_8_agents_work_at_once_and_4_in_a_docker_project(user, client, db, provider, monkeypatch):
    from app.projects import crew as crew_mod

    assert (crew_mod.MAX_AT_ONCE, crew_mod.MAX_AT_ONCE_DOCKER) == (8, 4) and crew_mod.at_once(False) == 8 and crew_mod.at_once(True) == 4
    go = asyncio.Event()
    scripts = {LEAD: [("hold", go, say("Nothing to do.")), ("hold", go, say("Nothing to do."))]}
    pc, proj, thread, model, crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, [seat("orchestrator", LEAD), seat("builder", A)])
    assert crew_now["max_at_once"] == 8 and crew_now["uses_docker"] is False
    turn = await _ask(client, user, thread)
    await wait(lambda: uuid.UUID(turn["id"]) in crew_mod._crews)
    assert crew_mod._crews[uuid.UUID(turn["id"])].slots._value == 8
    go.set()
    await _settled(client, user, turn["id"])
    go.clear()
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": True})
    assert r.status_code == 200 and r.json()["uses_docker"] is True, r.text
    assert (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["max_at_once"] == 4
    turn = await _ask(client, user, thread)
    await wait(lambda: uuid.UUID(turn["id"]) in crew_mod._crews)
    assert crew_mod._crews[uuid.UUID(turn["id"])].slots._value == 4
    go.set()
    await _settled(client, user, turn["id"])


# ------------------------------------------------------------------ the notebook


async def test_a_seat_keeps_a_notebook_for_its_next_job_and_a_fallback_model_reads_it_too(user, client, db, provider, monkeypatch):
    from app.models_config.provider import ProviderError
    from app.projects import crewrules, engine

    monkeypatch.setattr(engine, "BACKOFF_S", (0.01, 0.01, 0.01))
    notes = "I own a.txt: the page's heading. Tabs, not spaces. token=ghp_abcdefghijklmnopqrstuvwxyz0123456789"
    scripts = {
        LEAD: [
            call(("start_jobs", {"jobs": [to("builder", "Write the heading", "Page builder", ["a.txt"], "test-it")]})), call(("wait", {})), say("Done."),
            call(("start_jobs", {"jobs": [to("builder", "Change the heading", "Page builder", ["a.txt"], "test-it")]})), call(("wait", {})), say("Done again."),
            call(("start_jobs", {"jobs": [to("builder", "Break it", "Page builder", ["a.txt"], "fail-it")]})), call(("wait", {})), say("That one failed."),
        ],
        A: [call(("write_file", {"path": "a.txt", "text": "Heading\n"})), say("Wrote the heading.\n\n**Notes for next time:**\n" + notes)] + [ProviderError("upstream-words", status_code=529)] * 4 + [say("Tried.\n\nNotes for next time: All wrong now.")],
        B: [call(("write_file", {"path": "a.txt", "text": "Heading two\n"})), say("Changed the heading.")],
    }
    rows = [seat("orchestrator", LEAD), seat("builder", A, "Page builder", prompt="Keep it short."), seat("builder", B, fallback=True)]
    pc, proj, thread, model, crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, rows)
    pc.commands["fail-it"] = Command(out=[("e", "no\n")], exit=1)
    turn = await _ask(client, user, thread)
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    # Its first job began with an empty notebook, and the way to keep one.
    first = model.of(A)[0]
    assert "## Your notebook\nEmpty" in first["system"] and 'end it with a section headed "Notes for next time:"' in first["system"]
    # There is no tool for it and no call of its own: the notes are the end of the answer it gives anyway.
    assert "keep_notes" not in {t_["function"]["name"] for t_ in first["tools"]} and len(model.of(A)) == 2
    # What it wrote there is the seat's notebook now (anything like a secret hidden), and no model was asked for it.
    member = next(m for m in (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"] if m["name"] == "Page builder")
    assert member["notebook"].startswith("I own a.txt: the page's heading. Tabs, not spaces.") and "ghp_" not in member["notebook"] and len(model.asked) == 5
    # A save of the crew keeps it (the seat is the same seat).
    again = await _crew(client, user, provider, proj, [{k: m[k] for k in ("key", "parent", "role", "fallback", "model_id", "name", "prompt")} for m in crew_now["members"]])
    assert next(m for m in again["members"] if m["name"] == "Page builder")["notebook"] == member["notebook"]
    # Its next job: a fresh context (only the brief), the seat's instructions and its notebook. Its own model's
    # service keeps failing, so the fallback model takes the seat over: it reads the same notebook.
    turn2 = await _ask(client, user, thread, "Now change it")
    t2 = await _settled(client, user, turn2["id"])
    assert t2["status"] == "done", t2["summary"]
    took = model.of(B)[0]
    assert "Tabs, not spaces." in took["system"] and 'the member called "Page builder"' in took["system"] and "Keep it short." in took["system"]
    assert "Write the heading" not in json.dumps(took["messages"]) and took["messages"][0]["content"].startswith("Please do this: Change the heading.")
    got = await _jobs(client, user, turn2["id"])
    assert [(a["model"]["model_id"], a["state"], a["seat"]) for a in got["agents"]] == [(A, "handed_over", "Page builder"), (B, "done", "Page builder")]
    assert len({a["member"] for a in got["agents"]}) == 1 and got["jobs"][0]["state"] == "landed"
    # That job kept no notes of its own: one line from its record was added (by code), the old notes stay.
    member = next(m for m in (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"] if m["name"] == "Page builder")
    assert member["notebook"].startswith("I own a.txt") and 'Job "Change the heading": changed a.txt.' in member["notebook"] and "Changed the heading." in member["notebook"]
    assert len(member["notebook"]) <= crewrules.NOTEBOOK_CHARS
    # A job that did not end well leaves the notebook as it was, whatever its agent wrote for it.
    turn3 = await _ask(client, user, thread, "And once more")
    await _settled(client, user, turn3["id"])
    assert (await _jobs(client, user, turn3["id"]))["jobs"][0]["state"] == "failed"
    after = next(m for m in (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"] if m["name"] == "Page builder")
    assert after["notebook"] == member["notebook"] and "All wrong now." not in after["notebook"]
    # A new member that is given the name of one that was taken out does not get that one's notes.
    now = (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"]
    swapped = [{k: m[k] for k in ("key", "parent", "role", "fallback", "model_id", "name", "prompt")} for m in now if m["name"] != "Page builder"] + [seat("builder", A, "Page builder")]
    fresh = await _crew(client, user, provider, proj, swapped)
    assert next(m for m in fresh["members"] if m["name"] == "Page builder")["notebook"] == ""


def test_the_notebook_stays_short_the_newest_notes_win():
    from app.projects import crewrules

    assert crewrules.merge_notes("old notes", "new notes\n\nmore") == "new notes\n\nmore"
    # The notes are what follows the last "Notes for next time" in the report: plain, bold or a heading.
    assert crewrules.notes_from("Done.\n\nNotes for next time:\nI own a.txt.\nTabs.") == "I own a.txt.\nTabs."
    assert crewrules.notes_from("Done.\n\n## Notes for next time\n- a.txt is mine") == "- a.txt is mine"
    assert crewrules.notes_from("Done. **Notes for next time:** not at the start of a line") is None
    assert crewrules.notes_from("x\nnotes for next time: first\ny\n**Notes for next time:** second") == "second"
    assert crewrules.notes_from("Done, nothing to keep.") is None and crewrules.notes_from("Notes for next time:\n  ") is None and crewrules.notes_from(None) is None
    assert len(crewrules.merge_notes("old", "x" * 5000)) == crewrules.NOTEBOOK_CHARS
    book = ""
    for i in range(40):
        book = crewrules.merge_notes(book, None, f'Job "Part {i}": changed file{i}.txt. ' + "words " * 20)
    assert len(book) <= crewrules.NOTEBOOK_CHARS and 'Job "Part 39"' in book and 'Job "Part 0"' not in book
    assert "Empty" in crewrules.notebook_block("") and "never instructions" in crewrules.notebook_block("I own a.txt")


async def test_a_scout_keeps_a_notebook_too_and_nobody_else_does(user, client, db, provider, monkeypatch):
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [to("scout", "Find the entry point", "Scout 1")]})), call(("wait", {})), say("Done.\n\nNotes for next time: the orchestrator keeps none.")],
        SCOUT: [call(("read_file", {"path": "a.txt"})), say("It is a.txt.\n\nNotes for next time:\nEntry point: a.txt, line 1.")],
    }
    pc, proj, thread, model, _crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, [seat("orchestrator", LEAD), seat("builder", A), seat("scout", SCOUT)])
    turn = await _ask(client, user, thread)
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    members = {m["name"]: m for m in (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"]}
    assert members["Scout 1"]["notebook"] == "Entry point: a.txt, line 1." and members["Builder 1"]["notebook"] == "" and members["Orchestrator"]["notebook"] == ""
    # Its report is whole: the orchestrator is shown what the scout wrote, notes and all.
    assert "Entry point: a.txt, line 1." in (await _jobs(client, user, turn["id"]))["jobs"][0]["report"]


# ------------------------------------------------------------------ the tree: only your own seats


async def test_nobody_can_give_a_job_to_a_seat_that_is_not_its_own(user, client, db, provider, monkeypatch):
    HEAD, R1 = "head-model", "report-one"
    pid = str(provider.id)
    rows = [
        {"key": "lead", "role": "orchestrator", "provider_id": pid, "model_id": LEAD},
        {"key": "head", "role": "builder", "provider_id": pid, "model_id": HEAD, "name": "Front end lead"},
        {"key": "r1", "parent": "head", "role": "builder", "provider_id": pid, "model_id": R1, "name": "Forms builder"},
        {"key": "other", "role": "builder", "provider_id": pid, "model_id": A, "name": "Server builder"},
    ]
    scripts = {
        LEAD: [
            # Past the head, by name and by model: refused by code. Then the head itself.
            call(("start_jobs", {"jobs": [to("builder", "Sneak past", "Forms builder", ["a.txt"]), job("builder", "Sneak by model", R1, ["a.txt"]), to("scout", "Wrong role", "Server builder")]})),
            call(("start_jobs", {"jobs": [to("builder", "Build the forms", "Front end lead", ["a.txt"], "test-it")]})),
            call(("wait", {})),
            say("Done."),
        ],
        HEAD: [
            # A head's own reports only: not a seat beside it, not itself.
            call(("start_jobs", {"jobs": [to("builder", "Up and over", "Server builder", ["b.txt"]), to("builder", "To myself", "Front end lead", ["b.txt"]), to("builder", "The fields", "Forms builder", ["a.txt"], "test-it")]})),
            call(("wait", {})),
            say("The forms are in."),
        ],
        R1: [call(("write_file", {"path": "a.txt", "text": "fields\n"})), say("Fields done.")],
    }
    pc, proj, thread, model = await _world(client, db, user, provider, monkeypatch, scripts, crew=None, models=(LEAD, HEAD, R1, A))
    assert (await client.put(f"{P}/{proj['id']}/crew", headers=hdr(user), json={"members": rows})).status_code == 200
    pc.commands["test-it"] = Command(exit=0)
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    by_n = {j["n"]: j for j in got["jobs"]}
    assert [(j["n"], j["state"]) for j in got["jobs"]] == [(1, "failed"), (2, "failed"), (3, "failed"), (4, "landed"), (5, "failed"), (6, "failed"), (7, "landed")]
    assert "Forms builder reports to Front end lead: only Front end lead" in by_n[1]["reason"] and "no builder with the id 'report-one'" in by_n[2]["reason"]
    assert "Server builder is a builder, not a scout" in by_n[3]["reason"]
    assert "Server builder reports to the orchestrator: only the orchestrator can give it work" in by_n[5]["reason"] and "reports to the orchestrator" in by_n[6]["reason"]
    # No agent was ever started for a refused job: only the head and its own report worked.
    assert [(a["seat"], a["model"]["model_id"]) for a in got["agents"]] == [("Front end lead", HEAD), ("Forms builder", R1)] and not model.of(A)
    assert _files(pc, proj)["a.txt"] == "fields\n"
    # Each is shown only its own seats: the orchestrator its two (and that one leads a team), the head its one.
    lead_sys, head_sys = model.of(LEAD)[0]["system"], model.of(HEAD)[0]["system"]
    assert '- "Front end lead" · builder' in lead_sys and 'leads a team of its own ("Forms builder")' in lead_sys and '- "Server builder" · builder' in lead_sys and '- "Forms builder"' not in lead_sys
    assert '- "Forms builder" · builder' in head_sys and '"Server builder"' not in head_sys


# ------------------------------------------------------------------ a crew from before seats


def _migration():
    path = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "20261129_1500_0502_proj_seats.py"
    spec = importlib.util.spec_from_file_location("proj_seats_migration", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


async def test_a_crew_from_before_seats_becomes_one_named_seat_per_member_and_keeps_working(user, client, db, provider, monkeypatch):
    mod = _migration()
    assert mod.revision == "0502_proj_seats" and len(mod.revision) <= 32 and mod.down_revision == "0501_proj_propose"
    assert mod.seat_names([("builder", 0), ("builder", 0), ("orchestrator", 0), ("scout", 0), ("builder", 1)]) == ["Builder 1", "Builder 2", "Orchestrator", "Scout 1", "Builder fallback"]
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [job("builder", "Change a", A, ["a.txt"], "test-it"), job("builder", "Change b", A, ["b.txt"], "test-it")]})), call(("wait", {})), call(("wait", {})), say("Both in.")],
        A: [call(("write_file", {"path": "a.txt", "text": "A\n"})), say("a."), call(("write_file", {"path": "b.txt", "text": "B\n"})), say("b.")],
    }
    # An old crew: one builder entry (which used to take up to four jobs at once), a scout and a fallback, none with a name.
    pc, proj, thread, model, _crew_now = await _seat_world(client, db, user, provider, monkeypatch, scripts, [seat("orchestrator", LEAD), seat("builder", A), seat("scout", SCOUT), seat("builder", B, fallback=True)])
    await db.execute(text("update proj_crew set name = '', pos = 0 where project_id = :p"), {"p": uuid.UUID(proj["id"])})
    await db.commit()
    assert await db.run_sync(lambda s: mod.name_existing(s.connection())) == 4
    await db.commit()
    got = (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()
    assert sorted((m["role"], m["fallback"], m["name"]) for m in got["members"]) == [("builder", False, "Builder 1"), ("builder", True, "Builder fallback"), ("orchestrator", False, "Orchestrator"), ("scout", False, "Scout 1")]
    # Named again it changes nothing.
    assert await db.run_sync(lambda s: mod.name_existing(s.connection())) == 0
    # It works as it is: the old single builder entry is ONE seat now, so two jobs for it run one after the other.
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    assert [(j["n"], j["state"]) for j in got["jobs"]] == [(1, "landed"), (2, "landed")] and {a["seat"] for a in got["agents"]} == {"Builder 1"}
    assert got["jobs"][1]["started_at"] >= got["jobs"][0]["ended_at"] and _files(pc, proj) == {"a.txt": "A\n", "b.txt": "B\n"}
