"""Projects: decisions the owner is asked for (``ask_owner``, ``asks.py``).

Who may ask, the cap, what an open decision holds back (by code, not by the
model), work that isn't blocked going on, the "waiting on you" state that
spends nothing, an answer carrying the work on, "go with the recommended
option after N minutes", and that all of it is the owner's alone.
"""
from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from tests.projects_fake import Command, client, hdr, person, turn_on  # noqa: F401
from tests.test_projects_crew import A, B, LEAD, Models, _files, _job_is, _jobs
from tests.test_projects_crew import _world as _crew_world
from tests.test_projects_crew import job as _job
from tests.test_projects_loop import Model, _settled, _turn, call, say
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


@pytest.fixture
def pushes(monkeypatch):
    """What would have been sent to the owner's devices."""
    from app.projects import asks

    sent: list[tuple[str, str]] = []

    async def _push(user_id, project_id, thread_id, title, body):
        sent.append((title, body))

    monkeypatch.setattr(asks, "_push", _push)
    return sent


def q(title, blocks="everything", recommended=1, options=None, **more):
    return {
        "title": title,
        "question": f"What should happen about: {title}?",
        "options": options or [{"label": "Yes", "leads_to": "It is done the simple way."}, {"label": "No", "leads_to": "It is left as it is."}],
        **({"recommended": recommended} if recommended else {}),
        "blocks": blocks,
        **more,
    }


def job(role, title, waits_for=None, **kw):
    out = _job(role, title, **kw)
    if waits_for is not None:
        out["waits_for"] = waits_for
    return out


async def _prompt(client, user, thread, prompt="Build it"):
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": prompt})
    assert r.status_code == 202, r.text
    return r.json()


async def _asks(client, user, proj):
    r = await client.get(f"{P}/{proj['id']}/asks", headers=hdr(user))
    assert r.status_code == 200, r.text
    return sorted(r.json()["asks"], key=lambda a: a["n"])


async def _answer(client, user, proj, *answers, expect=200):
    r = await client.post(f"{P}/{proj['id']}/asks/answer", headers=hdr(user), json={"answers": list(answers)})
    assert r.status_code == expect, r.text
    return r.json()


def _results(t, name):
    return [s["payload"] for s in t["steps"] if s["kind"] == "result" and s["payload"].get("name") == name]


async def _log(client, user, proj):
    r = await client.get(f"{P}/{proj['id']}/memory", headers=hdr(user))
    return [d for d in r.json()["decisions"]]


# ------------------------------------------------------------------ with a crew


