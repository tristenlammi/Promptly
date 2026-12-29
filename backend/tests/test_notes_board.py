"""Notes, "the board": what is on it and what lies in the drawers, lines to
tick inside a text, the one shopping list, undo for what leaves a list, what a
list remembers, who is there, and asking your notes.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import update

from tests.test_notes_core import H, client, get, home, live, mk_user, new_list, new_note, people, pushes, share  # noqa: F401 — fixtures

AI = {"provider_id": str(uuid.uuid4()), "model_id": "fake-model"}


async def age(db, nid, days):  # noqa: ANN001
    from app.notes.models import Note

    await db.execute(update(Note).where(Note.id == uuid.UUID(nid)).values(updated_at=datetime.now(timezone.utc) - timedelta(days=days)))
    await db.commit()


async def titles(client, u, view, **kw):  # noqa: ANN001, F811
    return [n["title"] for n in (await home(client, u, view=view, **kw))["notes"]]


async def me(client, u, nid, **body):  # noqa: ANN001, F811
    r = await client.put(f"/api/notes/{nid}/me", headers=H(u), json=body)
    assert r.status_code == 200, r.text
    return r.json()["me"]


def p(text, pid=None):  # noqa: ANN001
    return {"type": "paragraph", **({"attrs": {"id": pid}} if pid else {}), "content": [{"type": "text", "text": text}]}


def tick(item_id):  # noqa: ANN001
    return {"type": "tick", "attrs": {"id": item_id}}


def texts(note) -> list[str]:  # noqa: ANN001
    return [i["text"] for i in note["items"]]


# ------------------------------------------------------------------ the board and the drawers


async def test_old_notes_lie_in_the_drawers_and_one_change_brings_them_back(client, db, people):  # noqa: F811
    ann, bob, _ = people
    new = await new_note(client, ann, title="New")
    old = await new_note(client, ann, title="Old")
    kept = await new_note(client, ann, title="Kept")
    shop = await new_list(client, ann, title="Shop")
    await me(client, ann, kept["id"], pinned=True)
    await me(client, ann, shop["id"], shopping=True)
    for n in (old, kept, shop):
        await age(db, n["id"], 20)
    assert await titles(client, ann, "board") == ["Shop", "Kept", "New"]
    assert await titles(client, ann, "away") == ["Old"]
    assert set(await titles(client, ann, "all")) == {"Shop", "Kept", "New", "Old"}
    r = (await client.get("/api/notes/drawers", headers=H(ann))).json()
    assert r["drawers"] == [] and r["rest"]["count"] == 1 and r["rest"]["titles"] == ["Old"]
    # With a label it lies in that drawer.
    tag = (await client.post("/api/tags", headers=H(ann), json={"name": "Home"})).json()
    tag = tag.get("tag", tag)
    await client.put(f"/api/notes/{old['id']}/labels", headers=H(ann), json={"tag_ids": [tag["id"]]})
    r = (await client.get("/api/notes/drawers", headers=H(ann))).json()
    assert [(d["name"], d["count"], d["titles"]) for d in r["drawers"]] == [("Home", 1, ["Old"])] and not r["rest"]
    months = (await client.get("/api/notes/months", headers=H(ann), params={"label": tag["id"]})).json()["months"]
    assert len(months) == 1 and months[0]["count"] == 1
    assert await titles(client, ann, "away", label=tag["id"], month=months[0]["month"]) == ["Old"]
    # A change, or putting it there, brings it back; put away by hand it goes.
    r = await client.patch(f"/api/notes/{old['id']}", headers=H(ann), json={"base_revision": 1, "title": "Old one"})
    assert await titles(client, ann, "away") == []
    await me(client, ann, old["id"], board=False)
    assert await titles(client, ann, "away") == ["Old one"]
    await me(client, ann, old["id"], board=True)
    assert "Old one" in await titles(client, ann, "board")
    # Yours is yours: Bob's board isn't Ann's.
    await share(client, ann, new["id"], bob)
    await me(client, ann, new["id"], board=False)
    assert "New" in await titles(client, bob, "board") and "New" not in await titles(client, ann, "board")


async def test_a_reminder_that_is_due_brings_a_note_to_the_board(client, db, people):  # noqa: F811
    ann, _, _ = people
    n = await new_note(client, ann, title="Passport")
    later = await new_note(client, ann, title="Boiler")
    today = datetime.now(timezone.utc).date()
    for note, day in ((n, today), (later, today + timedelta(days=40))):
        r = await client.put(f"/api/notes/{note['id']}/reminder", headers=H(ann), json={"due": day.isoformat(), "time": "09:00"})
        assert r.status_code == 200, r.text
        await age(db, note["id"], 30)
    assert await titles(client, ann, "board") == ["Passport"] and await titles(client, ann, "away") == ["Boiler"]


# ------------------------------------------------------------------ lines to tick in a text


async def test_a_text_can_have_lines_to_tick(client, people):  # noqa: F811
    ann, bob, _ = people
    a, b, gone = (str(uuid.uuid4()) for _ in range(3))
    doc = {"type": "doc", "content": [p("Before we go"), tick(a), tick(b), tick(gone), tick(a), p("Keys are with Jo")]}
    r = await client.post("/api/notes", headers=H(ann), json={
        "kind": "text", "title": "Trip", "body_doc": doc, "items": [{"id": a, "text": "Water plants"}, {"id": b, "text": "Bins", "checked": True}]})
    assert r.status_code == 201, r.text
    n = r.json()["note"]
    assert n["body_text"] == "Before we go\n☐ Water plants\n☑ Bins\nKeys are with Jo" and texts(n) == ["Water plants", "Bins"]
    await share(client, ann, n["id"], bob)
    # Two people at the same moment: Bob ticks while Ann rewrites the words. Both stay.
    r = await client.patch(f"/api/notes/{n['id']}/items/{a}", headers=H(bob), json={"checked": True})
    assert r.status_code == 200
    r = await client.patch(f"/api/notes/{n['id']}", headers=H(ann), json={"base_revision": 1, "body_doc": {
        "type": "doc", "content": [p("Before we leave"), tick(a), p("Keys are with Jo")]}})
    n = r.json()["note"]
    # A line nobody took away is still there, also when the text doesn't place it.
    assert n["body_text"] == "Before we leave\n☑ Water plants\nKeys are with Jo\n☑ Bins"
    # Found by its words, shown on its card, and in an export's Markdown.
    assert [x["title"] for x in (await home(client, ann, view="all", q="plants"))["notes"]] == ["Trip"]
    # Earlier versions keep the ticks.
    v = (await client.get(f"/api/notes/{n['id']}/versions", headers=H(ann))).json()["versions"][0]
    r = await client.post(f"/api/notes/{n['id']}/versions/{v['id']}/restore", headers=H(ann))
    assert r.status_code == 200, r.text
    assert "Before we go" in (await get(client, ann, n["id"]))["body_text"]


async def test_a_copy_and_a_document_keep_the_lines_to_tick(client, db, people):  # noqa: F811
    from app.notes.convert import note_markdown
    from app.notes.models import Note
    from app.notes.service import items_of

    ann, _, _ = people
    a = str(uuid.uuid4())
    r = await client.post("/api/notes", headers=H(ann), json={
        "kind": "text", "title": "T", "body_doc": {"type": "doc", "content": [p("One"), tick(a), p("Two")]}, "items": [{"id": a, "text": "Bins", "checked": True}]})
    n = r.json()["note"]
    r = await client.post(f"/api/notes/{n['id']}/copy", headers=H(ann), json={"client_id": str(uuid.uuid4())})
    c = r.json()["note"]
    assert c["body_text"] == "One\n☑ Bins\nTwo" and c["items"][0]["id"] != a
    note = await db.get(Note, uuid.UUID(n["id"]))
    md = note_markdown(note, await items_of(db, note.id))
    assert "One\n\n- [x] Bins\n\nTwo" in md


async def test_a_list_becomes_a_text_and_back_with_its_ticks(client, people):  # noqa: F811
    ann, _, _ = people
    n = await new_list(client, ann, items=("Milk", "Eggs"))
    await client.patch(f"/api/notes/{n['id']}/items/{n['items'][1]['id']}", headers=H(ann), json={"checked": True})
    r = await client.patch(f"/api/notes/{n['id']}", headers=H(ann), json={"base_revision": 1, "kind": "text"})
    assert r.json()["note"]["body_text"] == "☐ Milk\n☑ Eggs"
    r = await client.patch(f"/api/notes/{n['id']}", headers=H(ann), json={"base_revision": 2, "kind": "list"})
    n = r.json()["note"]
    assert [(i["text"], i["checked"]) for i in n["items"]] == [("Milk", False), ("Eggs", True)] and n["kind"] == "list"


# ------------------------------------------------------------------ what leaves a list can come back


async def test_items_that_left_come_back_as_they_were(client, people, live):  # noqa: F811
    ann, bob, _ = people
    n = await new_list(client, ann, items=("Milk", "Eggs", "Bread"))
    await share(client, ann, n["id"], bob)
    url = f"/api/notes/{n['id']}/items"
    eggs = n["items"][1]
    await client.patch(f"{url}/{eggs['id']}", headers=H(bob), json={"checked": True})
    eggs = (await get(client, ann, n["id"]))["items"][1]
    await client.delete(f"{url}/{eggs['id']}", headers=H(ann))
    assert texts(await get(client, ann, n["id"])) == ["Milk", "Bread"]
    back = {"items": [{k: eggs[k] for k in ("id", "text", "parent_id", "position", "checked", "checked_by")}]}
    for _ in range(2):  # sent twice after a lost answer: once on the list
        r = await client.post(f"{url}/put", headers=H(ann), json=back)
        assert r.status_code == 200, r.text
    after = await get(client, ann, n["id"])
    assert texts(after) == ["Milk", "Eggs", "Bread"] and after["items"][1]["checked"] and after["items"][1]["checked_by"] == str(bob.id)


async def test_finishing_only_takes_what_that_person_saw(client, people):  # noqa: F811
    ann, bob, _ = people
    n = await new_list(client, ann, items=("Milk", "Eggs"))
    await share(client, ann, n["id"], bob)
    url = f"/api/notes/{n['id']}/items"
    milk, eggs = (i["id"] for i in n["items"])
    await client.patch(f"{url}/{milk}", headers=H(ann), json={"checked": True})
    await client.patch(f"{url}/{eggs}", headers=H(bob), json={"checked": True})  # Ann's phone hasn't heard yet
    r = await client.post(f"{url}/bulk", headers=H(ann), json={"action": "delete_ticked", "ids": [milk]})
    assert r.status_code == 200 and texts(await get(client, ann, n["id"])) == ["Eggs"]


async def test_a_list_remembers_what_is_bought_often_and_where_it_goes(client, people):  # noqa: F811
    ann, _, _ = people
    n = await new_list(client, ann, title="Shopping", items=())
    await me(client, ann, n["id"], shopping=True)
    url = f"/api/notes/{n['id']}/items"

    async def shop(text):  # noqa: ANN001
        iid = str(uuid.uuid4())
        r = await client.post(url, headers=H(ann), json={"id": iid, "text": text})
        await client.patch(f"{url}/{iid}", headers=H(ann), json={"checked": True})
        await client.post(f"{url}/bulk", headers=H(ann), json={"action": "delete_ticked"})
        return r.json()["item"]

    first = await shop("Oat milk")
    assert first["aisle"] == "dairy" and (await get(client, ann, n["id"]))["often"] == []
    await shop("oat milk")
    assert [t.lower() for t in (await get(client, ann, n["id"]))["often"]] == ["oat milk"]
    # Dragged to another aisle: that is where it goes from now on.
    iid = str(uuid.uuid4())
    await client.post(url, headers=H(ann), json={"id": iid, "text": "Oat milk"})
    await client.patch(f"{url}/{iid}", headers=H(ann), json={"aisle": "drinks"})
    assert (await get(client, ann, n["id"]))["placed"] == {"oat milk": "drinks"}
    assert (await shop("Oat Milk"))["aisle"] == "drinks"


# ------------------------------------------------------------------ one shopping list


async def test_what_is_put_on_tasks_shopping_list_goes_to_notes(client, db, people):  # noqa: F811
    from app.items import service as items

    ann, _, _ = people
    row, _made = await items.open_app(db, ann, "tasks")
    await db.commit()
    fid = row.id

    async def save(edit):  # noqa: ANN001
        row, doc, _ = await items.load(db, ann, fid, lock=True)
        data = json.loads(json.dumps(doc.data))
        edit(data)
        await items.save_data(db, ann, row, doc, data, base_revision=None)
        await db.commit()
        return (await items.load(db, ann, fid))[1].data

    def add(data):  # noqa: ANN001
        base = {"list_id": "shopping", "done": False}
        data["tasks"] += [{**base, "id": "t1", "title": "Oat milk"}, {**base, "id": "t2", "title": "Birthday cake", "due": "2027-01-09"}]

    data = await save(add)
    assert [t["title"] for t in data["tasks"] if t["list_id"] == "shopping"] == ["Birthday cake"]
    r = (await client.get("/api/notes/shopping", headers=H(ann))).json()
    note = await get(client, ann, r["note_id"])
    assert note["title"] == "Shopping" and texts(note) == ["Oat milk"]
    # Not lost, and not in the Trash either: it only moved.
    trashed = (await client.get("/api/files/trash", headers=H(ann))).text
    assert "Oat milk" not in trashed


async def test_one_household_one_list(client, people):  # noqa: F811
    ann, bob, cat = people
    # Nothing yet, and looking makes nothing.
    assert (await client.get("/api/notes/shopping", headers=H(ann))).json()["note_id"] is None
    r = await client.post("/api/notes/shopping", headers=H(ann))
    nid = r.json()["note"]["id"]
    await share(client, ann, nid, bob)
    # Bob's "shopping list" is Ann's one, as it's shared with him; Cat gets her own.
    r = await client.post("/api/notes/shopping/items", headers=H(bob), json={"items": [{"id": str(uuid.uuid4()), "text": "Rice"}]})
    assert r.status_code == 200 and r.json()["note"]["id"] == nid
    r = await client.post("/api/notes/shopping", headers=H(cat))
    assert r.json()["note"]["id"] != nid
    # Marking another list moves the mark.
    other = await new_list(client, ann, title="Party")
    assert (await me(client, ann, other["id"], shopping=True))["shopping"]
    assert (await client.get("/api/notes/shopping", headers=H(ann))).json()["note_id"] == other["id"]
    assert not (await get(client, ann, nid))["shopping"]
    text = await new_note(client, ann)
    r = await client.put(f"/api/notes/{text['id']}/me", headers=H(ann), json={"shopping": True})
    assert r.status_code == 400


# ------------------------------------------------------------------ who is there


async def test_who_has_it_open(client, people, live):  # noqa: F811
    from app.notes import here

    ann, bob, cat = people
    here._open.clear()
    n = await new_list(client, ann)
    await share(client, ann, n["id"], bob)
    live.clear()
    r = await client.post(f"/api/notes/{n['id']}/here", headers=H(bob), json={"here": True})
    assert r.status_code == 200 and r.json()["here"] == []  # nobody else
    assert live and live[-1][1]["type"] == "here" and live[-1][1]["who"] == [str(bob.id)]
    assert (await get(client, ann, n["id"]))["here"] == [str(bob.id)]
    said = len(live)
    await client.post(f"/api/notes/{n['id']}/here", headers=H(bob), json={"here": True})
    assert len(live) == said  # still there is no news
    assert (await client.post(f"/api/notes/{n['id']}/here", headers=H(cat), json={"here": True})).status_code == 404
    await client.post(f"/api/notes/{n['id']}/here", headers=H(bob), json={"here": False})
    assert (await get(client, ann, n["id"]))["here"] == []


# ------------------------------------------------------------------ ask your notes


@pytest.fixture
def model(monkeypatch):
    from app.files import editor_ai as E

    calls: list[str] = []
    reply = {"text": "{}"}

    async def resolve(db, user, provider_id, model_id):  # noqa: ANN001
        return object(), "fake-model"

    async def quotas(request, user, db):  # noqa: ANN001
        return None

    async def complete(provider, model_id, *, system, messages, user, **kw):  # noqa: ANN001
        calls.append(messages[-1].content)
        return reply["text"]

    monkeypatch.setattr(E, "resolve_model", resolve)
    monkeypatch.setattr(E, "_quotas", quotas)
    monkeypatch.setattr(E, "complete", complete)
    return calls, reply


async def test_ask_answers_from_your_own_notes_only(client, people, model):  # noqa: F811
    ann, bob, _ = people
    calls, reply = model
    await new_note(client, ann, title="Bins", text="Green on Tuesday, blue every other week")
    gate = await new_note(client, ann, title="Gate", text="The side gate code is 4471")
    await new_note(client, bob, title="Bob's gate code", text="9999 gate code")
    reply["text"] = json.dumps({"answer": "4471, for the side gate.", "notes": [1]})
    r = (await client.post("/api/notes/ask", headers=H(ann), json={"question": "What's the gate code?", **AI})).json()
    assert r["found"] and r["answer"].startswith("4471") and r["from"] == 1 and r["notes"][0]["id"] == gate["id"]
    assert "4471" in calls[0] and "9999" not in calls[0]
    # A model that names notes it wasn't given, or answers badly, does no harm.
    reply["text"] = json.dumps({"answer": None, "notes": [99]})
    r = (await client.post("/api/notes/ask", headers=H(ann), json={"question": "gate colour?", **AI})).json()
    assert not r["found"] and r["from"] == 0
    # Nothing fits: no model is asked.
    n = len(calls)
    r = (await client.post("/api/notes/ask", headers=H(ann), json={"question": "What is the capital of Peru?", **AI})).json()
    assert not r["found"] and r["notes"] == [] and len(calls) == n


async def test_look_closer_gives_only_well_formed_things(client, people, model):  # noqa: F811
    ann, _, _ = people
    _calls, reply = model
    n = await new_note(client, ann, title="School", text="Concert on the second Friday")
    reply["text"] = json.dumps({"dates": [{"title": "Concert", "date": "2027-01-08", "start": "18:00", "end": "17:00"}, {"title": "x", "date": "soon"}],
                                "people": [{"name": "Jo"}], "places": "no", "recipe": "yes", "tasks": [{"title": "Buy tickets"}]})
    r = (await client.post(f"/api/notes/{n['id']}/ai/look", headers=H(ann), json=AI)).json()
    r = r.get("proposal", r)
    assert r["dates"] == [{"title": "Concert", "date": "2027-01-08", "start": "18:00", "end": None, "place": ""}]
    assert r["people"] == [] and r["places"] == [] and r["recipe"] is False and r["tasks"] == [{"title": "Buy tickets", "due": None}]


# ------------------------------------------------------------------ chat


async def test_chat_changes_labels_and_reminds(client, db, people):  # noqa: F811
    from app.chat.tools.base import HoldForApproval, ToolError
    from app.chat.tools.notes import ChangeNoteTool, RemindAboutNoteTool, ShareNoteTool
    from tests.test_notes_chat_tools import ctx

    ann, bob, _ = people
    n = await new_note(client, ann, title="Gate", text="Code 4471\nBack door")
    change = ChangeNoteTool()
    out = await change.run(ctx(db, ann), {"note": n["id"], "old": "4471", "new": "4482", "add_labels": ["Home"], "keep_at_hand": True})
    after = await get(client, ann, n["id"])
    assert after["body_text"] == "Code 4482\nBack door" and after["pinned"] and "4482" in out.content
    assert [x["name"] for x in after["labels"]] == ["Home"]
    assert (await client.get(f"/api/notes/{n['id']}/versions", headers=H(ann))).json()["versions"]  # as it was is kept
    with pytest.raises(ToolError):
        await change.run(ctx(db, ann), {"note": n["id"], "old": "not there", "new": "x"})
    await db.refresh(ann)
    await db.refresh(bob)
    shop = await new_list(client, ann, title="Shopping", items=("Milk", "Eggs"))
    out = await change.run(ctx(db, ann), {"note": "shopping list", "remove_items": ["milk", "caviar"]})
    assert texts(await get(client, ann, shop["id"])) == ["Eggs"] and "caviar" in out.content
    # A reminder, and off again.
    r = RemindAboutNoteTool()
    await r.run(ctx(db, ann), {"note": n["id"], "day": "2027-03-01", "time": "09:00"})
    assert (await get(client, ann, n["id"]))["reminder"]["due"] == "2027-03-01"
    await r.run(ctx(db, ann), {"note": n["id"], "clear": True})
    assert not (await get(client, ann, n["id"]))["reminder"]
    # On a turn that read something from outside, it waits for a yes; sharing always does.
    with pytest.raises(HoldForApproval):
        await change.run(ctx(db, ann, {"untrusted": True}), {"note": n["id"], "title": "x"})
    s = ShareNoteTool()
    with pytest.raises(HoldForApproval):
        await s.run(ctx(db, ann), {"note": n["id"], "person": bob.username})
    args = await s.settle(ctx(db, ann), {"note": "Gate", "person": bob.username})
    from app.chat.holds import question

    assert question("share_note", args) == f"Share “Gate” with {bob.username}? They can read it and change it."
    await s.run(ctx(db, ann, {"user_approved": True}), args)
    assert (await get(client, bob, n["id"]))["title"] == "Gate"


async def test_the_open_note_for_the_assistant(client, db, people):  # noqa: F811
    from app.looking import look

    ann, bob, cat = people
    n = await new_note(client, ann, title="Gate", text="4471")
    page = {"app": "notes", "kind": "note", "id": n["id"]}
    mine = await look(db, ann, page)
    assert "4471" in mine.says and "change_note" in mine.tools
    assert "4471" not in (await look(db, bob, page)).says and "4471" not in (await look(db, cat, page)).says
    await share(client, ann, n["id"], bob)
    assert "read_note" in (await look(db, bob, page)).says and "4471" not in (await look(db, bob, page)).says


async def test_undo_of_what_the_assistant_changed(client, db, people):  # noqa: F811
    from app.chat.tools.notes import ChangeNoteTool
    from app.chat.undo import CantUndo, take_back
    from tests.test_notes_chat_tools import ctx

    ann = people[0]
    lst = await new_list(client, ann, ("Milk", "Bread"))

    async def change(**args):
        done = await ChangeNoteTool().run(ctx(db, ann), {"note": lst["id"], **args})
        return done.meta["undo"]

    async def now():
        note = await get(client, ann, lst["id"])
        return note["title"], [i["text"] for i in note["items"]], [i["checked"] for i in note["items"]], [x["name"] for x in note["labels"]]

    undo = await change(title="Food", remove_items=["Milk"], add_labels=["home"])
    assert await now() == ("Food", ["Bread"], [False], ["home"])
    # What was ticked since stays ticked.
    bread = (await get(client, ann, lst["id"]))["items"][0]["id"]
    await client.patch(f"/api/notes/{lst['id']}/items/{bread}", headers=H(ann), json={"checked": True})
    db.expire_all()
    await db.refresh(ann)
    await take_back(db, ann, undo)
    title, texts, checked, labels = await now()
    assert (title, texts, labels) == ("Shopping", ["Milk", "Bread"], []) and checked == [False, True]

    # Words changed again since: said, and nothing touched.
    undo = await change(old="Bread", new="Rye bread")
    await client.patch(f"/api/notes/{lst['id']}/items/{bread}", headers=H(ann), json={"text": "Two rye breads"})
    db.expire_all()
    await db.refresh(ann)
    with pytest.raises(CantUndo):
        await take_back(db, ann, undo)
    await db.refresh(ann)
    assert (await now())[1] == ["Milk", "Two rye breads"]


async def test_today_has_the_shopping_list_while_there_is_something_to_buy(client, people):  # noqa: F811
    ann = people[0]
    made = (await client.post("/api/notes/shopping", headers=H(ann))).json()["note"]
    await client.post("/api/notes/shopping/items", headers=H(ann), json={"items": [{"id": str(uuid.uuid4()), "text": "Limes"}]})

    async def tile():
        return [c["title"] for c in ((await client.get("/api/today", headers=H(ann))).json()["sections"].get("notes") or {"pinned": []})["pinned"]]

    assert (await tile())[0] == made["title"]
    assert (await tile()).count(made["title"]) == 1
    note = (await client.get(f"/api/notes/{made['id']}", headers=H(ann))).json()["note"]
    for i in note["items"]:
        await client.patch(f"/api/notes/{made['id']}/items/{i['id']}", headers=H(ann), json={"checked": True})
    assert made["title"] not in await tile()
