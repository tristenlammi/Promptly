"""Projects: talking to the work while it goes, attachments, and rewind from a message.

* ``tell_job``: the orchestrator passes a note to a job that is going,
  without restarting it; refused for a job that is over; nobody else has it.
* The owner writes to one agent directly: the agent gets it as the owner's
  words, and the orchestrator is told.
* Attachments: whose they are, what is refused, pictures and models that
  can and can't see, documents read as text and cut to a cap, "put this in
  the project" going through the runner's ``fs.write`` inside the prompt's
  checkpoint (so a rewind takes it away), and passing one on to a job.
* Rewind from a message: while work is going it is stopped first, and the
  message's text and attachments come back for the message box.
* The model is told where the folder is; what a project has spent is the
  ledger's figure everywhere.
"""
from __future__ import annotations

import asyncio
import io
import json
import uuid

import pytest
from sqlalchemy import select, text, update

from tests.projects_fake import Command, client, hdr, person, wait  # noqa: F401
from tests.test_projects_crew import A, B, LEAD, SCOUT, Models, _job_is, _jobs, job
from tests.test_projects_crew import _world as _crew_world
from tests.test_projects_loop import Model, _files, _settled, _turn, call, say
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


def _png() -> bytes:
    from PIL import Image

    img = Image.new("RGB", (64, 64))
    for x in range(64):
        for y in range(64):
            img.putpixel((x, y), ((x * 37) % 256, (y * 53) % 256, (x * y) % 256))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


async def _attach(client, user, proj, name="notes.txt", data=b"The plan: ship on Friday.\n", mime="text/plain", expect=201):
    r = await client.post(f"{P}/{proj['id']}/attachments", headers=hdr(user), files={"file": (name, data, mime)})
    assert r.status_code == expect, r.text
    return r.json()


async def _send(client, user, thread, prompt="Do the thing", attachments=None, expect=202):
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": prompt, "attachments": attachments or []})
    assert r.status_code == expect, r.text
    return r.json()


async def _agent_steps(client, user, turn_id, n=1):
    got = await _jobs(client, user, turn_id)
    one = next(j for j in got["jobs"] if j["n"] == n)
    agent = next(a for a in got["agents"] if a["job_id"] == one["id"])
    r = await client.get(f"{P}/agents/{agent['id']}", headers=hdr(user))
    assert r.status_code == 200, r.text
    return one, r.json()


def _said(messages) -> str:
    return json.dumps(messages)


# ------------------------------------------------------------------ A. a note to a job that is going


async def test_tell_job_reaches_a_running_job_before_its_next_step_and_it_keeps_its_work(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [job("builder", "Slow work", A, ["a.txt"])]})), call(("tell_job", {"job": 1, "text": "The owner wants capitals."})), call(("wait", {})), say("Done.")],
        A: [call(("read_file", {"path": "a.txt"})), ("hold", go, call(("write_file", {"path": "a.txt", "text": "A\n"}))), say("Wrote it.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Build it"})).json()
    await wait(lambda: len(model.of(LEAD)) == 3 and len(model.of(A)) == 2)
    # The orchestrator has the tool, and was told the note will be read.
    assert "tell_job" in {t["function"]["name"] for t in model.of(LEAD)[0]["tools"]}
    told = json.loads(model.of(LEAD)[2]["messages"][-1]["content"])
    assert told["ok"] is True and "keeps its work" in told["data"]["said"]
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    # Before its next model step the agent was given the note, marked as the orchestrator's (not the owner's)...
    third = model.of(A)[2]["messages"]
    note = next(m for m in third if m["role"] == "user" and "The owner wants capitals." in m["content"])
    assert note["content"].startswith("[Promptly: a note from the orchestrator") and "not the owner" in note["content"]
    # ...after the work it had already done, which it kept: the same agent, never restarted or handed over.
    assert [m["role"] for m in third][:3] == ["user", "assistant", "tool"] and third.index(note) > 2
    got = await _jobs(client, user, turn["id"])
    assert len(got["agents"]) == 1 and got["jobs"][0]["state"] == "landed" and got["jobs"][0]["handovers"] == 0 and got["jobs"][0]["rebriefed"] == 0
    # The note is in that agent's own timeline.
    _one, agent = await _agent_steps(client, user, turn["id"])
    steer = next(s for s in agent["steps"] if s["kind"] == "steer")
    assert steer["payload"]["from"] == "orchestrator_note" and steer["payload"]["text"] == "The owner wants capitals."
    kinds = [s["kind"] for s in agent["steps"]]
    assert kinds.index("steer_read") > kinds.index("steer")
    # No builder is offered the tool.
    assert "tell_job" not in {t["function"]["name"] for t in model.of(A)[0]["tools"]}