async def test_two_decisions_one_job_waits_one_goes_on_then_the_answers_start_the_rest(user, client, db, provider, monkeypatch, pushes):
    scripts = {
        LEAD: [
            call(("ask_owner", {"questions": [q("Which database", "the storage job"), q("Dark theme", "the theme job", recommended=2)]})),
            call(("start_jobs", {"jobs": [job("builder", "Change a", [], model=A, files=["a.txt"], check="test-it"), job("builder", "Change b", [1], model=B, files=["b.txt"], check="test-it"), job("builder", "Change c", files=["c.txt"])]})),
            call(("wait", {})),
            say("I asked two things and did what I could."),
            call(("start_jobs", {"jobs": [job("builder", "Change b", [1], model=B, files=["b.txt"], check="test-it")]})),
            call(("wait", {})),
            say("All of it is in."),
        ],
        A: [call(("write_file", {"path": "a.txt", "text": "A\n"})), say("Changed a.")],
        B: [call(("write_file", {"path": "b.txt", "text": "B\n"})), say("Changed b.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    pc.commands["test-it"] = Command(exit=0)
    turn = await _prompt(client, user, thread)
    t = await _settled(client, user, turn["id"])
    # It has nothing left that it may do: waiting on the owner, saying for what.
    assert (t["status"], t["pause_reason"]) == ("paused", "decision"), t["steps"][-3:]
    note = t["steps"][-1]["payload"]
    assert note["code"] == "paused_decision" and "Waiting on you" in note["text"] and "Which database" in note["text"] and "Dark theme" in note["text"]
    # The two questions are rows, numbered, with their options and the recommendation.
    asked = await _asks(client, user, proj)
    assert [(a["n"], a["title"], a["status"], a["recommended"], a["blocks"]) for a in asked] == [
        (1, "Which database", "open", 0, {"everything": False, "work": "the storage job"}),
        (2, "Dark theme", "open", 1, {"everything": False, "work": "the theme job"}),
    ]
    assert asked[0]["options"][0] == {"label": "Yes", "leads_to": "It is done the simple way."} and asked[0]["allow_other"] is True
    # The job that waited for decision 1 was refused by name; the one that said nothing was refused too; the free one ran and landed.
    started = _results(t, "start_jobs")[0]["data"]
    assert [j["title"] for j in started["jobs"]] == ["Change a"]
    assert [(j["title"], "decision 1" in j["why"] and "Which database" in j["why"]) for j in started["not_started"]][0] == ("Change b", True)
    assert "waits_for" in started["not_started"][1]["why"]
    jobs = (await _jobs(client, user, turn["id"]))["jobs"]
    assert [(j["title"], j["state"]) for j in jobs] == [("Change a", "landed")]
    assert _files(pc, proj)["a.txt"] == "A\n" and _files(pc, proj)["b.txt"] == "b\n"
    # Waiting spends nothing: no model is asked anything while it waits.
    calls = len(model.asked)
    await asyncio.sleep(0.3)
    assert len(model.asked) == calls and len(model.of(LEAD)) == 4
    # The owner's devices were told: once when the decisions opened, once when the work stopped to wait.
    assert [p[0] for p in pushes] == ["Shop site: 2 decisions are waiting for you", "Shop site is waiting on you"]
    # Continue does not get past an unanswered decision.
    r = await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))
    assert r.status_code == 409 and "answer" in r.json()["detail"].lower()
    # Both answered together: one with an option, one in the owner's own words.
    got = await _answer(client, user, proj, {"id": asked[0]["id"], "option": 1}, {"id": asked[1]["id"], "text": "Only if it is quick"})
    assert got["open"] == 0 and [a["status"] for a in got["asks"]] == ["answered", "answered"]
    t = await _settled(client, user, turn["id"], statuses=("done", "failed", "stopped", "paused"))
    assert t["status"] == "done", t["summary"]
    # The model was given the question and the chosen answer, as the owner's.
    told = [m["content"] for m in model.of(LEAD)[4]["messages"] if m["role"] == "user"][-1]
    assert "Decision 1, 'Which database': the owner chose \"No\"" in told and "It is left as it is." in told
    assert "Decision 2, 'Dark theme': the owner answered in their own words: \"Only if it is quick\"" in told and told.startswith("[Promptly: about the decisions")
    # The job that was held back could now be started, and was.
    jobs = (await _jobs(client, user, turn["id"]))["jobs"]
    assert [(j["title"], j["state"]) for j in jobs] == [("Change a", "landed"), ("Change b", "landed")]
    assert _files(pc, proj)["b.txt"] == "B\n"
    # Both answers are in the decisions log, for later prompts.
    log = [d["text"] for d in await _log(client, user, proj)]
    assert "Which database: No (the owner's decision)" in log and "Dark theme: Only if it is quick (the owner's decision)" in log
    assert "Which database: No" in model.of(LEAD)[4]["system"] and "Decisions waiting for the owner" not in model.of(LEAD)[4]["system"]
    # While they were open the orchestrator was shown them at every step.
    assert "## Decisions waiting for the owner" in model.of(LEAD)[1]["system"] and "1. Which database" in model.of(LEAD)[1]["system"]


async def test_a_decision_that_blocks_everything_starts_no_job_and_waiting_on_jobs_is_not_waiting_on_the_owner(user, client, db, provider, monkeypatch, pushes):
    go = asyncio.Event()
    scripts = {
        LEAD: [
            call(("start_jobs", {"jobs": [job("builder", "Change a", model=A, files=["a.txt"], check="test-it")]})),
            call(("ask_owner", {"questions": [q("Ship it")]})),
            call(("start_jobs", {"jobs": [job("builder", "Change b", [], model=B, files=["b.txt"])]})),
            call(("wait", {})),
            call(("wait", {})),
            say("Done."),
        ],
        A: [("hold", go, call(("write_file", {"path": "a.txt", "text": "A\n"}))), say("Changed a.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    pc.commands["test-it"] = Command(exit=0)
    turn = await _prompt(client, user, thread)
    await _job_is(client, user, turn["id"], 1, ("running",))
    for _ in range(200):
        t = await _turn(client, user, turn["id"])
        if len(_results(t, "start_jobs")) == 2:
            break
        await asyncio.sleep(0.02)
    refused = _results(t, "start_jobs")[1]["data"]
    assert refused["jobs"] == [] and "blocks everything" in refused["not_started"][0]["why"] and "Ship it" in refused["not_started"][0]["why"]
    # A job already going is not stopped by the question, and waiting for it is ordinary waiting.
    assert t["status"] == "running"
    go.set()
    t = await _settled(client, user, turn["id"])
    # The first wait heard job 1 land; the second had nothing going and an open decision: the prompt waits on the owner there.
    assert (t["status"], t["pause_reason"]) == ("paused", "decision")
    assert (await _jobs(client, user, turn["id"]))["jobs"][0]["state"] == "landed"
    calls = len(model.of(LEAD))
    asked = await _asks(client, user, proj)
    await _answer(client, user, proj, {"id": asked[0]["id"], "option": 0})
    t = await _settled(client, user, turn["id"], statuses=("done", "failed", "stopped", "paused"))
    assert t["status"] == "done"
    # The wait that was cut short was answered (with the owner's answer following it), then one more model call closed it.
    assert len(model.of(LEAD)) == calls + 1
    assert "the owner chose \"Yes\"" in " ".join(str(m.get("content")) for m in model.of(LEAD)[-1]["messages"])


async def test_a_subagent_cannot_ask_the_owner_and_at_most_six_decisions_are_open(user, client, db, provider, monkeypatch, pushes):
    from app.projects import asks, tools

    scripts = {
        LEAD: [
            call(("start_jobs", {"jobs": [job("builder", "Change a", model=A, files=["a.txt"])]})),
            call(("wait", {})),
            call(("ask_owner", {"questions": [q(f"Question {i}", "part of it") for i in range(1, 5)]})),
            call(("ask_owner", {"questions": [q(f"More {i}", "part of it") for i in range(1, 4)]})),
            call(("ask_owner", {"questions": [q("Fifth", "part of it"), q("Sixth", "part of it")]})),
            call(("ask_owner", {"questions": [q("Seventh", "part of it")]})),
            say("Asked."),
        ],
        A: [call(("ask_owner", {"questions": [q("May I")]})), say("I could not ask.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = await _prompt(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision")
    # The builder was never offered the tool, and calling it anyway got it nowhere.
    assert "ask_owner" not in {x["function"]["name"] for x in model.of(A)[0]["tools"]}
    assert "ask_owner" in {x["function"]["name"] for x in model.of(LEAD)[0]["tools"]}
    agent = (await _jobs(client, user, turn["id"]))["agents"][0]
    steps = (await client.get(f"{P}/agents/{agent['id']}", headers=hdr(user))).json()["steps"]
    said = next(s["payload"] for s in steps if s["kind"] == "result")
    assert said["ok"] is False and "no tool called 'ask_owner'" in said["error"]
    for role in ("builder", "scout", "reviewer", "adviser"):
        assert "ask_owner" not in tools.BY_ROLE[role]
    # Four, then three more would make seven: refused whole, with how much room is left. Two more fit; a seventh does not.
    r = _results(t, "ask_owner")
    assert [x["ok"] for x in r] == [True, False, True, False]
    assert r[1]["code"] == "full" and "at most 6" in r[1]["error"] and "room for 2 more" in r[1]["error"] and "Wait for answers" in r[1]["error"]
    assert r[3]["code"] == "full" and "6 decisions are already waiting" in r[3]["error"]
    assert [a["title"] for a in await _asks(client, user, proj)] == ["Question 1", "Question 2", "Question 3", "Question 4", "Fifth", "Sixth"]
    assert asks.MAX_OPEN == 6 and tools.MAX_ASK_QUESTIONS == 4
    # More than four in one call is not a valid call at all.
    assert tools.parse("ask_owner", json.dumps({"questions": [q(f"Q{i}") for i in range(5)]}), tools.BY_ROLE["orchestrator"]).error
    # Even handed the call by code, a subagent's run is refused.
    done: dict = {}

    class _Sub:
        agent_id, role, project_id, user_id, turn_id = uuid.uuid4(), "builder", uuid.UUID(proj["id"]), None, uuid.UUID(turn["id"])

    await asks.writer(_Sub(), {"questions": [q("Sneaky")]}, done, [])(db)
    assert done["ok"] is False and "Only the orchestrator" in done["error"]


# ------------------------------------------------------------------ with no crew


async def test_alone_a_decision_that_blocks_everything_pauses_at_once_and_nothing_is_changed_until_the_answer(user, client, db, provider, monkeypatch, pushes):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"a.txt": "one\n"})
    model = Model(
        monkeypatch,
        [
            call(("ask_owner", {"questions": [q("Delete the old data", options=[{"label": "Delete", "leads_to": "It is gone for good."}, {"label": "Keep", "leads_to": "It stays."}], recommended=2, allow_other=False)]}), ("write_file", {"path": "a.txt", "text": "ahead\n"})),
            call(("write_file", {"path": "a.txt", "text": "kept\n"})),
            say("Kept the old data."),
        ],
    )
    turn = await _prompt(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision")
    # The change asked for in the same breath was refused by Promptly, and the model was not asked again.
    w = _results(t, "write_file")[0]
    assert w["ok"] is False and w["code"] == "blocked" and "decision 1" in w["error"]
    assert _files(pc, proj)["a.txt"] == "one\n" and len(model.asked) == 1
    await asyncio.sleep(0.2)
    assert len(model.asked) == 1
    assert "pauses here" in _results(t, "ask_owner")[0]["data"]["next"]
    asked = await _asks(client, user, proj)
    assert asked[0]["blocks"] == {"everything": True, "work": ""} and asked[0]["allow_other"] is False
    # Its own words are not taken when the question did not allow them; an option outside the list is not one.
    assert (await client.post(f"{P}/{proj['id']}/asks/answer", headers=hdr(user), json={"answers": [{"id": asked[0]["id"], "text": "Whatever"}]})).status_code == 422
    assert (await client.post(f"{P}/{proj['id']}/asks/answer", headers=hdr(user), json={"answers": [{"id": asked[0]["id"], "option": 3}]})).status_code == 422
    assert (await client.post(f"{P}/{proj['id']}/asks/answer", headers=hdr(user), json={"answers": [{"id": asked[0]["id"]}]})).status_code == 422
    await _answer(client, user, proj, {"id": asked[0]["id"], "option": 1})
    t = await _settled(client, user, turn["id"], statuses=("done", "failed", "stopped", "paused"))
    assert t["status"] == "done" and _files(pc, proj)["a.txt"] == "kept\n"
    assert "the owner chose \"Keep\"" in " ".join(str(m.get("content")) for m in model.asked[1]["messages"])
    assert [s["payload"]["code"] for s in t["steps"] if s["kind"] == "note" and s["payload"]["code"].startswith("resumed")] == ["resumed_decision"]
    assert [p[0] for p in pushes] == ["Shop site: a decision is waiting for you", "Shop site is waiting on you"]


async def test_alone_work_declared_as_not_waiting_goes_on_and_the_prompt_does_not_close_over_an_open_decision(user, client, db, provider, monkeypatch, pushes):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"a.txt": "one\n", "b.txt": "b\n"})
    model = Model(
        monkeypatch,
        [
            call(("ask_owner", {"questions": [q("Name of the app", "the title on the home page", recommended=None)], "meanwhile": "the footer, which does not use the name"})),
            call(("write_file", {"path": "b.txt", "text": "footer\n"})),
            say("The footer is done; the title waits for your answer."),
            call(("write_file", {"path": "a.txt", "text": "Sunrise\n"})),
            say("Titled."),
        ],
    )
    turn = await _prompt(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision")
    # What it said did not wait was done; then, with nothing left, it waited instead of finishing.
    assert _files(pc, proj) == {"a.txt": "one\n", "b.txt": "footer\n", "README.md": "hello"} or _files(pc, proj)["b.txt"] == "footer\n"
    assert _files(pc, proj)["a.txt"] == "one\n" and len(model.asked) == 3 and t["summary"] is None
    asked = await _asks(client, user, proj)
    assert asked[0]["meanwhile"] == "the footer, which does not use the name" and asked[0]["recommended"] is None and asked[0]["auto_at"] is None
    await _answer(client, user, proj, {"id": asked[0]["id"], "text": "Sunrise"})
    t = await _settled(client, user, turn["id"], statuses=("done", "failed", "stopped", "paused"))
    assert t["status"] == "done" and _files(pc, proj)["a.txt"] == "Sunrise\n"


async def test_alone_a_partial_decision_with_no_work_declared_pauses_too(user, client, db, provider, monkeypatch, pushes):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"a.txt": "one\n"})
    model = Model(monkeypatch, [call(("ask_owner", {"questions": [q("Colour", "the buttons")]})), say("Done.")])
    turn = await _prompt(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision") and len(model.asked) == 1
    # A message typed instead of an answer is read (one model call), and the decision is still the owner's to answer.
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Any colour is fine"})
    assert r.status_code == 202 and r.json()["steered"] is True
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision") and len(model.asked) == 2
    assert [a["status"] for a in await _asks(client, user, proj)] == ["open"]
    # Stop: nobody waits for the answer any more.
    assert (await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))).status_code == 200
    asked = await _asks(client, user, proj)
    assert [a["status"] for a in asked] == ["cancelled"]
    await _answer(client, user, proj, {"id": asked[0]["id"], "option": 0}, expect=409)
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["open_decisions"] == 0


# ------------------------------------------------------------------ "go with the recommended option"


async def test_the_recommended_option_is_taken_after_the_owners_minutes_and_can_be_changed_afterwards(user, client, db, provider, monkeypatch, pushes):
    from app.projects import asks
    from app.projects.models import ProjAsk

    pc, proj, thread = await _lone_world(client, db, user, provider, files={"a.txt": "one\n"})
    # Off unless the owner turns it on.
    assert proj["decision_default_minutes"] is None
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"decision_default_minutes": 5})
    assert r.status_code == 200 and r.json()["decision_default_minutes"] == 5
    model = Model(
        monkeypatch,
        [
            call(("ask_owner", {"questions": [q("Tabs or spaces", recommended=2, options=[{"label": "Tabs", "leads_to": "Tabs everywhere."}, {"label": "Spaces", "leads_to": "Four spaces."}]), q("No favourite", recommended=None)]})),
            say("Half answered."),
            say("Noted the change."),
        ],
    )
    turn = await _prompt(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision")
    one, two = await _asks(client, user, proj)
    # Only a decision with a recommendation gets a time.
    assert one["auto_at"] is not None and two["auto_at"] is None
    assert timedelta(minutes=4) < datetime.fromisoformat(one["auto_at"]) - datetime.now(timezone.utc) < timedelta(minutes=6)
    # Nothing happens before the time is up.
    assert await asks.sweep() == 0
    await db.execute(update(ProjAsk).where(ProjAsk.id == uuid.UUID(one["id"])).values(auto_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    await db.commit()
    assert await asks.sweep() == 1
    one, two = await _asks(client, user, proj)
    assert one["status"] == "answered" and one["answer"] == {"option": 1, "text": "Spaces", "by": "default", "minutes": 5} and two["status"] == "open"
    # The other still blocks everything, so the work goes on waiting and nothing is spent.
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "decision") and len(model.asked) == 1
    log = [d for d in await _log(client, user, proj)]
    assert log[0]["text"] == "Tabs or spaces: Spaces (chosen for the owner: no answer in 5 minutes, so the recommended option was taken)"
    await _answer(client, user, proj, {"id": two["id"], "option": 0})
    t = await _settled(client, user, turn["id"], statuses=("done", "failed", "stopped", "paused"))
    assert t["status"] == "done"
    told = json.dumps(model.asked[1]["messages"])
    assert "did not answer in 5 minutes, so the option you recommended was taken" in told and "The owner may still change it." in told
    # Changed afterwards: the model is told, the log line is replaced, and nothing is undone.
    got = await _answer(client, user, proj, {"id": one["id"], "option": 0})
    assert got["asks"][0]["answer"] == {"option": 0, "text": "Tabs", "by": "owner", "changed": True}
    log = await _log(client, user, proj)
    assert [(d["text"], d["struck"]) for d in log if d["text"].startswith("Tabs or spaces")] == [("Tabs or spaces: Tabs (the owner's decision)", False), (log[-1]["text"], True)]
    assert _files(pc, proj)["a.txt"] == "one\n"
    # The same answer again tells nobody anything.
    assert (await _answer(client, user, proj, {"id": one["id"], "option": 0}))["asks"] == []
    # Turned off again.
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"decision_default_minutes": 0})).json()["decision_default_minutes"] is None


