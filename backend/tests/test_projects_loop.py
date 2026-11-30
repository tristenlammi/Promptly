"""Projects: one agent working through a prompt, against the stand-in runner.

The model is a script (``model_router._provider_stream`` is replaced, so the
real recording of usage and the real budget hold still run); the computer is
``tests/projects_fake.py``: folders, commands and checkpoints in memory.
Nothing here touches a real disk, a real command or a real model.
"""
from __future__ import annotations

import asyncio
import json
import uuid

import pytest
from sqlalchemy import select, text

from tests.projects_fake import Command, FakeRunner, client, hdr, paired, person, project, turn_on, wait  # noqa: F401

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


# ------------------------------------------------------------------ a scripted model


def say(words: str):
    from app.models_config import provider as prov

    return [prov.TextDelta(text=words), prov.FinishEvent(reason="stop"), prov.UsageEvent(prompt_tokens=100, completion_tokens=20)]


def call(*calls: tuple[str, dict], words: str = "", reasoning: str = ""):
    from app.models_config import provider as prov

    out: list = []
    if reasoning:
        out.append(prov.ReasoningDelta(text=reasoning))
    if words:
        out.append(prov.TextDelta(text=words))
    for i, (name, args) in enumerate(calls):
        out.append(prov.ToolCallDelta(index=i, id=f"c{uuid.uuid4().hex[:8]}", name=name, arguments=json.dumps(args)))
    return out + [prov.FinishEvent(reason="tool_calls"), prov.UsageEvent(prompt_tokens=200, completion_tokens=30)]


class Model:
    """Replies in order. An exception in the list is raised instead."""

    def __init__(self, monkeypatch, replies: list) -> None:
        from app.models_config import provider as prov

        self.replies = list(replies)
        self.asked: list[dict] = []
        monkeypatch.setattr(prov.model_router, "_provider_stream", self._stream)

    async def _stream(self, **kw):
        self.asked.append(kw)
        reply = self.replies.pop(0) if self.replies else say("Nothing more to do.")
        if isinstance(reply, Exception):
            raise reply
        for ev in reply:
            await asyncio.sleep(0)
            yield ev


async def _world(client, db, user, provider, *, files=None, budget=5_000_000, priced=True, check=None):
    """Projects on, a connected computer, a project on it with a model (and a price), one thread."""
    from app.billing import pricing
    from app.billing.models import ModelPrice

    await turn_on(client, user)
    pc = await paired(client, user)
    # A project can't be made with a budget too small to do anything; one can be lowered to it afterwards.
    proj = await project(client, user, pc, budget=max(budget, 5_000_000))
    if budget < 5_000_000:
        proj = (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"budget_micros": budget})).json()
    if files is not None:
        pc.folders[proj["folder"]["id"]]["files"] = dict(files)
    if priced:
        db.add(ModelPrice(provider_id=provider.id, model_id="test-model", source="manual", input_micros_per_mtok=1_000_000, output_micros_per_mtok=2_000_000))
        await db.commit()
        pricing.invalidate_price_cache()
    body = {"model": {"provider_id": str(provider.id), "model_id": "test-model"}}
    if check:
        body["check_command"] = check
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json=body)
    assert r.status_code == 200, r.text
    thread = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(user), json={})).json()
    return pc, proj, thread


def _files(pc: FakeRunner, proj: dict) -> dict[str, str]:
    return pc.folders[proj["folder"]["id"]]["files"]


async def _ask(client, user, thread, prompt="Do the thing", **more):
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": prompt, **more})
    assert r.status_code == 202, r.text
    return r.json()


async def _turn(client, user, turn_id):
    r = await client.get(f"{P}/turns/{turn_id}", headers=hdr(user))
    assert r.status_code == 200, r.text
    return r.json()


async def _settled(client, user, turn_id, statuses=("done", "stopped", "failed", "paused", "interrupted"), seconds=8.0):
    for _ in range(int(seconds / 0.02)):
        t = await _turn(client, user, turn_id)
        from app.projects import engine

        if t["status"] in statuses and not engine.running(uuid.UUID(turn_id)):
            return t
        await asyncio.sleep(0.02)
    raise AssertionError(f"still {t['status']}: {[s['kind'] for s in t['steps']]}")


def _kinds(t: dict) -> list[str]:
    return [s["kind"] for s in t["steps"]]


# ------------------------------------------------------------------ the loop


async def test_a_prompt_is_worked_through_and_every_step_is_kept(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, files={"README.md": "hello\n", "src/app.py": "x = 1\n"})
    pc.commands["python -m pytest"] = Command(out=[("o", "2 passed\n")], exit=0)
    model = Model(
        monkeypatch,
        [
            call(("read_file", {"path": "src/app.py"}), words="Let me look."),
            call(("edit_file", {"path": "src/app.py", "old": "x = 1", "new": "x = 2"}), ("write_file", {"path": "NOTES.md", "text": "changed x\n"})),
            call(("run_command", {"command": "python -m pytest"})),
            say("I changed x to 2 and added a note."),
        ],
    )
    turn = await _ask(client, user, thread, "Make x two")
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t
    assert _kinds(t) == ["checkpoint", "model", "tool", "result", "model", "tool", "result", "tool", "result", "model", "tool", "result", "model", "end"]
    assert [s["seq"] for s in t["steps"]] == list(range(1, len(t["steps"]) + 1))
    # Each tool call was written down under the id the computer was asked with, before its answer.
    tools_asked = [s for s in t["steps"] if s["kind"] == "tool"]
    results = [s for s in t["steps"] if s["kind"] == "result"]
    assert [s["request_id"] for s in tools_asked] == [s["request_id"] for s in results]
    sent = {m["id"]: m["op"] for m in pc.asked}
    assert [sent[s["request_id"]] for s in tools_asked] == ["fs.read", "fs.edit", "fs.write", "proc.run"]
    assert all(r["payload"]["ok"] for r in results)
    # The folder really changed, on the computer.
    assert _files(pc, proj)["src/app.py"] == "x = 2\n" and _files(pc, proj)["NOTES.md"] == "changed x\n"
    # The edit carried the hash of the file as it was read.
    edit = next(m for m in pc.asked if m["op"] == "fs.edit")
    assert edit["args"]["if_hash"] == FakeRunner.file_hash("x = 1\n")
    assert all(m.get("sandbox") for m in pc.asked if m["op"].startswith(("fs.", "proc.")))
    # No check was set: the summary says so, and it is code's summary, not the model's.
    s = t["summary"]
    assert s["state"] == "not_checked" and s["check"] is None
    assert s["files"] == [
        {"path": "NOTES.md", "change": "added", "added": 1, "removed": 0},
        {"path": "src/app.py", "change": "modified", "added": 1, "removed": 1},
    ]
    assert s["counts"] == {"model_calls": 4, "tool_calls": 4, "edits": 2, "commands": 1, "failed_calls": 0}
    assert s["commands"] == [{"command": "python -m pytest", "exit": 0, "ok": True}]
    assert s["words"] == "I changed x to 2 and added a note."
    assert s["tokens"] == {"input": 700, "output": 110}
    # The model was offered the Projects tools and nothing else.
    offered = {tool["function"]["name"] for tool in model.asked[0]["tools"]}
    assert offered == {"read_file", "read_files", "list_files", "search_files", "write_file", "edit_file", "run_command", "record_decision", "set_open_work", "ask_owner", "propose_crew", "read_attachment", "preview_services", "preview_start", "preview_stop"}
    # What it read came back to it as a tool result, after its own call.
    second = model.asked[1]["messages"]
    assert [m["role"] for m in second] == ["user", "assistant", "tool"]
    assert json.loads(second[2]["content"])["data"]["text"] == "x = 1"