async def test_tell_job_is_refused_for_a_finished_job_and_for_anyone_but_the_orchestrator(user, client, db, provider, monkeypatch):
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [job("builder", "Quick work", A, ["a.txt"])]})), call(("wait", {})), call(("tell_job", {"job": 1, "text": "One more thing."})), call(("tell_job", {"job": 7, "text": "Is anyone there?"})), say("Done.")],
        A: [call(("tell_job", {"job": 1, "text": "Hello me."})), call(("write_file", {"path": "a.txt", "text": "A\n"})), say("Wrote it.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Build it"})).json()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    results = {s["payload"]["name"]: s["payload"] for s in t["steps"] if s["kind"] == "result" and s["payload"]["name"] == "tell_job"}
    over = [s["payload"] for s in t["steps"] if s["kind"] == "result" and s["payload"]["name"] == "tell_job"]
    assert results and over[0]["ok"] is False and over[0]["code"] == "ended" and "Job 1 is over (its work has landed)" in over[0]["error"]
    assert over[1]["ok"] is False and over[1]["code"] == "not_found"
    # A subagent that calls it is told there is no such tool.
    _one, agent = await _agent_steps(client, user, turn["id"])
    mine = next(s["payload"] for s in agent["steps"] if s["kind"] == "result" and s["payload"]["name"] == "tell_job")
    assert mine["ok"] is False and "There is no tool called" in mine["error"]


async def test_a_note_for_an_agent_still_waiting_its_turn_is_kept_and_read_when_it_starts(user, client, db, provider, monkeypatch):
    from app.projects import crew

    monkeypatch.setattr(crew, "MAX_AT_ONCE", 1)
    go = asyncio.Event()
    scripts = {
        LEAD: [
            call(("start_jobs", {"jobs": [job("scout", "First look", SCOUT), job("scout", "Second look", SCOUT)]})),
            call(("tell_job", {"job": 2, "text": "Look in b.txt only."})),
            call(("wait", {})),
            call(("wait", {})),
            say("Done."),
        ],
        SCOUT: [("hold", go, say("Found one.")), say("Found two.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Look"})).json()
    await wait(lambda: len(model.of(LEAD)) == 3)
    told = json.loads(model.of(LEAD)[2]["messages"][-1]["content"])
    assert told["ok"] is True and "as soon as it starts" in told["data"]["said"]
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    second = model.of(SCOUT)[1]["messages"]
    assert "Look in b.txt only." in _said(second) and "a note from the orchestrator" in _said(second)
    _two, agent = await _agent_steps(client, user, turn["id"], 2)
    assert [s["seq"] for s in agent["steps"]] == list(range(1, len(agent["steps"]) + 1))


# ------------------------------------------------------------------ B. the owner talks to one agent


async def test_the_owner_writes_to_an_agent_and_the_orchestrator_is_told(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [job("builder", "Slow work", A, ["a.txt"])]})), call(("wait", {"seconds": 1800})), call(("wait", {})), say("Done.")],
        A: [("hold", go, call(("write_file", {"path": "a.txt", "text": "A\n"}))), say("Wrote it.")],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Build it"})).json()
    await wait(lambda: len(model.of(LEAD)) == 2 and len(model.of(A)) == 1)
    one = (await _jobs(client, user, turn["id"]))["jobs"][0]
    # Someone else's job does not exist for them.
    other = await person(db, "admin")
    assert (await client.post(f"{P}/jobs/{one['id']}/tell", headers=hdr(other), json={"text": "Mine now"})).status_code == 404
    r = await client.post(f"{P}/jobs/{one['id']}/tell", headers=hdr(user), json={"text": "Use tabs, not spaces."})
    assert r.status_code == 200, r.text
    # The orchestrator is woken and told, in a note marked as information: it is the owner speaking to that agent.
    await wait(lambda: len(model.of(LEAD)) == 3)
    seen = model.of(LEAD)[2]["messages"][-1]["content"]
    assert seen.startswith("[Promptly: for your information. The owner wrote directly to the agent of one of your jobs") and "Do not undo it or work against it" in seen
    assert "The owner told job 1 ('Slow work'): \"Use tabs, not spaces.\"" in seen
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    # The agent had it before its next step, as the owner's own words.
    second = model.of(A)[1]["messages"]
    mine = next(m for m in second if m["role"] == "user" and "Use tabs, not spaces." in m["content"])
    assert mine["content"].startswith("[Promptly: a message from the owner, written to you directly") and "It is the owner speaking" in mine["content"]
    # It is on the agent's timeline as the owner's, and on the orchestrator's as a note about it.
    _one, agent = await _agent_steps(client, user, turn["id"])
    assert next(s for s in agent["steps"] if s["kind"] == "steer")["payload"]["from"] == "owner"
    told = next(s for s in t["steps"] if s["kind"] == "steer")
    assert told["payload"]["from"] == "owner_to_job" and told["payload"]["job"] == 1
    # The owner stepped in, so the job is not "clean"; and nothing of this was asked again as a new prompt.
    job_now = (await _jobs(client, user, turn["id"]))["jobs"][0]
    assert job_now["rebriefed"] == 1 and job_now["clean"] is not True
    assert len((await client.get(f"{P}/threads/{thread['id']}", headers=hdr(user))).json()["turn_list"]) == 1
    # Once the job is over the box says so, and points at the orchestrator.
    r = await client.post(f"{P}/jobs/{one['id']}/tell", headers=hdr(user), json={"text": "Too late?"})
    assert r.status_code == 409 and "This job is over" in r.json()["detail"] and "Tell the orchestrator instead" in r.json()["detail"]