# ------------------------------------------------------------------ the owner's alone


async def test_decisions_are_the_owners_alone_and_are_counted_on_the_project(user, client, db, provider, monkeypatch, pushes):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"a.txt": "one\n"})
    Model(monkeypatch, [call(("ask_owner", {"questions": [q("Which licence"), q("Which name", "the readme")]}))])
    turn = await _prompt(client, user, thread)
    await _settled(client, user, turn["id"])
    asked = await _asks(client, user, proj)
    other = await person(db, "admin")
    await turn_on(client, other)
    # Another admin: the project's decisions are not there for them, to read or to answer.
    assert (await client.get(f"{P}/{proj['id']}/asks", headers=hdr(other))).status_code == 404
    r = await client.post(f"{P}/{proj['id']}/asks/answer", headers=hdr(other), json={"answers": [{"id": asked[0]["id"], "option": 0}]})
    assert r.status_code == 404
    assert [a["status"] for a in await _asks(client, user, proj)] == ["open", "open"]
    # Nor through a project of their own: a decision is answered only inside its own project.
    from tests.projects_fake import paired, project

    theirs = await project(client, other, await paired(client, other, name="Other PC"), name="Other project")
    r = await client.post(f"{P}/{theirs['id']}/asks/answer", headers=hdr(other), json={"answers": [{"id": asked[0]["id"], "option": 0}]})
    assert r.status_code == 404
    assert [a["status"] for a in await _asks(client, user, proj)] == ["open", "open"]
    # The count is on the project, in the list and alone, and the conversation's stream says what is open.
    listed = (await client.get(P, headers=hdr(user))).json()["projects"]
    assert next(p for p in listed if p["id"] == proj["id"])["open_decisions"] == 2
    assert (await client.get(P, headers=hdr(other))).json()["projects"][0]["open_decisions"] == 0
    from app.projects import runs_router

    hello, _steps = await runs_router._snapshot(user.id, uuid.UUID(thread["id"]), (0, 0))
    assert [a["title"] for a in hello["asks"]] == ["Which licence", "Which name"]
    assert await runs_router._snapshot(other.id, uuid.UUID(thread["id"]), (0, 0)) is None
    # The step that asked says which decisions it opened, so the page can draw the cards where they were asked.
    t = await _turn(client, user, turn["id"])
    assert [a["id"] for a in _results(t, "ask_owner")[0]["data"]["asked"]] == [a["id"] for a in asked]


