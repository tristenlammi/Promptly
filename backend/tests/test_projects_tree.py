"""Projects: the crew as a tree, at work. A builder with members reporting to
it is a head: it hands parts of its job to its own reports only, their work
lands in its copy, and its copy lands one level up.

Models are scripts and the computer is the stand-in, as in
``test_projects_crew.py``.
"""
from __future__ import annotations

import asyncio
import json
import uuid

import pytest

from tests.projects_fake import Command, client, hdr, wait  # noqa: F401
from tests.test_projects_crew import Models, _agent, _ask, _files, _job_is, _jobs, _world, job  # noqa: F401
from tests.test_projects_loop import _settled, call, say

P = "/api/projects"
LEAD, HEAD, R1, R2, SCOUT = "lead-model", "head-model", "report-one", "report-two", "scout-model"
ALL = (LEAD, HEAD, R1, R2, SCOUT)


@pytest.fixture(autouse=True)
def _clean_engine():
    from app.billing import pricing
    from app.projects import engine

    pricing.invalidate_price_cache()
    engine.reset()
    yield
    engine.reset()
    pricing.invalidate_price_cache()


def tree(provider, **head_more):
    pid = str(provider.id)
    return [
        {"key": "lead", "role": "orchestrator", "provider_id": pid, "model_id": LEAD},
        {"key": "head", "role": "builder", "provider_id": pid, "model_id": HEAD, **head_more},
        {"key": "r1", "parent": "head", "role": "builder", "provider_id": pid, "model_id": R1},
        {"key": "r2", "parent": "head", "role": "builder", "provider_id": pid, "model_id": R2},
        {"key": "look", "parent": "head", "role": "scout", "provider_id": pid, "model_id": SCOUT},
    ]


async def _tree_world(client, db, user, provider, monkeypatch, scripts, **head_more):
    pc, proj, thread, model = await _world(client, db, user, provider, monkeypatch, scripts, crew=None, models=ALL)
    r = await client.put(f"{P}/{proj['id']}/crew", headers=hdr(user), json={"members": tree(provider, **head_more)})
    assert r.status_code == 200, r.text
    pc.commands["test-it"] = Command(exit=0)
    return pc, proj, thread, model


def _copies(pc, proj) -> dict:
    return pc.folders[proj["folder"]["id"]]["copies"]


def _results(model: Models, who: str) -> list[dict]:
    """Every tool answer that model was shown, in order."""
    seen, out = set(), []
    for asked in model.of(who):
        for m in asked["messages"]:
            if m.get("role") == "tool" and m.get("tool_call_id") not in seen:
                seen.add(m.get("tool_call_id"))
                out.append(json.loads(m["content"]))
    return out


FEATURE = job("builder", "Build the feature", HEAD, ["a.txt", "b.txt", "c.txt"], "test-it")