async def test_a_note_about_the_owner_and_an_agent_is_never_asked_as_a_new_prompt(user, client, db, provider, monkeypatch):
    """The orchestrator finishes without another model call after the owner wrote to an agent: the note ends unread, and starts nothing."""
    from app.projects import engine

    go = asyncio.Event()
    scripts = {LEAD: [call(("start_jobs", {"jobs": [job("scout", "Look", SCOUT)]})), ("hold", go, say("Closing."))], SCOUT: [say("Looked.")]}
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Look"})).json()
    await wait(lambda: len(model.of(LEAD)) == 2)
    # Written straight onto the prompt's own run, the way ``crew.owner_tell`` does, after the last model call began.
    await engine.add_message(uuid.UUID(turn["id"]), user.id, "The owner told job 1 ('Look'): \"hi\"", extra={"from": "owner_to_job", "job": 1})
    model.scripts[LEAD] = [say("Closing again.")]
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    assert len((await client.get(f"{P}/threads/{thread['id']}", headers=hdr(user))).json()["turn_list"]) == 1


# ------------------------------------------------------------------ C. attachments


async def test_an_attachment_is_its_owners_alone_and_goes_with_the_project(user, client, db, provider):
    from app.files import storage
    from app.projects.models import ProjAttachment

    pc, proj, thread = await _lone_world(client, db, user, provider)
    a = await _attach(client, user, proj)
    assert (a["name"], a["kind"], a["cut"], a["pages"], a["default_path"]) == ("notes.txt", "document", False, None, "attachments/notes.txt") and a["chars"] == len("The plan: ship on Friday.")
    row = (await db.execute(select(ProjAttachment))).scalars().one()
    assert row.user_id == user.id and str(row.project_id) == proj["id"] and row.storage_path.startswith(f"projects/{proj['id']}/")
    path = storage.absolute_path(row.storage_path)
    assert path.read_bytes() == b"The plan: ship on Friday.\n"
    r = await client.get(f"{P}/attachments/{a['id']}/content", headers=hdr(user))
    assert r.status_code == 200 and r.content == b"The plan: ship on Friday.\n" and "attachment" in r.headers["content-disposition"] and r.headers["x-content-type-options"] == "nosniff"
    # To anyone else, another admin included, it does not exist; nor can they attach to this project or send it.
    other = await person(db, "admin")
    for method, url in (("GET", f"/attachments/{a['id']}"), ("GET", f"/attachments/{a['id']}/content"), ("DELETE", f"/attachments/{a['id']}")):
        assert (await client.request(method, P + url, headers=hdr(other))).status_code == 404
    assert (await client.post(f"{P}/{proj['id']}/attachments", headers=hdr(other), files={"file": ("x.txt", b"x", "text/plain")})).status_code == 404
    # What the upload allowlist refuses is refused here: by its name, and by what it really is.
    assert "can't be attached" in (await _attach(client, user, proj, "tool.exe", b"MZ" + b"\x00" * 200, "application/octet-stream", expect=415))["detail"]
    assert "isn't what its name says" in (await _attach(client, user, proj, "photo.png", b"MZ" + b"\x00" * 200, "image/png", expect=415))["detail"]
    assert (await _attach(client, user, proj, "empty.txt", b"", "text/plain", expect=422))["detail"] == "That file is empty."
    # Deleted with the project: the row and the stored file.
    assert (await client.delete(f"{P}/{proj['id']}", headers=hdr(user))).status_code == 200
    db.expire_all()
    assert (await db.execute(select(ProjAttachment))).scalars().all() == [] and not path.exists()