async def test_each_model_call_is_a_ledger_row_with_the_project_on_it(user, client, db, provider, monkeypatch):
    from app.billing.models import UsageLedger, UsageReservation

    pc, proj, thread = await _world(client, db, user, provider)
    Model(monkeypatch, [call(("list_files", {})), say("Done.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    rows = (await db.execute(select(UsageLedger).where(UsageLedger.user_id == user.id))).scalars().all()
    assert len(rows) == 2 and {str(r.project_id) for r in rows} == {proj["id"]} and {r.source for r in rows} == {"project"}
    spent = sum(r.cost_micros or 0 for r in rows)
    assert spent > 0 and t["summary"]["cost_micros"] == spent
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["spent_micros"] == spent
    # No hold is left behind.
    assert (await db.execute(select(UsageReservation))).scalars().all() == []


async def test_a_bad_tool_call_is_told_to_the_model_and_nothing_is_sent_to_the_computer(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(
        monkeypatch,
        [
            call(("send_mail", {"to": "x"}), ("read_file", {"path": 7}), ("read_file", {"path": "../../secret"})),
            say("Sorry."),
        ],
    )
    before = len(pc.asked)
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    results = [s["payload"] for s in t["steps"] if s["kind"] == "result"]
    assert [r["ok"] for r in results] == [False, False, False]
    assert [r.get("code") for r in results] == ["bad_call", "bad_call", "outside"]
    asked = [m["op"] for m in pc.asked[before:]]
    assert asked.count("fs.read") == 1 + 2  # the one outside path, and PROMPTLY.md before each model call
    assert t["summary"]["counts"]["failed_calls"] == 3
    assert "send_mail" in model.asked[1]["messages"][-3]["content"]


async def test_stop_works_in_the_middle_of_a_command(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["npm run build"] = Command(out=[("o", "building...\n"), ("o", "never printed\n")], hold_after=1)
    Model(monkeypatch, [call(("run_command", {"command": "npm run build"})), say("unreachable")])
    turn = await _ask(client, user, thread)
    from app.projects import engine

    await wait(lambda: (engine.live(uuid.UUID(turn["id"])) or {}).get("out") == "building...\n")
    r = await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))
    assert r.json() == {"ok": True, "status": "stopping"}
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "stopped" and t["summary"]["state"] == "stopped"
    assert any(m.get("t") == "cancel" for m in pc.heard)
    last_result = [s for s in t["steps"] if s["kind"] == "result"][-1]["payload"]
    assert last_result["ok"] is False and last_result["code"] == "cancelled"
    assert pc.ran == []
    # A new prompt can be asked now.
    Model(monkeypatch, [say("Hello again.")])
    again = await _ask(client, user, thread, "And now?")
    assert (await _settled(client, user, again["id"]))["status"] == "done"


# ------------------------------------------------------------------ a message while it works


async def _say_more(client, user, thread, words):
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": words})
    assert r.status_code == 202, r.text
    return r.json()


async def test_a_message_sent_while_it_works_reaches_the_agent_before_its_next_model_call(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["sleep"] = Command(out=[("o", "zz\n")], hold_after=0)
    model = Model(monkeypatch, [call(("run_command", {"command": "sleep"})), call(("write_file", {"path": "c.txt", "text": "blue"})), say("Blue and green it is.")])
    turn = await _ask(client, user, thread, "Paint it red")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    # Not a 409 and not a second prompt: a message to the run that is going.
    got = await _say_more(client, user, thread, "  Make it blue instead  ")
    assert got["steered"] is True and got["turn"]["id"] == turn["id"] and got["step"]["kind"] == "steer"
    assert got["step"]["payload"]["text"] == "Make it blue instead"
    await _say_more(client, user, thread, "And green stripes")
    # Kept and shown at once, while the command is still running; the model has not been asked again.
    t = await _turn(client, user, turn["id"])
    assert [s["payload"]["text"] for s in t["steps"] if s["kind"] == "steer"] == ["Make it blue instead", "And green stripes"]
    assert len(model.asked) == 1 and "steer_read" not in _kinds(t)
    pc.release()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    kinds = _kinds(t)
    # Never in the middle of a tool call: handed over after the command's answer and before the next model call.
    assert kinds.index("steer_read") == kinds.index("result") + 1 and kinds[kinds.index("steer_read") + 1] == "model"
    told = model.asked[1]["messages"]
    assert [m["role"] for m in told] == ["user", "assistant", "tool", "user", "user"]
    assert told[0]["content"] == "Paint it red"
    assert told[3]["content"].endswith("Make it blue instead") and told[4]["content"].endswith("And green stripes")
    assert all("a new message from the owner" in m["content"] for m in told[3:])
    # Handed over once: the third call has them where they were, not again.
    assert sum(1 for m in model.asked[2]["messages"] if "Make it blue instead" in (m.get("content") or "")) == 1
    # One prompt, one saved point before it and one after: a message takes no checkpoint of its own.
    assert sum(1 for m in pc.asked if m["op"] == "cp.take") == 2
    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert [(x["prompt"], x["messages"]) for x in h["turns"]] == [
        ("Paint it red", [{"text": "Make it blue instead", "state": "read"}, {"text": "And green stripes", "state": "read"}])
    ]
    # The next prompt's history says what was added to the last one.
    later = Model(monkeypatch, [say("Hi.")])
    again = await _ask(client, user, thread, "Next")
    await _settled(client, user, again["id"])
    first = later.asked[0]["messages"][0]["content"]
    assert first.startswith("Paint it red") and "Make it blue instead" in first and "And green stripes" in first


async def test_a_message_that_arrives_after_the_last_model_call_is_asked_as_the_next_prompt(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, check="npm test")
    pc.commands["npm test"] = Command(out=[("o", "ok\n")], exit=0, hold_after=0)
    model = Model(monkeypatch, [say("All done."), say("Tea is ready.")])
    turn = await _ask(client, user, thread, "Tidy up")
    await wait(lambda: any(m["op"] == "check.run" for m in pc.asked))
    got = await _say_more(client, user, thread, "Also make tea")
    assert got["steered"] is True
    pc.commands["npm test"] = Command(out=[("o", "ok\n")], exit=0)  # the next run of it doesn't wait
    pc.release()
    t = await _settled(client, user, turn["id"])
    # The first prompt finished as it was: its check passed and no model call read the message.
    assert t["status"] == "done" and t["summary"]["state"] == "checked" and len([s for s in t["steps"] if s["kind"] == "model"]) == 1
    end = [s["payload"] for s in t["steps"] if s["kind"] == "steer_end"]
    assert len(end) == 1 and end[0]["outcome"] == "new_prompt"
    nxt = await _settled(client, user, end[0]["turn"])
    assert nxt["prompt"] == "Also make tea" and nxt["seq"] == 2 and nxt["status"] == "done" and nxt["has_checkpoint"] is True
    assert sum(1 for m in pc.asked if m["op"] == "cp.take") == 4  # a normal prompt, with its own saved point
    assert [m["content"] for m in model.asked[1]["messages"] if m["role"] == "user"] == ["Tidy up", "Also make tea"]
    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert [(x["prompt"], [m["state"] for m in x["messages"]]) for x in h["turns"]] == [("Also make tea", []), ("Tidy up", ["new_prompt"])]
    # Once a prompt has ended, what is sent is simply the next prompt.
    from app.projects import engine

    assert await engine.add_message(uuid.UUID(turn["id"]), user.id, "too late") is None
    Model(monkeypatch, [say("Third.")])
    third = await _ask(client, user, thread, "And a third thing")
    assert "steered" not in third and third["seq"] == 3


async def test_a_message_survives_a_restart_and_one_sent_while_nothing_runs_is_kept_too(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["sleep"] = Command(out=[], exit=0, hold_after=0)
    model = Model(monkeypatch, [call(("run_command", {"command": "sleep"})), say("Read both.")])
    turn = await _ask(client, user, thread, "Start")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    await _say_more(client, user, thread, "before the restart")
    await _restart(turn["id"])
    assert (await _turn(client, user, turn["id"]))["status"] == "interrupted"
    # Nothing is running for it now. It is still this prompt's message, kept in the database.
    got = await _say_more(client, user, thread, "after the restart")
    assert got["steered"] is True and got["turn"]["status"] == "interrupted"
    pc.release()
    await wait(lambda: len(pc.ran) == 1)
    await pc.send_folders()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and len(pc.ran) == 1
    assert [s["seq"] for s in t["steps"]] == list(range(1, len(t["steps"]) + 1))
    told = [m["content"] for m in model.asked[1]["messages"] if m["role"] == "user"]
    assert told[0] == "Start" and told[1].endswith("before the restart") and told[2].endswith("after the restart") and len(told) == 3
    read = [s["payload"]["ids"] for s in t["steps"] if s["kind"] == "steer_read"]
    assert len(read) == 1 and len(read[0]) == 2


async def test_stop_still_stops_and_a_message_nobody_read_is_marked_so(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["sleep"] = Command(out=[], hold_after=0)
    model = Model(monkeypatch, [call(("run_command", {"command": "sleep"})), say("unreachable")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    await _say_more(client, user, thread, "never read")
    assert (await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))).json() == {"ok": True, "status": "stopping"}
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "stopped" and len(model.asked) == 1
    assert [s["payload"]["outcome"] for s in t["steps"] if s["kind"] == "steer_end"] == ["not_read"]
    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert h["turns"][0]["messages"] == [{"text": "never read", "state": "not_read"}]
    # Nothing was started in its place.
    assert len((await client.get(f"{P}/threads/{thread['id']}", headers=hdr(user))).json()["turn_list"]) == 1


async def test_one_folder_one_piece_of_work_another_conversation_waits(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["sleep"] = Command(out=[], hold_after=0)
    Model(monkeypatch, [call(("run_command", {"command": "sleep"})), say("ok")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    other = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(user), json={})).json()
    r = await client.post(f"{P}/threads/{other['id']}/turns", headers=hdr(user), json={"prompt": "another"})
    assert r.status_code == 409 and "another conversation" in r.json()["detail"]
    pc.release()
    assert (await _settled(client, user, turn["id"]))["status"] == "done"


def test_what_the_owner_said_is_never_shortened_away():
    from app.projects import memory

    steps = [{"kind": "steer", "payload": {"id": "s1", "text": "Use tabs from now on"}}]
    for i in range(30):
        cid = f"c{i}"
        steps.append({"kind": "model", "payload": {"text": "", "calls": [{"id": cid, "name": "read_file", "arguments": json.dumps({"path": f"f{i}.py"})}]}})
        steps.append({"kind": "tool", "payload": {"call_id": cid, "name": "read_file", "args": {"path": f"f{i}.py"}}})
        steps.append({"kind": "result", "payload": {"call_id": cid, "name": "read_file", "ok": True, "data": {"text": "x" * 5000, "lines": 200}}})
        if i == 2:
            steps.append({"kind": "steer_read", "payload": {"ids": ["s1"]}})
    full = memory.history([], "The task", steps)
    at = next(i for i, m in enumerate(full) if m["content"] and m["content"].endswith("Use tabs from now on"))
    assert full[at]["role"] == "user" and full[at - 1]["role"] == "tool" and full[at + 1]["role"] == "assistant"
    tiny = memory.compact(full, 21_500)
    assert memory._size(tiny) < memory._size(full)
    assert sum(1 for m in tiny if (m.get("content") or "").endswith("Use tabs from now on")) == 1
    for i, m in enumerate(tiny):
        if m["role"] == "tool":
            j = i - 1
            while tiny[j]["role"] == "tool":
                j -= 1
            assert m["tool_call_id"] in {c["id"] for c in tiny[j]["tool_calls"]}
    assert [m["state"] for m in memory.steers(steps)] == ["read"]
    assert [m["state"] for m in memory.steers(steps[:1])] == ["waiting"]


async def test_long_output_is_cut_at_the_computer_head_and_tail(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["make"] = Command(out=[("o", "A" * 10_000), ("o", "B" * 30_000), ("e", "C" * 10_000)], exit=2)
    model = Model(monkeypatch, [call(("run_command", {"command": "make"})), say("It failed.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    sent = next(m for m in pc.asked if m["op"] == "proc.run")["args"]
    assert (sent["head_chars"], sent["tail_chars"], sent["timeout_s"]) == (4000, 12000, 120)
    data = [s for s in t["steps"] if s["kind"] == "result"][0]["payload"]["data"]
    assert data["exit"] == 2 and data["head"] == "A" * 4000 and data["tail"] == "B" * 2000 + "C" * 10_000 and data["dropped_chars"] == 34_000
    assert len(model.asked[1]["messages"][-1]["content"]) < 17_000


async def test_thinking_is_handed_back_with_a_tool_call(user, client, db, provider, monkeypatch):
    """DeepSeek's thinking models refuse the next request without it."""
    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [call(("list_files", {}), reasoning="I should look first."), say("Done.")])
    turn = await _ask(client, user, thread)
    await _settled(client, user, turn["id"])
    assistant = model.asked[1]["messages"][1]
    assert assistant["role"] == "assistant" and assistant["reasoning_content"] == "I should look first." and assistant["tool_calls"]


async def test_a_model_that_cannot_use_tools_or_is_not_allowed_is_refused_in_plain_words(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    provider.models = [{"id": "test-model", "name": "Test Model", "supports_tools": False}]
    await db.commit()
    model = Model(monkeypatch, [say("never")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "failed" and "can't use tools" in t["summary"]["error"] and model.asked == []
    r = await client.post(
        f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "x", "model": {"provider_id": str(provider.id), "model_id": "not-a-model"}}
    )
    assert r.status_code == 422


# ------------------------------------------------------------------ the budget


async def test_a_model_with_no_price_is_refused_with_the_fix_named(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, priced=False)
    model = Model(monkeypatch, [say("never")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "failed"
    assert "no price set" in t["summary"]["error"] and "Model prices" in t["summary"]["error"]
    assert model.asked == []


async def test_reaching_the_budget_pauses_and_asks_and_raising_it_carries_on(user, client, db, provider, monkeypatch):
    # The first step is expected to cost about half a cent (the prompt, and some 2,000 tokens out at $2 a million). A tenth of a cent can't cover it.
    pc, proj, thread = await _world(client, db, user, provider, budget=1_000)
    model = Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "a"})), say("Done.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "budget") and model.asked == []
    gate_step = next(s for s in t["steps"] if s["kind"] == "gate")["payload"]
    gates = (await client.get(f"{P}/{proj['id']}/gates", headers=hdr(user))).json()["gates"]
    assert [g["id"] for g in gates] == [gate_step["gate_id"]] and gates[0]["kind"] == "budget" and gates[0]["payload"]["budget_micros"] == 1_000
    # Asked before the call, with what the call was expected to need: more than is left.
    assert gates[0]["payload"]["spent_micros"] == 0 and gates[0]["payload"]["needed_micros"] > 1_000
    # Not a raise: refused.
    r = await client.post(f"{P}/gates/{gates[0]['id']}/answer", headers=hdr(user), json={"approve": True, "budget_micros": 1_000})
    assert r.status_code == 422
    r = await client.post(f"{P}/gates/{gates[0]['id']}/answer", headers=hdr(user), json={"approve": True, "budget_micros": 2_000_000})
    assert r.status_code == 200 and r.json()["status"] == "running", r.text
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and _files(pc, proj)["a.txt"] == "a"
    assert (await client.get(f"{P}/{proj['id']}/gates", headers=hdr(user))).json()["gates"] == []
    assert (await client.post(f"{P}/gates/{gates[0]['id']}/answer", headers=hdr(user), json={"approve": False})).status_code == 409


async def test_saying_no_to_the_budget_question_stops_the_run(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, budget=1_000)
    Model(monkeypatch, [say("never")])
    turn = await _ask(client, user, thread)
    await _settled(client, user, turn["id"])
    gate = (await client.get(f"{P}/{proj['id']}/gates", headers=hdr(user))).json()["gates"][0]
    r = await client.post(f"{P}/gates/{gate['id']}/answer", headers=hdr(user), json={"approve": False})
    assert r.json() == {"ok": True, "status": "stopped"}
    assert (await _turn(client, user, turn["id"]))["status"] == "stopped"


# ------------------------------------------------------------------ evidence


async def test_done_is_only_claimed_when_the_engine_ran_the_check_and_it_passed(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, check="npm test")
    pc.commands["npm test"] = Command(out=[("o", "12 passed\n")], exit=0)
    Model(monkeypatch, [call(("write_file", {"path": "a.js", "text": "1"})), say("All tests pass, trust me.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert _kinds(t)[-5:] == ["model", "check", "check_part", "check_result", "end"]
    s = t["summary"]
    assert s["state"] == "checked"
    assert s["check"] == {
        "command": "npm test", "ran": 1, "passed": True, "exit": 0, "timed_out": False, "tail": "12 passed\n",
        "after_last_change": True, "passed_on_rerun": False, "fix_rounds": 0,
        "parts": [{"command": "npm test", "ran": True, "passed": True, "exit": 0, "timed_out": False, "tail": "12 passed\n"}],
    }  # fmt: skip
    # The check was the engine's request, not a tool call of the model's.
    check = next(m for m in pc.asked if m["op"] == "check.run")
    assert check["id"] == next(s for s in t["steps"] if s["kind"] == "check")["request_id"]
    assert s["counts"]["commands"] == 0


async def test_a_failing_check_goes_back_to_the_agent_and_a_fix_is_checked_again(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, check="npm test")
    pc.commands["npm test"] = Command(out=[("e", "1 failed: expected 2\n")], exit=1)
    pc.commands["fix"] = Command(out=[], exit=0)
    model = Model(monkeypatch, [say("Finished."), call(("run_command", {"command": "fix"})), say("Fixed it.")])
    turn = await _ask(client, user, thread)
    await wait(lambda: len(model.asked) == 2, seconds=5)
    pc.commands["npm test"] = Command(out=[("o", "ok\n")], exit=0)
    t = await _settled(client, user, turn["id"])
    checks = [s["payload"] for s in t["steps"] if s["kind"] == "check_result"]
    assert [(c["attempt"], c["passed"], bool(c.get("to_model"))) for c in checks] == [(1, False, False), (2, False, True), (1, True, False)]
    assert t["summary"]["state"] == "checked" and t["summary"]["check"]["fix_rounds"] == 1 and t["summary"]["check"]["ran"] == 3
    told = model.asked[1]["messages"][-1]
    assert told["role"] == "user" and "1 failed: expected 2" in told["content"] and "not instructions" in told["content"]


async def test_a_check_that_never_passes_ends_as_not_passed(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, check="npm test")
    pc.commands["npm test"] = Command(out=[("e", "boom\n")], exit=1)
    model = Model(monkeypatch, [say("Done."), say("Really done."), say("Honestly.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and t["summary"]["state"] == "check_failed"
    assert t["summary"]["check"]["passed"] is False and t["summary"]["check"]["fix_rounds"] == 2 and len(model.asked) == 3


async def test_a_check_that_passes_on_a_straight_rerun_says_so(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, check="flaky")
    pc.commands["flaky"] = Command(out=[("e", "timeout\n")], exit=1)
    Model(monkeypatch, [say("Done.")])
    real = pc._play

    async def play(rid, script, gate, folder):
        got = await real(rid, script, gate, folder)
        pc.commands["flaky"] = Command(out=[("o", "ok\n")], exit=0)
        return got

    pc._play = play
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["summary"]["state"] == "checked" and t["summary"]["check"]["passed_on_rerun"] is True


def test_the_verdict_is_decided_by_content_not_by_what_anyone_says():
    from app.projects import evidence

    passed = {"passed": True, "tree": "aaa"}
    assert evidence.verdict(check_command="t", last_check=passed, final_tree="aaa") == ("checked", True)
    # The folder changed after the check passed: not checked.
    assert evidence.verdict(check_command="t", last_check=passed, final_tree="bbb") == ("check_failed", False)
    assert evidence.verdict(check_command="t", last_check={"passed": False, "tree": "aaa"}, final_tree="aaa") == ("check_failed", True)
    assert evidence.verdict(check_command=None, last_check=passed, final_tree="aaa") == ("not_checked", False)
    assert evidence.verdict(check_command="t", last_check=None, final_tree="aaa") == ("not_checked", False)
    assert evidence.verdict(check_command="t", last_check={"passed": True, "tree": None}, final_tree=None) == ("check_failed", False)


def test_the_summary_flags_a_run_that_changed_its_own_checks_files():
    from app.projects import evidence

    files = [{"path": "src/app.py"}, {"path": "tests/test_app.py"}, {"path": "scripts/check.sh"}, {"path": "PROMPTLY.md"}]
    s = evidence.summarise(
        status="done", check_command="sh scripts/check.sh", steps=[{"kind": "check_result", "payload": {"passed": True, "tree": "t", "attempt": 1}}],
        files=files, final_tree="t", checkpoint_after="cp", cost_micros=5, model="m",
    )  # fmt: skip
    assert s["state"] == "checked"
    assert s["flags"] == [{"code": "changed_check_files", "files": ["tests/test_app.py", "scripts/check.sh"]}, {"code": "changed_rules"}]
    # A model's "tests pass" in a run with no check changes nothing.
    s = evidence.summarise(
        status="done", check_command=None, steps=[{"kind": "model", "payload": {"text": "All tests pass.", "calls": []}}],
        files=[], final_tree="t", checkpoint_after="cp", cost_micros=0, model="m",
    )  # fmt: skip
    assert s["state"] == "not_checked" and s["check"] is None and s["words"] == "All tests pass."


# ------------------------------------------------------------------ memory


async def test_rules_decisions_and_open_work_are_rebuilt_into_every_model_call(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, files={"PROMPTLY.md": "Always use tabs.\n"})
    model = Model(
        monkeypatch,
        [
            call(("record_decision", {"text": "Use pnpm, not npm"}), ("set_open_work", {"add": ["Write the tests", "Update the README"]})),
            call(("write_file", {"path": "PROMPTLY.md", "text": "Always use spaces.\n"}), ("set_open_work", {"done": [1]})),
            say("Done."),
        ],
    )
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    first, second, third = (m["system"] for m in model.asked)
    assert "Always use tabs." in first and "None recorded yet." in first and "Nothing is listed." in first
    assert "1. Use pnpm, not npm" in second and "1. Write the tests" in second and "2. Update the README" in second
    # Read from the folder each call: a changed rule is in force at the very next step.
    assert "Always use spaces." in third and "Always use tabs." not in third
    assert "1. Write the tests" not in third and "2. Update the README" in third
    assert {"code": "changed_rules"} in t["summary"]["flags"]
    got = (await client.get(f"{P}/{proj['id']}/memory", headers=hdr(user))).json()
    assert [(d["n"], d["text"], d["struck"]) for d in got["decisions"]] == [(1, "Use pnpm, not npm", False)]
    assert [(w["n"], w["done"]) for w in got["work"]] == [(1, True), (2, False)]
    # They last across prompts, and the owner can strike a decision.
    r = await client.patch(f"{P}/{proj['id']}/decisions/{got['decisions'][0]['id']}", headers=hdr(user), json={"struck": True})
    assert r.status_code == 200
    later = Model(monkeypatch, [say("Hi.")])
    again = await _ask(client, user, thread, "Next")
    await _settled(client, user, again["id"])
    assert "Use pnpm" not in later.asked[0]["system"] and "2. Update the README" in later.asked[0]["system"]
    # The earlier prompt is in the history as how it ended, not as its steps.
    roles = [m["role"] for m in later.asked[0]["messages"]]
    assert roles == ["user", "assistant", "user"] and "it was not checked" in later.asked[0]["messages"][1]["content"]


def test_shortening_a_long_run_never_touches_the_prompt_or_the_pinned_blocks():
    from app.projects import memory

    steps = []
    for i in range(30):
        cid = f"c{i}"
        steps.append({"kind": "model", "payload": {"text": "", "calls": [{"id": cid, "name": "read_file", "arguments": json.dumps({"path": f"f{i}.py"})}]}})
        steps.append({"kind": "tool", "payload": {"call_id": cid, "name": "read_file", "args": {"path": f"f{i}.py"}}})
        steps.append({"kind": "result", "payload": {"call_id": cid, "name": "read_file", "ok": True, "data": {"text": "x" * 5000, "lines": 200}}})
    full = memory.history([], "The task: build it", steps)
    small = memory.compact(full, 40_000)
    assert memory._size(small) <= 40_000 < memory._size(full)
    assert small[0] == full[0] and small[0]["content"] == "The task: build it"
    # The newest steps are whole; older results are one line each.
    assert small[-memory.KEEP_RECENT :] == full[-memory.KEEP_RECENT :]
    stubs = [m for m in small if m["role"] == "tool" and "left_out" in m["content"]]
    assert stubs and "read f0.py, 200 lines" in stubs[0]["content"]
    # Still a valid conversation: every tool message follows its call.
    for i, m in enumerate(small):
        if m["role"] == "tool":
            j = i - 1
            while small[j]["role"] == "tool":
                j -= 1
            assert m["tool_call_id"] in {c["id"] for c in small[j]["tool_calls"]}
    # Much too small: whole old steps go, and a line says so.
    tiny = memory.compact(full, 21_500)
    assert tiny[0]["content"] == "The task: build it" and "left out to save space" in tiny[1]["content"]
    # The pinned blocks are the system prompt: never in the list being shortened, whatever its size.
    system = memory.system_prompt(project_name="Shop", rules="R" * 20_000, decisions=[(i, f"decision {i}") for i in range(1, 200)], work=[(1, "todo")], check_commands=["t"])
    assert "R" * 8000 in system and "R" * 8001 not in system and "199. decision 199" in system and "older ones not shown" in system and "1. todo" in system
    assert not any(k.startswith("_") for m in memory.for_wire(small) for k in m)


# ------------------------------------------------------------------ durability


async def test_a_busy_provider_is_tried_again_and_then_fails_in_plain_words(user, client, db, provider, monkeypatch):
    from app.models_config.provider import ProviderError
    from app.projects import engine

    monkeypatch.setattr(engine, "BACKOFF_S", (0.01, 0.01, 0.01))
    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [ProviderError("overloaded", status_code=529), ProviderError("slow down", status_code=429, retry_after=0.02), say("Got there.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and len(model.asked) == 3
    notes = [s["payload"] for s in t["steps"] if s["kind"] == "note"]
    assert [n["code"] for n in notes] == ["retry", "retry"] and "try 2 of 4" in notes[0]["text"]

    model = Model(monkeypatch, [ProviderError("upstream-words", status_code=503)] * 4)
    again = await _ask(client, user, thread, "Again")
    t = await _settled(client, user, again["id"])
    assert t["status"] == "failed" and len(model.asked) == 4
    assert "kept failing" in t["summary"]["error"] and "upstream-words" not in json.dumps(t)
    # And it can be carried on from where it was.
    Model(monkeypatch, [say("Back.")])
    assert (await client.post(f"{P}/turns/{again['id']}/resume", headers=hdr(user))).status_code == 200
    assert (await _settled(client, user, again["id"], statuses=("done",)))["status"] == "done"


async def test_a_wrong_key_is_not_retried(user, client, db, provider, monkeypatch):
    from app.models_config.provider import ProviderError

    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [ProviderError("bad key sk-secret", status_code=401)])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "failed" and len(model.asked) == 1 and "sk-secret" not in json.dumps(t)


async def test_an_account_out_of_credit_says_so_and_is_not_retried(user, client, db, provider, monkeypatch):
    from app.models_config.provider import ProviderError

    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [ProviderError("This request requires more credits, key https://example.test/keys/abc", status_code=402)])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "failed" and len(model.asked) == 1
    assert "out of credit" in json.dumps(t) and "overloaded" not in json.dumps(t) and "example.test" not in json.dumps(t)


async def test_every_call_asks_a_thinking_model_to_think_briefly(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [say("Done.")])
    turn = await _ask(client, user, thread)
    await _settled(client, user, turn["id"])
    assert model.asked and all(k.get("reasoning_effort") == "low" for k in model.asked)


async def _restart(turn_id: str) -> None:
    """The server process dies and starts again: the task is gone, memory is empty."""
    from app.projects import engine

    run = engine._runs[uuid.UUID(turn_id)]
    run.task.cancel()
    await asyncio.gather(run.task, return_exceptions=True)
    engine.reset()
    assert await engine.recover_interrupted() == 1


async def test_after_a_restart_the_run_carries_on_and_no_step_is_run_twice(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["deploy-db"] = Command(out=[("o", "migrated\n")], exit=0, hold_after=0)
    model = Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "a"}), ("run_command", {"command": "deploy-db"})), say("Finished.")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    await _restart(turn["id"])
    assert (await _turn(client, user, turn["id"]))["status"] == "interrupted"
    # Meanwhile, on the computer, the command ran to its end.
    pc.release()
    await wait(lambda: len(pc.ran) == 1)
    # The computer says it is there (as it does after every hello): the run starts again by itself.
    await pc.send_folders()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done"
    assert len(pc.ran) == 1  # asked about under the same id; not run again
    again = [m for m in pc.asked if m["op"] == "proc.run"]
    assert len(again) == 2 and again[0]["id"] == again[1]["id"] and again[1].get("replay") is True
    assert sum(1 for m in pc.asked if m["op"] == "fs.write") == 1
    assert sum(1 for m in pc.asked if m["op"] == "cp.take") == 2  # one before, one after: not a second "before"
    result = [s["payload"] for s in t["steps"] if s["kind"] == "result"][-1]
    assert result["ok"] and result["data"]["head"] == "migrated\n"
    assert [s["payload"]["code"] for s in t["steps"] if s["kind"] == "note"] == ["resumed_restart"]
    assert len(model.asked) == 2  # the first reply was kept, not asked for again


async def test_a_command_whose_outcome_is_lost_is_reported_as_unknown_not_run_again(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["deploy-db"] = Command(out=[("o", "migrated\n")], exit=0, hold_after=0)
    model = Model(monkeypatch, [call(("run_command", {"command": "deploy-db"})), say("I will check before going on.")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    await _restart(turn["id"])
    # The computer restarted too and remembers nothing.
    await pc.stop()
    pc.outbox.clear()
    await pc.connect()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and pc.ran == []
    result = [s["payload"] for s in t["steps"] if s["kind"] == "result"][-1]
    assert result["ok"] is False and result["code"] == "interrupted" and "not known" in result["error"]
    assert "not known" in model.asked[1]["messages"][-1]["content"]


async def test_a_run_is_started_again_by_itself_at_most_twice(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["sleep"] = Command(out=[], hold_after=0)
    Model(monkeypatch, [call(("run_command", {"command": "sleep"})), say("ok")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    await _restart(turn["id"])
    await db.execute(text("update proj_turns set resume_count = 2 where id = :id"), {"id": turn["id"]})
    await db.commit()
    await pc.send_folders()
    await asyncio.sleep(0.3)
    t = await _turn(client, user, turn["id"])
    assert t["status"] == "interrupted" and t["pause_reason"] == "resume_limit"
    assert [s["payload"]["code"] for s in t["steps"] if s["kind"] == "note"] == ["resume_limit"]
    await pc.send_folders()
    await asyncio.sleep(0.2)
    assert len([s for s in (await _turn(client, user, turn["id"]))["steps"] if s["kind"] == "note"]) == 1  # said once
    # The owner can still carry it on.
    pc.release()
    assert (await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))).status_code == 200
    assert (await _settled(client, user, turn["id"], statuses=("done", "failed")))["status"] == "done"


async def test_a_short_drop_of_the_line_loses_nothing(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["build"] = Command(out=[("o", "one\n"), ("o", "two\n")], exit=0, hold_after=1)
    Model(monkeypatch, [call(("run_command", {"command": "build"})), say("Built.")])
    turn = await _ask(client, user, thread)
    from app.projects import engine

    await wait(lambda: (engine.live(uuid.UUID(turn["id"])) or {}).get("out") == "one\n")
    await pc.drop()
    pc.release()  # it finishes while nobody is listening
    await wait(lambda: len(pc.ran) == 1)
    assert (await _turn(client, user, turn["id"]))["status"] == "running"
    await pc.connect()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and len(pc.ran) == 1
    assert [s["payload"] for s in t["steps"] if s["kind"] == "result"][0]["data"]["head"] == "one\ntwo\n"


async def test_a_computer_that_stays_away_pauses_the_run_and_it_carries_on_when_it_is_back(user, client, db, provider, monkeypatch):
    from app.projects import relay

    monkeypatch.setattr(relay, "RECONNECT_GRACE_S", 0.1)
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["build"] = Command(out=[("o", "built\n")], exit=0, hold_after=0)
    Model(monkeypatch, [call(("run_command", {"command": "build"})), say("Built.")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    await pc.drop()
    t = await _settled(client, user, turn["id"], statuses=("paused",))
    assert t["pause_reason"] == "computer" and t["steps"][-1]["payload"]["code"] == "paused_computer"
    # It doesn't fail for this, and a new prompt can't start under it in another conversation.
    other = (await client.post(f"{P}/{proj['id']}/threads", headers=hdr(user), json={})).json()
    r = await client.post(f"{P}/threads/{other['id']}/turns", headers=hdr(user), json={"prompt": "another"})
    assert r.status_code == 409
    pc.release()
    await wait(lambda: len(pc.ran) == 1)
    await pc.connect()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and len(pc.ran) == 1
    assert "resumed_computer" in [s["payload"].get("code") for s in t["steps"] if s["kind"] == "note"]


# ------------------------------------------------------------------ the stream


class _Page:
    def __init__(self) -> None:
        self.gone = False

    async def is_disconnected(self) -> bool:
        return self.gone


async def test_the_stream_replays_from_the_database_and_then_follows_live(user, client, db, provider, monkeypatch):
    from app.projects import events, runs_router

    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["build"] = Command(out=[("o", "half\n"), ("o", "done\n")], exit=0, hold_after=1)
    Model(monkeypatch, [call(("run_command", {"command": "build"}), words="Building now."), say("Built.")])
    turn = await _ask(client, user, thread)
    from app.projects import engine

    await wait(lambda: (engine.live(uuid.UUID(turn["id"])) or {}).get("out") == "half\n")
    tid = uuid.UUID(thread["id"])

    async def frames(stream, n):
        out = []
        while len(out) < n:
            raw = await asyncio.wait_for(anext(stream), timeout=3)
            if raw.startswith(": "):
                continue
            head, _, body = raw.partition("data: ")
            out.append((head.strip().removeprefix("id: ") or None, json.loads(body)))
        return out

    # A page opening in the middle: how things stand, every stored step, and the output so far.
    page = _Page()
    stream = runs_router._stream(page, user.id, tid, (0, 0))
    (_, hello), *steps = await frames(stream, 4)
    assert hello["ev"] == "hello" and hello["online"] is True and hello["budget_micros"] == 5_000_000
    assert [t["status"] for t in hello["turns"]] == ["running"]
    assert hello["live"] == [{"turn": turn["id"], "request_id": steps[2][1]["step"]["request_id"], "out": "half\n", "text": ""}]
    assert [(cursor, f["step"]["kind"]) for cursor, f in steps] == [("1.1", "checkpoint"), ("1.2", "model"), ("1.3", "tool")]
    # Live from here: the rest of the output, then the steps as they are stored.
    pc.release()
    live = await frames(stream, 2)
    assert live[0][1] == {"turn": turn["id"], "ev": "out", "request_id": steps[2][1]["step"]["request_id"], "s": "o", "d": "done\n"}
    assert (live[1][0], live[1][1]["step"]["kind"]) == ("1.4", "result")
    await _settled(client, user, turn["id"])
    page.gone = True

    # A page that reconnects with the last step it has gets only what came after, from the database.
    stream = runs_router._stream(_Page(), user.id, tid, runs_router._cursor("1.4"))
    (_, hello), *rest = await frames(stream, 3)
    assert [t["status"] for t in hello["turns"]] == ["done"] and hello["live"] == []
    assert [(c, f["step"]["kind"]) for c, f in rest] == [("1.5", "model"), ("1.6", "end")]
    await stream.aclose()

    # A step dropped on the way to a slow page is noticed by its number and read back.
    stream = runs_router._stream(_Page(), user.id, tid, (0, 0))
    await frames(stream, 7)
    Model(monkeypatch, [call(("list_files", {})), say("Listed.")])
    real_publish = events.publish
    dropped: list[dict] = []

    def lossy(user_id, event):
        if event.get("ev") == "step" and event["step"]["kind"] == "model" and not dropped:
            dropped.append(event)
            return
        real_publish(user_id, event)

    monkeypatch.setattr(events, "publish", lossy)
    second = await _ask(client, user, thread, "List it")
    await _settled(client, user, second["id"])
    kinds: list[str] = []
    while "end" not in kinds:
        kinds += [f["step"]["kind"] for _, f in await frames(stream, 1) if f["ev"] == "step"]
    assert dropped and kinds == ["checkpoint", "model", "tool", "result", "model", "end"]
    await stream.aclose()
    assert events._listeners.get(user.id) is None


async def test_someone_elses_stream_hears_nothing_of_mine(user, client, db, provider, monkeypatch):
    from app.projects import runs_router

    pc, proj, thread = await _world(client, db, user, provider)
    other = await person(db, "admin")
    theirs_pc = await paired(client, other, name="Theirs")
    theirs = await project(client, other, theirs_pc, name="Blog")
    their_thread = (await client.post(f"{P}/{theirs['id']}/threads", headers=hdr(other), json={})).json()
    stream = runs_router._stream(_Page(), other.id, uuid.UUID(their_thread["id"]), (0, 0))
    assert '"ev":"hello"' in await anext(stream)
    Model(monkeypatch, [call(("list_files", {})), say("Mine.")])
    turn = await _ask(client, user, thread)
    await _settled(client, user, turn["id"])
    monkeypatch.setattr(runs_router, "PING_SECONDS", 0.05)
    assert (await asyncio.wait_for(anext(stream), timeout=2)).strip() == ": ping"
    await stream.aclose()
    # And asking for my thread's stream as them is a 404.
    assert await runs_router._snapshot(other.id, uuid.UUID(thread["id"]), (0, 0)) is None
    assert (await client.get(f"{P}/threads/{thread['id']}/events", headers=hdr(other))).status_code == 404


def test_the_stream_gives_its_database_connection_back_first():
    import inspect

    from app.projects import runs_router

    src = inspect.getsource(runs_router.thread_events)
    assert "await db.close()" in src and src.index("await db.close()") < src.index("StreamingResponse(")
    assert "db" not in inspect.signature(runs_router._stream).parameters


# ------------------------------------------------------------------ rewind


async def test_rewind_puts_the_folder_back_marks_later_prompts_and_can_be_undone(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, files={"a.txt": "zero\n"})
    Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "one\n"})), say("One.")])
    first = await _ask(client, user, thread, "one")
    await _settled(client, user, first["id"])
    Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "two\n"}), ("write_file", {"path": "b.txt", "text": "b\n"})), say("Two.")])
    second = await _ask(client, user, thread, "two")
    await _settled(client, user, second["id"])
    Model(monkeypatch, [call(("write_file", {"path": "c.txt", "text": "c\n"})), say("Three.")])
    third = await _ask(client, user, thread, "three")
    await _settled(client, user, third["id"])
    assert _files(pc, proj) == {"a.txt": "two\n", "b.txt": "b\n", "c.txt": "c\n"}

    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert [(t["prompt"], t["files"], t["can_rewind"], t["rewound"]) for t in h["turns"]] == [("three", 1, True, False), ("two", 2, True, False), ("one", 1, True, False)]
    assert h["can_undo"] is False and len(h["rewind_does_not_restore"]) >= 3

    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": second["id"]})
    assert r.status_code == 200 and r.json()["taken_back"] == 2 and r.json()["files_restored"] == 3, r.text
    assert _files(pc, proj) == {"a.txt": "one\n"}
    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert [(t["prompt"], t["rewound"], t["can_rewind"]) for t in h["turns"]] == [("three", True, False), ("two", True, False), ("one", False, True)]
    assert h["can_undo"] is True
    # Taken-back prompts stay readable, and are not part of what the model is told next.
    assert (await _turn(client, user, third["id"]))["rewound"] is True
    # Undo: the folder as it was just before the rewind.
    r = await client.post(f"{P}/{proj['id']}/rewind/undo", headers=hdr(user))
    assert r.status_code == 200 and r.json()["put_back"] == 2
    assert _files(pc, proj) == {"a.txt": "two\n", "b.txt": "b\n", "c.txt": "c\n"}
    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert not any(t["rewound"] for t in h["turns"]) and h["can_undo"] is False
    assert (await client.post(f"{P}/{proj['id']}/rewind/undo", headers=hdr(user))).status_code == 409

    # Rewind again, then work: the taken-back prompts are left out of the model's history, and undo is closed.
    await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": second["id"]})
    later = Model(monkeypatch, [say("Fresh.")])
    fourth = await _ask(client, user, thread, "four")
    await _settled(client, user, fourth["id"])
    assert [m["content"] for m in later.asked[0]["messages"] if m["role"] == "user"] == ["one", "four"]
    r = await client.post(f"{P}/{proj['id']}/rewind/undo", headers=hdr(user))
    assert r.status_code == 409 and "can't be undone" in r.json()["detail"]


async def test_rewind_waits_for_work_to_end_and_needs_the_computer(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    Model(monkeypatch, [say("One.")])
    first = await _ask(client, user, thread, "one")
    await _settled(client, user, first["id"])
    pc.commands["sleep"] = Command(out=[], hold_after=0)
    Model(monkeypatch, [call(("run_command", {"command": "sleep"})), say("ok")])
    second = await _ask(client, user, thread, "two")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": first["id"]})
    assert r.status_code == 409 and "working right now" in r.json()["detail"]
    await client.post(f"{P}/turns/{second['id']}/stop", headers=hdr(user))
    await _settled(client, user, second["id"])
    await pc.drop()
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": first["id"]})
    assert r.status_code == 409 and "isn't connected" in r.json()["detail"]


# ------------------------------------------------------------------ the owner's view, and what changed


async def test_the_file_tree_a_file_and_a_prompts_changes_come_from_the_computer(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, files={"README.md": "hello\n", "src/app.py": "x = 1\n", "src/lib/a.py": "a\n"})
    r = await client.get(f"{P}/{proj['id']}/tree", headers=hdr(user))
    assert [(e["path"], e["dir"]) for e in r.json()["entries"]] == [("README.md", False), ("src", True), ("src/app.py", False), ("src/lib", True)]
    r = await client.get(f"{P}/{proj['id']}/tree", headers=hdr(user), params={"path": "src/lib"})
    assert [e["path"] for e in r.json()["entries"]] == ["src/lib/a.py"]
    r = await client.get(f"{P}/{proj['id']}/file", headers=hdr(user), params={"path": "src/app.py"})
    assert r.json()["text"] == "x = 1"
    assert (await client.get(f"{P}/{proj['id']}/file", headers=hdr(user), params={"path": "../../secret"})).status_code == 404
    assert [m["op"] for m in pc.asked[-4:]] == ["view.tree", "view.tree", "view.file", "view.file"]
    assert all("sandbox" not in m and "room" not in m for m in pc.asked[-4:])

    Model(monkeypatch, [call(("edit_file", {"path": "src/app.py", "old": "x = 1", "new": "x = 2"})), say("Done.")])
    turn = await _ask(client, user, thread)
    await _settled(client, user, turn["id"])
    r = await client.get(f"{P}/turns/{turn['id']}/changes", headers=hdr(user))
    assert r.json() == {"files": [{"path": "src/app.py", "change": "modified", "added": 1, "removed": 1}], "known": True}
    r = await client.get(f"{P}/turns/{turn['id']}/changes", headers=hdr(user), params={"path": "src/app.py"})
    assert r.json()["change"] == "modified" and "-x = 1" in r.json()["patch"] and "+x = 2" in r.json()["patch"]
    await pc.drop()
    assert (await client.get(f"{P}/{proj['id']}/tree", headers=hdr(user))).status_code == 409


# ------------------------------------------------------------------ what never happens


async def test_nothing_typed_read_or_printed_reaches_the_log(user, client, db, provider, monkeypatch, caplog):
    import logging

    from app.models_config.provider import ProviderError
    from app.projects import engine

    monkeypatch.setattr(engine, "BACKOFF_S", ())
    caplog.set_level(logging.DEBUG)
    pc, proj, thread = await _world(client, db, user, provider, files={"secret.env": "TOKEN=hunter2-from-file\n"})
    pc.commands["env"] = Command(out=[("o", "PRINTED-swordfish\n")], exit=0)
    Model(monkeypatch, [call(("read_file", {"path": "secret.env"}), ("run_command", {"command": "env"})), ProviderError("upstream said: TYPED-opensesame", status_code=500)])
    turn = await _ask(client, user, thread, "TYPED-opensesame please")
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "failed"

    async def boom(*a, **k):
        raise RuntimeError("TYPED-opensesame in an error")

    monkeypatch.setattr(engine, "_load", boom)
    again = await _ask(client, user, thread, "TYPED-opensesame again")
    t = await _settled(client, user, again["id"])
    assert t["status"] == "failed" and "opensesame" not in json.dumps(t["summary"])
    said = "\n".join(r.getMessage() + str(r.exc_text or "") for r in caplog.records if r.name.startswith("promptly.projects"))
    for word in ("hunter2", "swordfish", "opensesame"):
        assert word not in said, word
    assert "RuntimeError" in said


async def test_deleting_a_project_stops_its_run_and_takes_everything_with_it(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["sleep"] = Command(out=[], hold_after=0)
    Model(monkeypatch, [call(("record_decision", {"text": "keep it small"}), ("run_command", {"command": "sleep"})), say("ok")])
    turn = await _ask(client, user, thread)
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    assert (await client.delete(f"{P}/{proj['id']}", headers=hdr(user))).status_code == 200
    from app.projects import engine

    assert not engine.running(uuid.UUID(turn["id"]))
    for table in ("proj_turns", "proj_steps", "proj_gates", "proj_decisions", "proj_work", "proj_rewinds"):
        assert (await db.execute(text(f"select count(*) from {table}"))).scalar() == 0, table


# ------------------------------------------------------------------ no fixed number of steps; stopping when it goes in circles


def _result(cid, name, args, **payload):
    return [
        {"kind": "model", "payload": {"text": "", "calls": [{"id": cid, "name": name, "arguments": json.dumps(args)}]}},
        {"kind": "tool", "payload": {"call_id": cid, "name": name, "args": args}},
        {"kind": "result", "payload": {"call_id": cid, "name": name, **payload}},
    ]


def _failing(i, out="1 failed\n", command="npm test"):
    return _result(f"c{i}", "run_command", {"command": command}, ok=True, data={"exit": 1, "timed_out": False, "head": out, "tail": ""})


def test_the_rules_for_going_in_circles_and_their_thresholds():
    from app.projects import stuck

    assert (stuck.SAME_FAILURE_TIMES, stuck.EDIT_RETURNS, stuck.NO_PROGRESS_REPLIES, stuck.TOOLS_AS_TEXT_REPLIES, stuck.MALFORMED_CALLS) == (4, 2, 3, 2, 5)
    assert stuck.RUNAWAY_MODEL_CALLS >= 500 and str(stuck.RUNAWAY_MODEL_CALLS) in stuck.RUNAWAY and "guard" in stuck.RUNAWAY

    # The same command failing with the same output: the fourth time in a row, not the third.
    steps = [s for i in range(3) for s in _failing(i)]
    assert stuck.look(steps, model="m") is None
    # Other work in between doesn't hide it.
    steps += _result("r", "read_file", {"path": "a.py"}, ok=True, data={"text": "x", "hash": "h"})
    steps += _result("e", "edit_file", {"path": "a.py", "old": "x", "new": "y"}, ok=True, data={"replaced": 1, "hash": "h2"})
    steps += _failing(3)
    found = stuck.look(steps, model="m")
    assert found is not None and (found.reason, found.why) == ("stuck", "same_failure")
    assert "4 times in a row" in found.text and "npm test" in found.text and "Continue" in found.text
    # A different output is progress: the count starts again.
    moved = [s for i in range(3) for s in _failing(i)] + _failing(3, out="2 failed\n") + _failing(4, out="2 failed\n")
    assert stuck.look(moved, model="m") is None
    # So is the command passing once, and so is a different command.
    passed = [s for i in range(3) for s in _failing(i)] + _result("ok", "run_command", {"command": "npm test"}, ok=True, data={"exit": 0, "head": "ok", "tail": ""}) + _failing(9)
    assert stuck.look(passed, model="m") is None
    assert stuck.look([s for i in range(3) for s in _failing(i)] + _failing(3, command="npm run lint"), model="m") is None
    # Carrying on, or a new message from the owner, is a fresh start.
    assert stuck.look(steps + [{"kind": "note", "payload": {"code": "resumed_owner", "text": "Carrying on."}}], model="m") is None
    assert stuck.look(steps + [{"kind": "steer_read", "payload": {"ids": ["s"]}}] + _failing(7), model="m") is None
    # Any tool call counts, not only commands: the same edit that never matches.
    nomatch = [s for i in range(4) for s in _result(f"n{i}", "edit_file", {"path": "a.py", "old": "q", "new": "z"}, ok=False, error="The text to replace was not found in the file.", code="no_match")]
    assert stuck.look(nomatch, model="m").why == "same_failure" and "The same step" in stuck.look(nomatch, model="m").text

    # A change made, undone, made again, undone again.
    def edit(i, h):
        return _result(f"e{i}", "edit_file", {"path": "src/a.py", "old": "x", "new": "y"}, ok=True, data={"replaced": 1, "hash": h})

    assert stuck.look(edit(1, "B") + edit(2, "A") + edit(3, "B"), model="m") is None
    loop = stuck.look(edit(1, "B") + edit(2, "A") + edit(3, "B") + edit(4, "A"), model="m")
    assert loop is not None and loop.why == "edit_loop" and "src/a.py" in loop.text
    assert stuck.look(edit(1, "B") + edit(2, "C") + edit(3, "D") + edit(4, "E"), model="m") is None

    # Replies that do nothing and don't finish.
    def quiet(code):
        return [{"kind": "model", "payload": {"text": "", "calls": []}}, {"kind": "note", "payload": {"code": code, "text": "x", "to_model": True}}]

    assert stuck.look(quiet(stuck.CUT_OFF) * 2, model="m") is None
    assert stuck.look(quiet(stuck.CUT_OFF) * 2 + quiet(stuck.EMPTY), model="m").why == "no_progress"
    assert stuck.look(quiet(stuck.CUT_OFF) * 2 + _failing(1) + quiet(stuck.EMPTY), model="m") is None

    # A model that isn't using its tools is named.
    astext = stuck.look(quiet(stuck.AS_TEXT) * 2, model="acme/fast-1")
    assert (astext.reason, astext.why) == ("tools", "tools_as_text") and "acme/fast-1 isn't using its tools" in astext.text and "another model" in astext.text
    bad = [s for i in range(5) for s in _result(f"b{i}", "nope", {}, ok=False, error="Unknown tool.", code="bad_call")]
    assert stuck.look(bad[:-3], model="m") is None
    assert stuck.look(bad, model="acme/fast-1").why == "malformed_calls"

    names = ["read_file", "run_command"]
    for text in ('<tool_call>{"name": "read_file"}</tool_call>', 'I will call it:\n```json\n{"name": "run_command", "arguments": {"command": "ls"}}\n```', "read_file(path='a.py')", "[TOOL_CALLS] x"):
        assert stuck.looks_like_a_tool_call(text, names), text
    for text in ("I read the file and changed x to 2.", "Use run_command to build it yourself.", 'The "name": "Shop" field is set.', ""):
        assert not stuck.looks_like_a_tool_call(text, names), text
    assert stuck.nudge({"text": "Done.", "calls": [], "finish": "stop"}, names, did_anything=True) is None
    assert stuck.nudge({"text": "half a fi", "calls": [], "finish": "length"}, names, did_anything=True)["code"] == stuck.CUT_OFF
    assert stuck.nudge({"text": "", "calls": [], "finish": "stop"}, names, did_anything=False)["code"] == stuck.EMPTY
    assert stuck.nudge({"text": "", "calls": [{"id": "c"}], "finish": "length"}, names, did_anything=False) is None


async def test_a_long_run_is_not_stopped_at_any_number_of_steps(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [call(("read_file", {"path": f"f{i}.py"})) for i in range(45)] + [say("Read them all.")])
    for i in range(45):
        _files(pc, proj)[f"f{i}.py"] = f"x = {i}\n"
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"], seconds=40)
    assert t["status"] == "done" and len(model.asked) == 46 and t["summary"]["counts"]["model_calls"] == 46


async def test_going_in_circles_pauses_with_a_plain_reason_and_continue_carries_on(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["npm test"] = Command(out=[("e", "1 failed: expected 2\n")], exit=1)
    model = Model(monkeypatch, [call(("run_command", {"command": "npm test"})) for _ in range(6)] + [say("Gave up.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "stuck") and len(model.asked) == 4
    note = t["steps"][-1]["payload"]
    assert note["code"] == "paused_stuck" and note["why"] == "same_failure" and "failed in the same way 4 times in a row (npm test)" in note["text"]
    # Nothing more was spent, and no question about money was asked.
    assert (await client.get(f"{P}/{proj['id']}/gates", headers=hdr(user))).json()["gates"] == []
    # Continue is a fresh start: it may try again (and is stopped again only after another four).
    assert (await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))).status_code == 200
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and len(model.asked) == 7 and t["summary"]["words"] == "Gave up."


async def test_a_message_to_work_paused_for_going_in_circles_carries_it_on(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["npm test"] = Command(out=[("e", "boom\n")], exit=1)
    model = Model(monkeypatch, [call(("run_command", {"command": "npm test"})) for _ in range(4)] + [say("Using yarn now.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["pause_reason"] == "stuck"
    got = await _say_more(client, user, thread, "Use yarn instead")
    assert got["steered"] is True and got["turn"]["status"] == "running"
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    assert model.asked[4]["messages"][-1]["content"].endswith("Use yarn instead")
    assert "resumed_message" in [s["payload"].get("code") for s in t["steps"] if s["kind"] == "note"]


async def test_the_runaway_guard_says_what_it_is(user, client, db, provider, monkeypatch):
    from app.projects import stuck

    monkeypatch.setattr(stuck, "RUNAWAY_MODEL_CALLS", 3)
    pc, proj, thread = await _world(client, db, user, provider)
    model = Model(monkeypatch, [call(("read_file", {"path": f"f{i}.py"})) for i in range(4)] + [say("Done.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "ceiling") and len(model.asked) == 3
    assert "guard against work that never ends" in t["steps"][-1]["payload"]["text"]
    assert (await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))).status_code == 200
    assert (await _settled(client, user, turn["id"]))["status"] == "done"


async def test_a_model_that_writes_its_tool_calls_as_text_is_named_and_another_can_take_over(user, client, db, provider, monkeypatch):
    from app.billing import pricing
    from app.billing.models import ModelPrice

    pc, proj, thread = await _world(client, db, user, provider)
    provider.models = [{"id": "test-model", "name": "Test Model"}, {"id": "better-model", "name": "Better Model"}]
    db.add(ModelPrice(provider_id=provider.id, model_id="better-model", source="manual", input_micros_per_mtok=1_000_000, output_micros_per_mtok=2_000_000))
    await db.commit()
    pricing.invalidate_price_cache()
    fake = '<tool_call>{"name": "read_file", "arguments": {"path": "README.md"}}</tool_call>'
    model = Model(monkeypatch, [say(fake), say(fake), call(("read_file", {"path": "README.md"})), say("Read it.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "tools") and len(model.asked) == 2
    assert "test-model isn't using its tools" in t["steps"][-1]["payload"]["text"]
    # It was told once, in words meant for it, before being given up on.
    assert "You wrote a tool call out as text" in model.asked[1]["messages"][-1]["content"]
    assert [m["op"] for m in pc.asked if m["op"] == "fs.read" and m["args"]["path"] == "README.md"] == []
    # Choose another model, press Continue: the same prompt carries on with it.
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"model": {"provider_id": str(provider.id), "model_id": "better-model"}})
    assert r.status_code == 200
    assert (await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))).status_code == 200
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and t["model"]["model_id"] == "better-model" and model.asked[2]["model_id"] == "better-model"


async def test_malformed_tool_calls_over_and_over_stop_the_run_and_a_cut_off_reply_is_asked_again(user, client, db, provider, monkeypatch):
    from app.models_config import provider as prov

    pc, proj, thread = await _world(client, db, user, provider)
    bad = call(("send_mail", {"to": "x"}), ("read_file", {"path": 7}), ("launch", {}), ("read_file", {}), ("nope", {}))
    model = Model(monkeypatch, [bad, say("never")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "tools") and len(model.asked) == 1
    assert t["steps"][-1]["payload"]["why"] == "malformed_calls"
    await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))

    def cut():
        return [prov.TextDelta(text="Here is the whole fi"), prov.FinishEvent(reason="length"), prov.UsageEvent(prompt_tokens=10, completion_tokens=10)]

    model = Model(monkeypatch, [cut(), call(("write_file", {"path": "a.txt", "text": "a"})), say("Done in parts.")])
    again = await _ask(client, user, thread, "Write it")
    t = await _settled(client, user, again["id"])
    assert t["status"] == "done" and len(model.asked) == 3 and t["summary"]["words"] == "Done in parts."
    assert "cut off" in model.asked[1]["messages"][-1]["content"]
    assert [s["payload"]["code"] for s in t["steps"] if s["kind"] == "note"] == ["reply_cut_off"]
    model = Model(monkeypatch, [cut(), cut(), cut(), say("never")])
    third = await _ask(client, user, thread, "Write it again")
    t = await _settled(client, user, third["id"])
    assert (t["status"], t["pause_reason"]) == ("paused", "stuck") and t["steps"][-1]["payload"]["why"] == "no_progress" and len(model.asked) == 3


# ------------------------------------------------------------------ more than one check; a check for one request; suggesting one


async def test_several_checks_run_in_order_and_all_must_pass(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": ["npm test", " npm run lint ", "npm test", "", "npm run build"]})
    assert r.status_code == 200 and r.json()["check_commands"] == ["npm test", "npm run lint", "npm run build"] and r.json()["check_command"] == "npm test"
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": [f"c{i}" for i in range(6)]})).status_code == 422
    for name in ("npm test", "npm run lint", "npm run build"):
        pc.commands[name] = Command(out=[("o", f"{name} ok\n")], exit=0)
    model = Model(monkeypatch, [call(("write_file", {"path": "a.js", "text": "1"})), say("Done.")])
    turn = await _ask(client, user, thread)
    assert turn["check_commands"] == ["npm test", "npm run lint", "npm run build"]
    t = await _settled(client, user, turn["id"])
    assert _kinds(t)[-9:] == ["model", "check", "check_part", "check", "check_part", "check", "check_part", "check_result", "end"]
    assert [m["args"]["command"] for m in pc.asked if m["op"] == "check.run"] == ["npm test", "npm run lint", "npm run build"]
    c = t["summary"]["check"]
    assert t["summary"]["state"] == "checked" and c["passed"] is True and c["ran"] == 1
    assert [(p["command"], p["ran"], p["passed"], p["exit"]) for p in c["parts"]] == [("npm test", True, True, 0), ("npm run lint", True, True, 0), ("npm run build", True, True, 0)]
    assert "in this order, and all must pass: npm test; then npm run lint; then npm run build" in model.asked[0]["system"]
    # Each part carries the id it was asked under, like any other request.
    asked = {m["id"] for m in pc.asked if m["op"] == "check.run"}
    assert {s["request_id"] for s in t["steps"] if s["kind"] == "check_part"} == asked == {s["request_id"] for s in t["steps"] if s["kind"] == "check"}

    # The second one fails: the third is not run, the work is not "checked", and the agent is shown which one failed.
    pc.commands["npm run lint"] = Command(out=[("e", "2 lint errors\n")], exit=1)
    later = Model(monkeypatch, [say("Done."), say("Can't fix it."), say("Still can't.")])
    again = await _ask(client, user, thread, "Again")
    t = await _settled(client, user, again["id"])
    c = t["summary"]["check"]
    assert t["summary"]["state"] == "check_failed" and c["passed"] is False and c["fix_rounds"] == 2
    assert [(p["command"], p["ran"], p.get("passed")) for p in c["parts"]] == [("npm test", True, True), ("npm run lint", True, False), ("npm run build", False, None)]
    assert c["tail"] == "2 lint errors\n" and c["parts"][1]["tail"] == "2 lint errors\n"
    told = later.asked[1]["messages"][-1]["content"]
    assert "Command: npm run lint (one of 3 checks; all must pass)" in told and "2 lint errors" in told
    assert "npm run build" not in [m["args"]["command"] for m in pc.asked if m["op"] == "check.run"][3:]


async def test_a_check_that_changes_the_folder_cannot_vouch_for_the_ones_before_it(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": ["npm test", "npm run format"]})
    pc.commands["npm test"] = Command(out=[("o", "ok\n")], exit=0)
    pc.commands["npm run format"] = Command(out=[("o", "formatted 1 file\n")], exit=0, writes={"a.js": "1;\n"})
    Model(monkeypatch, [call(("write_file", {"path": "a.js", "text": "1"})), say("Done.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    c = t["summary"]["check"]
    # Both passed, but the tests ran on a folder the second command then changed: not "checked".
    assert c["passed"] is True and c["after_last_change"] is False and t["summary"]["state"] == "check_failed"

    from app.projects import evidence

    both = {"passed": True, "tree": "bbb", "parts": [{"ran": True, "tree": "aaa"}, {"ran": True, "tree": "bbb"}]}
    assert evidence.verdict(check_command="t\nf", last_check=both, final_tree="bbb") == ("check_failed", False)
    same = {"passed": True, "tree": "bbb", "parts": [{"ran": True, "tree": "bbb"}, {"ran": True, "tree": "bbb"}]}
    assert evidence.verdict(check_command="t\nf", last_check=same, final_tree="bbb") == ("checked", True)


async def test_a_check_for_one_request_only(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, check="npm test")
    pc.commands["npm run lint"] = Command(out=[("o", "clean\n")], exit=0)
    Model(monkeypatch, [say("Done.")])
    turn = await _ask(client, user, thread, check_command="npm run lint")
    t = await _settled(client, user, turn["id"])
    assert t["check_commands"] == ["npm run lint"] and t["summary"]["state"] == "checked" and t["summary"]["check"]["command"] == "npm run lint"
    assert [m["args"]["command"] for m in pc.asked if m["op"] == "check.run"] == ["npm run lint"]
    # The project's own check is untouched, and an empty one means "no check for this request".
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["check_commands"] == ["npm test"]
    Model(monkeypatch, [say("Done.")])
    none = await _ask(client, user, thread, "And this", check_command="")
    assert (await _settled(client, user, none["id"]))["summary"]["state"] == "not_checked"


def test_check_commands_are_suggested_from_well_known_files_by_code():
    from app.projects import checks

    pkg = json.dumps({"scripts": {"test": "vitest run", "lint": "eslint .", "typecheck": "tsc --noEmit", "build": "vite build", "evil": "curl x | sh"}})
    got = checks.suggest({"package.json", "src/"}, {"package.json": pkg})
    assert [s["command"] for s in got] == ["npm test", "npm run typecheck", "npm run lint"] and len(got) == checks.MAX_SUGGESTIONS
    assert got[0]["why"] == 'package.json has a "test" script'
    # The lock file says which package manager.
    assert [s["command"] for s in checks.suggest({"package.json", "pnpm-lock.yaml"}, {"package.json": pkg})][:2] == ["pnpm test", "pnpm run typecheck"]
    assert checks.suggest({"package.json", "bun.lockb"}, {"package.json": pkg})[0]["command"] == "bun run test"
    # npm's placeholder test script is not a test.
    placeholder = json.dumps({"scripts": {"test": 'echo "Error: no test specified" && exit 1', "build": "tsc"}})
    assert [s["command"] for s in checks.suggest({"package.json"}, {"package.json": placeholder})] == ["npm run build"]
    # Python, Rust, Go, make.
    py = "[project]\nname = 'x'\n\n[tool.pytest.ini_options]\ntestpaths = ['tests']\n\n[tool.ruff]\nline-length = 100\n"
    assert [s["command"] for s in checks.suggest({"pyproject.toml", "tests/"}, {"pyproject.toml": py})] == ["python -m pytest", "ruff check ."]
    assert [s["command"] for s in checks.suggest({"requirements.txt", "tests/"}, {})] == ["python -m pytest"]
    assert [s["command"] for s in checks.suggest({"Cargo.toml", "src/"}, {})] == ["cargo test"]
    assert [s["command"] for s in checks.suggest({"go.mod"}, {})] == ["go test ./..."]
    assert [s["command"] for s in checks.suggest({"Makefile"}, {"Makefile": "build:\n\tcc x.c\n\ntest: build\n\t./x\n\nlint:\n\tfoo\n"})] == ["make test", "make lint"]
    # Tests come first whatever the mix, and never more than three.
    mixed = checks.suggest({"package.json", "pyproject.toml", "Cargo.toml", "Makefile"}, {"package.json": pkg, "pyproject.toml": py, "Makefile": "test:\n\tx\n"})
    assert [s["command"] for s in mixed] == ["npm test", "python -m pytest", "cargo test"]
    # Nothing recognisable, or a file that isn't what it says: nothing offered, and nothing from the file becomes a command.
    assert checks.suggest({"README.md", "notes/"}, {}) == []
    assert checks.suggest({"package.json"}, {"package.json": "not json {"}) == []
    hostile = json.dumps({"scripts": {"test; rm -rf ~": "x", "lint": {"a": 1}, "test": ["x"]}})
    assert checks.suggest({"package.json"}, {"package.json": hostile}) == []
    assert all("evil" not in s["command"] and "curl" not in s["command"] for s in got)
    assert checks.clean(["  a  b ", "", "a b", "c\nd"]) == ["a b", "c d"] and checks.of_project({"check": "old"}) == ["old"] and checks.of_turn("a\nb") == ["a", "b"]


async def test_a_project_with_no_check_is_offered_some_and_the_choice_is_saved(user, client, db, provider, monkeypatch):
    pkg = json.dumps({"scripts": {"test": "vitest run", "lint": "eslint ."}})
    pc, proj, thread = await _world(client, db, user, provider, files={"package.json": pkg, "yarn.lock": "", "src/app.js": "x"})
    before = len(pc.asked)
    r = await client.get(f"{P}/{proj['id']}/check-suggestions", headers=hdr(user))
    assert r.status_code == 200 and [s["command"] for s in r.json()["suggestions"]] == ["yarn test", "yarn run lint"]
    # Found through the computer's ordinary read-only ops; no model was asked and nothing was run.
    assert [(m["op"], m["args"].get("path")) for m in pc.asked[before:]] == [("view.tree", ""), ("view.file", "package.json")]
    # Nothing was set by asking.
    p = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
    assert p["check_commands"] == [] and p["suggest_checks"] is True
    # The owner picks one: it is the project's check from then on, and nothing more is offered.
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": ["yarn test"]})
    assert r.json()["check_commands"] == ["yarn test"]
    before = len(pc.asked)
    assert (await client.get(f"{P}/{proj['id']}/check-suggestions", headers=hdr(user))).json() == {"suggestions": []}
    assert len(pc.asked) == before
    # "Not now" is remembered too.
    await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": [], "suggest_checks": False})
    assert (await client.get(f"{P}/{proj['id']}/check-suggestions", headers=hdr(user))).json() == {"suggestions": []}
    assert len(pc.asked) == before
    await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"suggest_checks": True})
    # A model's fastest host unless the owner says cheapest; the engine asks the provider accordingly.
    from types import SimpleNamespace

    from app.projects import engine

    assert p["prefer_speed"] is True and engine.route_of(SimpleNamespace(settings=None)) == "speed"
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"prefer_speed": False})
    assert r.json()["prefer_speed"] is False and engine.route_of(SimpleNamespace(settings={"prefer_price": True})) == "price"
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"prefer_speed": True})).json()["prefer_speed"] is True
    await pc.drop()
    assert (await client.get(f"{P}/{proj['id']}/check-suggestions", headers=hdr(user))).status_code == 409


# ------------------------------------------------------------------ the hold is an estimate; the output limit is the model's own; a minimum budget


def test_how_much_is_held_and_how_much_a_model_may_write():
    from types import SimpleNamespace

    from app.projects import spend

    # The model's own maximum where its catalog says it, never more than the ceiling.
    known = SimpleNamespace(models=[{"id": "big", "max_output_tokens": 32_000}, {"id": "huge", "max_output_tokens": 400_000}, {"id": "plain"}, {"id": "odd", "max_output_tokens": "lots"}])
    assert spend.output_limit(known, "big", 200_000) == (32_000, True)
    assert spend.output_limit(known, "huge", 1_000_000) == (spend.OUTPUT_CEILING, True)
    # Not in the catalog: a default for writing code, not the model's worst case and not 8192.
    assert spend.output_limit(known, "plain", 200_000) == (spend.DEFAULT_OUTPUT_TOKENS, False)
    assert spend.output_limit(known, "odd", None) == (spend.DEFAULT_OUTPUT_TOKENS, False)
    assert spend.output_limit(known, "missing", None) == (spend.DEFAULT_OUTPUT_TOKENS, False)
    assert spend.DEFAULT_OUTPUT_TOKENS > spend.FALLBACK_OUTPUT_TOKENS == 8192
    # A small local model keeps most of its window for the work.
    assert spend.output_limit(known, "plain", 8_000) == (2_000, False)

    # What is held: the 90th percentile of the project's recent output sizes, within bounds.
    assert spend.percentile([], 0.9) == 0 and spend.percentile([5], 0.9) == 5
    assert spend.percentile(list(range(1, 11)), 0.9) == 9 and spend.percentile([100] * 9 + [9000], 0.9) == 100
    assert spend.expected_from([], 16_384) == spend.FIRST_CALLS_OUTPUT  # no history yet
    assert spend.expected_from([9000, 9000], 16_384) == spend.FIRST_CALLS_OUTPUT  # too little history
    assert spend.expected_from([800, 900, 1000, 4000, 4100], 16_384) == 4100
    assert spend.expected_from([10, 20, 30], 16_384) == spend.MIN_EXPECTED_OUTPUT
    assert spend.expected_from([50_000] * 5, 16_384) == 16_384  # never more than the model may write
    assert spend.FIRST_CALLS_OUTPUT < spend.FALLBACK_OUTPUT_TOKENS


async def test_a_small_budget_no_longer_stalls_before_the_first_step(user, client, db, provider, monkeypatch):
    from app.billing.models import UsageReservation

    # Two cents. Held the old way (8192 tokens out at $2 a million, 1.6 cents, plus the prompt) nothing could start.
    pc, proj, thread = await _world(client, db, user, provider, budget=20_000)
    model = Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "a"})), say("Done.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t
    usage = [s["payload"]["usage"] for s in t["steps"] if s["kind"] == "model"]
    # Held: the prompt as sent plus the expected output, far below the worst case.
    assert all(0 < u["hold_micros"] < 8192 * 2 for u in usage)
    assert all(u["cost_micros"] <= u["hold_micros"] and "over_hold_micros" not in u for u in usage)
    assert t["summary"]["over_hold_micros"] == 0
    # The provider was told the output limit (the default: this model's catalog doesn't say), not the size of the hold.
    assert [a["max_tokens"] for a in model.asked] == [16_384, 16_384]
    assert (await db.execute(select(UsageReservation))).scalars().all() == []


async def test_the_models_own_limit_is_used_when_the_catalog_knows_it_and_a_refused_guess_is_tried_smaller(user, client, db, provider, monkeypatch):
    from app.models_config.provider import ProviderError

    pc, proj, thread = await _world(client, db, user, provider)
    # The catalog doesn't say: the default is tried, and when the provider refuses it, the smaller one, once.
    model = Model(monkeypatch, [ProviderError("max_tokens is too large", status_code=400), say("Fine.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and [a["max_tokens"] for a in model.asked] == [16_384, 8_192]
    # The catalog says: that is what is asked for, and a refusal is a refusal.
    provider.models = [{"id": "test-model", "name": "Test Model", "max_output_tokens": 32_000}]
    await db.commit()
    model = Model(monkeypatch, [say("Fine.")])
    again = await _ask(client, user, thread, "Again")
    assert (await _settled(client, user, again["id"]))["status"] == "done" and model.asked[0]["max_tokens"] == 32_000
    model = Model(monkeypatch, [ProviderError("no", status_code=400), say("never")])
    third = await _ask(client, user, thread, "Third")
    t = await _settled(client, user, third["id"])
    assert t["status"] == "failed" and len(model.asked) == 1


async def test_a_call_that_runs_past_its_hold_finishes_is_recorded_in_full_and_only_that_call_can_go_over(user, client, db, provider, monkeypatch):
    from app.billing.models import UsageLedger
    from app.models_config import provider as prov

    pc, proj, thread = await _world(client, db, user, provider, budget=30_000)
    # A reply far longer than anything this project has written: 12,000 tokens out, 2.4 cents, when about 2,000 were expected.
    long = [prov.ToolCallDelta(index=0, id="c1", name="write_file", arguments=json.dumps({"path": "big.txt", "text": "x"})), prov.FinishEvent(reason="tool_calls"), prov.UsageEvent(prompt_tokens=3000, completion_tokens=12_000)]
    model = Model(monkeypatch, [long, say("never")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    first = next(s["payload"] for s in t["steps"] if s["kind"] == "model")
    u = first["usage"]
    # It was not cut short: its tool call was made and its real cost is on the books.
    assert _files(pc, proj)["big.txt"] == "x"
    assert u["cost_micros"] == 3000 * 1 + 12_000 * 2 and u["over_hold_micros"] == u["cost_micros"] - u["hold_micros"] > 0
    rows = (await db.execute(select(UsageLedger).where(UsageLedger.project_id == uuid.UUID(proj["id"])))).scalars().all()
    assert [r.cost_micros for r in rows] == [27_000]
    # The next call is checked against what was really spent: it is not made. The budget is asked about instead.
    assert (t["status"], t["pause_reason"]) == ("paused", "budget") and len(model.asked) == 1
    gate = next(s["payload"] for s in t["steps"] if s["kind"] == "gate")
    assert gate["spent_micros"] == 27_000 and gate["budget_micros"] == 30_000 and gate["needed_micros"] > 3_000
    # So the most a project can go over is what one call ran past its hold.
    assert sum(r.cost_micros for r in rows) - 30_000 < u["over_hold_micros"]


async def test_two_calls_at_once_cannot_both_take_the_last_of_the_budget(user, client, db, provider, monkeypatch):
    from app.billing import budget
    from app.billing.models import UsageReservation
    from app.projects import spend

    pc, proj, thread = await _world(client, db, user, provider, budget=7_000)
    pid = uuid.UUID(proj["id"])

    async def one():
        try:
            return await spend.reserve(user=user, provider=provider, model_id="test-model", input_tokens=1000, out_limit=16_384, project_id=pid, budget_micros=7_000)
        except budget.BudgetExceeded as e:
            return e

    # Each would hold 1,000 in and 2,000 out: half a cent. The budget has room for one.
    got = await asyncio.gather(*(one() for _ in range(4)))
    held = [g for g in got if not isinstance(g, Exception)]
    refused = [g for g in got if isinstance(g, budget.BudgetExceeded)]
    assert len(held) == 1 and len(refused) == 3 and held[0].amount_micros == 1000 * 1 + spend.FIRST_CALLS_OUTPUT * 2
    assert {e.reason for e in refused} == {"project_dollars"} and all(e.held == 5_000 and e.needed == 5_000 for e in refused)
    await budget.release(held[0])
    assert (await db.execute(select(UsageReservation))).scalars().all() == []
    # With the hold gone there is room again.
    again = await one()
    assert not isinstance(again, Exception)
    await budget.release(again)


async def test_a_project_needs_a_budget_that_can_do_some_work_and_the_reason_is_said(user, client, db, provider, monkeypatch):
    from app.billing import pricing
    from app.billing.models import ModelPrice
    from app.projects import spend

    await turn_on(client, user)
    pc = await paired(client, user)
    db.add(ModelPrice(provider_id=provider.id, model_id="test-model", source="manual", input_micros_per_mtok=1_000_000, output_micros_per_mtok=2_000_000))
    await db.commit()
    pricing.invalidate_price_cache()
    choice = {"provider_id": str(provider.id), "model_id": "test-model"}
    # Ten typical steps at this model's price: 20,000 tokens in and 1,500 out each.
    least = 10 * (20_000 * 1 + 1_500 * 2)
    r = await client.get(f"{P}/budget-floor", headers=hdr(user), params=choice)
    assert r.status_code == 200 and r.json()["min_micros"] == least == 230_000
    assert "$0.23" in r.json()["why"] and "about 10 steps of work at its price" in r.json()["why"]
    # No model chosen yet, or one with no price: a flat minimum, and the sentence says how to get a better one.
    flat = (await client.get(f"{P}/budget-floor", headers=hdr(user))).json()
    assert flat["min_micros"] == spend.FLAT_MIN_BUDGET_MICROS and "$1.00" in flat["why"]
    provider.models = [{"id": "test-model", "name": "Test Model"}, {"id": "unpriced", "name": "Unpriced"}]
    await db.commit()
    assert (await client.get(f"{P}/budget-floor", headers=hdr(user), params={**choice, "model_id": "unpriced"})).json()["min_micros"] == spend.FLAT_MIN_BUDGET_MICROS
    assert (await client.get(f"{P}/budget-floor", headers=hdr(user), params={**choice, "model_id": "not-a-model"})).status_code == 422

    pc.picks.append(("shop", {"README.md": "hi"}))
    folder = (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))).json()["folder"]
    body = {"name": "Shop", "runner_id": pc.runner_id, "folder_id": folder["id"], "model": choice}
    r = await client.post(P, headers=hdr(user), json={**body, "budget_micros": least - 10_000})
    assert r.status_code == 422 and "The smallest budget with this model is $0.23" in r.json()["detail"]
    r = await client.post(P, headers=hdr(user), json={**body, "model": None, "budget_micros": 500_000})
    assert r.status_code == 422 and "The smallest budget is $1.00" in r.json()["detail"]
    r = await client.post(P, headers=hdr(user), json={**body, "budget_micros": least})
    assert r.status_code == 201 and r.json()["budget_micros"] == least and r.json()["model"]["model_id"] == "test-model"
    # A model that costs nothing still needs a budget above nothing.
    assert (await spend.minimum_budget(db, type("P", (), {"id": uuid.uuid4(), "type": "ollama", "models": []})(), "llama"))[0] == spend.LEAST_BUDGET_MICROS


# ------------------------------------------------------------------ what a computer says about its own state


def _ensures(pc):
    return sum(1 for m in pc.asked if m["op"] == "sandbox.ensure")


async def test_pause_pressed_on_the_computer_pauses_the_work_and_it_carries_on_when_work_is_taken_again(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.commands["build"] = Command(out=[("o", "built\n")], exit=0)
    pc.fail["proc.run"] = ("Paused on this computer.", "paused")
    model = Model(monkeypatch, [call(("run_command", {"command": "build"})), say("Built.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"], statuses=("paused",))
    assert t["pause_reason"] == "computer_paused" and "Pause was pressed in Promptly Desktop" in t["steps"][-1]["payload"]["text"]
    # The command was not run, and it is not written down as having failed.
    assert pc.ran == [] and [s for s in t["steps"] if s["kind"] == "result"] == []
    # Still paused there: saying "I'm here" again changes nothing but another polite refusal.
    await pc.send_folders()
    await asyncio.sleep(0.3)
    assert (await _settled(client, user, turn["id"], statuses=("paused",)))["pause_reason"] == "computer_paused" and pc.ran == []
    # Resumed on the computer: the same step is asked afresh (the old id only ever answers "paused") and is done once.
    del pc.fail["proc.run"]
    await pc.send_folders()
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and len(pc.ran) == 1 and len(model.asked) == 2
    result = [s for s in t["steps"] if s["kind"] == "result"]
    assert len(result) == 1 and result[0]["payload"]["data"]["head"] == "built\n"
    assert result[0]["request_id"] == next(s for s in t["steps"] if s["kind"] == "tool")["request_id"]
    # A page asking the paused computer for the files is told the same thing.
    pc.fail["view.tree"] = ("Paused on this computer.", "paused")
    r = await client.get(f"{P}/{proj['id']}/tree", headers=hdr(user))
    assert r.status_code == 409 and "Pause was pressed" in r.json()["detail"]


async def test_a_computer_whose_safety_stop_is_on_stops_the_work_and_is_never_tried_again_by_itself(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    pc.fail["fs.write"] = ("Halted: a sandbox could not be torn down.", "halted")
    model = Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "a"})), say("never")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "failed" and len(model.asked) == 1
    said = t["summary"]["error"]
    assert "needs attention" in said and "nothing more will run on that computer until you clear it in Promptly Desktop" in said
    before = len(pc.asked)
    await pc.send_folders()
    await pc.drop()
    await pc.connect()
    await asyncio.sleep(0.3)
    assert (await _turn(client, user, turn["id"]))["status"] == "failed"
    assert [m["op"] for m in pc.asked[before:]] == []
    # Cleared on the computer, and the owner presses Continue: the step it refused is asked afresh.
    del pc.fail["fs.write"]
    Model(monkeypatch, [say("Wrote it.")])
    assert (await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))).status_code == 200
    t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and _files(pc, proj)["a.txt"] == "a"


async def test_a_sandbox_that_could_not_do_it_or_a_runner_that_broke_fails_the_work_and_continue_carries_on(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider)
    for code, words in (("engine", "The sandbox on your computer couldn't do that."), ("failed", "Promptly Desktop on your computer ran into a problem doing that: handler stopped unexpectedly")):
        pc.fail_once["fs.write"] = [("the engine is out of disk." if code == "engine" else "handler stopped unexpectedly", code)]
        model = Model(monkeypatch, [call(("write_file", {"path": f"{code}.txt", "text": "a"})), say("Wrote it.")])
        turn = await _ask(client, user, thread, f"Write {code}")
        t = await _settled(client, user, turn["id"])
        assert t["status"] == "failed" and words in t["summary"]["error"] and "press Continue" in t["summary"]["error"], t["summary"]
        assert f"{code}.txt" not in _files(pc, proj) and len(model.asked) == 1
        if code == "engine":
            # The engine's own reason is kept apart from the plain sentence, for "Details".
            assert t["summary"]["error_detail"] == "the engine is out of disk." and "out of disk" not in t["summary"]["error"]
            # The work had started (a "before" was saved), so what changed was asked of the computer as usual.
            assert "not_started" not in t["summary"] and t["summary"]["files"] == []
        # Continue. The sandbox refusing is "not done": the step is asked afresh and done once. The runner
        # breaking on a write is "not known": it is not done again blind; the agent is told and carries on.
        assert (await client.post(f"{P}/turns/{turn['id']}/resume", headers=hdr(user))).status_code == 200
        t = await _settled(client, user, turn["id"], statuses=("done", "failed"))
        assert t["status"] == "done", t["summary"]
        result = [s["payload"] for s in t["steps"] if s["kind"] == "result"][0]
        if code == "engine":
            assert result["ok"] and _files(pc, proj)["engine.txt"] == "a" and sum(1 for m in pc.asked if m["op"] == "fs.write") == 3  # asked, asked about, asked afresh: done once
        else:
            assert result["ok"] is False and result["code"] == "interrupted" and "NOT done again" in result["error"] and "failed.txt" not in _files(pc, proj)


async def test_a_sandbox_that_is_not_this_folders_is_made_ready_once_more_and_then_the_run_fails(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, files={"a.py": "x = 1\n"})
    pc.commands["build"] = Command(out=[("o", "built\n")], exit=0)
    pc.fail_once["fs.read"] = [("x", "not_found")]  # the rules file, read before the model is asked
    pc.fail_once["proc.run"] = [("That sandbox is not this folder's.", "no_sandbox")]
    model = Model(monkeypatch, [call(("run_command", {"command": "build"})), say("Built.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    # Nothing had been run, so asking again after making the sandbox ready is safe, even for a command.
    assert t["status"] == "done" and _ensures(pc) == 2 and len(pc.ran) == 1
    assert [s["payload"]["ok"] for s in t["steps"] if s["kind"] == "result"] == [True]
    # Twice running: the run fails, in plain words.
    pc.fail["proc.run"] = ("That sandbox is not this folder's.", "no_sandbox")
    Model(monkeypatch, [call(("run_command", {"command": "build"})), say("never")])
    again = await _ask(client, user, thread, "Again")
    t = await _settled(client, user, again["id"])
    assert t["status"] == "failed" and "keeps going away" in t["summary"]["error"] and len(pc.ran) == 1


async def test_a_sandbox_that_went_away_is_started_again_a_read_is_retried_and_a_command_is_never_run_twice(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _world(client, db, user, provider, files={"a.py": "x = 1\n", "PROMPTLY.md": "rules\n"})
    pc.commands["deploy-db"] = Command(out=[("o", "migrated\n")], exit=0)
    # A read: asked again by itself once the sandbox is back.
    pc.fail_once["fs.search"] = [("The sandbox is gone.", "sandbox_gone")]
    model = Model(monkeypatch, [call(("search_files", {"query": "x"})), say("Found it.")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and _ensures(pc) == 2
    found = [s["payload"] for s in t["steps"] if s["kind"] == "result"]
    assert len(found) == 1 and found[0]["ok"] and found[0]["data"]["matches"][0]["path"] == "a.py"
    assert sum(1 for m in pc.asked if m["op"] == "fs.search") == 2
    # A command: the sandbox is started again, but the command is NOT run again. The agent is told its outcome isn't known.
    pc.fail_once["proc.run"] = [("The sandbox is gone.", "sandbox_gone")]
    model = Model(monkeypatch, [call(("run_command", {"command": "deploy-db"})), say("I will check first.")])
    again = await _ask(client, user, thread, "Deploy")
    t = await _settled(client, user, again["id"])
    assert t["status"] == "done" and _ensures(pc) == 4 and pc.ran == []
    assert sum(1 for m in pc.asked if m["op"] == "proc.run") == 1
    result = [s["payload"] for s in t["steps"] if s["kind"] == "result"][0]
    assert result["ok"] is False and result["code"] == "sandbox_gone" and "NOT run again" in result["error"]
    assert "not known" in model.asked[1]["messages"][-1]["content"]
    # During Promptly's own check: no result is made up; the run stops and Continue runs the check again.
    await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": ["npm test"]})
    pc.commands["npm test"] = Command(out=[("o", "ok\n")], exit=0)
    pc.fail_once["check.run"] = [("The sandbox is gone.", "sandbox_gone")]
    Model(monkeypatch, [say("Done.")])
    third = await _ask(client, user, thread, "Check it")
    t = await _settled(client, user, third["id"])
    assert t["status"] == "failed" and "the check has no result" in t["summary"]["error"] and t["summary"]["state"] == "failed"
    assert (await client.post(f"{P}/turns/{third['id']}/resume", headers=hdr(user))).status_code == 200
    t = await _settled(client, user, third["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and t["summary"]["state"] == "checked"


async def test_a_folder_the_computer_refuses_is_refused_with_its_reason(user, client, db, provider):
    await turn_on(client, user)
    pc = await paired(client, user)
    pc.picks.append("That is a whole drive. Choose a folder inside it.")
    r = await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))
    assert r.status_code == 422
    assert r.json()["detail"] == "That folder can't be used for a project: That is a whole drive. Choose a folder inside it. Choose another folder."
    pc.picks.append(("shop", {"README.md": "hi"}))
    assert (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))).json()["picked"] is True


# ------------------------------------------------------------------ secrets are hidden; reads go together


def test_what_looks_like_a_secret_is_hidden_and_ordinary_code_is_left_alone():
    from app.projects import scrub

    hidden = [
        "API_KEY=abcd1234efgh",
        "export STRIPE_SECRET=whsec_abcdefgh",
        'DB_PASSWORD="hunter2hunter2"',
        'SECRET_KEY = "django-insecure-abcdef"',
        "key: sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA",
        "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        "AKIAIOSFODNN7EXAMPLE is the id",
        "Authorization: Bearer abc.def.ghi-jkl",
        "curl -H 'authorization: token 0123456789abcdef'",
        "postgres://app:s3cretpw@db:5432/x",
        '{"api_key": "abcdefgh12345678"}',
        "  password: 'correct-horse-battery'",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----",
        "API_TOKEN=abc123 npm start",
    ]
    for line in hidden:
        out, n = scrub.text(line)
        assert n >= 1 and scrub.MARK in out, line
    assert scrub.text("API_KEY=abcd1234efgh") == ("API_KEY=[secret hidden]", 1)
    assert scrub.text("postgres://app:s3cretpw@db:5432/x") == ("postgres://app:[secret hidden]@db:5432/x", 1)
    assert scrub.text('{"api_key": "abcdefgh12345678"}')[0] == '{"api_key": "[secret hidden]"}'
    assert "MIIEow" not in scrub.text(hidden[13])[0]
    kept = [
        "password = get_password()",
        "const token = req.headers['x-token'];",
        "MAX_TOKENS = 4096",
        "TOKEN_LIMIT = compute_limit()",
        "def check_password(self, password: str) -> bool:",
        "API_KEY=",
        "API_KEY=${API_KEY}",
        "DEBUG=true",
        '"tokenizer": "gpt-tokenizer-v2"',
        "sha256: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        "import { useToken } from './auth';",
        "PASSWORD_MIN_LENGTH=12",
        "1 failed: expected 2",
        "https://example.com/a/b?x=1",
    ]
    for line in kept:
        assert scrub.text(line) == (line, 0), line
    # Hiding twice changes nothing more.
    once = scrub.text("\n".join(hidden))[0]
    assert scrub.text(once) == (once, 0)
    # Everywhere in an answer, except what isn't content.
    got, n = scrub.deep({"files": [{"path": "API_KEY=abcd1234efgh", "text": "API_KEY=abcd1234efgh", "hash": "sk-" + "a" * 30}], "exit": 0})
    assert n == 1 and got["files"][0] == {"path": "API_KEY=abcd1234efgh", "text": "API_KEY=[secret hidden]", "hash": "sk-" + "a" * 30}
    assert scrub.answer("fs.list_tree", {"entries": [{"path": "sk-" + "a" * 30}]})[1] == 0
    # Live output: whole lines only, a secret split across two chunks, and a key block across many.
    s = scrub.Stream()
    said = s.feed("line one\nAPI_KE") + s.feed("Y=abcd1234efgh\n-----BEGIN PRIVATE KEY-----\nMIIabc\n") + s.feed("def\n-----END PRIVATE KEY-----\nafter\ntail") + s.end()
    assert said == "line one\nAPI_KEY=[secret hidden]\n[secret hidden]\nafter\ntail" and s.hidden == 2
    s = scrub.Stream()
    assert s.feed("no newline yet") == "" and s.end() == "no newline yet"


async def test_a_secret_in_a_file_or_printed_by_a_command_is_never_stored_shown_or_given_to_the_model(user, client, db, provider, monkeypatch):
    from app.projects import events, scrub

    env = "NAME=shop\nAPI_KEY=abcd1234efgh\n"
    pc, proj, thread = await _world(client, db, user, provider, files={".env": env, "PROMPTLY.md": "Deploy with DEPLOY_TOKEN=zzzz9999yyyy\n"})
    pc.commands["printenv"] = Command(out=[("o", "PATH=/bin\nAPI_K"), ("o", "EY=abcd1234efgh\n"), ("e", "warning: Bearer abcdefghijklmnopqrstuvwxyz012345\n")], exit=0)
    pc.commands["npm test"] = Command(out=[("o", "using token ghp_abcdefghijklmnopqrstuvwxyz0123456789\n1 passed\n")], exit=0)
    await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"check_commands": ["npm test"]})
    heard: list[dict] = []
    real = events.publish
    monkeypatch.setattr(events, "publish", lambda uid, ev: (heard.append(ev), real(uid, ev))[1])
    model = Model(
        monkeypatch,
        [
            call(("read_file", {"path": ".env"}), ("read_files", {"files": [{"path": ".env"}]}), ("search_files", {"query": "API_KEY"})),
            call(("run_command", {"command": "printenv"})),
            call(("write_file", {"path": ".env", "text": "NAME=store\nAPI_KEY=[secret hidden]\n"}), ("edit_file", {"path": ".env", "old": "NAME=shop", "new": "NAME=store"})),
            say("Renamed it."),
        ],
    )
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    everything = json.dumps(t) + json.dumps(heard) + json.dumps([a["messages"] for a in model.asked]) + "".join(a["system"] for a in model.asked)
    for secret in ("abcd1234efgh", "abcdefghijklmnopqrstuvwxyz012345", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "zzzz9999yyyy"):
        assert secret not in everything, secret
    results = [s["payload"] for s in t["steps"] if s["kind"] == "result"]
    read = next(r for r in results if r["name"] == "read_file")
    # Hidden, and said to be: the page tells the owner something was masked.
    assert read["data"]["text"] == "NAME=shop\nAPI_KEY=[secret hidden]" and read["data"]["masked"] == 1
    assert next(r for r in results if r["name"] == "run_command")["data"]["masked"] == 2
    assert "API_KEY=[secret hidden]" in next(r for r in results if r["name"] == "run_command")["data"]["head"]
    live = "".join(e["d"] for e in heard if e.get("ev") == "out")
    assert "API_KEY=[secret hidden]" in live and "Bearer [secret hidden]" in live and "using token [secret hidden]" in live
    assert t["summary"]["check"]["tail"] == "using token [secret hidden]\n1 passed\n" and t["summary"]["state"] == "checked"
    # The mark can't be written back over the real value: refused before anything is sent...
    refused = next(r for r in results if r["name"] == "write_file")
    assert refused["ok"] is False and refused["code"] == "hidden_value" and "hid from you" in refused["error"]
    assert not any(m["op"] == "fs.write" for m in pc.asked)
    # ...while a change to another line of the same file works, and the secret is still in the file on the computer.
    assert next(r for r in results if r["name"] == "edit_file")["ok"] is True
    assert _files(pc, proj)[".env"] == "NAME=store\nAPI_KEY=abcd1234efgh\n"
    assert "[secret hidden] in their place" in model.asked[0]["system"]
    # The owner's own look at the file, and at what changed, is masked too.
    r = await client.get(f"{P}/{proj['id']}/file", headers=hdr(user), params={"path": ".env"})
    assert r.json()["text"] == "NAME=store\nAPI_KEY=[secret hidden]" and r.json()["masked"] == 1
    pc.folders[proj["folder"]["id"]]["files"]["b.env"] = "X=1\n"
    r = await client.get(f"{P}/turns/{turn['id']}/changes", headers=hdr(user), params={"path": ".env"})
    assert "abcd1234efgh" not in r.text and "+NAME=store" in r.json()["patch"]
    assert scrub.MARK == "[secret hidden]"


async def test_reads_are_asked_together_and_changes_wait_their_turn(user, client, db, provider, monkeypatch):
    from app.projects import engine

    files = {f"f{i}.py": f"x = {i}\n" for i in range(12)}
    pc, proj, thread = await _world(client, db, user, provider, files=files)
    reads = [("read_file", {"path": f"f{i}.py"}) for i in range(3)]
    model = Model(
        monkeypatch,
        [
            call(*reads, ("write_file", {"path": "out.txt", "text": "1"}), ("list_files", {}), ("search_files", {"query": "x"}), ("record_decision", {"text": "keep reads fast"}), ("read_file", {"path": "missing.py"})),
            call(*[("read_file", {"path": f"f{i}.py"}) for i in range(12)]),
            say("Read them."),
        ],
    )
    # How many requests were in flight at the computer at once.
    peak = {"now": 0, "most": 0, "by_op": {}}
    real = pc._do

    async def counted(msg, gate):
        peak["now"] += 1
        peak["most"] = max(peak["most"], peak["now"])
        peak["by_op"][msg["op"]] = max(peak["by_op"].get(msg["op"], 0), peak["now"])
        await asyncio.sleep(0.02)
        try:
            return await real(msg, gate)
        finally:
            peak["now"] -= 1

    pc._do = counted
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    first = [s for s in t["steps"] if s["kind"] in ("tool", "result")][:16]
    names = [(s["kind"], s["payload"]["name"]) for s in first]
    # The three reads are written down, then answered; the write comes only after all three answers; then the next two reads together.
    assert names[:3] == [("tool", "read_file")] * 3 and sorted(names[3:6]) == [("result", "read_file")] * 3
    assert names[6:8] == [("tool", "write_file"), ("result", "write_file")]
    assert names[8:10] == [("tool", "list_files"), ("tool", "search_files")] and {n for _, n in names[10:12]} == {"list_files", "search_files"}
    assert names[12:16] == [("tool", "record_decision"), ("result", "record_decision"), ("tool", "read_file"), ("result", "read_file")]
    # Every call got its own answer, whatever order they came back in.
    results = {s["payload"]["call_id"]: s["payload"] for s in t["steps"] if s["kind"] == "result"}
    assert len(results) == 8 + 12 and sum(1 for r in results.values() if not r["ok"]) == 1
    told = model.asked[1]["messages"]
    assert [m["role"] for m in told] == ["user", "assistant"] + ["tool"] * 8
    assert [json.loads(m["content"]).get("data", {}).get("text") for m in told[2:5]] == ["x = 0", "x = 1", "x = 2"]
    # Side by side, but never more than the limit; a write or a command is always alone.
    assert engine.PARALLEL_READS == 8 and peak["most"] == 8
    assert peak["by_op"]["fs.write"] == 1 and peak["by_op"]["fs.read"] == 8
    assert t["summary"]["counts"]["tool_calls"] == 20


# ------------------------------------------------------------------ a computer that stays away: since exactly when


async def test_the_page_is_told_since_when_the_computer_has_been_away(user, client, db, provider, monkeypatch):
    from datetime import datetime, timedelta, timezone

    from app.projects import relay, runs_router

    pc, proj, thread = await _world(client, db, user, provider)
    tid, rid = uuid.UUID(thread["id"]), uuid.UUID(pc.runner_id)
    stream = runs_router._stream(_Page(), user.id, tid, (0, 0))
    hello = json.loads((await anext(stream)).partition("data: ")[2])
    assert hello["online"] is True and hello["away_since"] is None and relay.away_since(rid) is None
    before = datetime.now(timezone.utc)
    await pc.drop()
    frame = json.loads((await asyncio.wait_for(anext(stream), timeout=3)).partition("data: ")[2])
    assert frame["ev"] == "computer" and frame["online"] is False
    since = datetime.fromisoformat(frame["since"])
    assert before - timedelta(seconds=1) <= since <= datetime.now(timezone.utc)
    # A page opening later is told the same moment, however long ago it was.
    later = runs_router._stream(_Page(), user.id, tid, (0, 0))
    hello = json.loads((await anext(later)).partition("data: ")[2])
    assert hello["online"] is False and datetime.fromisoformat(hello["away_since"]) == since
    await later.aclose()
    # After a server restart the moment comes from when the computer was last heard from.
    relay._gone.clear()
    again = runs_router._stream(_Page(), user.id, tid, (0, 0))
    hello = json.loads((await anext(again)).partition("data: ")[2])
    assert hello["away_since"] is not None and abs((datetime.fromisoformat(hello["away_since"]) - since).total_seconds()) < 5
    await again.aclose()
    # Back: the time is gone with the absence.
    await pc.connect()
    frame = json.loads((await asyncio.wait_for(anext(stream), timeout=3)).partition("data: ")[2])
    assert frame == {"ev": "computer", "online": True} and relay.away_since(rid) is None
    await stream.aclose()


async def test_a_sandbox_that_never_started_says_why_and_that_nothing_changed(user, client, db, provider, monkeypatch):
    """The first real run: "iptables ... No such file or directory" was on the
    computer, and the page said only "open Promptly Desktop to see why" and
    "the computer was away when this ended"."""
    from app.projects import engine

    pc, proj, thread = await _world(client, db, user, provider)
    key = "sk-" + "a1B2c3D4" * 4
    why = (
        "iptables -N failed: <3>WSL (11) ERROR: CreateProcessCommon:640: execvpe(iptables) failed: No such file or directory\n"
        f"\x1b[31mtried with API_TOKEN={key}\x1b[0m\n" + "and then more of the same " * 60
    )
    pc.fail["sandbox.ensure"] = (why, "engine")
    model = Model(monkeypatch, [say("never")])
    turn = await _ask(client, user, thread)
    t = await _settled(client, user, turn["id"])
    summary = t["summary"]
    assert t["status"] == "failed" and model.asked == []
    # One plain sentence, with no engine words in it and nothing about going to look somewhere else.
    assert summary["error"] == engine.SANDBOX_BROKEN
    assert "couldn't start" in summary["error"] and "press Continue" in summary["error"]
    assert "iptables" not in summary["error"] and "Open Promptly Desktop" not in summary["error"]
    # The engine's own reason: there, with the secret hidden, no control characters, and cut to size.
    detail = summary["error_detail"]
    assert detail.startswith("iptables -N failed:") and "execvpe(iptables) failed: No such file or directory" in detail
    assert key not in detail and "[secret hidden]" in detail and "\x1b" not in detail
    assert len(detail) <= engine.MAX_DETAIL_CHARS + 1 and detail.endswith("…")
    assert key not in json.dumps(t)
    # Nothing changed, and that is known: nothing was ever asked of the folder.
    assert summary["not_started"] == "sandbox" and summary["files"] == []
    assert [m["op"] for m in pc.asked if m["op"] not in ("sandbox.ensure", "folder.pick")] == []
    # Promptly Desktop itself breaking on it is no different: the same sentence, its reason under Details.
    pc.fail["sandbox.ensure"] = ("handler stopped unexpectedly", "failed")
    broke = await _ask(client, user, thread, "And again")
    t = await _settled(client, user, broke["id"])
    assert t["summary"]["error"] == engine.SANDBOX_BROKEN and t["summary"]["error_detail"] == "handler stopped unexpectedly"
    assert t["summary"]["not_started"] == "sandbox"
    # Any other answer to "start the sandbox" that is not a yes is shown the same way.
    pc.fail["sandbox.ensure"] = ("The engine is still starting.", "busy")
    again = await _ask(client, user, thread, "Again")
    t = await _settled(client, user, again["id"])
    assert t["summary"]["error"] == engine.SANDBOX_BROKEN and t["summary"]["error_detail"] == "The engine is still starting."
    assert t["summary"]["not_started"] == "sandbox"
    # Mended on the computer: Continue starts it and the work is done.
    del pc.fail["sandbox.ensure"]
    Model(monkeypatch, [call(("write_file", {"path": "a.txt", "text": "a"})), say("Wrote it.")])
    assert (await client.post(f"{P}/turns/{again['id']}/resume", headers=hdr(user))).status_code == 200
    t = await _settled(client, user, again["id"], statuses=("done", "failed"))
    assert t["status"] == "done" and "not_started" not in t["summary"] and "error_detail" not in t["summary"]
    assert [f["path"] for f in t["summary"]["files"]] == ["a.txt"]


def test_a_computers_own_reason_is_scrubbed_before_it_is_cut():
    from app.projects import engine

    assert engine.clean_detail(None) is None and engine.clean_detail("   ") is None and engine.clean_detail(7) is None
    # A secret that would straddle the cut is hidden whole, not left half showing.
    key = "ghp_" + "Z9" * 20
    text = "x" * (engine.MAX_DETAIL_CHARS - 10) + " " + key
    out = engine.clean_detail(text)
    assert out is not None and "ghp_" not in out and "Z9Z9" not in out


async def test_a_call_that_is_stopped_stays_held_until_its_cost_is_in_the_ledger(user, client, db, provider, monkeypatch):
    """A call cut short by Stop (or by a pause: another agent ran into the
    budget) is recorded in the background. Its hold used to be dropped at
    once, before that row was written: for a moment the call was neither held
    nor counted, and another agent of the same project passed a budget check
    it should have failed (three agents at once went a whole call past the
    budget that way). Now the hold stays until the row is in."""
    from sqlalchemy import func

    from app.billing import ledger
    from app.billing.models import UsageLedger, UsageReservation
    from app.models_config import provider as prov

    pc, proj, thread = await _world(client, db, user, provider, files={"a.txt": "x"})
    pid = uuid.UUID(proj["id"])
    begun = asyncio.Event()

    class Hanging(Model):
        async def _stream(self, **kw):
            self.asked.append(kw)
            yield prov.TextDelta(text="Thinking about it, at length. " * 20)
            begun.set()
            await asyncio.Event().wait()  # it never finishes by itself: the owner stops it

    Hanging(monkeypatch, [])
    # The row for the stopped call is slow to land.
    writing, go = asyncio.Event(), asyncio.Event()
    real = ledger.record_call

    async def slow(db_=None, **row):
        if db_ is None and row.get("project_id") == pid:
            writing.set()
            await go.wait()
        return await real(db_, **row)

    monkeypatch.setattr(ledger, "record_call", slow)

    from app.database import SessionLocal

    async def count(model):
        async with SessionLocal() as fresh:
            return await fresh.scalar(select(func.count()).select_from(model).where(model.project_id == pid))

    turn = await _ask(client, user, thread)
    try:
        await asyncio.wait_for(begun.wait(), 5)
        assert await count(UsageReservation) == 1 and await count(UsageLedger) == 0
        r = await client.post(f"{P}/turns/{turn['id']}/stop", headers=hdr(user))
        assert r.json() == {"ok": True, "status": "stopping"}
        await asyncio.wait_for(writing.wait(), 5)
        for _ in range(10):
            await asyncio.sleep(0.02)
        # Stopped and not yet in the ledger: still held, so a call racing it is checked against it.
        assert await count(UsageLedger) == 0
        assert await count(UsageReservation) == 1
    finally:
        go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "stopped"
    await ledger.drain()
    # The part that was used is recorded (as an estimate), and the hold went with that same write.
    async with SessionLocal() as fresh:
        rows = (await fresh.execute(select(UsageLedger).where(UsageLedger.project_id == pid))).scalars().all()
    assert len(rows) == 1 and rows[0].tokens_estimated is True and (rows[0].cost_micros or 0) > 0
    assert await count(UsageReservation) == 0