async def test_what_an_agent_writes_in_a_question_has_secrets_hidden(user, client, db, provider, monkeypatch, pushes):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"a.txt": "one\n"})
    secret = "sk-ant-api03-" + "a1B2c3D4e5F6g7H8" * 5
    Model(monkeypatch, [call(("ask_owner", {"questions": [q(f"Use key {secret}", options=[{"label": "Yes", "leads_to": f"Uses {secret}"}, {"label": "No", "leads_to": "Does not."}])]}))])
    turn = await _prompt(client, user, thread)
    await _settled(client, user, turn["id"])
    assert secret not in json.dumps(await _asks(client, user, proj)) and secret not in json.dumps(pushes)


# ------------------------------------------------------------------ where the folder is


async def test_the_folders_path_is_kept_as_text_for_the_owner_only(user, client, db, provider, monkeypatch):
    from app.projects import relay
    from app.projects.models import ProjProject

    pc, proj, thread = await _lone_world(client, db, user, provider)
    # An older app sends no path: the name is all there is.
    assert proj["folder"]["path"] is None
    fid = proj["folder"]["id"]
    pc.folders[fid]["path"] = "C:\\Users\\sam\\Dev\\shop-site\x07"
    await pc.send_folders()
    for _ in range(200):
        got = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
        if got["folder"]["path"]:
            break
        await asyncio.sleep(0.02)
    # Kept as plain text (control characters out), next to the name, which is still only the last part.
    assert got["folder"] == {"id": fid, "name": proj["folder"]["name"], "path": "C:\\Users\\sam\\Dev\\shop-site"}
    listed = (await client.get(f"{P}/runners/{pc.runner_id}/folders", headers=hdr(user))).json()["folders"]
    assert next(f for f in listed if f["id"] == fid)["path"] == "C:\\Users\\sam\\Dev\\shop-site"
    # Cut to size; not a string is not a path.
    assert len(relay.folder_path("x" * 5000)) == 1024 and relay.folder_path(["C:\\"]) is None and relay.folder_path("  ") is None
    assert "path" not in relay.clean_folder({"id": fid, "name": "shop-site"})
    # Nobody else is shown it.
    other = await person(db, "admin")
    await turn_on(client, other)
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(other))).status_code == 404
    assert (await client.get(f"{P}/runners/{pc.runner_id}/folders", headers=hdr(other))).status_code == 404
    # Every request to the computer still names the folder by its id, never by the path.
    assert (await db.execute(select(ProjProject.folder_id).where(ProjProject.id == uuid.UUID(proj["id"])))).scalar_one() == fid
    assert "shop-site" not in json.dumps([m.get("folder") for m in pc.asked])