async def test_an_unsent_attachment_can_be_taken_back_and_a_sent_one_stays(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    Model(monkeypatch, [say("Read it.")])
    kept, dropped = await _attach(client, user, proj), await _attach(client, user, proj, "other.txt", b"other\n")
    turn = await _send(client, user, thread, "Read this", [{"id": kept["id"]}])
    await _settled(client, user, turn["id"])
    assert (await client.delete(f"{P}/attachments/{dropped['id']}", headers=hdr(user))).json() == {"ok": True, "kept": False}
    assert (await client.get(f"{P}/attachments/{dropped['id']}", headers=hdr(user))).status_code == 404
    assert (await client.delete(f"{P}/attachments/{kept['id']}", headers=hdr(user))).json() == {"ok": True, "kept": True}
    assert (await client.get(f"{P}/attachments/{kept['id']}", headers=hdr(user))).status_code == 200
    # Too many on one message, or one that isn't this project's, is refused.
    assert (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "x", "attachments": [{"id": str(uuid.uuid4())}]})).status_code == 404
    assert (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "x", "attachments": [{"id": kept["id"]}] * 11})).status_code == 422


async def test_a_document_is_read_as_text_capped_and_what_was_cut_is_said(user, client, db, provider, monkeypatch):
    from app.projects import attach

    pc, proj, thread = await _lone_world(client, db, user, provider)
    model = Model(monkeypatch, [say("Read both.")])
    small = await _attach(client, user, proj, "plan.md", b"# Plan\nAPI_KEY=sk-live-0123456789abcdefghij0123\nShip on Friday.\n", "text/markdown")
    long_text = ("line of words here\n" * 6000).encode()
    big = await _attach(client, user, proj, "big.txt", long_text)
    assert big["kind"] == "document" and big["cut"] is True and big["chars"] > attach.MAX_DOC_CHARS and big["read_chars"] == attach.MAX_DOC_CHARS
    turn = await _send(client, user, thread, "Read these", [{"id": small["id"]}, {"id": big["id"]}])
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    # They are on the message, for its chips.
    assert [(a["name"], a["kind"], a["cut"]) for a in t["attachments"]] == [("plan.md", "document", False), ("big.txt", "document", True)]
    first = model.asked[0]["messages"][0]["content"]
    assert isinstance(first, str) and first.startswith("Read these\n\n[Promptly: the owner attached these 2 files to the message.")
    assert f"plan.md (attachment id {small['id']}): a document, read as text." in first and "Ship on Friday." in first
    # The owner's own file is not scrubbed on its way to the model (it is the owner speaking)...
    assert "sk-live-0123456789abcdefghij0123" in first
    # ...and over the cap, what was cut is said.
    assert f"only the first {attach.MAX_DOC_CHARS:,} of its {big['chars']:,} characters are here, the rest was cut" in first
    assert first.count("line of words here") == attach.MAX_DOC_CHARS // len("line of words here\n")


async def test_a_pdf_says_how_many_pages_were_read(user, client, db, provider):
    from pypdf import PdfWriter

    pc, proj, thread = await _lone_world(client, db, user, provider)
    w = PdfWriter()
    w.add_blank_page(width=200, height=200)
    w.add_blank_page(width=200, height=200)
    out = io.BytesIO()
    w.write(out)
    a = await _attach(client, user, proj, "scan.pdf", out.getvalue(), "application/pdf")
    # Blank pages have no text: it is a file that could not be read, and says so rather than pretending.
    assert a["kind"] == "file" and a["pages"] is None and a["can_put"] is True


async def test_a_picture_goes_to_a_model_that_sees_and_is_counted_in_the_hold(user, client, db, provider, monkeypatch):
    from app.projects import attach, spend

    provider.models = [{"id": "test-model", "name": "test-model", "supports_vision": True}]
    await db.commit()
    pc, proj, thread = await _lone_world(client, db, user, provider)
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["sees_images"] is True
    held: list[int] = []
    real = spend.reserve

    async def _reserve(**kw):
        held.append(kw["input_tokens"])
        return await real(**kw)

    monkeypatch.setattr(spend, "reserve", _reserve)
    monkeypatch.setattr(attach, "IMAGE_TOKENS", 50_000)
    model = Model(monkeypatch, [say("A red square."), say("Nothing attached.")])
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    assert pic["kind"] == "image" and pic["can_put"] is False
    r = await client.get(f"{P}/attachments/{pic['id']}/content", headers=hdr(user))
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and "inline" in r.headers["content-disposition"]
    turn = await _send(client, user, thread, "What is this?", [{"id": pic["id"]}])
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    content = model.asked[0]["messages"][0]["content"]
    assert isinstance(content, list) and [p["type"] for p in content] == ["text", "image_url"]
    assert content[1]["image_url"]["url"].startswith("data:image/") and "a picture, shown to you with this message" in content[0]["text"]
    # The same words with no picture hold a picture's worth of tokens less (a later prompt names it, it is not sent again).
    turn = await _send(client, user, thread, "What is this?")
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    later = model.asked[1]["messages"]
    assert isinstance(later[0]["content"], str) and f"[Attached then: shot.png (attachment id {pic['id']})]" in later[0]["content"]
    assert 50_000 <= held[0] < 60_000 and held[1] < 10_000