async def test_a_head_hands_work_to_its_own_reports_and_it_all_lands_through_the_heads_copy(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), call(("stop_job", {"job": 2})), say("The feature is in.")],
        HEAD: [
            call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it"), job("builder", "Part two", R2, ["b.txt"], "test-it"), job("scout", "Look around")]})),
            call(("wait", {})),
            call(("wait", {})),
            call(("wait", {})),
            call(("job_result", {"job": 1})),
            call(("write_file", {"path": "c.txt", "text": "by the head\n"})),
            ("hold", go, say("All of it is done.")),
        ],
        R1: [call(("start_jobs", {"jobs": [job("scout", "Sneak")]})), call(("write_file", {"path": "a.txt", "text": "ONE\ntwo\nthree\n"})), say("Part one done.")],
        R2: [call(("write_file", {"path": "b.txt", "text": "B\n"})), say("Part two done.")],
        SCOUT: [call(("read_file", {"path": "a.txt"})), say("Looked.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    turn = await _ask(client, user, thread)
    await _job_is(client, user, turn["id"], 2, ("landed",))
    await _job_is(client, user, turn["id"], 3, ("landed",))
    await _job_is(client, user, turn["id"], 4, ("done",))
    await wait(lambda: any(m["op"] == "fs.write" and m["args"].get("path") == "c.txt" for m in pc.asked))
    # The reports' work is in the head's copy and nowhere else: the owner's folder is untouched.
    assert _files(pc, proj) == {"a.txt": "one\ntwo\nthree\n", "b.txt": "b\n"}
    assert len(pc.landed_in) == 2 and pc.landed == []
    (head_copy,) = [c for c in _copies(pc, proj).values() if c["files"].get("c.txt")]
    assert head_copy["files"] == {"a.txt": "ONE\ntwo\nthree\n", "b.txt": "B\n", "c.txt": "by the head\n"}
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    # The head's copy landed in the folder, once, with everything in it.
    assert _files(pc, proj) == {"a.txt": "ONE\ntwo\nthree\n", "b.txt": "B\n", "c.txt": "by the head\n"}
    assert len(pc.landed) == 1 and not _copies(pc, proj)
    got = await _jobs(client, user, turn["id"])
    by_n = {j["n"]: j for j in got["jobs"]}
    assert [(j["n"], j["role"], j["state"]) for j in got["jobs"]] == [(1, "builder", "landed"), (2, "builder", "landed"), (3, "builder", "landed"), (4, "scout", "done")]
    assert by_n[1]["parent"] is None and {by_n[n]["parent"] for n in (2, 3, 4)} == {by_n[1]["id"]}
    # ---- scoping, by code
    lead_sys, head_sys = model.of(LEAD)[0]["system"], model.of(HEAD)[0]["system"]
    assert f"id {HEAD}" in lead_sys and f"id {R1}" not in lead_sys
    assert "Your team sheet" in head_sys and f"id {R1}" in head_sys and f"id {R2}" in head_sys and f"id {LEAD}" not in head_sys
    names = lambda who: {t_["function"]["name"] for t_ in model.of(who)[0]["tools"]}  # noqa: E731
    assert {"start_jobs", "wait", "job_result", "stop_job", "rebrief_job", "tell_job", "ask_owner", "write_file", "run_command"} <= names(HEAD)
    assert "preview_start" not in names(HEAD) and "record_decision" not in names(HEAD)
    # A report has a builder's tools and nothing else: what it calls beyond them does nothing.
    assert names(R1) == {"read_file", "read_files", "list_files", "search_files", "write_file", "edit_file", "run_command", "read_attachment", "preview_services"}
    assert _results(model, R1)[0]["ok"] is False and len(got["jobs"]) == 4
    # The orchestrator sees and steers only the job it handed out; the head only its own three.
    lead_said = _results(model, LEAD)
    assert [j["job"] for j in lead_said[1]["data"]["jobs"]] == [1]
    assert lead_said[2]["ok"] is False and "no job 2 among the jobs you started" in lead_said[2]["error"]
    head_said = _results(model, HEAD)
    assert [j["job"] for j in head_said[0]["data"]["jobs"]] == [2, 3, 4]
    assert all({j["job"] for j in r["data"]["jobs"]} == {2, 3, 4} for r in head_said[1:4])
    assert head_said[4]["ok"] is False and "no job 1 among the jobs you started" in head_said[4]["error"]
    # The scout under the head read the head's copy (its sandbox), not the folder's.
    read = next(m for m in pc.asked if m["op"] == "fs.read" and m["args"].get("path") == "a.txt")
    assert str(read.get("sandbox", "")).startswith("sandbox_c_")
    # Each report's copy was made from a save of the head's copy.
    assert sum(1 for m in pc.asked if m["op"] == "copy.create") == 3 and sum(1 for m in pc.asked if m["op"] == "copy.save") >= 4


async def test_reports_on_the_same_lines_the_second_is_sent_back_inside_the_heads_copy(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), say("Done.")],
        HEAD: [call(("start_jobs", {"jobs": [job("builder", "Shout line one", R1, ["a.txt"], "test-it"), job("builder", "Mark line one", R2, ["a.txt"], "test-it")]})), call(("wait", {})), call(("wait", {})), say("Both are in my copy.")],
        R1: [call(("write_file", {"path": "a.txt", "text": "ONE\ntwo\nthree\n"})), say("Shouted.")],
        R2: [
            call(("write_file", {"path": "a.txt", "text": "one!\ntwo\nthree\n"})),
            ("hold", go, say("Marked.")),
            call(("read_file", {"path": "a.txt"})),
            call(("write_file", {"path": "a.txt", "text": "ONE!\ntwo\nthree\n"})),
            say("Marked on top of the other change."),
        ],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    turn = await _ask(client, user, thread)
    await _job_is(client, user, turn["id"], 2, ("landed",))
    go.set()
    back = await _job_is(client, user, turn["id"], 3, ("sent_back", "landed"))
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    done = await _job_is(client, user, turn["id"], 3, ("landed",))
    assert done["sent_back"] == 1 and back["sent_back"] == 1
    assert _files(pc, proj)["a.txt"] == "ONE!\ntwo\nthree\n"
    # The clash was settled inside the head's copy: the folder was written once, by the head's landing.
    assert len(pc.landed) == 1 and len(pc.landed_in) == 2
    assert "could not be landed yet" in json.dumps(model.of(R2)[2]["messages"])


async def test_stopping_a_head_stops_its_branch_and_nothing_of_it_reaches_the_folder(user, client, db, provider, monkeypatch):
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), say("It was stopped.")],
        HEAD: [call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it"), job("builder", "Part two", R2, ["b.txt"], "test-it")]})), call(("wait", {})), say("Done.")],
        R1: [call(("write_file", {"path": "a.txt", "text": "ONE\n"}), ("run_command", {"command": "slow"})), say("One.")],
        R2: [call(("write_file", {"path": "b.txt", "text": "B\n"}), ("run_command", {"command": "slow"})), say("Two.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    pc.commands["slow"] = Command(out=[("o", "x\n")], exit=0, hold_after=0)
    turn = await _ask(client, user, thread)
    await wait(lambda: sum(1 for m in pc.asked if m["op"] == "proc.run") == 2)
    head_job = (await _job_is(client, user, turn["id"], 1, ("running",)))["id"]
    r = await client.post(f"{P}/jobs/{head_job}/stop", headers=hdr(user))
    assert r.status_code == 200, r.text
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    assert [(j["n"], j["state"], j["stopped_by"]) for j in got["jobs"]] == [(1, "stopped", "owner"), (2, "stopped", "owner"), (3, "stopped", "owner")]
    assert _files(pc, proj) == {"a.txt": "one\ntwo\nthree\n", "b.txt": "b\n"} and pc.landed == [] and pc.landed_in == []
    assert not _copies(pc, proj)


async def test_a_branch_that_has_spent_its_cap_starts_nothing_more_and_ends(user, client, db, provider, monkeypatch):
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), say("The branch ran out of its share.")],
        HEAD: [call(("list_files", {})), call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it")]})), say("Done.")],
    }
    # The owner's cap on the head's branch: a fraction of a cent, inside a budget of $50.
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts, budget_micros=1)
    assert next(m for m in (await client.get(f"{P}/{proj['id']}/crew", headers=hdr(user))).json()["members"] if m["model_id"] == HEAD)["budget_micros"] == 1
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    # Its first call took it past the cap: the next thing it asked for was refused, and its job ended there.
    assert [(j["n"], j["state"]) for j in got["jobs"]] == [(1, "failed")]
    assert "the most it may spend" in got["jobs"][0]["reason"]
    assert len(model.of(HEAD)) <= 2 and model.of(R1) == []
    refused = [r for r in _results(model, HEAD) if r.get("code") == "budget"]
    assert all("No job was started" in r["error"] for r in refused)
    # The project's own budget is what it was, and far from spent.
    after = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
    assert after["budget_micros"] == proj["budget_micros"] and after["spent_micros"] < after["budget_micros"] // 100
    assert _files(pc, proj) == {"a.txt": "one\ntwo\nthree\n", "b.txt": "b\n"}


async def test_after_a_restart_in_the_middle_of_a_branch_everyone_carries_on_and_nothing_is_done_twice(user, client, db, provider, monkeypatch):
    from app.projects import engine

    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), call(("wait", {})), say("All in.")],
        HEAD: [call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it"), job("builder", "Part two", R2, ["b.txt"], "test-it")]})), call(("wait", {})), call(("wait", {})), call(("wait", {})), say("Done.")],
        R1: [call(("write_file", {"path": "a.txt", "text": "A\n"})), say("Done a.")],
        R2: [call(("write_file", {"path": "b.txt", "text": "B\n"}), ("run_command", {"command": "slow"})), say("Done b.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    pc.commands["slow"] = Command(out=[("o", "x\n")], exit=0, hold_after=0)
    turn = await _ask(client, user, thread)
    await _job_is(client, user, turn["id"], 2, ("landed",))
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    before = list(pc.landed_in)
    # The server dies: every task is gone and memory is empty.
    run = engine._runs[uuid.UUID(turn["id"])]
    engine.reset()
    await asyncio.gather(run.task, return_exceptions=True)
    await asyncio.sleep(0.05)
    assert await engine.recover_interrupted() == 1
    got = await _jobs(client, user, turn["id"])
    assert [j["state"] for j in got["jobs"]] == ["running", "landed", "running"]
    pc.release()
    await wait(lambda: len(pc.ran) >= 1)
    await pc.send_folders()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    assert [j["state"] for j in got["jobs"]] == ["landed", "landed", "landed"]
    assert _files(pc, proj) == {"a.txt": "A\n", "b.txt": "B\n"}
    # Nothing was done twice: one write per file, three copies in all, job 2 landed in the head's copy once, the folder written once.
    assert sum(1 for m in pc.asked if m["op"] == "fs.write") == 2 and sum(1 for m in pc.asked if m["op"] == "copy.create") == 3
    assert pc.landed_in[: len(before)] == before and len(pc.landed_in) == 2 and len(pc.landed) == 1
    assert len(model.of(R1)) == 2
    head = next(a for a in got["agents"] if a["model"]["model_id"] == HEAD)
    assert "resumed" in [s["payload"].get("code") for s in (await _agent(client, user, head["id"]))["steps"] if s["kind"] == "note"]


async def test_an_older_promptly_desktop_fails_a_heads_report_in_plain_words_and_touches_nothing(user, client, db, provider, monkeypatch):
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), say("It could not be split up.")],
        HEAD: [call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it")]})), call(("wait", {})), say("My report could not start.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    pc.unknown_ops.add("copy.save")
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    got = await _jobs(client, user, turn["id"])
    assert got["jobs"][1]["state"] == "failed" and "too old" in got["jobs"][1]["reason"] and "Update Promptly Desktop" in got["jobs"][1]["reason"]
    assert pc.landed_in == [] and not any(m["op"] == "copy.land_in" for m in pc.asked)


async def test_a_head_asks_the_owner_for_its_own_part_and_the_answer_comes_back_to_it(user, client, db, provider, monkeypatch):
    question = {"title": "Which colour", "question": "Blue or green for the button?", "options": [{"label": "Blue", "leads_to": "A blue button."}, {"label": "Green", "leads_to": "A green button."}], "recommended": 1, "blocks": "everything"}
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), call(("wait", {})), say("Done.")],
        HEAD: [call(("ask_owner", {"questions": [question]})), call(("wait", {})), call(("write_file", {"path": "c.txt", "text": "green\n"})), say("Made it green.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    turn = await _ask(client, user, thread)
    # Nobody is left working: the prompt waits on the owner, and spends nothing.
    t = await _settled(client, user, turn["id"], statuses=("paused",))
    assert t["pause_reason"] == "decision"
    asked = (await client.get(f"{P}/{proj['id']}/asks", headers=hdr(user))).json()["asks"]
    job1 = (await _jobs(client, user, turn["id"]))["jobs"][0]
    # A head's question is its own job's, and never holds everyone.
    assert len(asked) == 1 and asked[0]["job_id"] == job1["id"] and asked[0]["blocks"]["everything"] is False
    calls = len(model.asked)
    await asyncio.sleep(0.2)
    assert len(model.asked) == calls
    r = await client.post(f"{P}/{proj['id']}/asks/answer", headers=hdr(user), json={"answers": [{"id": asked[0]["id"], "option": 1}]})
    assert r.status_code == 200, r.text
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done", t["summary"]
    assert _files(pc, proj)["c.txt"] == "green\n"
    # The answer went to the head, as a message; the orchestrator was not the one told.
    assert "Green" in json.dumps(model.of(HEAD)[-2]["messages"]) or "Green" in json.dumps(model.of(HEAD)[-1]["messages"])
    assert "Which colour" not in json.dumps([m for m in model.of(LEAD)[-1]["messages"] if m.get("role") == "user"])


async def test_a_heads_note_to_its_report_carries_the_heads_name_not_the_orchestrators(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), say("Done.")],
        HEAD: [call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it")]})), call(("tell_job", {"job": 2, "text": "Keep the first line in capitals."})), call(("wait", {})), say("All of it is done.")],
        R1: [("hold", go, call(("write_file", {"path": "a.txt", "text": "ONE\ntwo\nthree\n"}))), say("Part one done.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    turn = await _ask(client, user, thread)

    async def _report():
        got = await _jobs(client, user, turn["id"])
        seats = {a["job_id"]: a["seat"] for a in got["agents"]}
        two = next((j for j in got["jobs"] if j["n"] == 2), None)
        mine = next((a for a in got["agents"] if two and a["job_id"] == two["id"]), None)
        return (await _agent(client, user, mine["id"])) if mine else None, seats.get(got["jobs"][0]["id"]) if got["jobs"] else None

    for _ in range(400):
        detail, head_name = await _report()
        notes = [s for s in (detail or {}).get("steps", []) if s["kind"] == "steer"]
        if notes:
            break
        await asyncio.sleep(0.02)
    else:
        raise AssertionError("the head's note never reached its report")
    assert head_name == "Builder 1"
    # The note is marked with who sent it: the head, by its name. So is the brief.
    assert notes[0]["payload"]["from"] == "orchestrator_note" and notes[0]["payload"]["from_name"] == head_name
    assert detail["given_by"] == head_name
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t["summary"]
    told = json.dumps([m for asked in model.of(R1) for m in asked["messages"] if m.get("role") == "user"])
    assert "a note from 'Builder 1', the member of the crew who gave you this job" in told and "a note from the orchestrator" not in told
    # The orchestrator's own job was given by the orchestrator: no name.
    one = next(a for a in (await _jobs(client, user, turn["id"]))["agents"] if a["seat"] == head_name)
    assert (await _agent(client, user, one["id"]))["given_by"] is None


async def test_a_landing_refused_as_changed_when_nothing_moved_is_said_as_what_it_is_and_not_tried_four_times(user, client, db, provider, monkeypatch):
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [FEATURE]})), call(("wait", {})), say("It did not go in.")],
        HEAD: [call(("start_jobs", {"jobs": [job("builder", "Part one", R1, ["a.txt"], "test-it")]})), call(("wait", {})), say("Part one did not land.")],
        R1: [call(("write_file", {"path": "a.txt", "text": "ONE\n"})), say("Part one done.")],
    }
    pc, proj, thread, model = await _tree_world(client, db, user, provider, monkeypatch, scripts)
    pc.landing_trees_differ = True
    turn = await _ask(client, user, thread)
    two = await _job_is(client, user, turn["id"], 2, ("failed",))
    # Into a head's copy: the second refusal on the very same copy ends it (not all four tries), and the words are true.
    assert sum(1 for m in pc.asked if m["op"] == "copy.land_in") == 2
    assert "not because anything changed there: that copy is exactly as it was" in two["reason"]
    assert "an ignore rule (a line in a .gitignore)" in two["reason"] and "The copy was left as it was." in two["reason"]
    assert 'Your computer said: "The copy it lands in changed while this was being landed.' in two["reason"]
    # Into the folder: the same, and the folder is untouched.
    one = await _job_is(client, user, turn["id"], 1, ("failed",))
    assert "not because anything changed there: the folder is exactly as it was" in one["reason"] and "The folder was left as it was." in one["reason"]
    assert pc.landed == [] and pc.landed_in == [] and "c.txt" not in _files(pc, proj) and _files(pc, proj)["a.txt"] == "one\ntwo\nthree\n"
    await _settled(client, user, turn["id"])