async def test_a_picture_for_a_model_that_cannot_see_is_said_before_it_is_sent(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider)
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["sees_images"] is False
    model = Model(monkeypatch, [say("I can't see it, but you said it is a red square.")])
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    # Not sent quietly as nothing: the owner is told, and nothing was started.
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "A red square. Why?", "attachments": [{"id": pic["id"]}]})
    assert r.status_code == 422 and "can't see pictures" in r.json()["detail"] and model.asked == []
    # "Send it anyway": the model is told there is a picture it cannot see, described by the owner.
    turn = await _send(client, user, thread, "A red square. Why?", [{"id": pic["id"], "unseen_ok": True}])
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done" and t["attachments"][0]["unseen"] is True
    content = model.asked[0]["messages"][0]["content"]
    assert isinstance(content, str) and "a picture the owner attached that you cannot see. The owner describes it in their message" in content and "data:image" not in content


async def test_the_orchestrator_hands_a_picture_it_cannot_see_to_a_crew_member_that_can(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts: dict[str, list] = {LEAD: [("hold", go, say("placeholder"))], SCOUT: [say("It shows a red square.")]}
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    provider.models = [{"id": m, "name": m, **({"supports_vision": True} if m == SCOUT else {})} for m in (LEAD, A, B, SCOUT)]
    await db.commit()
    got = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
    assert got["sees_images"] is False and got["crew_sees_images"] == [{"role": "scout", "model_id": SCOUT}]
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    doc = await _attach(client, user, proj)
    model.scripts[LEAD] = [
        call(("start_jobs", {"jobs": [{**job("scout", "Look at the picture", SCOUT), "attachments": [pic["id"]]}, {**job("scout", "Unknown file", SCOUT), "attachments": ["00000000-0000-4000-8000-00000000dead"]}]})),
        call(("start_jobs", {"jobs": [{**job("scout", "Look at the picture", SCOUT), "attachments": [pic["id"], doc["id"]]}]})),
        call(("wait", {})),
        say("It is a red square."),
    ]
    turn = await _send(client, user, thread, "What does this show?", [{"id": pic["id"], "hand": True}, {"id": doc["id"]}])
    go.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    lead = model.of(LEAD)[0]
    # The orchestrator is told it cannot see it, that a crew member can, and the id to pass on; its crew table says who sees.
    words = lead["messages"][0]["content"]
    assert isinstance(words, str) and "a picture you cannot see. A crew member whose row in the crew table says it sees pictures can" in words and pic["id"] in words
    assert f"id {SCOUT}" in lead["system"] and "sees pictures" in lead["system"].split(f"id {SCOUT}")[1].split("\n")[0]
    # An id that isn't on this request starts nothing.
    first = next(s["payload"] for s in t["steps"] if s["kind"] == "result" and s["payload"]["name"] == "start_jobs")
    assert first["ok"] is False and "There is no attachment with the id" in first["error"]
    # The scout is given the picture itself (it sees), and the document's text, with its brief.
    brief = model.of(SCOUT)[0]["messages"][0]["content"]
    assert isinstance(brief, list) and brief[1]["type"] == "image_url" and "ship on Friday." in brief[0]["text"]
    one = (await _jobs(client, user, turn["id"]))["jobs"][0]
    assert [a["name"] for a in one["attachments"]] == ["shot.png", "notes.txt"] and "hand" not in one["attachments"][0]


async def test_put_this_in_the_project_goes_through_the_checkpoint_and_a_rewind_takes_it_away(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    model = Model(monkeypatch, [call(("read_file", {"path": "docs/brief.md"})), say("Read it.")])
    doc = await _attach(client, user, proj, "brief.md", b"# Brief\nMake it blue.\n", "text/markdown")
    pic = await _attach(client, user, proj, "shot.png", _png(), "image/png")
    # A picture can't be written with fs.write (text only): refused in plain words, and nothing is started.
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "x", "attachments": [{"id": pic["id"], "unseen_ok": True, "put_path": "attachments/shot.png"}]})
    assert r.status_code == 422 and "Only text files can be put in the project" in r.json()["detail"]
    for bad in ("../outside.md", "/etc/x", "C:/x.md", ".git/config", "a//b.md"):
        r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "x", "attachments": [{"id": doc["id"], "put_path": bad}]})
        assert r.status_code == 422 and "isn't a place inside the project folder" in r.json()["detail"], bad
    assert model.asked == []
    turn = await _send(client, user, thread, "Follow the brief", [{"id": doc["id"], "put_path": "docs/brief.md"}])
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t
    kinds = [s["kind"] for s in t["steps"]]
    # After the folder was saved, before the model's first step.
    assert kinds[:4] == ["checkpoint", "put", "put_done", "model"]
    put, done = t["steps"][1], t["steps"][2]
    assert put["payload"] == {"att": doc["id"], "name": "brief.md", "path": "docs/brief.md", "src": "prompt"} and done["payload"]["ok"] is True and done["request_id"] == put["request_id"]
    # Through the runner's ordinary fs.write, in the project's sandbox.
    sent = next(m for m in pc.asked if m["id"] == put["request_id"])
    assert sent["op"] == "fs.write" and sent["args"] == {"path": "docs/brief.md", "text": "# Brief\nMake it blue.\n"} and sent.get("sandbox")
    assert _files(pc, proj)["docs/brief.md"] == "# Brief\nMake it blue.\n"
    assert "It was put in the project folder at docs/brief.md." in model.asked[0]["messages"][0]["content"]
    # It is one of the prompt's changes...
    assert {"path": "docs/brief.md", "change": "added", "added": 2, "removed": 0} in t["summary"]["files"]
    # ...so a rewind to this message removes it, and hands the message back for the box.
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"]})
    assert r.status_code == 200, r.text
    assert "docs/brief.md" not in _files(pc, proj)
    back = r.json()["restore"]
    assert back["text"] == "Follow the brief" and [(a["id"], a["put"]) for a in back["attachments"]] == [(doc["id"], "docs/brief.md")]


async def test_a_file_sent_while_it_works_is_put_before_the_next_step_and_one_that_cannot_be_written_is_said(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    pc.commands["slow"] = Command(out=[("o", "working\n")], hold_after=1)
    model = Model(monkeypatch, [call(("run_command", {"command": "slow"})), say("Done.")])
    turn = await _send(client, user, thread, "Run it")
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    good = await _attach(client, user, proj, "extra.txt", b"more\n")
    bad = await _attach(client, user, proj, "locked.txt", b"nope\n")
    r = await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Use these too", "attachments": [{"id": good["id"], "put_path": "attachments/extra.txt"}, {"id": bad["id"], "put_path": ".github/locked.txt"}]})
    assert r.status_code == 202 and r.json()["steered"] is True and len(r.json()["step"]["payload"]["attachments"]) == 2
    # The computer says no to one of them.
    real = pc._do

    async def _do(msg, gate):
        if msg.get("op") == "fs.write" and msg["args"].get("path") == ".github/locked.txt":
            await pc._finish(msg["id"], ok=False, error="That file is locked by another program.", code="busy")
            return
        await real(msg, gate)

    monkeypatch.setattr(pc, "_do", _do)
    pc.release()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done", t
    kinds = [s["kind"] for s in t["steps"]]
    assert kinds.index("put") > kinds.index("steer") and kinds.index("steer_read") > max(i for i, k in enumerate(kinds) if k == "put_done")
    outcomes = {s["payload"]["path"]: s["payload"] for s in t["steps"] if s["kind"] == "put_done"}
    assert outcomes["attachments/extra.txt"]["ok"] is True and outcomes[".github/locked.txt"]["ok"] is False and "locked by another program" in outcomes[".github/locked.txt"]["error"]
    assert _files(pc, proj)["attachments/extra.txt"] == "more\n" and ".github/locked.txt" not in _files(pc, proj)
    told = model.asked[1]["messages"][-1]["content"]
    assert "It was put in the project folder at attachments/extra.txt." in told and "but that did not work: That file is locked by another program" in told
    # Rewinding the request it was sent into takes the file away with the rest.
    assert (await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"]})).status_code == 200
    assert "attachments/extra.txt" not in _files(pc, proj)


async def test_tell_job_passes_an_attachment_on_and_the_owner_can_give_one_to_an_agent(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts: dict[str, list] = {LEAD: [("hold", go, say("placeholder"))], A: [("hold", go, call(("read_file", {"path": "a.txt"}))), ("hold", asyncio.Event(), say("never"))]}
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    doc = await _attach(client, user, proj)
    extra = await _attach(client, user, proj, "more.txt", b"Also: use tabs.\n")
    hold = asyncio.Event()
    model.scripts[LEAD] = [call(("start_jobs", {"jobs": [job("builder", "Slow work", A, ["a.txt"])]})), call(("tell_job", {"job": 1, "text": "The owner's plan is attached.", "attachments": [doc["id"]]})), call(("wait", {"seconds": 1800})), call(("wait", {})), say("Done.")]
    model.scripts[A] = [call(("read_file", {"path": "a.txt"})), ("hold", hold, call(("write_file", {"path": "a.txt", "text": "A\n"}))), say("Wrote it.")]
    turn = await _send(client, user, thread, "Build it to this plan", [{"id": doc["id"]}])
    go.set()
    await wait(lambda: len(model.of(LEAD)) >= 3 and len(model.of(A)) == 2)
    # The note carried the file itself to the agent.
    second = _said(model.of(A)[1]["messages"])
    assert "The owner's plan is attached." in second and "ship on Friday." in second and "a note from the orchestrator" in second
    # The owner gives the agent a file directly; it can't be put in the project from there.
    one = (await _jobs(client, user, turn["id"]))["jobs"][0]
    r = await client.post(f"{P}/jobs/{one['id']}/tell", headers=hdr(user), json={"text": "And this.", "attachments": [{"id": extra["id"], "put_path": "x.txt"}]})
    assert r.status_code == 422 and "from the project's own message box" in r.json()["detail"]
    r = await client.post(f"{P}/jobs/{one['id']}/tell", headers=hdr(user), json={"text": "And this.", "attachments": [{"id": extra["id"]}]})
    assert r.status_code == 200, r.text
    hold.set()
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "done"
    third = _said(model.of(A)[2]["messages"])
    assert "And this." in third and "Also: use tabs." in third
    told = next(s["payload"] for s in t["steps"] if s["kind"] == "steer" and s["payload"].get("from") == "owner_to_job")
    assert "With it the owner gave that agent: more.txt" in told["text"]


# ------------------------------------------------------------------ D. rewind from a message


async def test_rewind_while_it_works_stops_it_first_and_hands_the_message_back(user, client, db, provider, monkeypatch):
    pc, proj, thread = await _lone_world(client, db, user, provider, files={"README.md": "hello\n"})
    pc.commands["slow"] = Command(out=[("o", "working\n")], hold_after=1)
    Model(monkeypatch, [call(("write_file", {"path": "new.txt", "text": "made\n"})), call(("ask_owner", {"questions": [{"title": "Which colour", "question": "Blue or green?", "options": [{"label": "Blue", "leads_to": "Blue."}, {"label": "Green", "leads_to": "Green."}], "blocks": "the colours", "recommended": 1}], "meanwhile": "the rest"})), call(("run_command", {"command": "slow"})), say("Done.")])
    doc = await _attach(client, user, proj)
    turn = await _send(client, user, thread, "Make a file and run it", [{"id": doc["id"]}])
    await wait(lambda: any(m["op"] == "proc.run" for m in pc.asked))
    assert _files(pc, proj)["new.txt"] == "made\n"
    # Without saying so, work that is going is not interrupted.
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"]})
    assert r.status_code == 409 and "working right now" in r.json()["detail"]
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"], "stop": True})
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["stopped_first"] is True and got["taken_back"] == 1
    # It was stopped (the command was cancelled on the computer) and had settled before the folder went back.
    assert any(m["t"] == "cancel" for m in pc.heard)
    t = await _turn(client, user, turn["id"])
    assert t["status"] == "stopped" and t["rewound"] is True and [s["kind"] for s in t["steps"]][-1] == "end"
    assert "new.txt" not in _files(pc, proj) and _files(pc, proj)["README.md"] == "hello\n"
    # The message comes back for the box: its words and what was attached to it.
    assert got["restore"]["text"] == "Make a file and run it" and [a["id"] for a in got["restore"]["attachments"]] == [doc["id"]]
    # The decision it had open is cancelled; and the rewind can be undone until something new is sent.
    asks_now = (await client.get(f"{P}/{proj['id']}/asks", headers=hdr(user))).json()
    assert asks_now["open"] == 0 and asks_now["asks"][0]["status"] == "cancelled"
    h = (await client.get(f"{P}/{proj['id']}/history", headers=hdr(user))).json()
    assert h["can_undo"] is True
    assert (await client.post(f"{P}/{proj['id']}/rewind/undo", headers=hdr(user))).status_code == 200
    assert _files(pc, proj)["new.txt"] == "made\n"


async def test_rewind_with_stop_closes_work_that_is_paused_and_a_crew_with_it(user, client, db, provider, monkeypatch):
    go = asyncio.Event()
    scripts = {
        LEAD: [call(("start_jobs", {"jobs": [job("builder", "Slow work", A, ["a.txt"])]})), call(("wait", {"seconds": 1800})), say("Done.")],
        A: [call(("write_file", {"path": "a.txt", "text": "A\n"})), ("hold", go, say("Wrote it."))],
    }
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Build it"})).json()
    await wait(lambda: len(model.of(A)) == 2)
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"], "stop": True})
    assert r.status_code == 200, r.text
    t = await _turn(client, user, turn["id"])
    assert t["status"] == "stopped" and t["rewound"] is True
    assert (await _job_is(client, user, turn["id"], 1, ("stopped",)))["stopped_by"] == "owner"
    assert _files(pc, proj)["a.txt"] == "one\ntwo\nthree\n"


# ------------------------------------------------------------------ small fixes


async def test_the_model_is_told_where_the_folder_is_as_information_only(user, client, db, provider, monkeypatch):
    from app.projects.models import ProjProject

    pc, proj, thread = await _lone_world(client, db, user, provider)
    await db.execute(update(ProjProject).where(ProjProject.id == uuid.UUID(proj["id"])).values(folder_path="C:\\Users\\sam\\Dev\\shop-site"))
    await db.commit()
    model = Model(monkeypatch, [call(("list_files", {})), say("It is in C:\\Users\\sam\\Dev\\shop-site.")])
    turn = await _send(client, user, thread, "What folder is this project in?")
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    system = model.asked[0]["system"]
    assert "## Where this project is (information only)" in system
    assert "The project folder is C:\\Users\\sam\\Dev\\shop-site on the owner's computer \"Sam's PC\"." in system
    assert "never use this path with a tool" in system
    # Nothing was ever addressed by it: every request named the folder by its id, and no path went to the computer.
    assert pc.asked and "shop-site" not in json.dumps(pc.asked) and "Users" not in json.dumps(pc.asked)


async def test_the_crew_is_told_where_the_folder_is_too(user, client, db, provider, monkeypatch):
    scripts = {LEAD: [call(("start_jobs", {"jobs": [job("scout", "Look", SCOUT)]})), call(("wait", {})), say("Done.")], SCOUT: [say("Looked.")]}
    pc, proj, thread, model = await _crew_world(client, db, user, provider, monkeypatch, scripts)
    turn = (await client.post(f"{P}/threads/{thread['id']}/turns", headers=hdr(user), json={"prompt": "Look"})).json()
    assert (await _settled(client, user, turn["id"]))["status"] == "done"
    for m in (LEAD, SCOUT):
        assert "## Where this project is (information only)" in model.of(m)[0]["system"] and "on the owner's computer \"Sam's PC\"" in model.of(m)[0]["system"]


async def test_what_a_project_spent_is_the_ledgers_figure_everywhere_it_is_shown_and_in_the_hold(user, client, db, provider, monkeypatch):
    from app.billing.budget import project_spent_micros
    from app.billing.models import UsageLedger

    pc, proj, thread = await _lone_world(client, db, user, provider)
    Model(monkeypatch, [call(("list_files", {})), say("Done."), say("More.")])
    turn = await _send(client, user, thread)
    t = await _settled(client, user, turn["id"])
    rows = (await db.execute(select(UsageLedger).where(UsageLedger.project_id == uuid.UUID(proj["id"]), UsageLedger.source == "project"))).scalars().all()
    spent = sum(r.cost_micros or 0 for r in rows)
    assert spent > 0 and len(rows) == 2
    # The project itself, the projects list, the summary and the function the hold uses: one figure.
    assert (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()["spent_micros"] == spent
    assert next(p for p in (await client.get(P, headers=hdr(user))).json()["projects"] if p["id"] == proj["id"])["spent_micros"] == spent
    assert t["summary"]["cost_micros"] == spent and await project_spent_micros(db, uuid.UUID(proj["id"])) == spent
    # The page's budget bar starts from the stream's first frame.
    from app.projects.runs_router import _snapshot

    hello, _steps = await _snapshot(user.id, uuid.UUID(thread["id"]), (0, 0))
    assert hello["spent_micros"] == spent
    # The hold: with the budget one micro above what was spent, the next call does not fit, and the question says what was spent.
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"budget_micros": spent + 1})).status_code == 200
    assert (await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"budget_micros": spent - 1})).status_code == 422
    turn = await _send(client, user, thread, "And more")
    t = await _settled(client, user, turn["id"])
    assert t["status"] == "paused" and t["pause_reason"] == "budget"
    gate = (await client.get(f"{P}/{proj['id']}/gates", headers=hdr(user))).json()["gates"][0]["payload"]
    assert gate["spent_micros"] == spent and gate["budget_micros"] == spent + 1
    # The column nothing wrote is gone: there is no second figure to disagree with the ledger.
    cols = (await db.execute(text("select column_name from information_schema.columns where table_name = 'proj_projects'"))).scalars().all()
    assert "budget_micros" in cols and "spent_micros" not in cols
